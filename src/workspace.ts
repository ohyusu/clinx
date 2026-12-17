import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';

/** A local, read-only observation. Never serialize the private path as provenance. */
export interface SourceFile {
  source: string;
  path: string;
  digest: string;
  text: string;
}
export interface SourceSummary {
  id: string;
  name: string;
  digest: string;
  files: number;
  /** True only for a directory observed with no entries, including ignored names. */
  empty: boolean;
  partial: boolean;
  omissions: Record<string, number>;
}
export const scanLimits = {
  roots: 12,
  entries: 6000,
  depth: 12,
  files: 900,
  fileBytes: 256 * 1024,
  rootBytes: 6 * 1024 * 1024,
  totalBytes: 24 * 1024 * 1024,
} as const;

export function digest(value: string | Uint8Array) {
  return createHash('sha256').update(value).digest('hex');
}

const excluded =
  /^(?:node_modules|vendor|target|build|coverage|dist|out|__pycache__|Pods|DerivedData|secrets?|credentials?|private[-_]keys?)$/i;
const sensitive =
  /(?:^|[._-])(?:env|secret[s]?|credential[s]?|token[s]?|private[-_]?key|password[s]?|id_rsa|keystore)(?:[._-]|$)/i;
const supported =
  /^(?:Makefile|Dockerfile|CODEOWNERS|Cargo\.lock|go\.mod|yarn\.lock|Gemfile|pom\.xml|.*\.(?:[cm]?[jt]sx?|vue|svelte|java|kt[s]?|swift|rs|go|py|rb|php|cs|cpp|c|h|gradle|html|md|rst|sql|proto|graphql|toml|ya?ml|json))$/i;
export const controls = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;
export function ordinary(name: string, directory: boolean) {
  return (
    name.length <= 210 &&
    !controls.test(name) &&
    !name.includes('\\') &&
    (!name.startsWith('.') || name === '.github') &&
    !excluded.test(name) &&
    !sensitive.test(name) &&
    (directory || (supported.test(name) && !/\.min\.[jt]s$/i.test(name)))
  );
}
type Metadata = Pick<
  Awaited<ReturnType<typeof lstat>>,
  'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'
>;
function same(a: Metadata, b: Metadata) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}
async function readFileBounded(file: string, max: number, expected: Metadata) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const meta = await handle.stat();
    if (!meta.isFile() || meta.nlink !== 1 || meta.size > max || !same(meta, expected))
      throw new Error('File unavailable or changed');
    const bytes = Buffer.alloc(meta.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (
      offset !== meta.size ||
      !same(meta, await handle.stat()) ||
      !same(meta, await lstat(file)) ||
      (await realpath(file)) !== file
    )
      throw new Error('File changed during observation');
    const data = bytes.subarray(0, offset);
    if (data.includes(0)) throw new Error('Binary file');
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(data), digest: digest(data) };
  } finally {
    await handle.close();
  }
}

export async function readContextInput(name: string, max = 1024 * 1024) {
  try {
    const path = resolve(name);
    const meta = await lstat(path);
    if (!meta.isFile() || meta.nlink !== 1 || meta.size > max) throw new Error();
    return (await readFileBounded(await realpath(path), max, meta)).text;
  } catch {
    throw new Error('Select a stable, readable, local UTF-8 file within the input limit');
  }
}

async function bind(root: string, index: number) {
  try {
    if (!root.trim() || controls.test(root)) throw new Error();
    const path = resolve(root);
    const meta = await lstat(path);
    if (!meta.isDirectory()) throw new Error();
    const canonical = await realpath(path);
    if (!basename(canonical) || controls.test(basename(canonical))) throw new Error();
    const identity = [canonical, meta.dev, meta.ino];
    return { id: 'src-' + digest(JSON.stringify(identity)).slice(0, 20), canonical, meta };
  } catch {
    throw new Error(
      'Root ' + (index + 1) + ' must be an explicit, readable, non-link project directory',
    );
  }
}

