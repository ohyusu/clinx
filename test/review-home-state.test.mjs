import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveHomeState,
  feedbackRepairCopy,
  feedbackRepairCycle,
  homeAction,
  homeQueue,
  homeStage,
  delegationDecisionWait,
  homeRequirementInquiry,
  inquiryRecordMembership,
  inquiryBusinessDecision,
  homeDeliveryDecisionResolution,
  homeDeliveryEntry,
  homeResultsNavigation,
  homeWorkSummary,
} from '../dist/review-home-state.js';

function overview(overrides = {}) {
  return {
    changes: [],
    feedback: { recordedActive: 0 },
    receiptState: 'not-selected',
    decision: null,
    applicability: null,
    scenarios: { declared: 12, targetGaps: 12 },
    plan: { claims: 0, conditions: 0 },
    capabilities: { hostTurns: false },
    ...overrides,
  };
}

function operation(id, overrides = {}) {
  return {
    id,
    kind: 'browser',
    connected: false,
    pendingRequests: 0,
    state: 'unknown',
    ...overrides,
  };
}

function navigationSnapshot(mode = 'implementation') {
  return {
    task: { mode },
    checkpoint: null,
    evidence: { records: [], issues: [], truncated: false },
    feedback: { records: [], issues: [], truncated: false },
  };
}

function navigationDelivery() {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    requestDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    operation: '88888888-8888-4888-8888-888888888888',
    operationReady: true,
    nativeState: 'completed',
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    pendingRequests: 0,
  };
}

test('delivery preparation is offered only from fully read unused delivery tasks', () => {
  const activity = { records: [], issues: [], truncated: false };
  for (const task of [
    { mode: 'implementation' },
    { mode: 'design', intake: { state: 'needs-review' } },
  ]) {
    const snapshot = { ...navigationSnapshot(), task };
    const before = structuredClone(snapshot);
    const decision = deriveHomeState(task.mode, overview(), activity);
    assert.equal(homeDeliveryEntry(snapshot, decision, activity, 'ready'), true);
    assert.deepEqual(snapshot, before);
  }
  for (const task of [
    { mode: 'design' },
    { mode: 'diagnosis', intake: { state: 'needs-review' } },
    { mode: 'review' },
    { mode: 'design', intake: { state: 'reviewed' } },
  ]) {
    const snapshot = { ...navigationSnapshot(), task };
    assert.equal(
      homeDeliveryEntry(
        snapshot,
        deriveHomeState(task.mode, overview(), activity),
        activity,
        'ready',
      ),
      false,
    );
  }
  const snapshot = navigationSnapshot();
  for (const changed of [
    { ...snapshot, checkpoint: { note: { next: 'Continue prior work' } } },
    { ...snapshot, receipt: { path: '.clinx/runs/prior/receipt.json' } },
    { ...snapshot, evidence: { ...snapshot.evidence, records: [{}] } },
    { ...snapshot, feedback: { ...snapshot.feedback, records: [{ recordedState: 'resolved' }] } },
    { ...snapshot, evidence: undefined },
    { ...snapshot, feedback: { records: [], truncated: false } },
    { ...snapshot, evidence: { ...snapshot.evidence, truncated: true } },
  ])
    assert.equal(
      homeDeliveryEntry(
        changed,
        deriveHomeState('implementation', overview(), activity),
        activity,
        'ready',
      ),
      false,
    );
  for (const changed of [
    null,
    { records: [], truncated: false },
    { ...activity, truncated: true },
    { ...activity, issues: ['unreadable'] },
    { ...activity, records: [operation('prior-operation')] },
    {
      ...activity,
      investigationSummary: {
        state: 'available',
        sourceReview: 'not-performed',
        operation: '11111111-1111-4111-8111-111111111111',
      },
    },
  ])
    assert.equal(
      homeDeliveryEntry(
        snapshot,
        deriveHomeState('implementation', overview(), changed),
        changed,
        'ready',
      ),
      false,
    );
  for (const state of ['loading', 'unavailable', 'available'])
    assert.equal(
      homeDeliveryEntry(
        snapshot,
        deriveHomeState('implementation', overview(), activity),
        activity,
        state,
      ),
      false,
    );
  const changedView = overview({ changes: ['Source changed'] });
  assert.equal(
    homeDeliveryEntry(
      snapshot,
      deriveHomeState('implementation', changedView, activity),
      activity,
      'ready',
    ),
    false,
  );
});

test('result navigation preserves explicit evidence and otherwise pins the current completed delivery', () => {
  const delivery = navigationDelivery();
  const activity = { records: [], issues: [], truncated: false, deliveryDelegation: delivery };
  const decision = deriveHomeState('implementation', overview(), activity);
  assert.deepEqual(homeResultsNavigation({}, decision, activity, 'ready'), {
    kind: 'work',
    path: '/results#work=' + delivery.operation,
  });
  const receipt = '.clinx/runs/99999999-9999-4999-8999-999999999999/receipt.json';
  assert.deepEqual(
    homeResultsNavigation(
      { receipt: { path: receipt }, claim: 'original' },
      decision,
      activity,
      'unavailable',
    ),
    {
      kind: 'receipt',
      path: '/results#receipt=' + encodeURIComponent(receipt) + '&claim=original',
    },
  );
  const history = {
    ...activity,
    records: [operation('older-success', { state: 'completed' })],
  };
  assert.equal(
    homeResultsNavigation({}, decision, history, 'ready').path,
    '/results#work=' + delivery.operation,
  );
  assert.deepEqual(
    homeResultsNavigation({}, { ...decision, primary: { kind: 'repair' } }, activity, 'ready'),
    { kind: 'unselected', path: '/results' },
  );
});

test('uncertain current delivery navigation inspects its original record without selecting old results', () => {
  const delivery = navigationDelivery();
  const activity = { records: [], issues: [], truncated: false, deliveryDelegation: delivery };
  for (const patch of [
    { state: 'unknown' },
    { state: 'running', ownerPresent: true, advancing: true },
    { state: 'awaiting-decision' },
    { operationReady: false },
    { nativeState: 'unknown' },
    { pendingRequests: 1 },
    { operation: undefined },
  ]) {
    const changed = { ...activity, deliveryDelegation: { ...delivery, ...patch } };
    const decision = deriveHomeState('implementation', overview(), changed);
    assert.deepEqual(homeResultsNavigation({}, decision, changed, 'ready'), {
      kind: 'inspect',
      path: '/work#delivery=' + delivery.id,
    });
  }
  for (const changed of [
    { ...activity, deliveryDelegationIssue: 'Current read failed' },
    { ...activity, truncated: true },
    { ...activity, records: [operation(delivery.operation, { state: 'unknown' })] },
    {
      ...activity,
      records: [
        operation(delivery.operation, { state: 'completed' }),
        operation(delivery.operation, { state: 'completed' }),
      ],
    },
  ]) {
    const decision = deriveHomeState('implementation', overview(), changed);
    assert.equal(homeResultsNavigation({}, decision, changed, 'ready').kind, 'inspect');
  }
  const decision = deriveHomeState('implementation', overview(), activity);
  assert.equal(homeResultsNavigation({}, decision, activity, 'unavailable').kind, 'inspect');
  const invalid = { ...activity, deliveryDelegation: { ...delivery, requestDigest: 'invalid' } };
  assert.deepEqual(
    homeResultsNavigation(
      {},
      deriveHomeState('implementation', overview(), invalid),
      invalid,
      'ready',
    ),
    { kind: 'inspect', path: '/work' },
  );
});

test('a typed business wait is an input decision on its exact report and does not become a native request', () => {
  const reference = {
    operation: '77777777-7777-4777-8777-777777777777',
    reportDigest: 'a'.repeat(64),
  };
  const summary = {
    state: 'waiting',
    scope: 'current-owner',
    advancing: true,
    ownerPresent: true,
    origin: reference,
    latestReport: reference,
    decisionWait: { ...reference, questionIndices: [0, 2] },
  };
  const decision = deriveHomeState('implementation', overview(), {
    records: [operation('older-native', { connected: true, pendingRequests: 1 })],
    investigationDelegation: summary,
  });
  assert.deepEqual(decision.primary, { kind: 'delegation', operation: reference.operation });
  assert.equal(decision.state, 'needs-input');
  assert.equal(decision.stage, 'review');
  assert.equal(decision.reason.code, 'delegation-decision');
  assert.equal(
    decision.queue.some((item) => item.kind === 'continue'),
    false,
  );
  for (const change of [
    { decisionWait: { ...summary.decisionWait, reportDigest: 'b'.repeat(64) } },
    { decisionWait: { ...summary.decisionWait, questionIndices: [0, 0] } },
    { decisionWait: { ...summary.decisionWait, questionIndices: [32] } },
    { ownerPresent: false },
    { scope: 'single-archive' },
    { state: 'unknown' },
  ])
    assert.equal(delegationDecisionWait({ ...summary, ...change }), null);
  assert.equal(delegationDecisionWait({ ...summary, decisionWait: undefined }), null);
});

