import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { fixture, contract, config, json, cli } from './helpers.mjs';
import { reviewPlan, previewReviewPlan, saveReviewPlan } from '../dist/review-plan.js';
import { planHtml, planPolicy } from '../dist/review-plan-ui.js';
import { startReview } from '../dist/review.js';

async function request(root) {
  const current = await reviewPlan(root, 'change');
  return {
    expectedConfigDigest: current.configDigest,
    expectedContractDigest: current.contractDigest,
    reason: 'Require both local behavior and an observed consumer path',
    plan: {
      defaultClaim: 'local',
      claims: ['local', 'consumer'],
      obligations: [
        {
          id: 'behavior',
          description: 'Local behavior',
          claims: ['local', 'consumer'],
          checks: ['unit'],
        },
        {
          id: 'observed',
          description: 'Consumer path',
          claims: ['consumer'],
          external: 'Observe the actual page with recorded build and environment',
        },
      ],
    },
  };
}
async function call(server, path, method = 'GET', value, headers = {}) {
  const response = await fetch(server.origin + path, {
    method,
    headers: {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
      Origin: server.origin,
      'Content-Type': 'application/json',
      ...headers,
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
}

test('plan page scripts compile with CSP and no embedded workspace content', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = planHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      planPolicy.includes("'sha256-" + createHash('sha256').update(script).digest('base64') + "'"),
    );
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
    assert.doesNotMatch(html, /Fixture change/);
  }
});

test('preview validates mappings without writes or execution; save archives and preserves other task material', async () => {
  const root = await fixture(),
    original = {
      ...contract(),
      decisions: [{ question: 'Owner?', choice: 'Existing service', basis: 'Current contract' }],
      scenarios: [
        {
          id: 'path',
          title: 'Consumer path',
          surfaces: ['web', 'service'],
          entry: 'Page',
          preconditions: [],
          steps: ['Open'],
          expected: ['Visible result'],
          recovery: 'Close session',
          obligations: ['behavior'],
        },
      ],
    };
  await json(join(root, 'clinx/tasks/change/contract.json'), original);
  const before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const input = await request(root),
    preview = await previewReviewPlan(root, 'change', input);
  assert.equal(preview.executed, false);
  assert.equal(preview.checks.length, 1);
  assert.deepEqual(preview.checks[0].command, config().checks[0].command);
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const saved = await saveReviewPlan(root, 'change', {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  assert.ok(saved.revision);
  const task = (await reviewPlan(root, 'change')).task;
  assert.deepEqual(task.obligations, input.plan.obligations);
  assert.deepEqual(task.scenarios, original.scenarios);
  assert.deepEqual(task.decisions, original.decisions);
  assert.equal(task.mode, original.mode);
  const history = JSON.parse(
    await readFile(join(root, 'clinx/tasks/change/revisions', saved.revision + '.json')),
  );
  assert.deepEqual(history.previous, original);
  assert.equal(history.reason, input.reason);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
  await assert.rejects(
    saveReviewPlan(root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
    /changed since inspection/,
  );
  assert.equal((await readdir(join(root, 'clinx/tasks/change/revisions'))).length, 1);
});

test('continuity-only agreement can gain explicit external requirements without inventing checks', async () => {
  const root = await fixture((c) => {
    c.checks = [];
  });
  const { claims, defaultClaim, obligations, ...original } = contract();
  await json(join(root, 'clinx/tasks/change/contract.json'), original);
  const input = await request(root);
  input.plan = {
    claims: ['observed'],
    defaultClaim: 'observed',
    obligations: [
      {
        id: 'device',
        description: 'Observed behavior on the target device',
        claims: ['observed'],
        external: 'Record actual device, build and interaction result',
      },
    ],
  };
  const preview = await previewReviewPlan(root, 'change', input);
  assert.deepEqual(preview.checks, []);
  await saveReviewPlan(root, 'change', { ...input, expectedPreviewDigest: preview.digest });
  assert.deepEqual((await reviewPlan(root, 'change')).task.obligations, input.plan.obligations);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'clinx.config.json'))).checks, []);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
});

