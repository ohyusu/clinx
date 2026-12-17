import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { hostRecoveryScript, hostRecoveryHtml } from '../dist/review-host-recovery-ui.js';
import { hostTurnHtml } from '../dist/review-host-ui.js';

const operation = '22222222-2222-4222-8222-222222222222';
const nextOperation = '33333333-3333-4333-8333-333333333333';
const digest = 'a'.repeat(64);
function recovery(overrides = {}) {
  return {
    id: operation,
    taskId: 'change',
    requestDigest: digest,
    ackDigest: 'b'.repeat(64),
    cwd: '/fixture',
    errorPresent: false,
    threadId: 'original-thread',
    turnId: 'original-turn',
    state: 'completed',
    observedAt: '2026-10-30T06:00:00.000Z',
    ...overrides,
  };
}
function record(overrides = {}) {
  return {
    request: {
      taskId: 'change',
      cwd: '/fixture',
      input: { id: operation, session: 'original-thread' },
    },
    requestDigest: digest,
    turn: 'original-turn',
    state: 'unknown',
    connected: false,
    canReconcile: true,
    nativeRecovery: null,
    nativeRecoveryIssue: null,
    reconcileReason: null,
    ...overrides,
  };
}
function client() {
  const elements = new Map(),
    requests = [],
    rendered = [];
  let refreshes = 0,
    parentReads = 0,
    context;
  const get = (id) => {
    if (!elements.has(id))
      elements.set(id, { hidden: true, disabled: true, textContent: '', onclick: null });
    return elements.get(id);
  };
  context = vm.createContext({
    $: get,
    t: (en) => en,
    recordFresh: true,
    allowed: true,
    recordVersion: 0,
    poll: null,
    deliveryView: null,
    deliveryTicket: null,
    linkedDelivery: null,
    readDeliveryDelegation: async () => {
      parentReads++;
    },
    clearTimeout() {},
    api: (path, input) =>
      new Promise((resolve, reject) => requests.push({ path, input, resolve, reject })),
    render: (data) => {
      rendered.push(data);
      context.data = data;
      vm.runInContext('hostRecoveryView.render(data)', context);
    },
    loadWorkHistory: async () => {
      refreshes++;
    },
  });
  vm.runInContext(hostRecoveryScript, context);
  return {
    get,
    requests,
    rendered,
    context,
    render(data) {
      context.data = data;
      vm.runInContext('hostRecoveryView.render(data)', context);
    },
    run(code) {
      return vm.runInContext(code, context);
    },
    click() {
      return get('native-recovery-check').onclick();
    },
    refreshes: () => refreshes,
    parentReads: () => parentReads,
  };
}

test('shipped work page mounts the explicit native result check in both locales', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = hostTurnHtml(locale);
    assert.ok(html.includes(hostRecoveryScript));
    assert.ok(html.includes(hostRecoveryHtml(locale)));
    assert.match(html, /id="native-recovery-check" type="button" disabled/);
  }
});

test('reading unknown work sends nothing; one explicit check retains exact identity and never starts work', async () => {
  const c = client(),
    original = record();
  c.render(original);
  assert.equal(c.requests.length, 0);
  assert.equal(c.get('native-recovery-check').disabled, false);
  const first = c.click();
  await c.click();
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].path, '/api/host-turns/' + operation + '/reconcile');
  assert.deepEqual(JSON.parse(JSON.stringify(c.requests[0].input)), {
    requestDigest: digest,
    turn: original.turn,
  });
  c.requests[0].resolve(
    record({
      state: 'completed',
      canReconcile: false,
      nativeRecovery: recovery(),
      recoveryCheck: { state: 'confirmed', reason: null },
    }),
  );
  await first;
  assert.equal(c.rendered.length, 1);
  assert.equal(c.refreshes(), 1);
  assert.equal(c.get('native-recovery-check').hidden, true);
  assert.match(c.get('native-recovery-title').textContent, /Confirmed in native history/);
  assert.equal(c.requests.length, 1);
});

test('a missing original identity, live work or disabled connection cannot request reconciliation', async () => {
  const cases = [
    { canReconcile: false },
    { turn: null },
    { requestDigest: null },
    { requestDigest: 'invalid' },
    { turn: '' },
    { connected: true },
  ];
  for (const change of cases) {
    const c = client();
    c.render(record(change));
    assert.equal(c.get('native-recovery-check').disabled, true);
    await c.click();
    assert.equal(c.requests.length, 0);
  }
  for (const code of ['allowed=false', 'recordFresh=false']) {
    const c = client();
    c.run(code);
    c.render(record());
    assert.equal(c.get('native-recovery-check').disabled, true);
    await c.click();
    assert.equal(c.requests.length, 0);
  }
});

