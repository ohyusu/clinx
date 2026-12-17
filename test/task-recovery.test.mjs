import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, readFile, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { listTasks, searchTasks } from '../dist/task.js';
import { addEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import { startReview } from '../dist/review.js';

async function lost(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const saved = await addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'fixture',
    method: 'tool',
    target: { identity: 'local fixture', revision: 'one' },
    outcome: 'inconclusive',
    summary: 'Historical observation, not current acceptance',
    artifacts: [{ path: 'src/input.txt', description: 'Original input' }],
    limitations: [],
  });
  await rm(join(root, 'clinx'), { recursive: true });
  await rm(join(root, 'clinx.config.json'));
  return { root, saved };
}

test('task discovery retains exact historical identity after contract and configuration loss', async (t) => {
  const { root, saved } = await lost(t);
  const before = await readFile(join(root, saved.path));
  const result = await listTasks(root);
  assert.equal(result.nextAfter, null);
  assert.equal(result.tasks.length, 1);
  const item = result.tasks[0];
  assert.equal(item.id, 'change');
  assert.equal(item.title, null);
  assert.equal(item.mode, null);
  assert.equal(item.checkpoint, null);
  assert.equal(item.recovery.state, 'missing-contract');
  assert.deepEqual(
    item.recovery.records.map((r) => [r.kind, r.path]),
    [['observation', saved.path]],
  );
  assert.equal((await searchTasks(root, 'change', { state: 'attention' })).tasks.length, 1);
  assert.equal((await searchTasks(root, '', { state: 'unknown' })).tasks.length, 0);
  assert.equal(cli(root, 'task', 'list').out.tasks[0].recovery.state, 'missing-contract');
  const server = await startReview(root);
  t.after(() => server.stop());
  const url = new URL(server.url);
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
  };
  assert.equal((await fetch(url.origin + '/api/tasks')).status, 401);
  const http = await (await fetch(url.origin + '/api/tasks', { headers })).json();
  assert.deepEqual(http.tasks, result.tasks);
  await assert.rejects(readFile(join(root, 'clinx/tasks/change/contract.json')), {
    code: 'ENOENT',
  });
  assert.deepEqual(await readFile(join(root, saved.path)), before);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('delivery-delegations'));
});

test('a current requirement wins over historical metadata and is not duplicated', async (t) => {
  const { root } = await lost(t);
  await json(join(root, 'clinx/tasks/change/contract.json'), contract());
  const result = await listTasks(root);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].title, 'Fixture change');
  assert.equal(result.tasks[0].recovery, undefined);
});

test('malformed current requirements do not fall back to a historical version', async (t) => {
  const { root } = await lost(t);
  await put(join(root, 'clinx/tasks/change/contract.json'), '{broken');
  const item = (await listTasks(root)).tasks[0];
  assert.equal(item.title, null);
  assert.equal(item.recovery, undefined);
  assert.equal(item.issues.length, 1);
});

test('mismatching and malformed history is visible without asserting a recovered task', async (t) => {
  const { root, saved } = await lost(t);
  await json(join(root, saved.path), { ...saved.record, taskId: 'another-task' });
  const item = (await listTasks(root)).tasks[0];
  assert.equal(item.recovery.state, 'unverified-history');
  assert.equal(item.recovery.records.length, 0);
  assert.equal(item.recovery.issues.length, 1);
  await put(join(root, saved.path), '{private invalid payload');
  assert.doesNotMatch(JSON.stringify(await listTasks(root)), /private invalid payload/);
});

test('empty archive directories and notes-only tasks do not imply a lost contract', async (t) => {
  const { root } = await lost(t);
  await rm(join(root, '.clinx/evidence'), { recursive: true });
  await mkdir(join(root, '.clinx/evidence/empty'), { recursive: true });
  assert.deepEqual((await listTasks(root)).tasks, []);
  await put(join(root, 'clinx/tasks/notes/README.md'), 'A deliberately document-only task');
  const item = (await listTasks(root)).tasks[0];
  assert.equal(item.id, 'notes');
  assert.equal(item.recovery, undefined);
  assert.match(item.issues[0].error, /notes-only/);
});

test('history discovery rejects escaping symlinks and does not report an empty success', async (t) => {
  const { root, saved } = await lost(t);
  const outside = await fixture();
  t.after(() => rm(outside, { recursive: true, force: true }));
  await rm(join(root, '.clinx/evidence'), { recursive: true });
  await symlink(outside, join(root, '.clinx/evidence'));
  const page = await listTasks(root);
  assert.equal(page.tasks.length, 0);
  assert.equal(page.issues.length, 1);
  assert.equal(page.issues[0].path, '.clinx/evidence');
  assert.doesNotMatch(JSON.stringify(page), new RegExp(saved.record.observation.summary));
});

test('lexical pages merge current and historical tasks without losing empty-directory cursors', async (t) => {
  const { root, saved } = await lost(t);
  await mkdir(join(root, '.clinx/evidence/a-empty'), { recursive: true });
  await json(join(root, 'clinx/tasks/b-current/contract.json'), { ...contract(), id: 'b-current' });
  const first = await listTasks(root, { limit: 1 });
  assert.deepEqual(first.tasks, []);
  assert.equal(first.nextAfter, 'a-empty');
  const second = await listTasks(root, { limit: 1, after: first.nextAfter });
  assert.deepEqual(
    second.tasks.map((t) => t.id),
    ['b-current'],
  );
  const third = await listTasks(root, { limit: 1, after: second.nextAfter });
  assert.deepEqual(
    third.tasks.map((t) => t.id),
    ['change'],
  );
  assert.equal(third.nextAfter, null);
  assert.equal(third.tasks[0].recovery.records[0].path, saved.path);
});

test('unsafe task directory names remain diagnostics instead of failing the whole page', async (t) => {
  const { root } = await lost(t);
  await put(join(root, 'clinx/tasks/bad name/README.md'), 'not a valid CLI task');
  const page = await listTasks(root);
  assert.deepEqual(
    page.tasks.map((t) => t.id),
    ['bad name', 'change'],
  );
  assert.match(page.tasks[0].issues[0].error, /Invalid task ID/);
});
