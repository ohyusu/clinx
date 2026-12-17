import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensure } from '../identity.js';

// Independent ledgers are created lazily. Keep a second copy of each identity
// outside its directory, so removing the directory cannot reset reservations.
const paths = {
  root: 'workspace.sqlite',
  delivery: 'delivery/requests.sqlite',
  execution: 'execution/operations.sqlite',
};
type Role = keyof typeof paths;
export const identityTable = 'clinx_identity';
export const identityFile = (role: Role) => '.clinx-' + role + '.id';

function intact(ok: unknown): asserts ok {
  ensure(
    ok,
    'STATE_CHANGED',
    'Check the original workspace, ledger and identity files together before continuing.',
    409,
  );
}
function marker(root: string, role: Role) {
  const path = join(root, identityFile(role));
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  intact(
    info.isFile() &&
      info.nlink === 1 &&
      info.size === 36 &&
      !(info.mode & 0o077) &&
      (process.getuid === undefined || info.uid === process.getuid()),
  );
  return readFileSync(path, 'utf8');
}

export function checkLedgerFile(root: string, role: Role) {
  const file = join(root, paths[role]);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) intact(marker(root, role) === null);
  return !!info;
}

export function verifyIdentity(db: DatabaseSync, root: string, role: Role) {
  const expected = marker(root, role);
  intact(
    expected &&
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='clinx_identity'").get(),
  );
  const rows = db.prepare('SELECT * FROM clinx_identity LIMIT 2').all();
  intact(
    rows.length === 1 &&
      Object.keys(rows[0]!).length === 2 &&
      rows[0]!.role === role &&
      rows[0]!.identity === expected,
  );
}

export function bindIdentity(db: DatabaseSync, root: string, role: Role) {
  const active = () => intact(!lstatSync(join(root, '.clinx-recovery'), { throwIfNoEntry: false }));
  active();
  // During first use the marker becomes visible before its SQLite transaction
  // commits. Only an empty schema needs to wait for that writer. An established
  // ledger must pass verification immediately, without acquiring a write lock.
  const published = lstatSync(join(root, identityFile(role)), { throwIfNoEntry: false });
  const populated = () => db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get();
  if (populated()) {
    verifyIdentity(db, root, role);
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    active();
    if (marker(root, role) === null) {
      intact(!published && !populated());
      const id = randomUUID();
      db.exec('CREATE TABLE clinx_identity(role TEXT PRIMARY KEY, identity TEXT NOT NULL) STRICT');
      db.prepare('INSERT INTO clinx_identity VALUES (?,?)').run(role, id);
      // A crash before commit leaves the marker in place. An incomplete
      // initialization needs inspection and cannot silently rebind a ledger.
      writeFileSync(join(root, identityFile(role)), id, { flag: 'wx', mode: 0o600, flush: true });
      const fd = openSync(root, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    verifyIdentity(db, root, role);
    active();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function inspectDeliveryLedgers(root: string) {
  for (const role of ['delivery', 'execution'] as const) {
    if (!checkLedgerFile(root, role)) continue;
    const file = join(root, paths[role]);
    const info = lstatSync(file);
    const dir = lstatSync(join(root, role));
    intact(
      dir.isDirectory() &&
        info.isFile() &&
        info.nlink === 1 &&
        [dir, info].every((item) => item.uid === process.getuid?.() && !(item.mode & 0o077)),
    );
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const log = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (log)
        intact(
          log.isFile() && log.nlink === 1 && log.uid === process.getuid?.() && !(log.mode & 0o077),
        );
    }
    const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500');
      verifyIdentity(db, root, role);
    } finally {
      db.close();
    }
  }
}
