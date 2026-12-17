import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarioReviewState } from '../dist/review-scenario-state.js';

const scene = { id: 'checkout', target: { identity: 'original-app' } };
function snapshot(outcomes = []) {
  const records = outcomes.map((outcome, i) => ({
    id: `observation-${i}`,
    observation: { scenario: scene.id, outcome },
  }));
  return {
    delivery: { feedback: { records: [] } },
    scenarios: {
      groups: [
        {
          scenario: scene,
          linked: records.map((r) => r.id),
          targetComparisons: records.map((r) => ({
            observationId: r.id,
            state: 'same-recorded-values',
            fields: ['identity', 'revision', 'environment', 'dataIdentity'].map((field) => ({
              field,
              state: 'same',
            })),
          })),
          candidates: ['unassigned-pass'],
        },
      ],
      index: { records, issues: [], truncated: false },
    },
  };
}

test('metadata distinguishes no observation, pass and inconclusive without acceptance', () => {
  for (const [outcomes, reason, key] of [
    [[], 'unobserved', 'pending'],
    [['pass'], 'observed', 'observed'],
    [['inconclusive'], 'observation-inconclusive', 'pending'],
  ]) {
    const result = scenarioReviewState(snapshot(outcomes), scene);
    assert.equal(result.reason, reason);
    assert.equal(result.key, key);
    assert.equal(result.incomplete, false);
    assert.equal('accepted' in result, false);
  }
});

test('a later pass cannot silently erase a recorded failure', () => {
  const data = snapshot(['fail', 'pass']);
  data.scenarios.index.records[1].observation.observedAt = '2099-01-01T00:00:00Z';
  const result = scenarioReviewState(data, scene);
  assert.equal(result.reason, 'recorded-failure');
  assert.equal(result.observationId, 'observation-0');
  assert.equal(result.recordedFailures, 1);
  assert.equal(result.key, 'pending');
});

test('only explicit active scenario feedback takes priority; resolved feedback never clears observation history', () => {
  const data = snapshot(['fail']);
  data.delivery.feedback.records.push({
    id: 'issue',
    report: { scenario: scene.id },
    recordedState: 'open',
  });
  assert.equal(scenarioReviewState(data, scene).feedbackId, 'issue');
  assert.equal(scenarioReviewState(data, scene).reason, 'active-feedback');
  data.delivery.feedback.records[0].recordedState = 'resolved';
  assert.equal(scenarioReviewState(data, scene).reason, 'recorded-failure');
  data.delivery.feedback.records[0].recordedState = 'open';
  data.delivery.feedback.records[0].report.scenario = 'another-scene';
  assert.equal(scenarioReviewState(data, scene).feedbackId, null);
});

test('missing declaration and known target differences remain visible', () => {
  const data = snapshot(['pass']);
  assert.equal(scenarioReviewState(data, { id: scene.id }).reason, 'target-missing');
  const comparison = data.scenarios.groups[0].targetComparisons[0];
  comparison.state = 'different-recorded-values';
  comparison.fields[0].state = 'different';
  let result = scenarioReviewState(data, scene);
  assert.equal(result.reason, 'target-different');
  assert.equal(result.targetDifferences, 1);
  comparison.state = 'incomplete';
  comparison.fields[0].state = 'missing-observation';
  result = scenarioReviewState(data, scene);
  assert.equal(result.reason, 'target-incomplete');
});

