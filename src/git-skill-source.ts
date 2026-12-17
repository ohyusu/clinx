import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { boundedPath, compareText, sha256 } from './files.js';
import {
  gitObjectIdSchema,
  gitSkillPathSchema,
  gitSkillSourceSchema,
  portableSkillPath,
  skillAttachmentsSchema,
  MAX_SKILL_ATTACHMENT_BYTES,
  MAX_SKILL_ATTACHMENT_COUNT,
} from './skill-bundle.js';
import {
  parsePortableSkillEntry,
  gitSkillBundleDigest,
  gitSkillManifest,
  type SkillFileBytes,
} from './skill-entry.js';

const execute = promisify(execFile);
const invalid = (message: string): never => {
  throw new Error('Git Skill source: ' + message);
};
const cleanPath = (value: string) =>
  isAbsolute(value) && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
type TreeEntry = { mode: string; name: string; oid: string };

/** Read immutable Git objects in an isolated bare view, without source config,
 * replace refs, remotes, working-tree reads, filters, hooks or archive commands.
 * A regular local checkout is explicit input; no clone, fetch or checkout. */
export async function readGitSkillSource(repository: string, revision: string, selection: string) {
  const commit = gitObjectIdSchema.parse(revision),
    path = gitSkillPathSchema.parse(selection);
  if (!cleanPath(repository)) return invalid('select an absolute local repository directory');
  const root = await realpath(repository);
  if (!cleanPath(root) || (await lstat(root)).isDirectory() === false)
    return invalid('repository is not a local directory');
  // Do not interpret a gitfile, linked worktree or source-local Git config.
  const gitDir = await boundedPath(root, '.git');
  if (!(await lstat(gitDir)).isDirectory())
    return invalid('select a regular checkout with its own .git directory');
  const objects = await boundedPath(root, '.git/objects');
  if (!(await lstat(objects)).isDirectory()) return invalid('missing local object database');
  const assertObjectStore = async () => {
    if ((await realpath(objects)) !== objects) return invalid('object directory changed');
    for (const file of ['info/alternates', 'info/http-alternates']) {
      try {
        await lstat(await boundedPath(objects, file, true));
        return invalid('alternate object databases are not supported');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  };
  await assertObjectStore();
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'clinx-git-skill-')));
  const format = commit.length === 40 ? 'sha1' : 'sha256',
    oidBytes = commit.length / 2;
  const view = join(temp, 'view.git'),
    deadline = Date.now() + 25_000;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: '',
    GIT_PROTOCOL_FROM_USER: '0',
  });
  const git = async (args: string[], limit: number, read = false): Promise<Buffer> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return invalid('object inspection exceeded its time budget');
    try {
      const result = await execute(
        'git',
        [
          '--no-optional-locks',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'protocol.allow=never',
          ...args,
        ],
        {
          cwd: temp,
          env: { ...env, ...(read ? { GIT_DIR: view, GIT_OBJECT_DIRECTORY: objects } : {}) },
          timeout: Math.min(remaining, 3000),
          maxBuffer: limit,
          encoding: 'buffer',
        },
      );
      return result.stdout;
    } catch (error) {
      // No stderr, paths, commands or object IDs: only bounded read phase and
      // failure category. A timeout is unknown, never a reason to fetch.
      const failure = error as { code?: unknown; killed?: boolean; signal?: string };
      const category =
        failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? 'output-limit'
          : failure.killed && failure.signal === 'SIGTERM'
            ? 'timeout'
            : ['ENOENT', 'EACCES', 'EPERM'].includes(String(failure.code))
              ? 'process-unavailable'
              : 'object-unreadable';
      const phase = read ? args[1] : 'isolated-view';
      return invalid(
        'local object is unavailable, invalid, oversized or unreadable (' +
          phase +
          ': ' +
          category +
          '); no remote recovery was attempted',
      );
    }
  };
  const object = async (type: 'commit' | 'tree' | 'blob', oid: string, limit: number) => {
    if (!gitObjectIdSchema.safeParse(oid).success || oid.length !== commit.length)
      return invalid('object identity format changed');
    const bytes = await git(['cat-file', type, oid], limit, true);
    if (
      bytes.length > limit ||
      createHash(format)
        .update(type + ' ' + bytes.length + '\0')
        .update(bytes)
        .digest('hex') !== oid
    )
      return invalid('object bytes do not match the selected object ID');
    return bytes;
  };
  const entries = async (oid: string): Promise<TreeEntry[]> => {
    const bytes = await object('tree', oid, 256 * 1024);
    const result: TreeEntry[] = [];
    for (let pos = 0; pos < bytes.length;) {
      const space = bytes.indexOf(32, pos),
        nul = bytes.indexOf(0, space + 1);
      if (space <= pos || nul <= space + 1 || nul + 1 + oidBytes > bytes.length)
        return invalid('malformed Git tree');
      const mode = bytes.subarray(pos, space).toString('ascii'),
        raw = bytes.subarray(space + 1, nul),
        name = raw.toString('utf8');
      if (
        !Buffer.from(name, 'utf8').equals(raw) ||
        name.includes('/') ||
        name === '.' ||
        name === '..'
      )
        return invalid('unsupported tree entry name');
      result.push({ mode, name, oid: bytes.subarray(nul + 1, nul + 1 + oidBytes).toString('hex') });
      pos = nul + 1 + oidBytes;
      if (result.length > 4096) return invalid('tree exceeds bounded entry budget');
    }
    if (new Set(result.map((item) => item.name)).size !== result.length)
      return invalid('duplicate Git tree entries');
    return result;
  };
  try {
    await git(['init', '--bare', '--template=', '--object-format=' + format, view], 64 * 1024);
    const rawCommit = await object('commit', commit, 256 * 1024);
    const first = rawCommit.subarray(0, rawCommit.indexOf(10)).toString('ascii');
    if (!first.startsWith('tree ')) return invalid('commit has no tree');
    let tree = gitObjectIdSchema.parse(first.slice(5));
    for (const component of path === '.' ? [] : path.split('/')) {
      const found = (await entries(tree)).find((item) => item.name === component);
      if (!found || found.mode !== '40000')
        return invalid('selected directory is absent or not an ordinary Git tree');
      tree = found.oid;
    }
    const files: SkillFileBytes[] = [],
      executableFiles: string[] = [];
    let attachments = 0,
      totalBytes = 0,
      visited = 0;
    async function walk(oid: string, prefix: string, depth: number) {
      if (depth > 12 || ++visited > 256)
        return invalid('selected Skill tree exceeds inspection limits');
      for (const item of await entries(oid)) {
        const relative = prefix + item.name;
        if (relative !== 'SKILL.md' && !portableSkillPath(relative))
          return invalid('unsupported package-relative path ' + relative);
        if (item.mode === '40000') {
          if (relative.toLowerCase() === 'skill.md')
            return invalid('SKILL.md must be a regular file');
          await walk(item.oid, relative + '/', depth + 1);
        } else {
          if (item.mode !== '100644' && item.mode !== '100755')
            return invalid('links, submodules and special entries are not supported: ' + relative);
          if (relative !== 'SKILL.md' && ++attachments > MAX_SKILL_ATTACHMENT_COUNT)
            return invalid('too many auxiliary files');
          const contents = await object('blob', item.oid, 64 * 1024);
          if (
            contents
              .subarray(0, 43)
              .toString()
              .startsWith('version https://git-lfs.github.com/spec/v1')
          )
            return invalid('Git LFS pointer is not the actual file: ' + relative);
          if (
            relative !== 'SKILL.md' &&
            (totalBytes += contents.length) > MAX_SKILL_ATTACHMENT_BYTES
          )
            return invalid('auxiliary files exceed 96 KiB');
          if (item.mode === '100755') executableFiles.push(relative);
          files.push({ path: relative, contents });
        }
      }
    }
    await walk(tree, '', 0);
    files.sort((a, b) => compareText(a.path, b.path));
    const entry = files.find((item) => item.path === 'SKILL.md');
    if (!entry) return invalid('selected directory has no exact SKILL.md');
    const text = entry.contents.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(entry.contents))
      return invalid('SKILL.md is not valid UTF-8');
    const parsed = parsePortableSkillEntry(text);
    if (path !== '.' && path.split('/').at(-1) !== parsed.name)
      return invalid('frontmatter name must match selected directory name');
    const skillFiles = skillAttachmentsSchema.parse(
      files
        .filter((item) => item.path !== 'SKILL.md')
        .map((item) => ({ path: item.path, dataBase64: item.contents.toString('base64') })),
    );
    const gitSkillSource = gitSkillSourceSchema.parse({
      kind: 'git',
      commit,
      tree,
      path,
      header: parsed.header,
      entrySha256: sha256(entry.contents),
      bundleDigest: gitSkillBundleDigest(files),
      executableFiles: executableFiles.sort(compareText),
    });
    await assertObjectStore();
    return {
      repositoryRoot: root,
      skillName: parsed.name,
      description: parsed.description,
      content: parsed.body,
      skillFiles,
      gitSkillSource,
      files: gitSkillManifest(files),
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
