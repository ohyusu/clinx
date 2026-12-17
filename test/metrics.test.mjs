import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fixture, cli, bin, put, json } from './helpers.mjs';
import { metricIndex, recordMetric, metrics } from '../dist/metrics.js';
import { metricEventInputSchema } from '../dist/schema.js';

const event = (changes = {}) => ({
  phase: 'operate',
  surface: 'task',
  action: 'request-submitted',
  outcome: 'completed',
  origin: 'ui',
  ...changes,
});

test('metrics reads an empty directory without setup or writes and retains unknown durations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'clinx-metrics-'));
  const result = cli(root, 'metrics');
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out.events.measurement, 'not-observed');
  assert.equal(result.out.events.phases.understand.recordedDurationSumMs, null);
  assert.equal(result.out.events.phases.understand.durationObservations, 0);
  assert.equal(result.out.outcomes, null);
  assert.equal(result.out.nativeGoals, null);
  assert.equal(result.out.applicability, 'not-checked');
  assert.deepEqual(await readdir(root), []);
  assert.equal(cli(root, 'metrics', '--run').status, 3);
  assert.equal(cli(root, 'metrics', 'first', 'second').status, 3);
});

test('local event API rejects free text and identities; untimed events stay unknown', async () => {
  const root = await fixture();
  for (const input of [
    event({ action: 'private-project' }),
    event({ prompt: 'secret' }),
    event({ durationMs: -1 }),
    event({ scopeDigest: '../escape' }),
    event({ user: 'person' }),
  ])
    assert.equal(metricEventInputSchema.safeParse(input).success, false);
  await recordMetric(root, event());
  await recordMetric(root, event({ phase: 'review', durationMs: 0 }));
  await recordMetric(root, event({ phase: 'recover', durationMs: 200, outcome: 'failed' }));
  const result = await metrics(root);
  assert.equal(result.events.phases.operate.recordedDurationSumMs, null);
  assert.equal(result.events.phases.review.recordedDurationSumMs, 0);
  assert.equal(result.events.phases.review.durationObservations, 1);
  assert.equal(result.events.phases.recover.recordedDurationSumMs, 200);
  assert.equal(result.events.phases.recover.failed, 1);
  assert.doesNotMatch(JSON.stringify(result), /Fixture change|input\.txt|clinx-test-/);
});

test('task report filters event bindings and never equates run state with acceptance', async () => {
  const root = await fixture();
  const digest = cli(root, 'context', 'change').out.taskDigest;
  await recordMetric(root, event({ scopeDigest: digest }));
  await recordMetric(root, event({ scopeDigest: 'a'.repeat(64) }));
  const result = cli(root, 'metrics', 'change');
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out.events.total, 1);
  assert.equal(result.out.outcomes.receipts.recordedBusyMs, null);
  assert.equal(result.out.outcomes.receipts.durationObservations, 0);
  assert.equal(result.out.outcomes.receipts.measurement, 'not-observed');
  assert.deepEqual(result.out.nativeGoals, {
    source: 'historical-native-goal-observations',
    deliveries: 0,
    observedGoals: 0,
    unobservedDeliveries: 0,
    recordedTokens: null,
    recordedTimeSeconds: null,
    issues: 0,
    truncated: false,
    measurement: 'not-observed',
  });
  assert.equal(result.out.artifactIntegrity, 'not-checked');
});

test('run busy time merges overlapping recorded intervals and retains failed runs', async () => {
  const root = await fixture();
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const first = JSON.parse(await readFile(join(root, run.out.receipt), 'utf8'));
  first.startedAt = '2026-01-01T00:00:00.000Z';
  first.finishedAt = '2026-01-01T00:00:10.000Z';
  await json(join(root, run.out.receipt), first);
  const second = {
    ...structuredClone(first),
    runId: randomUUID(),
    startedAt: '2026-01-01T00:00:05.000Z',
    finishedAt: '2026-01-01T00:00:15.000Z',
  };
  second.checks[0].observation = 'fail';
  await json(join(root, '.clinx/runs', second.runId, 'receipt.json'), second);
  const result = await metrics(root, 'change');
  assert.equal(result.outcomes.receipts.runs, 2);
  assert.equal(result.outcomes.receipts.recordedBusyMs, 15000);
  assert.equal(result.outcomes.receipts.durationObservations, 2);
  assert.equal(result.outcomes.receipts.fail, 1);
  assert.equal(result.applicability, 'not-checked');
  second.finishedAt = '2025-01-01T00:00:00.000Z';
  await json(join(root, '.clinx/runs', second.runId, 'receipt.json'), second);
  const damaged = await metrics(root, 'change');
  assert.equal(damaged.outcomes.receipts.runs, 1);
  assert.equal(damaged.outcomes.receipts.issues, 1);
  assert.equal(damaged.outcomes.receipts.recordedBusyMs, 10000);
});

