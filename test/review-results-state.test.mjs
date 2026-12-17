import test from 'node:test';
import assert from 'node:assert/strict';
import { resultReviewState, resultContinuationState } from '../dist/review-results-state.js';

const executionId = '11111111-1111-4111-8111-111111111111';
const workId = '22222222-2222-4222-8222-222222222222';
const workDigest = 'a'.repeat(64);

function result(state, overrides = {}) {
  return {
    selection: {
      work: null,
      execution: executionId,
      receipt: '.clinx/runs/33333333-3333-4333-8333-333333333333/receipt.json',
      claim: 'engineering',
    },
    delivery: {
      task: { defaultClaim: 'engineering', scenarios: [] },
      receipt: { state: 'unreadable', verdict: null },
      feedback: { records: [], issues: [], truncated: false },
    },
    requirements: [{ selected: true, disposition: 'not-assessed' }],
    receiptDetails: null,
    receipts: { records: [], issues: [], truncated: false },
    work: null,
    workSelection: null,
    execution: { state, request: { input: { id: executionId } } },
    ...overrides,
  };
}

function selectWork(data, reference = { id: workId, digest: workDigest }) {
  data.selection.work = workId;
  data.work = { connected: false, pending: [], state: 'completed' };
  data.workSelection = { id: workId, digest: workDigest };
  data.execution.request.input.work = reference;
  return data;
}

test('active and cancelling checks direct review to the current operation before missing receipt recovery', () => {
  for (const phase of ['starting', 'running', 'finishing', 'cancelling']) {
    const data = selectWork(result(phase));
    const before = structuredClone(data);
    const state = resultReviewState(data);
    assert.equal(state.next, 'execution-active', phase);
    assert.equal(state.assessment, 'unavailable', phase);
    assert.equal(state.current, false, phase);
    assert.equal(state.executionWorkRelation, 'linked', phase);
    assert.equal(state.recommendedReceipt, null, phase);
    assert.deepEqual(data, before);
  }
});

test('an unknown execution directs inspection of existing records without promoting a receipt or proposing another run', () => {
  const data = result('unknown');
  let state = resultReviewState(data);
  assert.equal(state.next, 'execution-unknown');
  assert.equal(state.assessment, 'unavailable');
  assert.equal(state.current, false);
  assert.equal(state.conditions.supported, 0);

  data.receiptDetails = { path: data.selection.receipt };
  data.delivery.receipt = {
    state: 'evaluated',
    verdict: { applicability: 'current', decision: 'supported' },
  };
  data.requirements[0].disposition = 'satisfied';
  state = resultReviewState(data);
  assert.equal(state.next, 'execution-unknown');
  assert.equal(state.assessment, 'supported');
  assert.equal(state.current, true);
  assert.equal(state.conditions.supported, 1);
});

test('active execution navigation preserves stale receipt applicability', () => {
  const data = result('running');
  data.receiptDetails = { path: data.selection.receipt };
  data.delivery.receipt = {
    state: 'evaluated',
    verdict: { applicability: 'stale', decision: 'supported' },
  };
  data.requirements[0].disposition = 'satisfied';
  const state = resultReviewState(data);
  assert.equal(state.next, 'execution-active');
  assert.equal(state.assessment, 'stale');
  assert.equal(state.current, false);
  assert.equal(state.conditions.supported, 0);
});

test('an explicitly separate execution can be inspected without implying association with selected AI work', () => {
  for (const reference of [
    { id: '44444444-4444-4444-8444-444444444444', digest: workDigest },
    { id: workId, digest: 'b'.repeat(64) },
    undefined,
  ]) {
    const data = selectWork(result('running'), reference);
    // undefined explicitly means this check has no work reference.
    data.execution.request.input.work = reference;
    const state = resultReviewState(data);
    assert.equal(state.next, 'execution-active');
    assert.equal(state.executionWorkRelation, 'separate');
  }
});

test('missing binding or execution metadata does not infer work association', () => {
  for (const change of [
    (data) => (data.workSelection = null),
    (data) => (data.workSelection.id = '44444444-4444-4444-8444-444444444444'),
    (data) => (data.execution = null),
  ]) {
    const data = selectWork(result('unknown'));
    change(data);
    assert.equal(resultReviewState(data).executionWorkRelation, 'unavailable');
  }
  assert.equal(resultReviewState(result('running')).executionWorkRelation, 'not-selected');
});

