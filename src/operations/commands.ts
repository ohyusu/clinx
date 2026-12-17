import { resolve } from 'node:path';
import { auditPage, auditSections } from './audit.js';
import { backup, restore, verifyBackup, readArchive } from './recovery.js';
import { snapshot, type Source } from './snapshot.js';
import { inspectSnapshot } from './health.js';

export const operationsHelp = `clinx ops health --state PRIVATE_DIR
clinx ops backup --state PRIVATE_DIR --to NEW_BACKUP_DIR
clinx ops verify --from BACKUP_DIR --digest SHA256
clinx ops audit --from BACKUP_DIR --digest SHA256 --section ${auditSections} [--offset N] [--limit N]
clinx ops restore --from BACKUP_DIR --digest SHA256 --to NEW_DIR
  [--pg-bin ABSOLUTE_DIR | --privacy-from NEWER_BACKUP_DIR --privacy-digest SHA256]
Use a newer archive of the same SQLite Skill library to enforce later observation stops and deletions.
To read a local PostgreSQL cluster, replace --state with --pg-socket PRIVATE_DIR --database NAME --user ROLE.
These are offline operator tools. Backups contain private plaintext. Store the SHA-256 independently.
Restore creates a sealed destination. It never replays work or reuses a target database.`;

export async function operationsCommand(args: string[]): Promise<unknown> {
  const [action, ...tokens] = args;
  if (!action || action === '--help' || action === 'help') return operationsHelp;
  const flags = new Map<string, string>();
  while (tokens.length) {
    const name = tokens.shift()!,
      value = tokens.shift();
    if (!name.startsWith('--') || !value || value.startsWith('--') || flags.has(name))
      throw Error(operationsHelp);
    flags.set(name, value);
  }
  const take = (name: string) => {
    const value = flags.get(name);
    if (!value) throw Error('Missing ' + name);
    flags.delete(name);
    return value;
  };
  const done = () => {
    if (flags.size) throw Error(operationsHelp);
  };
  if (action === 'health' || action === 'backup') {
    const source: Source = flags.has('--state')
      ? { state: resolve(take('--state')) }
      : {
          socket: resolve(take('--pg-socket')),
          database: take('--database'),
          user: take('--user'),
        };
    const target = action === 'backup' ? resolve(take('--to')) : undefined;
    done();
    if (target) return backup(source, target);
    return inspectSnapshot(await snapshot(source));
  }
  if (action === 'restore' || action === 'verify' || action === 'audit') {
    const input = resolve(take('--from')),
      hash = take('--digest');
    if (action === 'audit') {
      const section = take('--section'),
        offset = flags.has('--offset') ? Number(take('--offset')) : 0,
        limit = flags.has('--limit') ? Number(take('--limit')) : 25;
      done();
      return {
        sha256: hash,
        ...auditPage((await readArchive(input, hash)).image, section, offset, limit),
      };
    }
    if (action === 'verify') {
      done();
      return verifyBackup(input, hash);
    }
    const target = resolve(take('--to')),
      bin = flags.has('--pg-bin') ? take('--pg-bin') : undefined;
    const privacy =
      flags.has('--privacy-from') || flags.has('--privacy-digest')
        ? { path: resolve(take('--privacy-from')), sha256: take('--privacy-digest') }
        : undefined;
    done();
    return restore(input, hash, target, bin, privacy);
  }
  throw Error(operationsHelp);
}
