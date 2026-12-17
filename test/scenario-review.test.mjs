import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fixture, contract, json, put, xml } from './helpers.mjs';
import { addEvidence, listEvidence } from '../dist/evidence.js';
import { addFeedback, updateFeedback, listFeedback } from '../dist/feedback.js';
import { openWorkspace, digestDefinition } from '../dist/workspace.js';
import { previewBoundChecks, reconcile } from '../dist/verify.js';
import { receiptSchema } from '../dist/schema.js';
import { sha256 } from '../dist/files.js';
import {
  prepareScenarioReview,
  saveScenarioReview,
  listScenarioReviews,
} from '../dist/scenario-review.js';

const target = {
  identity: 'Isolated fixture consumer',
  revision: 'fixture-build-2',
  environment: 'Local synthetic instance',
  dataIdentity: 'fixture-data-1',
};
const scene = (id) => ({
  id,
  title: id === 'primary' ? 'Primary consumer retry' : 'Other consumer retry',
  surfaces: ['web'],
  entry: 'Open the isolated fixture',
  preconditions: ['Use the synthetic data set'],
  steps: ['Trigger an error', 'Retry the saved action'],
  expected: ['The action is retained and can be retried'],
  recovery: 'Close the isolated fixture',
  obligations: ['behavior', 'consumer-view'],
  target: { ...target },
});

