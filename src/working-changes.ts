import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { boundedPath, canonical, compareText, inside, readBounded, sha256 } from './files.js';
import { inspectHostCheckout } from './host-checkout.js';
import { hostDirectory } from './host-sessions.js';
import { readHostTurn } from './host-turn-records.js';
import { workingChangeSelectionSchema, type WorkingChangeEntry } from './schema.js';
import { CliError } from './output.js';

const execute = promisify(execFile);
const MAX_ENTRIES = 20_000,
  MAX_BYTES = 128 * 1024 * 1024,
  MAX_PREVIEW = 256 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
class GitReadError extends CliError {
  constructor(
    code: string,
    message: string,
    hint: string,
    readonly exitCode: unknown,
    readonly stdout: Buffer | undefined,
  ) {
    super(code, message, hint);
  }
}
const refreshError = (message: string) =>
  new CliError(
    'WORKING_CHANGES_REFRESH',
    message,
    'Refresh the file list, then select the file again. No work or checks will be replayed.',
  );
function environment() {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_LITERAL_PATHSPECS: '1',
  };
}
async function git(
  directory: string,
  args: string[],
  extra: Record<string, string> = {},
  limit = 2 * 1024 * 1024,
) {
  try {
    const { stdout } = await execute(
      'git',
      [
        '--no-pager',
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      {
        cwd: directory,
        env: { ...environment(), ...extra },
        encoding: 'buffer',
        timeout: 5000,
        maxBuffer: limit,
      },
    );
    return stdout;
  } catch (error) {
    const failure = error as {
      code?: unknown;
      killed?: boolean;
      signal?: string;
      stdout?: Buffer;
    };
    const limited = failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
    const timedOut = !limited && failure.killed && failure.signal === 'SIGTERM';
    throw new GitReadError(
      timedOut ? 'WORKING_CHANGES_RETRY_READ' : 'WORKING_CHANGES_GIT_UNAVAILABLE',
      timedOut
        ? 'The local Git read exceeded its time limit'
        : limited
          ? 'The local Git read exceeded its output limit'
          : 'The selected Git data could not be read locally',
      timedOut
        ? 'Retry this read. It rechecks the same work and snapshot without sending work or running checks.'
        : 'Inspect the selected local repository and its objects before retrying this read. No remote data was fetched.',
      failure.code,
      Buffer.isBuffer(failure.stdout) ? failure.stdout : undefined,
    );
  }
}
function paths(bytes: Buffer) {
  const value = decoder.decode(bytes);
  if (value && !value.endsWith('\0')) throw new Error('Incomplete Git path listing');
  return value ? value.slice(0, -1).split('\0') : [];
}
function pathName(value: string) {
  if (
    !value ||
    value.length > 4096 ||
    /[\x00-\x1f\x7f\\]/.test(value) ||
    value.startsWith('/') ||
    value
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  )
    throw new Error('Unsupported path in the selected project; inspect it locally');
  return value;
}
async function context(root: string, task: string, operation: string) {
  const saved = await readHostTurn(root, task, operation).catch(() => {
    throw new CliError(
      'WORKING_CHANGES_CONTEXT_INVALID',
      'The original work record cannot be read',
      'Inspect the saved work record. A new read cannot replace its original identity.',
    );
  });
  if (saved.continuationIssue)
    throw new CliError(
      'WORKING_CHANGES_CONTEXT_INVALID',
      'The original work context cannot be verified',
      'Inspect the saved work record. A new read cannot replace its original context.',
    );
  const baseline = saved.request.checkout;
  if (baseline?.state !== 'observed')
    throw new CliError(
      'WORKING_CHANGES_BASELINE_MISSING',
      'This work has no recorded Git baseline; a current diff cannot be bound to it',
      'Review the project in your editor. Reading its current state cannot recreate the pre-work baseline.',
    );
  const source = await hostDirectory(root, task, saved.request.input.source).catch(() => {
    throw new CliError(
      'WORKING_CHANGES_BINDING_UNAVAILABLE',
      'The selected source binding cannot currently be read',
      'Check the task source and directory access, then retry this read without replacing the original work.',
    );
  });
  const bindingChanged = () =>
    new CliError(
      'WORKING_CHANGES_BINDING_CHANGED',
      'The selected project binding differs from the recorded work',
      'Restore or select the original project before retrying. The recorded baseline will not be replaced.',
    );
  if (source.directory !== saved.request.cwd) throw bindingChanged();
  const inspected = await inspectHostCheckout(source.directory),
    current = inspected.checkout;
  if (current.state !== 'observed') {
    const retry = ['timeout', 'metadata-changed'].includes(inspected.issue ?? '');
    const messages = {
      timeout: 'The current Git metadata read exceeded its time limit',
      'metadata-changed': 'Git metadata changed during this read',
      'output-limit': 'The current Git metadata exceeded its read limit',
      'process-unavailable': 'The Git metadata reader could not be started',
      'head-unavailable': 'The current HEAD could not be verified as a local commit',
      'repository-unreadable': 'The current repository metadata could not be read',
    };
    throw new CliError(
      retry ? 'WORKING_CHANGES_RETRY_READ' : 'WORKING_CHANGES_GIT_UNAVAILABLE',
      messages[inspected.issue ?? 'repository-unreadable'],
      retry
        ? 'Retry this read. The original work and baseline are retained; no work or checks will be replayed.'
        : 'Inspect Git availability, project access and local HEAD in your editor or terminal, then retry this read.',
    );
  }
  if (
    baseline.root !== current.root ||
    baseline.gitDirectory !== current.gitDirectory ||
    !inside(current.root, source.directory)
  )
    throw bindingChanged();
  if (baseline.branch !== current.branch)
    throw new CliError(
      'WORKING_CHANGES_BRANCH_CHANGED',
      'The current branch differs from the recorded work; return to the intended branch before reviewing',
      'Review the branch in your editor or terminal, then retry this read. No branch will be switched automatically.',
    );
  const prefix = relative(current.root, source.directory).split(sep).join('/');
  const objects = decoder
    .decode(
      await git(source.directory, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
    )
    .trim();
  const objectDirectory = await realpath(objects).catch(() => null);
  if (!objectDirectory || !(await lstat(objectDirectory).catch(() => null))?.isDirectory())
    throw new CliError(
      'WORKING_CHANGES_GIT_UNAVAILABLE',
      'Git object storage is unavailable',
      'Inspect the local object storage before retrying. No remote objects will be fetched.',
    );
  return {
    saved,
    baseline,
    current,
    source,
    prefix,
    objectDirectory,
    requestDigest: sha256(canonical(saved.request)),
  };
}
type Context = Awaited<ReturnType<typeof context>>;
type BaseFile = { object: string; mode: string; size: number | null };
type CurrentFile = {
  digest: string | null;
  object: string | null;
  mode: string | null;
  size: number;
  issue: string | null;
};
const missing: CurrentFile = { digest: null, object: null, mode: null, size: 0, issue: null };
function blob(bytes: Buffer, algorithm: string) {
  return createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}
async function currentFile(
  directory: string,
  path: string,
  algorithm: string,
): Promise<CurrentFile> {
  try {
    const file = await boundedPath(directory, path, true),
      info = await lstat(file);
    if (!info.isFile())
      return {
        ...missing,
        issue: 'Not a regular file; symbolic links and submodules are not traversed',
      };
    if (info.size > 8 * 1024 * 1024)
      return { ...missing, size: info.size, issue: 'File exceeds the 8 MiB inspection limit' };
    const bytes = await readBounded(file),
      mode = info.mode & 0o111 ? '100755' : '100644';
    return {
      digest: sha256(bytes),
      object: blob(bytes, algorithm),
      mode,
      size: bytes.length,
      issue: null,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...missing };
    return {
      ...missing,
      issue: 'File could not be read as stable regular bytes within the project',
    };
  }
}
function identity(ctx: Context) {
  return {
    requestDigest: ctx.requestDigest,
    baseline: ctx.baseline,
    current: ctx.current,
    source: ctx.source,
    objectDirectory: ctx.objectDirectory,
  };
}
/** Explicit, local-only review. Repository commands/filters are never used to
 * read working content. Baseline objects are opened through a temporary bare
 * object view with no remotes or source repository configuration (also safe on
 * older Git versions without GIT_NO_LAZY_FETCH). */
export async function workingChanges(root: string, task: string, value: unknown) {
  root = await realpath(root);
  const selection = workingChangeSelectionSchema.parse(value),
    ctx = await context(root, task, selection.operation);
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'clinx-change-')));
  const algorithm = ctx.baseline.commit.length === 64 ? 'sha256' : 'sha1';
  try {
    await git(temporary, [
      'init',
      '--bare',
      '--template=',
      '--object-format=' + algorithm,
      'objects-view',
    ]);
    const objectEnv = {
      GIT_DIR: join(temporary, 'objects-view'),
      GIT_OBJECT_DIRECTORY: ctx.objectDirectory,
    };
    const objectGit = (args: string[], limit?: number) => git(temporary, args, objectEnv, limit);
    const tree = paths(
      await objectGit([
        'ls-tree',
        '-r',
        '-l',
        '-z',
        '--full-tree',
        ctx.baseline.commit,
        '--',
        ...(ctx.prefix ? [ctx.prefix] : ['.']),
      ]),
    );
    const baseline = new Map<string, BaseFile>();
    for (const entry of tree) {
      const match = /^(\d{6}) (blob|commit) ([a-f0-9]{40}|[a-f0-9]{64}) +([0-9]+|-)\t(.+)$/.exec(
        entry,
      );
      if (!match) throw new Error('Unreadable Git baseline tree');
      const repoPath = pathName(match[5]!);
      if (ctx.prefix && !repoPath.startsWith(ctx.prefix + '/'))
        throw new Error('Git tree escaped the selected directory');
      const path = ctx.prefix ? repoPath.slice(ctx.prefix.length + 1) : repoPath;
      if (internal(path)) continue;
      baseline.set(path, {
        mode: match[1]!,
        object: match[3]!,
        size: match[4] === '-' ? null : Number(match[4]),
      });
    }
    function internal(path: string) {
      return inside(join(root, '.clinx'), join(ctx.source.directory, path));
    }
    async function scan() {
      const listed = paths(
        await git(ctx.source.directory, [
          'ls-files',
          '--cached',
          '--others',
          '--exclude-standard',
          '-z',
          '--',
          '.',
        ]),
      );
      const names = [...new Set([...baseline.keys(), ...listed.map(pathName)])]
        .filter((path) => !internal(path))
        .sort(compareText);
      if (names.length > MAX_ENTRIES)
        throw new Error('Project exceeds 20,000 paths; review a narrower declared source');
      let total = 0;
      const all: { path: string; before: BaseFile | null; current: CurrentFile }[] = [];
      for (const path of names) {
        const before = baseline.get(path) ?? null;
        const current =
          before && !['100644', '100755'].includes(before.mode)
            ? { ...missing, issue: 'Baseline is a symbolic link or submodule; not traversed' }
            : await currentFile(ctx.source.directory, path, algorithm);
        total += current.size;
        if (total > MAX_BYTES)
          throw new Error(
            'Project exceeds the 128 MiB inspection budget; review a narrower declared source',
          );
        all.push({ path, before, current });
      }
      return all;
    }
    const first = await scan(),
      second = await scan();
    if (
      canonical(first) !== canonical(second) ||
      canonical(identity(ctx)) !==
        canonical(identity(await context(root, task, selection.operation)))
    )
      throw refreshError('Project changed during inspection; refresh the current changes');
    const digest = sha256(canonical({ context: identity(ctx), files: second }));
    if (selection.snapshot && selection.snapshot !== digest)
      throw refreshError('Files changed since this list was read; refresh before opening a diff');
    const changed = second.filter(
      ({ before, current }) =>
        current.issue ||
        before?.object !== (current.object ?? undefined) ||
        before?.mode !== (current.mode ?? undefined),
    );
    const entries: WorkingChangeEntry[] = changed.map(({ path, before, current }) => ({
      path,
      kind: current.issue
        ? 'unavailable'
        : !before
          ? 'added'
          : !current.digest
            ? 'deleted'
            : 'modified',
      beforeObject: before?.object ?? null,
      currentDigest: current.digest,
      beforeMode: before?.mode ?? null,
      currentMode: current.mode,
      beforeBytes: before?.size ?? null,
      currentBytes: current.size,
      issue: current.issue,
    }));
    const snapshot = {
      operation: selection.operation,
      digest,
      observedAt: new Date().toISOString(),
      directory: ctx.source.directory,
      baseline: ctx.baseline,
      current: ctx.current,
      inspected: second.length,
      changes: entries.length,
      entries: entries.slice(0, 500),
      truncated: entries.length > 500,
      issues: entries.filter((entry) => entry.issue).length,
    };
    if (!selection.path) return { snapshot, file: null };
    const found = changed.find((entry) => entry.path === selection.path),
      entry = entries.find((entry) => entry.path === selection.path);
    if (!found || !entry) throw refreshError('The selected changed file is no longer in this list');
    if (entry.issue)
      return { snapshot, file: { path: entry.path, patch: null, issue: entry.issue } };
    if ((entry.beforeBytes ?? 0) > MAX_PREVIEW || entry.currentBytes > MAX_PREVIEW)
      return {
        snapshot,
        file: {
          path: entry.path,
          patch: null,
          issue: 'Text preview is limited to 256 KiB per side; inspect this file locally',
        },
      };
    const before = found.before
      ? await objectGit(['cat-file', 'blob', found.before.object], MAX_PREVIEW + 1)
      : null;
    if (before && blob(before, algorithm) !== found.before!.object)
      throw new Error('Baseline blob identity did not match');
    const after = found.current.digest
      ? await readBounded(await boundedPath(ctx.source.directory, found.path), MAX_PREVIEW)
      : null;
    if ((after ? sha256(after) : null) !== found.current.digest)
      throw refreshError('Selected file changed; refresh before reviewing');
    try {
      for (const bytes of [before, after])
        if (bytes) {
          if (bytes.includes(0)) throw Error();
          decoder.decode(bytes);
        }
    } catch {
      return {
        snapshot,
        file: {
          path: entry.path,
          patch: null,
          issue: 'Binary or non-UTF-8 content; text diff is unavailable',
        },
      };
    }
    const left = before ? join(temporary, 'baseline') : '/dev/null',
      right = after ? join(temporary, 'current') : '/dev/null';
    if (before) {
      await writeFile(left, before);
      await chmod(left, found.before!.mode === '100755' ? 0o700 : 0o600);
    }
    if (after) {
      await writeFile(right, after);
      await chmod(right, found.current.mode === '100755' ? 0o700 : 0o600);
    }
    let patch: Buffer;
    try {
      patch = await git(
        temporary,
        [
          'diff',
          '--no-index',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--no-renames',
          '--',
          before ? 'baseline' : left,
          after ? 'current' : right,
        ],
        { GIT_CEILING_DIRECTORIES: temporary },
        1024 * 1024,
      );
    } catch (error) {
      const failure = error as { exitCode?: unknown; stdout?: Buffer };
      if (failure.exitCode !== 1 || !Buffer.isBuffer(failure.stdout)) throw error;
      patch = failure.stdout;
    }
    if (
      canonical(found.current) !==
        canonical(await currentFile(ctx.source.directory, found.path, algorithm)) ||
      canonical(identity(ctx)) !==
        canonical(identity(await context(root, task, selection.operation)))
    )
      throw refreshError('Selected file or project changed while the diff was read; refresh');
    // Diff operands are owned temporary names. Present logical side labels and
    // the independently selected relative path, never a host-reported file path.
    const text = decoder.decode(patch);
    return { snapshot, file: { path: entry.path, patch: text, issue: null } };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
