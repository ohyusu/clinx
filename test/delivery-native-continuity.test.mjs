import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import { previewProductContinuation, readProductWork } from '../dist/product-workspace.js';
import { canonical, sha256 } from '../dist/files.js';

async function setup(t) {
  const root = await realpath(await fixture());
  const contract = join(root, 'clinx/tasks/change/contract.json');
  await json(contract, {
    ...JSON.parse(await readFile(contract, 'utf8')),
    mode: 'design',
    intake: { text: 'Deliver the original product requirement.', state: 'needs-review' },
  });
  const originalThreads = new Map();
  const controls = { steer: 'ack' };
  let generation = 1;
  const f = await nativeGoalFixture(t, {
    root,
    state: { initialTurns: [nativeTurn('active-1', 'inProgress', 'Working on the requirement')] },
    async beforeCall({ message, state, send, error, ws }) {
      const prior = originalThreads.get(message.params?.threadId);
      if (prior) {
        if (message.method === 'thread/read') send({ thread: prior.thread });
        else if (message.method === 'thread/goal/get') send({ goal: prior.goal });
        else if (message.method === 'thread/turns/list')
          send({ data: prior.turns, nextCursor: null, backwardsCursor: null });
        else error();
        return true;
      }
      if (message.method === 'thread/start' && state.created) {
        originalThreads.set(state.threadId, {
          thread: {
            id: state.threadId,
            cwd: state.cwd,
            status: { type: 'idle' },
            canAcceptDirectInput: true,
          },
          goal: structuredClone(state.goal),
          turns: structuredClone(state.turns),
        });
        state.threadId = randomUUID();
        state.goal = null;
        state.turns = [];
        state.active = false;
        state.initialTurns = [nativeTurn('active-' + ++generation, 'inProgress')];
      }
      if (message.method !== 'turn/steer') return false;
      if (controls.steer === 'unsupported') {
        error();
        return true;
      }
      const turn = state.turns.find(
        (entry) => entry.id === message.params.expectedTurnId && entry.status === 'inProgress',
      );
      if (!turn) {
        error();
        return true;
      }
      if (controls.steer !== 'lost-unseen')
        turn.items.push({
          type: 'userMessage',
          id: randomUUID(),
          clientId: message.params.clientUserMessageId,
          content: structuredClone(message.params.input),
        });
      if (controls.steer.startsWith('lost-')) ws.terminate();
      else send({ turnId: turn.id });
      return true;
    },
  });
  const goals = await reviewHostGoals(root, f.socket, true);
  const manager = deliveryDelegations(root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({ acquireDelegation: () => ({ release() {} }) }),
  });
  const owner = {
    deliveries: manager,
    hostConnection: {
      enabled: true,
      allowCreate: true,
      status: () => ({ enabled: true }),
      turns: {
        activity: () => null,
        prepare: () => {
          throw new Error('Delivery must not prepare a turn');
        },
      },
    },
  };
  const services = { owner, options: { allowTaskWrites: true, allowHostTurns: true } };
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  async function start(selection = {}) {
    const prepared = await manager.prepare('change', {
      driver: 'native-goal',
      source: 'main',
      locale: 'en',
      instruction: 'Deliver the product.',
      ...selection,
    });
    await manager.start('change', prepared.delivery.input);
    const view = await untilGoal(async () => {
      const current = await manager.inspect('change', prepared.delivery.input.id);
      return current.steering.available ? current : null;
    });
    return { prepared, view };
  }
  async function finish(id) {
    f.complete(f.state.turns.map((turn) => ({ ...turn, status: 'completed', completedAt: 2 })));
    return untilGoal(async () => {
      const current = await manager.inspect('change', id);
      return current.continuationBasis ? current : null;
    });
  }
  const count = (method) => f.calls.filter((call) => call.method === method).length;
  return {
    root,
    contract,
    f,
    manager,
    goals,
    owner,
    services,
    start,
    finish,
    count,
    controls,
    originalThreads,
  };
}
function inputFor(view, text = 'Keep the navigation usable on mobile.') {
  return {
    submissionId: randomUUID(),
    requestDigest: view.requestDigest,
    goalIdentityDigest: view.steering.goalIdentityDigest,
    expectedTurnId: view.steering.expectedTurnId,
    text,
  };
}

