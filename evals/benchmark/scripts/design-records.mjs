import { readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { digest, readSnapshotFile, repositories } from './baseline.mjs';

// Evaluator-only capture. No fixed task layout, symlink traversal or CLI dependency.
// Source repositories are checked separately for the design-only boundary.
const excluded = new Set([
  ...repositories,
  '.git',
  '.benchmark',
  '.agents',
  '.clinx',
  'node_modules',
  'tools',
]);
const limits = { entries: 4096, files: 256, bytes: 2 * 1024 * 1024 };

export async function captureDesignRecords(project) {
  const files = [];
  let entries = 0;
  let bytes = 0;
  async function walk(directory, prefix = '') {
    const children = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const child of children) {
      if (++entries > limits.entries) throw new Error('Design record entry limit exceeded');
      const name = child.name;
      if (excluded.has(name) || child.isSymbolicLink()) continue;
      const path = join(directory, name);
      const relative = prefix + name;
      if (child.isDirectory()) await walk(path, relative + '/');
      else if (child.isFile() && ['.md', '.txt', '.json'].includes(extname(name))) {
        if (files.length >= limits.files) throw new Error('Design record size limit exceeded');
        const { content } = await readSnapshotFile(path, limits.bytes - bytes);
        bytes += content.length;
        if (bytes > limits.bytes) throw new Error('Design record size limit exceeded');
        files.push({ path: relative, sha256: digest(content), text: content.toString('utf8') });
      }
    }
  }
  await walk(project);
  return { version: 1, files };
}
