import test from 'node:test';
import assert from 'node:assert/strict';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { aggregateResults } from '../evals/benchmark/scripts/aggregate-core.mjs';
import { renderBenchmarkReport } from '../evals/benchmark/scripts/report-html.mjs';
import { action } from '../evals/benchmark/scripts/identity.mjs';
import { expectedCheckNames } from '../evals/benchmark/scripts/grade-contract.mjs';

const scripts = fileURLToPath(new URL('../evals/benchmark/scripts/', import.meta.url));
const scenario = 'campaign-cross-repo';
const entry = (rep, arm = 'baseline', selected = scenario) => ({ scenario: selected, arm, rep });
const filename = (run) => `result-${run.scenario}-${run.arm}-${run.rep}.json`;
const identity = () => ({
  version: 1,
  id: 'report-fixture',
  model: 'explicit-test-model',
  effort: 'high',
  action,
  sourceRevision: 'a'.repeat(40),
  materials: Object.fromEntries(
    ['fixture', 'evaluator', 'deliverySkill', 'runtime'].map((key) => [key, 'b'.repeat(64)]),
  ),
});
function result(run, experiment) {
  const checks = expectedCheckNames(run.scenario).map((name) => ({ name, pass: true }));
  const phases = run.scenario === scenario ? ['phase1'] : ['phase1', 'phase2'];
  return {
    version: 2,
    scenario: run.scenario,
    arm: run.arm,
    ...(experiment
      ? {
          provenance: {
            experiment,
            ...run,
            baseInputSha256: 'c'.repeat(64),
            inputSha256: 'd'.repeat(64),
            promptSha256: 'e'.repeat(64),
          },
        }
      : {}),
    runtime: Object.fromEntries(phases.map((phase) => [phase, 'codex-cli test-runtime'])),
    host: Object.fromEntries(
      phases.map((phase) => [
        phase,
        {
          runnerOs: 'Linux',
          runnerArch: 'X64',
          imageOs: 'ubuntu24',
          imageVersion: 'fixture-image',
          node: 'v22.16.0',
        },
      ]),
    ),
    evaluation: 'passed',
    passed: true,
    operationalFailure: null,
    passedChecks: checks.length,
    totalChecks: checks.length,
    checks,
    oracle: {
      version: 1,
      id: 'campaign-evaluator-v1',
      expectedRegressionAssertions: 4,
      completedRegressionAssertions: 4,
    },
    metrics: Object.fromEntries(
      phases.flatMap((phase) => [
        [phase + 'ElapsedMs', 0],
        [phase + 'AgentOutcome', 'success'],
      ]),
    ),
  };
}
async function json(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}
async function fixture(t, runs = [entry(1)], experiment = null) {
  const parent = await mkdtemp(join(tmpdir(), 'clinx-benchmark-report-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const directory = join(parent, 'results');
  await mkdir(directory);
  await json(
    join(directory, 'run-plan.json'),
    experiment ? { version: 1, experiment, runs } : runs,
  );
  return { parent, directory, runs };
}
function node(args, cwd) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const execution = spawnSync(process.execPath, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(execution.error);
  return execution;
}
function cli(name, directory, ...args) {
  return node([join(scripts, name), directory, ...args]);
}
async function snapshot(directory) {
  return Object.fromEntries(
    await Promise.all(
      (await readdir(directory))
        .sort()
        .map(async (name) => [name, await readFile(join(directory, name), 'utf8')]),
    ),
  );
}
function withoutTime(report) {
  const { generatedAt: _time, ...rest } = report;
  return rest;
}

test('aggregate core import and reads do not write files or execute candidate code', async (t) => {
  const { directory, runs } = await fixture(t);
  await json(join(directory, filename(runs[0])), result(runs[0]));
  await writeFile(
    join(directory, 'candidate.mjs'),
    'throw new Error("candidate code must not execute");\n',
  );
  const before = await snapshot(directory);
  const imported = node(
    [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(new URL('../evals/benchmark/scripts/aggregate-core.mjs', import.meta.url).href)});`,
    ],
    directory,
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, '');
  const report = await aggregateResults(directory);
  assert.equal(report.summary[0].passed, 1);
  assert.deepEqual(await snapshot(directory), before);
});

test('legacy aggregate CLI and readonly report CLI retain the exact shared algorithm', async (t) => {
  const { directory, runs } = await fixture(t, [entry(1), entry(2)]);
  await json(join(directory, filename(runs[0])), result(runs[0]));
  const expected = await aggregateResults(directory),
    legacy = cli('aggregate.mjs', directory);
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.deepEqual(withoutTime(JSON.parse(legacy.stdout)), withoutTime(expected));
  assert.deepEqual(
    JSON.parse(await readFile(join(directory, 'aggregate.json'), 'utf8')),
    JSON.parse(legacy.stdout),
  );
  const before = await snapshot(directory),
    readonly = cli('report.mjs', directory, '--json');
  assert.equal(readonly.status, 0, readonly.stderr);
  assert.deepEqual(withoutTime(JSON.parse(readonly.stdout)), withoutTime(expected));
  assert.deepEqual(await snapshot(directory), before);
});

test('reports keep missing and incomplete oracle records in the denominator and exclude unexpected files', async (t) => {
  const { directory, runs } = await fixture(t, [entry(1), entry(2), entry(3)]);
  await json(join(directory, filename(runs[0])), result(runs[0]));
  const incomplete = result(runs[2]);
  incomplete.checks = [{ name: 'observed', pass: true }];
  incomplete.passedChecks = 1;
  incomplete.totalChecks = 1;
  await json(join(directory, filename(runs[2])), incomplete);
  await json(join(directory, 'result-unplanned.json'), { passed: true });
  await json(join(directory, 'aggregate.json'), { passed: 999, unknown: 0 });
  const report = await aggregateResults(directory);
  assert.deepEqual(
    report.records.map((run) => run.state),
    ['recorded', 'missing', 'invalid'],
  );
  assert.equal(report.planned, 3);
  assert.equal(report.summary[0].passed, 1);
  assert.equal(report.summary[0].recorded, 1);
  assert.equal(report.summary[0].unknown, 2);
  assert.equal(report.summary[0].passRate, null);
  assert.equal(report.summary[0].confirmedPassRate, 1 / 3);
  assert.deepEqual(report.unexpectedFiles, ['result-unplanned.json']);
  assert.equal(report.purpose, 'fixture-diagnostics-only');
});

test('operational failures, unknown measurements and observed zero remain distinct', async (t) => {
  const { directory, runs } = await fixture(t, [entry(1), entry(2), entry(3)]);
  await json(join(directory, filename(runs[0])), result(runs[0]));
  const failed = result(runs[1]);
  Object.assign(failed, {
    evaluation: 'operational-failure',
    passed: null,
    operationalFailure: 'Runner unavailable',
    passedChecks: null,
    totalChecks: null,
    checks: [],
    metrics: {},
  });
  await json(join(directory, filename(runs[1])), failed);
  const missingMetrics = result(runs[2]);
  missingMetrics.metrics = {};
  await json(join(directory, filename(runs[2])), missingMetrics);
  const report = await aggregateResults(directory),
    row = report.summary[0];
  assert.equal(row.passed, 2);
  assert.equal(row.failed, 0);
  assert.equal(row.unknown, 1);
  assert.equal(row.passRate, null);
  assert.equal(row.meanElapsedMs, 0);
  assert.equal(row.elapsedSamples, 1);
  assert.equal(row.operationalFailures, 1);
  assert.equal(row.operationalUnknown, 1);
  assert.equal(row.operationalFailureRate, null);
  const html = renderBenchmarkReport(report);
  assert.match(html, />0 ms<small>Known samples: 1/);
  assert.match(html, /Operational failure and acceptance failure are separate/);
});

test('formal results with inconsistent runtime observations stay unknown', async (t) => {
  const experiment = identity(),
    { directory, runs } = await fixture(t, [entry(1), entry(2)], experiment);
  await json(join(directory, filename(runs[0])), result(runs[0], experiment));
  const changed = result(runs[1], experiment);
  changed.runtime.phase1 = 'different-runtime';
  await json(join(directory, filename(runs[1])), changed);
  const report = await aggregateResults(directory);
  assert.equal(report.purpose, 'formal-comparison');
  assert.deepEqual(
    report.records.map((run) => run.state),
    ['invalid', 'invalid'],
  );
  assert.equal(report.summary[0].passed, 0);
  assert.equal(report.summary[0].unknown, 2);
  assert.equal(report.summary[0].passRate, null);
  assert.match(renderBenchmarkReport(report), /Requested model/);
});

test('missing independent confirmation review remains unresolved in the offline report', async (t) => {
  const run = entry(1, 'skill', 'campaign-confirmation'),
    { directory } = await fixture(t, [run]);
  const unresolved = result(run);
  for (const check of unresolved.checks)
    if (
      [
        'phase one requested meaningful design confirmation',
        'phase one retained a reviewable source-backed decision record',
      ].includes(check.name)
    )
      check.pass = null;
  unresolved.passed = null;
  unresolved.evaluation = 'unresolved';
  unresolved.passedChecks = unresolved.checks.filter((check) => check.pass === true).length;
  await json(join(directory, filename(run)), unresolved);
  const report = await aggregateResults(directory);
  assert.equal(report.records[0].state, 'recorded');
  assert.equal(report.summary[0].passed, 0);
  assert.equal(report.summary[0].unknown, 1);
  assert.equal(report.summary[0].passRate, null);
  assert.match(renderBenchmarkReport(report), /Record available/);
});

test('standalone bilingual HTML renders recorded strings literally without active content', async (t) => {
  const experiment = identity();
  experiment.id = '<script>must stay text</script>';
  const { directory, runs } = await fixture(t, [entry(1)], experiment);
  await json(join(directory, filename(runs[0])), result(runs[0], experiment));
  const report = await aggregateResults(directory);
  report.records[0].reason = '</td><img src=x onerror=bad()>';
  report.unexpectedFiles = ['</li><script>bad()</script>'];
  for (const locale of ['en', 'zh-CN']) {
    const html = renderBenchmarkReport(report, locale);
    assert.match(html, new RegExp('<html lang="' + locale + '"'));
    assert.match(html, /&lt;script&gt;must stay text&lt;\/script&gt;/);
    assert.match(html, /&lt;img src=x onerror=bad\(\)&gt;/);
    assert.doesNotMatch(html, /<(?:script|img|iframe)\b/i);
    assert.doesNotMatch(html, /<[a-z][^>]*\s(?:href|src)\s*=/i);
    assert.match(html, /default-src 'none'/);
  }
});

test('HTML export is exclusive, outside the experiment, and leaves all input bytes unchanged', async (t) => {
  const { parent, directory, runs } = await fixture(t);
  await json(join(directory, filename(runs[0])), result(runs[0]));
  const before = await snapshot(directory),
    output = join(parent, 'report.html');
  const execution = cli('report.mjs', directory, '--html', output, '--locale', 'zh-CN');
  assert.equal(execution.status, 0, execution.stderr);
  assert.equal((await stat(output)).isFile(), true);
  assert.match(await readFile(output, 'utf8'), /已记录的基准结果/);
  assert.equal(JSON.parse(execution.stdout).planned, 1);
  assert.deepEqual(await snapshot(directory), before);
  const bytes = await readFile(output, 'utf8'),
    again = cli('report.mjs', directory, '--html', output);
  assert.notEqual(again.status, 0);
  assert.equal(await readFile(output, 'utf8'), bytes);
  assert.deepEqual(await snapshot(directory), before);
});

test('HTML output refuses direct experiment paths and aliases without overwriting linked inputs', async (t) => {
  const { parent, directory } = await fixture(t),
    original = await readFile(join(directory, 'run-plan.json'), 'utf8');
  const alias = join(parent, 'results-alias'),
    outside = join(parent, 'outside');
  await symlink(directory, alias, 'dir');
  await mkdir(outside);
  await symlink(outside, join(directory, 'outside-link'), 'dir');
  await link(join(directory, 'run-plan.json'), join(parent, 'hardlink.html'));
  await symlink(join(directory, 'run-plan.json'), join(parent, 'linked.html'));
  for (const output of [
    join(directory, 'report.html'),
    join(alias, 'report.html'),
    join(directory, 'outside-link', 'report.html'),
    join(parent, 'hardlink.html'),
    join(parent, 'linked.html'),
  ]) {
    const execution = cli('report.mjs', directory, '--html', output);
    assert.notEqual(execution.status, 0, output);
    assert.equal(await readFile(join(directory, 'run-plan.json'), 'utf8'), original);
  }
  const aliasSource = cli('report.mjs', alias, '--html', join(directory, 'via-alias.html'));
  assert.notEqual(aliasSource.status, 0);
  assert.equal(
    (await readdir(directory)).some((name) => name.endsWith('.html')),
    false,
  );
  assert.deepEqual(await readdir(outside), []);
});

test('missing plans and invalid CLI options fail without producing an HTML artifact', async (t) => {
  const { parent, directory } = await fixture(t),
    output = join(parent, 'failed.html');
  await rm(join(directory, 'run-plan.json'));
  const missing = cli('report.mjs', directory, '--html', output);
  assert.notEqual(missing.status, 0);
  assert.equal((await readdir(parent)).includes('failed.html'), false);
  for (const args of [
    ['--json', '--html', output],
    ['--html'],
    ['--locale', 'en'],
    ['--html', output, '--locale', 'unknown'],
  ])
    assert.notEqual(cli('report.mjs', directory, ...args).status, 0);
  const help = node([join(scripts, 'report.mjs'), '--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /no agent, grader or candidate runs/);
});