const completedInvestigation = {
  state: 'available',
  operation: '11111111-1111-4111-8111-111111111111',
  sourceReview: 'not-performed',
  choiceState: 'none',
};

test('a verified completed investigation leads to result review without implying current inputs or completion', () => {
  const activity = { records: [], investigationSummary: completedInvestigation },
    saved = { note: { state: 'blocked', blockers: ['Original question is still recorded'] } },
    decision = deriveHomeState('design', overview(), activity, saved);
  assert.deepEqual(decision.primary, {
    kind: 'investigation',
    operation: completedInvestigation.operation,
  });
  assert.equal(decision.reason.code, 'investigation-review');
  assert.deepEqual(decision.reason.facts, [
    'investigation.archive.complete',
    'investigation.context.not-checked',
  ]);
  assert.equal(decision.stage, 'review');
  assert.equal(decision.focus, 'discover');
  assert.ok(decision.queue.some((item) => item.kind === 'continue'));
  assert.ok(decision.queue.some((item) => item.kind === 'handoff'));
});

test('live requests lead while a recent investigation can be reviewed across saved-context changes without blocking later ordinary work', () => {
  const activity = { records: [], investigationSummary: completedInvestigation };
  assert.equal(
    deriveHomeState('design', overview({ changes: ['Changed source'] }), activity).primary.kind,
    'investigation',
  );
  const live = {
    ...activity,
    records: [operation('live', { connected: true, pendingRequests: 1 })],
  };
  assert.equal(deriveHomeState('design', overview(), live).primary.kind, 'input');
  for (const summary of [
    { ...completedInvestigation, choiceState: 'recorded' },
    { ...completedInvestigation, choiceState: 'unavailable' },
    { ...completedInvestigation, state: 'unavailable' },
    { ...completedInvestigation, state: 'none' },
    { ...completedInvestigation, operation: '../untrusted' },
    undefined,
  ])
    assert.equal(
      deriveHomeState('implementation', overview(), {
        records: [],
        investigationSummary: summary,
      }).primary.kind,
      'continue',
    );
  const changed = deriveHomeState('design', overview({ changes: ['Changed'] }), activity);
  assert.ok(changed.reason.facts.includes('context.changes'));
  assert.ok(changed.queue.some((item) => item.kind === 'changes'));
});

test('an active investigation delegation stays visibly in progress without inventing a native deep link', () => {
  const activity = {
    records: [],
    investigationDelegation: {
      kind: 'investigation-delegation-summary',
      taskId: 'change',
      state: 'investigating',
      scope: 'current-owner',
      advancing: true,
      delegation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      requestDigest: 'a'.repeat(64),
      origin: null,
      latestReport: null,
      currentOperation: null,
      lastOperation: null,
      ownerPresent: true,
      observedAt: new Date().toISOString(),
      issue: null,
    },
  };
  const decision = deriveHomeState('implementation', overview(), activity);
  assert.deepEqual(decision.primary, { kind: 'delegation' });
  assert.equal(decision.state, 'working');
  assert.equal(decision.stage, 'ai');
  assert.equal(decision.reason.code, 'delegation-progress');
  assert.deepEqual(decision.reason.facts, ['investigation.delegation.advancing']);
  assert.equal(
    decision.queue.some((item) => ['continue', 'plan'].includes(item.kind)),
    false,
  );
  assert.equal(
    decision.queue.some((item) => item.operation === ''),
    false,
  );
});

test('a delegation exposes a native request only after the exact request record is readable', () => {
  const current = {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    stage: 'analysis',
    predecessor: null,
    readiness: { claim: 'retained', prepared: 'available', request: 'available' },
    state: 'waiting',
    turn: 'turn-1',
  };
  const activity = {
    records: [],
    investigationDelegation: {
      kind: 'investigation-delegation-summary',
      taskId: 'change',
      state: 'waiting',
      scope: 'current-owner',
      advancing: true,
      delegation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      requestDigest: 'a'.repeat(64),
      origin: null,
      latestReport: null,
      currentOperation: current,
      lastOperation: null,
      ownerPresent: true,
      observedAt: new Date().toISOString(),
      issue: null,
    },
  };
  assert.deepEqual(deriveHomeState('implementation', overview(), activity).primary, {
    kind: 'delegation',
  });
  const preparedOnly = structuredClone(activity);
  preparedOnly.investigationDelegation.currentOperation.readiness.request = 'missing';
  assert.deepEqual(deriveHomeState('implementation', overview(), preparedOnly).primary, {
    kind: 'delegation',
  });
});

test('completed delegation reports lead to review without treating the report as current acceptance', () => {
  const activity = {
    records: [],
    investigationDelegation: {
      kind: 'investigation-delegation-summary',
      taskId: 'change',
      state: 'completed',
      delegation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      requestDigest: 'a'.repeat(64),
      origin: null,
      latestReport: {
        operation: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        reportDigest: 'b'.repeat(64),
      },
      currentOperation: null,
      lastOperation: null,
      ownerPresent: false,
      observedAt: new Date().toISOString(),
      issue: null,
    },
  };
  const decision = deriveHomeState('implementation', overview(), activity);
  assert.deepEqual(decision.primary, {
    kind: 'investigation',
    operation: activity.investigationDelegation.latestReport.operation,
  });
  assert.equal(decision.reason.code, 'investigation-review');
  assert.equal(decision.state, 'review');
});

test('an unowned or unreadable delegation never becomes live work or a manual restart suggestion', () => {
  for (const delegation of [
    { state: 'investigating', scope: 'single-archive', advancing: false, ownerPresent: false },
    { state: 'unknown', scope: 'single-archive', advancing: false, ownerPresent: false },
    { state: 'unavailable', scope: 'unavailable', advancing: false, ownerPresent: false },
  ]) {
    const decision = deriveHomeState('implementation', overview(), {
      records: [],
      investigationDelegation: delegation,
      investigationSummary: completedInvestigation,
    });
    assert.deepEqual(decision.primary, { kind: 'delegation' });
    assert.equal(decision.state, 'reconcile');
    assert.equal(decision.reason.code, 'delegation-review');
    assert.equal(
      decision.queue.some((item) => ['continue', 'plan'].includes(item.kind)),
      false,
    );
  }
});

test('all task modes can prepare their next context despite missing targets or an acceptance plan', () => {
  for (const [mode, focus] of [
    ['implementation', 'build'],
    ['design', 'contract'],
    ['diagnosis', 'discover'],
    ['review', 'verify'],
    [undefined, 'discover'],
    ['unrecognized', 'discover'],
  ]) {
    const view = overview(),
      before = structuredClone(view);
    assert.deepEqual(homeAction(mode, view, null), { kind: 'continue', focus });
    assert.deepEqual(view, before);
    view.capabilities.hostTurns = true;
    assert.deepEqual(homeAction(mode, view, null), { kind: 'continue', focus });
  }
});

test('connected pending input takes priority over connected work, changes, feedback and current results', () => {
  const view = overview({
    changes: ['Source changed'],
    feedback: { recordedActive: 2 },
    receiptState: 'evaluated',
    applicability: 'current',
    decision: 'supported',
  });
  const activity = {
    records: [
      operation('disconnected-waiting', { pendingRequests: 3 }),
      operation('connected', { connected: true, state: 'running' }),
      operation('needs-input', { connected: true, pendingRequests: 1, state: 'running' }),
    ],
  };
  assert.deepEqual(homeAction('implementation', view, activity), {
    kind: 'input',
    operation: 'needs-input',
    channel: 'browser',
  });
  activity.records.pop();
  assert.deepEqual(homeAction('implementation', view, activity), {
    kind: 'connected',
    operation: 'connected',
    channel: 'browser',
  });
});

test('historical failed, unknown and completed operations never imply an active AI connection', () => {
  for (const state of ['failed', 'unknown', 'completed', 'interrupted', 'running']) {
    const activity = { records: [operation('historical', { state, pendingRequests: 4 })] };
    assert.deepEqual(homeAction('diagnosis', overview(), activity), {
      kind: 'continue',
      focus: 'discover',
    });
  }
});

test('changes precede recorded feedback, and feedback precedes the current selected result', () => {
  const view = overview({
    changes: ['Input changed'],
    feedback: { recordedActive: 1 },
    receiptState: 'evaluated',
    applicability: 'current',
    decision: 'failed',
  });
  assert.deepEqual(homeAction('review', view, { records: [] }), { kind: 'changes' });
  view.changes = [];
  assert.deepEqual(homeAction('review', view, { records: [] }), { kind: 'feedback' });
  view.feedback.recordedActive = 0;
  assert.deepEqual(homeAction('review', view, { records: [] }), { kind: 'result' });
});