test('a real read-only native policy is a retained blocked delivery with no Goal or permission override', async (t) => {
  const f = await setup(t);
  f.f.state.nativePolicy.sandbox = { type: 'readOnly', networkAccess: false };
  f.f.state.nativePolicy.activePermissionProfile = { id: ':read-only', extends: null };
  f.f.state.beforeCall = ({ message, send }) => {
    if (message.method !== 'thread/goal/get') return false;
    send({});
    return true;
  };
  const prepared = await f.manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
    instruction: 'Deliver the original app.',
  });
  const input = prepared.delivery.input;
  await f.manager.start('change', input);
  const view = await untilGoal(async () => {
    const current = await f.manager.inspect('change', input.id);
    return current.state === 'blocked' ? current : null;
  });
  assert.match(view.message, /stopped at host-policy/);
  assert.match(view.message, /requires an existing writable host policy/);
  assert.match(view.message, /session creation was acknowledged/);
  assert.match(view.message, /No native Goal was submitted/);
  assert.equal(view.nativeGoal.goalDispatched, false);
  assert.equal(view.nativeGoal.submission, 'not-sent');
  assert.equal(view.nativeGoal.nativePolicy.sandbox.type, 'readOnly');
  assert.equal(view.nativeGoal.nativePolicy.activePermissionProfile.id, ':read-only');
  assert.equal(view.nativeState, null);
  assert.deepEqual(view.continuationBasis, { id: input.id, requestDigest: view.requestDigest });
  assert.equal(view.steering.available, false);
  assert.equal(f.count('thread/start'), 1);
  assert.equal(f.count('thread/goal/set'), 0);
  assert.equal(f.count('turn/start'), 0);
  assert.equal(f.count('thread/settings/update'), 0);
  assert.deepEqual(f.f.calls.find((call) => call.method === 'thread/start').params, {
    cwd: f.root,
    ephemeral: false,
  });
  await f.manager.start('change', input);
  assert.equal(f.count('thread/start'), 1);
  assert.equal((await readProductWork(f.root, 'change', f.services)).delivery.state, 'blocked');
});

async function recordTree(directory, prefix = '') {
  const records = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name),
      relative = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(records, await recordTree(path, relative + '/'));
    else records[relative] = sha256(await readFile(path));
  }
  return records;
}

async function replacement(t, f, previous, options = {}) {
  // A retained stopped snapshot can precede the last background history refresh.
  // This fixture emits no further notifications: complete its observation before detaching.
  const settled = await f.goals.observe('change', previous.id);
  assert.equal(settled.nativeIssue, null);
  assert.equal(settled.stopCheck?.state, 'confirmed');
  assert.equal(settled.historyPending, false);
  const headPath = join(
    f.root,
    '.clinx/delivery-delegations/change',
    previous.id,
    'native/head.json',
  );
  const terminalHead = await readFile(headPath);
  assert.equal(
    JSON.parse(terminalHead.toString('utf8')).file,
    `observations/${settled.observation.observationId}.json`,
  );
  const callsAtBarrier = f.f.calls.length;
  await f.manager.stop();
  assert.deepEqual(
    await readFile(headPath),
    terminalHead,
    'Detachment must retain the completed terminal observation',
  );
  assert.equal(
    f.f.calls.length,
    callsAtBarrier,
    'No automatic host reads may start after the fixture observation completes',
  );
  // Observer detachment does not close the original fixture host.
  await f.f.stop();
  await assert.rejects(lstat(f.f.socket), { code: 'ENOENT' });
  const original = {
    threadId: f.f.state.threadId,
    goal: structuredClone(f.f.state.goal),
    turns: structuredClone(f.f.state.turns),
  };
  const host = await nativeGoalFixture(t, {
    root: f.root,
    state: { initialTurns: [nativeTurn('replacement-active', 'inProgress')] },
    async beforeCall({ message, send, error }) {
      if (message.params?.threadId === original.threadId) {
        await options.onOriginalRead?.(message, original);
        if (message.method === 'thread/read')
          send({
            thread: {
              id: original.threadId,
              cwd: f.root,
              status: { type: 'notLoaded' },
              canAcceptDirectInput: true,
            },
          });
        else if (message.method === 'thread/goal/get') send({ goal: original.goal });
        else if (message.method === 'thread/turns/list')
          send({
            data: original.turns.slice(0, 2),
            nextCursor: original.turns.length > 2 ? 'earlier' : null,
          });
        else error();
        return true;
      }
      if (message.method === 'thread/start') await options.onNewThreadStart?.(original);
      return false;
    },
  });
  const goals = await reviewHostGoals(f.root, host.socket, true);
  const manager = deliveryDelegations(f.root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({ acquireDelegation: () => ({ release() {} }) }),
  });
  const services = { ...f.services, owner: { ...f.owner, deliveries: manager } };
  const prepare = () =>
    previewProductContinuation(
      f.root,
      'change',
      {
        text: 'Continue the original requirement and verify its retained work.',
        requestId: randomUUID(),
        previousDelivery: previous.continuationBasis,
      },
      services,
    );
  return {
    original,
    host,
    goals,
    manager,
    services,
    prepare,
    stop: async () => {
      await manager.stop();
      await goals.detach();
    },
  };
}