test('invalid or incomplete plans and out-of-scope checks do not alter the task', async () => {
  const root = await fixture((c) => {
    c.sources.push({ id: 'other', path: '.', inputs: ['src'] });
    c.checks.push({ ...c.checks[0], id: 'other-check', source: 'other' });
  });
  await json(join(root, 'clinx/tasks/change/contract.json'), { ...contract(), sources: ['main'] });
  const input = await request(root),
    before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  assert.equal(
    (await reviewPlan(root, 'change')).checks.find((c) => c.id === 'other-check').inTaskScope,
    false,
  );
  const variations = [
    { ...input, reason: ' ' },
    { ...input, title: 'Must not edit intent' },
    { ...input, plan: { ...input.plan, defaultClaim: 'unknown' } },
    { ...input, plan: { ...input.plan, claims: ['local', 'consumer', 'uncovered'] } },
    { ...input, plan: { ...input.plan, claims: ['local', 'local'] } },
    ...['unknown', 'other-check'].map((id) => ({
      ...input,
      plan: {
        claims: ['local'],
        defaultClaim: 'local',
        obligations: [{ id: 'behavior', description: 'Behavior', claims: ['local'], checks: [id] }],
      },
    })),
    { ...input, plan: { ...input.plan, obligations: [] } },
  ];
  for (const candidate of variations)
    await assert.rejects(previewReviewPlan(root, 'change', candidate));
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('preview becomes unusable after draft, configuration or task edits; scenario references cannot silently disappear', async () => {
  const root = await fixture(),
    input = await request(root),
    preview = await previewReviewPlan(root, 'change', input);
  await assert.rejects(
    saveReviewPlan(root, 'change', {
      ...input,
      reason: 'Changed draft',
      expectedPreviewDigest: preview.digest,
    }),
    /Plan changed since inspection/,
  );
  await json(join(root, 'clinx.config.json'), { ...config(), checks: [] });
  await assert.rejects(
    saveReviewPlan(root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
    /configuration changed since inspection/,
  );
  await json(join(root, 'clinx.config.json'), config());
  const changed = {
    ...contract(),
    title: 'External writer preserved',
    scenarios: [
      {
        id: 'path',
        title: 'Path',
        surfaces: ['android'],
        entry: 'Screen',
        preconditions: [],
        steps: ['Open'],
        expected: ['Result'],
        recovery: 'Close',
        obligations: ['behavior'],
      },
    ],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), changed);
  await assert.rejects(
    saveReviewPlan(root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
    /agreement changed since inspection/,
  );
  const fresh = await request(root);
  fresh.plan.obligations[0].id = 'replacement';
  await assert.rejects(previewReviewPlan(root, 'change', fresh), /unknown scenario obligation/);
  assert.equal((await reviewPlan(root, 'change')).task.title, changed.title);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('plan endpoints share task-write permission but never check execution permission or other task scope', async (t) => {
  const root = await fixture(),
    input = await request(root);
  const read = await startReview(root, undefined, { allowChecks: true, allowFeedback: true });
  t.after(() => read.stop());
  assert.equal((await call(read, '/tasks/change/api/plan')).data.allowTaskWrites, false);
  assert.equal((await call(read, '/tasks/change/api/plan/preview', 'POST', input)).status, 403);
  const write = await startReview(root, 'change', { allowTaskWrites: true });
  t.after(() => write.stop());
  assert.equal(
    (await fetch(write.origin + '/plan')).headers.get('content-security-policy'),
    planPolicy,
  );
  assert.equal((await fetch(write.origin + '/api/plan')).status, 401);
  assert.equal((await call(write, '/tasks/other/api/plan')).status, 404);
  assert.equal(
    (await call(write, '/api/plan/preview', 'POST', input, { Origin: 'https://invalid.example' }))
      .status,
    403,
  );
  const preview = await call(write, '/api/plan/preview', 'POST', input);
  assert.equal(preview.status, 200);
  const saved = await call(write, '/api/plan', 'PATCH', {
    ...input,
    expectedPreviewDigest: preview.data.digest,
  });
  assert.equal(saved.status, 200);
  assert.equal((await call(write, '/api/executions', 'POST', {})).status, 403);
  assert.equal(
    (
      await call(write, '/api/plan', 'PATCH', {
        ...input,
        expectedPreviewDigest: preview.data.digest,
      })
    ).status,
    409,
  );
});

test('new requirements cannot reuse an earlier passing receipt as current acceptance', async () => {
  const root = await fixture();
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const input = await request(root);
  const preview = await previewReviewPlan(root, 'change', input);
  await saveReviewPlan(root, 'change', { ...input, expectedPreviewDigest: preview.digest });
  const view = cli(root, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(view.status, 0, view.err);
  assert.equal(view.out.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(view.out.delivery.receipt.verdict.decision, 'supported');
  assert.equal((await readdir(join(root, '.clinx/runs'))).length, 1);
});