async function setup() {
  const root = await fixture((config) => {
    config.sources.push({ id: 'service', path: 'service', inputs: ['src'] });
    config.checks[0].command = [
      process.execPath,
      '-e',
      "require('fs').writeFileSync('forbidden-execution.txt','Review must not run commands')",
    ];
  });
  await put(join(root, 'service/src/input.txt'), 'Original service behavior');
  const task = {
    ...contract(),
    claims: ['local', 'consumer'],
    scenarios: [scene('primary'), scene('other')],
    obligations: [
      ...contract().obligations,
      {
        id: 'consumer-view',
        description: 'The actual consumer can retry',
        claims: ['consumer'],
        external: 'Observe the consumer on the stated target',
      },
    ],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await json(join(root, 'clinx/tasks/other-task/contract.json'), { ...task, id: 'other-task' });
  return { root, task };
}

async function observed(
  root,
  { taskId = 'change', scenario = 'primary', outcome = 'pass', observedTarget = target } = {},
) {
  const path = '.clinx/inbox/' + randomUUID() + '.txt';
  await put(join(root, path), 'Original ' + scenario + ' ' + outcome + ' observation bytes');
  const saved = await addEvidence(await openWorkspace(root), taskId, {
    scenario,
    obligations: ['behavior', 'consumer-view'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'Synthetic reviewer',
    method: 'manual',
    target: observedTarget,
    outcome,
    summary: 'Recorded ' + scenario + ' retry ' + outcome,
    limitations: ['Local synthetic behavior only'],
    artifacts: [{ path, description: 'Recorded fixture interaction' }],
  });
  return {
    ...saved,
    reference: { id: saved.record.id, sha256: sha256(await fs.readFile(join(root, saved.path))) },
  };
}

async function preparedFixture() {
  const value = await setup();
  const failed = await observed(value.root, { outcome: 'fail' });
  const passed = await observed(value.root);
  const other = await observed(value.root, { scenario: 'other' });
  return { ...value, failed, passed, other };
}

// Hand-authored historical execution facts, as in review-results tests. Preparing
// or saving a human review must never execute the fixture's sentinel command.
async function savedReceipt(root, outcome = 'pass') {
  const preview = await previewBoundChecks(await openWorkspace(root), 'change', 'local');
  const runId = randomUUID(),
    path = `.clinx/runs/${runId}/receipt.json`;
  const definition = { sources: preview.plan.sources, checks: preview.plan.checks };
  const stdout =
    outcome === 'pass'
      ? xml
      : '<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure>Original failure</failure></testcase></testsuite>';
  await put(join(root, '.clinx/runs', runId, 'unit.stdout'), stdout);
  await put(join(root, '.clinx/runs', runId, 'unit.stderr'), '');
  const receipt = receiptSchema.parse({
    version: 2,
    protocolVersion: 2,
    clinxVersion: 'test-fixture',
    runId,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:01:00.000Z',
    trust: 'local-execution-not-attested',
    definitionDigest: digestDefinition(definition),
    definition,
    taskDigest: preview.taskDigest,
    claim: 'local',
    runtime: { node: 'fixture', platform: 'fixture', arch: 'fixture' },
    sources: preview.sources.map(({ id, digest, files }) => ({
      id,
      before: digest,
      after: digest,
      files,
    })),
    checks: [
      {
        id: 'unit',
        execution: 'completed',
        exitCode: outcome === 'pass' ? 0 : 1,
        signal: null,
        durationMs: 1,
        observation: outcome,
        reason: 'Original archived fixture result',
        outputTruncated: false,
        summary: {
          total: 1,
          passed: outcome === 'pass' ? 1 : 0,
          failed: outcome === 'fail' ? 1 : 0,
          skipped: 0,
        },
        artifacts: [
          { path: 'unit.stdout', sha256: sha256(stdout) },
          { path: 'unit.stderr', sha256: sha256('') },
        ],
      },
    ],
  });
  await json(join(root, path), receipt);
  return { path, sha256: sha256(await fs.readFile(join(root, path))), claim: 'local' };
}

const feedback = (overrides = {}) => ({
  id: 'reported-retry',
  scenario: 'primary',
  title: 'The actual retry remained unavailable',
  reporter: 'Synthetic reviewer',
  reportedAt: '2026-01-01T00:00:00.000Z',
  target: { ...target },
  actual: 'The retry action was missing',
  expected: 'The saved action can be retried',
  steps: ['Open the isolated fixture', 'Retry the action'],
  references: [],
  ...overrides,
});

async function noExecution(root) {
  await assert.rejects(fs.stat(join(root, 'forbidden-execution.txt')), { code: 'ENOENT' });
}

async function reviewInput(f, overrides = {}) {
  const scenario = overrides.scenario ?? 'primary';
  const prepared = await prepareScenarioReview(
    f.root,
    'change',
    scenario,
    overrides.receipt ? { receipt: overrides.receipt } : {},
  );
  return {
    id: randomUUID(),
    scenario,
    expectedBasisDigest: prepared.digest,
    expectedHead: prepared.head,
    decision: 'accepted',
    actor: 'Synthetic reviewer',
    reason: 'Reviewed the repaired consumer behavior and explicitly retained the earlier failure.',
    observations: [f.passed.reference],
    acknowledgedFailures: f.failed ? [f.failed.reference] : [],
    ...overrides,
  };
}
const historyDirectory = (root, scenario = 'primary', taskId = 'change') =>
  join(root, '.clinx/scenario-reviews', taskId, scenario);
async function savedFile(root, id, scenario = 'primary') {
  const names = await fs.readdir(historyDirectory(root, scenario));
  const matches = names.filter((name) => name.endsWith('-' + id + '.json'));
  assert.equal(matches.length, 1);
  return join(historyDirectory(root, scenario), matches[0]);
}

test('preparation inspects exact scenario evidence without writing a review or executing commands', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const prepared = await prepareScenarioReview(f.root, 'change', 'primary');
  assert.equal(prepared.snapshot.taskId, 'change');
  assert.deepEqual(prepared.snapshot.scenario, f.task.scenarios[0]);
  assert.deepEqual(
    prepared.snapshot.observations.map((item) => item.id).sort(),
    [f.failed.record.id, f.passed.record.id].sort(),
  );
  assert.ok(!prepared.snapshot.observations.some((item) => item.id === f.other.record.id));
  assert.deepEqual(prepared.snapshot.acceptedBlockers, []);
  assert.equal(prepared.snapshot.inventory.evidenceComplete, true);
  assert.equal(prepared.snapshot.inventory.feedbackComplete, true);
  assert.equal(prepared.head, null);
  assert.equal(prepared.history.records.length, 0);
  assert.match(prepared.digest, /^[a-f0-9]{64}$/);
  const pass = prepared.snapshot.observations.find((item) => item.id === f.passed.record.id);
  assert.equal(pass.sha256, f.passed.reference.sha256);
  assert.equal(pass.integrity, 'intact');
  assert.equal(pass.localBinding, 'matches');
  assert.equal(pass.targetMatches, true);
  await assert.rejects(fs.stat(historyDirectory(f.root)), { code: 'ENOENT' });
  await noExecution(f.root);
});

test('an accepted human review retains historical failure and cannot change machine verdicts or external obligations', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const receipt = await savedReceipt(f.root);
  const files = [f.failed.path, f.passed.path, receipt.path, 'clinx/tasks/change/contract.json'];
  const before = await Promise.all(files.map((path) => fs.readFile(join(f.root, path))));
  const beforeLocal = await reconcile(await openWorkspace(f.root), 'change', receipt.path, 'local');
  const beforeConsumer = await reconcile(
    await openWorkspace(f.root),
    'change',
    receipt.path,
    'consumer',
  );
  const input = await reviewInput(f, { receipt });
  const saved = await saveScenarioReview(f.root, 'change', input);
  assert.equal(saved.alreadyRecorded, false);
  assert.equal(saved.taskId, 'change');
  assert.equal(saved.id, input.id);
  assert.equal(saved.record.sequence, 1);
  assert.equal(saved.record.trust, 'local-review-not-attested');
  assert.deepEqual(saved.record.input, input);
  assert.equal(
    saved.record.snapshot.observations.find((item) => item.id === f.failed.record.id).outcome,
    'fail',
  );
  const listed = await listScenarioReviews(f.root, 'change', 'primary');
  assert.equal(listed.records.length, 1);
  assert.equal(listed.latest.record.id, input.id);
  assert.equal(listed.current.applicability, 'current');
  assert.deepEqual(
    await reconcile(await openWorkspace(f.root), 'change', receipt.path, 'local'),
    beforeLocal,
  );
  assert.deepEqual(
    await reconcile(await openWorkspace(f.root), 'change', receipt.path, 'consumer'),
    beforeConsumer,
  );
  assert.notEqual(beforeConsumer.decision, 'supported');
  for (let i = 0; i < files.length; i++)
    assert.deepEqual(await fs.readFile(join(f.root, files[i])), before[i]);
  const observedFailure = (await listEvidence(f.root, 'change', f.failed.record.id)).records[0];
  assert.equal(observedFailure.record.observation.outcome, 'fail');
  assert.equal(observedFailure.remoteState, 'not-checked');
  await noExecution(f.root);
});

