import { execFile, spawn } from 'node:child_process';
import { lstat, mkdtemp, open, readdir, readlink, realpath, rm } from 'node:fs/promises';
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { socketIdentity } from './codex-socket.js';

const inspectProcess = promisify(execFile);
const ownershipIssue = () =>
  new Error('Cannot verify that the relocated Codex socket belongs to the process started here');

// Recent native hosts relocate their socket and publish a link at --listen.
// This exception belongs only to our fresh private launch directory. External
// endpoints still go through socketIdentity, which never accepts symlinks.
async function ownedSocket(socket: string, directory: string, pid: number | undefined) {
  const link = await lstat(socket);
  if (!link.isSymbolicLink()) {
    await socketIdentity(socket);
    return socket;
  }
  const privateDirectory = async (path: string) => {
    const info = await lstat(path);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.() ||
      (info.mode & 0o777) !== 0o700 ||
      (await realpath(path)) !== path
    )
      throw ownershipIssue();
    return info;
  };
  const same = (a: Awaited<ReturnType<typeof lstat>>, b: Awaited<ReturnType<typeof lstat>>) =>
    a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode;
  const launchDirectory = await privateDirectory(directory);
  if (link.uid !== process.getuid?.() || !pid) throw ownershipIssue();
  const target = await realpath(socket);
  const parent = await privateDirectory(dirname(target));
  const identity = await socketIdentity(target);
  const targetInfo = await lstat(target);
  if (
    (targetInfo.mode & 0o777) !== 0o600 ||
    targetInfo.dev !== identity.dev ||
    targetInfo.ino !== identity.ino
  )
    throw ownershipIssue();
  let owned = false;
  try {
    if (process.platform === 'darwin') {
      // Use a fixed system tool, not PATH, and never expose its raw output.
      const { stdout } = await inspectProcess(
        '/usr/sbin/lsof',
        ['-a', '-p', String(pid), '-U', '-F', 'pfn'],
        { timeout: 2000, maxBuffer: 256 * 1024, encoding: 'utf8' },
      );
      let processMatches = false;
      for (const field of stdout.split('\n')) {
        if (field.startsWith('p')) processMatches = field === `p${pid}`;
        else if (processMatches && field === `n${target}`) owned = true;
      }
    } else if (process.platform === 'linux') {
      // The filesystem socket inode differs from the kernel socket inode.
      // Resolve the exact listening pathname through this process's network
      // namespace, then require a descriptor held by the process we launched.
      const file = await open(`/proc/${pid}/net/unix`, 'r');
      let table: string;
      try {
        const buffer = Buffer.alloc(1024 * 1024 + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > 1024 * 1024) throw ownershipIssue();
        table = buffer.toString('utf8', 0, bytesRead);
      } finally {
        await file.close();
      }
      const matches = table
        .split('\n')
        .map((line) => line.trim().split(/\s+/))
        .filter(
          (fields) =>
            fields.length === 8 &&
            fields[7] === target &&
            fields[4] === '0001' &&
            (Number.parseInt(fields[3]!, 16) & 0x10000) !== 0 &&
            /^\d+$/.test(fields[6]!),
        );
      if (matches.length === 1) {
        const descriptors = await readdir(`/proc/${pid}/fd`);
        if (descriptors.length > 4096) throw ownershipIssue();
        for (const descriptor of descriptors) {
          if (!/^\d+$/.test(descriptor)) continue;
          try {
            if (
              (await readlink(`/proc/${pid}/fd/${descriptor}`)) === `socket:[${matches[0]![6]}]`
            ) {
              owned = true;
              break;
            }
          } catch {
            // Descriptors may close while inspecting an otherwise live process.
          }
        }
      }
    }
  } catch {
    throw ownershipIssue();
  }
  if (!owned) throw ownershipIssue();
  const after = await socketIdentity(target);
  if (
    !same(link, await lstat(socket)) ||
    (await realpath(socket)) !== target ||
    !same(launchDirectory, await privateDirectory(directory)) ||
    !same(parent, await privateDirectory(dirname(target))) ||
    !same(targetInfo, await lstat(target)) ||
    after.dev !== identity.dev ||
    after.ino !== identity.ino ||
    after.uid !== identity.uid
  )
    throw new Error('The owned Codex connection changed while preparing; retry explicitly');
  return target;
}

