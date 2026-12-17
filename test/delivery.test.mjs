import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cli, fixture, contract, put, json, bin } from './helpers.mjs';
import { parseTask } from '../dist/schema.js';

const scenario = () => ({
  id: 'reader-path',
  title: 'Reader uses the actual consumer',
  surfaces: ['web', 'service'],
  entry: 'Open the reviewed local application',
  preconditions: ['Use isolated synthetic data'],
  steps: ['Submit a recommendation', 'Reload the application'],
  expected: ['The same saved recommendation is visible'],
  recovery: 'Stop the owned local process and retain or remove only its isolated data',
  obligations: ['behavior'],
});

test('scenario contracts validate cross-surface bindings without inventing platform execution', () => {
  const task = contract();
  task.scenarios = [
    { ...scenario(), surfaces: ['web', 'service', 'dynamic-client', 'ios', 'android'] },
  ];
  assert.equal(parseTask(task).scenarios[0].surfaces.length, 5);
  assert.throws(
    () => parseTask({ ...task, scenarios: [scenario(), scenario()] }),
    /Duplicate scenario IDs/,
  );
  assert.throws(
    () => parseTask({ ...task, scenarios: [{ ...scenario(), surfaces: ['web', 'web'] }] }),
    /Duplicate.*surfaces/,
  );
  assert.throws(
    () => parseTask({ ...task, scenarios: [{ ...scenario(), obligations: ['missing'] }] }),
    /unknown scenario obligation/,
  );
  assert.throws(() => parseTask({ ...task, scenarios: [{ ...scenario(), steps: [] }] }));
  assert.throws(() =>
    parseTask({ ...task, scenarios: [{ ...scenario(), surfaces: ['invented-platform'] }] }),
  );
  const { claims, defaultClaim, obligations, ...continuity } = task;
  assert.throws(() => parseTask(continuity), /unknown scenario obligation/);
  assert.equal(
    parseTask({ ...continuity, scenarios: [{ ...scenario(), obligations: [] }] }).scenarios.length,
    1,
  );
  assert.equal(Object.hasOwn(parseTask(contract()), 'scenarios'), false);
});

