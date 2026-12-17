// Byte observations for the local pilot, not a sandbox or a signed attestation.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, readlink } from 'node:fs/promises';
import { join } from 'node:path';

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const ordered = (hashes) =>
  Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
export const manifestDigest = (hashes) => sha(JSON.stringify(ordered(hashes)));

export async function readMaterial(path, maximum = 32 * 1024 * 1024) {
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > maximum)
      throw new Error('Unsupported or oversized material');
    const buffer = Buffer.alloc(before.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await file.stat();
    if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new Error('Material changed during capture');
    return buffer.subarray(0, size);
  } finally {
    await file.close();
  }
}

// Preserve the preparation manifest's link representation. The link target's
// contents and read-only enforcement are not established by this observation.
export async function snapshotFiles(
  root,
  { ignoreRoot = [], skipGit = false, allowLinks = true } = {},
) {
  if (!(await lstat(root)).isDirectory()) throw new Error('Expected a real material directory');
  const hashes = Object.create(null);
  const ignored = new Set(ignoreRoot);
  let count = 0,
    bytes = 0;
  async function walk(directory, prefix = '', depth = 0) {
    if (depth > 32) throw new Error('Material depth limit reached');
    const stream = await opendir(directory);
    for await (const entry of stream) {
      if (++count > 8192) throw new Error('Material entry limit reached');
      if ((!prefix && ignored.has(entry.name)) || (skipGit && entry.name === '.git')) continue;
      const path = join(directory, entry.name);
      const name = prefix + entry.name;
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) {
        if (!allowLinks) throw new Error('Candidate contains an unbound symbolic link');
        hashes[name] = { sharedReadOnlyLink: await readlink(path) };
      } else if (stat.isDirectory()) await walk(path, name + '/', depth + 1);
      else if (stat.isFile()) {
        const content = await readMaterial(
          path,
          Math.min(32 * 1024 * 1024, 128 * 1024 * 1024 - bytes),
        );
        bytes += content.length;
        hashes[name] = sha(content);
      } else throw new Error('Unsupported material entry');
    }
  }
  await walk(root);
  return Object.fromEntries(ordered(hashes));
}

export const projectFiles = (hashes) =>
  Object.fromEntries(
    ordered(hashes)
      .filter(([path]) => path.startsWith('project/'))
      .map(([path, value]) => [path.slice(8), value]),
  );

export const changedPaths = (before, after) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .filter((path) => JSON.stringify(before[path]) !== JSON.stringify(after[path]));

export async function verifyPrepared(directory, manifest, expectedSha256) {
  if (!(await lstat(join(directory, 'project'))).isDirectory())
    throw new Error('Prepared project directory missing or replaced');
  const bytes = await readMaterial(join(directory, 'initial-inputs.json'));
  if (sha(bytes) !== expectedSha256) throw new Error('Prepared input manifest changed');
  const actual = await snapshotFiles(directory, {
    ignoreRoot: ['initial-inputs.json', 'run-record.json'],
  });
  if (manifestDigest(actual) !== manifestDigest(manifest.hashes))
    throw new Error('Prepared material changed before agent launch');
}
