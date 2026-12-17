import { lstat, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBounded } from '../evidence.js';
import { bytesHash, digest, ensure, Fault } from '../identity.js';
import {
  execute,
  executionStatus,
  previewExecution,
  type ExecutionInput,
  type ExecutionOptions,
} from '../execution/index.js';
import type { Workspace } from '../task.js';
import type { Observation } from '../schema.js';
import { DevicePlan, evaluateDevice, verifyInventory, type Workload } from './protocol.js';

async function prepare(scope: string, api: Workspace, input: unknown) {
  const plan = DevicePlan.parse(input);
  const result = await api.result(plan.work),
    user = await api.me();
  const { work } = result;
  ensure(
    user.roles.includes('verifier') &&
      (!work.goal.independent || ![work.author, work.goal.executor].includes(user.actor)),
    'FORBIDDEN',
    'An eligible verifier is required',
    403,
  );
  const previous = executionStatus(scope, plan.work, plan.id);
  ensure(
    work.rev === plan.rev &&
      work.window === plan.window &&
      work.candidate === plan.candidate &&
      !work.archived &&
      (work.seq === plan.expected || previous),
    'STALE',
    'Review the current device scope before starting',
    409,
  );
  if (!previous) {
    try {
      await api.receipt(plan.id);
      throw new Fault('CONFLICT', 'This request already belongs to another operation', 409);
    } catch (error) {
      if (!(error instanceof Fault && error.code === 'NOT_FOUND')) throw error;
    }
  }
  const cell = result.cells.find(
    (row) => row.check === plan.check && row.combination === plan.combination,
  );
  const group = work.goal.combinations.find((g) => g.id === plan.combination);
  ensure(
    cell?.criterion.method === 'automated' &&
      cell.criterion.subject === 'device' &&
      group?.consumer === 'android:' + plan.kind &&
      group.data === plan.dataset &&
      group.environment === plan.route,
    'WRONG_SCOPE',
    'Select an automated device check and its exact Android consumer, environment and dataset',
  );
  const component = result.content?.components.find((c) => c.id === plan.component);
  ensure(component, 'WRONG_BUILD', 'Select an application component from this candidate');
  ensure(isAbsolute(plan.adb), 'MISSING_ADB', 'An absolute ADB executable is required');
  plan.adb = await realpath(plan.adb);
  const adbHash = bytesHash(await readBounded(plan.adb, 128 * 1024 * 1024));
  let issuer: string | null = null;
  if (plan.kind === 'hardware') {
    const file = join(scope, 'android-inventory.pub');
    const stat = await lstat(file);
    ensure(
      stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.() && !(stat.mode & 0o022),
      'UNTRUSTED',
      'An operator-owned inventory key is required',
    );
    issuer = (await readBounded(file, 8192)).toString('utf8');
  }
  const job: Workload = {
    plan,
    apk: component.artifact,
    issuer,
    adbHash,
    project: user.project,
    actor: user.actor,
    epoch: user.epoch,
  };
  if (plan.kind === 'hardware') verifyInventory(job, plan.enrolled?.identity.fingerprintHash ?? '');
  const request: ExecutionInput = {
    host: 'command',
    id: plan.id,
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    executable: process.execPath,
    args: ['worker.js'],
    stdin: JSON.stringify(job),
    inputs: ['worker.js', 'protocol.js'],
    resources: ['device:' + bytesHash(plan.serial), 'data:' + bytesHash(plan.dataset)],
    timeoutMs: plan.timeoutMs + 3000,
    maxOutputBytes: 131072,
    targetRevision: String(plan.rev),
    retainOutput: true,
  };
  const preview = previewExecution(scope, plan.work, request);
  return { job, request, preview, previous };
}

export async function previewDevice(scope: string, api: Workspace, input: unknown) {
  const { job, preview } = await prepare(scope, api, input);
  return {
    plan: job.plan,
    apk: job.apk,
    adbHash: job.adbHash,
    digest: preview.digest,
    warning:
      'Explicit test device only. Starts ADB and the installed instrumentation, which can change device and application state. No installation or device enumeration is requested.',
  };
}

