import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  fsyncSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { readBounded } from '../evidence.js';
import { initializeEmptyExecutionLedger } from '../execution/ledger.js';
import { bytesHash, digest, ensure } from '../identity.js';
import { identityFile } from '../storage/identity.js';
import { Journal } from '../delivery/journal.js';
import { SkillStore } from '../skills/storage.js';
import { LocalDatabase, TeamDatabase } from '../storage/database.js';
import { inspectSnapshot, tableManifest } from './health.js';
import { reconcileObservations } from './observation-privacy.js';
import {
  columns,
  checkPrivate,
  executionTables,
  deliveryTables,
  skillsTables,
  maxBytes,
  parseSnapshot,
  pgClient,
  snapshot,
  workspaceTables,
  type Source,
  type Snapshot,
  type Table,
  type PgSource,
} from './snapshot.js';

function sync(path: string) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function create(path: string, content: string | Buffer) {
  writeFileSync(path, content, { flag: 'wx', mode: 0o600, flush: true });
}
const archiveName = 'snapshot.json';
function checkQuiescent(health: ReturnType<typeof inspectSnapshot>) {
  ensure(!health.skills?.pending, 'BUSY', 'Resolve pending Skill operations before backup');
  ensure(
    !health.execution?.live && !health.delivery?.running,
    'BUSY',
    'Stop active writers and inspect outstanding operations before backup',
  );
}
export async function backup(source: Source, path: string) {
  const image = await snapshot(source);
  const health = inspectSnapshot(image);
  checkQuiescent(health);
  const bytes = Buffer.from(JSON.stringify(image));
  ensure(bytes.length <= maxBytes, 'LIMIT', 'Archive exceeds supported size');
  const sha256 = bytesHash(bytes);
  mkdirSync(path, { mode: 0o700 });
  const file = join(path, archiveName);
  create(file, bytes);
  sync(path);
  ensure(
    bytesHash(await readBounded(file, maxBytes)) === sha256,
    'DAMAGED',
    'Backup readback failed',
  );
  return {
    sha256,
    health,
    bytes: bytes.length,
    tables: tableManifest(image.tables),
    warning:
      'Private plaintext. Keep the digest independently. Only listed databases were copied. Review omittedEntries and back up other files separately.',
  };
}
export async function readArchive(path: string, sha256: string) {
  checkPrivate(path);
  const file = join(path, archiveName);
  checkPrivate(file, false);
  const bytes = await readBounded(file, maxBytes);
  ensure(
    bytesHash(bytes) === sha256,
    'DAMAGED',
    'Backup digest does not match the supplied independent value',
  );
  const image = parseSnapshot(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)));
  const health = inspectSnapshot(image);
  checkQuiescent(health);
  return { image, health, manifest: tableManifest(image.tables) };
}
export async function verifyBackup(path: string, sha256: string) {
  const { health, manifest } = await readArchive(path, sha256);
  return { sha256, health, tables: manifest };
}
function populate(file: string, tables: Table[], source: Snapshot) {
  const db = new DatabaseSync(file, { allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    for (const table of tables) {
      const fields = columns(table);
      const command = db.prepare(
        'INSERT INTO ' +
          table +
          ' (' +
          fields.join(',') +
          ') VALUES (' +
          fields.map(() => '?').join(',') +
          ')',
      );
      for (const row of source.tables[table]) command.run(...fields.map((k) => row[k]!));
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}
async function sqliteRestore(path: string, image: Snapshot) {
  const stage = mkdtempSync(join(path, '.stage-'));
  if (image.included.root) {
    await new LocalDatabase(stage).close();
    populate(join(stage, 'workspace.sqlite'), workspaceTables, image);
    renameSync(join(stage, 'workspace.sqlite'), join(path, 'workspace.sqlite'));
  }
  if (image.included.skills) {
    new SkillStore(join(stage, 'skills')).close();
    populate(join(stage, 'skills', 'library.sqlite'), skillsTables, image);
    renameSync(join(stage, 'skills'), join(path, 'skills'));
  }
  if (image.included.delivery) {
    new Journal(stage, 'local', 'self').close();
    populate(join(stage, 'delivery', 'requests.sqlite'), deliveryTables, image);
    renameSync(join(stage, 'delivery'), join(path, 'delivery'));
  }
  if (image.included.execution) {
    initializeEmptyExecutionLedger(stage);
    populate(join(stage, 'execution', 'operations.sqlite'), executionTables, image);
    renameSync(join(stage, 'execution'), join(path, 'execution'));
  }
  for (const role of ['root', 'delivery', 'execution'] as const) {
    if (image.included[role])
      renameSync(join(stage, identityFile(role)), join(path, identityFile(role)));
  }
  rmSync(stage, { recursive: true, force: false });
  return snapshot({ state: path });
}
function pgTool(bin: string, tool: string, args: string[]) {
  const result = spawnSync(join(bin, tool), args, {
    stdio: 'ignore',
    timeout: 90000,
    killSignal: 'SIGKILL',
    env: { PATH: bin + ':/usr/bin:/bin', LC_ALL: 'C' },
  });
  ensure(
    !result.error && result.status === 0,
    'PG_TOOL',
    tool + ' failed. The recovery directory remains sealed.',
  );
}
async function postgresRestore(path: string, image: Snapshot, bin: string) {
  const data = join(path, 'cluster');
  const source: PgSource = {
    socket: mkdtempSync('/tmp/clinx-recovery-'),
    database: 'postgres',
    user: 'clinx_recovery',
  };
  const control = (...args: string[]) => pgTool(bin, 'pg_ctl', ['-D', data, '-w', ...args]);
  let started = false;
  try {
    pgTool(bin, 'initdb', [
      '--no-locale',
      '-E',
      'UTF8',
      '--auth-local=trust',
      '--auth-host=reject',
      '-D',
      data,
      '-U',
      source.user,
    ]);
    // Even a later manual start must opt in to exposing any socket.
    appendFileSync(
      join(data, 'postgresql.conf'),
      "\nlisten_addresses = ''\nunix_socket_directories = ''\n",
      { flush: true },
    );
    control(
      '-l',
      join(path, 'postgres.log'),
      '-o',
      "-c listen_addresses='' -k " + source.socket,
      'start',
    );
    started = true;
    const pg = pgClient(source);
    await pg.connect();
    try {
      const check = await pg.query(
        "SELECT current_setting('data_directory') AS root, inet_server_addr() AS ip",
      );
      const { realpathSync } = await import('node:fs');
      ensure(
        !check.rows[0].ip && realpathSync(check.rows[0].root) === realpathSync(data),
        'WRONG_CLUSTER',
        'Recovery cluster identity mismatch',
      );
      const db = await TeamDatabase.open(
        'postgresql://' +
          source.user +
          '@localhost:5432/postgres?host=' +
          encodeURIComponent(source.socket),
        true,
      );
      await db.close();
      await pg.query('BEGIN');
      for (const table of workspaceTables) {
        const fields = columns(table);
        for (const row of image.tables[table]) {
          await pg.query(
            'INSERT INTO public.' +
              table +
              ' (' +
              fields.join(',') +
              ') VALUES (' +
              fields.map((_, i) => '$' + (i + 1)).join(',') +
              ')',
            fields.map((k) => row[k]!),
          );
        }
      }
      await pg.query('COMMIT');
      await pg.query('ALTER DATABASE postgres SET default_transaction_read_only = on');
      return await snapshot(source);
    } finally {
      await pg.end();
    }
  } finally {
    if (started || existsSync(join(data, 'postmaster.pid'))) control('-m', 'fast', 'stop');
    rmSync(source.socket, { recursive: true, force: true });
  }
}
export async function restore(
  path: string,
  sha256: string,
  destination: string,
  pgBin?: string,
  privacy?: { path: string; sha256: string },
) {
  const base = await readArchive(path, sha256);
  ensure(
    !privacy || base.image.included.skills,
    'PRIVACY',
    'Recovery requires an archived SQLite Skill library for --privacy-from',
  );
  const reduction = privacy
    ? reconcileObservations(base.image, (await readArchive(privacy.path, privacy.sha256)).image)
    : undefined;
  const image = reduction?.image ?? base.image;
  const manifest = reduction ? tableManifest(image.tables) : base.manifest;
  const observationPrivacy = reduction
    ? { ...reduction.summary, sha256: privacy!.sha256 }
    : { status: image.included.skills ? 'unchecked' : 'not-included' };
  ensure(
    image.engine === 'postgres' ? pgBin && isAbsolute(pgBin) : !pgBin,
    'RECOVERY_TARGET',
    'Only PostgreSQL recovery needs an absolute trusted --pg-bin directory',
  );
  const target = resolve(destination);
  mkdirSync(target, { mode: 0o700 });
  create(
    join(target, '.clinx-recovery'),
    JSON.stringify({
      version: 1,
      sha256,
      engine: image.engine,
      observationPrivacy,
      started: Date.now(),
    }),
  );
  sync(target);
  const restored =
    image.engine === 'postgres'
      ? await postgresRestore(target, image, pgBin!)
      : await sqliteRestore(target, image);
  const health = inspectSnapshot(restored);
  ensure(
    digest(restored.included) === digest(image.included) &&
      digest(tableManifest(restored.tables)) === digest(manifest),
    'INCOMPLETE',
    'Restored table verification failed. Remain sealed.',
  );
  create(
    join(target, 'verified.json'),
    JSON.stringify({ sha256, manifest, observationPrivacy, verified: Date.now() }),
  );
  sync(target);
  return {
    sha256,
    health,
    sealed: true,
    verified: true,
    omittedAtSource: image.omittedEntries,
    observationPrivacy,
    next:
      (image.included.skills
        ? privacy
          ? 'Review Skill observation stops and deletions after the newer snapshot. '
          : 'Later Skill observation stops and deletions are unchecked. Keep sealed until reconciled. '
        : '') +
      'Audit old writers, grants, revoked memberships, outstanding effects and missing external content before promotion. Reconcile later withdrawals, new deliveries, archives and grant changes before enabling file sharing. See docs/operations.md.',
  };
}
