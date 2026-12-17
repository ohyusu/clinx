import { chmod, lstat, mkdir, mkdtemp, open, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { boundedPath, canonical, MAX_FILE_BYTES, readBounded, sha256, writeNew } from './files.js';
import { TeamStoreError } from './team-store.js';

export const LOCAL_CATALOG_DIRECTORY = '.clinx/product-catalog';
const markerPath = LOCAL_CATALOG_DIRECTORY + '/sqlite-migration.json';
const databaseDirectory = LOCAL_CATALOG_DIRECTORY + '/sqlite';
const databaseName = 'catalog.sqlite';
const applicationId = 0x434c4e58;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const markerSchema = z.strictObject({
  version: z.literal(1),
  migrationDigest: digest,
  stage: z.string().regex(/^\.sqlite-stage-[A-Za-z0-9]{6}$/),
});
type Marker = z.infer<typeof markerSchema>;
export type CatalogSqlite = { file: string; migrationDigest: string };
type Authority =
  | { state: 'files' }
  | { state: 'pending'; marker: Marker; staged: CatalogSqlite }
  | { state: 'sqlite'; marker: Marker; database: CatalogSqlite };
export type CatalogImport = {
  index: Buffer;
  transactions: ReadonlyMap<string, Buffer>;
  migrationDigest: string;
};

function invalid(message = 'The local catalog storage needs inspection before use.'): never {
  throw new TeamStoreError(500, 'invalid_store', message);
}
function conflict(message: string): never {
  throw new TeamStoreError(409, 'conflict', message);
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
async function entry(root: string, relative: string, directory: boolean) {
  try {
    const path = await boundedPath(root, relative);
    const info = await lstat(path);
    const uid = process.getuid?.();
    if (
      (directory ? !info.isDirectory() : !info.isFile()) ||
      info.isSymbolicLink() ||
      (info.mode & 0o077) !== 0 ||
      (uid !== undefined && info.uid !== uid)
    )
      invalid('The local catalog requires private, user-owned storage.');
    return path;
  } catch (error) {
    if (missing(error)) return null;
    if (error instanceof TeamStoreError) throw error;
    return invalid();
  }
}
async function sync(path: string) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function checkedDatabase(root: string, directory: string, migrationDigest: string) {
  if (!(await entry(root, directory, true)))
    return invalid('The selected SQLite catalog directory is missing.');
  const file = await entry(root, directory + '/' + databaseName, false);
  if (!file)
    return invalid(
      'The selected SQLite catalog database is missing. Restore the database; do not reactivate the old catalog.',
    );
  // The rollback journal is SQLite-owned; never follow a substituted sidecar.
  await entry(root, directory + '/' + databaseName + '-journal', false);
  if (
    (await entry(root, directory + '/' + databaseName + '-wal', false)) ||
    (await entry(root, directory + '/' + databaseName + '-shm', false))
  )
    return invalid('Unexpected SQLite journal mode. Inspect the catalog locally.');
  return { file, migrationDigest };
}

/** One immutable migration intent fences the old writer before activation.
 * A missing final database is never reconstructed from the historical JSON. */
export async function catalogAuthority(root: string): Promise<Authority> {
  const markerFile = await entry(root, markerPath, false);
  const final = await entry(root, databaseDirectory, true);
  if (!markerFile) {
    if (final)
      return invalid('The SQLite catalog has no migration intent. Inspect the original storage.');
    return { state: 'files' };
  }
  let marker: Marker;
  try {
    marker = markerSchema.parse(JSON.parse((await readBounded(markerFile, 8192)).toString('utf8')));
  } catch {
    return invalid('The local catalog migration intent is invalid.');
  }
  const stage = LOCAL_CATALOG_DIRECTORY + '/' + marker.stage;
  if (final) {
    if (await entry(root, stage, true))
      return invalid('The catalog has conflicting migration directories.');
    return {
      state: 'sqlite',
      marker,
      database: await checkedDatabase(root, databaseDirectory, marker.migrationDigest),
    };
  }
  if (!(await entry(root, stage, true)))
    return invalid(
      'The SQLite catalog and its original migration stage are missing. Restore from backup; the JSON archive is not authoritative.',
    );
  return {
    state: 'pending',
    marker,
    staged: await checkedDatabase(root, stage, marker.migrationDigest),
  };
}

export async function localCatalogSqlite(
  root: string,
  directory: string,
): Promise<CatalogSqlite | null> {
  if (directory !== LOCAL_CATALOG_DIRECTORY) return null;
  const authority = await catalogAuthority(root);
  if (authority.state === 'pending')
    throw new TeamStoreError(
      409,
      'migration_pending',
      'The local catalog is waiting for its exact reviewed migration to finish.',
    );
  return authority.state === 'sqlite' ? authority.database : null;
}

async function database<T>(
  selected: CatalogSqlite,
  readOnly: boolean,
  fn: (db: DatabaseSync) => T,
): Promise<T> {
  let db: DatabaseSync | undefined;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const before = await lstat(selected.file);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.mode & 0o077 ||
      (process.getuid !== undefined && before.uid !== process.getuid())
    )
      return invalid('The selected SQLite catalog must remain a private regular file.');
    db = new DatabaseSync(selected.file, {
      readOnly,
      timeout: 0,
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
    });
    const after = await lstat(selected.file);
    if (before.dev !== after.dev || before.ino !== after.ino)
      return invalid('The selected SQLite catalog file changed during opening.');
    db.exec('PRAGMA trusted_schema = OFF');
    if (readOnly) db.exec('PRAGMA query_only = ON');
    const app = db.prepare('PRAGMA application_id').get();
    const version = db.prepare('PRAGMA user_version').get();
    if (app?.application_id !== applicationId || version?.user_version !== 1)
      return invalid('The SQLite catalog format is unsupported.');
    const meta = db.prepare('SELECT migration_digest FROM catalog_meta WHERE singleton = 1').get();
    if (meta?.migration_digest !== selected.migrationDigest)
      return invalid('The SQLite catalog does not match its migration intent.');
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete')
      return invalid('Unexpected SQLite catalog journal mode.');
    if (!readOnly) db.exec('PRAGMA synchronous = FULL');
    return fn(db);
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    // Driver messages can contain local paths and statements. Never echo them.
    if (
      typeof error === 'object' &&
      error &&
      'errcode' in error &&
      (Number(error.errcode) & 255) === 5
    )
      throw new TeamStoreError(
        423,
        'busy',
        'The local catalog is busy. Inspect the original request before retrying.',
      );
    return invalid(
      'The SQLite catalog could not be read or committed. Inspect storage and the original request.',
    );
  } finally {
    db?.close();
  }
}
function body(row: Record<string, unknown> | undefined): Buffer | null {
  if (!row) return null;
  if (!(row.body instanceof Uint8Array) || row.body.byteLength > MAX_FILE_BYTES)
    return invalid('A SQLite catalog record exceeds its byte or type boundary.');
  const bytes = Buffer.from(row.body);
  if (sha256(bytes) !== row.digest)
    return invalid('A SQLite catalog record failed its digest check.');
  return bytes;
}
function indexBytes(db: DatabaseSync): Buffer {
  const value = body(
    db
      .prepare(
        'SELECT CASE WHEN length(body) <= ? THEN body ELSE NULL END AS body, digest FROM catalog_index WHERE singleton = 1',
      )
      .get(MAX_FILE_BYTES),
  );
  if (!value) return invalid('The SQLite catalog has no index.');
  return value;
}
function requestBytes(db: DatabaseSync, requestId: string) {
  return body(
    db
      .prepare(
        'SELECT CASE WHEN length(body) <= ? THEN body ELSE NULL END AS body, digest FROM catalog_transactions WHERE request_id = ?',
      )
      .get(MAX_FILE_BYTES, requestId),
  );
}
export const sqliteCatalogIndex = (selected: CatalogSqlite) => database(selected, true, indexBytes);
export const sqliteCatalogRequest = (selected: CatalogSqlite, requestId: string) =>
  database(selected, true, (db) => requestBytes(db, requestId));