test('partial, corrupt or inconsistent discovery never becomes observed', () => {
  const mutations = [
    (d) => {
      d.scenarios.index.truncated = true;
    },
    (d) => {
      d.scenarios.index.issues.push({ path: 'missing', error: 'unreadable' });
    },
    (d) => {
      d.scenarios.index.records = [];
    },
    (d) => {
      d.scenarios.index.records[0].observation.scenario = 'other';
    },
    (d) => {
      d.scenarios.index.records.push(d.scenarios.index.records[0]);
    },
    (d) => {
      d.scenarios.groups[0].linked.push('observation-0');
    },
    (d) => {
      d.scenarios.groups[0].linked = [];
    },
    (d) => {
      d.scenarios.groups[0].targetComparisons = [];
    },
    (d) => {
      d.scenarios.groups[0].targetComparisons[0].fields = [];
    },
    (d) => {
      d.scenarios.groups[0].targetComparisons[0].fields[0].state = 'different';
    },
    (d) => {
      d.scenarios.groups.push(d.scenarios.groups[0]);
    },
    (d) => {
      d.scenarios.groups = [];
    },
  ];
  for (const mutate of mutations) {
    const data = snapshot(['pass']);
    mutate(data);
    const result = scenarioReviewState(data, scene);
    assert.equal(result.incomplete, true, mutate.toString());
    assert.equal(result.reason, 'observation-incomplete', mutate.toString());
    assert.equal(result.key, 'pending');
  }
});

test('index incompleteness survives a higher priority failure', () => {
  const data = snapshot(['fail']);
  data.scenarios.index.truncated = true;
  const result = scenarioReviewState(data, scene);
  assert.equal(result.reason, 'recorded-failure');
  assert.equal(result.incomplete, true);
});

test('missing target declarations never hide an existing failure', () => {
  const result = scenarioReviewState(snapshot(['fail']), { id: scene.id });
  assert.equal(result.reason, 'recorded-failure');
  assert.equal(result.key, 'pending');
  assert.equal(result.targetMissing, true);
  assert.equal(result.observationId, 'observation-0');
});

test('shared-condition candidates and former scenario records are not current scenario observations', () => {
  const data = snapshot();
  data.scenarios.index.records.push(
    { id: 'unassigned-pass', observation: { outcome: 'pass' } },
    { id: 'old-pass', observation: { outcome: 'pass', scenario: 'former' } },
  );
  const result = scenarioReviewState(data, scene);
  assert.equal(result.reason, 'unobserved');
  assert.equal(result.observations, 0);
  assert.equal(result.observationId, null);
});

const recordedReview = {
  scenario: scene.id,
  decision: 'accepted',
  applicability: 'current',
  recordId: '66666666-6666-4666-8666-666666666666',
};
test('explicit current scenario review changes navigation without deleting failed history', () => {
  const data = snapshot(['fail', 'pass']),
    before = structuredClone(data);
  const reviewed = scenarioReviewState(data, scene, recordedReview);
  assert.equal(reviewed.reason, 'recorded-review');
  assert.equal(reviewed.key, 'reviewed');
  assert.equal(reviewed.observationId, null);
  assert.equal(reviewed.recordedFailures, 1);
  assert.equal('accepted' in reviewed, false);
  assert.deepEqual(data, before);
});
test('stale, different-scope, negative and malformed review records cannot suppress a failure', () => {
  for (const review of [
    null,
    { ...recordedReview, scenario: 'other' },
    { ...recordedReview, applicability: 'stale' },
    { ...recordedReview, applicability: 'unknown' },
    { ...recordedReview, decision: 'needs-work' },
    { ...recordedReview, decision: 'inconclusive' },
    { ...recordedReview, recordId: 'untrusted' },
  ])
    assert.equal(
      scenarioReviewState(snapshot(['fail', 'pass']), scene, review).reason,
      'recorded-failure',
    );
});
test('active issues and incomplete indexes keep their priority over a recorded review', () => {
  for (const mutate of [
    (d) => {
      d.scenarios.index.truncated = true;
    },
    (d) => {
      d.delivery.feedback.truncated = true;
    },
    (d) => {
      d.delivery.feedback.issues = [{ path: 'unreadable', error: 'incomplete' }];
    },
    (d) => {
      d.delivery.feedback.records.push({ id: 'task-issue', report: {}, recordedState: 'open' });
    },
  ]) {
    const data = snapshot(['fail', 'pass']);
    mutate(data);
    assert.notEqual(scenarioReviewState(data, scene, recordedReview).key, 'reviewed');
  }
  const data = snapshot(['fail']);
  data.delivery.feedback.records.push({
    id: 'issue',
    report: { scenario: scene.id },
    recordedState: 'open',
  });
  assert.equal(scenarioReviewState(data, scene, recordedReview).reason, 'active-feedback');
});
