import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { closeSync, openSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const digest = (value: unknown) => sha(JSON.stringify(value));

export function directory(input: string) {
  const path = resolve(input);
  if (!lstatSync(path).isDirectory()) throw Error('Expected a directory, not a link');
  return realpathSync(path);
}

/** Private local state. Transactions serialize edits from independent CLI processes. */
export class SkillStore {
  readonly root: string;
  private readonly db: DatabaseSync;
  constructor(input: string) {
    const root = resolve(input);
    function ensureLive(path: string) {
      if (
        ['.', '..'].some((dir) =>
          lstatSync(join(path, dir, '.clinx-recovery'), { throwIfNoEntry: false }),
        )
      )
        throw Error('Inspect restored skills offline before activating the library');
    }
    ensureLive(root);
    if (!lstatSync(root, { throwIfNoEntry: false }))
      mkdirSync(root, { recursive: true, mode: 0o700 });
    this.root = directory(root);
    ensureLive(this.root);
    const stat = statSync(this.root);
    if (
      process.platform !== 'win32' &&
      ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
    )
      throw Error('Choose a private skills state directory owned by you (0700)');
    const file = join(this.root, 'library.sqlite');
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      const existing = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (
        existing &&
        (!existing.isFile() ||
          existing.nlink !== 1 ||
          (process.platform !== 'win32' &&
            (existing.uid !== process.getuid?.() || existing.mode & 0o077)))
      )
        throw Error('Unexpected skills state file');
    }
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const probe = new DatabaseSync(file, { readOnly: true });
      try {
        if (
          !probe
            .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='skills'")
            .get()
        )
          throw Error('State file is not a skills library');
      } finally {
        probe.close();
      }
    }
    this.db = new DatabaseSync(file);
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS skills (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind,id)) STRICT',
    );
  }
  close() {
    this.db.close();
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  has(kind: string, id: string) {
    return !!this.db.prepare('SELECT 1 FROM skills WHERE kind=? AND id=?').get(kind, id);
  }
  get<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM skills WHERE kind=? AND id=?').get(kind, id);
    return row ? (JSON.parse(String(row.value)) as T) : undefined;
  }
  all<T>(kind: string): T[] {
    return this.db
      .prepare('SELECT value FROM skills WHERE kind=? ORDER BY id')
      .all(kind)
      .map((row) => JSON.parse(String(row.value)) as T);
  }
  put(kind: string, id: string, value: unknown) {
    this.db
      .prepare(
        'INSERT INTO skills(kind,id,value) VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value',
      )
      .run(kind, id, JSON.stringify(value));
  }
  remove(kind: string, id: string) {
    this.db.prepare('DELETE FROM skills WHERE kind=? AND id=?').run(kind, id);
  }
}