test('a result action requires evaluated state, current applicability and an actual decision', () => {
  for (const decision of ['supported', 'failed', 'unresolved']) {
    assert.deepEqual(
      homeAction(
        'review',
        overview({ receiptState: 'evaluated', applicability: 'current', decision }),
        null,
      ),
      { kind: 'result' },
    );
  }
  for (const [receiptState, applicability, decision] of [
    ['not-selected', 'current', 'supported'],
    ['unreadable', 'current', 'supported'],
    ['evaluated', 'stale', 'supported'],
    ['evaluated', 'unknown', 'supported'],
    ['evaluated', null, 'supported'],
    ['evaluated', 'current', null],
  ]) {
    assert.deepEqual(
      homeAction('review', overview({ receiptState, applicability, decision }), null),
      { kind: 'continue', focus: 'verify' },
    );
  }
});

test('the secondary queue exposes recorded follow-ups without turning preparation gaps into blockers', () => {
  const view = overview({
    plan: { claims: 0, conditions: 0 },
    receiptState: 'not-selected',
    scenarios: { targetGaps: 2 },
    observations: { failedAssertions: 1 },
  });
  const queue = homeQueue('implementation', view, { records: [] });
  assert.equal(queue[0].kind, 'continue');
  assert.deepEqual(
    queue.slice(1).map((item) => item.kind),
    ['selection', 'plan', 'targets', 'observations'],
  );
  assert.equal(homeAction('implementation', view, { records: [] }).kind, 'continue');
});

test('an unknown plan read does not become a missing-plan instruction', () => {
  const view = overview({
    plan: undefined,
    receiptState: undefined,
    scenarios: { targetGaps: 0 },
    observations: { failedAssertions: 0 },
  });
  assert.deepEqual(
    homeQueue('implementation', view, { records: [] }).map((item) => item.kind),
    ['continue'],
  );
});

test('a live request remains first while durable follow-ups stay available after it', () => {
  const view = overview({
    changes: ['changed'],
    feedback: { recordedActive: 1 },
    plan: { claims: 1, conditions: 1 },
    receiptState: 'evaluated',
    applicability: 'current',
    decision: 'supported',
    scenarios: { targetGaps: 0 },
    observations: { failedAssertions: 0 },
  });
  const queue = homeQueue('review', view, {
    records: [operation('waiting', { connected: true, pendingRequests: 1 })],
  });
  assert.deepEqual(queue[0], {
    kind: 'input',
    operation: 'waiting',
    channel: 'browser',
    priority: 'blocking',
  });
  assert.deepEqual(
    queue.slice(1).map((item) => item.kind),
    ['changes', 'feedback', 'result', 'continue'],
  );
});

test('a saved blocker leads to reviewing the handoff, without treating it as live execution state', () => {
  const handoff = { note: { state: 'blocked', blockers: ['Choose the test environment'] } };
  assert.deepEqual(homeAction('implementation', overview(), null, handoff), { kind: 'handoff' });
  const queue = homeQueue('implementation', overview(), null, handoff);
  assert.equal(queue[0].kind, 'handoff');
  assert.equal(queue.filter((item) => item.kind === 'handoff').length, 1);
  assert.ok(queue.some((item) => item.kind === 'continue' && item.focus === 'build'));
  assert.deepEqual(handoff.note.blockers, ['Choose the test environment']);
  assert.deepEqual(
    homeAction('implementation', overview(), null, { note: { state: 'active', blockers: [] } }),
    { kind: 'continue', focus: 'build' },
  );
});

test('live requests, changed inputs, open feedback and selected results remain ahead of saved blockers', () => {
  const handoff = { note: { state: 'active', blockers: ['Decision needed'] } };
  const waiting = { records: [operation('waiting', { connected: true, pendingRequests: 1 })] };
  assert.equal(homeAction('review', overview(), waiting, handoff).kind, 'input');
  for (const [fields, kind] of [
    [{ changes: ['Changed'] }, 'changes'],
    [{ feedback: { recordedActive: 1 } }, 'feedback'],
    [{ receiptState: 'evaluated', applicability: 'current', decision: 'failed' }, 'result'],
  ]) {
    const view = overview(fields);
    assert.equal(homeAction('review', view, null, handoff).kind, kind);
    assert.ok(homeQueue('review', view, null, handoff).some((item) => item.kind === 'handoff'));
  }
});

test('saved work stage wins over the original mode in primary and secondary continuation', () => {
  for (const focus of ['discover', 'contract', 'build', 'verify', 'learn']) {
    const handoff = { note: { state: 'handoff', blockers: [], focus } };
    assert.deepEqual(homeAction('implementation', overview(), null, handoff), {
      kind: 'continue',
      focus,
    });
    const changed = overview({ changes: ['Source changed'] });
    assert.equal(homeAction('implementation', changed, null, handoff).kind, 'changes');
    assert.equal(
      homeQueue('implementation', changed, null, handoff).find((i) => i.kind === 'continue').focus,
      focus,
    );
    handoff.note.blockers = ['Choose the environment'];
    assert.equal(homeAction('implementation', overview(), null, handoff).kind, 'handoff');
    assert.equal(
      homeQueue('implementation', overview(), null, handoff).find((i) => i.kind === 'continue')
        .focus,
      focus,
    );
  }
  assert.deepEqual(homeAction('__proto__', overview(), null), {
    kind: 'continue',
    focus: 'discover',
  });
});

test('the decision model explains the primary action with stable reason facts', () => {
  const decision = deriveHomeState(
    'implementation',
    overview({ changes: ['Source changed'] }),
    null,
  );
  assert.equal(decision.state, 'reconcile');
  assert.deepEqual(decision.primary, { kind: 'changes' });
  assert.deepEqual(decision.next, decision.primary);
  assert.equal(decision.reason.code, 'changed-inputs');
  assert.deepEqual(decision.reason.facts, [
    'context.changes',
    'activity.unavailable',
    'records.incomplete',
  ]);
  assert.equal(decision.reason.incomplete, true);
  assert.equal(decision.queue[0].kind, 'changes');
  assert.equal(decision.queue.at(-1).kind, 'continue');
});

test('a connected request is the only blocking primary while durable follow-ups remain queued', () => {
  const decision = deriveHomeState(
    'review',
    overview({
      changes: ['changed'],
      feedback: { recordedActive: 1 },
      receiptState: 'evaluated',
      applicability: 'current',
      decision: 'failed',
    }),
    { records: [operation('waiting', { connected: true, pendingRequests: 1 })] },
  );
  assert.equal(decision.state, 'needs-input');
  assert.equal(decision.reason.code, 'live-request');
  assert.equal(decision.reason.incomplete, false);
  assert.deepEqual(
    decision.queue.slice(0, 4).map((item) => item.kind),
    ['input', 'changes', 'feedback', 'result'],
  );
  assert.equal(decision.queue[0].priority, 'blocking');
  assert.equal(decision.queue.find((item) => item.kind === 'continue').focus, 'verify');
});

test('missing activity is explicit data incompleteness, never a live operation', () => {
  const decision = deriveHomeState('diagnosis', overview(), null);
  assert.equal(decision.primary.kind, 'continue');
  assert.equal(decision.state, 'ready');
  assert.equal(decision.reason.code, 'context-ready');
  assert.equal(decision.reason.incomplete, true);
  assert.ok(decision.reason.facts.includes('activity.unavailable'));
  assert.equal(
    decision.queue.some((item) => item.kind === 'connected'),
    false,
  );
});

test('raw issue arrays and summarized counts preserve complete empty indexes', () => {
  for (const issues of [undefined, [], 0]) {
    const decision = deriveHomeState(
      'implementation',
      overview({
        feedback: { recordedActive: 0, issues },
        observations: { issues },
        evidence: { issues },
      }),
      { records: [], issues },
    );
    assert.equal(decision.reason.incomplete, false);
    assert.equal(decision.reason.facts.includes('records.incomplete'), false);
  }
  for (const issues of [[{ error: 'Unavailable record' }], 1]) {
    const decision = deriveHomeState('implementation', overview(), { records: [], issues });
    assert.equal(decision.reason.incomplete, true);
    assert.equal(decision.primary.kind, 'continue');
  }
  for (const index of ['feedback', 'observations', 'evidence']) {
    const decision = deriveHomeState(
      'implementation',
      overview({ [index]: { recordedActive: 0, issues: [], truncated: true } }),
      { records: [] },
    );
    assert.equal(decision.reason.incomplete, true);
  }
  assert.equal(
    deriveHomeState('implementation', overview(), { records: [], truncated: true }).reason
      .incomplete,
    true,
  );
});