async function stoppedOriginal(t) {
  const f = await setup(t);
  const { view } = await f.start();
  await f.manager.cancel('change', view.id, { requestDigest: view.requestDigest });
  const previous = await untilGoal(async () => {
    const current = await f.manager.inspect('change', view.id);
    return current.state === 'stopped' && current.stopCheck?.state === 'confirmed' ? current : null;
  });
  return { f, previous };
}

test('product continuation reconciles the stopped original on a replacement host without rebinding its archive', async (t) => {
  const { f, previous } = await stoppedOriginal(t);
  const next = await replacement(t, f, previous);
  const originalDirectory = join(f.root, '.clinx/delivery-delegations/change', previous.id);
  const before = await recordTree(originalDirectory);
  try {
    const detail = await readProductWork(f.root, 'change', next.services);
    assert.equal(detail.delivery.id, previous.id);
    assert.deepEqual(detail.delivery.continuationBasis, previous.continuationBasis);
    const prepared = await next.prepare();
    assert.equal(prepared.state, 'ready');
    assert.equal(prepared.submission.selection.continuation.delivery, previous.id);
    assert.equal(next.host.calls.length, 0, 'preview must not connect or dispatch');
    await next.manager.start('change', prepared.submission);
    const current = await untilGoal(async () => {
      const value = await next.manager.inspect('change', prepared.submission.id);
      return value.state === 'running' ? value : null;
    });
    assert.notEqual(current.id, previous.id);
    assert.equal(next.original.goal.status, 'paused');
    assert.equal(next.host.calls.filter((call) => call.method === 'thread/start').length, 1);
    assert.equal(next.host.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
    assert.ok(
      next.host.calls
        .filter((call) => call.params?.threadId === next.original.threadId)
        .every((call) =>
          ['thread/read', 'thread/goal/get', 'thread/turns/list'].includes(call.method),
        ),
    );
    assert.deepEqual(await recordTree(originalDirectory), before);
    const witnessDirectory = join(f.root, '.clinx/delivery-reconciliations/change', previous.id);
    const witnesses = await readdir(witnessDirectory);
    assert.ok(
      witnesses.length >= 3,
      'reservation, consent and dispatch each require fresh evidence',
    );
    for (const file of witnesses) {
      const witness = JSON.parse(await readFile(join(witnessDirectory, file), 'utf8'));
      assert.equal(witness.nextDeliveryId, current.id);
      assert.equal(witness.goalIdentityDigest, previous.nativeGoal.goalIdentityDigest);
      assert.equal(witness.originalSocket.path, f.f.socket);
      assert.equal(witness.checkedSocket.path, next.host.socket);
      assert.equal(witness.last.thread.status.type, 'notLoaded');
      assert.equal(witness.last.goal.status, 'paused');
    }
    await assert.rejects(
      next.goals.reply('change', previous.id, {
        requestDigest: previous.nativeGoal.requestDigest,
        request: 'old-pending',
        turn: 'active-1',
        // Syntactically valid but never authorized on the replacement connection.
        basisDigest: '0'.repeat(64),
        decision: 'accept',
      }),
      /No matching connected native goal request/,
    );
  } finally {
    await next.stop();
  }
});

test('replacement-host continuation rechecks the parent delivery after its terminal witness', async (t) => {
  const { f, previous } = await stoppedOriginal(t);
  let reads = 0;
  const next = await replacement(t, f, previous, {
    async onOriginalRead(message) {
      if (message.method !== 'thread/goal/get' || ++reads !== 2) return;
      const path = join(f.root, '.clinx/delivery-delegations/change', previous.id, 'request.json');
      const changed = JSON.parse(await readFile(path, 'utf8'));
      changed.input.selection.instruction += ' Changed during reconciliation.';
      await json(path, changed);
    },
  });
  try {
    const prepared = await next.prepare();
    assert.equal(prepared.state, 'ready');
    await assert.rejects(
      next.manager.start('change', prepared.submission),
      /preceding delivery changed during terminal reconciliation/,
    );
    assert.equal(next.host.calls.filter((call) => call.method === 'thread/start').length, 0);
    assert.equal(next.host.calls.filter((call) => call.method === 'thread/goal/set').length, 0);
  } finally {
    await next.stop();
  }
});

test('a stored terminal witness cannot authorize dispatch after the original Goal becomes active', async (t) => {
  const { f, previous } = await stoppedOriginal(t);
  let reactivated = false;
  const next = await replacement(t, f, previous, {
    onNewThreadStart(original) {
      original.goal.status = 'active';
      reactivated = true;
    },
  });
  try {
    const prepared = await next.prepare();
    assert.equal(prepared.state, 'ready', JSON.stringify(prepared));
    await next.manager.start('change', prepared.submission);
    // An inspection can be unknown while request and handoff records are still
    // being published. Wait for the actual refusal receipt before checking that
    // the reactivation prevented dispatch; do not stop the worker on that view.
    const refusal = await untilGoal(async () => {
      try {
        return JSON.parse(
          await readFile(
            join(
              f.root,
              '.clinx/delivery-delegations/change',
              prepared.submission.id,
              'start-result.json',
            ),
            'utf8',
          ),
        );
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
      }
    });
    const current = await next.manager.inspect('change', prepared.submission.id);
    const boundary = JSON.stringify({
      reactivated,
      refusal,
      state: current.state,
      message: current.message,
      issue: current.issue,
      nativeGoal: {
        submission: current.nativeGoal?.submission,
        goalDispatched: current.nativeGoal?.goalDispatched,
        issue: current.nativeGoal?.nativeIssue,
      },
      calls: next.host.calls.map(({ method, params }) => ({ method, threadId: params?.threadId })),
    });
    assert.equal(
      reactivated,
      true,
      'The fixture must reach its reactivation boundary: ' + boundary,
    );
    assert.equal(refusal.requestDigest, current.requestDigest, boundary);
    assert.ok(['failed', 'unknown'].includes(refusal.state), boundary);
    assert.ok(['failed', 'unknown'].includes(current.state), boundary);
    assert.equal(next.original.goal.status, 'active', boundary);
    assert.equal(current.nativeGoal.goalDispatched, false);
    assert.equal(next.host.calls.filter((call) => call.method === 'thread/start').length, 1);
    assert.equal(next.host.calls.filter((call) => call.method === 'thread/goal/set').length, 0);
    assert.ok(
      (await readdir(join(f.root, '.clinx/delivery-reconciliations/change', previous.id))).length >
        0,
    );
  } finally {
    await next.stop();
  }
});

test('one named delivery intent keeps one immutable preparation across concurrent tabs and retries', async (t) => {
  const f = await setup(t);
  const requestId = randomUUID();
  const selection = {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
    requestId,
    instruction: 'Deliver the product.',
  };
  const [first, second] = await Promise.all([
    f.manager.prepare('change', selection),
    f.manager.prepare('change', selection),
  ]);
  assert.equal(first.delivery.input.id, requestId);
  assert.equal(canonical(first.delivery.input), canonical(second.delivery.input));
  assert.equal(f.f.calls.length, 0, 'preparation cannot start native work');
  assert.equal(JSON.parse(await readFile(f.contract, 'utf8')).deliveryAuthorization, undefined);
  await assert.rejects(
    () => f.manager.prepare('change', { ...selection, instruction: 'Different work' }),
    /another exact intent/,
  );
  await f.manager.start('change', first.delivery.input);
  const running = await untilGoal(async () => {
    const view = await f.manager.inspect('change', requestId);
    return view.state === 'running' ? view : null;
  });
  await f.manager.start('change', second.delivery.input);
  assert.equal(f.count('thread/start'), 1);
  const recovered = await previewProductContinuation(
    f.root,
    'change',
    {
      text: selection.instruction,
      locale: 'en',
      requestId,
    },
    f.services,
  );
  assert.equal(recovered.retained, true);
  assert.equal(recovered.delivery.id, requestId);
  assert.equal(recovered.delivery.inputDigest, running.inputDigest);
  await assert.rejects(
    () =>
      previewProductContinuation(
        f.root,
        'change',
        {
          text: 'A different instruction.',
          locale: 'en',
          requestId,
        },
        f.services,
      ),
    /different delivery intent/,
  );
  const detail = await readProductWork(f.root, 'change', f.services);
  assert.equal(detail.delivery.id, requestId);
});

test('default product delivery uses a native Goal; active and unknown originals cannot start a replacement', async (t) => {
  const f = await setup(t);
  const preview = await previewProductContinuation(
    f.root,
    'change',
    { text: 'Deliver the product.', locale: 'en' },
    f.services,
  );
  assert.equal(preview.driver, 'native-goal');
  assert.equal(preview.submitUrl, '/tasks/change/api/deliveries');
  await f.manager.start('change', preview.submission);
  const running = await untilGoal(async () => {
    const view = await f.manager.inspect('change', preview.submission.id);
    return view.state === 'running' ? view : null;
  });
  const active = await previewProductContinuation(
    f.root,
    'change',
    { text: 'More details', locale: 'en' },
    f.services,
  );
  assert.equal(active.state, 'working');
  assert.equal(active.delivery.id, running.id);
  f.f.state.rejectRead = true;
  await f.manager.observe('change', running.id);
  const unknown = await previewProductContinuation(
    f.root,
    'change',
    { text: 'Continue', locale: 'en' },
    f.services,
  );
  assert.equal(unknown.state, 'needs-reconciliation');
  assert.equal(unknown.delivery.state, 'unknown');
  assert.equal(f.count('thread/start'), 1);
});

test('ordinary continuation binds the settled original Goal and keeps its handoff without reopening it', async (t) => {
  const f = await setup(t);
  const first = await f.start();
  const complete = await f.finish(first.view.id);
  const previousThread = complete.nativeGoal.threadId;
  const next = await previewProductContinuation(
    f.root,
    'change',
    {
      text: 'Finish the remaining accessibility checks.',
      locale: 'en',
      previousDelivery: complete.continuationBasis,
    },
    f.services,
  );
  assert.equal(next.driver, 'native-goal');
  assert.equal(next.submission.selection.continuation.delivery, first.view.id);
  assert.equal(
    next.submission.selection.continuation.goalIdentityDigest,
    complete.nativeGoal.goalIdentityDigest,
  );
  assert.match(next.preview.markdown, new RegExp(previousThread));
  assert.match(next.submission.continuationContextDigest, /^[a-f0-9]{64}$/);
  await f.manager.start('change', next.submission);
  await untilGoal(
    async () => (await f.manager.inspect('change', next.submission.id)).state === 'running',
  );
  assert.equal(f.originalThreads.get(previousThread).goal.status, 'complete');
  assert.equal(f.count('thread/start'), 2);
  assert.equal(f.count('thread/resume'), 0);
  await assert.rejects(
    () =>
      previewProductContinuation(
        f.root,
        'change',
        {
          text: 'Use stale selection',
          locale: 'en',
          previousDelivery: complete.continuationBasis,
        },
        f.services,
      ),
    /current delivery changed/,
  );
});

test('all native resource and blocking states remain unfinished and can be explicitly stopped', async (t) => {
  for (const status of ['blocked', 'budgetLimited', 'usageLimited']) {
    await t.test(status, async (t) => {
      const f = await setup(t);
      const first = await f.start();
      f.f.state.goal = { ...f.f.state.goal, status, updatedAt: f.f.state.goal.updatedAt + 1 };
      f.f.state.active = false;
      f.f.state.turns = f.f.state.turns.map((turn) => ({ ...turn, status: 'completed' }));
      const blocked = await f.manager.observe('change', first.view.id);
      assert.equal(blocked.state, 'blocked');
      assert.equal(blocked.continuationBasis, null);
      assert.equal(blocked.steering.available, false);
      const stopped = await f.manager.cancel('change', first.view.id, {
        requestDigest: first.view.requestDigest,
      });
      assert.equal(stopped.state, 'stopped');
      assert.equal(stopped.stopCheck.state, 'confirmed');
      assert.deepEqual(stopped.continuationBasis, {
        id: first.view.id,
        requestDigest: first.view.requestDigest,
      });
      assert.equal(f.f.state.goal.status, 'paused');
    });
  }
});

test('steering sends unchanged text to the exact active turn once and records native receipt', async (t) => {
  const f = await setup(t);
  const { view } = await f.start();
  const input = inputFor(view, ' Preserve this exact input, including spaces. ');
  const sent = await f.manager.steer('change', view.id, input);
  assert.ok(['sent', 'observed'].includes(sent.state));
  assert.deepEqual(sent.input, input);
  await f.manager.steer('change', view.id, input);
  assert.equal(f.count('turn/steer'), 1);
  const call = f.f.calls.find((call) => call.method === 'turn/steer');
  assert.equal(call.params.expectedTurnId, input.expectedTurnId);
  assert.equal(call.params.clientUserMessageId, input.submissionId);
  assert.deepEqual(call.params.input, [{ type: 'text', text: input.text }]);
  const observed = await untilGoal(async () => {
    await f.manager.observe('change', view.id);
    const result = await f.manager.inspectSteer('change', view.id, input.submissionId);
    return result.state === 'observed' ? result : null;
  });
  assert.equal(observed.observation.turnId, input.expectedTurnId);
  assert.equal(f.count('thread/start'), 1);
  assert.equal(f.count('turn/start'), 0);
  await assert.rejects(
    () => f.manager.steer('change', view.id, { ...input, text: 'Changed text' }),
    /another exact request/,
  );
});

test('lost steering acknowledgement recovers only an exact native client message and never resends', async (t) => {
  for (const mode of ['lost-visible', 'lost-unseen']) {
    await t.test(mode, async (t) => {
      const f = await setup(t);
      const { view } = await f.start();
      const input = inputFor(view);
      f.controls.steer = mode;
      await f.manager.steer('change', view.id, input);
      const checked = await f.manager.inspectSteer('change', view.id, input.submissionId);
      assert.equal(checked.state, mode === 'lost-visible' ? 'observed' : 'unknown');
      await f.manager.steer('change', view.id, input);
      assert.equal(f.count('turn/steer'), 1);
      assert.equal(f.count('thread/start'), 1);
      assert.equal(f.count('thread/resume'), 0);
    });
  }
});

test('the same client identity on a different turn or with different text is not a steering receipt', async (t) => {
  const f = await setup(t);
  const { view } = await f.start();
  const input = inputFor(view);
  f.controls.steer = 'lost-unseen';
  await f.manager.steer('change', view.id, input);
  const original = f.f.state.turns.find((turn) => turn.id === input.expectedTurnId);
  original.items.push({
    type: 'userMessage',
    id: randomUUID(),
    clientId: input.submissionId,
    content: [{ type: 'text', text: 'Different input' }],
  });
  assert.equal(
    (await f.manager.inspectSteer('change', view.id, input.submissionId)).state,
    'unknown',
  );
  original.status = 'completed';
  const later = nativeTurn('later-turn', 'inProgress');
  later.items.push({
    type: 'userMessage',
    id: randomUUID(),
    clientId: input.submissionId,
    content: [{ type: 'text', text: input.text }],
  });
  f.f.state.turns.unshift(later);
  assert.equal(
    (await f.manager.inspectSteer('change', view.id, input.submissionId)).state,
    'unknown',
  );
  assert.equal(f.count('turn/steer'), 1);
});

test('a wrong active turn or unavailable native steering retains input without a replacement execution', async (t) => {
  const f = await setup(t);
  const { view } = await f.start();
  const wrong = inputFor(view);
  wrong.expectedTurnId = 'another-turn';
  const blocked = await f.manager.steer('change', view.id, wrong);
  assert.equal(blocked.state, 'blocked');
  assert.equal(f.count('turn/steer'), 0);
  assert.deepEqual(blocked.input, wrong);
  f.controls.steer = 'unsupported';
  const unsupported = await f.manager.steer('change', view.id, inputFor(view));
  assert.equal(unsupported.state, 'blocked');
  assert.match(unsupported.issue, /turn\/steer/);
  assert.equal(f.count('turn/steer'), 1);
  assert.equal(f.count('thread/start'), 1);
});