test('damaged usage events and symlink escapes expose only issue counts', async () => {
  const root = await fixture();
  const saved = await recordMetric(root, event());
  await put(join(root, '.clinx/metrics/events', `${saved.id}.json`), '{"secret":"do-not-disclose"');
  await put(join(root, 'secret.json'), 'do-not-disclose');
  await symlink(
    join(root, 'secret.json'),
    join(root, '.clinx/metrics/events', `${randomUUID()}.json`),
  );
  const index = await metricIndex(root);
  assert.equal(index.records.length, 0);
  assert.equal(index.issues, 2);
  assert.doesNotMatch(JSON.stringify(await metrics(root)), /do-not-disclose|secret\.json/);
});

test('each bounded source reports truncation without treating an index as complete coverage', async () => {
  const root = await fixture();
  for (let i = 0; i < 65; i++) {
    const id = randomUUID();
    await put(join(root, '.clinx/runs', id, 'receipt.json'), '{}');
    await put(join(root, '.clinx/evidence/change', id, 'record.json'), '{}');
    await put(join(root, '.clinx/feedback/change', `report-${i}`, '00000001.json'), '{}');
  }
  const result = await metrics(root, 'change');
  for (const source of ['receipts', 'evidence', 'feedback']) {
    assert.equal(result.outcomes[source].truncated, true);
    assert.equal(result.outcomes[source].measurement, 'not-observed');
    assert.ok(result.outcomes[source].issues > 0);
  }
});

test('native accounting scans a bounded task-local archive and never exposes damaged record data', async () => {
  const root = await fixture();
  const id = randomUUID();
  const directory = join(root, '.clinx/delivery-delegations/change');
  await put(join(directory, id, 'request.json'), '{"private":"do-not-disclose-native"}');
  await put(join(root, 'external', 'request.json'), '{"private":"do-not-disclose-external"}');
  await symlink(join(root, 'external'), join(directory, randomUUID()));
  for (let i = 0; i < 20; i++) await put(join(directory, randomUUID(), 'request.json'), '{}');
  const result = await metrics(root, 'change');
  assert.equal(result.nativeGoals.truncated, true);
  assert.equal(result.nativeGoals.measurement, 'not-observed');
  assert.equal(result.nativeGoals.issues, 16);
  assert.equal(result.nativeGoals.recordedTokens, null);
  assert.doesNotMatch(JSON.stringify(result), /do-not-disclose|external|clinx-test-/);
  assert.ok(!JSON.stringify(result).includes(id));
  assert.equal((await metrics(root)).nativeGoals, null);
});

test('text output supports English and Chinese without exposing the selected workspace path', async () => {
  const root = await fixture();
  for (const locale of ['en', 'zh-CN']) {
    const run = spawnSync(
      process.execPath,
      [bin, '--root', root, 'metrics', 'change', '--locale', locale],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.ok(!run.stdout.includes(root));
    assert.match(run.stdout, locale === 'en' ? /not observed/ : /未观测/);
    assert.match(run.stdout, locale === 'en' ? /historical facts/ : /历史事实/);
    assert.doesNotMatch(run.stdout, /wall clock 0ms|duration 0ms/);
  }
});

test('missing tasks and damaged configurations retain safe error categories in text and JSON', async () => {
  const missing = await fixture();
  const damaged = await fixture();
  await put(join(damaged, 'clinx.config.json'), '{"private":"do-not-disclose"');
  for (const [root, task, code] of [
    [missing, 'private-missing-task', 'METRICS_TASK_UNAVAILABLE'],
    [damaged, 'change', 'METRICS_CONFIGURATION_UNAVAILABLE'],
  ]) {
    for (const mode of [[], ['--json']]) {
      const run = spawnSync(process.execPath, [bin, '--root', root, 'metrics', task, ...mode], {
        encoding: 'utf8',
      });
      assert.equal(run.status, 3);
      assert.equal(run.stdout, '');
      assert.ok(!run.stderr.includes(root));
      assert.doesNotMatch(
        run.stderr,
        /private-missing-task|do-not-disclose|contract\.json|clinx\.config\.json|clinx-test-/,
      );
      if (mode.length) {
        const error = JSON.parse(run.stderr);
        assert.equal(error.code, code);
        assert.deepEqual(Object.keys(error).sort(), ['code', 'error', 'hint']);
      } else assert.ok(run.stderr.includes(code));
    }
  }
});

test('event windows sort mixed timestamp precision numerically and use IDs for equal times', async () => {
  const root = await fixture();
  const times = [
    ['00000000-0000-4000-8000-000000000003', '2026-01-01T00:00:00.100Z'],
    ['00000000-0000-4000-8000-000000000002', '2026-01-01T00:00:00.000Z'],
    ['00000000-0000-4000-8000-000000000001', '2026-01-01T00:00:00Z'],
  ];
  for (const [id, recordedAt] of times)
    await json(join(root, '.clinx/metrics/events', `${id}.json`), {
      version: 1,
      id,
      recordedAt,
      trust: 'local-usage-observation-not-attested',
      event: event(),
    });
  const index = await metricIndex(root);
  assert.equal(index.issues, 0);
  assert.deepEqual(
    index.records.map((record) => record.id),
    times.map(([id]) => id).reverse(),
  );
  const report = await metrics(root);
  assert.deepEqual(report.window, {
    from: '2026-01-01T00:00:00Z',
    to: '2026-01-01T00:00:00.100Z',
  });
});