test('readability and receipt applicability stay separate from navigation stage', () => {
  const unreadable = deriveHomeState('implementation', overview({ receiptState: 'unreadable' }), {
    records: [],
  });
  assert.equal(unreadable.reason.incomplete, true);
  assert.equal(unreadable.primary.kind, 'continue');
  assert.ok(unreadable.queue.some((item) => item.kind === 'result'));
  const stale = deriveHomeState(
    'implementation',
    overview({ receiptState: 'evaluated', applicability: 'stale', decision: 'supported' }),
    { records: [] },
  );
  assert.equal(stale.reason.incomplete, false);
  assert.equal(stale.primary.kind, 'continue');
  assert.equal(stale.stage, 'ai');
});

test('home navigation stage follows the selected action and recorded focus without marking completion', () => {
  for (const [focus, expected] of [
    ['discover', 'requirement'],
    ['contract', 'requirement'],
    ['build', 'ai'],
    ['verify', 'review'],
    ['learn', 'review'],
  ]) {
    assert.equal(homeStage({ kind: 'continue', focus }, 'implementation'), expected);
    const handoff = { note: { state: 'blocked', focus, blockers: ['Decision needed'] } };
    const decision = deriveHomeState('implementation', overview(), { records: [] }, handoff);
    assert.equal(decision.primary.kind, 'handoff');
    assert.equal(decision.stage, expected);
  }
  const live = deriveHomeState(
    'review',
    overview({ receiptState: 'evaluated', applicability: 'current', decision: 'supported' }),
    { records: [operation('working', { connected: true })] },
  );
  assert.equal(live.stage, 'ai');
  assert.equal(homeStage({ kind: 'changes' }, 'review'), 'requirement');
  assert.equal(homeStage({ kind: 'feedback' }, 'implementation'), 'review');
  assert.equal(homeStage({ kind: 'continue' }, 'design'), 'requirement');
  assert.equal(homeStage({ kind: 'continue', focus: '__proto__' }, 'review'), 'review');
});

test('decision focus follows the primary action while continuation retains its own saved stage', () => {
  const handoff = { note: { state: 'active', focus: 'build', blockers: [] } };
  for (const [fields, kind, focus] of [
    [{ changes: ['Changed input'] }, 'changes', 'discover'],
    [{ feedback: { recordedActive: 1 } }, 'feedback', 'verify'],
    [
      { receiptState: 'evaluated', applicability: 'current', decision: 'failed' },
      'result',
      'verify',
    ],
  ]) {
    const decision = deriveHomeState('implementation', overview(fields), { records: [] }, handoff);
    assert.equal(decision.primary.kind, kind);
    assert.equal(decision.focus, focus);
    assert.equal(decision.queue.find((item) => item.kind === 'continue').focus, 'build');
  }
});

test('continuation reason records the actual saved-focus or task-mode basis', () => {
  for (const focus of ['discover', 'contract', 'build', 'verify', 'learn']) {
    const handoff = { note: { state: 'active', focus, blockers: [] } };
    const decision = deriveHomeState('implementation', overview(), { records: [] }, handoff);
    assert.equal(decision.focus, focus);
    assert.equal(decision.primary.focus, focus);
    assert.deepEqual(decision.reason.facts, ['checkpoint.focus']);
  }
  for (const focus of [undefined, '__proto__', '']) {
    const handoff = { note: { state: 'active', focus, blockers: [] } };
    const decision = deriveHomeState('implementation', overview(), { records: [] }, handoff);
    assert.equal(decision.focus, 'build');
    assert.deepEqual(decision.reason.facts, ['task.mode']);
  }
});

const inquiryIds = ['11111111', '22222222', '33333333', '44444444'].map(
  (prefix) => prefix + '-1234-4234-8234-123456789abc',
);
function inquiryView(change = {}) {
  return {
    kind: 'requirement-inquiry',
    id: inquiryIds[0],
    taskId: 'change',
    inputDigest: 'a'.repeat(64),
    expectedPreviewDigest: 'b'.repeat(64),
    initialOperation: inquiryIds[1],
    state: 'investigating',
    ownerPresent: true,
    advancing: true,
    currentOperation: { id: inquiryIds[2], stage: 'investigate', requestReady: false, state: null },
    requirement: { operation: inquiryIds[1], proposalDigest: 'c'.repeat(64) },
    investigation: null,
    latestReport: null,
    delegation: null,
    preludeOperations: [{ id: inquiryIds[1], stage: 'requirement', requestDigest: 'd'.repeat(64) }],
    budget: {
      nativeTurnsUsed: 2,
      nativeTurnsLimit: 6,
      reads: 0,
      bytes: 0,
      expiresAt: '2026-01-01T00:15:00.000Z',
    },
    message: 'protocol text',
    issue: null,
    ...change,
  };
}
test('an exact parent inquiry owns the next step across claim-only gaps and completed native turns', () => {
  const parent = inquiryView(),
    record = operation(inquiryIds[1], {
      state: 'completed',
      requestDigest: 'd'.repeat(64),
      inquiry: { id: parent.id, inputDigest: parent.inputDigest, stage: 'requirement' },
    });
  for (const records of [[], [record]]) {
    const state = deriveHomeState('design', overview(), { records, requirementInquiry: parent });
    assert.deepEqual(state.primary, { kind: 'inquiry', inquiry: parent.id });
    assert.equal(state.state, 'working');
    assert.equal(state.reason.code, 'inquiry-progress');
    assert.equal(
      state.queue.some((item) => item.kind === 'continue' || item.kind === 'plan'),
      false,
    );
  }
});
test('inquiry unknown and failed reads remain inspectable and cannot imply continuation or native completion', () => {
  for (const change of [
    { state: 'unknown', ownerPresent: false, advancing: false },
    { ownerPresent: false, advancing: false },
  ]) {
    const state = deriveHomeState('design', overview(), {
      records: [],
      requirementInquiry: inquiryView(change),
    });
    assert.equal(state.state, 'reconcile');
    assert.equal(state.primary.kind, 'inquiry');
    assert.equal(
      state.queue.some((item) => item.kind === 'continue'),
      false,
    );
  }
  const state = deriveHomeState('design', overview(), {
    records: [],
    requirementInquiry: inquiryView(),
    requirementInquiryIssue: 'Unreadable',
  });
  assert.equal(state.state, 'reconcile');
  assert.equal(state.reason.incomplete, true);
});
test('completed inquiry opens only its exact retained report and unrelated pending work stays actionable', () => {
  const parent = inquiryView({
    state: 'completed',
    advancing: false,
    currentOperation: null,
    latestReport: { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) },
  });
  const state = deriveHomeState('design', overview(), { records: [], requirementInquiry: parent });
  assert.deepEqual(state.primary, {
    kind: 'inquiry',
    inquiry: parent.id,
    operation: inquiryIds[2],
  });
  assert.equal(state.state, 'review');
  assert.equal(state.reason.code, 'inquiry-result');
  const unrelated = deriveHomeState('design', overview(), {
    records: [operation(inquiryIds[3], { connected: true, pendingRequests: 1 })],
    requirementInquiry: parent,
  });
  assert.equal(unrelated.primary.operation, inquiryIds[3]);
  assert.equal(unrelated.primary.kind, 'input');
});
test('parent membership requires the exact parent digest and archived request; messages and same sessions are irrelevant', () => {
  const parent = inquiryView(),
    record = operation(inquiryIds[1], {
      requestDigest: 'd'.repeat(64),
      inquiry: { id: parent.id, inputDigest: parent.inputDigest, stage: 'requirement' },
    });
  assert.equal(inquiryRecordMembership(record, parent, null), record.inquiry);
  for (const edit of [
    { requestDigest: 'e'.repeat(64) },
    { inquiry: { ...record.inquiry, inputDigest: 'e'.repeat(64) } },
    { inquiry: { ...record.inquiry, stage: 'investigate' } },
    { inquiry: undefined },
    { kind: 'terminal' },
  ])
    assert.equal(inquiryRecordMembership({ ...record, ...edit }, parent, null), null);
  assert.equal(homeRequirementInquiry(parent, 'other'), null);
  assert.equal(
    homeRequirementInquiry({
      ...parent,
      preludeOperations: [...parent.preludeOperations, ...parent.preludeOperations],
    }),
    null,
  );
});
test('business decisions belong to the exact parent child and latest report, never to a same-text or unrelated wait', () => {
  const report = { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) },
    child = {
      taskId: 'change',
      delegation: inquiryIds[3],
      requestDigest: 'f'.repeat(64),
      origin: report,
      latestReport: report,
      state: 'waiting',
      scope: 'current-owner',
      ownerPresent: true,
      advancing: true,
      decisionWait: { ...report, questionIndices: [2] },
    };
  const parent = inquiryView({
    state: 'waiting',
    latestReport: report,
    delegation: { id: child.delegation, requestDigest: child.requestDigest, origin: report },
  });
  assert.equal(inquiryBusinessDecision(parent, child), child.decisionWait);
  assert.equal(
    deriveHomeState('design', overview(), {
      records: [],
      requirementInquiry: parent,
      investigationDelegation: child,
    }).reason.code,
    'inquiry-decision',
  );
  for (const change of [
    { requestDigest: 'd'.repeat(64) },
    { taskId: 'other' },
    { latestReport: { ...report, reportDigest: 'd'.repeat(64) } },
  ])
    assert.equal(inquiryBusinessDecision(parent, { ...child, ...change }), null);
  assert.equal(
    inquiryBusinessDecision({ ...parent, ownerPresent: false, advancing: false }, child),
    null,
  );
});
test('completed inquiry stays secondary behind changed sources, feedback and an actual failed verification', () => {
  const parent = inquiryView({
    state: 'completed',
    advancing: false,
    currentOperation: null,
    latestReport: { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) },
  });
  const activity = {
    records: [],
    requirementInquiry: parent,
    investigationDelegation: { state: 'completed', latestReport: parent.latestReport },
  };
  for (const [view, kind] of [
    [overview({ changes: ['changed'] }), 'changes'],
    [overview({ feedback: { recordedActive: 1 } }), 'feedback'],
    [
      overview({ receiptState: 'evaluated', applicability: 'current', decision: 'failed' }),
      'result',
    ],
  ]) {
    const state = deriveHomeState('implementation', view, activity);
    assert.equal(state.primary.kind, kind);
    assert.equal(state.queue.find((item) => item.kind === 'inquiry').historical, true);
    assert.equal(state.queue.find((item) => item.kind === 'inquiry').priority, 'later');
  }
});
test('an independent investigation keeps its own exact report and decision status ahead of an older completed inquiry', () => {
  const parent = inquiryView({
    state: 'completed',
    advancing: false,
    currentOperation: null,
    latestReport: { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) },
  });
  const activity = {
    records: [],
    requirementInquiry: parent,
    investigationDelegation: { state: 'completed', latestReport: parent.latestReport },
    investigationSummary: {
      state: 'available',
      sourceReview: 'not-performed',
      operation: inquiryIds[3],
      choiceState: 'none',
    },
  };
  const state = deriveHomeState('design', overview(), activity);
  assert.equal(state.primary.kind, 'investigation');
  assert.equal(state.primary.operation, inquiryIds[3]);
  assert.equal(state.queue.find((item) => item.kind === 'inquiry').historical, true);
  activity.investigationSummary.choiceState = 'recorded';
  assert.equal(
    deriveHomeState('design', overview(), activity).primary.kind,
    'inquiry',
    'a recorded independent decision is not made pending by an old completed child',
  );
  activity.investigationSummary = {
    ...activity.investigationSummary,
    operation: inquiryIds[2],
    choiceState: 'none',
  };
  assert.equal(
    deriveHomeState('design', overview(), activity).primary.kind,
    'inquiry',
    'the exact parent result is represented only once',
  );
});
test('a current saved blocker remains primary while completed inquiry findings remain available', () => {
  const parent = inquiryView({
    state: 'completed',
    advancing: false,
    currentOperation: null,
    latestReport: { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) },
  });
  const result = deriveHomeState(
    'implementation',
    overview(),
    { records: [], requirementInquiry: parent },
    { note: { state: 'blocked', blockers: ['External interface is missing'] } },
  );
  assert.equal(result.primary.kind, 'handoff');
  assert.equal(result.queue.find((item) => item.kind === 'inquiry').historical, true);
});

