import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import {
  createProductResource,
  readProductResourceDetail,
  updateProductResource,
} from '../dist/product-catalog.js';
import {
  previewResourceCollectionUse,
  applyResourceCollectionUse,
} from '../dist/product-resource-collections.js';
import {
  readProductMaterial,
  materialReferencePath,
  taskResourceContext,
} from '../dist/product-materials.js';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fixture, json, put } from './helpers.mjs';
import { until } from './feedback-repair-fixture.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import {
  deliveryStartInputSchema,
  deliveryNativeGoalStartInputSchema,
  deliveryAnyRequestSchema,
} from '../dist/schema.js';
import { canonical, sha256 } from '../dist/files.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { metrics } from '../dist/metrics.js';
import { openWorkspace } from '../dist/workspace.js';
import { reviewWorkItemProgress, saveWorkItemProgress } from '../dist/work-items.js';
import {
  previewDeliveryAuthorization,
  saveDeliveryAuthorization,
} from '../dist/delivery-authorization.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
async function nativeFixture(t, options = {}) {
  const root = await realpath(await fixture());
  const contract = join(root, 'clinx/tasks/change/contract.json');
  await json(contract, {
    ...(await parse(contract)),
    mode: 'design',
    intake: { text: 'Original complete requirement. Keep every item.', state: 'needs-review' },
  });
  const state = {
    creates: 0,
    starts: 0,
    pauses: 0,
    observes: 0,
    replies: 0,
    detaches: 0,
    lease: false,
    current: null,
    handoffs: [],
    enabled: true,
  };
  const policy = {
    model: 'fixture',
    modelProvider: 'fixture',
    cwd: root,
    approvalPolicy: 'untrusted',
    approvalsReviewer: 'user',
    sandbox: { type: options.readOnly ? 'readOnly' : 'workspaceWrite' },
  };
  const engine = {
    async prepare(task, input, controls) {
      await controls.beforeSend?.();
      state.handoffs.push(input.handoff);
      assert.equal(
        (await parse(contract)).deliveryAuthorization !== undefined,
        true,
        'consent exists before thread creation',
      );
      state.creates++;
      if (options.holdPrepare) await options.holdPrepare;
      const request = {
        version: 1,
        id: input.id,
        taskId: task,
        cwd: root,
        inputDigest: sha256(canonical(input)),
        input: { ...input, handoff: undefined },
        objective: input.objective,
      };
      state.current = {
        request,
        inputDigest: request.inputDigest,
        requestDigest: sha256(canonical(request)),
        state: 'prepared',
        threadId: randomUUID(),
        nativePolicy: policy,
        policyDigest: 'a'.repeat(64),
        goal: null,
        goalIdentityDigest: null,
        connected: true,
        pending: [],
        turns: [],
        nativeIssue: null,
      };
      await controls.afterCreate?.(policy);
      await controls.beforeSend?.();
      return structuredClone(state.current);
    },
    async start(task, input, controls) {
      await controls.beforeSend?.();
      state.starts++;
      if (options.lostAck) {
        Object.assign(state.current, {
          state: 'unknown',
          connected: false,
          nativeIssue: 'Native goal acknowledgement was lost',
        });
        throw new Error('Native goal acknowledgement was lost');
      }
      state.current.goal = {
        threadId: state.current.threadId,
        objective: state.current.request.objective,
        status: 'active',
        tokenBudget: options.hostBudget ?? null,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        createdAt: 1,
        updatedAt: 1,
      };
      state.current.goalIdentityDigest = sha256(
        canonical({
          threadId: state.current.threadId,
          objective: state.current.request.objective,
          createdAt: 1,
        }),
      );
      state.current.state = 'active';
      return structuredClone(state.current);
    },
    async inspect() {
      if (!state.current) throw Object.assign(new Error('no native archive'), { code: 'ENOENT' });
      return structuredClone(state.current);
    },
    async observe() {
      state.observes++;
      return engine.inspect();
    },
    async pause(task, input) {
      assert.equal(input.requestDigest, state.current.requestDigest);
      assert.equal(input.goalIdentityDigest, state.current.goalIdentityDigest);
      state.pauses++;
      state.current.goal.status = 'paused';
      state.current.observation = {
        thread: { status: { type: options.unconfirmedStop ? 'active' : 'idle' } },
      };
      return {
        ...(await engine.inspect()),
        stopCheck: {
          state: options.unconfirmedStop ? 'unresolved' : 'confirmed',
          reason: 'exact fixture stop check',
        },
      };
    },
    async reply(task, id, value, controls) {
      await controls.beforeSend?.();
      assert.equal(value.requestDigest, state.current.requestDigest);
      state.replies++;
      state.current.pending = [];
      return engine.inspect();
    },
    async detach() {
      state.detaches++;
      if (state.current) state.current.connected = false;
    },
  };
  const makeManager = () =>
    deliveryDelegations(root, {
      goals: () => engine,
      enabled: () => state.enabled,
      taskWrites: () => true,
      turns: () => ({
        acquireDelegation() {
          if (state.lease) throw new Error('another delegation');
          state.lease = true;
          return {
            release() {
              state.lease = false;
            },
          };
        },
      }),
    });
  const manager = makeManager();
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  return { root, contract, state, engine, manager, makeManager };
}
async function started(f, options = {}) {
  const preview = await f.manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
    ...options,
  });
  await f.manager.start('change', preview.delivery.input);
  await until(() => f.state.starts === 1);
  return { preview, input: preview.delivery.input };
}

