import { lstat, opendir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readBounded } from '../evidence.js';
import { bytesHash, digest, Fault } from '../identity.js';
import { bindRoots } from '../workspace.js';

// Match the exact requested pathname, including case. No remote URL can
// contribute a new root, a rewrite, an absolute filename or a query string.
const excluded =
  /^(?:node_modules|vendor|target|build|coverage|dist|out|__pycache__|Pods|DerivedData|private|generated|keys?)$/i;
const privateName =
  /(?:^|[._-])(?:env|secrets?|credentials?|tokens?|private[-_]?keys?|passwords?|id_rsa|keystore)(?:[._-]|$)/i;
export function ordinary(name: string) {
  return (
    /^[a-z0-9_-][a-z0-9_.-]{0,119}$/i.test(name) && !excluded.test(name) && !privateName.test(name)
  );
}
export const limit = 4 * 1024 * 1024;
const types: Record<string, RegExp> = {
  script: /\.(?:m?js)$/i,
  stylesheet: /\.css$/i,
  image: /\.(?:gif|jpe?g|png|avif|webp|svg|ico)$/i,
  font: /\.(?:woff2?|ttf|otf)$/i,
};
export function staticPath(path: string, kind?: string) {
  const parts = path.slice(1).split('/');
  return (
    path.startsWith('/') &&
    path.length <= 500 &&
    parts.length <= 12 &&
    parts.every(ordinary) &&
    (kind ? types[kind]?.test(path) : Object.values(types).some((ext) => ext.test(path)))
  );
}
export function pageName(path: string) {
  return path.slice(1) + (path.endsWith('/') ? 'index.html' : '');
}
export function validateSite(site: string) {
  const invalid = new Fault(
    'SITE_URL',
    '请选择带端口的本机静态入口，如 http://127.0.0.1:7100/ 。仅支持直接访问的目录或 HTML 页面。',
  );
  if (
    typeof site !== 'string' ||
    !/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}(?:\/.*)?$/.test(site)
  )
    throw invalid;
  let u: URL;
  try {
    u = new URL(site);
  } catch {
    throw invalid;
  }
  const page = pageName(u.pathname);
  if (
    (site !== u.href && site !== u.origin) ||
    !u.port ||
    u.href !== u.origin + u.pathname ||
    u.pathname.length > 500 ||
    !/\.html?$/i.test(page) ||
    !page.split('/').every(ordinary)
  )
    throw invalid;
  return u;
}
export interface SiteSource {
  root: string;
  canonical: string;
  id: string;
}
export async function sourcesFor(roots: string[]): Promise<SiteSource[]> {
  try {
    const bound = await bindRoots(roots);
    if (bound.length)
      return bound.map(({ canonical, id }, i) => ({ root: roots[i]!, canonical, id }));
  } catch {
    /* no local paths in an error */
  }
  throw new Fault('SITE_CHANGED', '请核对工程目录是否仍存在、可读取且彼此独立。', 409);
}
export const changed = () =>
  new Fault('SITE_CHANGED', '本机工程或站点已变化，请重新核对来源。', 409);
const mismatch = () =>
  new Fault(
    'SITE_MISMATCH',
    '站点与所选工程文件不一致。请检查入口、缓存和实际提供页面的目录。',
    409,
  );
const budget = () => new Fault('SITE_BUDGET', '读取范围过大，请选择更具体的静态工程目录。', 409);
interface Candidate {
  root: string;
  prefix: string;
  files: Set<string>;
}

// Index names only. Read contents solely for direct ordinary files matching a
// reviewed path. A truncated index cannot prove there was a unique match.
export async function indexSite(sources: SiteSource[], page: string, signal: AbortSignal) {
  let entries = 0,
    bytes = 0;
  let candidates: Candidate[] = [];
  for (const { canonical: root } of sources) {
    const files = new Set<string>();
    const queue = [''];
    for (const prefix of queue) {
      signal.throwIfAborted();
      const dir = join(root, prefix, '.');
      if ((await realpath(dir)) !== dir) throw changed();
      for await (const entry of await opendir(dir)) {
        if (++entries > 12000) throw budget();
        if (!ordinary(entry.name)) continue;
        const file = prefix + entry.name;
        if (entry.isDirectory()) {
          if (file.split('/').length >= 12) throw budget();
          queue.push(file + '/');
        } else if (entry.isFile()) {
          files.add(file);
          if (file === page || file.endsWith('/' + page)) {
            if (candidates.length >= 32) throw budget();
            candidates.push({ root, prefix: file.slice(0, -page.length), files });
          }
        }
      }
    }
  }
  if (!candidates.length) throw mismatch();
  return {
    async matching(file: string) {
      const results = new Map<Candidate, string>();
      for (const c of candidates) {
        signal.throwIfAborted();
        if (!c.files.has(c.prefix + file)) continue;
        const path = join(c.root, c.prefix + file);
        const before = await lstat(path, { bigint: true });
        if (!before.isFile() || before.nlink !== 1n || (await realpath(path)) !== path)
          throw changed();
        bytes += Number(before.size);
        if (before.size > BigInt(limit) || bytes > 64 * 1024 * 1024) throw budget();
        const hash = bytesHash(await readBounded(path, limit));
        const after = await lstat(path, { bigint: true });
        if (
          before.dev !== after.dev ||
          before.ino !== after.ino ||
          before.ctimeNs !== after.ctimeNs ||
          (await realpath(path)) !== path
        )
          throw changed();
        results.set(c, hash);
      }
      if (!results.size) throw mismatch();
      return (hash: string) => {
        candidates = candidates.filter((c) => results.get(c) === hash);
        if (!candidates.length) throw mismatch();
      };
    },
    unique() {
      if (candidates.length !== 1)
        throw new Fault(
          'SITE_AMBIGUOUS',
          '多处工程都提供相同页面和资源。请缩小所选目录后重试。',
          409,
        );
      const { root, prefix } = candidates[0]!;
      return { root, prefix };
    },
  };
}

// File contents may legitimately change between tasks. The enclosing
// directories must still be the original ones, including nested site roots.
export async function directories(root: string, files: { file: string }[]) {
  const paths = new Set<string>();
  for (const { file } of files) {
    if (!file.split('/').every(ordinary)) throw changed();
    let path = dirname(file);
    while (path !== '.') {
      paths.add(path);
      path = dirname(path);
    }
  }
  const stamps = [];
  for (const path of [...paths].sort()) {
    const absolute = join(root, path);
    const s = await lstat(absolute, { bigint: true });
    if (!s.isDirectory() || (await realpath(absolute)) !== absolute) throw changed();
    stamps.push([path, String(s.dev), String(s.ino)]);
  }
  return digest(stamps);
}
