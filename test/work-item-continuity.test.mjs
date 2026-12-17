import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import {
  prepareHostContinuation,
  inspectHostContinuation,
  continueInHost,
} from '../dist/host-continuation.js';
import { reviewHostTurns, inspectHostInputs } from '../dist/review-host-turns.js';
import { hostWorkIndex } from '../dist/host-work.js';
import {
  reviewWorkItemProgress,
  saveWorkItemProgress,
  reviewWorkItems,
  previewWorkItems,
  saveWorkItems,
} from '../dist/work-items.js';
import { reviewResults } from '../dist/review-results.js';
import { selectVerificationWork } from '../dist/work-verification.js';
import { previewReviewExecution, reviewExecutions } from '../dist/review-execution.js';
import { addEvidence } from '../dist/evidence.js';
import { addFeedback } from '../dist/feedback.js';
import { openWorkspace } from '../dist/workspace.js';

const session = '12345678-1234-4234-8234-123456789abc';
const scenario = (id) => ({
  id,
  title: id + ' consumer',
  surfaces: ['web'],
  entry: 'Inspect fixture',
  preconditions: [],
  steps: ['Retry'],
  expected: ['Retry works'],
  recovery: 'Close fixture',
  obligations: ['behavior'],
});
async function setup(t) {
  const root = await fixture((config) => {
    config.sources.push({ id: 'service', path: 'service', inputs: ['src'] });
    config.checks.push({ ...config.checks[0], id: 'service-unit', source: 'service' });
  });
  await put(join(root, 'service/src/input.txt'), 'Service original');
  const task = {
    ...contract(),
    scenarios: [scenario('web-scene'), scenario('service-scene')],
    workItems: [
      {
        id: 'web',
        title: 'Web retry',
        outcome: 'Usable retry control',
        sources: ['main'],
        dependsOn: [],
        scenarios: ['web-scene'],
      },
      {
        id: 'service',
        title: 'Service retry',
        outcome: 'Retry service',
        sources: ['service'],
        dependsOn: [],
        scenarios: ['service-scene'],
      },
      {
        id: 'integration',
        title: 'Consumer integration',
        outcome: 'Integrate checked service output',
        sources: ['main'],
        dependsOn: ['service'],
        scenarios: ['web-scene'],
      },
    ],
    obligations: [{ ...contract().obligations[0], checks: ['unit', 'service-unit'] }],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, task };
}
async function progress(root, item, state, blockers = []) {
  const p = await reviewWorkItemProgress(root, 'change', item);
  return saveWorkItemProgress(root, 'change', item, {
    id: randomUUID(),
    expectedHead: p.head,
    expectedBasisDigest: p.basisDigest,
    state,
    actor: 'Synthetic engineer',
    summary: 'Explicit local ' + state,
    next: 'Inspect current facts',
    blockers,
  });
}
async function selection(root, item = 'web') {
  return (await reviewWorkItemProgress(root, 'change', item)).selection;
}
async function native(t, root, { lost = false } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cwi-'))),
    socket = join(directory, 's');
  const server = createServer(),
    wss = new WebSocketServer({ server }),
    clients = new Set(),
    calls = [];
  const cwd = await realpath(root);
  let current;
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (bytes) => {
      const m = JSON.parse(bytes);
      calls.push(m);
      const send = (data) => ws.send(JSON.stringify(data));
      const thread = { id: session, cwd, status: { type: 'idle' }, canAcceptDirectInput: null };
      if (m.method === 'initialize') send({ id: m.id, result: {} });
      if (m.method === 'thread/read') send({ id: m.id, result: { thread } });
      if (m.method === 'thread/resume')
        send({
          id: m.id,
          result: {
            thread,
            cwd,
            model: 'fixture',
            modelProvider: 'fixture',
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            sandbox: { type: 'workspaceWrite' },
          },
        });
      if (m.method === 'turn/start') {
        current = ws;
        if (lost) {
          ws.terminate();
          return;
        }
        send({
          id: m.id,
          result: {
            turn: {
              id: 'turn-' + calls.filter((c) => c.method === 'turn/start').length,
              status: 'inProgress',
            },
          },
        });
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  const bridge = await reviewHostTurns(root, socket);
  t.after(async () => {
    await bridge.stop();
    for (const client of clients) client.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return {
    bridge,
    calls,
    complete() {
      current.send(
        JSON.stringify({
          method: 'turn/completed',
          params: {
            threadId: session,
            turn: {
              id: 'turn-' + calls.filter((c) => c.method === 'turn/start').length,
              status: 'completed',
              error: null,
            },
          },
        }),
      );
    },
  };
}
async function until(fn) {
  for (let i = 0; i < 100; i++) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('Fixture timed out');
}

test('selected work item handoff fingerprints only its required projects and preserves unassigned facts without implying isolated checks', async (t) => {
  const { root } = await setup(t);
  for (const scene of ['web-scene', 'service-scene', undefined]) {
    const path = '.clinx/inbox/' + randomUUID() + '.txt';
    await put(join(root, path), 'Observed original fixture');
    await addEvidence(await openWorkspace(root), 'change', {
      ...(scene ? { scenario: scene } : {}),
      obligations: ['behavior'],
      observedAt: '2026-01-01T00:00:00Z',
      observer: 'Fixture',
      method: 'manual',
      target: { identity: 'Fixture', revision: 'one' },
      outcome: 'fail',
      summary: scene || 'Unassigned observation',
      limitations: [],
      artifacts: [{ path, description: 'Fixture observation' }],
    });
    await addFeedback(root, 'change', {
      id: scene || 'unassigned',
      ...(scene ? { scenario: scene } : {}),
      title: scene || 'Unassigned feedback',
      reportedAt: '2026-01-01T00:00:00Z',
      reporter: 'Fixture',
      target: { identity: 'Fixture', revision: 'one' },
      actual: 'Recorded mismatch',
      expected: 'Expected retry',
      steps: ['Inspect'],
      references: [],
    });
  }
  const workItem = await selection(root),
    before = await taskHandoff(root, 'change', { workItem });
  assert.deepEqual(before.selectedWorkItem, workItem);
  assert.deepEqual(
    before.snapshot.inputs.map((s) => s.id),
    ['main'],
  );
  assert.deepEqual(
    before.snapshot.evidence.records.map((r) => r.observation.scenario).sort(),
    ['web-scene', undefined].sort(),
  );
  assert.deepEqual(before.snapshot.feedback.records.map((r) => r.id).sort(), [
    'unassigned',
    'web-scene',
  ]);
  assert.deepEqual(
    before.snapshot.checks.map((c) => c.id),
    ['unit', 'service-unit'],
  );
  await put(join(root, 'service/src/input.txt'), 'Independent service edits');
  assert.equal(
    (await taskHandoff(root, 'change', { workItem, expectedDigest: before.digest })).digest,
    before.digest,
  );
  await rename(join(root, 'service'), join(root, 'service-offline'));
  const after = await taskHandoff(root, 'change', { workItem, expectedDigest: before.digest });
  assert.equal(after.digest, before.digest);
  assert.match(after.markdown, /does not isolate or narrow/);
  await assert.rejects(previewReviewExecution(root, 'change', 'local'), /service|source|ENOENT/i);
  await assert.rejects(
    taskHandoff(root, 'change', { workItem, scenario: 'service-scene' }),
    /outside this work item/,
  );
  await assert.rejects(
    taskHandoff(root, 'change', { workItem, feedback: 'service-scene' }),
    /outside this work item/,
  );
});

test('independent implementation prepares while downstream implementation waits; investigating dependencies remains explicit', async (t) => {
  const { root } = await setup(t);
  await progress(root, 'service', 'blocked', ['Deployment unavailable']);
  const { bridge, calls } = await native(t, root),
    web = await selection(root),
    downstream = await selection(root, 'integration');
  const prepared = await bridge.prepare('change', {
    session,
    source: 'main',
    workItem: web,
    focus: 'build',
  });
  assert.deepEqual(prepared.input.workItem, web);
  assert.equal(prepared.contextSummary.workItem.id, 'web');
  const count = calls.length;
  await assert.rejects(
    bridge.prepare('change', { session, source: 'main', workItem: downstream, focus: 'build' }),
    /waiting for checked dependencies/,
  );
  assert.equal(calls.length, count);
  const investigation = await bridge.prepare('change', {
    session,
    source: 'main',
    workItem: downstream,
    focus: 'discover',
  });
  assert.deepEqual(investigation.input.workItem, downstream);
  assert.match(investigation.markdown, /Waiting or unknown/);
  assert.equal(investigation.contextSummary.changes, true);
  assert.match(investigation.markdown, /Explicit local blocked/);
  assert.match(investigation.markdown, /Deployment unavailable/);
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 0);
  await assert.rejects(
    bridge.prepare('change', {
      session,
      source: 'service',
      workItem: downstream,
      focus: 'discover',
    }),
    /source declared by this work item/,
  );
  await assert.rejects(
    bridge.prepare('change', { session, workItem: web }),
    /source declared by this work item/,
  );
});

test('terminal preparation carries exact item in input and argv, and original unknown records recover after declarations disappear', async (t) => {
  const { root } = await setup(t),
    workItem = await selection(root);
  const prepared = await prepareHostContinuation(root, 'change', {
    host: 'codex',
    session,
    source: 'main',
    workItem,
  });
  assert.deepEqual(prepared.input.workItem, workItem);
  assert.deepEqual(JSON.parse(prepared.argv[prepared.argv.indexOf('--work-item') + 1]), workItem);
  const continuation = 'Original continuation retained';
  const request = {
    version: 1,
    taskId: 'change',
    input: prepared.input,
    createdAt: '2026-01-01T00:00:00Z',
    cwd: prepared.cwd,
    continuationDigest: sha256(continuation),
  };
  const directory = join(root, '.clinx/host-operations/change', prepared.input.id);
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await rename(join(root, 'clinx.config.json'), join(root, 'clinx.config.unavailable'));
  assert.deepEqual(
    (await inspectHostContinuation(root, 'change', prepared.input.id)).request.input.workItem,
    workItem,
  );
  assert.equal((await continueInHost(root, 'change', prepared.input)).alreadyRecorded, true);
  const records = (await hostWorkIndex(root, 'change')).records;
  assert.deepEqual(records[0].workItem, workItem);
  assert.equal(records[0].state, 'unknown');
});

test('browser unknown work preserves item and cannot replay or drop its original association', async (t) => {
  const { root } = await setup(t),
    workItem = await selection(root),
    { bridge, calls } = await native(t, root, { lost: true });
  const p = await bridge.prepare('change', { session, source: 'main', workItem });
  await bridge.start('change', p.input);
  const read = await until(async () => {
    const value = await bridge.inspect('change', p.input.id);
    return value.state === 'unknown' ? value : null;
  });
  assert.deepEqual(read.request.input.workItem, workItem);
  await rename(join(root, 'clinx.config.json'), join(root, 'clinx.config.unavailable'));
  assert.deepEqual((await bridge.start('change', p.input)).request.input.workItem, workItem);
  const { workItem: omitted, ...wrong } = p.input;
  await assert.rejects(bridge.start('change', wrong), /different input/);
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
  assert.deepEqual((await hostWorkIndex(root, 'change')).records[0].workItem, workItem);
});

test('original work and its explicit followup retain item; associated execution and results preserve the full claim', async (t) => {
  const { root, task } = await setup(t),
    workItem = await selection(root),
    { bridge, complete, calls } = await native(t, root);
  const p = await bridge.prepare('change', {
    session,
    source: 'main',
    workItem,
    scenario: 'web-scene',
  });
  await bridge.start('change', p.input);
  complete();
  const original = await until(async () => {
    const value = await bridge.inspect('change', p.input.id);
    return value.state === 'completed' && value.continuationBasis ? value : null;
  });
  assert.equal((await inspectHostInputs(root, 'change', p.input.id)).state, 'same');
  await assert.rejects(
    bridge.prepare('change', { session, source: 'main', previous: original.continuationBasis }),
    /different work item/,
  );
  const next = await bridge.prepare('change', {
    session,
    source: 'main',
    previous: original.continuationBasis,
    workItem,
    focus: 'verify',
  });
  assert.deepEqual(next.input.workItem, workItem);
  assert.equal(calls.filter((c) => c.method === 'turn/start').length, 1);
  const work = (await selectVerificationWork(root, 'change', p.input.id)).selection;
  const preview = await previewReviewExecution(
    root,
    'change',
    'local',
    'web-scene',
    undefined,
    work,
  );
  assert.deepEqual(
    preview.plan.checks.map((c) => c.id),
    ['unit', 'service-unit'],
  );
  const executions = reviewExecutions(root);
  t.after(() => executions.stop());
  const executionId = randomUUID();
  await executions.start('change', {
    id: executionId,
    claim: 'local',
    scenario: 'web-scene',
    expectedDigest: preview.digest,
    allowExternal: false,
    work,
  });
  await until(async () => {
    const value = await executions.inspect('change', executionId);
    return value.state === 'finished' ? value : null;
  });
  const result = await reviewResults(
    root,
    'change',
    { execution: executionId },
    { executions, hostTurns: bridge },
  );
  assert.deepEqual(result.selectedWorkItem.selection, workItem);
  assert.equal(result.selectedWorkItem.source, 'execution');
  assert.equal(result.delivery.receipt.verdict.claim, 'local');
  assert.deepEqual(
    result.receiptDetails.checks.map((c) => c.id),
    ['unit', 'service-unit'],
  );
  assert.deepEqual(result.delivery.task.obligations, task.obligations);
  task.workItems[0].outcome = 'Changed item outcome';
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const historical = await reviewResults(
    root,
    'change',
    { work: p.input.id },
    { executions, hostTurns: bridge },
  );
  assert.deepEqual(historical.selectedWorkItem.selection, workItem);
  assert.equal(historical.selectedWorkItem.context, null);
  assert.match(historical.selectedWorkItem.issue, /declaration changed/);
});

test('dependency changes after preview prevent downstream dispatch while independent source loss does not freeze Web work', async (t) => {
  const { root } = await setup(t),
    { bridge, calls, complete } = await native(t, root);
  await progress(root, 'service', 'handoff');
  const downstream = await selection(root, 'integration');
  const ready = await bridge.prepare('change', {
    session,
    source: 'main',
    workItem: downstream,
    focus: 'build',
  });
  await progress(root, 'service', 'blocked', ['A new deployment blocker']);
  const refused = await bridge.start('change', ready.input);
  assert.equal(refused.state, 'not-started');
  assert.deepEqual(refused.request.input.workItem, downstream);
  assert.equal(calls.filter((call) => call.method === 'turn/start').length, 0);
  await rename(join(root, 'service'), join(root, 'service-offline'));
  const web = await selection(root),
    independent = await bridge.prepare('change', {
      session,
      source: 'main',
      workItem: web,
      focus: 'build',
    });
  const work = await bridge.start('change', independent.input);
  assert.equal(work.state, 'submitted');
  assert.equal(calls.filter((call) => call.method === 'turn/start').length, 1);
  complete();
  await until(async () => {
    const value = await bridge.inspect('change', independent.input.id);
    return value.result ? value : null;
  });
});

test('selected item handoff uses its own recorded next step and a changed note invalidates the prepared context', async (t) => {
  const { root } = await setup(t),
    workItem = await selection(root);
  const first = await taskHandoff(root, 'change', { workItem });
  assert.equal(first.summary.next, null);
  await progress(root, 'web', 'active');
  await assert.rejects(
    taskHandoff(root, 'change', { workItem, expectedDigest: first.digest }),
    /changed since inspection/,
  );
  const next = await taskHandoff(root, 'change', { workItem });
  assert.equal(next.summary.next, 'Inspect current facts');
  assert.equal(next.snapshot.selectedWorkItem.progress.note.summary, 'Explicit local active');
  assert.match(next.markdown, /Local work item and dependency handoff declarations/);
  assert.match(next.markdown, /Explicit local active/);
  assert.match(next.snapshot.selectedWorkItem.progress.recordPath, /work-item-progress/);
});

test('an independent declaration revision preserves scoped progress but never authorizes an old AI or check preview', async (t) => {
  const { root } = await setup(t);
  const saved = await progress(root, 'web', 'handoff');
  const before = await reviewWorkItemProgress(root, 'change', 'web');
  const workItem = before.selection;
  const handoff = await taskHandoff(root, 'change', { workItem });
  const { bridge, calls } = await native(t, root);
  const prepared = await bridge.prepare('change', { session, source: 'main', workItem });
  const check = await previewReviewExecution(root, 'change', 'local');
  const current = await reviewWorkItems(root, 'change');
  const draft = {
    expectedConfigDigest: current.configDigest,
    expectedContractDigest: current.contractDigest,
    reason: 'Clarify only the independent service output',
    workItems: current.task.workItems.map((item) =>
      item.id === 'service' ? { ...item, outcome: 'Independent service output clarified' } : item,
    ),
  };
  const preview = await previewWorkItems(root, 'change', draft);
  await saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  const after = await reviewWorkItemProgress(root, 'change', 'web');
  assert.equal(after.current.applicability, 'current');
  assert.equal(after.basisDigest, before.basisDigest);
  assert.deepEqual(after.head, before.head);
  assert.equal(after.latest.sha256, saved.sha256);
  assert.notEqual(after.basis.contractDigest, before.basis.contractDigest);
  await assert.rejects(
    taskHandoff(root, 'change', { workItem, expectedDigest: handoff.digest }),
    /changed since inspection/,
  );
  const denied = await bridge.start('change', prepared.input);
  assert.equal(denied.state, 'not-started');
  assert.equal(calls.filter((call) => call.method === 'turn/start').length, 0);
  const executions = reviewExecutions(root);
  t.after(() => executions.stop());
  await assert.rejects(
    executions.start('change', {
      id: randomUUID(),
      claim: 'local',
      expectedDigest: check.digest,
      allowExternal: false,
    }),
    /changed since inspection/,
  );
  const refreshed = await bridge.prepare('change', { session, source: 'main', workItem });
  assert.deepEqual(refreshed.input.workItem, workItem);
  assert.notEqual(refreshed.input.expectedDigest, prepared.input.expectedDigest);
  assert.equal(calls.filter((call) => call.method === 'turn/start').length, 0);
  const freshCheck = await previewReviewExecution(root, 'change', 'local');
  assert.deepEqual(
    freshCheck.plan.checks.map((entry) => entry.id),
    ['unit', 'service-unit'],
  );
});