async function authorizeWorkItemFixture(f) {
  const original = await parse(f.contract);
  const preview = await previewDeliveryAuthorization(f.root, 'change', {
    deliveryId: randomUUID(),
    expectedConfigDigest: sha256(canonical((await openWorkspace(f.root)).config)),
    expectedContractDigest: sha256(canonical(original)),
    intent: 'local-delivery',
    locale: 'en',
  });
  const saved = await saveDeliveryAuthorization(f.root, 'change', preview.saveInput);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.contract.mode, 'implementation');
  assert.deepEqual(saved.contract.intake, original.intake);
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
  return saved.contract.deliveryAuthorization;
}

test('selected native work consumes an exact checked dependency and survives its new execution receipt', async (t) => {
  const f = await nativeFixture(t);
  await json(f.contract, {
    ...(await parse(f.contract)),
    workItems: [
      {
        id: 'interface',
        title: 'Interface contract',
        outcome: 'A checked API shape',
        sources: ['main'],
        dependsOn: [],
      },
      {
        id: 'consumer',
        title: 'Consumer surface',
        outcome: 'Use the checked API shape',
        sources: ['main'],
        dependsOn: ['interface'],
      },
    ],
  });
  const originalAuthorization = await authorizeWorkItemFixture(f);
  const upstream = await reviewWorkItemProgress(f.root, 'change', 'interface');
  await saveWorkItemProgress(f.root, 'change', 'interface', {
    id: randomUUID(),
    expectedHead: upstream.head,
    expectedBasisDigest: upstream.basisDigest,
    state: 'handoff',
    actor: 'Synthetic reviewer',
    summary: 'The exact API contract is status=ready, revision=7.',
    next: 'The consumer must render the checked status.',
    blockers: [],
  });
  const selected = await reviewWorkItemProgress(f.root, 'change', 'consumer');
  assert.equal(selected.readiness.state, 'available');
  const { input } = await started(f, {
    workItem: selected.selection,
    instruction: 'Implement only the consumer.',
  });
  assert.deepEqual(input.selection.workItem, selected.selection);
  assert.equal(f.state.creates, 1);
  assert.equal(f.state.starts, 1);
  assert.match(f.state.handoffs[0], /The exact API contract is status=ready, revision=7/);
  assert.match(f.state.handoffs[0], /selectedWorkItem/);
  assert.match(f.state.current.request.objective, /selected work item: Consumer surface/);
  const after = await reviewWorkItemProgress(f.root, 'change', 'consumer');
  assert.equal(
    after.readiness.state,
    'available',
    'a new consent receipt is not a changed dependency handoff',
  );
  assert.ok((await parse(f.contract)).deliveryAuthorization);
  assert.notDeepEqual((await parse(f.contract)).deliveryAuthorization, originalAuthorization);
  const mark = [f.state.creates, f.state.starts];
  await f.manager.start('change', input);
  assert.deepEqual(
    [f.state.creates, f.state.starts],
    mark,
    'the exact selected item is never replayed',
  );
});

test('native selected work refuses a changed declaration, unknown readiness and a source outside that item', async (t) => {
  const f = await nativeFixture(t);
  await json(f.contract, {
    ...(await parse(f.contract)),
    workItems: [
      {
        id: 'upstream',
        title: 'Upstream',
        outcome: 'Provide the contract',
        sources: ['main'],
        dependsOn: [],
      },
      {
        id: 'consumer',
        title: 'Consumer',
        outcome: 'Consume it',
        sources: ['main'],
        dependsOn: ['upstream'],
      },
    ],
  });
  const originalAuthorization = await authorizeWorkItemFixture(f);
  const first = await reviewWorkItemProgress(f.root, 'change', 'upstream');
  const waiting = await reviewWorkItemProgress(f.root, 'change', 'consumer');
  for (const [workItem, source, pattern] of [
    [{ ...first.selection, declarationDigest: '0'.repeat(64) }, 'main', /declaration changed/i],
    [first.selection, 'outside', /source declared by this work item/i],
    [waiting.selection, 'main', /waiting for checked dependencies/i],
  ]) {
    await assert.rejects(
      f.manager.prepare('change', { driver: 'native-goal', source, workItem }),
      pattern,
    );
  }
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
  const preview = await f.manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    workItem: first.selection,
  });
  const changed = await parse(f.contract);
  changed.workItems[0].outcome = 'A different contract version';
  await json(f.contract, changed);
  await f.manager.start('change', preview.delivery.input);
  await until(
    async () => (await f.manager.inspect('change', preview.delivery.input.id)).state === 'failed',
  );
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
  assert.deepEqual((await parse(f.contract)).deliveryAuthorization, originalAuthorization);
});

