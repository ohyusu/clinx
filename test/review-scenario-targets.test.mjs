import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { planScenarioTargets } from '../dist/review-scenario-targets.js';
import { reviewScenarios, previewScenarios, saveScenarios } from '../dist/review-scenarios.js';
import { fixture, json, contract } from './helpers.mjs';
import { join } from 'node:path';
const target = {
  identity: 'consumer',
  revision: 'build-42',
  environment: 'isolated',
  dataIdentity: 'fixture-7',
};
const scenario = (id, surface, extra = {}) => ({
  id,
  title: id,
  surfaces: [surface],
  entry: 'entry-' + id,
  steps: ['Open', 'Observe'],
  preconditions: [],
  expected: ['Result'],
  recovery: 'Close owned session',
  obligations: ['behavior'],
  ...extra,
});

test('shared values plan only explicitly selected rows in source order without mutating inputs', () => {
  const rows = [
    scenario('web', 'web'),
    scenario('api', 'service', { target: { ...target, identity: 'api' } }),
    scenario('ios', 'ios'),
  ];
  const before = structuredClone(rows);
  const plan = planScenarioTargets(rows, ['ios', 'web'], target);
  assert.deepEqual(
    plan.map((r) => r.id),
    ['web', 'ios'],
  );
  assert.ok(plan.every((r) => r.changed.length === 4 && r.missing.length === 0));
  assert.deepEqual(rows, before);
});
test('default fill preserves distinct builds and data; explicit replacement only affects provided values', () => {
  const rows = [
    { id: 'first', target: { ...target, revision: 'build-a' } },
    { id: 'second', target: { ...target, revision: 'build-b' } },
  ];
  assert.ok(
    planScenarioTargets(rows, ['first', 'second'], { revision: 'build-c' }).every(
      (r) => r.changed.length === 0,
    ),
  );
  const plan = planScenarioTargets(
    rows,
    ['second'],
    { revision: ' build-c ', identity: '  ' },
    true,
  );
  assert.deepEqual(plan[0].changed, ['revision']);
  assert.deepEqual(plan[0].after, { ...target, revision: 'build-c' });
  assert.equal(rows[1].target.revision, 'build-b');
});
test('partial drafts explain missing fields and can be completed without erasing known fields', () => {
  const rows = [{ id: 'first', target: { identity: 'web' } }, { id: 'second' }];
  const plan = planScenarioTargets(rows, ['first', 'second'], {
    revision: 'v1',
    environment: 'local',
    dataIdentity: 'fixture',
  });
  assert.deepEqual(plan[0].missing, []);
  assert.deepEqual(plan[1].missing, ['identity']);
  assert.equal(plan[0].after.identity, 'web');
  assert.deepEqual(planScenarioTargets(rows, [], target), []);
});
test('ambiguous or stale selection fails before application', () => {
  assert.throws(
    () => planScenarioTargets([{ id: 'same' }, { id: 'same' }], ['same'], target),
    /Duplicate/,
  );
  assert.throws(() => planScenarioTargets([{ id: 'one' }], ['one', 'one'], target), /Duplicate/);
  assert.throws(
    () => planScenarioTargets([{ id: 'one' }], ['removed'], target),
    /no longer exists/,
  );
});
test('browser embedding uses the same pure planning behavior without module dependencies', () => {
  const execute = runInNewContext('(' + planScenarioTargets.toString() + ')');
  const rows = [{ id: 'one', target: { identity: 'kept' } }, { id: 'two' }];
  assert.equal(
    JSON.stringify(execute(rows, ['one'], target)),
    JSON.stringify(planScenarioTargets(rows, ['one'], target)),
  );
});
test('batch draft goes through existing digest checks and preserves unselected cross-surface scenarios', async () => {
  const root = await fixture();
  const rows = ['web', 'service', 'dynamic-client', 'ios', 'android'].map((surface, i) =>
    scenario('path-' + i, surface),
  );
  await json(join(root, 'clinx/tasks/change/contract.json'), { ...contract(), scenarios: rows });
  const state = await reviewScenarios(root, 'change');
  const changes = planScenarioTargets(rows, ['path-0', 'path-2'], target);
  const updated = rows.map((row) => {
    const plan = changes.find((p) => p.id === row.id);
    return plan ? { ...row, target: plan.after } : row;
  });
  const draft = {
    expectedConfigDigest: state.configDigest,
    expectedContractDigest: state.contractDigest,
    reason: 'Record known shared target',
    scenarios: updated,
  };
  const preview = await previewScenarios(root, 'change', draft);
  assert.deepEqual(preview.changes.changed, ['path-0', 'path-2']);
  assert.equal(preview.executed, false);
  await assert.rejects(
    saveScenarios(root, 'change', {
      ...draft,
      scenarios: rows,
      expectedPreviewDigest: preview.digest,
    }),
    /draft changed/,
  );
  await saveScenarios(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  const saved = (await reviewScenarios(root, 'change')).task.scenarios;
  assert.deepEqual(saved, updated);
  for (const i of [1, 3, 4]) assert.deepEqual(saved[i], rows[i]);
});

test('confirmed save reloads latest records while uncertain writes keep the draft locked for inspection', async () => {
  const { scenariosHtml } = await import('../dist/review-scenarios-ui.js');
  const source = scenariosHtml('en').match(/<script>([\s\S]*)<\/script>/)[1];
  const saveSource = source.slice(
    source.indexOf('async function save(){'),
    source.indexOf("$('scenario-form').addEventListener('invalid'"),
  );
  for (const kind of ['confirmed', 'uncertain', 'read-failed']) {
    const log = [];
    const context = {
      busy: false,
      mustReload: false,
      preview: { draft: { scenarios: [] }, digest: 'reviewed' },
      loaded: {},
      controls: () => {},
      say: (en) => en,
      message: (text, error) => log.push({ text, error }),
      window: { clinxDraft: { reset: () => log.push({ reset: true }) } },
      api: async () => {
        if (kind === 'uncertain') throw new Error('Connection lost after request');
        return { revision: 'rev-1' };
      },
    };
    context.load = async () => {
      log.push({ reload: true });
      context.loaded = kind === 'read-failed' ? null : {};
      context.mustReload = kind === 'read-failed';
    };
    await runInNewContext(saveSource + '\nsave()', context);
    assert.equal(context.busy, false);
    if (kind === 'uncertain') {
      assert.equal(context.mustReload, true);
      assert.equal(
        log.some((r) => r.reload || r.reset),
        false,
      );
      assert.ok(log.some((r) => r.error && r.text.includes('draft is retained')));
    } else {
      assert.ok(log.some((r) => r.reset));
      assert.ok(log.some((r) => r.reload));
      assert.equal(context.mustReload, kind === 'read-failed');
      assert.ok(
        log.some((r) =>
          r.text?.includes(kind === 'read-failed' ? 'Saved, but' : 'Saved and refreshed'),
        ),
      );
    }
  }
});