export async function runDevice(
  scope: string,
  api: Workspace,
  input: unknown,
  approval: string,
  options: ExecutionOptions = {},
) {
  const { job, preview, request, previous } = await prepare(scope, api, input),
    { plan } = job;
  ensure(
    preview.digest === approval,
    'STALE',
    'Review this exact Android test before launching',
    409,
  );
  const reservation = 'device-' + digest(plan.id);
  const target = { work: plan.work, rev: plan.rev, candidate: plan.candidate, window: plan.window };
  const dispatch = async () => {
    ensure(
      !options.signal?.aborted && (!options.authorized || options.authorized()),
      'STOPPED',
      'Authorization expired or aborted',
    );
    const started = await api.reserveProbe({
      ...target,
      type: 'reserve',
      requestId: reservation,
      expected: plan.expected,
      operation: plan.id,
      approval,
    });
    const stop = new AbortController();
    let polling = false;
    const check = async () => {
      if (polling) return;
      polling = true;
      try {
        const current = await api.me();
        const { work } = await api.result(plan.work);
        if (
          current.actor !== job.actor ||
          current.epoch !== job.epoch ||
          work.seq !== started.seq ||
          work.pending?.id !== plan.id ||
          work.pending.approval !== approval
        )
          stop.abort();
      } catch {
        stop.abort();
      } finally {
        polling = false;
      }
    };
    await check();
    ensure(!stop.signal.aborted, 'STOPPED', 'Verification reservation or authority changed');
    const timer = setInterval(check, 500);
    try {
      return await execute(scope, plan.work, request, approval, {
        ...options,
        signal: options.signal ? AbortSignal.any([stop.signal, options.signal]) : stop.signal,
        effectsUnconfirmed: (status) =>
          (status.state !== 'completed' &&
            !(status.state === 'failed' && status.exitCode === 75)) ||
          !!options.effectsUnconfirmed?.(status),
      });
    } finally {
      clearInterval(timer);
    }
  };
  if (previous) {
    const reserved = await api.receipt(reservation);
    ensure(
      previous.digest === approval &&
        reserved.type === 'reserve' &&
        reserved.work === plan.work &&
        reserved.seq === plan.expected + 1,
      'CONFLICT',
      'The stored operation does not match the reviewed device request',
      409,
    );
  }
  const result = previous ?? (await dispatch());
  const { id, state, digest: executionDigest, reason } = result;
  const execution = { id, state, digest: executionDigest, reason };
  if (['running', 'waiting', 'conflict', 'unknown'].includes(state))
    return { execution, observation: null, receipt: null };
  let observation: Observation;
  try {
    ensure(state === 'completed', 'INCOMPLETE', result.stderr.trim().slice(0, 300) || reason);
    observation = evaluateDevice(
      job,
      JSON.parse(result.stdout),
      result.startedAt,
      result.updatedAt,
    );
  } catch (error) {
    observation = {
      combination: plan.combination,
      check: plan.check,
      observedAt: result.updatedAt,
      outcome: 'unknown',
      actual: error instanceof Fault ? error.message : 'Missing or malformed device trace',
      route: digest([plan.route, executionDigest]),
      reference: digest([executionDigest, state, result.updatedAt]),
      loaded: [],
    };
  }
  const current = await api.me();
  ensure(
    current.actor === job.actor && current.epoch === job.epoch,
    'REVOKED',
    'Verification authority changed',
    403,
  );
  const receipt = await api.observe(
    {
      work: plan.work,
      requestId: plan.id,
      type: 'record',
      rev: plan.rev,
      expected: plan.expected + 1,
      window: plan.window,
      candidate: plan.candidate,
      items: [observation],
    },
    'adapter',
  );
  const currentResult = await api.result(plan.work);
  const cell = currentResult.cells.find(
    (c) => c.combination === plan.combination && c.check === plan.check,
  );
  const applicable = Boolean(
    currentResult.complete &&
      !currentResult.work.pending &&
      !currentResult.work.archived &&
      cell?.state === 'pass' &&
      cell.facts.some(
        (f) =>
          f.event === receipt.seq &&
          f.producer === receipt.actor &&
          f.reference === observation.reference,
      ),
  );
  return { execution, observation, receipt, applicable };
}

export { DevicePlan, DeviceTrace } from './protocol.js';
