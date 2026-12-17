import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { contract, fixture, json, put, xml } from './helpers.mjs';
import { openWorkspace } from '../dist/workspace.js';
import { verify } from '../dist/verify.js';
import { addEvidence, listEvidence } from '../dist/evidence.js';
import { addFeedback, listFeedback, updateFeedback } from '../dist/feedback.js';
import { reviewResults } from '../dist/review-results.js';
import { resultReviewState } from '../dist/review-results-state.js';
import { scenarioReviewState } from '../dist/review-scenario-state.js';

// An original local integration fixture. The registered command really runs and
// the independent consumer probe really reads changed source. This is neither an
// AI-run delivery nor evidence of team productivity or real-browser acceptance.
test('a local delivery loop preserves failed observations through repair and explicit resolution', async (t) => {
  const command = [
    "import assert from 'node:assert/strict';",
    "import { appendFileSync } from 'node:fs';",
    "import { renderList } from './src/list.mjs';",
    "appendFileSync('check-invocations.txt', 'run\\n');",
    "assert.equal(renderList(['Maple']), 'Maple');",
    `process.stdout.write(${JSON.stringify(xml)});`,
  ].join('\n');
  const root = await realpath(
    await fixture((config) => {
      config.checks[0].description = 'A nonempty list retains its item label';
      config.checks[0].command = [process.execPath, '--input-type=module', '-e', command];
    }),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = {
    identity: 'Original list module',
    revision: 'local-working-copy',
    environment: 'isolated-node-fixture',
    dataIdentity: 'empty-list',
  };
  const scene = {
    id: 'empty-list',
    title: 'An empty list explains the next action',
    surfaces: ['web'],
    entry: 'The original list module output',
    preconditions: ['There are no saved items'],
    steps: ['Render an empty list'],
    expected: ['The message invites the reader to add a first item'],
    recovery: 'Discard the isolated fixture',
    obligations: ['empty-state'],
    target,
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    scenarios: [scene],
    obligations: [
      ...contract().obligations,
      {
        id: 'empty-state',
        description: 'An empty list offers an actionable message',
        claims: ['local'],
        external: 'Inspect the intended consumer and its empty state',
      },
    ],
  });
  const source = join(root, 'src/list.mjs');
  await put(source, "export const renderList = items => items.join(', ');\n");
  const readResults = async (receipt, runs) => {
    const result = await reviewResults(root, 'change', {
      receipt,
      claim: 'local',
      scenario: scene.id,
    });
    assert.equal(result.executed, false);
    assert.equal(await readFile(join(root, 'check-invocations.txt'), 'utf8'), 'run\n'.repeat(runs));
    return result;
  };
  const observe = async (revision, expected, outcome) => {
    const module = await import(`${pathToFileURL(source).href}?probe=${revision}`);
    const actual = module.renderList([]);
    assert.equal(actual === expected, outcome === 'pass');
    const capture = `probe-${revision}.json`;
    await json(join(root, capture), { input: [], expected, actual });
    return addEvidence(await openWorkspace(root), 'change', {
      scenario: scene.id,
      obligations: ['empty-state'],
      observedAt: new Date().toISOString(),
      observer: 'Original local fixture probe',
      method: 'tool',
      target,
      outcome,
      summary: `Empty-list output ${outcome === 'pass' ? 'matches' : 'differs from'} the expected message`,
      artifacts: [{ path: capture, description: 'Actual module input and output' }],
      limitations: ['Module output only; no browser, real user, AI work or team measurement'],
    });
  };

  // A narrow engineering check passes, but it cannot settle the consumer condition.
  const first = await verify(await openWorkspace(root), 'change', 'local');
  let result = await readResults(first.receipt, 1);
  assert.equal(result.receiptDetails.checks[0].summary.passed, 1);
  assert.equal(result.delivery.receipt.verdict.applicability, 'current');
  assert.equal(result.delivery.receipt.verdict.decision, 'unresolved');
  assert.equal(result.requirements.find((row) => row.id === 'behavior').disposition, 'satisfied');
  assert.equal(
    result.requirements.find((row) => row.id === 'empty-state').disposition,
    'unresolved',
  );
  assert.equal(resultReviewState(result).next, 'conditions');

  const expected = 'Add your first item';
  const failed = await observe('before', expected, 'fail');
  const failedBytes = await readFile(join(root, failed.path));
  const failedArtifact = join(root, dirname(failed.path), failed.record.artifacts[0].path);
  const failedArtifactBytes = await readFile(failedArtifact);
  result = await readResults(first.receipt, 1);
  assert.equal(scenarioReviewState(result, scene).reason, 'recorded-failure');
  assert.equal(scenarioReviewState(result, scene).key, 'pending');
  assert.equal(resultReviewState(result).next, 'conditions');
  assert.equal(result.delivery.feedback.records.length, 0, 'an observation never creates feedback');

  const feedback = await addFeedback(root, 'change', {
    id: 'empty-state-message',
    title: 'The empty list gives no next action',
    scenario: scene.id,
    reportedAt: new Date().toISOString(),
    reporter: 'Original fixture reviewer',
    target,
    expected,
    actual: 'The empty list renders an empty string',
    steps: scene.steps,
    references: [
      { kind: 'receipt', path: first.receipt },
      { kind: 'observation', id: failed.record.id },
    ],
  });
  assert.equal(feedback.sequence, 1);
  result = await readResults(first.receipt, 1);
  assert.equal(resultReviewState(result).next, 'feedback');
  assert.equal(scenarioReviewState(result, scene).reason, 'active-feedback');

  // Repairing real source withdraws the old receipt before a new command is run.
  await put(
    source,
    "export const renderList = items => items.length ? items.join(', ') : 'Add your first item';\n",
  );
  result = await readResults(first.receipt, 1);
  assert.equal(result.delivery.receipt.verdict.applicability, 'stale');
  assert.equal(resultReviewState(result).next, 'recheck');

  const second = await verify(await openWorkspace(root), 'change', 'local');
  assert.notEqual(second.receipt, first.receipt);
  result = await readResults(second.receipt, 2);
  assert.equal(result.receiptDetails.checks[0].summary.passed, 1);
  assert.equal(result.delivery.receipt.verdict.applicability, 'current');
  assert.equal(resultReviewState(result).next, 'feedback');
  const passed = await observe('after', expected, 'pass');
  result = await readResults(second.receipt, 2);
  assert.deepEqual(
    new Set(result.scenarios.groups[0].linked),
    new Set([failed.record.id, passed.record.id]),
  );
  assert.equal(result.delivery.feedback.records[0].recordedState, 'open');
  assert.equal(resultReviewState(result).next, 'feedback');
  assert.equal(scenarioReviewState(result, scene).recordedFailures, 1);
  assert.equal(result.delivery.receipt.verdict.decision, 'unresolved');
  assert.equal(result.delivery.evidence.integrity, 'not-checked');
  assert.equal(result.delivery.evidence.localBinding, 'not-checked');

  const oldObservation = (await listEvidence(root, 'change', failed.record.id)).records[0];
  const newObservation = (await listEvidence(root, 'change', passed.record.id)).records[0];
  assert.equal(oldObservation.integrity, 'intact');
  assert.equal(oldObservation.localBinding, 'changed');
  assert.equal(newObservation.integrity, 'intact');
  assert.equal(newObservation.localBinding, 'matches');

  // Resolution is an explicit, referenced assertion; it does not erase history
  // or convert an external condition into an automatic acceptance decision.
  await updateFeedback(root, 'change', 'empty-state-message', {
    expectedSequence: 1,
    state: 'resolved',
    actor: 'Original fixture reviewer',
    summary: 'The isolated empty-list probe now produces the expected message',
    references: [{ kind: 'observation', id: passed.record.id }],
  });
  const history = await listFeedback(root, 'change', 'empty-state-message');
  assert.equal(history.recordedState, 'resolved');
  assert.equal(history.events.length, 2);
  assert.equal(history.events[0].event.report.references[1].id, failed.record.id);
  result = await readResults(second.receipt, 2);
  assert.equal(resultReviewState(result).next, 'conditions');
  assert.equal(scenarioReviewState(result, scene).reason, 'recorded-failure');
  assert.equal(scenarioReviewState(result, scene).recordedFailures, 1);
  assert.equal(scenarioReviewState(result, scene).observations, 2);
  assert.equal(result.delivery.receipt.verdict.decision, 'unresolved');
  assert.deepEqual(await readFile(join(root, failed.path)), failedBytes);
  assert.deepEqual(await readFile(failedArtifact), failedArtifactBytes);
  assert.equal(
    (await readResults(first.receipt, 2)).delivery.receipt.verdict.applicability,
    'stale',
  );
});
