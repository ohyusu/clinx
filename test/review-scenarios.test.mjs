import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { fixture, contract, config, json, cli } from './helpers.mjs';
import { reviewScenarios, previewScenarios, saveScenarios } from '../dist/review-scenarios.js';
import { scenariosHtml, scenariosPolicy } from '../dist/review-scenarios-ui.js';
import { addFeedback, listFeedback } from '../dist/feedback.js';
import { startReview } from '../dist/review.js';
const scenario = (id = 'consumer') => ({
  id,
  title: 'Consumer reads the result',
  surfaces: ['web', 'service'],
  entry: 'Existing consumer page',
  preconditions: ['Known isolated data'],
  steps: ['Open the page', 'Read the result'],
  expected: ['Expected result is visible'],
  recovery: 'Close the owned session',
  obligations: ['behavior'],
});
async function input(root, scenarios = [scenario()]) {
  const state = await reviewScenarios(root, 'change');
  return {
    expectedConfigDigest: state.configDigest,
    expectedContractDigest: state.contractDigest,
    reason: 'Record the actual consumer path and acceptance mapping',
    scenarios,
  };
}
async function save(root, draft) {
  const preview = await previewScenarios(root, 'change', draft);
  return saveScenarios(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
}
test('scenario shells compile under CSP without interpolated task text', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = scenariosHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      scenariosPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
    assert.doesNotMatch(html, /Fixture change/);
    assert.match(html, /id="starter"/);
    assert.match(html, /id="use-starter"/);
    assert.match(html, /target-identity/);
    assert.match(html, /readiness gap/);
    for (const surface of ['web', 'service', 'dynamic-client', 'ios', 'android'])
      assert.match(html, new RegExp(`value="${surface}"`));
  }
});
test('preview and save retain all surfaces, ordered steps and other agreement fields without target execution', async () => {
  const root = await fixture(),
    original = {
      ...contract(),
      mode: 'design',
      authority: ['Investigation only'],
      decisions: [{ question: 'Owner?', choice: 'Existing team', basis: 'Existing task' }],
    };
  await json(join(root, 'clinx/tasks/change/contract.json'), original);
  const draft = await input(root, [
    { ...scenario(), surfaces: ['web', 'service', 'dynamic-client', 'ios', 'android'] },
  ]);
  const before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const preview = await previewScenarios(root, 'change', draft);
  assert.equal(preview.executed, false);
  assert.deepEqual(preview.changes.added, ['consumer']);
  assert.deepEqual(preview.unmapped, []);
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const result = await saveScenarios(root, 'change', {
    ...draft,
    expectedPreviewDigest: preview.digest,
  });
  const updated = (await reviewScenarios(root, 'change')).task;
  assert.deepEqual(updated.scenarios, draft.scenarios);
  for (const key of ['mode', 'authority', 'decisions', 'claims', 'obligations'])
    assert.deepEqual(updated[key], original[key]);
  const history = JSON.parse(
    await readFile(join(root, 'clinx/tasks/change/revisions', result.revision + '.json')),
  );
  assert.deepEqual(history.previous, original);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
  await assert.rejects(
    saveScenarios(root, 'change', { ...draft, expectedPreviewDigest: preview.digest }),
    /agreement changed since inspection/,
  );
  assert.equal((await readdir(join(root, 'clinx/tasks/change/revisions'))).length, 1);
});
test('scenario targets round-trip as declared adapter inputs and partial targets are rejected', async () => {
  const root = await fixture();
  const target = {
    identity: 'ios.app.consumer',
    revision: 'build-2026.10.12.7',
    environment: 'iPhone 15 / iOS 18.6 simulator',
    dataIdentity: 'fixture-account-42',
  };
  const draft = await input(root, [{ ...scenario(), surfaces: ['ios'], target }]);
  const preview = await previewScenarios(root, 'change', draft);
  assert.equal(preview.executed, false);
  assert.deepEqual(preview.scenarios[0].target, target);
  await saveScenarios(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  assert.deepEqual((await reviewScenarios(root, 'change')).task.scenarios[0].target, target);
  await assert.rejects(
    previewScenarios(
      root,
      'change',
      await input(root, [{ ...scenario(), target: { ...target, dataIdentity: '' } }]),
    ),
    /Too small|Blank text|dataIdentity/,
  );
});
test('plan-free tasks keep mapping gaps rather than inventing acceptance claims or checks', async () => {
  const root = await fixture();
  const { claims, defaultClaim, obligations, ...original } = contract();
  await json(join(root, 'clinx/tasks/change/contract.json'), original);
  const draft = await input(root, [{ ...scenario(), obligations: [] }]);
  assert.deepEqual((await previewScenarios(root, 'change', draft)).unmapped, ['consumer']);
  await save(root, draft);
  assert.equal((await reviewScenarios(root, 'change')).task.claims, undefined);
  await assert.rejects(
    previewScenarios(root, 'change', await input(root)),
    /unknown scenario obligation/,
  );
});
test('preview identifies removals, edits and order; explicit clearing removes declarations but preserves conditions', async () => {
  const root = await fixture();
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    scenarios: [scenario('first'), scenario('second')],
  });
  const draft = await input(root, [
    { ...scenario('second'), expected: ['A clarified result'] },
    scenario('third'),
  ]);
  const preview = await previewScenarios(root, 'change', draft);
  assert.deepEqual(preview.changes, {
    added: ['third'],
    removed: ['first'],
    changed: ['second'],
    orderChanged: true,
  });
  await save(root, draft);
  const clear = await input(root, []);
  assert.deepEqual((await previewScenarios(root, 'change', clear)).changes.removed, [
    'second',
    'third',
  ]);
  await save(root, clear);
  const task = (await reviewScenarios(root, 'change')).task;
  assert.equal(Object.hasOwn(task, 'scenarios'), false);
  assert.deepEqual(task.obligations, contract().obligations);
});
test('invalid surfaces, empty procedures, unknown conditions and unintended field edits never mutate tasks', async () => {
  const root = await fixture(),
    draft = await input(root),
    before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const candidates = [
    { ...draft, reason: ' ' },
    { ...draft, mode: 'implementation' },
    { ...draft, scenarios: [scenario(), scenario()] },
    { ...draft, scenarios: Array.from({ length: 129 }, (_, i) => scenario('item-' + i)) },
    ...[
      { surfaces: [] },
      { surfaces: ['web', 'web'] },
      { surfaces: ['unknown'] },
      { steps: [] },
      { expected: [] },
      { recovery: ' ' },
      { obligations: ['unknown'] },
      { obligations: ['behavior', 'behavior'] },
      { command: ['no-execution'] },
    ].map((value) => ({ ...draft, scenarios: [{ ...scenario(), ...value }] })),
  ];
  for (const value of candidates) await assert.rejects(previewScenarios(root, 'change', value));
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});
test('stale previews reject changed draft, configuration and agreement without replacing new user content', async () => {
  const root = await fixture(),
    draft = await input(root),
    preview = await previewScenarios(root, 'change', draft);
  await assert.rejects(
    saveScenarios(root, 'change', {
      ...draft,
      reason: 'Changed reason',
      expectedPreviewDigest: preview.digest,
    }),
    /draft changed since inspection/,
  );
  await json(join(root, 'clinx.config.json'), { ...config(), name: 'changed' });
  await assert.rejects(
    saveScenarios(root, 'change', { ...draft, expectedPreviewDigest: preview.digest }),
    /configuration changed since inspection/,
  );
  await json(join(root, 'clinx.config.json'), config());
  const changed = { ...contract(), title: 'External writer retained' };
  await json(join(root, 'clinx/tasks/change/contract.json'), changed);
  await assert.rejects(
    saveScenarios(root, 'change', { ...draft, expectedPreviewDigest: preview.digest }),
    /agreement changed since inspection/,
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'))),
    changed,
  );
});
test('scenario changes stale passing receipts and preserve feedback naming removed scenarios', async () => {
  const root = await fixture();
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    scenarios: [scenario()],
  });
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  await addFeedback(root, 'change', {
    id: 'consumer-report',
    title: 'Consumer report',
    scenario: 'consumer',
    reportedAt: '2026-01-01T00:00:00.000Z',
    reporter: 'Synthetic reviewer',
    target: { identity: 'isolated browser', revision: 'fixture-build' },
    expected: 'Expected result',
    actual: 'Unexpected result',
    steps: ['Open'],
    references: [],
  });
  const feedbackFile = join(root, '.clinx/feedback/change/consumer-report/00000001.json'),
    originalFeedback = await readFile(feedbackFile);
  await save(root, await input(root, []));
  const view = cli(root, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(view.out.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(view.out.delivery.receipt.verdict.decision, 'supported');
  assert.deepEqual(await readFile(feedbackFile), originalFeedback);
  const report = await listFeedback(root, 'change', 'consumer-report');
  assert.equal(report.recordedState, 'open');
  assert.equal(report.events.length, 1);
  assert.equal(report.localBinding, 'changed');
  assert.equal((await readdir(join(root, '.clinx/runs'))).length, 1);
});
test('scenario edits require task-write permission and preserve fixed-task scope', async (t) => {
  const root = await fixture(),
    draft = await input(root);
  const call = async (server, path, method = 'GET', value, extra = {}) => {
    const r = await fetch(server.origin + path, {
      method,
      headers: {
        Authorization:
          'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
        Origin: server.origin,
        'Content-Type': 'application/json',
        ...extra,
      },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    return { status: r.status, data: await r.json() };
  };
  const readonly = await startReview(root, undefined, {
    allowChecks: true,
    allowCheckWrites: true,
    allowFeedback: true,
  });
  t.after(() => readonly.stop());
  assert.equal((await call(readonly, '/tasks/change/api/scenarios')).data.allowTaskWrites, false);
  assert.equal(
    (await call(readonly, '/tasks/change/api/scenarios/preview', 'POST', draft)).status,
    403,
  );
  const writer = await startReview(root, 'change', { allowTaskWrites: true });
  t.after(() => writer.stop());
  assert.equal(
    (await fetch(writer.origin + '/scenarios')).headers.get('content-security-policy'),
    scenariosPolicy,
  );
  assert.equal((await fetch(writer.origin + '/api/scenarios')).status, 401);
  assert.equal((await call(writer, '/tasks/other/api/scenarios')).status, 404);
  assert.equal(
    (
      await call(writer, '/api/scenarios/preview', 'POST', draft, {
        Origin: 'https://invalid.example',
      })
    ).status,
    403,
  );
  const preview = await call(writer, '/api/scenarios/preview', 'POST', draft);
  assert.equal(preview.status, 200);
  assert.equal(
    (
      await call(writer, '/api/scenarios', 'PATCH', {
        ...draft,
        expectedPreviewDigest: preview.data.digest,
      })
    ).status,
    200,
  );
  assert.equal((await call(writer, '/api/executions', 'POST', {})).status, 403);
  assert.equal(
    (
      await call(writer, '/api/scenarios', 'PATCH', {
        ...draft,
        expectedPreviewDigest: preview.data.digest,
      })
    ).status,
    409,
  );
});