test('accepted requires an explicitly selected current pass and acknowledgement of every historical scenario failure', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const input = await reviewInput(f);
  for (const change of [
    { observations: [] },
    { observations: [f.failed.reference] },
    { observations: [f.passed.reference, f.failed.reference] },
    { acknowledgedFailures: [] },
    { acknowledgedFailures: [f.passed.reference] },
    { acknowledgedFailures: [f.failed.reference, f.other.reference] },
    { observations: [f.passed.reference, f.passed.reference] },
    { acknowledgedFailures: [f.failed.reference, f.failed.reference] },
  ])
    await assert.rejects(
      saveScenarioReview(f.root, 'change', { ...input, id: randomUUID(), ...change }),
    );
  assert.equal((await listScenarioReviews(f.root, 'change', 'primary')).records.length, 0);
  await saveScenarioReview(f.root, 'change', input);
  assert.equal((await listScenarioReviews(f.root, 'change', 'primary')).records.length, 1);
});

test('shared obligations do not let another scenario or task observation become evidence for this review', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const foreign = await observed(f.root, { taskId: 'other-task' });
  const input = await reviewInput(f);
  await assert.rejects(
    saveScenarioReview(f.root, 'change', { ...input, observations: [f.other.reference] }),
  );
  await assert.rejects(
    saveScenarioReview(f.root, 'change', { ...input, observations: [foreign.reference] }),
  );
  await assert.rejects(saveScenarioReview(f.root, 'other-task', input));
  await assert.rejects(saveScenarioReview(f.root, 'change', { ...input, scenario: 'other' }));
  await saveScenarioReview(f.root, 'change', input);
  assert.equal((await listScenarioReviews(f.root, 'change', 'other')).records.length, 0);
  assert.equal((await listScenarioReviews(f.root, 'other-task', 'primary')).records.length, 0);
});