const repairRecord = {
  id: '55555555-5555-4555-8555-555555555555',
  requestDigest: 'd'.repeat(64),
  feedbackId: 'problem-one',
  activeFeedback: true,
  createdAt: '2026-10-23T09:00:00.000Z',
  state: 'completed',
  connected: false,
  verification: { state: 'running', issue: null },
};

test('an associated open repair stays primary throughout recheck after the native turn completes', () => {
  for (const state of ['waiting', 'preparing', 'running', 'cancelling']) {
    const record = { ...repairRecord, verification: { state } };
    const decision = deriveHomeState(
      'implementation',
      overview({ feedback: { recordedActive: 1 } }),
      {
        records: [],
        feedbackRepairs: { records: [record], issues: [], truncated: false },
      },
    );
    assert.deepEqual(decision.primary, { kind: 'repair', operation: record.id, focus: 'verify' });
    assert.equal(decision.state, 'working');
    assert.equal(decision.stage, 'review');
    assert.equal(decision.reason.code, 'repair-progress');
    assert.equal(
      decision.queue.some((item) => item.kind === 'feedback' || item.kind === 'continue'),
      false,
    );
  }
});

test('closed or unbound repair history cannot displace the current task action', () => {
  for (const changes of [
    { activeFeedback: false },
    { activeFeedback: undefined },
    { requestDigest: '' },
    { id: 'not-a-repair' },
    { feedbackId: '../other' },
  ]) {
    const decision = deriveHomeState(
      'implementation',
      overview({ feedback: { recordedActive: 1 } }),
      {
        records: [],
        feedbackRepairs: { records: [{ ...repairRecord, ...changes }] },
      },
    );
    assert.equal(decision.primary.kind, 'feedback');
  }
});

test('repair check projection never substitutes another work result or promotes unknown checks', () => {
  for (const state of ['unknown', 'not-started', 'finished']) {
    const decision = deriveHomeState(
      'implementation',
      overview({ feedback: { recordedActive: 1 } }),
      {
        records: [],
        feedbackRepairs: { records: [{ ...repairRecord, verification: { state } }] },
      },
    );
    assert.equal(decision.state, 'reconcile');
    assert.equal(decision.reason.code, 'repair-review');
  }
  const completed = deriveHomeState('implementation', overview(), {
    records: [],
    feedbackRepairs: { records: [{ ...repairRecord, verification: { state: 'not-selected' } }] },
  });
  assert.equal(completed.state, 'review');
  assert.equal(completed.primary.focus, 'build');
});

test('actual input waits outrank repair progress and partial repair history remains explicit', () => {
  const result = deriveHomeState('implementation', overview(), {
    records: [operation('awaiting', { connected: true, pendingRequests: 1 })],
    feedbackRepairs: { records: [repairRecord], truncated: true },
  });
  assert.equal(result.primary.kind, 'input');
  assert.ok(result.queue.some((item) => item.kind === 'repair'));
  assert.equal(result.reason.incomplete, true);
});

test('repair outcomes stay bound to the current problem ahead of ordinary checkpoint file changes', () => {
  const decision = deriveHomeState(
    'implementation',
    overview({ changes: ['Declared source inputs changed'], feedback: { recordedActive: 1 } }),
    {
      records: [],
      feedbackRepairs: { records: [{ ...repairRecord, verification: { state: 'not-selected' } }] },
      investigationSummary: completedInvestigation,
    },
  );
  assert.equal(decision.primary.kind, 'repair');
  assert.ok(decision.queue.some((item) => item.kind === 'changes'));
});

function ownerRepairIndex(record, overrides = {}) {
  return {
    records: [{ id: record.id, requestDigest: record.requestDigest }],
    truncated: false,
    observedAt: '2026-10-23T10:00:00Z',
    ...overrides,
  };
}

test('incomplete repair history cannot promote an older completed result as current progress', () => {
  for (const partial of [{ truncated: true }, { issues: [{ error: 'read failed' }] }]) {
    for (const state of ['not-selected', 'running']) {
      const record = { ...repairRecord, verification: { state } };
      const decision = deriveHomeState('implementation', overview(), {
        records: [],
        feedbackRepairs: { records: [record], ...partial },
      });
      assert.equal(decision.primary.kind, 'repair');
      assert.equal(decision.primary.operation, record.id);
      assert.equal(decision.state, 'reconcile');
      assert.equal(decision.reason.incomplete, true);
      assert.ok(decision.reason.facts.includes('feedback.repair.history-incomplete'));
    }
  }
});

test('exact current owner progress outranks an older successful archive even in a truncated index', () => {
  const older = {
    ...repairRecord,
    id: '77777777-7777-4777-8777-777777777777',
    verification: { state: 'not-selected' },
  };
  const decision = deriveHomeState('implementation', overview(), {
    records: [],
    feedbackRepairs: {
      records: [older, repairRecord],
      truncated: true,
      currentOwner: ownerRepairIndex(repairRecord),
    },
  });
  assert.equal(decision.primary.operation, repairRecord.id);
  assert.equal(decision.state, 'working');
  assert.equal(decision.reason.incomplete, true);
});