test('a real authority change still invalidates a checked dependency before native work starts', async (t) => {
  const f = await nativeFixture(t);
  await json(f.contract, {
    ...(await parse(f.contract)),
    workItems: [
      {
        id: 'upstream',
        title: 'Upstream',
        outcome: 'Provide a checked contract',
        sources: ['main'],
        dependsOn: [],
      },
      {
        id: 'consumer',
        title: 'Consumer',
        outcome: 'Consume it',
        sources: ['main'],
        dependsOn: ['upstream'],
      },
    ],
  });
  const originalAuthorization = await authorizeWorkItemFixture(f);
  const first = await reviewWorkItemProgress(f.root, 'change', 'upstream');
  await saveWorkItemProgress(f.root, 'change', 'upstream', {
    id: randomUUID(),
    expectedHead: first.head,
    expectedBasisDigest: first.basisDigest,
    state: 'handoff',
    actor: 'Synthetic reviewer',
    summary: 'The first contract is checked.',
    next: 'Build the consumer.',
    blockers: [],
  });
  const before = await reviewWorkItemProgress(f.root, 'change', 'consumer');
  assert.equal(before.readiness.state, 'available');
  const changed = await parse(f.contract);
  changed.invariants = [
    ...(changed.invariants ?? []),
    'The consumer must not send customer data outside the local workspace.',
  ];
  await json(f.contract, changed);
  const after = await reviewWorkItemProgress(f.root, 'change', 'consumer');
  assert.equal(after.readiness.state, 'waiting');
  await assert.rejects(
    f.manager.prepare('change', {
      driver: 'native-goal',
      source: 'main',
      workItem: before.selection,
    }),
    /waiting for checked dependencies/i,
  );
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
  assert.deepEqual((await parse(f.contract)).deliveryAuthorization, originalAuthorization);
});

test('native delivery preview is read only; one explicit start has no clinx expiry, round cap or forced budget', async (t) => {
  const f = await nativeFixture(t),
    before = await readFile(f.contract);
  const preview = await f.manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
    instruction: 'Keep the original explicit constraint.',
  });
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
  assert.ok((await readFile(f.contract)).equals(before));
  assert.equal(preview.input.source, 'main');
  assert.equal(preview.native, null);
  assert.equal(preview.delivery.input.version, 2);
  assert.deepEqual(preview.delivery.input.authorization.execution, { kind: 'native-goal' });
  assert.equal(preview.delivery.input.selection.tokenBudget, undefined);
  assert.equal(preview.expiresAt, undefined);
  assert.equal(preview.delivery.durationMs, undefined);
  assert.equal(preview.delivery.input.policy, undefined);
  await f.manager.start('change', preview.delivery.input);
  await until(() => f.state.starts === 1);
  assert.equal(f.state.creates, 1);
  const request = await parse(
    join(f.root, '.clinx/delivery-delegations/change', preview.delivery.input.id, 'request.json'),
  );
  assert.equal(deliveryAnyRequestSchema.parse(request).version, 2);
  assert.equal(request.expiresAt, undefined);
  assert.equal(request.input.authorization.execution.tokenBudget, undefined);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 7 * 24 * 60 * 60 * 1000;
    const view = await f.manager.inspect('change', preview.delivery.input.id);
    assert.equal(view.state, 'running');
    assert.equal(view.driver, 'native-goal');
    assert.equal(view.executionOwner, 'native');
    assert.equal(view.operation, null);
    assert.deepEqual(view.rounds, []);
    assert.equal(view.budget, null);
  } finally {
    Date.now = realNow;
  }
  const calls = [f.state.creates, f.state.starts, f.state.pauses];
  for (let i = 0; i < 4; i++) await f.manager.start('change', preview.delivery.input);
  await f.manager.summary('change');
  assert.deepEqual(
    [f.state.creates, f.state.starts, f.state.pauses],
    calls,
    'same id recovery never replays',
  );
  assert.equal(f.state.observes, 0, 'ordinary summary and reads do not call the host');
  await f.manager.observe('change', preview.delivery.input.id);
  assert.equal(f.state.observes, 1);
});

test('detaching the observer retains native execution; completion remains a result needing review', async (t) => {
  const f = await nativeFixture(t),
    { input } = await started(f);
  await f.manager.stop();
  assert.equal(f.state.pauses, 0);
  assert.equal(f.state.current.goal.status, 'active');
  const reopened = f.makeManager();
  const before = await reopened.inspect('change', input.id);
  assert.equal(before.state, 'running');
  assert.equal(before.observationConnected, false);
  assert.equal(f.state.starts, 1);
  f.state.current.goal.status = 'complete';
  assert.equal(
    (await reopened.inspect('change', input.id)).state,
    'unknown',
    'a goal without an inactive-thread observation is not a confirmed terminal delivery',
  );
  f.state.current.observation = { thread: { status: { type: 'active', activeFlags: [] } } };
  assert.equal(
    (await reopened.inspect('change', input.id)).state,
    'unknown',
    'a still-active thread cannot be promoted to terminal review',
  );
  f.state.current.observation = { thread: { status: { type: 'idle' } } };
  const after = await reopened.observe('change', input.id);
  assert.equal(after.state, 'awaiting-review');
  assert.equal(after.progress, null);
  assert.equal(after.selectedResults, null);
  assert.match(after.message, /acceptance is not inferred/);
  assert.equal(f.state.starts, 1);
  await reopened.stop();
});

