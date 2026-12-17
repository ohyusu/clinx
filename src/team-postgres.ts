import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Stats } from 'node:fs';
import type { Pool, PoolClient, PoolConfig } from 'pg';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  MAX_FILE_BYTES,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { TeamStoreError } from './team-errors.js';

const uuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const bindingSchema = z.strictObject({
  format: z.literal(1),
  backend: z.literal('postgresql'),
  workspaceId: uuid,
  authorityId: uuid,
});
type Binding = z.infer<typeof bindingSchema>;
type Transaction = {
  root: string;
  binding: Binding;
  client: PoolClient;
  write: boolean;
  completed?: boolean;
};
const marker = 'team-postgres.json';
const transactions = new AsyncLocalStorage<Transaction>();
const pinned = new AsyncLocalStorage<{ root: string; binding: Binding | null }>();
const pools = new Map<string, Pool>();
const MAX_RECORDS = 4096;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const missing = () => Object.assign(new Error('Team record is not present'), { code: 'ENOENT' });
const exists = () => Object.assign(new Error('Team record already exists'), { code: 'EEXIST' });
function fail(status: number, code: string, message: string): never {
  throw new TeamStoreError(status, code, message);
}
function invalid(): never {
  return fail(
    500,
    'invalid_store',
    'The selected PostgreSQL team authority needs inspection. No file fallback was attempted.',
  );
}
function privateEntry(info: Stats, directory: boolean) {
  if (
    (directory ? !info.isDirectory() : !info.isFile()) ||
    info.isSymbolicLink() ||
    info.mode & 0o077 ||
    (process.getuid && info.uid !== process.getuid())
  )
    invalid();
}
async function optionalStat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (code(error) === 'ENOENT') return null;
    throw error;
  }
}
/** Binding files contain identity only, not connection secrets or domain data. */
export async function selectedTeamPostgres(root: string): Promise<Binding | null> {
  const expected = pinned.getStore();
  if (expected) {
    root = await realpath(root);
    if (root !== expected.root) return invalid();
  }
  const active = transactions.getStore();
  if (active?.root === root) {
    if (active.completed) return invalid();
    return active.binding;
  }
  const info = await optionalStat(join(root, marker));
  if (!info) {
    if (expected?.binding) return invalid();
    return null;
  }
  privateEntry(info, false);
  privateEntry(await lstat(root), true);
  // Never allow a configured database authority to coexist with a writable
  // filesystem team or silently select a different workspace.
  if (await optionalStat(join(root, 'team.json'))) return invalid();
  try {
    const file = await boundedPath(root, marker);
    const bytes = await readBounded(file, 8192);
    const binding = bindingSchema.parse(JSON.parse(bytes.toString('utf8')));
    if (expected && canonical(binding) !== canonical(expected.binding)) return invalid();
    return binding;
  } catch {
    return invalid();
  }
}
function connectionOptions(value: string): PoolConfig {
  try {
    const url = new URL(value);
    const local = ['127.0.0.1', '[::1]'].includes(url.hostname);
    const modes = url.searchParams.getAll('sslmode');
    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      !url.hostname ||
      !url.username ||
      !/^\/[A-Za-z0-9_.-]+$/.test(url.pathname) ||
      url.hash ||
      [...url.searchParams.keys()].some((key) => key !== 'sslmode') ||
      modes.length > 1 ||
      (modes.length && modes[0] !== 'verify-full' && !(local && modes[0] === 'disable'))
    )
      throw Error();
    const port = url.port ? Number(url.port) : 5432;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error();
    return {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port,
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      ssl: modes[0] === 'disable' ? false : { rejectUnauthorized: true },
      application_name: 'clinx-team',
      max: 8,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
      allowExitOnIdle: true,
      statement_timeout: 15000,
      query_timeout: 20000,
      options:
        '-c lock_timeout=5000 -c idle_in_transaction_session_timeout=30000 -c search_path=pg_catalog',
    };
  } catch {
    return fail(
      400,
      'invalid_database_configuration',
      'Configure CLINX_TEAM_DATABASE_URL with an explicit database, user and verified TLS. Only loopback may explicitly use sslmode=disable.',
    );
  }
}
async function pool() {
  const value = process.env.CLINX_TEAM_DATABASE_URL;
  if (!value)
    return fail(503, 'database_unavailable', 'The selected team requires CLINX_TEAM_DATABASE_URL.');
  let current = pools.get(value);
  if (!current) {
    if (pools.size >= 4)
      return fail(503, 'database_unavailable', 'Too many database configurations in this process.');
    const options = connectionOptions(value);
    const { default: pg } = await import('pg');
    const existing = pools.get(value);
    if (existing) return existing;
    current = new pg.Pool(options);
    current.on('error', () => {
      /* idle errors must not expose credentials or SQL */
    });
    pools.set(value, current);
  }
  return current;
}
export async function closeTeamPostgresPools() {
  const current = [...pools.values()];
  pools.clear();
  await Promise.all(current.map((value) => value.end()));
}
function databaseError(error: unknown): never {
  if (error instanceof TeamStoreError || ['ENOENT', 'EEXIST'].includes(code(error) ?? ''))
    throw error;
  if (['55P03', '40001', '40P01'].includes(code(error) ?? ''))
    return fail(
      423,
      'busy',
      'The shared team authority is busy. Inspect the original request before retrying.',
    );
  if (code(error) === '42P01' || code(error) === '3F000') return invalid();
  return fail(
    503,
    'database_unavailable',
    'The PostgreSQL operation could not be confirmed. Inspect the exact original request; no file fallback or automatic replay was attempted.',
  );
}
async function database<T>(action: (client: PoolClient) => Promise<T>, write: boolean): Promise<T> {
  let client: PoolClient | undefined;
  let discard = false;
  try {
    client = await (await pool()).connect();
    await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Do not inherit weaker session durability from an operator default.
    if (write) await client.query('SET LOCAL synchronous_commit = on');
    try {
      const result = await action(client);
      const commit = await client.query('COMMIT');
      if (commit.command !== 'COMMIT') return invalid();
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    }
  } catch (error) {
    if (!client) return databaseError(error);
    discard = true;
    return databaseError(error);
  } finally {
    client?.release(discard);
  }
}
async function requireAuthority(client: PoolClient, binding: Binding, write: boolean) {
  const row = await client.query<{ authority_id: string; format: number }>(
    'SELECT authority_id,format FROM clinx_team_v1.workspaces WHERE id=$1' +
      (write ? ' FOR UPDATE' : ''),
    [binding.workspaceId],
  );
  if (
    row.rowCount !== 1 ||
    row.rows[0]?.authority_id !== binding.authorityId ||
    row.rows[0]?.format !== 1
  )
    return invalid();
}
async function scoped<T>(
  root: string,
  binding: Binding,
  write: boolean,
  action: () => Promise<T>,
): Promise<T> {
  root = await realpath(root);
  const active = transactions.getStore();
  if (active) {
    if (
      active.completed ||
      active.root !== root ||
      canonical(active.binding) !== canonical(binding) ||
      (write && !active.write)
    )
      return invalid();
    return action();
  }
  return database(async (client) => {
    await requireAuthority(client, binding, write);
    const context: Transaction = { root, binding, client, write };
    try {
      return await transactions.run(context, action);
    } finally {
      context.completed = true;
    }
  }, write);
}
/** Same lock domain for membership, work, catalog and artifacts on every node. */
export async function withTeamPostgres<T>(
  root: string,
  binding: Binding,
  action: () => Promise<T>,
) {
  return scoped(root, binding, true, action);
}

