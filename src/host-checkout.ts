import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { hostCheckoutSchema } from './schema.js';
import { canonical } from './files.js';

const execute = promisify(execFile);
type Checkout = z.infer<typeof hostCheckoutSchema>;
type CheckoutIssue =
  | 'timeout'
  | 'output-limit'
  | 'process-unavailable'
  | 'head-unavailable'
  | 'repository-unreadable'
  | 'metadata-changed';
class CheckoutReadError extends Error {
  constructor(
    readonly issue: CheckoutIssue,
    readonly code: unknown,
  ) {
    super('Git metadata could not be read');
  }
}

// Called for explicit native work or current-change review, never static
// discovery or initialization. No worktree code, hooks, filters, status, fetch
// or checkout. Object validation uses an owned bare view without source remotes.
export async function inspectHostCheckout(
  directory: string,
): Promise<{ checkout: Checkout; issue: CheckoutIssue | null }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_NO_LAZY_FETCH = '1';
  const git = async (args: string[], cwd = directory, extra: Record<string, string> = {}) => {
    let stdout: string;
    try {
      ({ stdout } = await execute(
        'git',
        [
          '--no-optional-locks',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.hooksPath=/dev/null',
          ...args,
        ],
        {
          cwd,
          env: { ...env, ...extra },
          timeout: 3000,
          maxBuffer: 64 * 1024,
          encoding: 'utf8',
        },
      ));
    } catch (error) {
      const failure = error as { code?: unknown; killed?: boolean; signal?: string };
      throw new CheckoutReadError(
        failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? 'output-limit'
          : failure.killed && failure.signal === 'SIGTERM'
            ? 'timeout'
            : ['ENOENT', 'EACCES', 'EPERM'].includes(String(failure.code))
              ? 'process-unavailable'
              : stage === 'head'
                ? 'head-unavailable'
                : 'repository-unreadable',
        failure.code,
      );
    }
    return stdout.replace(/\r?\n$/, '');
  };
  let temporary: string | undefined, objectFormat: string | undefined;
  let stage = 'repository' as 'repository' | 'head';
  async function localCommit(commit: string) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('Invalid HEAD');
    const format = commit.length === 64 ? 'sha256' : 'sha1';
    if (!temporary) {
      temporary = await realpath(await mkdtemp(join(tmpdir(), 'clinx-checkout-object-')));
      objectFormat = format;
      await git(['init', '--bare', '--template=', '--object-format=' + format], temporary, {
        GIT_DIR: join(temporary, 'objects-view'),
      });
    }
    if (format !== objectFormat) throw new Error('Object format changed');
    const objects = await realpath(
      await git(['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
    );
    const kind = await git(['cat-file', '-t', commit], temporary, {
      GIT_DIR: join(temporary, 'objects-view'),
      GIT_OBJECT_DIRECTORY: objects,
    });
    if (kind !== 'commit') throw new Error('HEAD does not identify a local commit');
  }
  async function snapshot(): Promise<Checkout> {
    stage = 'repository';
    // Batch only adjacent repository metadata within this fresh snapshot.
    const metadata = await git(['rev-parse', '--show-toplevel', '--absolute-git-dir']);
    const paths = metadata.split(/\r?\n/),
      [root, gitDirectory] = paths;
    if (
      paths.length !== 2 ||
      !root ||
      !gitDirectory ||
      paths.some((value) => /[\x00-\x1f\x7f]/.test(value))
    )
      throw new Error('Unsupported metadata');
    // Peeling HEAD in the source repository can invoke a promisor remote even
    // from rev-parse on older Git. Resolve only the ref, then inspect locally.
    stage = 'head';
    const commit = await git(['rev-parse', '--verify', 'HEAD']);
    await localCommit(commit);
    stage = 'repository';
    let branch: string | null;
    try {
      const ref = await git(['symbolic-ref', '--quiet', 'HEAD']);
      if (!ref.startsWith('refs/heads/')) throw new Error('Unsupported HEAD');
      branch = ref.slice('refs/heads/'.length);
    } catch (error) {
      if ((error as { code?: unknown }).code !== 1) throw error;
      branch = null;
    }
    if ([root, gitDirectory, branch ?? ''].some((v) => /[\x00-\x1f\x7f]/.test(v)))
      throw new Error('Unsupported metadata');
    return hostCheckoutSchema.parse({ state: 'observed', root, gitDirectory, branch, commit });
  }
  let result: { checkout: Checkout; issue: CheckoutIssue | null };
  try {
    const first = await snapshot();
    const second = await snapshot();
    result =
      canonical(first) === canonical(second)
        ? { checkout: second, issue: null }
        : { checkout: { state: 'unavailable' }, issue: 'metadata-changed' };
  } catch (error) {
    // Missing Git, no commit, unsafe/unreadable repository, timeout, or changing
    // metadata is unknown, never a clean checkout or a matching target branch.
    result = {
      checkout: { state: 'unavailable' },
      issue:
        error instanceof CheckoutReadError
          ? error.issue
          : stage === 'head'
            ? 'head-unavailable'
            : 'repository-unreadable',
    };
  } finally {
    if (temporary)
      try {
        await rm(temporary, { recursive: true, force: true });
      } catch {
        result = { checkout: { state: 'unavailable' }, issue: 'repository-unreadable' };
      }
  }
  return result;
}

// Recorded identities and their digests retain the original schema. Diagnostics
// describe only this read, not the historical work or its source binding.
export async function hostCheckout(directory: string): Promise<Checkout> {
  return (await inspectHostCheckout(directory)).checkout;
}