test('unreadable or mismatched current owner never falls back to old completion', () => {
  const reference = { id: '88888888-8888-4888-8888-888888888888', requestDigest: 'f'.repeat(64) };
  for (const records of [[], [repairRecord], [{ ...repairRecord, id: reference.id }]]) {
    const decision = deriveHomeState('implementation', overview(), {
      records: [],
      feedbackRepairs: { records, currentOwner: ownerRepairIndex(reference) },
    });
    assert.equal(decision.state, 'reconcile');
    assert.equal(decision.primary.operation, reference.id);
    assert.equal(decision.reason.incomplete, true);
  }
});

test('empty incomplete repair history explains the gap without inventing an operation identity', () => {
  const decision = deriveHomeState('implementation', overview(), {
    records: [],
    feedbackRepairs: { records: [], issues: [{ error: 'unreadable directory' }] },
  });
  assert.deepEqual(decision.primary, { kind: 'repair', focus: 'verify' });
  assert.equal(decision.state, 'reconcile');
  assert.equal(decision.reason.incomplete, true);
});

test('a current owner completion observed during an incomplete read is not represented as live', () => {
  const record = { ...repairRecord, verification: { state: 'not-selected' } };
  const decision = deriveHomeState('implementation', overview(), {
    records: [],
    feedbackRepairs: { records: [record], truncated: true, currentOwner: ownerRepairIndex(record) },
  });
  assert.equal(decision.state, 'reconcile');
  assert.equal(decision.primary.operation, record.id);
});

test('saving owner remains selected before feedback publication instead of falling back to old completion', () => {
  const saving = {
    ...repairRecord,
    state: 'saving',
    activeFeedback: false,
    verification: { state: 'waiting' },
  };
  const older = {
    ...repairRecord,
    id: '77777777-7777-4777-8777-777777777777',
    verification: { state: 'not-selected' },
  };
  const decision = deriveHomeState('implementation', overview(), {
    records: [],
    feedbackRepairs: {
      records: [older, saving],
      issues: [],
      truncated: false,
      currentOwner: ownerRepairIndex(saving),
    },
  });
  assert.equal(decision.primary.kind, 'repair');
  assert.equal(decision.primary.operation, saving.id);
  assert.equal(decision.state, 'reconcile');
  assert.equal(decision.reason.incomplete, true);
  assert.ok(decision.reason.facts.includes('feedback.repair.history-incomplete'));
});

function cycleRepairRecord(state = 'repairing', changes = {}) {
  const child = '88888888-8888-4888-8888-888888888888';
  const execution = '99999999-9999-4999-8999-999999999999';
  const work = { id: child, digest: 'e'.repeat(64) };
  const verification = {
    state: state === 'finished' ? 'finished' : 'running',
    execution,
    work,
    result: {
      request: { input: { id: execution, work } },
      receiptAvailable: true,
      receiptIssue: null,
    },
    delivery: {
      receipt: { state: 'evaluated', verdict: { applicability: 'current', decision: 'supported' } },
    },
  };
  return {
    ...repairRecord,
    verification: { state: 'not-selected' },
    cycle: {
      state,
      round: 2,
      maxRounds: 3,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      elapsedMs: 120000,
      current: {
        round: 2,
        operationId: child,
        operation: { request: { input: { id: child } } },
        work,
        verification,
      },
      rounds: [
        { round: 1, operationId: repairRecord.id, work: null, execution: null },
        { round: 2, operationId: child, work, execution },
      ],
      stop: state === 'finished' ? { code: 'checks-supported', message: 'Checks supported' } : null,
      ...changes,
    },
  };
}

test('home follows current repair rounds through an exact owner despite incomplete old history', () => {
  for (const state of ['preparing', 'repairing', 'verifying', 'stopping']) {
    const record = cycleRepairRecord(state);
    const decision = deriveHomeState('implementation', overview(), {
      records: [],
      feedbackRepairs: {
        records: [record],
        truncated: true,
        currentOwner: ownerRepairIndex(record),
      },
    });
    assert.equal(decision.state, 'working', state);
    assert.equal(decision.primary.operation, record.id);
    const copy = feedbackRepairCopy(record, 'zh-CN');
    assert.equal(copy.path, '/work#repair=' + record.id);
    assert.equal(copy.tone, 'running');
    assert.match(copy.note, /第 2\/3 轮/);
  }
});

test('cycle results use current child identity and never infer acceptance from first-round completion', () => {
  const record = cycleRepairRecord('finished');
  const copy = feedbackRepairCopy(record, 'zh-CN');
  assert.equal(copy.tone, 'review');
  assert.equal(
    copy.path,
    '/results#work=' +
      record.cycle.current.operationId +
      '&execution=' +
      record.cycle.current.verification.execution,
  );
  assert.match(copy.note, /问题仍保留，等待你审阅/);
  assert.equal(
    deriveHomeState('implementation', overview(), {
      records: [],
      feedbackRepairs: { records: [record] },
    }).state,
    'review',
  );
  for (const mutate of [
    (value) => (value.cycle.current.verification.delivery.receipt.verdict.applicability = 'stale'),
    (value) => (value.cycle.current.verification.delivery.receipt.verdict.decision = 'failed'),
    (value) => (value.cycle.current.verification.result.receiptAvailable = false),
    (value) => (value.cycle.current.verification.result.request.input.id = repairRecord.id),
    (value) => (value.cycle.current.operation.request.input.id = repairRecord.id),
    (value) => (value.cycle.rounds[1].operationId = repairRecord.id),
  ]) {
    const changed = structuredClone(record);
    mutate(changed);
    const unknown = feedbackRepairCopy(changed, 'zh-CN');
    assert.equal(unknown.tone, 'attention');
    assert.equal(unknown.path, '/work#repair=' + record.id);
    assert.doesNotMatch(unknown.note, /所选检查已支持|问题仍保留，等待你审阅/);
  }
});

test('a passing run-only repair links to the actual result without implying current acceptance', () => {
  const record = cycleRepairRecord('finished', {
    stop: { code: 'checks-observed', message: 'Observed checks passed' },
  });
  const receipt = record.cycle.current.verification.delivery.receipt;
  receipt.verdict = {
    applicability: 'unknown',
    decision: 'unresolved',
    runtimeEvidence: {
      state: 'historical',
      inputApplicability: 'current',
      observedDecision: 'supported',
    },
  };
  const copy = feedbackRepairCopy(record, 'zh-CN');
  assert.equal(copy.tone, 'review');
  assert.equal(
    copy.path,
    '/results#work=' +
      record.cycle.current.operationId +
      '&execution=' +
      record.cycle.current.verification.execution,
  );
  assert.match(copy.note, /当前行为仍需核对/);
  assert.doesNotMatch(copy.note, /所选检查已支持/);
  receipt.verdict.runtimeEvidence.inputApplicability = 'stale';
  receipt.verdict.applicability = 'stale';
  assert.equal(feedbackRepairCopy(record, 'zh-CN').tone, 'attention');
});

test('an unconfirmed checkout is a recoverable inspection gap, not an invented scope change', () => {
  const record = cycleRepairRecord('stopped', {
    stop: { code: 'scope-unconfirmed', message: 'Git metadata unavailable' },
  });
  assert.equal(feedbackRepairCycle(record)?.stop?.code, 'scope-unconfirmed');
  const copy = feedbackRepairCopy(record, 'en');
  assert.equal(copy.stage, 'cycle-stopped');
  assert.match(copy.note, /cannot be verified/);
  assert.doesNotMatch(copy.note, /scope changed/);
});

test('current-cycle input wait wins over a generic connected operation and points to the parent', () => {
  const record = cycleRepairRecord('waiting-input');
  const result = deriveHomeState('implementation', overview(), {
    records: [operation('submitted', { connected: true, pendingRequests: 0 })],
    feedbackRepairs: { records: [record] },
  });
  assert.equal(result.primary.kind, 'repair');
  assert.equal(result.primary.operation, record.id);
  assert.equal(result.state, 'needs-input');
  assert.match(feedbackRepairCopy(record, 'zh-CN').title, /需要你介入一次/);
});

test('malformed cycles remain unconfirmed and cancellation request does not mean stopped', () => {
  const record = cycleRepairRecord('stopping', {
    stop: { code: 'cancelled', message: 'Cancellation requested' },
  });
  assert.match(feedbackRepairCopy(record, 'zh-CN').note, /实际停止状态仍待核对/);
  for (const mutate of [
    (value) => (value.cycle.round = 3),
    (value) => (value.cycle.current.work = null),
    (value) => (value.cycle.rounds[1].execution = repairRecord.id),
    (value) => (value.cycle.maxRounds = 8),
    (value) => (value.cycle.elapsedMs = -1),
    (value) => (value.cycle.state = 'accepted'),
  ]) {
    const changed = structuredClone(record);
    mutate(changed);
    assert.equal(feedbackRepairCycle(changed), null);
    assert.equal(feedbackRepairCopy(changed, 'zh-CN').stage, 'cycle-unknown');
  }
});