test('same submission recovers exactly after later reviews and input drift instead of creating duplicate acceptance', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const first = await reviewInput(f),
    saved = await saveScenarioReview(f.root, 'change', first);
  const later = await reviewInput(f, {
    decision: 'inconclusive',
    observations: [],
    acknowledgedFailures: [],
    reason: 'Review another boundary before concluding.',
  });
  await saveScenarioReview(f.root, 'change', later);
  await put(join(f.root, 'service/src/input.txt'), 'Later service change');
  const restored = await saveScenarioReview(f.root, 'change', first);
  assert.equal(restored.alreadyRecorded, true);
  assert.deepEqual(restored.record, saved.record);
  assert.equal(restored.sha256, saved.sha256);
  await assert.rejects(
    saveScenarioReview(f.root, 'change', { ...first, reason: 'Different same-ID submission' }),
  );
  const history = await listScenarioReviews(f.root, 'change', 'primary');
  assert.equal(history.records.length, 2);
  assert.equal(history.latest.record.id, later.id);
  assert.equal(history.current.applicability, 'stale');
});

test('concurrent reviews preserve one winner and reject the losing original head without overwriting either caller input', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const first = await reviewInput(f),
    second = { ...first, id: randomUUID(), reason: 'Competing explicit review' };
  const results = await Promise.allSettled([
    saveScenarioReview(f.root, 'change', first),
    saveScenarioReview(f.root, 'change', second),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results[0].status === 'rejected' ? first : second;
  await assert.rejects(saveScenarioReview(f.root, 'change', rejected));
  const history = await listScenarioReviews(f.root, 'change', 'primary');
  assert.equal(history.records.length, 1);
  assert.equal(history.latest.record.sequence, 1);
  assert.equal(first.expectedHead, null);
  assert.equal(second.expectedHead, null);
});

test('source, task, target and evidence changes reject a stale prepared save without changing prior history', async (t) => {
  for (const change of ['source', 'task', 'target', 'observation-added', 'observation-bytes']) {
    const f = await preparedFixture();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    const input = await reviewInput(f);
    if (change === 'source')
      await put(join(f.root, 'service/src/input.txt'), 'Changed service input');
    if (change === 'task')
      await json(join(f.root, 'clinx/tasks/change/contract.json'), {
        ...f.task,
        title: 'Revised task',
      });
    if (change === 'target') {
      f.task.scenarios[0].target.revision = 'build-3';
      await json(join(f.root, 'clinx/tasks/change/contract.json'), f.task);
    }
    if (change === 'observation-added') await observed(f.root, { outcome: 'fail' });
    if (change === 'observation-bytes')
      await put(
        join(f.root, f.passed.path),
        (await fs.readFile(join(f.root, f.passed.path), 'utf8')) + '\n',
      );
    await assert.rejects(saveScenarioReview(f.root, 'change', input), undefined, change);
    assert.equal(
      (await listScenarioReviews(f.root, 'change', 'primary')).records.length,
      0,
      change,
    );
  }
});

test('an existing accepted review becomes stale when relevant inputs or inventories advance and historical facts remain readable', async (t) => {
  for (const change of ['source', 'target', 'new-failure', 'feedback-added']) {
    const f = await preparedFixture();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    const saved = await saveScenarioReview(f.root, 'change', await reviewInput(f));
    if (change === 'source') await put(join(f.root, 'src/input.txt'), 'Later local change');
    if (change === 'target') {
      f.task.scenarios[0].target.dataIdentity = 'fixture-data-2';
      await json(join(f.root, 'clinx/tasks/change/contract.json'), f.task);
    }
    if (change === 'new-failure') await observed(f.root, { outcome: 'fail' });
    if (change === 'feedback-added') await addFeedback(f.root, 'change', feedback());
    const listed = await listScenarioReviews(f.root, 'change', 'primary');
    assert.equal(listed.latest.record.id, saved.id, change);
    assert.equal(listed.latest.record.input.decision, 'accepted', change);
    assert.equal(listed.current.applicability, 'stale', change);
    assert.ok(listed.current.reasons.length, change);
    assert.equal(
      (await listEvidence(f.root, 'change', f.failed.record.id)).records[0].record.observation
        .outcome,
      'fail',
    );
  }
});

test('missing current configuration cannot hide the saved review or turn unknown applicability into current acceptance', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const saved = await saveScenarioReview(f.root, 'change', await reviewInput(f));
  await fs.rename(join(f.root, 'clinx.config.json'), join(f.root, 'saved-config.json'));
  const history = await listScenarioReviews(f.root, 'change', 'primary');
  assert.equal(history.latest.record.id, saved.id);
  assert.equal(history.current.applicability, 'unknown');
  assert.ok(history.current.reasons.length);
});

