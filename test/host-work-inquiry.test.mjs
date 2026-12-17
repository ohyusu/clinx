import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withInvestigationDelegation, withRequirementInquiry } from '../dist/host-work.js';
import { inquiryFixture, waitFor, barrier, call } from './requirement-inquiry-fixture.mjs';
import { json } from './helpers.mjs';

const ids = Array.from(
  { length: 6 },
  (_, index) => `${index + 1}1111111-1111-4111-8111-111111111111`,
);
const hash = (value) => value.repeat(64);
function parent(extra = {}) {
  return {
    kind: 'requirement-inquiry',
    id: ids[0],
    taskId: 'change',
    inputDigest: hash('a'),
    expectedPreviewDigest: hash('b'),
    initialOperation: ids[1],
    preludeOperations: [
      { id: ids[1], stage: 'requirement', requestDigest: hash('c') },
      { id: ids[2], stage: 'investigate', requestDigest: hash('d') },
    ],
    state: 'delegated',
    ownerPresent: true,
    advancing: true,
    currentOperation: { id: ids[4], stage: 'plan', requestReady: true, state: 'unknown' },
    requirement: { operation: ids[1], proposalDigest: hash('e') },
    investigation: { id: ids[5], digest: hash('e') },
    latestReport: { operation: ids[2], reportDigest: hash('f') },
    delegation: {
      id: ids[3],
      requestDigest: hash('f'),
      origin: { operation: ids[2], reportDigest: hash('f') },
    },
    budget: {
      nativeTurnsUsed: 3,
      nativeTurnsLimit: 6,
      reads: 0,
      bytes: 0,
      expiresAt: '2026-10-21T12:00:00.000Z',
    },
    message: 'Original bounded investigation',
    issue: null,
    ...extra,
  };
}
function child() {
  const value = parent();
  return {
    kind: 'investigation-delegation-summary',
    taskId: 'change',
    state: 'planning',
    scope: 'current-owner',
    ownerPresent: true,
    advancing: true,
    delegation: ids[3],
    requestDigest: hash('f'),
    origin: value.delegation.origin,
    operations: [
      {
        id: ids[4],
        requestDigest: hash('e'),
        stage: 'plan',
        predecessor: value.delegation.origin,
        readiness: { request: 'available' },
      },
    ],
  };
}
function index() {
  return {
    records: [ids[1], ids[2], ids[4], ids[5]].map((id, offset) => ({
      id,
      kind: 'browser',
      requestDigest: hash(['c', 'd', 'e', 'e'][offset]),
      session: ids[0],
      instructionPreview: 'The same text does not prove membership',
      state: 'unknown',
      connected: false,
      pendingRequests: 0,
      observation: 'recorded',
    })),
    issues: [],
    truncated: false,
  };
}
function project(data, inquiry = parent(), issue = null) {
  return withRequirementInquiry(data, 'change', {
    requirementInquiry: inquiry,
    requirementInquiryIssue: issue,
  });
}

test('an inquiry groups only exact prelude and child request membership without upgrading native state', () => {
  const data = index(),
    inquiry = parent();
  withInvestigationDelegation(data, 'change', child());
  project(data, inquiry);
  assert.equal(data.requirementInquiry, inquiry);
  assert.equal(data.requirementInquiryIssue, null);
  assert.deepEqual(
    data.records.map((record) => record.inquiry?.stage),
    ['requirement', 'investigate', 'plan', undefined],
  );
  assert.ok(
    data.records
      .slice(0, 3)
      .every(
        (record) =>
          record.inquiry.id === inquiry.id && record.inquiry.inputDigest === inquiry.inputDigest,
      ),
  );
  assert.ok(
    data.records.every(
      (record) =>
        record.state === 'unknown' && record.observation === 'recorded' && !record.connected,
    ),
  );
});