function deliveryNavigation(change = {}) {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    requestDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    state: 'running',
    ownerPresent: true,
    advancing: true,
    pendingRequests: 0,
    ...change,
  };
}

test('saved answers replace the unanswered prompt without reviving an offline delivery owner', () => {
  const question = {
      operation: inquiryIds[2],
      progressDigest: 'c'.repeat(64),
      basisDigest: 'd'.repeat(64),
    },
    saved = {
      state: 'saved',
      ...question,
      reference: { id: inquiryIds[3], digest: 'e'.repeat(64) },
      current: true,
      issue: null,
    },
    value = deliveryNavigation({
      state: 'awaiting-decision',
      ownerPresent: false,
      advancing: false,
      operation: question.operation,
      progressDigest: question.progressDigest,
      decisionRequest: question,
      decisionResolution: saved,
    }),
    state = (delivery) =>
      deriveHomeState('implementation', overview(), {
        records: [],
        deliveryDelegation: delivery,
      });
  assert.deepEqual(homeDeliveryDecisionResolution(value), saved);
  assert.equal(state(value).state, 'reconcile');
  assert.equal(state(value).primary.kind, 'delivery');
  assert.equal(state({ ...value, decisionResolution: undefined }).state, 'needs-input');
  const changed = {
    ...value,
    decisionResolution: { ...saved, current: false, issue: 'Task decisions changed.' },
  };
  assert.equal(homeDeliveryDecisionResolution(changed).state, 'saved');
  assert.equal(state(changed).state, 'reconcile');
  for (const mutate of [
    (v) => {
      v.decisionResolution.operation = inquiryIds[3];
    },
    (v) => {
      v.progressDigest = 'f'.repeat(64);
    },
    (v) => {
      v.decisionRequest.basisDigest = 'f'.repeat(64);
    },
    (v) => {
      v.decisionResolution.reference.digest = 'bad';
    },
    (v) => {
      v.decisionResolution.extra = true;
    },
    (v) => {
      v.decisionResolution.current = false;
    },
  ]) {
    const malformed = structuredClone(value);
    mutate(malformed);
    assert.equal(homeDeliveryDecisionResolution(malformed), null);
    assert.equal(state(malformed).state, 'needs-input');
  }
});

test('current delivery owns the main action despite earlier open repair outcomes or incomplete old repair history', () => {
  for (const index of [
    { records: [{ ...repairRecord, verification: { state: 'not-selected' } }] },
    { records: [{ ...repairRecord, state: 'submitted' }] },
    { records: [], truncated: true },
  ]) {
    const decision = deriveHomeState('implementation', overview(), {
      records: [],
      deliveryDelegation: deliveryNavigation(),
      feedbackRepairs: index,
      requirementInquiry: inquiryView({
        state: 'completed',
        advancing: false,
        ownerPresent: false,
      }),
    });
    assert.equal(decision.primary.kind, 'delivery');
    assert.equal(decision.state, 'working');
    assert.ok(decision.queue.some((item) => item.kind === 'repair'));
    assert.equal(
      decision.queue.some((item) => ['continue', 'plan', 'inquiry'].includes(item.kind)),
      false,
    );
  }
});

test('delivery navigation retains independent native requests and later repair work', () => {
  const waiting = operation(inquiryIds[3], { connected: true, pendingRequests: 1 });
  let decision = deriveHomeState('implementation', overview(), {
    records: [waiting],
    deliveryDelegation: deliveryNavigation(),
  });
  assert.equal(decision.primary.kind, 'input');
  assert.equal(decision.primary.operation, waiting.id);
  assert.ok(decision.queue.some((item) => item.kind === 'delivery'));
  decision = deriveHomeState('implementation', overview(), {
    records: [],
    deliveryDelegation: deliveryNavigation({
      state: 'awaiting-review',
      ownerPresent: false,
      advancing: false,
    }),
    feedbackRepairs: { records: [repairRecord] },
  });
  assert.equal(decision.primary.kind, 'repair');
  assert.equal(decision.state, 'working');
  assert.equal(decision.queue.find((item) => item.kind === 'delivery').historical, true);
});

test('unreadable or inconsistent delivery summaries cannot imply active work or silently offer a fresh start', () => {
  for (const activity of [
    { deliveryDelegationIssue: 'Archive unavailable' },
    { deliveryDelegation: deliveryNavigation({ id: 'invalid' }) },
    {
      deliveryDelegation: deliveryNavigation(),
      deliveryDelegationIssue: 'Latest read unavailable',
    },
    { deliveryDelegation: deliveryNavigation({ state: 'unknown' }) },
  ]) {
    const decision = deriveHomeState('implementation', overview(), { records: [], ...activity });
    assert.equal(decision.primary.kind, 'delivery');
    assert.equal(decision.state, 'reconcile');
    assert.equal(
      decision.queue.some((item) => item.kind === 'continue'),
      false,
    );
  }
  const missing = deriveHomeState('implementation', overview(), {
    records: [],
    deliveryDelegationIssue: 'Missing root',
  });
  assert.equal(missing.primary.operation, undefined);
  assert.equal(missing.reason.incomplete, true);
});

test('a delivery pending count does not absorb an unrelated approval and its own exact request stays on the root', () => {
  const child = inquiryIds[2],
    unrelated = inquiryIds[3];
  const ownRequest = operation(child, { connected: true, pendingRequests: 1 });
  const activity = {
    records: [ownRequest],
    deliveryDelegation: deliveryNavigation({ operation: child, pendingRequests: 1 }),
  };
  assert.equal(deriveHomeState('implementation', overview(), activity).primary.kind, 'delivery');
  activity.records.push(operation(unrelated, { connected: true, pendingRequests: 1 }));
  const result = deriveHomeState('implementation', overview(), activity);
  assert.equal(result.primary.kind, 'input');
  assert.equal(result.primary.operation, unrelated);
});

test('retained delivery outcomes do not replace an independent connected follow-up', () => {
  const next = operation(inquiryIds[3], { connected: true });
  const result = deriveHomeState('implementation', overview(), {
    records: [next],
    deliveryDelegation: deliveryNavigation({
      operation: inquiryIds[2],
      state: 'awaiting-review',
      ownerPresent: false,
      advancing: false,
    }),
  });
  assert.equal(result.primary.kind, 'connected');
  assert.equal(result.primary.operation, next.id);
  assert.equal(result.queue.find((item) => item.kind === 'delivery').historical, true);
});

function nativeNavigation(overrides = {}) {
  return {
    ...navigationDelivery(),
    version: 2,
    driver: 'native-goal',
    operation: null,
    operationReady: false,
    nativeGoalReady: true,
    observationConnected: true,
    state: 'running',
    nativeState: 'active',
    ownerPresent: true,
    advancing: true,
    ...overrides,
  };
}

test('the requirement overview keeps an active native goal on its exact delivery without offering a replacement start', () => {
  const activity = {
    records: [],
    issues: [],
    truncated: false,
    deliveryDelegation: nativeNavigation(),
  };
  const decision = deriveHomeState('implementation', overview(), activity);
  assert.equal(decision.primary.kind, 'delivery');
  assert.equal(decision.primary.operation, activity.deliveryDelegation.id);
  assert.equal(decision.reason.incomplete, false);
  assert.equal(homeDeliveryEntry(navigationSnapshot(), decision, activity, 'ready'), false);
  assert.deepEqual(homeResultsNavigation({}, decision, activity, 'ready'), {
    kind: 'inspect',
    path: '/work#delivery=' + activity.deliveryDelegation.id,
  });
});

test('only a complete native goal opens its exact result selection; disconnected or blocked goals keep their original progress route', () => {
  for (const [nativeState, state, expected] of [
    ['complete', 'awaiting-review', 'native-goal'],
    ['blocked', 'awaiting-review', 'inspect'],
    ['budgetLimited', 'awaiting-review', 'inspect'],
    ['usageLimited', 'awaiting-review', 'inspect'],
    ['paused', 'unknown', 'inspect'],
    ['active', 'running', 'inspect'],
  ]) {
    const current = nativeNavigation({
      nativeState,
      state,
      ownerPresent: false,
      observationConnected: false,
      advancing: false,
    });
    const activity = { records: [], issues: [], truncated: false, deliveryDelegation: current };
    const decision = deriveHomeState('implementation', overview(), activity);
    const result = homeResultsNavigation({}, decision, activity, 'ready');
    assert.equal(result.kind, expected, nativeState);
    assert.equal(
      result.path,
      (expected === 'native-goal' ? '/results#delivery=' : '/work#delivery=') + current.id,
    );
    assert.doesNotMatch(result.path, /work=null|operation=null/);
  }
});