test('metadata and artifact tampering invalidate selected observation support without mutating the archived failure', async (t) => {
  for (const change of ['metadata', 'artifact']) {
    const f = await preparedFixture();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    const input = await reviewInput(f);
    if (change === 'metadata')
      await put(
        join(f.root, f.passed.path),
        (await fs.readFile(join(f.root, f.passed.path), 'utf8')) + '\n',
      );
    else
      await put(
        join(f.root, dirname(f.passed.path), f.passed.record.artifacts[0].path),
        'Replaced attachment',
      );
    await assert.rejects(saveScenarioReview(f.root, 'change', input));
    const fresh = await prepareScenarioReview(f.root, 'change', 'primary');
    if (change === 'metadata') {
      const current = fresh.snapshot.observations.find((item) => item.id === f.passed.record.id);
      assert.notEqual(current.sha256, f.passed.reference.sha256);
      await assert.rejects(
        saveScenarioReview(f.root, 'change', { ...input, expectedBasisDigest: fresh.digest }),
      );
    } else {
      assert.equal(
        fresh.snapshot.observations.find((item) => item.id === f.passed.record.id).integrity,
        'invalid',
      );
      assert.ok(fresh.snapshot.acceptedBlockers.length);
    }
    assert.equal(
      (await listEvidence(f.root, 'change', f.failed.record.id)).records[0].record.observation
        .outcome,
      'fail',
    );
  }
});

test('active scenario feedback prevents acceptance while needs-work can retain an explicit review and its exact feedback basis', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  await addFeedback(f.root, 'change', feedback());
  const prepared = await prepareScenarioReview(f.root, 'change', 'primary');
  assert.ok(prepared.snapshot.acceptedBlockers.length);
  assert.equal(prepared.snapshot.feedback[0].id, 'reported-retry');
  assert.equal(prepared.snapshot.feedback[0].sequence, 1);
  await assert.rejects(saveScenarioReview(f.root, 'change', await reviewInput(f)));
  const input = await reviewInput(f, {
    decision: 'needs-work',
    reason: 'The reported retry still needs work.',
  });
  const saved = await saveScenarioReview(f.root, 'change', input);
  assert.equal(saved.record.input.decision, 'needs-work');
  assert.deepEqual(saved.record.snapshot.feedback, prepared.snapshot.feedback);
  const original = await listFeedback(f.root, 'change', 'reported-retry');
  assert.equal(original.recordedState, 'open');
  assert.equal(original.events.length, 1);
  await updateFeedback(f.root, 'change', 'reported-retry', {
    expectedSequence: 1,
    state: 'investigating',
    actor: 'Another reviewer',
    summary: 'Investigated current behavior',
    next: 'Repeat consumer observation',
    references: [],
  });
  assert.equal(
    (await listScenarioReviews(f.root, 'change', 'primary')).current.applicability,
    'stale',
  );
});

