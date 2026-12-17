import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { rm } from 'node:fs/promises';
import { addFeedback, updateFeedback } from '../dist/feedback.js';
import { fixture } from './helpers.mjs';
import {
  feedbackReportAcknowledgement,
  feedbackUpdateAcknowledgement,
  feedbackUpdateRecovery,
} from '../dist/review-feedback-update-state.js';

const pendingReport = () => ({
  taskId: 'change',
  id: 'reported-issue',
  input: {
    id: 'reported-issue',
    title: 'Request failed',
    reportedAt: '2026-10-20T10:00:00.000Z',
    reporter: 'Reviewer',
    target: { identity: 'Preview', revision: 'candidate-1' },
    observedTaskDigest: 'a'.repeat(64),
    expected: 'The request succeeds',
    actual: 'An error is shown',
    steps: ['Open the preview', 'Submit the form'],
    references: [{ kind: 'observation', id: 'observed-behavior', sha256: 'b'.repeat(64) }],
  },
});
const reportAck = (pending = pendingReport()) => ({
  taskId: pending.taskId,
  id: pending.id,
  sequence: 1,
  alreadyRecorded: false,
  path: `.clinx/feedback/${pending.taskId}/${pending.id}/00000001.json`,
  record: {
    taskId: pending.taskId,
    id: pending.id,
    sequence: 1,
    previousDigest: null,
    event: { kind: 'report', report: structuredClone(pending.input) },
  },
});

test('fresh report acknowledgement requires the exact original report event', () => {
  const p = pendingReport();
  const ack = reportAck(p);
  assert.deepEqual(feedbackReportAcknowledgement(ack, p), { kind: 'confirmed', sequence: 1 });
  for (const change of [
    (v) => delete v.record,
    (v) => delete v.alreadyRecorded,
    (v) => (v.taskId = 'other-task'),
    (v) => (v.id = 'other-report'),
    (v) => (v.sequence = 2),
    (v) => (v.path = '.clinx/feedback/change/other-report/00000001.json'),
    (v) => (v.record.taskId = 'other-task'),
    (v) => (v.record.id = 'other-report'),
    (v) => (v.record.sequence = 2),
    (v) => (v.record.previousDigest = 'b'.repeat(64)),
    (v) => (v.record.event.kind = 'update'),
    (v) => (v.record.event.report.actual = 'A different issue'),
    (v) => v.record.event.report.steps.reverse(),
    (v) => (v.record.event.report.references[0].sha256 = 'c'.repeat(64)),
  ]) {
    const value = structuredClone(ack);
    change(value);
    assert.deepEqual(feedbackReportAcknowledgement(value, p), { kind: 'unknown' });
  }
});

test('idempotent report acknowledgement permits the current sequence but no contradictions', () => {
  const p = pendingReport();
  const { record: _record, ...ack } = reportAck(p);
  ack.alreadyRecorded = true;
  for (const sequence of [1, 2, 256])
    assert.deepEqual(feedbackReportAcknowledgement({ ...ack, sequence }, p), {
      kind: 'confirmed',
      sequence,
    });
  for (const value of [
    null,
    [],
    {},
    { ...ack, sequence: 0 },
    { ...ack, sequence: 1.5 },
    { ...ack, sequence: 257 },
    { ...ack, sequence: '1' },
    { ...ack, alreadyRecorded: 'true' },
    { ...ack, alreadyRecorded: false },
    { ...ack, taskId: 'other-task' },
    { ...ack, id: 'other-report' },
    { ...ack, path: undefined },
    { ...ack, record: null },
    { ...ack, record: { ..._record, sequence: 2 } },
    { ...ack, record: { ..._record, event: { kind: 'update', update: {} } } },
  ])
    assert.deepEqual(feedbackReportAcknowledgement(value, p), { kind: 'unknown' });
});