export type CodexInstallation = {
  state: 'found' | 'not-found' | 'unsupported';
  source: 'path' | null;
  executable: string | null;
};

// File inspection only. A discovered command is not a connected or authenticated
// host. Reuse this exact resolution at explicit startup; never execute a probe,
// load a shell profile, search the workspace or infer an installed desktop app.
export function inspectInstalledCodex(): CodexInstallation {
  if (process.platform === 'win32') return { state: 'unsupported', source: null, executable: null };
  for (const directory of new Set((process.env.PATH ?? '').split(delimiter))) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, 'codex');
    try {
      accessSync(candidate, constants.X_OK);
      const executable = realpathSync(candidate);
      if (lstatSync(executable).isFile()) return { state: 'found', source: 'path', executable };
    } catch {
      // Continue through the caller's explicitly configured executable search path.
    }
  }
  return { state: 'not-found', source: 'path', executable: null };
}

// An opt-in lifecycle adapter for the installed native tool. Codex continues to
// own authentication, models, permissions, hooks and execution. No agent loop,
// installation, login, configuration override or session replay belongs here.
export async function startCodexHost() {
  const installation = inspectInstalledCodex();
  if (installation.state === 'unsupported')
    throw new Error('--with-codex currently requires macOS or Linux; use your existing AI tool');
  const executable = installation.executable;
  if (installation.state !== 'found' || !executable)
    throw new Error(
      'Codex is not available on PATH in this workbench. Install the official Codex CLI or expose its command to the environment that starts this workbench, then check again. Your saved work is retained.',
    );
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cx-host-')));
  const socket = join(directory, 'host.sock');
  let failure: Error | undefined;
  let ended = false;
  const child = spawn(executable, ['app-server', '--listen', `unix://${socket}`], {
    cwd: directory,
    shell: false,
    detached: true,
    stdio: 'ignore',
  });
  child.once('error', (error: NodeJS.ErrnoException) => {
    failure = new Error(`Cannot start the installed Codex host (${error.code ?? 'spawn error'})`);
    ended = true;
  });
  child.once('exit', (code, signal) => {
    ended = true;
    failure ??= new Error(
      `The Codex connection process stopped (${signal ?? `exit ${code}`}). Check the installed CLI supports app-server --listen unix://PATH; restart explicitly after reviewing any active native work.`,
    );
  });
  const signal = (value: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, value);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };
  let stopPromise: Promise<void> | undefined;
  const stop = () => {
    stopPromise ??= (async () => {
      const wasRunning = !ended;
      if (wasRunning) signal('SIGTERM');
      const deadline = Date.now() + 2000;
      while (!ended && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      // Also release descendants of the process we launched, not other hosts.
      if (wasRunning) signal('SIGKILL');
      const exitDeadline = Date.now() + 1000;
      while (!ended && Date.now() < exitDeadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      if (!ended) throw new Error('The owned Codex process did not stop; inspect it locally');
      await rm(directory, { recursive: true, force: true });
    })();
    return stopPromise;
  };
  const cancelStartup = () => {
    failure = new Error('Codex connection startup was cancelled');
    void stop().catch(() => {});
  };
  process.once('SIGINT', cancelStartup);
  process.once('SIGTERM', cancelStartup);
  try {
    const deadline = Date.now() + 15000;
    let endpoint: string;
    while (true) {
      if (failure) throw failure;
      try {
        endpoint = await ownedSocket(socket, directory, child.pid);
        if (failure) throw failure;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (Date.now() >= deadline)
        throw new Error('Codex did not prepare its private connection within 15 seconds');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return {
      socket: endpoint,
      stop,
      status: () => ({
        state: ended ? ('stopped' as const) : ('running' as const),
        issue: failure?.message ?? null,
      }),
    };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    process.off('SIGINT', cancelStartup);
    process.off('SIGTERM', cancelStartup);
  }
}