test('a changed feedback middle event is not trusted merely because its indexed first and latest events remain unchanged', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  await addFeedback(f.root, 'change', feedback());
  await updateFeedback(f.root, 'change', 'reported-retry', {
    expectedSequence: 1,
    state: 'investigating',
    actor: 'Reviewer',
    summary: 'Initial progress',
    next: 'Check again',
    references: [],
  });
  await updateFeedback(f.root, 'change', 'reported-retry', {
    expectedSequence: 2,
    state: 'dismissed',
    actor: 'Reviewer',
    summary: 'Explicitly dismissed after review',
    next: null,
    references: [],
  });
  const path = join(f.root, '.clinx/feedback/change/reported-retry/00000002.json');
  const original = await fs.readFile(path, 'utf8');
  await put(path, original + '\n');
  const prepared = await prepareScenarioReview(f.root, 'change', 'primary');
  assert.ok(prepared.snapshot.acceptedBlockers.length);
  assert.ok(prepared.snapshot.feedback[0].issues.length);
  await assert.rejects(saveScenarioReview(f.root, 'change', await reviewInput(f)));
});

test('explicit receipt identity and claim cannot be changed between preparation and save', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const receipt = await savedReceipt(f.root),
    input = await reviewInput(f, { receipt });
  await assert.rejects(
    saveScenarioReview(f.root, 'change', { ...input, receipt: { ...receipt, claim: 'consumer' } }),
  );
  await assert.rejects(
    saveScenarioReview(f.root, 'change', {
      ...input,
      receipt: { ...receipt, sha256: '0'.repeat(64) },
    }),
  );
  await put(
    join(f.root, receipt.path),
    (await fs.readFile(join(f.root, receipt.path), 'utf8')) + '\n',
  );
  await assert.rejects(saveScenarioReview(f.root, 'change', input));
  assert.equal((await listScenarioReviews(f.root, 'change', 'primary')).records.length, 0);
});

test('a failed selected engineering receipt remains failed and cannot be converted to accepted by a human review', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const receipt = await savedReceipt(f.root, 'fail');
  const prepared = await prepareScenarioReview(f.root, 'change', 'primary', { receipt });
  assert.equal(prepared.snapshot.receipt.decision, 'failed');
  assert.ok(prepared.snapshot.acceptedBlockers.length);
  await assert.rejects(saveScenarioReview(f.root, 'change', await reviewInput(f, { receipt })));
  await saveScenarioReview(
    f.root,
    'change',
    await reviewInput(f, { receipt, decision: 'needs-work' }),
  );
  assert.equal(
    (await reconcile(await openWorkspace(f.root), 'change', receipt.path, 'local')).decision,
    'failed',
  );
  await noExecution(f.root);
});

test('incomplete or tampered review history never silently falls back to current accepted status', async (t) => {
  for (const change of [
    'predecessor-bytes',
    'missing-first',
    'interrupted-file',
    'cross-task-envelope',
  ]) {
    const f = await preparedFixture();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    const first = await saveScenarioReview(f.root, 'change', await reviewInput(f));
    await saveScenarioReview(
      f.root,
      'change',
      await reviewInput(f, {
        decision: 'inconclusive',
        reason: 'Further review remains necessary.',
      }),
    );
    const before = await prepareScenarioReview(f.root, 'change', 'primary');
    const pending = await reviewInput(f);
    const firstFile = await savedFile(f.root, first.id);
    if (change === 'predecessor-bytes')
      await put(firstFile, (await fs.readFile(firstFile, 'utf8')) + '\n');
    if (change === 'missing-first') await fs.unlink(firstFile);
    if (change === 'interrupted-file')
      await put(
        join(historyDirectory(f.root), '.clinx-write-incomplete.tmp'),
        'Partial publication',
      );
    if (change === 'cross-task-envelope') {
      const foreign = JSON.parse(await fs.readFile(firstFile, 'utf8'));
      foreign.taskId = 'other-task';
      await json(firstFile, foreign);
    }
    const history = await listScenarioReviews(f.root, 'change', 'primary');
    assert.ok(history.issues.length || history.truncated, change);
    assert.notEqual(history.current.applicability, 'current', change);
    await assert.rejects(saveScenarioReview(f.root, 'change', pending), undefined, change);
    assert.equal(before.history.records.length, 2);
  }
});

