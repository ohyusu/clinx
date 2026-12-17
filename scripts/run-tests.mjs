// Give each repository test run its own temporary workspace. This directory
// belongs to this invocation, not a shared host cache or a user's project.
import { spawn } from 'node:child_process';
import { lstat, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const posix = process.platform !== 'win32';

export async function runInPrivateTestTemp(args, options = {}) {
  const preferred = await realpath(options.tempParent ?? tmpdir());
  // macOS Unix socket addresses are limited to about 104 bytes. Reserve
  // enough room for the native host fixture's own directory and socket.
  const parent =
    process.platform === 'darwin' && Buffer.byteLength(preferred) > 48
      ? await realpath('/tmp')
      : preferred;
  const directory = await mkdtemp(join(parent, 'cx-test-'));
  const owned = await lstat(directory);
  let child;
  let interrupt;
  let termination;
  let result;
  const signalChild = (signal) => {
    if (!child?.pid) return;
    try {
      if (posix) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  const forward = (signal) => {
    interrupt ??= signal;
    signalChild(signal);
    termination ??= setTimeout(() => signalChild('SIGKILL'), 5000);
    termination.unref();
  };
  const onInt = () => forward('SIGINT');
  const onTerm = () => forward('SIGTERM');
  try {
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    child = spawn(process.execPath, args, {
      cwd: options.cwd ?? root,
      env: { ...process.env, TMPDIR: directory, TMP: directory, TEMP: directory },
      stdio: 'inherit',
      detached: posix,
      shell: false,
    });
    result = await new Promise((accept, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => accept({ code, signal }));
    });
    // On interruption the original process group may still contain workers.
    // Do not leave them writing to a directory that is about to be removed.
    if (interrupt) signalChild('SIGKILL');
  } finally {
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
    if (termination) clearTimeout(termination);
    // Fail closed if the directory identity was replaced. Never remove a
    // guessed prefix, a shared temp root, a symlink or an earlier run.
    const current = await lstat(directory).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (current) {
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== owned.dev ||
        current.ino !== owned.ino
      )
        throw new Error('Owned test directory identity changed; refusing cleanup.');
      await rm(directory, { recursive: true, force: true });
    }
  }
  const signal = interrupt ?? result.signal;
  return {
    code: signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : (result.code ?? 1),
    signal,
  };
}

// Keep the default CI fan-out, but allow reviewed runs on a busy development
// machine to reduce it without changing the tests or their deadlines.
export function testConcurrency(value) {
  if (value === undefined) return 4;
  if (typeof value !== 'string' || !/^[1-4]$/.test(value))
    throw new Error('CLINX_TEST_CONCURRENCY must be one of 1, 2, 3, or 4');
  return Number(value);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--coverage'))
    throw new Error('Usage: node scripts/run-tests.mjs [--coverage]');
  const concurrency = testConcurrency(process.env.CLINX_TEST_CONCURRENCY);
  const files = (await readdir(join(root, 'test')))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => join('test', name));
  if (!files.length) throw new Error('No repository tests found.');
  const coverage = args.length
    ? [
        '--experimental-test-coverage',
        '--test-coverage-include=dist/*.js',
        '--test-coverage-include=bin/*.mjs',
      ]
    : [];
  const result = await runInPrivateTestTemp([
    '--test',
    '--test-concurrency=' + concurrency,
    ...coverage,
    ...files,
  ]);
  process.exitCode = result.code;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main();
