import { randomUUID } from 'node:crypto';
import { rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { boundedPath, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { CliError } from './output.js';

export const bundledSkillNames = ['clinx-delivery', 'clinx-knowledge'] as const;
type FileChange = { path: string; before: Buffer | null; after: Buffer | null };

export async function optionalFile(root: string, path: string): Promise<Buffer | null> {
  try {
    return await readBounded(await boundedPath(root, path, true));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export const equal = (a: Buffer | null, b: Buffer | null) =>
  a === null ? b === null : b !== null && a.equals(b);
async function replace(root: string, path: string, before: Buffer | null, after: Buffer | null) {
  if (!equal(await optionalFile(root, path), before))
    throw new CliError(
      'INSTALLATION_CHANGED',
      'File changed during operation: ' + path,
      'Stop concurrent editors/writers, inspect the file and preview again.',
    );
  if (equal(before, after)) return;
  if (!after) {
    await unlink(await boundedPath(root, path));
    return;
  }
  await makePrivateDir(root, dirname(path));
  if (!before) {
    await writeNew(await boundedPath(root, path, true), after);
    return;
  }
  const staged = path + '.' + randomUUID() + '.tmp';
  await writeNew(await boundedPath(root, staged, true), after);
  try {
    if (!equal(await optionalFile(root, path), before))
      throw new Error('File changed during operation: ' + path);
    await rename(await boundedPath(root, staged), await boundedPath(root, path));
  } finally {
    try {
      await unlink(await boundedPath(root, staged, true));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
export async function applyFileChanges(
  root: string,
  action: string,
  changes: FileChange[],
  verify?: () => Promise<void>,
  writer: typeof replace = replace,
) {
  const backup = changes.some((c) => c.before) ? '.clinx/install/backups/' + randomUUID() : null;
  if (backup) {
    for (const change of changes.filter((c) => c.before)) {
      await makePrivateDir(root, backup + '/' + dirname(change.path));
      await writeNew(await boundedPath(root, backup + '/' + change.path, true), change.before!);
    }
    await writeNew(
      await boundedPath(root, backup + '/operation.json', true),
      JSON.stringify(
        {
          action,
          files: changes.map((c) => ({
            path: c.path,
            before: c.before ? sha256(c.before) : null,
            after: c.after ? sha256(c.after) : null,
          })),
        },
        null,
        2,
      ),
    );
  }
  const completed: typeof changes = [];
  try {
    for (const change of changes) {
      await writer(root, change.path, change.before, change.after);
      completed.push(change);
    }
    await verify?.();
  } catch (error) {
    const unrestored: string[] = [];
    for (const change of completed.reverse()) {
      try {
        await writer(root, change.path, change.after, change.before);
      } catch {
        unrestored.push(change.path);
      }
    }
    throw new CliError(
      'INSTALLATION_WRITE_FAILED',
      'Installation write failed: ' + (error instanceof Error ? error.message : String(error)),
      (unrestored.length
        ? 'Restore after inspection: ' + unrestored.join(', ') + '. '
        : 'Completed file changes were rolled back. ') +
        (backup
          ? 'Original files are in ' + backup + '. '
          : 'Inspect any remaining empty directories. ') +
        'A crash or concurrent external writer requires manual reconciliation.',
    );
  }
  return backup;
}