test('a native goal never replaces an explicitly selected receipt or a live independent question', () => {
  const current = nativeNavigation({
    nativeState: 'complete',
    state: 'awaiting-review',
    advancing: false,
  });
  const activity = { records: [], issues: [], truncated: false, deliveryDelegation: current };
  const decision = deriveHomeState('implementation', overview(), activity);
  assert.equal(
    homeResultsNavigation(
      { receipt: { path: 'run/original.json' }, claim: 'local' },
      decision,
      activity,
      'ready',
    ).kind,
    'receipt',
  );
  activity.records.push(operation(inquiryIds[3], { connected: true, pendingRequests: 1 }));
  assert.equal(deriveHomeState('implementation', overview(), activity).primary.kind, 'input');
});

const summaryObservedAt = '2026-10-31T10:00:00.000Z';
function workSummaryInput(overrides = {}) {
  return {
    taskId: 'change',
    snapshot: { ...navigationSnapshot(), task: { id: 'change', mode: 'implementation' } },
    view: overview(),
    activity: { records: [], issues: [], truncated: false },
    locale: 'en',
    observedAt: summaryObservedAt,
    ...overrides,
  };
}

test('work summaries follow live activity instead of an older checkpoint and preserve the exact operation', () => {
  const id = '99999999-9999-4999-8999-999999999999';
  for (const pendingRequests of [0, 1]) {
    const input = workSummaryInput({
      snapshot: {
        ...navigationSnapshot(),
        task: { id: 'change', mode: 'implementation' },
        checkpoint: { note: { state: 'blocked', focus: 'verify', blockers: ['Older handoff'] } },
      },
      activity: {
        records: [operation(id, { connected: true, pendingRequests })],
        issues: [],
        truncated: false,
      },
    });
    const before = structuredClone(input),
      result = homeWorkSummary(input);
    assert.equal(result.state, pendingRequests ? 'needs-input' : 'working');
    assert.equal(
      result.state,
      deriveHomeState(
        input.snapshot.task.mode,
        input.view,
        input.activity,
        input.snapshot.checkpoint,
      ).state,
    );
    assert.equal(result.action.href, '/tasks/change/work#operation=' + id);
    assert.equal(result.incomplete, false);
    assert.deepEqual(input, before);
  }
});

test('work summaries retain the verified current native delivery when offering its result', () => {
  const delivery = {
    ...navigationDelivery(),
    version: 2,
    driver: 'native-goal',
    operation: null,
    operationReady: false,
    nativeState: 'complete',
    nativeGoalReady: true,
    observationConnected: false,
  };
  const input = workSummaryInput({
    activity: { records: [], issues: [], truncated: false, deliveryDelegation: delivery },
  });
  const result = homeWorkSummary(input);
  assert.equal(result.state, 'review');
  assert.equal(result.action.href, '/tasks/change/results#delivery=' + delivery.id);
  assert.equal(result.title, 'Results to review');
  assert.equal(result.incomplete, false);
  assert.equal(result.observedAt, summaryObservedAt);
});

test('unknown and incomplete work summaries never offer a new start or substitute a newer result', () => {
  const old = navigationDelivery();
  for (const activity of [
    null,
    { records: [], issues: [], truncated: true },
    { records: [], issues: ['A record is unreadable'], truncated: false },
    { records: [], issues: [], truncated: false, deliveryDelegation: { ...old, state: 'unknown' } },
    {
      records: [],
      issues: [],
      truncated: false,
      deliveryDelegation: old,
      deliveryDelegationIssue: 'Unreadable original',
    },
  ]) {
    const result = homeWorkSummary(workSummaryInput({ activity }));
    assert.equal(result.state, 'reconcile');
    assert.doesNotMatch(result.action.href, /delivery=prepare|\/results/);
    assert.notEqual(result.title, 'Ready to continue');
  }
  const wrong = homeWorkSummary(
    workSummaryInput({
      snapshot: { ...navigationSnapshot(), task: { id: 'another-task', mode: 'implementation' } },
    }),
  );
  assert.equal(wrong.incomplete, true);
  assert.equal(wrong.action.href, '/tasks/change/');
});

test('partial indexes can retain an observed live request but do not claim the rest is complete', () => {
  const id = '99999999-9999-4999-8999-999999999999';
  const result = homeWorkSummary(
    workSummaryInput({
      activity: {
        records: [operation(id, { connected: true, pendingRequests: 1 })],
        issues: [],
        truncated: true,
      },
    }),
  );
  assert.equal(result.state, 'needs-input');
  assert.equal(result.action.href, '/tasks/change/work#operation=' + id);
  assert.equal(result.incomplete, true);
});

test('fresh work and saved feedback keep their original task scope in both interface forms', () => {
  const fresh = homeWorkSummary(workSummaryInput({ locale: 'zh-CN' }));
  assert.equal(fresh.action.href, '/tasks/change/work#delivery=prepare&focus=build');
  assert.equal(fresh.title, '可以继续');
  const input = workSummaryInput({
    base: '',
    view: overview({ feedback: { recordedActive: 1 } }),
    snapshot: {
      ...navigationSnapshot(),
      task: { id: 'change', mode: 'implementation' },
      feedback: {
        records: [{ id: 'saved-issue', recordedState: 'open' }],
        issues: [],
        truncated: false,
      },
    },
  });
  const result = homeWorkSummary(input);
  assert.equal(result.state, 'follow-up');
  assert.equal(result.action.href, '/#feedback=saved-issue');
  assert.throws(() => homeWorkSummary({ ...input, taskId: '../elsewhere' }), /task identity/);
});

test('a failed work summary read does not expose retained activity as current', () => {
  const result = homeWorkSummary(
    workSummaryInput({
      activity: {
        records: [operation('99999999-9999-4999-8999-999999999999', { connected: true })],
      },
      readState: 'unavailable',
    }),
  );
  assert.equal(result.state, 'reconcile');
  assert.equal(result.incomplete, true);
  assert.equal(result.stage, null);
  assert.equal(result.action.href, '/tasks/change/');
});

test('completed inquiry summaries open the exact retained findings or requirement proposal directly', () => {
  for (const base of ['/tasks/change', '']) {
    for (const locale of ['en', 'zh-CN']) {
      const report = { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) };
      const parent = inquiryView({
        state: 'completed',
        advancing: false,
        currentOperation: null,
        latestReport: report,
      });
      const result = homeWorkSummary(
        workSummaryInput({
          base,
          locale,
          activity: { records: [], issues: [], truncated: false, requirementInquiry: parent },
        }),
      );
      assert.equal(result.state, 'review');
      assert.equal(
        result.action.href,
        base +
          '/investigation#operation=' +
          report.operation +
          '&reportDigest=' +
          report.reportDigest,
      );
      assert.equal(
        result.action.label,
        locale === 'zh-CN' ? '查看查证结果' : 'Review investigation findings',
      );
      assert.equal(result.incomplete, false);
      const proposal = homeWorkSummary(
        workSummaryInput({
          base,
          locale,
          activity: {
            records: [],
            issues: [],
            truncated: false,
            requirementInquiry: { ...parent, latestReport: null },
          },
        }),
      );
      assert.equal(proposal.state, 'review');
      assert.equal(
        proposal.action.href,
        base + '/agreement#proposalOperation=' + parent.requirement.operation,
      );
      assert.equal(
        proposal.action.label,
        locale === 'zh-CN' ? '查看需求理解' : 'Review requirement understanding',
      );
    }
  }
});

test('live or uncertain inquiry summaries keep the original work action even when an older report is retained', () => {
  const report = { operation: inquiryIds[2], reportDigest: 'e'.repeat(64) };
  for (const [parent, issue, expected] of [
    [inquiryView({ latestReport: report }), null, 'working'],
    [
      inquiryView({
        state: 'unknown',
        ownerPresent: false,
        advancing: false,
        latestReport: report,
      }),
      null,
      'reconcile',
    ],
    [
      inquiryView({
        state: 'completed',
        advancing: false,
        currentOperation: null,
        latestReport: report,
      }),
      'Current read unavailable',
      'reconcile',
    ],
  ]) {
    const result = homeWorkSummary(
      workSummaryInput({
        activity: {
          records: [],
          issues: [],
          truncated: false,
          requirementInquiry: parent,
          requirementInquiryIssue: issue,
        },
      }),
    );
    assert.equal(result.state, expected);
    assert.equal(result.action.href, '/tasks/change/work#inquiry=' + parent.id);
    assert.doesNotMatch(result.action.href, /reportDigest|proposalOperation/);
  }
});