test('selected check state takes priority over AI work status while explicit pending input remains actionable', () => {
  const data = selectWork(result('running'));
  data.work.state = 'unknown';
  assert.equal(resultReviewState(data).next, 'execution-active');
  data.work.connected = true;
  assert.equal(resultReviewState(data).next, 'execution-active');
  data.execution.state = 'unknown';
  assert.equal(resultReviewState(data).next, 'execution-unknown');
  data.work.pending.push({ id: 'input' });
  assert.equal(resultReviewState(data).next, 'work-input');
});

test('unselected, missing and terminal operations are not described as active or silently rerun', () => {
  const data = result('running');
  data.selection.execution = null;
  assert.equal(resultReviewState(data).next, 'unavailable');
  assert.equal(resultReviewState(data).executionWorkRelation, 'not-selected');
  for (const execution of [null, { state: 'finished' }, { state: 'not-started' }]) {
    assert.equal(resultReviewState(result('running', { execution })).next, 'unavailable');
  }
});

function recoveredWork(state = 'completed', originalResult = null) {
  const session = '33333333-3333-4333-8333-333333333333';
  const work = {
    request: { taskId: 'change', input: { id: workId, session }, cwd: '/fixture/project' },
    requestDigest: 'b'.repeat(64),
    result: originalResult,
    state,
    turn: 'original-turn',
    connected: false,
    pending: [],
    continuationIssue: null,
    outputIssue: null,
    nativeRecoveryIssue: null,
    continuationBasis: { id: workId, digest: 'c'.repeat(64) },
  };
  work.nativeRecovery = {
    version: 1,
    id: workId,
    taskId: 'change',
    requestDigest: work.requestDigest,
    ackDigest: 'd'.repeat(64),
    resultDigest: originalResult ? 'e'.repeat(64) : null,
    threadId: session,
    turnId: work.turn,
    cwd: work.request.cwd,
    state,
    errorPresent: state === 'failed',
    observedAt: '2026-10-30T08:00:00Z',
  };
  return work;
}

test('a verified native recovery supports explicit continuation without rewriting the original result', () => {
  for (const state of ['completed', 'failed', 'interrupted']) {
    for (const original of [null, { id: workId, state: 'unknown' }]) {
      const data = result(null);
      data.selection.work = workId;
      data.selection.execution = null;
      data.work = recoveredWork(state, original);
      const before = structuredClone(data);
      assert.deepEqual(resultContinuationState(data), {
        kind: 'previous',
        previous: data.work.continuationBasis,
      });
      assert.deepEqual(data, before);
      const review = resultReviewState(data);
      assert.equal(review.current, false);
      assert.equal(review.conditions.supported, 0);
      assert.equal(review.assessment, 'unavailable');
    }
  }
});

test('recovery continuation rejects changed identities, conflicts and incomplete current work', () => {
  for (const mutate of [
    (work) => {
      work.nativeRecovery.id = executionId;
    },
    (work) => {
      work.nativeRecovery.taskId = 'other-task';
    },
    (work) => {
      work.nativeRecovery.threadId = executionId;
    },
    (work) => {
      work.nativeRecovery.requestDigest = 'e'.repeat(64);
    },
    (work) => {
      work.nativeRecovery.ackDigest = '';
    },
    (work) => {
      work.nativeRecovery.turnId = 'another-turn';
    },
    (work) => {
      work.nativeRecovery.cwd = '/other';
    },
    (work) => {
      work.nativeRecovery.state = 'failed';
    },
    (work) => {
      work.nativeRecovery.errorPresent = true;
    },
    (work) => {
      work.nativeRecoveryIssue = 'conflicting retained observation';
    },
    (work) => {
      work.result = { id: workId, state: 'failed' };
    },
    (work) => {
      work.connected = true;
    },
    (work) => {
      work.pending = [{ id: 'question' }];
    },
    (work) => {
      work.outputIssue = 'damaged output';
    },
    (work) => {
      work.continuationIssue = 'changed original instruction';
    },
    (work) => {
      work.previousOperation = { issue: 'changed predecessor' };
    },
    (work) => {
      work.continuationBasis = null;
    },
  ]) {
    const work = recoveredWork();
    mutate(work);
    assert.deepEqual(resultContinuationState({ selection: { work: workId }, work }), {
      kind: 'inspect',
      id: workId,
    });
  }
});