test('changed original context and read-only host policy refuse goal submission without overriding permissions', async (t) => {
  for (const kind of ['context', 'read-only'])
    await t.test(kind, async (t) => {
      const f = await nativeFixture(t, { readOnly: kind === 'read-only' });
      const preview = await f.manager.prepare('change', {
        driver: 'native-goal',
        source: 'main',
        locale: 'en',
      });
      if (kind === 'context')
        await json(f.contract, { ...(await parse(f.contract)), outcome: 'Changed after preview' });
      await f.manager.start('change', preview.delivery.input);
      const view = await until(async () => {
        const v = await f.manager.inspect('change', preview.delivery.input.id);
        return ['failed', 'unknown'].includes(v.state) &&
          /context|writable|Task or workspace changed/i.test(v.message)
          ? v
          : null;
      });
      assert.equal(f.state.starts, 0);
      assert.equal(f.state.creates, kind === 'context' ? 0 : 1);
      assert.match(view.message, /context|writable|Task or workspace changed/i);
    });
});

test('unknown native goal acknowledgement is retained; duplicate start and cold read cannot resubmit', async (t) => {
  const f = await nativeFixture(t, { lostAck: true }),
    { input } = await started(f);
  await until(async () => (await f.manager.inspect('change', input.id)).state === 'unknown');
  for (let i = 0; i < 3; i++)
    assert.equal((await f.manager.start('change', input)).state, 'unknown');
  assert.equal(f.state.starts, 1);
  await f.manager.stop();
  const reopened = f.makeManager();
  assert.equal((await reopened.inspect('change', input.id)).state, 'unknown');
  assert.equal(f.state.starts, 1);
  await reopened.stop();
});

test('normal source progress does not revoke the goal; explicit scope withdrawal pauses the exact native goal', async (t) => {
  const f = await nativeFixture(t),
    { input } = await started(f);
  await put(join(f.root, 'src/input.txt'), 'legitimate implementation progress');
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(f.state.pauses, 0);
  const task = await parse(f.contract);
  delete task.deliveryAuthorization;
  await json(f.contract, task);
  await until(() => f.state.pauses === 1);
  assert.equal(f.state.starts, 1);
  const view = await f.manager.inspect('change', input.id);
  assert.equal(view.state, 'stopped');
});

test('native pending input remains on the same goal and is not limited by the old decision generations', async (t) => {
  const f = await nativeFixture(t),
    { input } = await started(f);
  for (let i = 0; i < 4; i++) {
    f.state.current.pending = [
      { request: String(i), turn: 'turn-' + i, method: 'item/tool/requestUserInput', params: {} },
    ];
    const view = await f.manager.inspect('change', input.id);
    assert.equal(view.state, 'awaiting-decision');
    await f.manager.reply('change', input.id, {
      requestDigest: view.requestDigest,
      request: String(i),
      turn: 'turn-' + i,
      answers: { business: 'chosen' },
      basisDigest: 'a'.repeat(64),
    });
  }
  assert.equal(f.state.replies, 4);
  assert.equal(f.state.starts, 1);
  const view = await f.manager.inspect('change', input.id);
  await assert.rejects(
    f.manager.cancel('change', input.id, { requestDigest: '0'.repeat(64) }),
    /exact/,
  );
  assert.equal(f.state.pauses, 0);
  await f.manager.cancel('change', input.id, { requestDigest: view.requestDigest });
  assert.equal(f.state.pauses, 1);
});

test('pausing future goal work does not confirm that the current native turn stopped', async (t) => {
  const f = await nativeFixture(t, { unconfirmedStop: true }),
    { input } = await started(f);
  const view = await f.manager.inspect('change', input.id);
  const stopped = await f.manager.cancel('change', input.id, { requestDigest: view.requestDigest });
  assert.equal(stopped.state, 'unknown');
  assert.equal(stopped.stopCheck.state, 'unresolved');
  const retained = await f.manager.inspect('change', input.id);
  assert.equal(retained.state, 'unknown');
  assert.equal(retained.nativeState, 'paused');
  assert.match(retained.message, /not been confirmed stopped/);
  assert.equal(f.state.starts, 1);
});

