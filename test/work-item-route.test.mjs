import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, cli, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';

const originalItem = {
  id: 'interaction',
  title: 'List interaction',
  outcome: 'A readable list interaction for review',
  sources: ['main'],
  dependsOn: [],
};
async function setup(t, options = {}, fixed = false) {
  const root = await fixture();
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    workItems: [originalItem],
  });
  const server = await startReview(root, fixed ? 'change' : undefined, options);
  const location = new URL(server.url);
  t.after(async () => {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    base: location.origin + (fixed ? '' : '/tasks/change'),
    origin: location.origin,
    headers: {
      Authorization: 'Bearer ' + new URLSearchParams(location.hash.slice(1)).get('token'),
    },
  };
}
const get = (s, path) => fetch(s.base + path, { headers: s.headers });
const post = (s, path, input, headers = {}) =>
  fetch(s.base + path, {
    method: 'POST',
    headers: { ...s.headers, Origin: s.origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });
const definitionDraft = (state) => ({
  expectedConfigDigest: state.configDigest,
  expectedContractDigest: state.contractDigest,
  reason: 'Record the independent review work',
  workItems: [
    ...state.task.workItems,
    { ...originalItem, id: 'review', title: 'Review the interaction' },
  ],
});

test('work item metadata is authenticated and task-write access cannot be replaced by feedback access', async (t) => {
  const s = await setup(t, { allowFeedback: true });
  assert.equal((await fetch(s.base + '/api/work-items')).status, 401);
  const state = await (await get(s, '/api/work-items')).json();
  assert.equal(state.allowTaskWrites, false);
  assert.equal(state.items[0].item.id, 'interaction');
  assert.equal(state.items[0].readiness.state, 'available');
  assert.deepEqual(state.hostWork.records, []);
  assert.equal((await post(s, '/api/work-items/preview', definitionDraft(state))).status, 403);
  assert.equal((await post(s, '/api/work-items/save', {})).status, 403);
  assert.equal((await post(s, '/api/work-items/save?', {})).status, 403);
  assert.equal((await post(s, '/api/work-items/preview?', definitionDraft(state))).status, 403);
  assert.equal((await post(s, '/api/work-items/progress/save?item=interaction', {})).status, 403);
});

test('work item definition preview/save preserves contract identity and refuses a stale concurrent edit', async (t) => {
  const s = await setup(t, { allowTaskWrites: true });
  const state = await (await get(s, '/api/work-items')).json(),
    draft = definitionDraft(state);
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'), 'utf8');
  assert.equal(
    (await post(s, '/api/work-items/preview', draft, { Origin: 'https://example.invalid' })).status,
    403,
  );
  const previewResponse = await post(s, '/api/work-items/preview', draft);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.executed, false);
  assert.equal(await readFile(join(s.root, 'clinx/tasks/change/contract.json'), 'utf8'), before);
  const input = { ...draft, expectedPreviewDigest: preview.digest };
  assert.equal((await post(s, '/api/work-items/save', input)).status, 200);
  assert.equal((await post(s, '/api/work-items/save', input)).status, 409);
  const saved = await (await get(s, '/api/work-items')).json();
  assert.equal(saved.task.id, 'change');
  assert.deepEqual(
    saved.task.workItems.map((item) => item.id),
    ['interaction', 'review'],
  );
  assert.deepEqual(saved.task.obligations, state.task.obligations);
});

test('fixed-task routes and CLI retain the exact work item declaration', async (t) => {
  const s = await setup(t, {}, true);
  const state = await (await get(s, '/api/work-items')).json(),
    selection = state.items[0].selection;
  const query = new URLSearchParams({ workItem: JSON.stringify(selection) });
  const handoffResponse = await get(s, '/api/continuation?' + query);
  assert.equal(handoffResponse.status, 200);
  const handoff = await handoffResponse.json();
  assert.equal(handoff.snapshot.selectedWorkItem.selection.id, 'interaction');
  const result = cli(s.root, 'task', 'handoff', 'change', '--work-item', JSON.stringify(selection));
  assert.equal(result.status, 0, result.err);
  assert.deepEqual(result.out.snapshot.selectedWorkItem.selection, selection);
  const terminal = cli(
    s.root,
    'task',
    'continue',
    'change',
    '--host',
    'codex',
    '--source',
    'main',
    '--session',
    randomUUID(),
    '--work-item',
    JSON.stringify(selection),
  );
  assert.equal(terminal.status, 0, terminal.err);
  assert.ok(terminal.out.argv.includes('--work-item'));
  const stale = cli(
    s.root,
    'task',
    'handoff',
    'change',
    '--work-item',
    JSON.stringify({ ...selection, declarationDigest: 'a'.repeat(64) }),
  );
  assert.notEqual(stale.status, 0);
  const repeated = cli(
    s.root,
    'task',
    'handoff',
    'change',
    '--work-item',
    'not json',
    '--work-item',
    JSON.stringify(selection),
  );
  assert.notEqual(repeated.status, 0);
  assert.match(repeated.err, /Use --work-item only once/);
});

test('work item query ambiguity and path escapes are rejected', async (t) => {
  const s = await setup(t);
  for (const path of [
    '/api/work-items?item=interaction',
    '/api/work-items/progress',
    '/api/work-items/progress?item=interaction&item=other',
    '/api/work-items/progress?item=..%2Fother',
    '/api/work-items/progress/submission?item=interaction&id=not-a-uuid',
    '/api/continuation?workItem=%7B%7D&workItem=%7B%7D',
  ])
    assert.equal((await get(s, path)).status, 400, path);
});

test('progress writes retain their exact submission identity after later progress and source changes', async (t) => {
  const s = await setup(t, { allowTaskWrites: true });
  const endpoint = '/api/work-items/progress?item=interaction';
  const initial = await (await get(s, endpoint)).json();
  const input = {
    id: randomUUID(),
    expectedHead: initial.head,
    expectedBasisDigest: initial.basisDigest,
    state: 'blocked',
    actor: 'Fixture operator',
    summary: 'Waiting for actual deployment',
    next: 'Continue independent interaction review',
    blockers: ['Deployment is unavailable'],
  };
  const submit = (value) => post(s, '/api/work-items/progress/save?item=interaction', value);
  const response = await submit(input);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.record.trust, 'local-progress-not-attested');
  const exactPath =
    '/api/work-items/progress/submission?' +
    new URLSearchParams({ item: 'interaction', id: input.id });
  assert.deepEqual((await (await get(s, exactPath)).json()).record.input, input);
  const current = await (await get(s, endpoint)).json();
  const later = {
    ...input,
    id: randomUUID(),
    expectedHead: current.head,
    expectedBasisDigest: current.basisDigest,
    state: 'active',
    blockers: [],
    summary: 'Investigating the missing environment',
  };
  assert.equal((await submit(later)).status, 200);
  await put(join(s.root, 'src/input.txt'), 'source changed after original save');
  const replay = await submit(input);
  assert.equal(replay.status, 200);
  const recovered = await replay.json();
  assert.equal(recovered.alreadyRecorded, true);
  assert.equal(recovered.sha256, saved.sha256);
  const noRecord = await get(
    s,
    '/api/work-items/progress/submission?' +
      new URLSearchParams({ item: 'interaction', id: randomUUID() }),
  );
  assert.equal(noRecord.status, 404);
  assert.equal(
    (await submit({ ...input, summary: 'Different contents under the same request ID' })).status,
    409,
  );
});