test('report acknowledgement is independently embeddable, exact and does not mutate its input', () => {
  const p = pendingReport();
  const ack = reportAck(p);
  ack.record.event.report = Object.fromEntries(Object.entries(p.input).reverse());
  const before = structuredClone({ p, ack });
  const context = vm.createContext({ p, ack });
  const result = vm.runInContext(`(${feedbackReportAcknowledgement.toString()})(ack,p)`, context);
  assert.equal(result.kind, 'confirmed');
  assert.deepEqual({ p, ack }, before);
  for (const input of [
    null,
    {},
    { ...p, taskId: '../change' },
    { ...p, id: '../reported-issue' },
    { ...p, input: undefined },
    { ...p, input: { ...p.input, id: 'other-report' } },
  ])
    assert.deepEqual(feedbackReportAcknowledgement(ack, input), { kind: 'unknown' });
  const circular = structuredClone(ack);
  circular.record.event.report.self = circular;
  assert.equal(feedbackReportAcknowledgement(circular, p).kind, 'unknown');
});

test('actual report saves and identical retries acknowledge the original report after later updates', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const p = pendingReport();
  p.input.references = [];
  const saved = await addFeedback(root, p.taskId, p.input);
  assert.deepEqual(feedbackReportAcknowledgement(saved, p), { kind: 'confirmed', sequence: 1 });
  await updateFeedback(root, p.taskId, p.id, {
    expectedSequence: 1,
    state: 'investigating',
    actor: 'Reviewer',
    summary: 'Reproduced the request failure',
    next: 'Inspect the request handler',
    references: [],
  });
  const repeated = await addFeedback(root, p.taskId, p.input);
  assert.equal(repeated.alreadyRecorded, true);
  assert.equal('record' in repeated, false);
  assert.deepEqual(feedbackReportAcknowledgement(repeated, p), {
    kind: 'confirmed',
    sequence: 2,
  });
  await assert.rejects(
    addFeedback(root, p.taskId, { ...p.input, actual: 'A different issue' }),
    /already exists with different report content/,
  );
});

const pending = () => ({
  taskId: 'change',
  id: 'reported-issue',
  input: {
    expectedSequence: 1,
    state: 'investigating',
    actor: 'Reviewer',
    summary: 'Reproduced on the recorded target',
    next: 'Inspect the failed request',
    references: [{ kind: 'observation', id: 'observed-behavior', sha256: 'a'.repeat(64) }],
  },
});

// These are the response projections of an already checked server history.
// The client classifies recovery; it does not independently verify hash chains.
function history(updates = []) {
  const p = pending();
  const report = { id: p.id, title: 'Request failed' };
  const events = [
    {
      taskId: p.taskId,
      id: p.id,
      sequence: 1,
      previousDigest: null,
      event: { kind: 'report', report },
    },
    ...updates.map((update, index) => ({
      taskId: p.taskId,
      id: p.id,
      sequence: index + 2,
      previousDigest: 'b'.repeat(64),
      event: { kind: 'update', update },
    })),
  ];
  return {
    taskId: p.taskId,
    id: p.id,
    report,
    integrity: 'consistent',
    events,
    latest: events.at(-1),
    recordedState: updates.at(-1)?.state ?? 'open',
  };
}

test('only the expected task, feedback and next sequence acknowledge an update', () => {
  const p = pending();
  const ack = { taskId: p.taskId, id: p.id, sequence: 2 };
  assert.deepEqual(feedbackUpdateAcknowledgement(ack, p), { kind: 'confirmed', sequence: 2 });
  for (const value of [
    null,
    [],
    {},
    { ...ack, taskId: 'other-task' },
    { ...ack, taskId: undefined },
    { ...ack, id: 'other-report' },
    { ...ack, sequence: 1 },
    { ...ack, sequence: 3 },
    { ...ack, sequence: '2' },
  ])
    assert.deepEqual(feedbackUpdateAcknowledgement(value, p), { kind: 'unknown' });
  for (const expectedSequence of [0, 1.5, 256, undefined])
    assert.deepEqual(
      feedbackUpdateAcknowledgement(ack, { ...p, input: { ...p.input, expectedSequence } }),
      { kind: 'unknown' },
    );
});

test('an optional published event cannot contradict the acknowledged update', () => {
  const p = pending();
  const record = history([p.input]).latest;
  const ack = { taskId: p.taskId, id: p.id, sequence: 2, record };
  assert.equal(feedbackUpdateAcknowledgement(ack, p).kind, 'confirmed');
  for (const change of [
    (r) => (r.taskId = 'other-task'),
    (r) => (r.sequence = 3),
    (r) => (r.event.kind = 'report'),
    (r) => (r.event.update.summary = 'Different update'),
  ]) {
    const value = structuredClone(ack);
    change(value.record);
    assert.equal(feedbackUpdateAcknowledgement(value, p).kind, 'unknown');
  }
});