test('changed scenario meaning invalidates earlier check receipts and remains visible in HTML', async () => {
  const dir = await fixture();
  const task = { ...contract(), scenarios: [scenario()] };
  await json(join(dir, 'clinx/tasks/change/contract.json'), task);
  const run = cli(dir, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  task.scenarios[0].expected = ['A changed acceptance behavior'];
  await json(join(dir, 'clinx/tasks/change/contract.json'), task);
  const view = cli(
    dir,
    'delivery',
    'change',
    '--receipt',
    run.out.receipt,
    '--to',
    join(dir, 'scenarios.html'),
  );
  assert.equal(view.status, 0, view.err);
  assert.equal(view.out.delivery.receipt.verdict.applicability, 'stale');
  const html = await readFile(view.out.exported, 'utf8');
  assert.match(html, /A changed acceptance behavior/);
  assert.match(html, /declared procedures, not executed scenarios/);
  assert.match(html, /Stop the owned local process/);
});

test('delivery requires explicit selection, remains read-only and does not infer acceptance from a pass on disk', async () => {
  const dir = await fixture();
  assert.equal(cli(dir, 'delivery').status, 3);
  assert.equal(cli(dir, 'delivery', '../outside').status, 3);
  assert.equal(cli(dir, 'delivery', 'change', '--run').status, 3);
  const first = cli(dir, 'delivery', 'change');
  assert.equal(first.status, 0, first.err);
  assert.equal(first.out.delivery.receipt.state, 'not-selected');
  assert.equal(first.out.delivery.obligations[0].disposition, 'not-assessed');
  assert.ok(!(await readdir(dir)).includes('.clinx'));
  const run = cli(dir, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const before = await readdir(join(dir, '.clinx/runs'));
  const second = cli(dir, 'delivery', 'change');
  assert.equal(second.out.delivery.receipt.verdict, null);
  const selected = cli(dir, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(selected.status, 0, selected.err);
  assert.equal(selected.out.delivery.receipt.verdict.decision, 'supported');
  assert.equal(selected.out.delivery.obligations[0].disposition, 'satisfied');
  assert.deepEqual(await readdir(join(dir, '.clinx/runs')), before);
});

test('delivery exposes failed, stale and unknown inputs without reporting completion', async () => {
  const dir = await fixture((c) => {
    c.checks[0].command = [process.execPath, '-e', 'process.exit(1)'];
  });
  const run = cli(dir, 'verify', 'change', '--run');
  assert.equal(run.status, 1, run.err);
  let view = cli(dir, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(view.status, 0); // Presentation is not a verdict exit code.
  assert.equal(view.out.delivery.receipt.verdict.decision, 'failed');
  await put(join(dir, 'src/input.txt'), 'changed');
  view = cli(dir, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(view.out.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(view.out.delivery.obligations[0].disposition, 'satisfied');
  const config = JSON.parse(await readFile(join(dir, 'clinx.config.json')));
  config.sources[0].path = 'missing-source';
  await json(join(dir, 'clinx.config.json'), config);
  view = cli(dir, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(view.out.delivery.receipt.verdict.applicability, 'unknown');
  assert.equal(view.out.delivery.continuity, 'reconcile-required');
  assert.ok(view.out.delivery.next.some((n) => n.kind === 'continuity'));
});

test('continuity-only and externally gated tasks keep their actual meaning', async () => {
  const dir = await fixture();
  const t = contract();
  t.claims.push('integration');
  t.obligations.push({
    id: 'device',
    description: 'Observe actual consumer',
    claims: ['integration'],
    external: 'Review the identified target and revision',
  });
  await json(join(dir, 'clinx/tasks/change/contract.json'), t);
  const run = cli(dir, 'verify', 'change', '--run');
  const local = cli(dir, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(local.out.delivery.receipt.verdict.decision, 'supported');
  assert.deepEqual(local.out.delivery.otherClaims, ['integration']);
  const integration = cli(
    dir,
    'delivery',
    'change',
    '--receipt',
    run.out.receipt,
    '--claim',
    'integration',
  );
  assert.equal(integration.out.delivery.receipt.verdict.decision, 'unresolved');
  assert.equal(integration.out.delivery.obligations[0].kind, 'external');
  assert.ok(integration.out.delivery.next.some((n) => n.kind === 'external'));
  assert.equal(cli(dir, 'delivery', 'change', '--claim', 'invented').status, 3);
  delete t.claims;
  delete t.defaultClaim;
  delete t.obligations;
  await json(join(dir, 'clinx/tasks/change/contract.json'), t);
  const continuous = cli(dir, 'delivery', 'change');
  assert.equal(continuous.status, 0);
  assert.equal(continuous.out.delivery.claim, null);
  assert.deepEqual(continuous.out.delivery.obligations, []);
  assert.equal(cli(dir, 'delivery', 'change', '--receipt', run.out.receipt).status, 3);
});

test('unreadable, escaped and corrupt receipts remain visible and do not expose their bytes', async () => {
  const dir = await fixture();
  await put(join(dir, 'bad.json'), '{"secret":"never-print-this"');
  for (const receipt of ['bad.json', 'absent.json', '../outside.json']) {
    const view = cli(dir, 'delivery', 'change', '--receipt', receipt);
    assert.equal(view.status, 0, view.err);
    assert.equal(view.out.delivery.receipt.state, 'unreadable');
    assert.equal(view.out.delivery.receipt.verdict, null);
    assert.ok(view.out.delivery.receipt.issue);
    assert.equal(view.out.delivery.obligations[0].disposition, 'not-assessed');
    assert.doesNotMatch(JSON.stringify(view.out), /never-print-this/);
  }
});

test('observer failure and saved blockers stay visible beside a supported local claim', async () => {
  const dir = await fixture();
  await put(join(dir, 'trace.txt'), 'Original synthetic consumer observation');
  await json(join(dir, 'observation.json'), {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'fixture',
    method: 'manual',
    target: { identity: 'local consumer', revision: 'revision-one' },
    outcome: 'fail',
    summary: 'Consumer still fails',
    artifacts: [{ path: 'trace.txt', description: 'Observation' }],
  });
  assert.equal(
    cli(dir, 'evidence', 'attach', 'change', '--file', join(dir, 'observation.json')).status,
    0,
  );
  await json(join(dir, 'note.json'), {
    focus: 'verify',
    state: 'blocked',
    summary: 'Investigate consumer mismatch',
    next: 'Reproduce the failed scenario',
    blockers: ['Consumer validation remains open'],
  });
  assert.equal(
    cli(dir, 'task', 'checkpoint', 'change', '--file', join(dir, 'note.json')).status,
    0,
  );
  const run = cli(dir, 'verify', 'change', '--run');
  const view = cli(dir, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(view.out.delivery.receipt.verdict.decision, 'supported');
  assert.equal(view.out.delivery.evidence.integrity, 'not-checked');
  assert.equal(view.out.delivery.evidence.records[0].observation.outcome, 'fail');
  assert.ok(view.out.delivery.next.some((n) => n.kind === 'observation'));
  assert.deepEqual(view.out.delivery.checkpoint.note.blockers, [
    'Consumer validation remains open',
  ]);
  const human = spawnSync(process.execPath, [bin, '--root', dir, 'delivery', 'change'], {
    encoding: 'utf8',
  });
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /saved blocker \(recheck\): Consumer validation remains open/);
});

test('offline HTML safely renders untrusted records, supports both labels and preserves existing files', async () => {
  const dir = await fixture();
  const t = contract();
  t.title = 'Report </title><script>alert(1)</script> & "example"\u001b[2J';
  t.outcome = '<img src="https://example.invalid/private" onerror="alert(2)">';
  await json(join(dir, 'clinx/tasks/change/contract.json'), t);
  const output = await mkdtemp(join(tmpdir(), 'clinx-delivery-view-'));
  for (const locale of ['en', 'zh-CN']) {
    const path = join(output, `${locale}.html`);
    const view = cli(dir, 'delivery', 'change', '--to', path, '--locale', locale);
    assert.equal(view.status, 0, view.err);
    const html = await readFile(path, 'utf8');
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /default-src 'none'/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<img|<script>alert|\u001b/);
    assert.match(html, new RegExp(`<html lang="${locale}">`));
    assert.equal(cli(dir, 'delivery', 'change', '--to', path).status, 3);
    assert.equal(await readFile(path, 'utf8'), html);
  }
  await symlink(join(output, 'en.html'), join(output, 'alias.html'));
  assert.equal(cli(dir, 'delivery', 'change', '--to', join(output, 'alias.html')).status, 3);
  assert.equal(cli(dir, 'delivery', 'change', '--to', join(output, 'bad.txt')).status, 3);
  assert.equal(cli(dir, 'delivery', 'change', '--to', join(output, 'missing/new.html')).status, 3);
  assert.equal(cli(dir, 'delivery', 'change', '--locale', 'zh-CN').status, 3);
  assert.equal(
    cli(dir, 'delivery', 'change', '--to', join(output, 'bad.html'), '--locale', 'unknown').status,
    3,
  );
  const human = spawnSync(process.execPath, [bin, '--root', dir, 'delivery', 'change'], {
    encoding: 'utf8',
  });
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Assessment: not assessed/);
  assert.doesNotMatch(human.stdout, /\u001b/);
});

test('delivery resolves an absolute receipt under an explicitly selected root alias', async () => {
  const dir = await fixture();
  const parent = await mkdtemp(join(tmpdir(), 'clinx-delivery-alias-'));
  const alias = join(parent, 'workspace');
  await symlink(dir, alias, 'dir');
  const run = cli(dir, 'verify', 'change', '--run');
  const view = cli(alias, 'delivery', 'change', '--receipt', join(alias, run.out.receipt));
  assert.equal(view.status, 0, view.err);
  assert.equal(view.out.delivery.receipt.verdict.decision, 'supported');
});
