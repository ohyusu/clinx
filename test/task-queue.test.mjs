import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, symlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { checkpoint, listTasks, searchTasks, showTask } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';

async function sample(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { checkpoint: note } = await checkpoint(await openWorkspace(root), 'change', {
    focus: 'build',
    state: 'blocked',
    summary: 'Waiting for an interface decision',
    next: 'Review the declared interface',
    blockers: ['Missing interface decision'],
  });
  return { root, note };
}

test('queue filters cross nonmatching batches and combine text with exact recorded state', async (t) => {
  const { root, note } = await sample(t);
  for (let n = 0; n < 205; n++) {
    const id = 'item-' + String(n).padStart(3, '0');
    await json(join(root, 'clinx/tasks', id, 'contract.json'), { ...contract(), id });
    if (n === 204)
      await json(join(root, 'clinx/tasks', id, 'checkpoints/00000001.json'), {
        ...note,
        taskId: id,
        note: { ...note.note, state: 'handoff', next: 'Review the prepared interface' },
      });
  }
  await put(join(root, 'clinx.config.json'), '{broken configuration is irrelevant to listing');
  const first = await searchTasks(root, '', { state: 'handoff', limit: 1 });
  assert.equal(first.search.scanned, 200);
  assert.equal(first.search.state, 'handoff');
  assert.equal(first.tasks.length, 0);
  assert.ok(first.nextAfter);
  const second = await searchTasks(root, 'ＰＲＥＰＡＲＥＤ interface', {
    state: 'handoff',
    after: first.nextAfter,
    limit: 1,
  });
  assert.deepEqual(
    second.tasks.map((task) => task.id),
    ['item-204'],
  );
  assert.equal(second.nextAfter, null);
  assert.equal(second.search.scanned, 6);
  assert.equal((await searchTasks(root, 'prepared', { state: 'blocked' })).tasks.length, 0);
  assert.deepEqual(await readdir(join(root, '.clinx')), []);
});

test('queue excerpts stay bounded while searching full next steps and omitted blockers', async (t) => {
  const { root, note } = await sample(t);
  const long = 'x'.repeat(319) + '🚀' + 'x'.repeat(500) + ' deep-needle';
  await json(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), {
    ...note,
    sequence: 2,
    note: {
      ...note.note,
      summary: long,
      next: long,
      blockers: [long, long, long, 'hidden-blocker-marker', long],
    },
  });
  const result = await searchTasks(root, 'hidden-blocker-marker deep-needle', { state: 'blocked' });
  assert.equal(result.tasks.length, 1);
  const preview = result.tasks[0].checkpoint;
  assert.equal(preview.shortened, true);
  assert.equal(preview.blockersOmitted, 2);
  assert.equal(preview.blockers.length, 3);
  assert.ok(preview.next.length <= 321);
  assert.doesNotMatch(preview.next, /deep-needle/);
  assert.equal(preview.next.isWellFormed(), true);
  assert.equal((await showTask(root, 'change')).checkpoint.note.next, long);
  const listed = await listTasks(root);
  assert.ok(Buffer.byteLength(JSON.stringify(listed.tasks)) < 256 * 1024);
  assert.equal(listed.tasks[0].checkpoint.next, preview.next);
});

test('queue readability errors never fall back to old states or become missing handoffs', async (t) => {
  const { root } = await sample(t);
  await put(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), '{broken');
  await json(join(root, 'clinx/tasks/fresh/contract.json'), { ...contract(), id: 'fresh' });
  await symlink(join(root, 'clinx/tasks/fresh'), join(root, 'clinx/tasks/linked'));
  assert.deepEqual((await searchTasks(root, '', { state: 'blocked' })).tasks, []);
  assert.deepEqual(
    (await searchTasks(root, '', { state: 'unknown' })).tasks.map((task) => task.id),
    ['fresh'],
  );
  const damaged = await searchTasks(root, '', { state: 'attention' });
  assert.deepEqual(
    damaged.tasks.map((task) => task.id),
    ['change', 'linked'],
  );
  assert.equal(damaged.search.unreadable, 2);
  assert.equal(damaged.tasks[0].checkpoint, null);
  assert.equal(damaged.tasks[0].title, 'Fixture change');
});

test('invalid state, empty searches and unsafe cursors fail without creating work', async (t) => {
  const { root } = await sample(t);
  for (const state of ['all', '', 'complete', '../blocked', null])
    await assert.rejects(searchTasks(root, '', { state }));
  await assert.rejects(searchTasks(root, ''));
  await assert.rejects(searchTasks(root, '', { state: 'active', after: '../escape' }));
  await assert.rejects(searchTasks(root, '\u0000', { state: 'active' }));
  assert.deepEqual(await readdir(join(root, '.clinx')), []);
});