test('matching immediate update confirms recording even after later events', () => {
  const p = pending();
  assert.deepEqual(feedbackUpdateRecovery(history([p.input]), p), {
    kind: 'recorded',
    sequence: 2,
    latestSequence: 2,
  });
  const later = { ...p.input, expectedSequence: 2, state: 'dismissed', next: null };
  assert.deepEqual(feedbackUpdateRecovery(history([p.input, later]), p), {
    kind: 'recorded',
    sequence: 2,
    latestSequence: 3,
  });
});

test('unchanged complete history means not observed, never proof no request remains in flight', () => {
  assert.deepEqual(feedbackUpdateRecovery(history(), pending()), {
    kind: 'not-observed',
    sequence: 1,
  });
  const p = pending();
  p.input.expectedSequence = 2;
  assert.deepEqual(feedbackUpdateRecovery(history(), p), { kind: 'unknown' });
});

test('only the immediately following sequence can confirm the pending update', () => {
  const p = pending();
  const other = { ...p.input, actor: 'Other reviewer' };
  assert.deepEqual(feedbackUpdateRecovery(history([other]), p), {
    kind: 'conflict',
    sequence: 2,
  });
  assert.deepEqual(
    feedbackUpdateRecovery(history([other, { ...p.input, expectedSequence: 2 }]), p),
    { kind: 'conflict', sequence: 3 },
  );
});

test('canonical object order is ignored but text, reference bytes and array order remain exact', () => {
  const p = pending();
  p.input.references.push({ kind: 'receipt', path: 'receipt.json', sha256: 'c'.repeat(64) });
  const reordered = Object.fromEntries(Object.entries(p.input).reverse());
  reordered.references = reordered.references.map((ref) =>
    Object.fromEntries(Object.entries(ref).reverse()),
  );
  assert.equal(feedbackUpdateRecovery(history([reordered]), p).kind, 'recorded');
  for (const change of [
    (input) => (input.summary += ' '),
    (input) => (input.references[0].sha256 = 'd'.repeat(64)),
    (input) => input.references.reverse(),
    (input) => (input.next = null),
  ]) {
    const input = structuredClone(p.input);
    change(input);
    assert.equal(feedbackUpdateRecovery(history([input]), p).kind, 'conflict');
  }
});

test('incomplete, mismatched or unchecked histories are unknown rather than confirmation', () => {
  const p = pending();
  for (const change of [
    (h) => (h.taskId = 'other-task'),
    (h) => (h.id = 'other-report'),
    (h) => (h.report = { ...h.report, id: 'other-report' }),
    (h) => (h.integrity = 'not-checked'),
    (h) => (h.events = []),
    (h) => h.events.shift(),
    (h) => (h.events[1].taskId = 'other-task'),
    (h) => (h.events[1].sequence = 3),
    (h) => (h.events[1].event.update.expectedSequence = 2),
    (h) => (h.events[1].previousDigest = null),
    (h) => (h.latest = { ...h.latest, sequence: 3 }),
    (h) => (h.recordedState = 'resolved'),
  ]) {
    const value = history([structuredClone(p.input)]);
    change(value);
    assert.deepEqual(feedbackUpdateRecovery(value, p), { kind: 'unknown' });
  }
  for (const value of [null, {}, [], { records: [] }])
    assert.equal(feedbackUpdateRecovery(value, p).kind, 'unknown');
});

test('both classifiers embed independently and neither rewrites pending inputs or histories', () => {
  const p = pending(),
    value = history([p.input]),
    before = structuredClone({ p, value });
  const context = vm.createContext({ p, value });
  const result = vm.runInContext(`(${feedbackUpdateRecovery.toString()})(value,p)`, context);
  assert.equal(result.kind, 'recorded');
  context.ack = { taskId: p.taskId, id: p.id, sequence: 2 };
  const ack = vm.runInContext(`(${feedbackUpdateAcknowledgement.toString()})(ack,p)`, context);
  assert.equal(ack.kind, 'confirmed');
  assert.deepEqual({ p, value }, before);
});
