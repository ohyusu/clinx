// Optional local pilot for the existing original fixtures. This is not the
// controlled CI benchmark, an acceptance runner or an agent runtime.
import { execFileSync, spawn } from 'node:child_process';
import {
  changedPaths,
  manifestDigest,
  ordered,
  projectFiles,
  readMaterial,
  sha,
  snapshotFiles,
  verifyPrepared,
} from './pair-materials.mjs';
import { openSync, closeSync, writeSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const arms = ['baseline', 'skill-cli'];
const maxTraceBytes = 16 * 1024 * 1024;
const scenarios = ['greenfield', 'brownfield', 'cold-start', 'bulk-reset'];

export function codexArgs(model, workspace) {
  return [
    '-a',
    'never',
    'exec',
    '--ignore-user-config',
    '--ephemeral',
    '-m',
    model,
    '-c',
    'model_reasoning_effort="medium"',
    '-c',
    'sandbox_workspace_write.network_access=false',
    '-s',
    'workspace-write',
    '--skip-git-repo-check',
    '--json',
    '-C',
    workspace,
    '-',
  ];
}

export function summarizeExecution(trace, execution) {
  const events = [];
  let malformed = false;
  for (const line of trace.split('\n').filter(Boolean)) {
    try {
      const event = JSON.parse(line);
      if (!event || typeof event.type !== 'string') malformed = true;
      else events.push(event);
    } catch {
      malformed = true;
    }
  }
  const typed = (type) => events.filter((event) => event.type === type);
  const threads = typed('thread.started'),
    starts = typed('turn.started'),
    completed = typed('turn.completed'),
    failed = typed('turn.failed');
  const last = events.at(-1);
  const complete =
    !malformed &&
    threads.length === 1 &&
    starts.length === 1 &&
    completed.length === 1 &&
    events.indexOf(threads[0]) < events.indexOf(starts[0]) &&
    events.indexOf(starts[0]) < events.indexOf(completed[0]) &&
    !failed.length &&
    last?.type === 'turn.completed';
  const state = execution.timedOut
    ? 'timed-out'
    : execution.traceLimit
      ? 'trace-limit'
      : execution.launchError || (!events.length && execution.code !== 0)
        ? 'launch-failed'
        : failed.length
          ? 'turn-failed'
          : complete && execution.code === 0 && !execution.signal
            ? 'turn-completed'
            : 'incomplete';
  const usage = state === 'turn-completed' ? completed[0].usage : null;
  const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
  return {
    state,
    eventCount: events.length,
    malformed,
    completedCommands: typed('item.completed').filter((e) => e.item?.type === 'command_execution')
      .length,
    inputTokens: count(usage?.input_tokens),
    cachedInputTokens: count(usage?.cached_input_tokens),
    outputTokens: count(usage?.output_tokens),
    cost: null,
    hiddenAcceptance: null,
    originalTests: null,
    scopeViolations: null,
  };
}

const writeRecord = (path, value) =>
  writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

async function captureCandidate(workspace, directory, initial) {
  try {
    const hashes = await snapshotFiles(workspace, { skipGit: true, allowLinks: false });
    const record = {
      version: 1,
      scope: 'project-file-bytes-excluding-git-metadata',
      hashes,
      digest: manifestDigest(hashes),
      changes: changedPaths(projectFiles(initial.hashes), hashes),
    };
    const path = join(directory, 'candidate-manifest.json');
    await writeRecord(path, record);
    return {
      state: 'captured',
      manifestSha256: sha(await readMaterial(path)),
      digest: record.digest,
      changedFiles: record.changes.length,
    };
  } catch (error) {
    return { state: 'unavailable', reason: String(error) };
  }
}

// A read-only check before independent grading; this never runs candidate code
// or promotes a recorded native completion into acceptance.
export async function verifyCandidate(directory) {
  const execution = JSON.parse(await readMaterial(join(directory, 'execution.json')));
  if (execution.state !== 'turn-completed' || execution.candidate?.state !== 'captured')
    throw new Error('No completed turn with a captured candidate');
  const bytes = await readMaterial(join(directory, 'candidate-manifest.json'));
  if (sha(bytes) !== execution.candidate.manifestSha256)
    throw new Error('Candidate manifest changed');
  const manifest = JSON.parse(bytes);
  const actual = manifestDigest(
    await snapshotFiles(join(directory, 'project'), { skipGit: true, allowLinks: false }),
  );
  if (
    actual !== execution.candidate.digest ||
    actual !== manifest.digest ||
    actual !== manifestDigest(manifest.hashes)
  )
    throw new Error('Candidate material changed after the recorded turn');
  return { state: 'matched', digest: actual, acceptance: 'not-evaluated' };
}

async function executeArm(prepared, directory, model, timeoutMs, initial, inputSha256) {
  try {
    await verifyPrepared(directory, initial, inputSha256);
  } catch (error) {
    const record = {
      arm: prepared.variant,
      ...summarizeExecution('', { launchError: String(error), code: null }),
      state: 'input-drift',
      launchError: String(error),
      elapsedMs: null,
      candidate: { state: 'not-captured' },
    };
    await writeRecord(join(directory, 'execution.json'), record);
    return record;
  }
  const stdoutPath = join(directory, 'agent.jsonl');
  const stderrPath = join(directory, 'agent.stderr');
  const prompt = (await readMaterial(prepared.request)).toString('utf8');
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const stdout = openSync(stdoutPath, 'wx', 0o600);
  let stderr;
  let timedOut = false,
    traceLimit = false,
    launchError = null;
  let result;
  try {
    stderr = openSync(stderrPath, 'wx', 0o600);
    result = await new Promise((done) => {
      const group = process.platform !== 'win32';
      const child = spawn('codex', codexArgs(model, prepared.workspace), {
        cwd: prepared.workspace,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: group,
      });
      const stop = () => {
        try {
          if (group && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') launchError ??= String(error);
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
      for (const [stream, fd] of [
        [child.stdout, stdout],
        [child.stderr, stderr],
      ]) {
        let written = 0;
        stream.on('data', (bytes) => {
          if (written >= maxTraceBytes) return;
          try {
            const retained = bytes.subarray(0, maxTraceBytes - written);
            let offset = 0;
            while (offset < retained.length) {
              const size = writeSync(fd, retained, offset, retained.length - offset);
              if (!size) throw new Error('Trace write made no progress');
              offset += size;
            }
            written += retained.length;
            if (retained.length !== bytes.length || written === maxTraceBytes) {
              traceLimit = true;
              stop();
            }
          } catch (error) {
            launchError ??= String(error);
            stop();
          }
        });
      }
      child.on('error', (error) => {
        launchError ??= String(error);
      });
      child.stdin.on('error', (error) => {
        if (error.code !== 'EPIPE') {
          launchError ??= String(error);
          stop();
        }
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        done({ code, signal });
      });
      child.stdin.end(prompt);
    });
  } finally {
    closeSync(stdout);
    if (stderr !== undefined) closeSync(stderr);
  }
  const execution = { ...result, timedOut, traceLimit, launchError };
  const summary = summarizeExecution(await readFile(stdoutPath, 'utf8'), execution);
  const record = {
    arm: prepared.variant,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Math.round(performance.now() - start),
    ...execution,
    ...summary,
    candidate: await captureCandidate(prepared.workspace, directory, initial),
  };
  await writeRecord(join(directory, 'execution.json'), record);
  return record;
}

async function run(output, scenario, model, timeoutMs) {
  if (
    !scenarios.includes(scenario) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(model) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 600000
  )
    throw new Error('Use an explicit scenario, model and optional deadline (1000–600000 ms)');
  const host = execFileSync('codex', ['--version'], { encoding: 'utf8', timeout: 10000 }).trim();
  await mkdir(output, { mode: 0o700 });
  const prepared = arms.map((arm) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [join(here, 'prepare.mjs'), scenario, arm, join(output, arm)],
        { encoding: 'utf8', timeout: 60000 },
      ),
    ),
  );
  const manifestBytes = await Promise.all(prepared.map((p) => readMaterial(p.inputs)));
  const manifests = manifestBytes.map((bytes) => JSON.parse(bytes));
  const raw = (manifest) =>
    ordered(manifest.hashes).filter(([path]) => path.startsWith('project/'));
  if (JSON.stringify(raw(manifests[0])) !== JSON.stringify(raw(manifests[1])))
    throw new Error('Raw project inputs differ; no agent launched');
  const oracle =
    scenario === 'cold-start' || scenario === 'bulk-reset'
      ? sha(await readFile(join(here, 'grade-' + scenario + '.mjs')))
      : null;
  await writeRecord(join(output, 'protocol.json'), {
    version: 1,
    scenario,
    host,
    requestedModel: model,
    reasoningEffort: 'medium',
    timeoutMs,
    arms,
    rawProjectSha256: sha(JSON.stringify(raw(manifests[0]))),
    oracleSha256: oracle,
    inputManifestSha256: Object.fromEntries(
      prepared.map((p, index) => [p.variant, sha(manifestBytes[index])]),
    ),
    evaluationToolsSha256: Object.fromEntries(
      await Promise.all(
        ['run-codex-pair.mjs', 'prepare.mjs', 'pair-materials.mjs'].map(async (path) => [
          path,
          sha(await readMaterial(join(here, path))),
        ]),
      ),
    ),
    permission: 'workspace-write, network disabled, approvals never',
    limits: [
      'One sequential run per arm; fixed order may affect timing.',
      'Requested host settings and native trace are not isolation or model attestations.',
      'Prepared dependency link targets are recorded, not their contents. Candidate manifests bind file bytes, not modes, empty directories or Git metadata.',
      'No evaluator feedback or candidate code execution by this runner. Acceptance is unmeasured.',
    ],
  });
  const results = [];
  for (const [index, p] of prepared.entries()) {
    const record = await executeArm(
      p,
      join(output, p.variant),
      model,
      timeoutMs,
      manifests[index],
      sha(manifestBytes[index]),
    );
    results.push(record);
    console.log(
      JSON.stringify({ arm: record.arm, state: record.state, elapsedMs: record.elapsedMs }),
    );
  }
  await writeRecord(join(output, 'executions.json'), {
    version: 1,
    results,
    acceptance: 'not-evaluated',
  });
  return results.every((r) => r.state === 'turn-completed' && r.candidate.state === 'captured')
    ? 0
    : 1;
}

if (
  process.argv[1] &&
  (await realpath(process.argv[1]).catch(() => null)) ===
    (await realpath(fileURLToPath(import.meta.url)))
) {
  const [, , output, scenario, model, timeout = '180000'] = process.argv;
  try {
    if (output === '--verify-candidate' && process.argv.length === 4 && scenario) {
      console.log(JSON.stringify(await verifyCandidate(resolve(scenario)), null, 2));
    } else {
      if (![5, 6].includes(process.argv.length) || !output || !scenario || !model)
        throw new Error(
          'Usage: node evals/run-codex-pair.mjs NEW_OUTPUT SCENARIO MODEL [TIMEOUT_MS] | --verify-candidate ARM_DIRECTORY',
        );
      process.exitCode = await run(resolve(output), scenario, model, Number(timeout));
    }
  } catch (error) {
    console.error(String(error));
    process.exitCode = 3;
  }
}