/** Bind a service operation to its startup authority; recheck selection without
 * holding a database transaction open while an HTTP request body arrives. */
export async function withPinnedTeamStorage<T>(
  directory: string,
  root: string,
  binding: Binding | null,
  action: () => Promise<T>,
) {
  if ((await realpath(directory)) !== root) return invalid();
  return pinned.run({ root, binding }, async () => {
    await selectedTeamPostgres(root);
    return action();
  });
}

/** Compound reads, including authorization, use one MVCC snapshot. */
export async function withTeamPostgresRead<T>(
  root: string,
  binding: Binding,
  action: () => Promise<T>,
) {
  return scoped(root, binding, false, action);
}
const ID = '[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}',
  UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',
  HASH = '[a-f0-9]{64}';
function recordKey(binding: Binding, key: string) {
  const catalog = '\\.clinx/product-catalog/spaces/' + binding.workspaceId;
  const patterns = [
    /^team\.json$/,
    new RegExp('^requirements/' + ID + '\\.json$'),
    new RegExp('^requirements/\\.segments/' + ID + '/' + HASH + '\\.json$'),
    new RegExp('^workspace-requests/' + UUID + '(?:\\.committed)?\\.json$'),
    new RegExp('^' + catalog + '/index\\.json$'),
    new RegExp('^' + catalog + '/transactions/' + UUID + '\\.json$'),
    new RegExp(
      '^' + catalog + '/contributions/' + UUID + '/' + UUID + '\\.(?:proposal|rejection)\\.json$',
    ),
    new RegExp('^\\.clinx/team-artifacts/(?:intents|manifests)/' + UUID + '\\.json$'),
    new RegExp('^\\.clinx/team-artifacts/blobs/' + HASH + '$'),
  ];
  if (!patterns.some((pattern) => pattern.test(key))) return invalid();
}
function current(write = false) {
  const active = transactions.getStore();
  if (!active || active.completed || (write && !active.write)) return invalid();
  return active;
}
export async function readPostgresTeamRecord(
  root: string,
  binding: Binding,
  key: string,
  limit: number,
) {
  recordKey(binding, key);
  return scoped(root, binding, false, async () => {
    const { client } = current();
    const result = await client.query<{ body: Buffer | null; digest: string }>(
      'SELECT CASE WHEN octet_length(body)<=$3 THEN body ELSE NULL END AS body,digest FROM clinx_team_v1.records WHERE workspace_id=$1 AND record_key=$2',
      [binding.workspaceId, key, limit],
    );
    if (!result.rowCount) throw missing();
    const row = result.rows[0];
    if (!row || !Buffer.isBuffer(row.body) || sha256(row.body) !== row.digest) return invalid();
    return row.body;
  });
}
export async function createPostgresTeamRecord(
  binding: Binding,
  key: string,
  bytes: Buffer | string,
) {
  const { client, binding: active } = current(true);
  if (canonical(binding) !== canonical(active)) return invalid();
  recordKey(binding, key);
  const body = Buffer.from(bytes);
  if (body.length > MAX_FILE_BYTES)
    return fail(413, 'too_large', 'The shared record exceeds its storage boundary.');
  const result = await client.query(
    'INSERT INTO clinx_team_v1.records(workspace_id,record_key,body,digest) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING record_key',
    [binding.workspaceId, key, body, sha256(body)],
  );
  if (result.rowCount !== 1) throw exists();
}
export async function replacePostgresTeamRecord(
  binding: Binding,
  key: string,
  previous: Buffer,
  next: Buffer,
) {
  const { client, binding: active } = current(true);
  if (canonical(binding) !== canonical(active)) return invalid();
  recordKey(binding, key);
  if (
    key !== 'team.json' &&
    !/^requirements\/[^/]+\.json$/.test(key) &&
    key !== '.clinx/product-catalog/spaces/' + binding.workspaceId + '/index.json'
  )
    return invalid();
  if (next.length > MAX_FILE_BYTES)
    return fail(413, 'too_large', 'The shared record exceeds its storage boundary.');
  const result = await client.query(
    'UPDATE clinx_team_v1.records SET body=$4,digest=$5 WHERE workspace_id=$1 AND record_key=$2 AND body=$3',
    [binding.workspaceId, key, previous, next, sha256(next)],
  );
  if (result.rowCount !== 1)
    return fail(409, 'conflict', 'The shared record changed. Reload before saving.');
}
export async function listPostgresTeamRecords(
  root: string,
  binding: Binding,
  prefix: string,
  maximum = MAX_RECORDS,
  directOnly = false,
) {
  return scoped(root, binding, false, async () => {
    const { client } = current();
    const result = await client.query<{ record_key: string }>(
      'SELECT record_key FROM clinx_team_v1.records WHERE workspace_id=$1 AND starts_with(record_key,$2) AND (NOT $4::boolean OR strpos(substring(record_key from length($2)+1),\'/\')=0) ORDER BY record_key COLLATE "C" LIMIT $3',
      [binding.workspaceId, prefix, maximum + 1, directOnly],
    );
    if (result.rows.length > maximum)
      return fail(413, 'too_large', 'The shared record scan exceeds its configured boundary.');
    return result.rows.map((row) => {
      recordKey(binding, row.record_key);
      return row.record_key;
    });
  });
}
/** Only a reviewed export gets a complete repeatable-read snapshot. */
export async function snapshotPostgresTeam(root: string, binding: Binding) {
  return scoped(root, binding, false, async () => {
    const keys = await listPostgresTeamRecords(root, binding, '');
    let total = 0;
    const records = new Map<string, Buffer>();
    for (const key of keys) {
      const body = await readPostgresTeamRecord(root, binding, key, MAX_FILE_BYTES);
      total += body.length;
      if (total > MAX_TOTAL_BYTES)
        return fail(413, 'too_large', 'The shared backup exceeds its byte boundary.');
      records.set(key, body);
    }
    return records;
  });
}
async function provision(
  root: string,
  workspaceId: string,
  records: ReadonlyMap<string, Buffer> | null,
) {
  uuid.parse(workspaceId);
  const directory = resolve(root);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // Validate the supplied root before resolving away a symbolic link.
  privateEntry(await lstat(directory), true);
  root = await realpath(directory);
  return withLock(root, async () => {
    const already = await selectedTeamPostgres(root);
    if (already) {
      if (already.workspaceId !== workspaceId)
        return fail(409, 'conflict', 'This root is already bound to another team.');
      if (records)
        return fail(
          409,
          'conflict',
          'This root already has a database authority. Inspect it instead.',
        );
      await scoped(root, already, false, async () => {});
      return already;
    }
    for await (const entry of await opendir(root))
      if (entry.name !== '.clinx')
        return fail(409, 'conflict', 'Bind PostgreSQL only to a new empty private root.');
    for await (const entry of await opendir(await boundedPath(root, '.clinx')))
      if (entry.name !== 'write.lock')
        return fail(
          409,
          'conflict',
          'Bind PostgreSQL only to an empty private root without existing local records.',
        );
    const binding = await database(async (client) => {
      if (records) {
        // Schema installation is an explicit local administration operation.
        // Serialize first installation, including simultaneous new workspaces.
        await client.query('SELECT pg_advisory_xact_lock(725166178,1)');
        await client.query(`
          CREATE SCHEMA IF NOT EXISTS clinx_team_v1;
          CREATE TABLE IF NOT EXISTS clinx_team_v1.workspaces(
            id uuid PRIMARY KEY, authority_id uuid NOT NULL UNIQUE, format integer NOT NULL CHECK(format=1)
          );
          CREATE TABLE IF NOT EXISTS clinx_team_v1.records(
            workspace_id uuid NOT NULL REFERENCES clinx_team_v1.workspaces(id),
            record_key text NOT NULL CHECK(length(record_key) BETWEEN 1 AND 512),
            body bytea NOT NULL CHECK(octet_length(body)<=8388608),
            digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
            PRIMARY KEY(workspace_id,record_key)
          );
          CREATE UNIQUE INDEX IF NOT EXISTS records_case_identity ON clinx_team_v1.records(workspace_id,lower(record_key));
        `);
        const value = bindingSchema.parse({
          format: 1,
          backend: 'postgresql',
          workspaceId,
          authorityId: randomUUID(),
        });
        const inserted = await client.query(
          'INSERT INTO clinx_team_v1.workspaces(id,authority_id,format) VALUES($1,$2,1) ON CONFLICT DO NOTHING RETURNING id',
          [workspaceId, value.authorityId],
        );
        if (inserted.rowCount !== 1)
          return fail(
            409,
            'conflict',
            'This database already contains the workspace identity. Attach explicitly; do not overwrite it.',
          );
        if (!records.has('team.json') || records.size > MAX_RECORDS) return invalid();
        let total = 0;
        await transactions.run({ root, binding: value, client, write: true }, async () => {
          for (const [key, body] of records) {
            total += body.length;
            if (total > MAX_TOTAL_BYTES)
              return fail(413, 'too_large', 'The shared import exceeds its byte boundary.');
            await createPostgresTeamRecord(value, key, body);
          }
        });
        return value;
      }
      const found = await client.query<{ authority_id: string; format: number }>(
        'SELECT authority_id,format FROM clinx_team_v1.workspaces WHERE id=$1',
        [workspaceId],
      );
      const row = found.rows[0];
      if (!row || row.format !== 1)
        return fail(404, 'not_found', 'No exact PostgreSQL team workspace was found.');
      return bindingSchema.parse({
        format: 1,
        backend: 'postgresql',
        workspaceId,
        authorityId: row.authority_id,
      });
    }, records !== null);
    // The DB is already committed. If publishing this binding fails, attach
    // by the original workspace ID, never create another authority on retry.
    await writeNew(await boundedPath(root, marker, true), JSON.stringify(binding) + '\n');
    for (const path of [root, resolve(root, '..')]) {
      const handle = await open(path, 'r');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    return binding;
  });
}
export const initializePostgresTeam = (
  root: string,
  workspaceId: string,
  records: ReadonlyMap<string, Buffer>,
) => provision(root, workspaceId, records);
export const attachPostgresTeam = (root: string, workspaceId: string) =>
  provision(root, workspaceId, null);