test('changed requests, terminal records and missing prelude proofs remain separate work records', () => {
  const data = index();
  data.records[0].requestDigest = hash('f');
  data.records[1].kind = 'terminal';
  project(data);
  assert.ok(data.records.every((record) => !record.inquiry));
  assert.equal(data.issues.length, 1);
  const legacy = parent();
  delete legacy.preludeOperations;
  project(index(), legacy);
  const reserved = parent({
    preludeOperations: [],
    currentOperation: {
      id: ids[1],
      stage: 'requirement',
      requestReady: false,
      state: null,
    },
  });
  const pending = project(index(), reserved);
  assert.equal(pending.requirementInquiry.currentOperation.requestReady, false);
  assert.ok(pending.records.every((record) => !record.inquiry));
});

test('parent membership cannot borrow a child with another exact identity or changed native request', () => {
  for (const change of ['id', 'digest', 'origin', 'request']) {
    const data = index(),
      inquiry = parent();
    withInvestigationDelegation(data, 'change', child());
    if (change === 'id') inquiry.delegation.id = ids[5];
    if (change === 'digest') inquiry.delegation.requestDigest = hash('a');
    if (change === 'origin') inquiry.delegation.origin.reportDigest = hash('b');
    if (change === 'request') data.records[2].requestDigest = hash('a');
    project(data, inquiry);
    assert.equal(data.records[2].inquiry, undefined, change);
    assert.ok(data.records[0].inquiry, 'independently verified prelude remains bound');
  }
});

test('unavailable or ambiguous inquiry summaries clear grouping without merging historical candidates', () => {
  const data = project(index());
  project(data, null, 'Multiple saved inquiries exist; choose an exact saved inquiry.');
  assert.equal(data.requirementInquiry, null);
  assert.ok(data.records.every((record) => !record.inquiry));
  assert.match(data.requirementInquiryIssue, /Multiple/);
  project(data, parent(), 'The saved inquiry is unavailable.');
  assert.ok(data.records.every((record) => !record.inquiry));
  assert.throws(() => project(index(), parent({ taskId: 'other' })), /another task/);
  const invalid = project(
    index(),
    parent({ preludeOperations: [parent().preludeOperations[0], parent().preludeOperations[0]] }),
  );
  assert.ok(invalid.records.every((record) => !record.inquiry));
  assert.equal(invalid.issues.length, 1);
});

test('the parent lifecycle, readiness and report reference pass through without claim promotion', () => {
  for (const state of [
    'understanding',
    'investigating',
    'delegated',
    'waiting',
    'completed',
    'stopped',
    'unknown',
    'failed',
  ]) {
    const inquiry = parent({
      state,
      ownerPresent: state !== 'unknown',
      advancing: ['understanding', 'investigating', 'delegated', 'waiting'].includes(state),
    });
    const data = project(index(), inquiry);
    assert.equal(data.requirementInquiry, inquiry);
    assert.deepEqual(data.requirementInquiry.latestReport, inquiry.latestReport);
    assert.equal(data.records[0].state, 'unknown');
  }
});