/** The request receipt and head transition share one short native transaction.
 * Business validation and any filesystem/host checks happen before this call. */
export async function commitSqliteCatalog(
  selected: CatalogSqlite,
  expectedIndex: Buffer | null,
  nextIndex: Buffer,
  requestId: string,
  expectedRequest: Buffer | null,
  nextRequest: Buffer,
) {
  if (!expectedIndex || nextIndex.length > MAX_FILE_BYTES || nextRequest.length > MAX_FILE_BYTES)
    return invalid('The SQLite catalog commit exceeds its expected bounds.');
  await database(selected, false, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!indexBytes(db).equals(expectedIndex))
        conflict('The product catalog changed. Reload before saving.');
      const existing = requestBytes(db, requestId);
      if (existing ? !expectedRequest?.equals(existing) : expectedRequest !== null)
        conflict('The original catalog request changed. Inspect it before saving.');
      if (!existing)
        db.prepare('INSERT INTO catalog_transactions(request_id,body,digest) VALUES(?,?,?)').run(
          requestId,
          nextRequest,
          sha256(nextRequest),
        );
      const update = db
        .prepare('UPDATE catalog_index SET body=?,digest=? WHERE singleton=1 AND digest=?')
        .run(nextIndex, sha256(nextIndex), sha256(expectedIndex));
      if (update.changes !== 1) conflict('The product catalog changed. Reload before saving.');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

/** Explicit re-application of the original migration permits SQLite's own
 * rollback journal recovery, but never reloads archived JSON as authority. */
export async function recoverSqliteCatalog(selected: CatalogSqlite) {
  await database(selected, false, (db) => {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      return invalid('The SQLite catalog failed its integrity check.');
    indexBytes(db);
  });
}
async function verifyImport(selected: CatalogSqlite, snapshot: CatalogImport) {
  await database(selected, true, (db) => {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      return invalid('The imported SQLite catalog failed its integrity check.');
    if (!indexBytes(db).equals(snapshot.index))
      return invalid('The imported catalog index differs from its source.');
    if (
      Number(db.prepare('SELECT count(*) AS count FROM catalog_transactions').get()?.count) !==
      snapshot.transactions.size
    )
      return invalid('The imported catalog transaction count differs from its source.');
    for (const [id, bytes] of snapshot.transactions)
      if (!requestBytes(db, id)?.equals(bytes))
        return invalid('An imported catalog receipt differs from its source.');
  });
}
async function createStage(root: string, snapshot: CatalogImport) {
  const parent = await boundedPath(root, LOCAL_CATALOG_DIRECTORY, true);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await entry(root, LOCAL_CATALOG_DIRECTORY, true);
  const stage = await mkdtemp(join(parent, '.sqlite-stage-'));
  try {
    await chmod(stage, 0o700);
    const file = join(stage, databaseName);
    const handle = await open(file, 'wx', 0o600);
    await handle.close();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { timeout: 0, enableDoubleQuotedStringLiterals: false });
    try {
      db.exec(`
        PRAGMA trusted_schema = OFF;
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = FULL;
        PRAGMA application_id = ${applicationId};
        PRAGMA user_version = 1;
        BEGIN IMMEDIATE;
        CREATE TABLE catalog_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), migration_digest TEXT NOT NULL) STRICT;
        CREATE TABLE catalog_index(singleton INTEGER PRIMARY KEY CHECK(singleton=1), body BLOB NOT NULL, digest TEXT NOT NULL) STRICT;
        CREATE TABLE catalog_transactions(request_id TEXT PRIMARY KEY, body BLOB NOT NULL, digest TEXT NOT NULL) STRICT;
      `);
      db.prepare('INSERT INTO catalog_meta VALUES(1,?)').run(snapshot.migrationDigest);
      db.prepare('INSERT INTO catalog_index VALUES(1,?,?)').run(
        snapshot.index,
        sha256(snapshot.index),
      );
      const insert = db.prepare('INSERT INTO catalog_transactions VALUES(?,?,?)');
      for (const [id, bytes] of snapshot.transactions) insert.run(id, bytes, sha256(bytes));
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    await verifyImport({ file, migrationDigest: snapshot.migrationDigest }, snapshot);
    await sync(file);
    await sync(stage);
    return stage;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

/** Caller holds the existing workspace writer lock and has re-audited legacy
 * history. Publish an immutable intent, then rename its private staged DB
 * directory in place. No updated client writes JSON after the intent exists. */
export async function activateSqliteCatalog(
  root: string,
  snapshot: CatalogImport,
  recheck: () => Promise<void>,
): Promise<boolean> {
  root = await realpath(root);
  const authority = await catalogAuthority(root);
  if (authority.state === 'sqlite') {
    if (authority.marker.migrationDigest !== snapshot.migrationDigest)
      conflict('A different local catalog migration is already active.');
    await sqliteCatalogIndex(authority.database);
    return false;
  }
  const parent = await boundedPath(root, LOCAL_CATALOG_DIRECTORY, true);
  let stage: string;
  if (authority.state === 'pending') {
    if (authority.marker.migrationDigest !== snapshot.migrationDigest)
      conflict('The original reviewed catalog migration no longer matches.');
    await verifyImport(authority.staged, snapshot);
    stage = await boundedPath(root, LOCAL_CATALOG_DIRECTORY + '/' + authority.marker.stage);
    await recheck();
  } else {
    stage = await createStage(root, snapshot);
    // Before intent publication a failed attempt has no authority. Once the
    // intent exists, retain its exact stage even on interruption.
    let published = false;
    try {
      await recheck();
      const marker = markerSchema.parse({
        version: 1,
        migrationDigest: snapshot.migrationDigest,
        stage: stage.slice(parent.length + 1),
      });
      await writeNew(await boundedPath(root, markerPath, true), canonical(marker) + '\n');
      published = true;
      await sync(parent);
      await sync(await boundedPath(root, '.clinx'));
      await sync(root);
    } finally {
      // writeNew can report an error after linking the complete marker. Do not
      // remove a stage that may now be referenced by that marker.
      if (!published && !(await entry(root, markerPath, false)))
        await rm(stage, { recursive: true, force: true });
    }
  }
  await rename(stage, await boundedPath(root, databaseDirectory, true));
  await sync(parent);
  await sync(await boundedPath(root, '.clinx'));
  await sync(root);
  return true;
}
