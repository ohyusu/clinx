import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { digest, directory, sha } from './skills/storage.js';

export const skillRoot = fileURLToPath(new URL('../skills/', import.meta.url));
export const skillId = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);
const phrase = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const version = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/);
const labels = z.array(phrase).max(80);
export const skillMetadata = z.strictObject({
  owner: phrase,
  version,
  triggers: labels.default([]),
  excludes: labels.default([]),
  projects: z.array(skillId).max(80).default([]),
  permissions: labels.default([]),
  dependencies: labels.default([]),
  conflicts: labels.default([]),
  examples: labels.default([]),
  expiresAt: z.iso.datetime().optional(),
  withdrawn: z.boolean().default(false),
});
export const sourceKind = z.enum(['offline', 'git', 'team', 'project', 'builtin']);
export type SkillSource = {
  source: string;
  kind: z.infer<typeof sourceKind>;
  path: string;
  commit?: string;
  subdir?: string;
};
type Entry = { path: string; hash: string; size: number };
export type SkillDescriptor = z.infer<typeof skillMetadata> & {
  source: string;
  kind: SkillSource['kind'];
  commit?: string;
  name: string;
  description: string;
  ref: string;
  digest: string;
  files: Entry[];
};
export type Bundle = { descriptor: SkillDescriptor; bytes: Record<string, string> };
const maxFile = 1024 * 1024,
  maxTotal = 4 * maxFile,
  maxCount = 128;
export function checkPath(path: string) {
  const names = path.split('/');
  if (
    names.length > 8 ||
    path.length > 220 ||
    names.some(
      (n) =>
        !/^[\p{L}\p{N}][\p{L}\p{N} _+.-]{0,99}$/u.test(n) ||
        /[ .]$/.test(n) ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n),
    )
  )
    throw Error('Unsupported skill path');
  return path;
}
export function readPlainFile(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > maxFile)
      throw Error('Expected a bounded, singly owned regular file');
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
/** An explicit import reads a pinned Git tree. No checkout, hooks, filters or working-tree files. */
function readGit(source: SkillSource, add: (path: string, data: Buffer) => void) {
  if (!source.commit || !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(source.commit))
    throw Error('Provide the full Git commit');
  const cwd = directory(source.path);
  const git = (...args: string[]) =>
    execFileSync('git', ['--no-replace-objects', '--no-pager', ...args], {
      cwd,
      timeout: 5000,
      maxBuffer: maxFile,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
    });
  if (git('cat-file', '-t', source.commit).toString().trim() !== 'commit')
    throw Error('Expected a commit object');
  const tree = source.commit + (source.subdir ? ':' + checkPath(source.subdir) : '');
  const entries = new TextDecoder('utf-8', { fatal: true })
    .decode(git('ls-tree', '-rzl', tree))
    .split('\0')
    .filter(Boolean);
  if (entries.length > maxCount) throw Error('Too many files');
  for (const entry of entries) {
    const match = /^100(?:644|755) blob ([0-9a-f]+) +([0-9]+)\t(.+)$/u.exec(entry);
    if (!match || Number(match[2]) > maxFile) throw Error('Unsupported Git tree entry');
    add(checkPath(match[3]!), git('cat-file', 'blob', match[1]!));
  }
}
export function collectSkill(source: SkillSource): Bundle {
  const origin = skillId.parse(source.source);
  const kind = sourceKind.parse(source.kind);
  if ((origin === 'builtin') !== (kind === 'builtin')) throw Error('Reserved skill source');
  const bytes: Record<string, string> = Object.create(null);
  const files: Entry[] = [];
  const seen = new Set<string>();
  let total = 0;
  const add = (path: string, data: Buffer) => {
    const key = checkPath(path).normalize('NFKC').toLowerCase();
    if (seen.has(key)) throw Error('Duplicate skill path');
    seen.add(key);
    total += data.length;
    if (total > maxTotal || data.length > maxFile || files.length >= maxCount)
      throw Error('Skill exceeds file or byte budget');
    bytes[path] = data.toString('base64');
    files.push({ path, hash: sha(data), size: data.length });
  };
  if (kind === 'git') readGit(source, add);
  else {
    if (source.commit || source.subdir) throw Error('Git options require a Git source');
    const root = directory(source.path);
    let count = 0;
    const walk = (dir: string) => {
      for (const name of readdirSync(join(root, dir))) {
        if (++count > maxCount * 2) throw Error('Too many skill entries');
        const relative = checkPath(dir ? dir + '/' + name : name);
        const path = join(root, relative);
        const stat = lstatSync(path);
        if (stat.isDirectory()) walk(relative);
        else if (stat.isFile()) add(relative, readPlainFile(path));
        else throw Error('Links and special files are not supported');
      }
    };
    walk('');
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const hash = digest(files);
  const decode = (path: string) =>
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bytes[path] ?? '', 'base64'));
  const entry = decode('SKILL.md').replaceAll('\r\n', '\n');
  const header = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(entry);
  if (!header || !header[2]?.trim()) throw Error('Missing SKILL.md front matter or body');
  const field = (name: string) => {
    const rows = header[1]!.split('\n').filter((line) => line.startsWith(name + ':'));
    if (rows.length !== 1) throw Error('Expected one ' + name + ' in SKILL.md');
    const text = rows[0]!.slice(name.length + 1).trim();
    if (['|', '>', '>-', '|-'].includes(text)) throw Error('Use a single-line front matter value');
    return text.replace(/^(['"])(.*)\1$/, '$2');
  };
  const name = skillId.parse(field('name'));
  const description = phrase.parse(field('description'));
  const meta = skillMetadata.parse(
    Object.hasOwn(bytes, 'clinx.json')
      ? JSON.parse(decode('clinx.json'))
      : { owner: origin, version: hash },
  );
  if (kind === 'project' && !meta.projects.length)
    throw Error('A project source must declare applicable projects');
  const descriptor = {
    ...meta,
    name,
    description,
    source: origin,
    kind,
    ...(source.commit ? { commit: source.commit } : {}),
    ref: origin + '/' + name + '@' + meta.version,
    digest: hash,
    files,
  };
  return { descriptor, bytes };
}
export function bundledSkills() {
  return ['clinx-delivery', 'clinx-knowledge'].map((name) =>
    collectSkill({ kind: 'builtin', source: 'builtin', path: join(skillRoot, name) }),
  );
}
