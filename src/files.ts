import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  stat,
  unlink,
} from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MAX_SOURCES, type WorkspaceConfig, type Source } from './schema.js';

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const sha256 = (value: string | Uint8Array): string =>
  createHash('sha256').update(value).digest('hex');
// Evidence ordering must not depend on ICU versions or linguistic equivalence.
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => compareText(a, b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
export function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}
export async function boundedPath(root: string, input: string, missing = false): Promise<string> {
  const base = await realpath(root);
  const target = resolve(base, input);
  if (!inside(base, target)) throw new Error(`Path escapes source root: ${input}`);
  let current = base;
  for (const part of relative(base, target).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error(`Symlink paths are not supported: ${input}`);
    } catch (error) {
      if (missing && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
  }
  return target;
}
export async function readBounded(file: string, limit = MAX_FILE_BYTES): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > MAX_FILE_BYTES)
    throw new Error('Invalid read limit');
  // Nonblocking open lets fstat reject FIFOs before a writer can stall the reader.
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error(`Not a regular bounded file: ${file}`);
    // One extra byte detects growth without allocating the maximum for every file.
    const buffer = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const result = await handle.read(buffer, size, buffer.length - size, null);
      if (result.bytesRead === 0) break;
      size += result.bytesRead;
    }
    if (size > limit) throw new Error(`File exceeds ${limit} bytes: ${file}`);
    if (size !== info.size) throw new Error(`File changed while reading: ${file}`);
    return buffer.subarray(0, size);
  } finally {
    await handle.close();
  }
}
export async function readJson(file: string): Promise<unknown> {
  const text = (await readBounded(file)).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new SyntaxError(`Invalid JSON in ${file}; inspect the file locally`);
  }
}
export async function writeNew(file: string, value: string | Uint8Array): Promise<void> {
  if (Buffer.byteLength(value) > MAX_FILE_BYTES)
    throw new Error(`File exceeds ${MAX_FILE_BYTES} bytes: ${file}`);
  // Publish only complete bytes. A same-directory hard link atomically claims a new
  // name without overwriting a concurrent writer, unlike rename. A crash can leave
  // a temporary file; readers must never treat it as a completed record.
  const temporary = join(dirname(file), `.clinx-write-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(value);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(temporary, file);
  } finally {
    await unlink(temporary);
  }
}
export async function sourceRoots(
  root: string,
  config: WorkspaceConfig,
): Promise<Map<string, string>> {
  if (config.sources.length > MAX_SOURCES)
    throw new Error(`At most ${MAX_SOURCES} sources may be selected`);
  const roots = new Map<string, string>();
  for (const source of config.sources) {
    // Explicit source paths may name sibling repositories. Paths within them may not escape.
    const location = await realpath(resolve(root, source.path));
    if (!(await stat(location)).isDirectory())
      throw new Error(`Not a source directory: ${source.id}`);
    roots.set(source.id, location);
  }
  if (new Set(roots.values()).size !== roots.size)
    throw new Error('Sources must not alias the same directory');
  return roots;
}
export type FingerprintBudget = { entries: number; bytes: number };
export const MAX_SOURCE_ENTRIES = 50_000;
export const MAX_SOURCE_BYTES = 128 * 1024 * 1024;
export const MAX_TASK_ENTRIES = 200_000;
export const MAX_TASK_BYTES = 512 * 1024 * 1024;
export function createFingerprintBudget(): FingerprintBudget {
  return { entries: 0, bytes: 0 };
}
export async function fingerprint(
  root: string,
  source: Source,
  taskBudget?: FingerprintBudget,
  manifest?: Map<string, string>,
): Promise<{ digest: string; files: number }> {
  return fingerprintScope(root, source, taskBudget, manifest);
}
type PlannedConfigurationFingerprint = {
  path: string;
  bytes: Buffer;
  mode: number;
  selected: boolean;
};
// A static workspace-definition preview only. Normal fingerprint/evidence callers
// never use planned bytes. The target is fixed by the real workspace root and
// cannot name an arbitrary missing input or a different checkout's config.
export async function fingerprintWithPlannedConfiguration(
  root: string,
  source: Source,
  configuration: { workspaceRoot: string; bytes: Uint8Array; mode: number },
  taskBudget?: FingerprintBudget,
): Promise<{ digest: string; files: number; plannedConfiguration: boolean }> {
  root = await realpath(root);
  const workspaceRoot = await realpath(configuration.workspaceRoot);
  const path = await boundedPath(workspaceRoot, 'clinx.config.json', true);
  if (configuration.bytes.byteLength > MAX_FILE_BYTES)
    throw new Error('Planned configuration exceeds the bounded file limit');
  if (!Number.isInteger(configuration.mode) || configuration.mode < 0 || configuration.mode > 0o777)
    throw new Error('Invalid planned configuration mode');
  const planned: PlannedConfigurationFingerprint = {
    path,
    bytes: Buffer.from(configuration.bytes),
    mode: configuration.mode,
    selected: false,
  };
  const result = await fingerprintScope(
    root,
    source,
    taskBudget,
    undefined,
    inside(root, path) ? planned : undefined,
  );
  return { ...result, plannedConfiguration: planned.selected };
}
async function fingerprintScope(
  root: string,
  source: Source,
  taskBudget?: FingerprintBudget,
  manifest?: Map<string, string>,
  planned?: PlannedConfigurationFingerprint,
): Promise<{ digest: string; files: number }> {
  root = await realpath(root);
  const entries = new Map<string, string>();
  const visited = new Set<string>();
  const pending: string[] = [];
  let total = 0;
  const excluded = source.exclude.map((p) => resolve(root, p));
  if (excluded.some((p) => !inside(root, p) || p === root))
    throw new Error('Exclusions must be below the source root');
  const visit = async (file: string): Promise<void> => {
    if (excluded.some((p) => inside(p, file))) return;
    if (visited.has(file)) return;
    if (visited.size >= MAX_SOURCE_ENTRIES)
      throw new Error('Input scope too large; declare focused source inputs');
    if (taskBudget && taskBudget.entries >= MAX_TASK_ENTRIES)
      throw new Error('Task input scope too large; select fewer or more focused sources');
    visited.add(file);
    if (taskBudget) taskBudget.entries += 1;
    const rel = relative(root, file).split(sep).join('/');
    if (planned?.path === file) {
      // Only the caller's one explicitly planned workspace configuration may be
      // absent. Existing symlinks, special files and changed modes still fail.
      try {
        const actual = await lstat(file);
        if (actual.isSymbolicLink()) throw new Error('Cannot fingerprint symlink input: ' + rel);
        if (!actual.isFile())
          throw new Error('Planned configuration is not a regular file: ' + rel);
        if ((actual.mode & 0o777) !== planned.mode)
          throw new Error('Configuration mode changed while preparing its planned inputs');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const size = planned.bytes.length;
      if (total + size > MAX_SOURCE_BYTES)
        throw new Error('Input scope too large; declare focused source inputs');
      if (taskBudget && taskBudget.bytes + size > MAX_TASK_BYTES)
        throw new Error('Task input scope too large; select fewer or more focused sources');
      total += size;
      if (taskBudget) taskBudget.bytes += size;
      entries.set(rel, String(planned.mode & 0o111) + ':' + sha256(planned.bytes));
      planned.selected = true;
      return;
    }
    const info = await lstat(file, { bigint: true });
    if (info.isSymbolicLink()) throw new Error(`Cannot fingerprint symlink input: ${rel}`);
    if (info.isDirectory()) {
      entries.set(`${rel}/`, 'directory');
      const directory = await opendir(file);
      for await (const child of directory) {
        const path = join(file, child.name);
        if (excluded.some((p) => inside(p, path)) || visited.has(path)) continue;
        // Bound queued entries as well as visited entries, without keeping ancestor
        // directory handles open while descending into a deep tree.
        if (visited.size + pending.length >= MAX_SOURCE_ENTRIES)
          throw new Error('Input scope too large; declare focused source inputs');
        if (taskBudget && taskBudget.entries + pending.length >= MAX_TASK_ENTRIES)
          throw new Error('Task input scope too large; select fewer or more focused sources');
        pending.push(path);
      }
      // A real, visited parent may have one not-yet-written config child. Never
      // invent a missing directory or a same-named file in another checkout.
      if (
        planned &&
        dirname(planned.path) === file &&
        !excluded.some((p) => inside(p, planned.path)) &&
        !visited.has(planned.path) &&
        !pending.includes(planned.path)
      ) {
        if (visited.size + pending.length >= MAX_SOURCE_ENTRIES)
          throw new Error('Input scope too large; declare focused source inputs');
        if (taskBudget && taskBudget.entries + pending.length >= MAX_TASK_ENTRIES)
          throw new Error('Task input scope too large; select fewer or more focused sources');
        pending.push(planned.path);
      }
    } else if (info.isFile()) {
      if (entries.has(rel)) return;
      const size = Number(info.size);
      if (total + size > MAX_SOURCE_BYTES)
        throw new Error('Input scope too large; declare focused source inputs');
      if (taskBudget && taskBudget.bytes + size > MAX_TASK_BYTES)
        throw new Error('Task input scope too large; select fewer or more focused sources');
      const content = await readBounded(file);
      const after = await lstat(file, { bigint: true });
      if (info.mtimeNs !== after.mtimeNs || info.size !== after.size || info.ino !== after.ino)
        throw new Error(`Input changed while reading: ${rel}`);
      total += content.length;
      if (taskBudget) taskBudget.bytes += content.length;
      entries.set(rel, `${info.mode & 0o111n}:${sha256(content)}`);
    } else throw new Error(`Unsupported input type: ${rel}`);
  };
  for (const input of source.inputs) {
    const file = await boundedPath(root, input, planned?.path === resolve(root, input));
    if (excluded.some((p) => inside(p, file)))
      throw new Error(`Explicit input is excluded: ${source.id}:${input}`);
    await visit(file);
    while (pending.length) await visit(pending.pop()!);
  }
  const files = [...entries.keys()].filter((p) => !p.endsWith('/')).length;
  if (files === 0) throw new Error(`${source.id}: input scope contains no files`);
  if (manifest) {
    manifest.clear();
    for (const [path, identity] of entries) manifest.set(path, identity);
  }
  return {
    digest: sha256(canonical([...entries].sort(([a], [b]) => compareText(a, b)))),
    files,
  };
}
export async function findExecutable(command: string, cwd: string): Promise<string | null> {
  const candidates = command.includes(sep)
    ? [isAbsolute(command) ? command : `${cwd}${sep}${command}`]
    : (process.env.PATH ?? '/usr/bin:/bin')
        .split(delimiter)
        .map((p) => `${isAbsolute(p) ? p : `${cwd}${sep}${p}`}${sep}${command}`);
  for (const candidate of candidates) {
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      // A symlink's invocation path can select a runtime or tool personality.
      // Resolve PATH relative to the child cwd, but never replace the selected path.
      return candidate;
    } catch {
      /* Not present/executable: report a capability gap, never install. */
    }
  }
  return null;
}
export async function makePrivateDir(root: string, path: string): Promise<string> {
  const target = await boundedPath(root, path, true);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await boundedPath(root, path);
  return target;
}
export async function withLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  const dir = await makePrivateDir(root, '.clinx');
  const lock = join(dir, 'write.lock');
  const value = JSON.stringify({
    pid: process.pid,
    createdAt: new Date().toISOString(),
    nonce: randomUUID(),
  });
  try {
    await writeNew(lock, value);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(
        'Another clinx writer holds .clinx/write.lock. If it crashed, inspect the PID and remove only that lock after confirming no writer remains.',
      );
    throw error;
  }
  const identity = await lstat(lock);
  let result: T | undefined;
  let failure: unknown;
  try {
    result = await action();
  } catch (error) {
    failure = error;
  }
  let cleanupFailure: unknown;
  try {
    // A user may remove a stale lock while this process is still running and a
    // later writer may then acquire the same path. Never unlink that writer's lock.
    const current = await lstat(lock);
    if (
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      !(await readBounded(lock)).equals(Buffer.from(value))
    )
      throw new Error('Write lock ownership changed; the current lock was retained');
    await unlink(lock);
  } catch (error) {
    cleanupFailure = error;
  }
  if (cleanupFailure)
    throw new Error(
      `${failure ? String(failure) + '; ' : ''}write lock cleanup incomplete: ${String(cleanupFailure)}. Inspect .clinx/write.lock before retrying.`,
      { cause: failure ?? cleanupFailure },
    );
  if (failure) throw failure;
  return result as T;
}
