import { DatabaseSync } from 'node:sqlite';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Client } from 'pg';
import { z } from 'zod';
import {
  checkLedgerFile,
  identityFile,
  identityTable,
  verifyIdentity,
} from '../storage/identity.js';
import { ensure } from '../identity.js';

const definitions = {
  cx_projects: 'project generation',
  cx_members: 'project actor roles epoch active token limited_work expires',
  cx_works: 'project work seq updated assigned archived body',
  cx_log: 'project work seq actor request reserved hash receipt body',
  cx_candidates: 'project work rev id author body',
  cx_files: 'project work component seq content',
  cx_observations: 'project work rev candidate window_id seq slot producer epoch body',
  cx_issues: 'project work id seq body',
  cx_reviews: 'project work rev candidate window_id seq slot actor epoch body',
  cx_evaluation: 'project topic id actor hash body recorded',
};
const execution = {
  runs: 'seq work id owner request record locks heartbeat active state',
  answers: 'seq run digest response saved claimed',
  history: 'seq run event at question decision',
};
const delivery = { requests: 'project actor request active body' };
const skills = { skills: 'kind id value' };
const fields = { ...definitions, ...execution, ...delivery, ...skills };
export const maxBytes = 128 * 1024 * 1024;
export const maxRows = 300000;
export type Table = keyof typeof fields;
export type Row = Record<string, string | number | null>;
export const workspaceTables = Object.keys(definitions) as (keyof typeof definitions)[];
export const executionTables = Object.keys(execution) as (keyof typeof execution)[];
export const deliveryTables = Object.keys(delivery) as (keyof typeof delivery)[];
export const skillsTables = Object.keys(skills) as (keyof typeof skills)[];
export const tableNames = Object.keys(fields) as Table[];
export const columns = (name: Table) => fields[name].split(' ');
export type Data = Record<Table, Row[]>;
export type PgSource = { socket: string; database: string; user: string };
export type Source = { state: string } | PgSource;
const folders = ['root', 'execution', 'delivery', 'skills'] as const;
type Folder = (typeof folders)[number];
const files: Record<Folder, { name: string; tables: Table[] }> = {
  root: { name: 'workspace.sqlite', tables: workspaceTables },
  execution: { name: 'operations.sqlite', tables: executionTables },
  delivery: { name: 'requests.sqlite', tables: deliveryTables },
  skills: { name: 'library.sqlite', tables: skillsTables },
};
export function checkPrivate(path: string, directory = true) {
  const stat = lstatSync(path);
  ensure(
    stat.uid === process.getuid?.() &&
      !(stat.mode & 0o077) &&
      (directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1),
    'UNSAFE_STORAGE',
    'Use an owner-only directory or regular file',
  );
}
function validateRow(table: Table, row: Row) {
  const expected = columns(table);
  ensure(
    Object.keys(row).length === expected.length &&
      expected.every((k) => {
        const value = row[k];
        return typeof value === 'string' || Number.isSafeInteger(value) || value === null;
      }),
    'INCOMPLETE',
    'Unexpected fields in ' + table,
  );
}
const metadata = z.strictObject({
  version: z.literal(1),
  engine: z.enum(['sqlite', 'postgres']),
  capturedAt: z.int().positive(),
  included: z.record(z.enum(folders), z.boolean()),
  omittedEntries: z.record(z.enum(folders), z.int().nonnegative()),
  tables: z.unknown(),
});
export type Snapshot = Omit<z.infer<typeof metadata>, 'tables'> & { tables: Data };
export function parseSnapshot(raw: unknown): Snapshot {
  const meta = metadata.parse(raw);
  const tables = meta.tables as Data;
  const names = tableNames;
  ensure(
    tables &&
      Object.keys(tables).length === names.length &&
      names.every((t) => Object.hasOwn(tables, t) && Array.isArray(tables[t])),
    'INCOMPLETE',
    'Unexpected snapshot table set',
  );
  ensure(Object.values(meta.included).some(Boolean), 'INCOMPLETE', 'Empty backup');
  for (const folder of folders) {
    const present = meta.included[folder];
    ensure(
      meta.engine === 'sqlite' || (folder === 'root') === present,
      'INCOMPLETE',
      'PostgreSQL snapshots contain workspace records only',
    );
    ensure(
      present || files[folder].tables.every((t) => !tables[t].length),
      'INCOMPLETE',
      'Unexpected table data',
    );
  }
  let count = 0;
  for (const name of names) {
    count += tables[name].length;
    ensure(count <= maxRows, 'LIMIT', 'Snapshot exceeds the row limit');
    for (const row of tables[name]) validateRow(name, row);
  }
  return { ...meta, tables };
}
function namesMatch(actual: string[], expected: string[]) {
  ensure(
    actual.sort().join(',') === [...expected].sort().join(','),
    'INCOMPLETE',
    'Unrecognized or missing database tables',
  );
}
export function localReader(path: string) {
  checkPrivate(path, false);
  for (const ext of ['-journal', '-wal', '-shm']) {
    if (lstatSync(path + ext, { throwIfNoEntry: false })) checkPrivate(path + ext, false);
  }
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=2500; BEGIN;');
    const verified = db.prepare('PRAGMA integrity_check(1)').get();
    ensure(verified?.integrity_check === 'ok', 'CORRUPT', 'SQLite integrity check failed');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
export function pgClient(source: PgSource) {
  checkPrivate(source.socket);
  ensure(
    isAbsolute(source.socket) &&
      /^[a-zA-Z0-9_.-]+$/.test(source.database) &&
      /^[a-zA-Z0-9_.-]+$/.test(source.user),
    'BAD_SOURCE',
    'Use a private absolute PostgreSQL socket directory and explicit database and role names',
  );
  return new Client({
    host: realpathSync(source.socket),
    port: 5432,
    database: source.database,
    user: source.user,
    password: async () => {
      throw Error('Recovery tools require local socket authentication');
    },
    application_name: 'clinx-local-ops',
    ssl: false,
    connectionTimeoutMillis: 4000,
    statement_timeout: 30000,
    options: '-c search_path=public',
  });
}
export async function snapshot(source: Source): Promise<Snapshot> {
  let bytes = 0,
    count = 0;
  const included = { root: false, execution: false, delivery: false, skills: false };
  const omittedEntries = { root: 0, execution: 0, delivery: 0, skills: 0 };
  const tables = {} as Data;
  for (const table of tableNames) tables[table] = [];
  const add = (table: Table, row: Row) => {
    validateRow(table, row);
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    ensure(
      ++count <= maxRows && bytes < maxBytes - 1024,
      'LIMIT',
      'Snapshot exceeds the local inspection budget. Use a database-native backup.',
    );
    tables[table].push(row);
  };
  if ('state' in source) {
    checkPrivate(source.state);
    const opened: DatabaseSync[] = [];
    try {
      for (const folder of folders) {
        if (folder !== 'skills') checkLedgerFile(source.state, folder);
        const dir = folder === 'root' ? source.state : join(source.state, folder);
        if (!lstatSync(dir, { throwIfNoEntry: false })) continue;
        checkPrivate(dir);
        const { name, tables: names } = files[folder];
        const dbPath = join(dir, name);
        const exists = lstatSync(dbPath, { throwIfNoEntry: false });
        const known = new Set(exists ? ['', '-wal', '-journal', '-shm'].map((s) => name + s) : []);
        if (folder === 'root') {
          for (const sub of folders.slice(1)) known.add(sub);
          for (const role of ['root', 'delivery', 'execution'] as const)
            known.add(identityFile(role));
          if (lstatSync(join(dir, '.clinx-recovery'), { throwIfNoEntry: false })) {
            known.add('.clinx-recovery');
            known.add('verified.json');
          }
        }
        omittedEntries[folder] = readdirSync(dir).filter((entry) => !known.has(entry)).length;
        if (!exists) continue;
        const reader = localReader(dbPath);
        opened.push(reader);
        if (folder !== 'skills') verifyIdentity(reader, source.state, folder);
        included[folder] = true;
        namesMatch(
          reader
            .prepare(
              "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'",
            )
            .all()
            .map((r) => String(r.name)),
          folder === 'skills' ? names : [...names, identityTable],
        );
        for (const table of names) {
          const query = reader.prepare('SELECT * FROM ' + table);
          namesMatch(
            query.columns().map((c) => c.name),
            columns(table),
          );
          for (const row of query.iterate()) add(table, row as Row);
        }
      }
      ensure(
        Object.values(included).some(Boolean),
        'INCOMPLETE',
        'No managed databases in this state directory',
      );
    } finally {
      for (const reader of opened) reader.close();
    }
  } else {
    included.root = true;
    const client = pgClient(source);
    await client.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const inventory = await client.query(
        "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' AND left(tablename,3)='cx_'",
      );
      namesMatch(
        inventory.rows.map((v) => v.tablename),
        workspaceTables,
      );
      for (const table of workspaceTables) {
        await client.query(
          'DECLARE current_rows NO SCROLL CURSOR FOR SELECT * FROM public.' + table,
        );
        while (true) {
          const batch = await client.query('FETCH FORWARD 128 FROM current_rows');
          namesMatch(
            batch.fields.map((f) => f.name),
            columns(table),
          );
          for (const row of batch.rows) add(table, row);
          if (batch.rows.length < 128) break;
        }
        await client.query('CLOSE current_rows');
      }
      await client.query('COMMIT');
    } finally {
      await client.end();
    }
  }
  return {
    version: 1,
    engine: 'state' in source ? 'sqlite' : 'postgres',
    capturedAt: Date.now(),
    included,
    omittedEntries,
    tables,
  };
}
