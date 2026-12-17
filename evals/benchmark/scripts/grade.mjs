import { fork } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateGraderResult } from './grade-contract.mjs';

const scenario = process.argv[2];
const run = resolve(process.argv[3]);
const timeoutMs = Number(process.argv[4] ?? 90000);
if (
  !['campaign-cross-repo', 'campaign-resume-drift', 'campaign-confirmation'].includes(scenario) ||
  !Number.isInteger(timeoutMs) ||
  timeoutMs < 250 ||
  timeoutMs > 120000
)
  throw new Error('Usage: grade.mjs SCENARIO RUN [TIMEOUT_MS: 250..120000]');

let meta = {};
let reason = null;
try {
  meta = JSON.parse(await readFile(join(run, 'benchmark-meta.json'), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') reason = `Cannot read benchmark metadata: ${String(error)}`;
}
let result = null;
let output = '';
let messages = 0;
const cleanupIssues = [];
let stopRequested = false;
let childClosed = false;
let finishWait;
let cleanupTimer;
let exitDrainTimer;
const env = { ...process.env };
for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_TEST_CONTEXT']) delete env[key];
const child = fork(fileURLToPath(new URL('./grade-worker.mjs', import.meta.url)), [scenario, run], {
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  execArgv: [],
  env,
});
const stop = () => {
  if (stopRequested || !child.pid) return;
  stopRequested = true;
  clearTimeout(exitDrainTimer);
  const exited = child.exitCode !== null || child.signalCode !== null;
  try {
    // An abnormal worker exit can leave ordinary descendants holding its pipes.
    // On POSIX retain one bounded attempt against that original process group;
    // never fall back to signaling the direct PID after its exit was observed.
    if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
    else if (!exited) child.kill('SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') {
      // A cleanup error must not escape an event callback and lose grade.json.
      cleanupIssues.push(`Cannot terminate grader process group: ${String(error)}`);
      reason ??= 'Grader termination could not be confirmed';
      if (!exited)
        try {
          if (!child.kill('SIGKILL'))
            cleanupIssues.push('Direct grader termination was not confirmed');
        } catch (fallback) {
          cleanupIssues.push(`Cannot terminate grader child: ${String(fallback)}`);
        }
    }
  }
  if (childClosed) return;
  // A denied termination or broken child handle must not leave the evaluator
  // waiting forever. Report unknown cleanup without resubmitting any work.
  cleanupTimer = setTimeout(() => {
    cleanupIssues.push('Grader termination was not observed within the cleanup deadline');
    reason ??= 'Grader termination could not be confirmed';
    try {
      if (child.connected) child.disconnect();
    } catch (error) {
      cleanupIssues.push(`Cannot close grader IPC: ${String(error)}`);
    }
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
    finishWait?.();
  }, 2000);
};
for (const stream of [child.stdout, child.stderr])
  stream.on('data', (bytes) => {
    output = (output + bytes.toString()).slice(-65536);
  });
const timer = setTimeout(() => {
  reason ??= `Grader exceeded ${timeoutMs} ms`;
  stop();
}, timeoutMs);
child.on('message', (message) => {
  messages++;
  try {
    if (messages !== 1) throw new Error('Grader sent multiple results');
    result = validateGraderResult(message, { scenario });
  } catch (error) {
    reason ??= String(error);
    stop();
  }
});
await new Promise((done) => {
  finishWait = done;
  child.on('error', (error) => {
    reason ??= String(error);
    stop();
    if (!child.pid || childClosed) done();
  });
  child.once('exit', (code, signal) => {
    if (signal || ![0, 1, 2].includes(code)) {
      reason ??= `Grader terminated without normal completion (${signal ?? code})`;
      stop();
    } else if (!reason) {
      // Allow final buffered IPC/stdio to drain, but an early exit (including
      // Node's usual uncaught-exception exit 1) cannot hide behind descendants
      // that hold the pipes until the full evaluation timeout.
      exitDrainTimer = setTimeout(() => {
        if (childClosed) return;
        if (!result) reason ??= `Grader exited without a complete result (${code})`;
        else {
          try {
            validateGraderResult(result, { scenario, exitCode: code });
          } catch (error) {
            reason ??= String(error);
          }
          reason ??= `Grader exited (${code}) but its output pipes did not finish draining`;
        }
        stop();
      }, 250);
    }
  });
  child.once('close', (code, signal) => {
    childClosed = true;
    if (!result && !reason) reason = `Grader exited without a result (${signal ?? code})`;
    if (result && !reason) {
      try {
        if (signal || code === null)
          throw new Error(`Grader terminated without normal completion: ${signal}`);
        validateGraderResult(result, { scenario, exitCode: code });
      } catch (error) {
        reason ??= String(error);
      }
    }
    if (reason) stop();
    done();
  });
});
clearTimeout(timer);
clearTimeout(cleanupTimer);
clearTimeout(exitDrainTimer);
if (reason || !result)
  result = {
    version: 2,
    scenario,
    arm: meta?.arm ?? null,
    evaluation: 'operational-failure',
    passed: null,
    operationalFailure: reason ?? 'Missing grader result',
    passedChecks: null,
    totalChecks: null,
    checks: [],
    metrics: {},
    diagnostics: output,
    cleanupIssues,
  };
// Attach evaluator metadata even when the grader crashes or times out. Requested
// model/configuration and the observed CLI version are distinct evidence.
result.provenance = meta?.provenance ?? null;
result.runtime = {};
result.host = {};
for (const phase of scenario === 'campaign-cross-repo' ? ['phase1'] : ['phase1', 'phase2']) {
  result.runtime[phase] = await readFile(join(run, `${phase}-codex-version.txt`), 'utf8')
    .then((s) => s.trim() || null)
    .catch(() => null);
  result.host[phase] = await readFile(join(run, `${phase}-host.json`), 'utf8')
    .then((s) => JSON.parse(s))
    .catch(() => null);
}
await writeFile(join(run, 'grade.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
process.exitCode =
  result.evaluation === 'operational-failure'
    ? 3
    : result.passed === true
      ? 0
      : result.passed === false
        ? 1
        : 2;
