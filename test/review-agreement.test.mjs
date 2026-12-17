import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { fixture, contract, config, json, put } from './helpers.mjs';
import { reviewAgreement, saveReviewAgreement } from '../dist/review-agreement.js';
import { agreementHtml, agreementPolicy } from '../dist/review-agreement-ui.js';
import { startReview } from '../dist/review.js';
import { taskHandoff } from '../dist/task-handoff.js';
const edit = (id = 'new-task') => ({
  id,
  title: 'A real requested outcome',
  outcome: 'The requested behavior can be inspected',
  sources: ['main'],
  scope: ['Existing application behavior'],
  mode: 'implementation',
  invariants: ['Preserve other behavior'],
  authority: [],
  nonGoals: ['Deployment'],
});
const input = async (root, id) => {
  const meta = await reviewAgreement(root, id);
  return {
    expectedConfigDigest: meta.workspace.configDigest,
    expectedContractDigest: meta.contractDigest,
    edit: edit(id),
    ...(id ? { reason: 'New product requirement' } : {}),
  };
};
const call = async (s, path, method = 'GET', value, extra = {}) => {
  const response = await fetch(s.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + new URLSearchParams(new URL(s.url).hash.slice(1)).get('token'),
      Origin: s.origin,
      'Content-Type': 'application/json',
      ...extra,
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
};

test('agreement shells compile under their own CSP and contain no workspace data', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = agreementHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      agreementPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html, /Fixture change/);
  }
});
test('agreement inspection exposes bounded discovered files as suggestions without accepting them', async () => {
  const root = await fixture();
  await put(join(root, 'README.md'), 'Use this only as a reviewed navigation hint');
  const result = await reviewAgreement(root);
  assert.equal(result.discovery.executed, false);
  assert.ok(
    result.discovery.sources.some((source) =>
      source.index.some((item) => item.path === 'README.md'),
    ),
  );
  assert.equal(
    result.discovery.candidates.some((candidate) => candidate.readiness === 'not-checked'),
    true,
  );
});
test('new requirements retain supplied scope, have no invented plan, and retry without duplication', async () => {
  const root = await fixture(),
    request = await input(root);
  const saved = await saveReviewAgreement(root, undefined, request);
  assert.equal(saved.task, 'new-task');
  const file = join(root, saved.path),
    bytes = await readFile(file),
    task = JSON.parse(bytes);
  assert.deepEqual(task.sources, ['main']);
  assert.equal(task.claims, undefined);
  assert.equal(task.outcome, request.edit.outcome);
  assert.deepEqual(task.authority, []);
  assert.equal((await saveReviewAgreement(root, undefined, request)).alreadyRecorded, true);
  assert.deepEqual(await readFile(file), bytes);
  await assert.rejects(
    saveReviewAgreement(root, undefined, {
      ...request,
      edit: { ...request.edit, title: 'Different input' },
    }),
    /already exists/,
  );
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
  assert.deepEqual(await readdir(join(root, 'clinx/tasks/new-task')), ['contract.json']);
});
test('visual requirement references reach continuation and changed material invalidates preparation', async () => {
  const root = await fixture(),
    request = await input(root);
  await put(join(root, 'requirements.md'), 'Original product behavior, outside source inputs');
  request.edit.context = [
    { path: 'requirements.md', why: 'Product behavior and boundaries' },
    { source: 'main', path: 'src/input.txt', why: 'Current implementation' },
  ];
  const server = await startReview(root, undefined, { allowTaskWrites: true });
  try {
    assert.equal((await call(server, '/api/tasks', 'POST', request)).status, 200);
    const inspected = await call(server, '/tasks/new-task/api/agreement');
    assert.deepEqual(inspected.data.task.context, request.edit.context);
    const before = await taskHandoff(root, 'new-task');
    assert.deepEqual(before.snapshot.task.context, request.edit.context);
    assert.match(before.markdown, /Product behavior and boundaries/);
    assert.doesNotMatch(before.markdown, /Original product behavior, outside source inputs/);
    await put(join(root, 'requirements.md'), 'Revised product behavior');
    await assert.rejects(
      taskHandoff(root, 'new-task', { expectedDigest: before.digest }),
      /changed since inspection/,
    );
    assert.notEqual((await taskHandoff(root, 'new-task')).digest, before.digest);
  } finally {
    await server.stop();
  }
});
test('omitted reference edits preserve saved context while explicit removal repairs a missing reference with history', async () => {
  const root = await fixture();
  await put(join(root, 'design.md'), 'Original design');
  const original = { ...contract(), context: [{ path: 'design.md', why: 'Design decision' }] };
  await json(join(root, 'clinx/tasks/change/contract.json'), original);
  await saveReviewAgreement(root, 'change', await input(root, 'change'));
  assert.deepEqual((await reviewAgreement(root, 'change')).task.context, original.context);
  const request = await input(root, 'change');
  await unlink(join(root, 'design.md'));
  await assert.rejects(saveReviewAgreement(root, 'change', request), /ENOENT/);
  request.edit.context = [];
  await saveReviewAgreement(root, 'change', request);
  assert.deepEqual((await reviewAgreement(root, 'change')).task.context, []);
  const revisions = await readdir(join(root, 'clinx/tasks/change/revisions'));
  assert.equal(revisions.length, 2);
  for (const revision of revisions) {
    const saved = JSON.parse(
      await readFile(join(root, 'clinx/tasks/change/revisions', revision), 'utf8'),
    );
    assert.deepEqual(saved.previous.context, original.context);
  }
});
test('unreadable, escaping, duplicate and unselected-source references cannot publish a requirement', async () => {
  const root = await fixture();
  await symlink('src/input.txt', join(root, 'linked.txt'));
  const request = await input(root);
  for (const context of [
    [{ path: '../outside.md', why: 'Outside' }],
    [{ path: 'missing.md', why: 'Missing' }],
    [{ path: 'src', why: 'Directory' }],
    [{ path: 'linked.txt', why: 'Symlink' }],
    [{ source: 'other', path: 'src/input.txt', why: 'Unselected source' }],
    [
      { path: 'src/input.txt', why: 'First' },
      { path: 'src/input.txt', why: 'Duplicate' },
    ],
    [{ path: 'src/input.txt', why: ' ' }],
  ])
    await assert.rejects(
      saveReviewAgreement(root, undefined, { ...request, edit: { ...request.edit, context } }),
    );
  assert.deepEqual(await readdir(join(root, 'clinx/tasks')), ['change']);
  assert.equal(await readFile(join(root, 'src/input.txt'), 'utf8'), 'baseline');
});
test('revisions preserve hidden plans and references, archive the original and reject stale edits', async () => {
  const root = await fixture(),
    original = {
      ...contract(),
      decisions: [{ question: 'Where?', choice: 'Existing owner', basis: 'Current contract' }],
      scenarios: [
        {
          id: 'path',
          title: 'Consumer path',
          surfaces: ['web'],
          entry: 'Actual page',
          preconditions: ['Prepared test identity'],
          steps: ['Open'],
          expected: ['Expected result'],
          recovery: 'Stop owned session',
          obligations: ['behavior'],
        },
      ],
    };
  await json(join(root, 'clinx/tasks/change/contract.json'), original);
  const request = await input(root, 'change');
  await saveReviewAgreement(root, 'change', request);
  const updated = JSON.parse(
    await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'),
  );
  for (const key of ['claims', 'obligations', 'scenarios', 'decisions'])
    assert.deepEqual(updated[key], original[key]);
  assert.equal(updated.title, request.edit.title);
  const revisions = await readdir(join(root, 'clinx/tasks/change/revisions'));
  assert.equal(revisions.length, 1);
  const history = JSON.parse(
    await readFile(join(root, 'clinx/tasks/change/revisions', revisions[0]), 'utf8'),
  );
  assert.deepEqual(history.previous, original);
  assert.equal(history.reason, request.reason);
  await assert.rejects(saveReviewAgreement(root, 'change', request), /changed since inspection/);
  assert.equal((await readdir(join(root, 'clinx/tasks/change/revisions'))).length, 1);
});
test('changed source mappings and invalid edits do not change contracts or create tasks', async () => {
  const root = await fixture(),
    create = await input(root),
    revise = await input(root, 'change'),
    before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  for (const candidate of [
    { ...create, edit: { ...create.edit, sources: ['unknown'] } },
    { ...create, edit: { ...create.edit, id: '../escape' } },
    { ...create, edit: { ...create.edit, claims: ['invented'] } },
  ])
    await assert.rejects(saveReviewAgreement(root, undefined, candidate));
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const cfg = config();
  cfg.sources[0].path = 'different-checkout';
  await json(join(root, 'clinx.config.json'), cfg);
  await assert.rejects(saveReviewAgreement(root, undefined, create), /configuration changed since/);
  await assert.rejects(saveReviewAgreement(root, 'change', revise), /configuration changed since/);
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  assert.deepEqual(await readdir(join(root, 'clinx/tasks')), ['change']);
});
test('task writes are independently opt-in and retain the selected server scope', async (t) => {
  const root = await fixture(),
    request = await input(root);
  const read = await startReview(root, undefined, { allowFeedback: true });
  t.after(() => read.stop());
  assert.equal((await call(read, '/api/tasks', 'POST', request)).status, 403);
  assert.equal((await call(read, '/api/agreement')).data.allowTaskWrites, false);
  const writable = await startReview(root, undefined, { allowTaskWrites: true });
  t.after(() => writable.stop());
  assert.equal(
    (await fetch(writable.origin + '/new')).headers.get('content-security-policy'),
    agreementPolicy,
  );
  assert.equal(
    (await call(writable, '/api/tasks', 'POST', request, { Origin: 'https://invalid.example' }))
      .status,
    403,
  );
  assert.equal((await call(writable, '/api/tasks', 'POST', request)).status, 200);
  assert.equal((await call(writable, '/tasks/new-task/api/feedback', 'POST', {})).status, 403);
  assert.equal((await fetch(writable.origin + '/api/agreement')).status, 401);
  const fixed = await startReview(root, 'change', { allowTaskWrites: true });
  t.after(() => fixed.stop());
  assert.equal((await call(fixed, '/api/agreement')).data.task.id, 'change');
  assert.equal((await call(fixed, '/tasks/new-task/api/agreement')).status, 404);
  assert.notEqual((await call(fixed, '/api/tasks', 'POST', request)).status, 200);
  const revise = await input(root, 'change');
  assert.equal((await call(writable, '/tasks/change/api/agreement', 'PATCH', revise)).status, 200);
  assert.equal((await call(writable, '/tasks/change/api/agreement', 'PATCH', revise)).status, 409);
  assert.equal(
    (
      await call(writable, '/api/tasks', 'POST', {
        ...request,
        edit: { ...request.edit, title: 'conflict' },
      })
    ).status,
    409,
  );
});
