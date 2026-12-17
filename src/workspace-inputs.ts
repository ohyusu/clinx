import { opendir, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { workspaceConfiguration } from './workspace.js';
import { canonical } from './files.js';
import { workspaceInputsInputSchema } from './schema.js';

// Explicit, opt-in browsing for setup or registration. The caller admits the
// corresponding permission. No content reads, recursive scan or execution.
export async function workspaceInputs(root: string, value: unknown, registration = false) {
  const input = workspaceInputsInputSchema.parse(value);
  const initial = await workspaceConfiguration(root);
  if (!registration && initial.config !== null)
    throw new Error('Workspace configuration already exists; use existing project settings');
  if (registration && initial.config === null)
    throw new Error('No workspace configuration; connect the first project instead');
  const directory = await realpath(resolve(root, input.path));
  const before = await stat(directory);
  if (!before.isDirectory()) throw new Error('Choose an existing project directory');
  const entries: { name: string; kind: 'directory' | 'file' }[] = [];
  let visited = 0,
    omitted = 0,
    truncated = false;
  const stream = await opendir(directory);
  for await (const entry of stream) {
    if (++visited > 256 || entries.length >= 128) {
      truncated = true;
      break;
    }
    if (
      entry.name.startsWith('.') ||
      /[\x00-\x1f\x7f\\]/.test(entry.name) ||
      [
        'node_modules',
        'target',
        'dist',
        'build',
        'coverage',
        'vendor',
        'clinx.config.json',
      ].includes(entry.name) ||
      (!entry.isDirectory() && !entry.isFile())
    ) {
      omitted++;
      continue;
    }
    entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' });
  }
  const after = await stat(directory);
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    directory !== (await realpath(resolve(root, input.path)))
  )
    throw new Error('Project directory changed while reading; inspect again');
  if (canonical((await workspaceConfiguration(root)).config) !== canonical(initial.config))
    throw new Error('Workspace configuration changed while reading; reload project settings');
  entries.sort((a, b) =>
    a.kind === b.kind
      ? a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0
      : a.kind === 'directory'
        ? -1
        : 1,
  );
  return { directory, entries, omitted, truncated, executed: false, recursive: false };
}
