import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { digest, ensure, Fault, newId } from './identity.js';
import { Hash, Id } from './schema.js';
import { identityFile, verifyIdentity } from './storage/identity.js';

function intact(valid: unknown): asserts valid {
  ensure(
    valid,
    'STATE_CHANGED',
    'Check the original private workspace and local project notes before continuing.',
    409,
  );
}
function checked<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof Fault) throw error;
    // A parser or SQLite exception can include personal text or filesystem paths.
    throw new Fault('INVALID_STATE', 'Cannot read or update the private local project notes.', 409);
  }
}
function entry(path: string, directory = false, optional = false) {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!s && optional) return null;
  intact(
    s &&
      (directory ? s.isDirectory() : s.isFile() && s.nlink === 1n) &&
      !(s.mode & 0o077n) &&
      (process.getuid === undefined || Number(s.uid) === process.getuid()),
  );
  return [String(s.dev), String(s.ino)];
}
const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false });
function sidecars(path: string) {
  for (const suffix of ['-journal', '-wal', '-shm'])
    if (entry(path + suffix, false, true)) intact(exists(path));
}
function location(state: string) {
  const directory = entry(state, true);
  const root = realpathSync(state);
  intact(!exists(join(root, '.clinx-recovery')));
  const file = join(root, 'workspace.sqlite');
  sidecars(file);
  const marker = join(root, identityFile('root'));
  entry(marker);
  intact(lstatSync(marker).size === 36);
  const identity = z.uuid().parse(readFileSync(marker, 'utf8'));
  return { root, file, identity, seal: digest([root, directory, entry(file), identity]) };
}
function workspace(state: string, project?: string) {
  const status = location(state);
  // Keep SQLite's normal WAL checks even when the workspace is already open.
  const db = new DatabaseSync(status.file, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; BEGIN');
    verifyIdentity(db, status.root, 'root');
    if (project !== undefined)
      ensure(
        db.prepare('SELECT generation FROM cx_projects WHERE project=?').get(project)
          ?.generation === 0,
        'UNAVAILABLE',
        'Open an initialized personal project for local notes.',
        403,
      );
    intact(location(state).seal === status.seal);
    return status;
  } finally {
    db.close();
  }
}

const schema = [
  'CREATE TABLE note_identity(id TEXT PRIMARY KEY) STRICT',
  'CREATE TABLE project_bindings(project TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT',
  'CREATE TABLE notes(project TEXT NOT NULL, scope TEXT NOT NULL, slot TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project,scope,slot)) STRICT',
];
function openStore(state: string, write: boolean) {
  const { root, seal, identity } = workspace(state);
  const file = join(root, 'local-notes.sqlite');
  const marker = join(root, '.clinx-notes.id');
  sidecars(file);
  let create = false;
  if (!exists(file) && !exists(marker)) {
    if (!write) return { identity, db: null };
    try {
      closeSync(openSync(file, 'wx', 0o600));
      create = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stamp = () => digest([seal, entry(file)]);
  const original = stamp();
  if (!create && !exists(marker)?.size) {
    // Another process can own the new file before publishing its witness.
    // Wait briefly for publication, never adopt or rewrite an orphan.
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 20 && !exists(marker)?.size; i++) Atomics.wait(pause, 0, 0, 5);
  }
  function readMarker() {
    entry(marker);
    intact(lstatSync(marker).size === 100);
    const body = readFileSync(marker, 'utf8');
    intact(body.slice(0, 64) === original);
    return z.uuid().parse(body.slice(64));
  }
  const id = create ? newId() : readMarker();
  const db = new DatabaseSync(file, { readOnly: !write, allowExtension: false });
  const verify = () => {
    intact(location(state).seal === seal && stamp() === original && readMarker() === id);
    const definitions = db
      .prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name LIMIT 4")
      .all();
    intact(
      definitions.length === schema.length &&
        definitions.every((row) => schema.includes(String(row.sql))),
    );
    const ids = db.prepare('SELECT id FROM note_identity LIMIT 2').all();
    intact(ids.length === 1 && ids[0]!.id === id);
  };
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON',
    );
    if (create) {
      db.exec('BEGIN EXCLUSIVE');
      for (const statement of schema) db.exec(statement);
      db.prepare('INSERT INTO note_identity VALUES(?)').run(id);
      // Publish a separate witness so a removed database cannot become an empty draft.
      writeFileSync(marker, original + id, { flag: 'wx', mode: 0o600, flush: true });
      const fd = openSync(root, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      verify();
      db.exec('COMMIT');
    }
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    verify();
    return { identity, db, verify };
  } catch (error) {
    db.close();
    throw error;
  }
}

