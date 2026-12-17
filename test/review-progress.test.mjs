import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, put } from './helpers.mjs';
import { checkpoint, listTasks, reviewTaskProgress, saveTaskProgress } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { startReview } from '../dist/review.js';

const note = () => ({
  focus: 'build',
  state: 'handoff',
  summary: 'Added empty-state behavior',
  next: 'Verify keyboard navigation',
  blockers: [],
});
const request = (data, changes = {}) => ({
  expectedSequence: data.expectedSequence,
  expectedPreviousDigest: data.expectedPreviousDigest,
  expectedBindingDigest: data.expectedBindingDigest,
  note: { ...note(), ...changes },
});

test('saving progress uses the existing checkpoint, task queue and prepared handoff without changing the agreement', async () => {
  const root = await fixture(),
    agreement = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const preview = await reviewTaskProgress(root, 'change');
  assert.equal(preview.checkpoint, null);
  const saved = await saveTaskProgress(root, 'change', request(preview));
  assert.equal(saved.checkpoint.sequence, 1);
  assert.equal(saved.alreadyRecorded, false);
  assert.deepEqual((await reviewTaskProgress(root, 'change')).checkpoint.note, note());
  const tasks = await listTasks(root);
  assert.equal(tasks.tasks[0].checkpoint.next, note().next);
  const handoff = await taskHandoff(root, 'change', {});
  assert.deepEqual(handoff.snapshot.checkpoint.note, note());
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), agreement);
});

test('a lost save response can be checked after source changes without appending a duplicate', async () => {
  const root = await fixture(),
    input = request(await reviewTaskProgress(root, 'change'));
  const first = await saveTaskProgress(root, 'change', input);
  await put(join(root, 'src/input.txt'), 'later code');
  const retry = await saveTaskProgress(root, 'change', input);
  assert.equal(retry.alreadyRecorded, true);
  assert.deepEqual(retry.checkpoint, first.checkpoint);
  assert.deepEqual(await readdir(join(root, 'clinx/tasks/change/checkpoints')), ['00000001.json']);
});

test('concurrent progress and a changed source reject stale writes while retaining previous records', async () => {
  const root = await fixture(),
    initial = request(await reviewTaskProgress(root, 'change'));
  await saveTaskProgress(root, 'change', initial);
  await assert.rejects(
    saveTaskProgress(root, 'change', {
      ...initial,
      note: { ...note(), summary: 'Competing editor' },
    }),
    /progress changed since/,
  );
  const current = request(await reviewTaskProgress(root, 'change'));
  await put(join(root, 'src/input.txt'), 'updated source');
  await assert.rejects(saveTaskProgress(root, 'change', current), /inputs changed since/);
  assert.equal((await reviewTaskProgress(root, 'change')).expectedSequence, 1);
});

test('same-sequence replacement, unreadable newest record and invalid blocked notes cannot be silently saved', async () => {
  const root = await fixture();
  const first = await checkpoint(await openWorkspace(root), 'change', note());
  const input = request(await reviewTaskProgress(root, 'change'));
  const path = join(root, first.path);
  await writeFile(
    path,
    JSON.stringify({ ...first.checkpoint, note: { ...note(), summary: 'Replaced record' } }),
  );
  await assert.rejects(saveTaskProgress(root, 'change', input), /progress changed since/);
  await writeFile(path, 'invalid');
  await assert.rejects(reviewTaskProgress(root, 'change'), /Latest progress record is unreadable/);
  await assert.rejects(saveTaskProgress(root, 'change', input), /progress changed since/);
  await assert.rejects(
    saveTaskProgress(root, 'change', { ...input, note: { ...note(), state: 'blocked' } }),
    /concrete blocker/,
  );
  assert.equal(await readFile(path, 'utf8'), 'invalid');
});

