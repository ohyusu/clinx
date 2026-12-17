import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { nativeDeliveryScript } from '../dist/review-native-delivery-ui.js';

function client() {
  const context = vm.createContext({
    $: () => ({}),
    deliveryDigest: (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
  });
  vm.runInContext(nativeDeliveryScript, context);
  return (name, value) => {
    context.value = value;
    return vm.runInContext(name + '(value)', context);
  };
}

function record() {
  return {
    version: 2,
    driver: 'native-goal',
    id: 'delivery',
    state: 'awaiting-review',
    nativeState: 'complete',
    observationConnected: true,
    issue: null,
    nativeGoal: {
      threadId: 'thread',
      goalIdentityDigest: 'a'.repeat(64),
      state: 'complete',
      connected: true,
      goal: { status: 'complete', threadId: 'thread' },
      thread: { id: 'thread', status: { type: 'idle' } },
      turns: [{ turnId: 'final', digest: 'b'.repeat(64) }],
      observedAt: '2026-10-30T01:00:00.000Z',
      nativeIssue: null,
      historyComplete: false,
      historyIssue: 'Earlier native turns are being read from the saved history cursor.',
      historyPending: true,
      history: { version: 1, automatic: true, snapshot: 'c'.repeat(64) },
    },
  };
}

test('completed native delivery follows automatic retained-history progress until the cursor settles', () => {
  const call = client();
  const current = record();
  assert.equal(call('nativeDeliveryNeedsPoll', current), true);
  current.nativeGoal.historyIssue =
    'Some native turns exceed the original-read budget; their complete output is unavailable.';
  assert.equal(
    call('nativeDeliveryNeedsPoll', current),
    true,
    'an oversized original does not prevent reading the remaining retained cursor',
  );
  current.nativeGoal.historyPending = false;
  assert.equal(call('nativeDeliveryNeedsPoll', current), false);
  current.nativeGoal.historyComplete = true;
  current.nativeGoal.historyIssue = null;
  assert.equal(call('nativeDeliveryNeedsPoll', current), false);
});

test('terminal history tracking stops on disabled scanning, unavailable identity or connection', () => {
  const call = client();
  const cases = [
    ['disabled scan', (value) => (value.nativeGoal.history.automatic = false)],
    ['missing scan', (value) => (value.nativeGoal.history = null)],
    ['invalid snapshot', (value) => (value.nativeGoal.history.snapshot = 'unverified')],
    ['missing thread identity', (value) => (value.nativeGoal.threadId = null)],
    ['missing goal identity', (value) => (value.nativeGoal.goalIdentityDigest = null)],
    ['disconnected delivery', (value) => (value.observationConnected = false)],
    ['disconnected native observer', (value) => (value.nativeGoal.connected = false)],
    ['native source issue', (value) => (value.nativeGoal.nativeIssue = 'Original changed')],
    ['delivery source issue', (value) => (value.issue = 'Binding changed')],
  ];
  for (const [name, change] of cases) {
    const current = record();
    change(current);
    assert.equal(call('nativeDeliveryNeedsPoll', current), false, name);
  }
});

test('history read failure does not stop active delivery or approval-state observation', () => {
  const call = client();
  for (const state of ['running', 'awaiting-decision']) {
    const current = record();
    current.state = state;
    current.nativeState = 'active';
    current.nativeGoal.state = 'active';
    current.nativeGoal.goal.status = 'active';
    current.nativeGoal.history.automatic = false;
    current.nativeGoal.historyIssue = 'History read failed; an explicit read is required.';
    assert.equal(call('nativeDeliveryNeedsPoll', current), true, state);
    current.nativeGoal.nativeIssue = 'Native identity changed';
    assert.equal(call('nativeDeliveryNeedsPoll', current), false, state);
  }
  for (const state of ['authorizing', 'preparing']) {
    const current = record();
    current.state = state;
    current.nativeGoal = null;
    current.observationConnected = false;
    assert.equal(call('nativeDeliveryNeedsPoll', current), true, state);
  }
});

test('only a verified completed-goal active-thread transition keeps an otherwise unknown view polling', () => {
  const call = client();
  const current = record();
  current.state = 'unknown';
  current.nativeGoal.thread.status.type = 'active';
  current.nativeGoal.historyPending = false;
  current.nativeGoal.historyComplete = true;
  current.nativeGoal.historyIssue = null;
  assert.equal(call('nativeDeliveryNeedsPoll', current), true);
  const cases = [
    ['thread inactive', (value) => (value.nativeGoal.thread.status.type = 'idle')],
    ['thread identity changed', (value) => (value.nativeGoal.thread.id = 'other')],
    ['goal thread changed', (value) => (value.nativeGoal.goal.threadId = 'other')],
    ['goal unconfirmed', (value) => (value.nativeGoal.state = 'unknown')],
    ['goal no longer complete', (value) => (value.nativeGoal.goal.status = 'active')],
    ['history incomplete', (value) => (value.nativeGoal.historyComplete = false)],
    ['history gap', (value) => (value.nativeGoal.historyIssue = 'Original unavailable')],
    ['scan disabled', (value) => (value.nativeGoal.history.automatic = false)],
  ];
  for (const [name, change] of cases) {
    const other = structuredClone(current);
    change(other);
    assert.equal(call('nativeDeliveryNeedsPoll', other), false, name);
  }
});

test('native output cache follows archive and diagnostic changes while ignoring observation-only timestamps', () => {
  const call = client();
  const current = record();
  const before = call('nativeDeliveryOutputKey', current);
  const timestampOnly = structuredClone(current);
  timestampOnly.nativeGoal.observedAt = '2026-10-30T02:00:00.000Z';
  assert.equal(call('nativeDeliveryOutputKey', timestampOnly), before);
  const cases = [
    ['snapshot', (value) => (value.nativeGoal.history.snapshot = 'd'.repeat(64))],
    ['completeness', (value) => (value.nativeGoal.historyComplete = true)],
    ['history diagnostic', (value) => (value.nativeGoal.historyIssue = null)],
    ['native diagnostic', (value) => (value.nativeGoal.nativeIssue = 'Original unavailable')],
    ['same-turn original', (value) => (value.nativeGoal.turns[0].digest = 'e'.repeat(64))],
    ['goal identity', (value) => (value.nativeGoal.goalIdentityDigest = 'f'.repeat(64))],
  ];
  for (const [name, change] of cases) {
    const other = structuredClone(current);
    change(other);
    assert.notEqual(call('nativeDeliveryOutputKey', other), before, name);
  }
});