// These private preferences never enter the shared work ledger or its backups.
export function localTransaction<T>(
  state: string,
  write: boolean,
  fn: (db: DatabaseSync | null, identity: string) => T,
): T {
  const store = checked(() => openStore(resolve(state), write));
  if (!store.db) return fn(null, store.identity);
  const { db, identity, verify } = store;
  try {
    const result = fn(db, identity);
    checked(() => {
      verify();
      db.exec('COMMIT');
    });
    return result;
  } finally {
    // Closing an unfinished SQLite transaction rolls it back.
    db.close();
  }
}

const Draft = z
  .string()
  .min(1)
  .max(4000)
  .refine((s) => s.trim().length > 0)
  .nullable();
const Pin = z.union([
  z.strictObject({ work: Id, seq: z.int().positive() }),
  z.strictObject({ work: z.null(), seq: z.null() }),
]);
const metadata = { at: z.int().positive(), nonce: z.uuid() };
const RecordBody = z.discriminatedUnion('slot', [
  z.strictObject({ ...metadata, slot: z.literal('draft'), text: Draft }),
  z.strictObject({ ...metadata, slot: z.literal('pin'), value: Pin }),
]);
type Change = { expected: string } & (
  | { slot: 'draft'; text: string | null }
  | { slot: 'pin'; value: z.infer<typeof Pin> }
);
type View = {
  draft: { version: string; text: string | null; at: number | null };
  pin: { version: string; work: string | null; seq: number | null; at: number | null };
};

export class LocalNotes {
  private readonly seal: string;
  private closed = false;
  constructor(
    private readonly state: string,
    private readonly project: string,
    private readonly scope: string,
    private readonly guard?: (db: DatabaseSync | null) => string,
  ) {
    Id.parse(project);
    Hash.parse(scope);
    this.state = resolve(state);
    this.seal = checked(() => workspace(this.state, project).seal);
  }
  private access(change?: Change): View {
    ensure(!this.closed, 'CLOSED', 'Local notes closed');
    checked(() => intact(location(this.state).seal === this.seal));
    return checked(() =>
      localTransaction(this.state, !!change, (db, identity) => {
        intact(location(this.state).seal === this.seal);
        // Persist by physical project, but issue fresh edit versions after
        // a rebind. Read the link and the note under the same SQLite transaction.
        const revision = this.guard?.(db);
        const editVersion = (value: string) => (revision ? digest([revision, value]) : value);
        const version = (slot: string, raw: string | null) =>
          digest([identity, this.project, this.scope, slot, raw]);
        const result: View = {
          draft: { version: editVersion(version('draft', null)), text: null, at: null },
          pin: { version: editVersion(version('pin', null)), work: null, seq: null, at: null },
        };
        if (!db) return result;
        const rows = db
          .prepare('SELECT slot,version,body FROM notes WHERE project=? AND scope=? LIMIT 3')
          .all(this.project, this.scope);
        intact(rows.length <= 2);
        for (const row of rows) {
          intact(
            typeof row.body === 'string' &&
              row.body.length <= 30000 &&
              typeof row.slot === 'string' &&
              row.version === version(row.slot, row.body),
          );
          const item = RecordBody.parse(JSON.parse(row.body));
          intact(item.slot === row.slot);
          const base = { version: editVersion(row.version as string), at: item.at };
          if (item.slot === 'draft') result.draft = { ...base, text: item.text };
          else result.pin = { ...base, ...item.value };
        }
        if (change) {
          const { expected, slot } = change;
          ensure(
            expected === result[slot].version,
            'STALE',
            'Local notes changed. Keep your edits and check the latest version.',
            409,
          );
          const at = Date.now();
          const raw = JSON.stringify({
            slot,
            at,
            nonce: newId(),
            ...(slot === 'draft' ? { text: change.text } : { value: change.value }),
          });
          const stored = version(slot, raw);
          const base = { version: editVersion(stored), at };
          db.prepare(
            'INSERT INTO notes VALUES(?,?,?,?,?) ON CONFLICT(project,scope,slot) DO UPDATE SET version=excluded.version,body=excluded.body',
          ).run(this.project, this.scope, slot, stored, raw);
          // A cleared slot keeps a fresh version. An old tab cannot restore it.
          if (slot === 'draft') result.draft = { ...base, text: change.text };
          else result.pin = { ...base, ...change.value };
        }
        return result;
      }),
    );
  }
  read() {
    return this.access();
  }
  draft(expected: string, text: string | null) {
    return this.access({ slot: 'draft', expected: Hash.parse(expected), text: Draft.parse(text) });
  }
  pin(expected: string, work: string | null, seq: number | null) {
    return this.access({
      slot: 'pin',
      expected: Hash.parse(expected),
      value: Pin.parse({ work, seq }),
    });
  }
  close() {
    this.closed = true;
  }
}