test('damaged parent-to-native binding cannot control a different retained goal', async (t) => {
  const f = await nativeFixture(t),
    { input } = await started(f);
  const view = await f.manager.inspect('change', input.id);
  const path = join(f.root, '.clinx/delivery-delegations/change', input.id, 'native-binding.json');
  await json(path, { ...(await parse(path)), inputDigest: '0'.repeat(64) });
  assert.equal((await f.manager.inspect('change', input.id)).state, 'unknown');
  await assert.rejects(
    f.manager.cancel('change', input.id, { requestDigest: view.requestDigest }),
    /binding cannot be verified/,
  );
  assert.equal(f.state.pauses, 0);
  assert.equal(f.state.starts, 1);
});

test('a fresh observer cannot replace an active or unresolved goal with another delivery ID', async (t) => {
  const f = await nativeFixture(t),
    { input } = await started(f);
  await f.manager.stop();
  const reopened = f.makeManager();
  t.after(() => reopened.stop());
  const original = await parse(f.contract);
  const preview = await reopened.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  await assert.rejects(
    reopened.start('change', preview.delivery.input),
    /previous native delivery is active or unresolved/,
  );
  assert.equal(f.state.creates, 1);
  assert.equal(f.state.starts, 1);
  assert.deepEqual((await parse(f.contract)).deliveryAuthorization, original.deliveryAuthorization);
  f.state.current.goal.status = 'paused';
  f.state.current.observation = { thread: { status: { type: 'active' } } };
  await assert.rejects(
    reopened.start('change', preview.delivery.input),
    /previous native delivery is active or unresolved/,
  );
  assert.equal(f.state.starts, 1);
  f.state.current.observation.thread.status.type = 'idle';
  const next = await reopened.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  await reopened.start('change', next.delivery.input);
  await until(() => f.state.starts === 2);
  assert.notEqual(next.delivery.input.id, input.id);
  assert.equal((await reopened.inspect('change', next.delivery.input.id)).operationReady, false);
  assert.equal((await reopened.inspect('change', next.delivery.input.id)).nativeGoalReady, true);
});

