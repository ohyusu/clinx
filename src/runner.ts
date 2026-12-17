import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

export type RunState =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed-out'
  | 'output-limit'
  | 'unknown';
export interface RunResult {
  state: RunState;
  reason: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  bytes: number;
}
export interface Channel {
  send(data: string): void;
  end(mode?: 'readback'): void;
  stop(reason: string): void;
}
export interface RunOptions {
  executable: string;
  args?: readonly string[];
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  stdin?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  onStart?: (channel: Channel) => void;
  onData?: (chunk: Buffer, channel: Channel) => void;
}

/** A process group is a lifecycle boundary, not a sandbox. Children can detach. */
export async function runBounded(options: RunOptions): Promise<RunResult> {
  if (process.platform === 'win32')
    throw Error('Controlled execution requires POSIX process groups');
  const {
    executable,
    cwd,
    args = [],
    signal,
    timeoutMs = 60_000,
    maxOutputBytes = 262_144,
  } = options;
  if (!isAbsolute(executable) || !isAbsolute(cwd))
    throw Error('Use absolute executable and working directory paths');
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 3_600_000 ||
    !Number.isSafeInteger(maxOutputBytes) ||
    maxOutputBytes < 1 ||
    maxOutputBytes > 8_388_608
  )
    throw Error('Execution budget out of range');
  const empty = { exitCode: null, signal: null, stdout: '', stderr: '', bytes: 0 };
  if (signal?.aborted) return { ...empty, state: 'cancelled', reason: 'Cancelled before start' };
  return new Promise<RunResult>((resolve) => {
    // Hosts keep their own settings. Only explicitly shared operation identifiers cross the Clinx boundary.
    const env = Object.fromEntries(
      Object.entries(options.env ?? process.env).filter(
        ([name]) =>
          !name.toUpperCase().startsWith('CLINX_') ||
          ['CLINX_WORK_ID', 'CLINX_EXECUTION_ID', 'CLINX_RUN_KEY'].includes(name),
      ),
    );
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      detached: true,
      stdio: 'pipe',
      env,
    });
    const stdout: Buffer[] = [],
      stderr: Buffer[] = [];
    let bytes = 0,
      settled = false,
      matchedReadback = false,
      stopState: RunState | undefined,
      reason = '';
    let kill: NodeJS.Timeout | undefined, failSafe: NodeJS.Timeout | undefined;
    function group(code: NodeJS.Signals | 0) {
      if (!child.pid) return false;
      try {
        process.kill(-child.pid, code);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    }
    function finish(code: number | null, sig: NodeJS.Signals | null, groupGone = false) {
      if (settled) return;
      settled = true;
      clearTimeout(alarm);
      clearTimeout(kill);
      clearTimeout(failSafe);
      signal?.removeEventListener('abort', abort);
      // A detached parent may have exited before its children closed their descriptors.
      if (!groupGone && child.pid && group('SIGKILL') && !stopState) {
        stopState = 'unknown';
        reason = 'The process group outlived its leader';
      }
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      resolve({
        state: stopState ?? (code === 0 ? 'completed' : sig ? 'unknown' : 'failed'),
        reason: reason || (sig ? 'Interrupted by ' + sig : 'Process exited with code ' + code),
        exitCode: code,
        signal: sig,
        bytes,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      });
    }
    function stop(state: RunState, message: string) {
      if (settled || stopState) return;
      stopState = state;
      reason = message;
      group('SIGTERM');
      kill = setTimeout(() => group('SIGKILL'), 200);
      failSafe = setTimeout(() => {
        stopState = 'unknown';
        reason = 'Process shutdown not confirmed';
        finish(null, null);
      }, 1500);
    }
    const abort = () => stop('cancelled', 'Stop requested. Check any effects already performed.');
    const expire = () => stop('timed-out', 'Wall time budget exhausted');
    const deadline = performance.now() + timeoutMs;
    const alarm = setTimeout(expire, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    const channel: Channel = {
      send(data) {
        if (!settled && !stopState && child.stdin.writable) child.stdin.write(data);
        else stop('unknown', 'The original host input channel is closed');
      },
      end(mode) {
        matchedReadback = mode === 'readback';
        child.stdin.end();
      },
      stop(message) {
        stop('unknown', message);
      },
    };
    function observe(chunk: Buffer, isError: boolean) {
      if (settled || stopState) return;
      const remaining = maxOutputBytes - bytes;
      (isError ? stderr : stdout).push(chunk.subarray(0, remaining));
      bytes += chunk.length;
      if (bytes > maxOutputBytes) {
        stop('output-limit', 'Combined output budget exhausted');
        return;
      }
      if (!isError)
        try {
          options.onData?.(chunk, channel);
        } catch {
          stop('unknown', 'Host output could not be processed');
        }
    }
    child.stdout.on('data', (chunk) => observe(chunk, false));
    child.stderr.on('data', (chunk) => observe(chunk, true));
    child.stdout.on('error', () => stop('unknown', 'Process output unavailable'));
    child.stderr.on('error', () => stop('unknown', 'Process diagnostics unavailable'));
    child.stdin.on('error', () => stop('unknown', 'Process input interrupted'));
    child.once('error', (error) => {
      if (child.pid) {
        stop('unknown', 'Process control error');
        return;
      }
      stopState = 'failed';
      reason = 'Process did not start: ' + (error as NodeJS.ErrnoException).code;
      finish(null, null);
    });
    child.once('close', (code, sig) => {
      // Only a clean readback can use the remaining budget to reap helpers.
      // Neither the reply nor closed pipes prove the process group is gone.
      const readback = matchedReadback && code === 0 && !sig;
      const drainUntil = readback ? deadline : Math.min(deadline, performance.now() + 350);
      const drain = () => {
        if (settled) return;
        const alive = group(0);
        const remaining = drainUntil - performance.now();
        if (!stopState && alive && remaining > 0) {
          setTimeout(drain, 20);
          return;
        }
        // Under load the close event or a poll may run before the overdue alarm.
        if (performance.now() >= deadline) expire();
        finish(code, sig, !alive);
      };
      drain();
    });
    child.once('spawn', () => {
      if (signal?.aborted) {
        abort();
        return;
      }
      try {
        if (options.onStart) options.onStart(channel);
        else child.stdin.end(options.stdin);
      } catch {
        stop('unknown', 'Host initialization interrupted');
      }
    });
  });
}
