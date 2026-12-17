import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { delivery } from '../dist/delivery.js';
import { reviewOverview } from '../dist/review-overview.js';
import { taskBrowserHtml } from '../dist/review-tasks.js';
import { startReview } from '../dist/review.js';
import { productOverviewHtml } from '../dist/review-home-ui.js';
import { addFeedback, updateFeedback } from '../dist/feedback.js';
import { addEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
const readonly = { taskWrites: false, checks: false, attachments: false, feedback: false };
async function view(root, options = {}) {
  return reviewOverview((await delivery(root, 'change', options)).delivery, readonly);
}
test('overview distinguishes an unplanned requirement from an unselected receipt without inventing progress', async () => {
  const root = await fixture();
  let summary = await view(root);
  assert.equal(summary.receiptState, 'not-selected');
  assert.equal(summary.decision, null);
  assert.equal(summary.plan.notAssessed, 1);
  assert.equal(summary.plan.satisfied, 0);
  const { claims, defaultClaim, obligations, ...task } = contract();
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  summary = await view(root);
  assert.equal(summary.selectedClaim, null);
  assert.equal(summary.plan.claims, 0);
  assert.equal(summary.plan.conditions, 0);
  assert.equal(summary.scenarios.declared, 0);
  assert.equal(summary.decision, null);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});
test('overview preserves selected-claim scope and stale or unreadable evidence', async () => {
  const root = await fixture(),
    task = contract();
  task.claims.push('consumer');
  task.obligations.push({
    id: 'browser',
    description: 'Actual consumer',
    claims: ['consumer'],
    external: 'Observe actual target',
  });
  task.scenarios = [
    {
      id: 'journey',
      title: 'Consumer path',
      surfaces: ['web', 'service', 'dynamic-client', 'ios', 'android'],
      entry: 'Declared target',
      preconditions: [],
      steps: ['Observe'],
      expected: ['Declared behavior'],
      recovery: 'Owned cleanup',
      target: {
        identity: 'fixture-web',
        revision: 'build-1',
        environment: 'isolated-browser',
        dataIdentity: 'fixture-data',
      },
      obligations: [],
    },
  ];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const first = await view(root, { receipt: run.out.receipt });
  assert.equal(first.decision, 'supported');
  assert.equal(first.applicability, 'current');
  assert.deepEqual(first.otherClaims, ['consumer']);
  assert.equal(first.plan.conditions, 2);
  assert.equal(first.plan.selected, 1);
  assert.equal(first.plan.satisfied, 1);
  assert.equal(first.scenarios.declared, 1);
  assert.equal(first.scenarios.unmapped, 1);
  assert.equal(first.scenarios.targeted, 1);
  assert.equal(first.scenarios.targetGaps, 0);
  assert.deepEqual(first.scenarios.surfaces, {
    web: 1,
    service: 1,
    'dynamic-client': 1,
    ios: 1,
    android: 1,
  });
  const consumer = await view(root, { receipt: run.out.receipt, claim: 'consumer' });
  assert.notEqual(consumer.decision, 'supported');
  assert.equal(consumer.plan.satisfied, 0);
  await put(join(root, 'src/input.txt'), 'Changed source');
  const stale = await view(root, { receipt: run.out.receipt });
  assert.equal(stale.applicability, 'stale');
  assert.notEqual(stale.decision, 'supported');
  const missing = await view(root, { receipt: '.clinx/runs/missing/receipt.json' });
  assert.equal(missing.receiptState, 'unreadable');
  assert.equal(missing.decision, null);
  assert.equal(missing.plan.notAssessed, 1);
});
test('index assertions and recorded feedback states do not become assessed acceptance', async () => {
  const root = await fixture();
  await put(join(root, 'observation.log'), 'Actual local test attachment');
  await addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00Z',
    observer: 'Fixture',
    method: 'manual',
    target: { identity: 'fixture', revision: 'v1' },
    outcome: 'fail',
    summary: 'Observer saw a failure',
    artifacts: [{ path: 'observation.log', description: 'Local log' }],
  });
  const id = randomUUID();
  await addFeedback(root, 'change', {
    id,
    title: 'Consumer issue',
    reporter: 'Fixture',
    reportedAt: '2026-01-01T00:00:00Z',
    target: { identity: 'fixture', revision: 'v1' },
    expected: 'Expected',
    actual: 'Failed',
    steps: ['Observe'],
    references: [],
  });
  let summary = await view(root);
  assert.equal(summary.observations.failedAssertions, 1);
  assert.equal(summary.feedback.recordedActive, 1);
  assert.equal(summary.decision, null);
  assert.equal(summary.plan.satisfied, 0);
  await updateFeedback(root, 'change', id, {
    expectedSequence: 1,
    state: 'dismissed',
    actor: 'Fixture reviewer',
    summary: 'Synthetic control dismissed explicitly',
    references: [],
  });
  summary = await view(root);
  assert.equal(summary.feedback.listed, 1);
  assert.equal(summary.feedback.recordedActive, 0);
  assert.equal(summary.decision, null);
});
test('suggestions preserve changes, active feedback and incomplete indexes without forcing old resolved reports', async () => {
  const root = await fixture(),
    snapshot = (await delivery(root, 'change')).delivery;
  snapshot.changes = [];
  let summary = reviewOverview(snapshot, readonly);
  assert.equal(summary.suggested, 'selection');
  snapshot.feedback.truncated = true;
  summary = reviewOverview(snapshot, readonly);
  assert.equal(summary.suggested, 'feedback');
  assert.equal(summary.feedback.truncated, true);
  assert.equal(summary.feedback.listed, 0);
  snapshot.changes = ['Current context changed'];
  summary = reviewOverview(snapshot, readonly);
  assert.equal(summary.suggested, 'changes');
  assert.deepEqual(summary.changes, snapshot.changes);
  snapshot.changes = [];
  snapshot.feedback.truncated = false;
  snapshot.task.claims = undefined;
  assert.equal(reviewOverview(snapshot, readonly).suggested, 'plan');
  snapshot.task.claims = ['local'];
  snapshot.receipt.state = 'unreadable';
  assert.equal(reviewOverview(snapshot, readonly).suggested, 'assessment');
});
test('the authenticated overview uses the same selected snapshot and accurate independent session capabilities', async (t) => {
  const root = await fixture(),
    server = await startReview(root, 'change', { allowTaskWrites: true, allowAttachments: true });
  t.after(() => server.stop());
  const bytes = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const response = await fetch(server.origin + '/api/delivery', { headers });
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.deepEqual(value.overview.capabilities, {
    workItems: true,
    hostTurns: false,
    taskWrites: true,
    attachments: true,
    checks: false,
    feedback: false,
  });
  assert.equal(value.overview.selectedClaim, value.delivery.claim);
  assert.equal(value.overview.plan.selected, value.delivery.obligations.length);
  assert.equal(value.overview.decision, null);
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), bytes);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('workspace session summary includes independently enabled attachment and setup capabilities', () => {
  const html = taskBrowserHtml('en', false, false, false, {
    allowAttachments: true,
    allowCheckWrites: true,
    allowWorkspaceSetup: true,
  });
  assert.match(
    html,
    /Enabled in this session: observation capture · check definition edits · first-time workspace setup/,
  );
  assert.doesNotMatch(html, /Read-only workspace browsing/);
});

// Reading the saved situation must not turn into a data-entry workflow.
test('the saved blocker view places recorded blockers and next step before optional editing and contains no input controls', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = productOverviewHtml(locale);
    const handoff = html.slice(
      html.indexOf('<details id="home-handoff"'),
      html.indexOf('<section id="home-problems"'),
    );
    assert.ok(
      handoff.indexOf('id="home-handoff-blockers"') < handoff.indexOf('id="home-handoff-next"'),
    );
    assert.ok(
      handoff.indexOf('id="home-handoff-next"') < handoff.indexOf('id="home-handoff-summary"'),
    );
    assert.match(handoff, /id="home-handoff-continue"/);
    assert.match(handoff, /id="home-handoff-update" type="button" hidden/);
    assert.doesNotMatch(handoff, /<(?:input|textarea|select|form)\b/);
    assert.equal((html.match(/id="home-handoff"/g) || []).length, 1);
  }
});