test('one explicit manager start uses the real native protocol and retains more than three autonomous turns', async (t) => {
  const root = await fixture();
  const contract = join(root, 'clinx/tasks/change/contract.json');
  await json(contract, {
    ...(await parse(contract)),
    mode: 'design',
    intake: {
      text: 'Complete the original requirement without losing its scope.',
      state: 'needs-review',
    },
  });
  const f = await nativeGoalFixture(t, {
    root,
    beforeCall: async ({ message }) => {
      if (['thread/start', 'thread/goal/set'].includes(message.method))
        assert.equal((await parse(contract)).deliveryAuthorization !== undefined, true);
      return false;
    },
  });
  const goals = await reviewHostGoals(root, f.socket, true);
  let held = false;
  const manager = deliveryDelegations(root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({
      acquireDelegation() {
        assert.equal(held, false);
        held = true;
        return {
          release() {
            held = false;
          },
        };
      },
    }),
  });
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  const preview = await manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  assert.equal(f.calls.length, 0, 'the HTTP-style preview performs no native RPC or creation');
  await manager.start('change', preview.delivery.input);
  await untilGoal(async () => {
    const v = await manager.inspect('change', preview.delivery.input.id);
    return v.state === 'running' ? v : null;
  });
  assert.equal(f.calls.filter((x) => x.method === 'thread/start').length, 1);
  const submission = f.calls.filter((x) => x.method === 'thread/goal/set');
  assert.equal(submission.length, 1);
  assert.equal(submission[0].params.origin, 'user');
  assert.equal(submission[0].params.tokenBudget, undefined);
  assert.equal(
    f.calls.some((x) => x.method === 'turn/start' || x.method === 'thread/resume'),
    false,
  );
  f.complete(Array.from({ length: 5 }, (_, i) => nativeTurn('native-autonomous-' + i)));
  const complete = await untilGoal(async () => {
    const v = await manager.inspect('change', preview.delivery.input.id);
    return v.nativeState === 'complete' && v.nativeGoal.turns.length === 5 ? v : null;
  });
  assert.equal(complete.state, 'awaiting-review');
  assert.equal(complete.operation, null);
  assert.equal(complete.operationReady, false);
  assert.equal(complete.nativeGoalReady, true);
  assert.equal(
    complete.nativeGoal.turns.every((turn) => turn.turnId.startsWith('native-autonomous-')),
    true,
  );
  assert.equal(
    f.calls.filter((x) => x.method === 'thread/goal/set').length,
    1,
    'all later turns came from the host',
  );
  assert.equal(
    f.calls.some((x) => x.method === 'turn/start'),
    false,
  );
  const calls = f.calls.length;
  await manager.start('change', preview.delivery.input);
  await manager.summary('change');
  assert.ok(
    f.calls
      .slice(calls)
      .every((call) =>
        ['thread/read', 'thread/goal/get', 'thread/turns/list'].includes(call.method),
      ),
    'duplicate start and summary cannot mutate the host; background exact history reads may finish',
  );
  assert.equal(f.calls.filter((call) => call.method === 'thread/start').length, 1);
  assert.equal(f.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
  // Read only the retained host accounting, after the actual fixture host is
  // unavailable. The five turns and repeated observations count as one Goal.
  await manager.stop();
  await f.stop();
  const callsAtStop = f.calls.length;
  const usage = (await metrics(root, 'change')).nativeGoals;
  assert.deepEqual(usage, {
    source: 'historical-native-goal-observations',
    deliveries: 1,
    observedGoals: 1,
    unobservedDeliveries: 0,
    recordedTokens: 12345,
    recordedTimeSeconds: 4000,
    issues: 0,
    truncated: false,
    measurement: 'observed',
  });
  assert.deepEqual((await metrics(root, 'change')).nativeGoals, usage);
  assert.equal(f.calls.length, callsAtStop, 'Metrics must not contact the native host');
  const parent = join(root, '.clinx/delivery-delegations/change', preview.delivery.input.id);
  const head = join(parent, 'native/head.json');
  const originalHead = await readFile(head);
  await rm(head);
  const noObservation = (await metrics(root, 'change')).nativeGoals;
  assert.equal(noObservation.observedGoals, 0);
  assert.equal(noObservation.unobservedDeliveries, 1);
  assert.equal(noObservation.recordedTokens, null, 'ACK zero is not observed usage');
  await writeFile(head, originalHead);
  const binding = join(parent, 'native-binding.json');
  const originalBinding = await readFile(binding);
  await json(binding, { ...JSON.parse(originalBinding), inputDigest: 'a'.repeat(64) });
  const damaged = (await metrics(root, 'change')).nativeGoals;
  assert.equal(damaged.observedGoals, 0);
  assert.equal(damaged.unobservedDeliveries, 1);
  assert.equal(damaged.recordedTokens, null);
  assert.equal(damaged.issues, 1);
  await writeFile(binding, originalBinding);
  assert.deepEqual((await metrics(root, 'change')).nativeGoals, usage);
});
test('native waiting metadata survives a cold observation without recreating lost input requests', async (t) => {
  const f = await nativeFixture(t),
    { input } = await started(f);
  for (const flag of ['waitingOnApproval', 'waitingOnUserInput']) {
    f.state.current.observation = { thread: { status: { type: 'active', activeFlags: [flag] } } };
    f.state.current.pending = [];
    const view = await f.manager.inspect('change', input.id);
    assert.equal(view.state, 'awaiting-decision');
    assert.equal(view.nativeWaiting.requiresNativeClient, true);
    assert.equal(view.nativeWaiting.replyAvailable, false);
    assert.equal(view.pendingRequests, 0);
    assert.equal(view.advancing, false);
    assert.match(view.message, /original native host/);
  }
  for (const type of ['idle', 'notLoaded']) {
    f.state.current.observation = { thread: { status: { type } } };
    assert.equal((await f.manager.inspect('change', input.id)).advancing, false);
  }
  f.state.current.observation = { thread: { status: { type: 'active', activeFlags: [] } } };
  assert.equal((await f.manager.inspect('change', input.id)).advancing, true);
  f.state.current.connected = false;
  assert.equal((await f.manager.inspect('change', input.id)).advancing, false);
  assert.equal(f.state.replies, 0);
  assert.equal(f.state.starts, 1);
});

test('cold native reservation blocks another delivery after the current authorization pointer is removed or replaced', async (t) => {
  for (const mutation of ['removed', 'legacy-replaced'])
    await t.test(mutation, async (t) => {
      const f = await nativeFixture(t),
        { input } = await started(f);
      await f.manager.stop();
      const reopened = f.makeManager();
      t.after(() => reopened.stop());
      const previous = await parse(f.contract);
      if (mutation === 'removed') {
        delete previous.deliveryAuthorization;
        previous.mode = 'design';
        await json(f.contract, previous);
      } else {
        const workspace = await openWorkspace(f.root);
        const consent = await previewDeliveryAuthorization(f.root, 'change', {
          deliveryId: randomUUID(),
          intent: 'local-delivery',
          locale: 'en',
          expectedConfigDigest: sha256(canonical(workspace.config)),
          expectedContractDigest: sha256(canonical(previous)),
        });
        await saveDeliveryAuthorization(f.root, 'change', consent.saveInput);
      }
      const pointer = (await parse(f.contract)).deliveryAuthorization;
      const preview = await reopened.prepare('change', {
        driver: 'native-goal',
        source: 'main',
        locale: 'en',
      });
      let refused = false;
      try {
        await reopened.start('change', preview.delivery.input);
      } catch (error) {
        assert.match(String(error), /previous native delivery|native delivery reservation/i);
        refused = true;
      }
      if (!refused) await until(() => f.state.starts === 2);
      assert.equal(
        refused,
        true,
        'a retained active goal cannot be bypassed by changing the current task pointer',
      );
      assert.equal(f.state.starts, 1);
      assert.equal(f.state.creates, 1);
      assert.deepEqual((await parse(f.contract)).deliveryAuthorization, pointer);
      assert.notEqual(preview.delivery.input.id, input.id);
    });
});