async function beginReview(s) {
  const review = await s.openReview();
  const preview = await call(review, '/api/host-turns/preview', {
    session: s.session,
    locale: 'en',
    purpose: 'requirement',
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const input = {
    version: 1,
    kind: 'clinx-requirement-inquiry',
    id: randomUUID(),
    expectedPreview: preview.data.input,
  };
  const started = await call(review, '/api/requirement-inquiries', input);
  assert.equal(started.status, 202, JSON.stringify(started.data));
  return { review, input };
}

test(
  'host-work exposes the same bounded inquiry through prelude, completed child and another read-only owner',
  { timeout: 30000 },
  async (t) => {
    const hold = barrier();
    t.after(() => hold.release());
    const s = await inquiryFixture(t, {
      beforeFinal: async ({ stage }) => {
        if (stage === 'requirement') await hold.promise;
      },
    });
    const { review, input } = await beginReview(s);
    await waitFor(() => s.state.starts === 1);
    const calls = s.calls.length;
    const active = await call(review, '/api/host-work');
    assert.equal(active.status, 200);
    assert.equal(active.data.requirementInquiry.id, input.id);
    assert.equal(active.data.requirementInquiry.state, 'understanding');
    assert.equal(active.data.requirementInquiry.currentOperation.requestReady, true);
    assert.equal(
      active.data.records.find((record) => record.id === input.expectedPreview.id).inquiry.stage,
      'requirement',
    );
    assert.equal(s.calls.length, calls, 'history reading submits no native request');
    const other = await s.openReview();
    const archived = await call(other, '/api/host-work');
    assert.equal(archived.data.requirementInquiry.id, input.id);
    assert.equal(archived.data.requirementInquiry.state, 'unknown');
    assert.equal(archived.data.requirementInquiry.ownerPresent, false);
    assert.equal(archived.data.requirementInquiry.advancing, false);
    assert.equal(s.calls.length, calls);
    hold.release();
    const complete = await s.terminal(review.owner, input.id);
    assert.equal(complete.state, 'completed', JSON.stringify(complete));
    const finalCalls = s.calls.length;
    for (const reader of [review, other]) {
      const work = await call(reader, '/api/host-work');
      const turns = await call(reader, '/api/host-turns');
      assert.equal(work.status, 200);
      assert.equal(work.data.requirementInquiry.state, 'completed');
      assert.deepEqual(work.data.requirementInquiry.latestReport, complete.latestReport);
      assert.deepEqual(work.data.requirementInquiry, turns.data.requirementInquiry);
      assert.equal(work.data.requirementInquiry.budget.nativeTurnsUsed, 5);
      assert.equal(work.data.records.filter((record) => record.inquiry?.id === input.id).length, 5);
      assert.equal(work.data.requirementInquiry.preludeOperations.length, 2);
    }
    assert.equal(
      s.calls.length,
      finalCalls,
      'reloading history does not resume or replay native work',
    );
  },
);

test(
  'host-work keeps a waiting native permission request attached to the exact parent',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t, { pendingStage: 'requirement' });
    const { review, input } = await beginReview(s);
    await waitFor(
      async () => (await review.owner.inquiries.inspect('change', input.id)).state === 'waiting',
    );
    const data = (await call(review, '/api/host-work')).data;
    assert.equal(data.requirementInquiry.state, 'waiting');
    assert.equal(data.requirementInquiry.currentOperation.requestReady, true);
    const record = data.records.find(
      (record) => record.id === data.requirementInquiry.currentOperation.id,
    );
    assert.equal(record.pendingRequests, 1);
    assert.equal(record.inquiry.id, input.id);
    assert.equal(s.state.starts, 1);
  },
);

test(
  'two unowned inquiry archives are not combined into a current history summary',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t, { emptyQuestions: true });
    const { review, input } = await beginReview(s);
    await s.terminal(review.owner, input.id);
    const path = join(s.root, '.clinx/requirement-inquiries/change');
    const request = JSON.parse(await readFile(join(path, input.id, 'request.json'), 'utf8'));
    const second = randomUUID();
    await json(join(path, second, 'request.json'), {
      ...request,
      input: { ...request.input, id: second },
    });
    assert.equal((await readdir(path)).length, 2);
    const other = await s.openReview(),
      calls = s.calls.length;
    const data = (await call(other, '/api/host-work')).data;
    assert.equal(data.requirementInquiry, null);
    assert.match(data.requirementInquiryIssue, /Multiple saved inquiries/);
    assert.ok(data.records.every((record) => !record.inquiry));
    assert.equal(s.calls.length, calls);
  },
);

test(
  'a missing inquiry result keeps the original work visible without claimed membership',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t, { emptyQuestions: true });
    const { review, input } = await beginReview(s);
    await s.terminal(review.owner, input.id);
    await rm(
      join(
        s.root,
        '.clinx/browser-host-operations/change',
        input.expectedPreview.id,
        'output.json',
      ),
    );
    const other = await s.openReview(),
      calls = s.calls.length;
    const data = (await call(other, '/api/host-work')).data;
    assert.equal(data.requirementInquiry, null);
    assert.ok(data.requirementInquiryIssue);
    const retained = data.records.find((record) => record.id === input.expectedPreview.id);
    assert.ok(retained, 'unverified grouping must not hide the original metadata record');
    assert.equal(retained.inquiry, undefined);
    assert.equal(retained.observation, 'recorded');
    assert.equal(retained.connected, false);
    assert.equal(s.calls.length, calls);
  },
);