test('progress HTTP uses task-write permission, token and origin, with conflicts reported as 409', async () => {
  const root = await fixture();
  for (const allowTaskWrites of [false, true]) {
    const server = await startReview(root, undefined, { allowTaskWrites });
    const token = new URL(server.url).hash.slice('#token='.length);
    const call = (method, body, headers = {}) =>
      fetch(server.origin + '/tasks/change/api/progress', {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          Origin: server.origin,
          'Content-Type': 'application/json',
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    try {
      const preview = await (await call('GET')).json();
      assert.equal(preview.allowTaskWrites, allowTaskWrites);
      const input = request(preview);
      assert.equal((await call('POST', input, { Authorization: '' })).status, 401);
      assert.equal((await call('POST', input, { Origin: 'http://unrelated.invalid' })).status, 403);
      const saved = await call('POST', input);
      assert.equal(saved.status, allowTaskWrites ? 200 : 403);
      if (allowTaskWrites) {
        assert.equal((await (await call('POST', input)).json()).alreadyRecorded, true);
        assert.equal(
          (await call('POST', { ...input, note: { ...note(), summary: 'Another edit' } })).status,
          409,
        );
        const page = await (await fetch(server.origin + '/tasks/change/')).text();
        assert.match(page, /id="progress-form"/);
      }
    } finally {
      await server.stop();
    }
  }
});

test('declared responsibility follows progress into the queue, search and AI handoff; omission preserves and empty clears', async () => {
  const root = await fixture();
  const roles = { owner: 'Mira', reviewer: 'Quality team', recipient: 'Nico' };
  const first = await saveTaskProgress(
    root,
    'change',
    request(await reviewTaskProgress(root, 'change'), {
      responsibility: { ...roles, owner: ' Mira ' },
    }),
  );
  assert.deepEqual(first.checkpoint.note.responsibility, roles);
  assert.deepEqual((await listTasks(root)).tasks[0].checkpoint.responsibility, roles);
  const { searchTasks } = await import('../dist/task.js');
  assert.deepEqual(
    (await searchTasks(root, 'Mira Nico')).tasks.map((t) => t.id),
    ['change'],
  );
  const handoff = await taskHandoff(root, 'change', {});
  assert.deepEqual(handoff.snapshot.checkpoint.note.responsibility, roles);
  assert.match(handoff.markdown, /Quality team/);
  const omitted = request(await reviewTaskProgress(root, 'change'), {
    summary: 'Reviewed keyboard flow',
  });
  const saved = await saveTaskProgress(root, 'change', omitted);
  assert.deepEqual(saved.checkpoint.note.responsibility, roles);
  const retry = await saveTaskProgress(root, 'change', omitted);
  assert.equal(retry.alreadyRecorded, true);
  assert.deepEqual(retry.checkpoint, saved.checkpoint);
  await saveTaskProgress(
    root,
    'change',
    request(await reviewTaskProgress(root, 'change'), { responsibility: {} }),
  );
  assert.deepEqual((await reviewTaskProgress(root, 'change')).checkpoint.note.responsibility, {});
  assert.equal((await searchTasks(root, 'Mira')).tasks.length, 0);
});

test('omitted responsibility cannot acknowledge a competing assignment as the original lost save', async () => {
  for (const withPrior of [false, true]) {
    const root = await fixture();
    if (withPrior)
      await checkpoint(await openWorkspace(root), 'change', {
        ...note(),
        responsibility: { owner: 'Original' },
      });
    const input = request(await reviewTaskProgress(root, 'change'));
    await saveTaskProgress(root, 'change', {
      ...input,
      note: { ...input.note, responsibility: { owner: 'Another owner' } },
    });
    await assert.rejects(saveTaskProgress(root, 'change', input), /progress changed since/);
    assert.equal(
      (await reviewTaskProgress(root, 'change')).checkpoint.note.responsibility.owner,
      'Another owner',
    );
  }
});

test('lost omitted-role saves require the original readable basis; damaged newest records never inherit old roles', async () => {
  const root = await fixture();
  await checkpoint(await openWorkspace(root), 'change', {
    ...note(),
    responsibility: { owner: 'Original' },
  });
  const input = request(await reviewTaskProgress(root, 'change'));
  await saveTaskProgress(root, 'change', input);
  await writeFile(join(root, 'clinx/tasks/change/checkpoints/00000001.json'), '{broken');
  await assert.rejects(saveTaskProgress(root, 'change', input), /progress changed since/);
  await writeFile(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), '{broken');
  const recovered = await checkpoint(await openWorkspace(root), 'change', note());
  assert.equal(recovered.checkpoint.sequence, 3);
  assert.equal(Object.hasOwn(recovered.checkpoint.note, 'responsibility'), false);
  assert.ok(recovered.previousCheckpointIssues.length);
});

test('responsibility validates only bounded single-line labels and cannot add permissions or approval', async () => {
  const root = await fixture(),
    input = request(await reviewTaskProgress(root, 'change'));
  for (const responsibility of [
    null,
    [],
    { owner: '' },
    { owner: '   ' },
    { owner: 'x'.repeat(161) },
    { owner: 'a\nb' },
    { owner: 'a\u2028b' },
    { reviewer: 123 },
    { approved: true },
    { owner: 'Mira', permissions: ['execute'] },
  ]) {
    await assert.rejects(
      saveTaskProgress(root, 'change', { ...input, note: { ...input.note, responsibility } }),
    );
  }
  assert.equal((await reviewTaskProgress(root, 'change')).checkpoint, null);
});