test('a native confirmation for another task, operation, thread, request or turn is rejected', async () => {
  for (const change of [
    { request: { taskId: 'other', input: { id: operation, session: 'original-thread' } } },
    { request: { taskId: 'change', input: { id: nextOperation, session: 'original-thread' } } },
    { request: { taskId: 'change', input: { id: operation, session: 'other-thread' } } },
    { requestDigest: 'b'.repeat(64) },
    { turn: 'other-turn' },
  ]) {
    const c = client();
    c.render(record());
    const checking = c.click();
    c.requests[0].resolve(
      record({ ...change, recoveryCheck: { state: 'confirmed', reason: null } }),
    );
    await checking;
    assert.equal(c.rendered.length, 0);
    assert.equal(c.refreshes(), 0);
    assert.match(c.get('native-recovery-issue').textContent, /does not match/);
    assert.equal(c.get('native-recovery-check').disabled, true);
    assert.equal(c.get('retry-read').hidden, false);
  }
});

test('selection changes and a newer read prevent a late result from replacing current work', async () => {
  for (const kind of ['selection', 'read', 'clear']) {
    const c = client();
    c.render(record());
    const checking = c.click();
    if (kind === 'selection')
      c.render(
        record({
          request: { taskId: 'change', input: { id: nextOperation, session: 'original-thread' } },
        }),
      );
    else if (kind === 'read') c.run('recordVersion++');
    else c.run('hostRecoveryView.clear()');
    c.requests[0].resolve(
      record({ state: 'completed', recoveryCheck: { state: 'confirmed', reason: null } }),
    );
    await checking;
    assert.equal(c.rendered.length, 0);
    assert.equal(c.refreshes(), 0);
  }
});

test('a failed check is not retried and requires reading the retained operation', async () => {
  const c = client();
  c.render(record());
  const checking = c.click();
  c.requests[0].reject(new Error('Connection lost'));
  await checking;
  assert.equal(c.requests.length, 1);
  assert.equal(c.rendered.length, 0);
  assert.match(c.get('native-recovery-description').textContent, /Read this operation again/);
  assert.equal(c.get('retry-read').hidden, false);
  assert.equal(c.get('native-recovery-check').disabled, true);
});

test('an unresolved history read keeps unknown work and its explicit follow-up separate', async () => {
  const c = client();
  c.render(record());
  const checking = c.click();
  c.requests[0].resolve(
    record({
      recoveryCheck: {
        state: 'unresolved',
        reason: 'The original turn was not found within the read limit.',
      },
    }),
  );
  await checking;
  assert.equal(c.rendered[0].state, 'unknown');
  assert.equal(c.get('native-recovery-check').hidden, false);
  assert.match(c.get('native-recovery-issue').textContent, /read limit/);
  assert.equal(c.requests.length, 1);
});

test('confirmed native history refreshes only the exact currently selected parent delivery', async () => {
  const parent = '44444444-4444-4444-8444-444444444444';
  for (const change of [
    {},
    { id: nextOperation },
    { taskId: 'other' },
    { operation: nextOperation },
    { selected: nextOperation },
  ]) {
    const c = client();
    c.context.deliveryView = { id: parent, taskId: 'change', operation, ...change };
    c.context.deliveryTicket = { id: change.selected ?? parent };
    c.render(record());
    const checking = c.click();
    c.requests[0].resolve(
      record({
        state: 'completed',
        canReconcile: false,
        nativeRecovery: recovery(),
        recoveryCheck: { state: 'confirmed', reason: null },
      }),
    );
    await checking;
    assert.equal(c.parentReads(), Object.keys(change).length === 0 ? 1 : 0);
    assert.equal(c.requests.length, 1, 'parent refresh cannot prepare or dispatch work');
  }
});

test('damaged saved confirmation is shown as an inspection issue, never as confirmed completion', () => {
  const c = client();
  c.render(
    record({
      nativeRecovery: recovery(),
      nativeRecoveryIssue: 'Saved confirmation conflicts with the original operation.',
      canReconcile: false,
    }),
  );
  assert.match(c.get('native-recovery-title').textContent, /needs inspection/);
  assert.equal(c.get('native-recovery-check').disabled, true);
  assert.equal(c.requests.length, 0);
});