test('explicit cancel reconciles a lost goal acknowledgement before pausing and interrupting that same native goal', async (t) => {
  const root = await fixture();
  const f = await nativeGoalFixture(t, {
    root,
    state: { dropGoalAck: true, initialTurns: [nativeTurn('lost-ack-live', 'inProgress')] },
  });
  const goals = await reviewHostGoals(root, f.socket, true);
  const manager = deliveryDelegations(root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({
      acquireDelegation() {
        return { release() {} };
      },
    }),
  });
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  const preview = await manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  await manager.start('change', preview.delivery.input);
  const unknown = await untilGoal(async () => {
    const view = await manager.inspect('change', preview.delivery.input.id);
    return view.state === 'unknown' && f.state.goal ? view : null;
  });
  assert.equal(unknown.nativeGoal.goalIdentityDigest, null);
  const stopped = await manager.cancel('change', preview.delivery.input.id, {
    requestDigest: unknown.requestDigest,
  });
  assert.equal(f.state.goal.status, 'paused');
  assert.equal(stopped.state, 'stopped');
  assert.equal(
    f.calls.filter(
      (call) => call.method === 'thread/goal/set' && call.params.objective !== undefined,
    ).length,
    1,
  );
  assert.equal(
    f.calls.filter((call) => call.method === 'thread/goal/set' && call.params.status === 'paused')
      .length,
    1,
  );
  assert.equal(
    f.calls.filter(
      (call) => call.method === 'turn/interrupt' && call.params.turnId === 'lost-ack-live',
    ).length,
    1,
  );
  assert.equal(
    f.calls.some((call) => call.method === 'turn/start'),
    false,
  );
});

test('new native consent is explicit and optional budgets cannot be detached from the consent', async (t) => {
  const f = await nativeFixture(t);
  const preview = await f.manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
    tokenBudget: 12345,
  });
  const input = preview.delivery.input;
  assert.equal(input.authorization.execution.tokenBudget, 12345);
  assert.throws(
    () => deliveryStartInputSchema.parse(input),
    'old v1 parser does not acquire continuous authority',
  );
  assert.throws(() =>
    deliveryNativeGoalStartInputSchema.parse({
      ...input,
      authorization: { ...input.authorization, execution: undefined },
    }),
  );
  assert.throws(() =>
    deliveryNativeGoalStartInputSchema.parse({
      ...input,
      selection: { ...input.selection, tokenBudget: 67890 },
    }),
  );
});

async function adoptedGoalResources(f) {
  const make = async (resource) =>
    (await createProductResource(f.root, { requestId: randomUUID(), resource })).resource;
  const skill = await make({
    type: 'skill',
    name: 'Boundary method',
    skillName: 'goal-boundary-review',
    description: 'Review eligibility rules.',
    content: 'Read [guide](references/guide.md).',
    skillFiles: [
      {
        path: 'references/guide.md',
        dataBase64: Buffer.from('Exact saved method.\n').toString('base64'),
      },
    ],
    defaultUse: 'method',
  });
  const knowledge = await make({
    type: 'knowledge',
    name: 'Original business rules',
    content: 'Only active items qualify.',
  });
  const group = await make({
    type: 'collection',
    name: 'Delivery methods',
    collectionMembers: [
      { resourceId: skill.id, useAs: 'method' },
      { resourceId: knowledge.id, useAs: 'requirement' },
    ],
  });
  const details = await Promise.all(
    [group, skill, knowledge].map((resource) => readProductResourceDetail(f.root, resource.id)),
  );
  const use = {
    id: randomUUID(),
    taskId: 'change',
    selection: {
      collectionId: group.id,
      connectionId: null,
      expectedRevision: 1,
      expectedDigest: details[0].digest,
    },
    members: details.slice(1).map((detail, i) => ({
      snapshotId: randomUUID(),
      resourceId: detail.resource.id,
      expectedRevision: 1,
      expectedDigest: detail.digest,
      useAs: i === 0 ? 'method' : 'requirement',
    })),
    reason: 'Use the exact reviewed resources for this goal.',
  };
  const preview = await previewResourceCollectionUse(f.root, use);
  await applyResourceCollectionUse(f.root, {
    ...use,
    expectedPreviewDigest: preview.previewDigest,
  });
  return {
    skill,
    knowledge,
    group,
    method: await readProductMaterial(f.root, use.members[0].snapshotId),
    requirement: await readProductMaterial(f.root, use.members[1].snapshotId),
  };
}

