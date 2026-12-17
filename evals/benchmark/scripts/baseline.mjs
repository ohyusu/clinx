import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const fixture = fileURLToPath(new URL('../fixture/', import.meta.url));
export const repositories = ['api', 'policy', 'console', 'analytics'];
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Keep the metadata check and bounded read on the same opened file.
export async function readSnapshotFile(path, limit = 8 * 1024 * 1024) {
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    const fields = ['dev', 'ino', 'mode', 'size', 'mtimeMs', 'ctimeMs'];
    if (!info.isFile() || info.size > limit) throw new Error('Snapshot file size limit exceeded');
    const buffer = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = await handle.read(buffer, size, buffer.length - size, null);
      if (read.bytesRead === 0) break;
      size += read.bytesRead;
    }
    const after = await handle.stat();
    if (size !== info.size || fields.some((field) => after[field] !== info[field]))
      throw new Error('Snapshot file changed while reading');
    return { content: buffer.subarray(0, size), mode: info.mode };
  } finally {
    await handle.close();
  }
}

// Evaluator-owned source bytes, independent of candidate commits and Git config.
// No symlink traversal. Added/deleted files and file kinds also count as changes.
export async function snapshot(directory) {
  const files = Object.create(null);
  async function walk(path, prefix = '') {
    const entries = (await readdir(path, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const key = prefix + entry.name;
      const target = join(path, entry.name);
      if (entry.isSymbolicLink()) files[key] = `link:${await readlink(target)}`;
      else if (entry.isDirectory()) await walk(target, `${key}/`);
      else if (entry.isFile()) {
        const { content, mode } = await readSnapshotFile(target);
        files[key] = `file:${mode & 0o111}:${digest(content)}`;
      } else files[key] = 'special';
    }
  }
  if (!(await lstat(directory)).isDirectory())
    throw new Error('Expected a real repository directory');
  await walk(directory);
  return files;
}

export function driftFile(repo, path, text) {
  if (repo === 'policy' && path === 'src/rules.mjs')
    return text.replace(
      'export function eligibleCampaigns',
      'export function listEligibleCampaigns',
    );
  if (repo === 'policy' && path === 'test/policy.test.mjs')
    return text
      .replace('eligibleCampaigns }', 'listEligibleCampaigns }')
      .replace('eligibleCampaigns({', 'listEligibleCampaigns({');
  if (repo === 'analytics' && path === 'events.json')
    return '{"events":["campaign-view","campaign-open","campaign-export"]}\n';
  return text;
}

export async function changes(project, repo, drift = false) {
  const expected = await snapshot(join(fixture, repo));
  if (drift) {
    for (const path of Object.keys(expected)) {
      const before = await readFile(join(fixture, repo, path), 'utf8');
      const after = driftFile(repo, path, before);
      if (before !== after) expected[path] = expected[path].replace(/[a-f0-9]{64}$/, digest(after));
    }
  }
  const actual = await snapshot(join(project, repo));
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .sort()
    .filter((path) => expected[path] !== actual[path]);
}