// Binding inspects directory metadata only. Do not enumerate an engineering tree
// when a user remembers, lists or reopens a project.
export async function bindRoots(roots: string[]) {
  if (!Array.isArray(roots) || roots.length > scanLimits.roots)
    throw new Error('Select at most 12 roots');
  const seen = new Set<string>();
  const bound = await Promise.all(roots.map(bind));
  for (const root of bound) {
    if (
      seen.has(root.id) ||
      bound.some(
        (other) =>
          root !== other &&
          !relative(other.canonical, root.canonical).startsWith('..' + sep) &&
          relative(other.canonical, root.canonical) !== '..',
      )
    )
      throw new Error('Select distinct, non-overlapping project roots');
    seen.add(root.id);
  }
  return bound;
}

export async function discoverSources(roots: string[]) {
  const bound = await bindRoots(roots);
  const files: SourceFile[] = [];
  const sources: SourceSummary[] = [];
  let total = 0;
  for (const { canonical, meta, id } of bound) {
    const omissions: Record<string, number> = {};
    function omit(key: string) {
      omissions[key] = (omissions[key] ?? 0) + 1;
    }
    const start = files.length;
    let visited = 0,
      bytes = 0;
    const queue = [{ path: '', level: 0 }];
    walk: for (const folder of queue) {
      const dir = join(canonical, folder.path);
      try {
        if ((await realpath(dir)) !== dir || !(await lstat(dir)).isDirectory()) {
          omit('changed');
          continue;
        }
        const names: string[] = [];
        for await (const entry of await opendir(dir)) {
          if (++visited > scanLimits.entries) {
            omit('entries');
            break;
          }
          names.push(entry.name);
        }
        // A private workspace can live below an explicitly scanned parent.
        // Do not turn its saved documents into engineering suggestions.
        if (names.includes('.clinx-root.id') || names.includes('.clinx-notes.id')) {
          omit('workspace');
          continue;
        }
        for (const name of names.sort()) {
          if (files.length - start >= scanLimits.files || total >= scanLimits.totalBytes) {
            omit('budget');
            break walk;
          }
          const local = folder.path ? folder.path + '/' + name : name;
          const file = join(canonical, local);
          if (!ordinary(name, true)) continue;
          try {
            const info = await lstat(file);
            if (info.isSymbolicLink()) {
              omit('link');
              continue;
            }
            if (info.isDirectory()) {
              if (folder.level >= scanLimits.depth) omit('depth');
              else queue.push({ path: local, level: folder.level + 1 });
              continue;
            }
            if (!info.isFile() || !ordinary(name, false)) continue;
            if (info.nlink !== 1) {
              omit('link');
              continue;
            }
            if (
              info.size > scanLimits.fileBytes ||
              bytes + info.size > scanLimits.rootBytes ||
              total + info.size > scanLimits.totalBytes
            ) {
              omit('budget');
              continue;
            }
            if ((await realpath(file)) !== file) {
              omit('changed');
              continue;
            }
            bytes += info.size;
            total += info.size;
            files.push({
              source: id,
              path: local,
              ...(await readFileBounded(file, scanLimits.fileBytes, info)),
            });
          } catch {
            omit('unreadable');
          }
        }
        if (visited > scanLimits.entries) break;
      } catch {
        omit('unreadable');
      }
    }
    const final = await lstat(canonical);
    if (final.dev !== meta.dev || final.ino !== meta.ino || !final.isDirectory())
      throw new Error('Source identity changed while reading');
    if (!same(meta, final)) omit('changed');
    const selected = files.slice(start).map((f) => [f.path, f.digest]);
    sources.push({
      id,
      name: basename(canonical),
      files: selected.length,
      empty: visited === 0 && Object.keys(omissions).length === 0,
      omissions,
      partial: Object.keys(omissions).length > 0,
      digest: digest(JSON.stringify([id, selected, omissions, visited === 0])),
    });
  }
  return { sources, files, snapshot: digest(JSON.stringify(sources.map((s) => s.digest))) };
}