test('continuous Goal binds exact adopted collection resources as text, not native Skill execution', async (t) => {
  const f = await nativeFixture(t),
    resources = await adoptedGoalResources(f);
  await updateProductResource(f.root, resources.skill.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'Updated catalog method should not replace historical bytes.' },
  });
  await updateProductResource(f.root, resources.knowledge.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  const original = await readFile(f.contract);
  const prepared = await f.manager.prepare('change', { driver: 'native-goal', locale: 'en' });
  const expected = await taskResourceContext(f.root, 'change');
  assert.equal(expected.members.length, 2);
  assert.equal(expected.members[0].revision, 1);
  assert.equal(expected.members[1].role, 'requirement');
  assert.equal(expected.members[0].attachments.length, 1);
  assert.equal(prepared.delivery.input.resourceContextDigest, expected.digest);
  assert.match(prepared.markdown, /Fixed task resources \(method text and references\)/);
  assert.match(prepared.markdown, /Methods are text, not native Skill invocations/);
  assert.ok(prepared.markdown.includes(resources.method.contentDigest));
  assert.ok(
    !prepared.markdown.includes('Updated catalog method should not replace historical bytes.'),
  );
  assert.ok((await readFile(f.contract)).equals(original));
  assert.equal(f.state.creates, 0);
  await f.manager.start('change', prepared.delivery.input);
  await until(() => f.state.starts === 1);
  assert.ok(f.state.handoffs[0].includes(expected.digest));
  assert.ok(f.state.handoffs[0].includes(resources.method.contentDigest));
  assert.ok(
    !f.state.handoffs[0].includes('Updated catalog method should not replace historical bytes.'),
  );
  assert.equal(f.state.creates, 1);
  await f.manager.start('change', prepared.delivery.input);
  assert.equal(f.state.starts, 1);
});

test('continuous Goal refuses changed saved resource bytes before consent or native dispatch', async (t) => {
  const f = await nativeFixture(t),
    resources = await adoptedGoalResources(f);
  const prepared = await f.manager.prepare('change', { driver: 'native-goal', locale: 'en' });
  const before = await readFile(f.contract);
  const document = join(f.root, materialReferencePath(resources.method));
  await writeFile(document, 'Locally substituted body');
  await f.manager.start('change', prepared.delivery.input);
  await until(
    async () => (await f.manager.inspect('change', prepared.delivery.input.id)).state === 'failed',
  );
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
  assert.ok((await readFile(f.contract)).equals(before));
  await assert.rejects(
    f.manager.prepare('change', { driver: 'native-goal' }),
    /Saved material bytes changed/,
  );
});

test('archived method refuses new Goal or approval but still allows historical reading and decline', async (t) => {
  const f = await nativeFixture(t),
    resources = await adoptedGoalResources(f);
  const { input } = await started(f);
  await updateProductResource(f.root, resources.skill.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  assert.equal(
    (await readProductMaterial(f.root, resources.method.id)).contentDigest,
    resources.method.contentDigest,
  );
  await assert.rejects(f.manager.prepare('change', { driver: 'native-goal' }), /archived/);
  f.state.current.pending = [
    { request: 'r', turn: 't', method: 'item/commandExecution/requestApproval', params: {} },
  ];
  const view = await f.manager.inspect('change', input.id);
  const reply = {
    requestDigest: view.requestDigest,
    request: 'r',
    turn: 't',
    basisDigest: 'a'.repeat(64),
  };
  await assert.rejects(
    f.manager.reply('change', input.id, { ...reply, decision: 'accept' }),
    /archived/,
  );
  assert.equal(f.state.replies, 0);
  await f.manager.reply('change', input.id, { ...reply, decision: 'decline' });
  assert.equal(f.state.replies, 1);
  assert.equal(f.state.starts, 1);
});

test('resource binding honors task context exclusions and refuses an omitted nonempty resource digest', async (t) => {
  const f = await nativeFixture(t),
    resources = await adoptedGoalResources(f);
  const task = await parse(f.contract);
  task.context = task.context.map((ref) =>
    ref.material?.snapshotId === resources.method.id ? { ...ref, use: 'exclude' } : ref,
  );
  await json(f.contract, task);
  const prepared = await f.manager.prepare('change', { driver: 'native-goal', locale: 'en' });
  assert.equal((await taskResourceContext(f.root, 'change')).members.length, 1);
  assert.ok(prepared.markdown.includes(resources.requirement.contentDigest));
  const { resourceContextDigest: _omitted, ...changed } = prepared.delivery.input;
  await f.manager.start('change', changed);
  await until(async () => (await f.manager.inspect('change', changed.id)).state === 'failed');
  assert.equal(f.state.creates, 0);
  assert.equal(f.state.starts, 0);
});

test('a method withdrawn during native preparation prevents the original Goal set without replaying creation', async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const f = await nativeFixture(t, { holdPrepare: gate }),
    resources = await adoptedGoalResources(f);
  const prepared = await f.manager.prepare('change', { driver: 'native-goal', locale: 'en' });
  try {
    await f.manager.start('change', prepared.delivery.input);
    await until(() => f.state.creates === 1);
    await updateProductResource(f.root, resources.skill.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { status: 'archived' },
    });
  } finally {
    release();
  }
  await until(() => !f.state.lease);
  assert.equal(f.state.creates, 1);
  assert.equal(f.state.starts, 0);
  await f.manager.start('change', prepared.delivery.input);
  assert.equal(f.state.creates, 1);
  assert.equal(f.state.starts, 0);
});