test('a replaced head at the same sequence cannot satisfy an earlier optimistic review head', async (t) => {
  const f = await preparedFixture();
  t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const saved = await saveScenarioReview(f.root, 'change', await reviewInput(f));
  const pending = await reviewInput(f);
  const path = await savedFile(f.root, saved.id);
  await put(path, (await fs.readFile(path, 'utf8')) + '\n');
  await assert.rejects(saveScenarioReview(f.root, 'change', pending));
  const history = await listScenarioReviews(f.root, 'change', 'primary');
  assert.equal(history.records.length, 1);
  assert.notEqual(history.latest.sha256, saved.sha256);
});

test('truncated evidence and feedback indexes remain incomplete and cannot authorize accepted navigation', async (t) => {
  for (const kind of ['evidence', 'feedback']) {
    const f = await preparedFixture();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    for (let index = 0; index < 65; index++) {
      if (kind === 'evidence') await observed(f.root, { scenario: 'other' });
      else
        await addFeedback(
          f.root,
          'change',
          feedback({ id: 'indexed-' + index, scenario: 'other' }),
        );
    }
    const prepared = await prepareScenarioReview(f.root, 'change', 'primary');
    assert.equal(prepared.snapshot.inventory[kind + 'Complete'], false, kind);
    assert.ok(prepared.snapshot.acceptedBlockers.length, kind);
    await assert.rejects(
      saveScenarioReview(f.root, 'change', await reviewInput(f)),
      undefined,
      kind,
    );
    assert.equal((await listScenarioReviews(f.root, 'change', 'primary')).records.length, 0);
    assert.equal(
      (await listEvidence(f.root, 'change', f.passed.record.id)).records[0].record.id,
      f.passed.record.id,
    );
  }
});

test('symlinked review stores and referenced artifacts cannot escape the workspace or masquerade as current evidence', async (t) => {
  for (const boundary of ['review-store', 'artifact']) {
    const f = await preparedFixture(),
      outside = await setup();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    t.after(() => fs.rm(outside.root, { recursive: true, force: true }));
    const input = await reviewInput(f);
    if (boundary === 'review-store')
      await fs.symlink(outside.root, join(f.root, '.clinx/scenario-reviews'));
    else {
      const artifact = join(f.root, dirname(f.passed.path), f.passed.record.artifacts[0].path);
      await fs.unlink(artifact);
      await fs.symlink(join(outside.root, 'src/input.txt'), artifact);
    }
    const outsideBefore = await fs.readdir(outside.root);
    await assert.rejects(saveScenarioReview(f.root, 'change', input), undefined, boundary);
    assert.deepEqual(await fs.readdir(outside.root), outsideBefore);
    await noExecution(f.root);
  }
});

test('publication failures before and after the final hard link remain recoverable by the original review identity', async (t) => {
  for (const afterPublish of [false, true]) {
    const f = await preparedFixture();
    t.after(() => fs.rm(f.root, { recursive: true, force: true }));
    const input = await reviewInput(f),
      originalLink = fs.link;
    let injected = false;
    fs.link = async (from, to) => {
      if (
        String(to).includes('/scenario-reviews/') &&
        String(to).endsWith('-' + input.id + '.json')
      ) {
        injected = true;
        if (afterPublish) await originalLink(from, to);
        throw Object.assign(new Error('Injected review publication uncertainty'), { code: 'EIO' });
      }
      return originalLink(from, to);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        saveScenarioReview(f.root, 'change', input),
        /Injected review publication uncertainty/,
      );
      assert.equal(injected, true);
    } finally {
      fs.link = originalLink;
      syncBuiltinESMExports();
    }
    const inspection = await listScenarioReviews(f.root, 'change', 'primary');
    assert.equal(inspection.records.length, afterPublish ? 1 : 0);
    const recovered = await saveScenarioReview(f.root, 'change', input);
    assert.equal(recovered.alreadyRecorded, afterPublish);
    assert.equal(recovered.id, input.id);
    assert.equal((await listScenarioReviews(f.root, 'change', 'primary')).records.length, 1);
    await noExecution(f.root);
  }
});
