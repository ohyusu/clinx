import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import { previewProductContinuation } from '../dist/product-workspace.js';
import { nativeGoalIdentityDigest } from '../dist/host-goal-records.js';
import { sha256 } from '../dist/files.js';

const task = 'change';
const reads = new Set(['thread/read', 'thread/goal/get', 'thread/turns/list']);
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
function ownerFor(root, goals) {
  const manager = deliveryDelegations(root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({ acquireDelegation: () => ({ release() {} }) }),
  });
  const services = {
    owner: {
      deliveries: manager,
      hostConnection: {
        enabled: true,
        allowCreate: true,
        status: () => ({ enabled: true }),
        turns: {
          activity: () => null,
          prepare: () => {
            throw new Error('An acknowledged Goal cannot fall back to a turn');
          },
        },
      },
    },
    options: { allowTaskWrites: true, allowHostTurns: true },
  };
  return { manager, services };
}
/** Both endpoints are fake Unix JSON-RPC fixtures. No real native host, model,
 * pause, cancel or approval action is invoked. Replacement facts are fixture state. */
async function acknowledgedUnknown(t, options = {}) {
  const root = await realpath(await fixture());
  const contract = join(root, 'clinx/tasks/change/contract.json');
  await json(contract, {
    ...JSON.parse(await readFile(contract, 'utf8')),
    mode: 'design',
    intake: { text: 'Deliver the original product requirement.', state: 'needs-review' },
  });
  const firstHost = await nativeGoalFixture(t, {
    root,
    state: { initialTurns: [nativeTurn('original-work', 'inProgress')] },
    beforeCall({ message, state, send }) {
      if (message.method === 'thread/goal/get' && state.goal) {
        send({ goal: null });
        return true;
      }
      return false;
    },
  });
  const firstGoals = await reviewHostGoals(root, firstHost.socket, true);
  const first = ownerFor(root, firstGoals);
  const prepared = await first.manager.prepare(task, {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
    instruction: 'Preserve the original implementation and verify the remaining requirement.',
  });
  await first.manager.start(task, prepared.delivery.input);
  const previous = await untilGoal(async () => {
    const view = await first.manager.inspect(task, prepared.delivery.input.id);
    return (
      view.state === 'unknown' && view.nativeGoal?.goalAck && view.nativeGoal.goalDispatched && view
    );
  });
  assert.equal(previous.continuationBasis, null);
  assert.equal(previous.stopCheck, null);
  assert.equal(previous.nativeGoal.goal, null);
  // stop() only detaches the product observer. Closing this fake endpoint grants no
  // terminal claim: the replacement must still read the fixture's exact Goal facts.
  await first.manager.stop();
  await rm(firstHost.socket, { force: true });
  const original = {
    threadId: previous.nativeGoal.threadId,
    goal: {
      ...structuredClone(previous.nativeGoal.goalAck.goal),
      status: options.status ?? 'paused',
    },
    threadStatus: { type: 'notLoaded' },
    turns: [nativeTurn('original-work', 'interrupted')],
  };
  const control = { onRead: null, onNewThread: null };
  const host = await nativeGoalFixture(t, {
    root,
    state: { initialTurns: [nativeTurn('new-work', 'inProgress')] },
    async beforeCall({ message, send, error }) {
      if (message.params?.threadId === original.threadId) {
        await control.onRead?.(message, original);
        if (message.method === 'thread/read')
          send({ thread: { id: original.threadId, cwd: root, status: original.threadStatus } });
        else if (message.method === 'thread/goal/get') send({ goal: original.goal });
        else if (message.method === 'thread/turns/list')
          send({ data: original.turns.slice(0, 2), nextCursor: null });
        else error();
        return true;
      }
      if (message.method === 'thread/start') await control.onNewThread?.(original);
      return false;
    },
  });
  const goals = await reviewHostGoals(root, host.socket, true);
  const next = ownerFor(root, goals);
  const originalDirectory = join(root, '.clinx/delivery-delegations/change', previous.id);
  const before = await recordTree(originalDirectory);
  const nextId = randomUUID();
  const intent = {
    text: 'Continue the remaining work using the existing implementation.',
    locale: 'en',
    requestId: nextId,
    previousDelivery: { id: previous.id, requestDigest: previous.requestDigest },
  };
  t.after(async () => {
    await next.manager.stop();
    await first.manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    previous,
    original,
    control,
    host,
    goals,
    manager: next.manager,
    services: next.services,
    nextId,
    intent,
    originalDirectory,
    before,
    prepare: (override = {}) =>
      previewProductContinuation(root, task, { ...intent, ...override }, next.services),
    count: (method) => host.calls.filter((call) => call.method === method).length,
    witnesses: async () => {
      const directory = join(root, '.clinx/delivery-reconciliations/change', previous.id);
      const names = await readdir(directory).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      return Promise.all(
        names.map(async (name) => JSON.parse(await readFile(join(directory, name), 'utf8'))),
      );
    },
  };
}
function noOldControl(f) {
  assert.ok(
    f.host.calls
      .filter((call) => call.params?.threadId === f.original.threadId)
      .every((call) => reads.has(call.method)),
  );
  assert.equal(
    f.host.calls.filter((call) =>
      ['thread/resume', 'turn/start', 'turn/interrupt', 'thread/goal/clear'].includes(call.method),
    ).length,
    0,
  );
}
async function unchangedUnknown(f) {
  const prior = await f.manager.inspect(task, f.previous.id);
  assert.equal(prior.state, 'unknown');
  assert.equal(prior.continuationBasis, null);
  assert.equal(prior.stopCheck, null);
  assert.equal(prior.nativeGoal.goal, null);
  assert.deepEqual(await recordTree(f.originalDirectory), f.before);
}

test('an acknowledged unknown predecessor requires explicit intent and fresh terminal facts before preview is ready', async (t) => {
  const f = await acknowledgedUnknown(t, { status: 'active' });
  const implicit = await f.prepare({ requestId: undefined, previousDelivery: undefined });
  assert.equal(implicit.state, 'needs-reconciliation');
  assert.equal(f.host.calls.length, 0);
  const active = await f.prepare();
  assert.equal(active.state, 'needs-reconciliation');
  assert.match(active.reason, /active|terminated/);
  assert.ok(f.count('thread/goal/get') > 0);
  assert.equal(f.count('thread/start'), 0);
  assert.equal(f.count('thread/goal/set'), 0);
  assert.equal((await f.witnesses()).length, 0);
  await unchangedUnknown(f);
  noOldControl(f);
});

test('fresh exact terminal witnesses allow one new Goal while the acknowledged predecessor archive stays unknown', async (t) => {
  const f = await acknowledgedUnknown(t);
  const prepared = await f.prepare();
  assert.equal(prepared.state, 'ready');
  assert.equal(prepared.driver, 'native-goal');
  assert.equal(prepared.submission.selection.continuation.delivery, f.previous.id);
  const identity = nativeGoalIdentityDigest(f.previous.nativeGoal.goalAck.goal);
  assert.equal(prepared.submission.selection.continuation.goalIdentityDigest, identity);
  assert.equal(f.count('thread/start'), 0);
  assert.equal(f.count('thread/goal/set'), 0);
  assert.ok(f.count('thread/goal/get') >= 2);
  const marker = '## Continue the requirement from its original delivery';
  const section = prepared.preview.markdown.slice(prepared.preview.markdown.indexOf(marker));
  assert.ok(prepared.preview.markdown.includes(marker));
  const context = JSON.parse(section.match(/\x60{3}json\n([\s\S]*?)\n\x60{3}/)[1]);
  assert.equal(
    context.original.state,
    'unknown',
    'An acknowledged predecessor is never described as not-started',
  );
  assert.equal(context.original.threadId, f.original.threadId);
  assert.equal(context.reference.nativeRequestDigest, f.previous.nativeGoal.requestDigest);
  await unchangedUnknown(f);
  const beforeStartReads = f.count('thread/goal/get');
  await f.manager.start(task, prepared.submission);
  const current = await untilGoal(async () => {
    const view = await f.manager.inspect(task, prepared.submission.id);
    return view.nativeGoal?.goalAck && view.nativeGoal.goalDispatched && view;
  });
  assert.notEqual(current.id, f.previous.id);
  assert.equal(f.count('thread/start'), 1);
  assert.equal(f.count('thread/goal/set'), 1);
  assert.ok(f.count('thread/goal/get') > beforeStartReads);
  const witnesses = await f.witnesses();
  assert.ok(
    witnesses.length >= 3,
    'Preparation, consent and native dispatch must each obtain fresh evidence',
  );
  for (const witness of witnesses) {
    assert.equal(witness.nextDeliveryId, current.id);
    assert.equal(witness.identitySource, 'acknowledged-goal');
    assert.equal(witness.goalIdentityDigest, identity);
    assert.equal(witness.baselineStopped, false);
    assert.equal(witness.last.goal.status, 'paused');
    assert.equal(witness.last.thread.status.type, 'notLoaded');
    assert.ok(witness.originalGoalAckDigest);
  }
  await unchangedUnknown(f);
  noOldControl(f);
});

test('a retained preview cannot reuse its witness when the predecessor becomes active', async (t) => {
  const f = await acknowledgedUnknown(t);
  const first = await f.prepare();
  assert.equal(first.state, 'ready');
  const witnesses = (await f.witnesses()).length;
  const calls = f.count('thread/goal/get');
  f.original.goal.status = 'active';
  const repeated = await f.prepare();
  assert.equal(repeated.state, 'needs-reconciliation');
  assert.ok(f.count('thread/goal/get') > calls);
  assert.equal((await f.witnesses()).length, witnesses);
  assert.equal(f.count('thread/start'), 0);
  assert.equal(f.count('thread/goal/set'), 0);
  await unchangedUnknown(f);
  noOldControl(f);
});

test('start rechecks a previously ready acknowledged continuation before creating another thread', async (t) => {
  const f = await acknowledgedUnknown(t);
  const prepared = await f.prepare();
  assert.equal(prepared.state, 'ready');
  const calls = f.count('thread/goal/get');
  f.original.goal.status = 'active';
  await assert.rejects(f.manager.start(task, prepared.submission), /active|terminated/);
  assert.ok(f.count('thread/goal/get') > calls);
  assert.equal(f.count('thread/start'), 0);
  assert.equal(f.count('thread/goal/set'), 0);
  await unchangedUnknown(f);
  noOldControl(f);
});

test('beforeSend rechecks after new thread creation and refuses a Goal if the predecessor becomes active', async (t) => {
  const f = await acknowledgedUnknown(t);
  const prepared = await f.prepare();
  assert.equal(prepared.state, 'ready');
  f.control.onNewThread = (original) => {
    original.goal.status = 'active';
  };
  await f.manager.start(task, prepared.submission);
  const result = await untilGoal(async () => {
    const view = await f.manager.inspect(task, prepared.submission.id);
    return (
      view.nativeGoal?.threadAck &&
      !view.nativeGoal.goalDispatched &&
      (view.issue || view.nativeGoal.nativeIssue) &&
      view
    );
  });
  assert.equal(result.nativeGoal.goalDispatched, false);
  assert.equal(f.count('thread/start'), 1);
  assert.equal(f.count('thread/goal/set'), 0);
  await unchangedUnknown(f);
  noOldControl(f);
});

test('the product rejects a parent request changed during a fresh terminal read before returning ready', async (t) => {
  const f = await acknowledgedUnknown(t);
  let calls = 0;
  f.control.onRead = async (message) => {
    if (message.method !== 'thread/goal/get' || ++calls !== 2) return;
    const path = join(f.originalDirectory, 'request.json');
    const changed = JSON.parse(await readFile(path, 'utf8'));
    changed.input.selection.instruction += ' Changed after the first terminal sample.';
    await json(path, changed);
  };
  const prepared = await f.prepare();
  assert.equal(prepared.state, 'needs-reconciliation');
  assert.match(prepared.reason, /preceding delivery changed during terminal reconciliation/);
  assert.equal(f.count('thread/start'), 0);
  assert.equal(f.count('thread/goal/set'), 0);
  const after = await recordTree(f.originalDirectory);
  assert.notEqual(after['request.json'], f.before['request.json']);
  for (const [path, hash] of Object.entries(f.before))
    if (path !== 'request.json') assert.equal(after[path], hash, path);
  noOldControl(f);
});

test('mismatched ACK, anchor and parent bindings cannot become a ready acknowledged continuation', async (t) => {
  for (const kind of ['ack', 'anchor', 'parent'])
    await t.test(kind, async (t) => {
      const f = await acknowledgedUnknown(t);
      const native = join(f.originalDirectory, 'native');
      if (kind === 'ack') {
        const path = join(native, 'goal-ack.json');
        const value = JSON.parse(await readFile(path, 'utf8'));
        value.requestDigest = '0'.repeat(64);
        await json(path, value);
      } else if (kind === 'anchor') {
        const value = JSON.parse(await readFile(join(native, 'goal-ack.json'), 'utf8'));
        value.goal.createdAt++;
        await json(join(native, 'goal-observed.json'), value);
      } else {
        const path = join(f.originalDirectory, 'request.json');
        const value = JSON.parse(await readFile(path, 'utf8'));
        value.input.selection.instruction += ' Different parent request.';
        await json(path, value);
      }
      const modified = await recordTree(f.originalDirectory);
      if (kind === 'parent') await assert.rejects(f.prepare(), /preceding delivery changed/);
      else assert.equal((await f.prepare()).state, 'needs-reconciliation');
      assert.equal(f.count('thread/start'), 0);
      assert.equal(f.count('thread/goal/set'), 0);
      assert.equal((await f.witnesses()).length, 0);
      assert.deepEqual(await recordTree(f.originalDirectory), modified);
      noOldControl(f);
    });
});
