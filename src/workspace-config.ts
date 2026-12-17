import { chmod, chown, lstat, realpath, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { boundedPath, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { validateConfig } from './schema.js';

export async function currentConfiguration(root: string) {
  root = await realpath(root);
  const path = await boundedPath(root, 'clinx.config.json');
  const bytes = await readBounded(path);
  let original: unknown;
  try {
    original = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new SyntaxError('Invalid JSON in clinx.config.json; inspect the file locally');
  }
  const config = validateConfig(original);
  return {
    root,
    path,
    bytes,
    original: original as Record<string, unknown>,
    config,
    digest: sha256(bytes),
  };
}

// Caller holds the workspace writer lock. Preserve raw fields and previous bytes.
export async function replaceConfiguration(
  state: Awaited<ReturnType<typeof currentConfiguration>>,
  next: Record<string, unknown>,
  reason: string,
  subject: { check: string } | { source: string } | { definition: string },
) {
  const info = await lstat(state.path);
  if (typeof process.getuid === 'function' && info.uid !== process.getuid())
    throw new Error(
      'Configuration is owned by another user; preserve its ownership and edit through its owner',
    );
  const revision = randomUUID(),
    relativeHistory = `.clinx/config-revisions/${revision}.json`;
  await makePrivateDir(state.root, '.clinx/config-revisions');
  const history = await boundedPath(state.root, relativeHistory, true);
  const temporary = await boundedPath(state.root, `.clinx-config-${revision}.tmp`, true);
  const replacement = JSON.stringify(next, null, 2) + '\n';
  // A prepared record retains the exact previous bytes even if publication is
  // interrupted. Its presence is not proof that the configuration was replaced.
  const record = {
    version: 1,
    phase: 'prepared',
    createdAt: new Date().toISOString(),
    ...subject,
    reason,
    previousDigest: state.digest,
    nextDigest: sha256(replacement),
    previousText: state.bytes.toString('utf8'),
    previousMode: info.mode & 0o777,
    previousUid: info.uid,
    previousGid: info.gid,
  };
  try {
    await writeNew(temporary, replacement);
    if (typeof process.getuid === 'function') await chown(temporary, info.uid, info.gid);
    await chmod(temporary, info.mode & 0o777);
    await writeNew(history, JSON.stringify(record, null, 2) + '\n');
    const latest = await lstat(await boundedPath(state.root, 'clinx.config.json'));
    if (
      latest.dev !== info.dev ||
      latest.ino !== info.ino ||
      latest.mode !== info.mode ||
      latest.uid !== info.uid ||
      latest.gid !== info.gid ||
      !(await readBounded(state.path)).equals(state.bytes)
    )
      throw new Error(
        'Workspace configuration changed since inspection; external changes were preserved',
      );
    // Participating writers share the lock. External writers can still race the
    // final comparison and rename, as with task revisions; this is not a CAS filesystem.
    await rename(temporary, state.path);
    return {
      path: 'clinx.config.json',
      unchanged: false,
      revision: relativeHistory,
    };
  } finally {
    try {
      await unlink(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
