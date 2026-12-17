import assert from 'node:assert/strict';
import test from 'node:test';
import { Workspace } from '../dist/task.js';
import { initPersonal, initTeam } from '../dist/storage/access.js';
import { content, deliver, goal, personal, request, target } from './helpers.mjs';

const opening = (work = 'w', draft = goal) => request('open', { expected: 0, goal: draft }, work);
const changes = (db) =>
  db.transact('local', false, (tx) => tx.rows('SELECT total_changes() AS writes'));

test('opening previews touch no rows and project the full initial result before a later save', async (t) => {
  let now = 5000;
  const { api, database } = await personal(t, () => now);
  const command = opening('new', { ...goal, title: '  City navigation  ' });
  const before = await changes(database);
  const preview = await api.previewOpen(command);
  assert.deepEqual(await api.previewOpen(command), preview);
  assert.equal(preview.work.goal.title, 'City navigation');
  assert.equal(preview.work.updatedAt, now);
  assert.equal(preview.work.windowOpened, now);
  assert.equal(preview.action, 'deliver');
  assert.equal(preview.ready, false);
  assert.equal(preview.accepted, false);
  assert.equal(preview.required, 2);
  assert.equal(preview.passing, 0);
  assert.equal(
    preview.cells.every((cell) => cell.state === 'unknown'),
    true,
  );
  assert.deepEqual((await api.list()).items, []);
  await assert.rejects(api.result(command.work), { code: 'NOT_FOUND' });
  await assert.rejects(api.receipt(command.requestId), { code: 'NOT_FOUND' });
  assert.deepEqual(await changes(database), before);

  now += 10;
  const receipt = await api.apply(command);
  assert.equal(receipt.seq, 1);
  assert.equal(receipt.at, now);
  assert.deepEqual(await api.result(command.work), {
    ...preview,
    work: { ...preview.work, updatedAt: now, windowOpened: now },
  });
  assert.deepEqual(await api.apply(command), receipt);
  await assert.rejects(api.previewOpen(command), { code: 'REQUEST_REUSED' });
});

test('a preview cannot reserve work or reuse another request or a pending probe ID', async (t) => {
  const { api, database } = await personal(t);
  const losing = opening();
  const winner = opening('w', { ...goal, title: 'Another title' });
  await api.previewOpen(losing);
  const delivered = await deliver(api, await api.apply(winner));
  const reserved = request('reserve', {
    ...target(delivered),
    operation: 'observing',
    approval: content().configuration,
  });
  await api.reserveProbe(reserved);
  const before = await changes(database);
  await assert.rejects(api.previewOpen(losing), { code: 'EXISTS' });
  await assert.rejects(api.apply(losing), { code: 'EXISTS' });
  for (const requestId of [winner.requestId, reserved.requestId, reserved.operation])
    await assert.rejects(api.previewOpen({ ...opening('other'), requestId }), {
      code: 'REQUEST_REUSED',
    });
  assert.equal((await api.current('w')).pending.id, reserved.operation);
  assert.deepEqual(await changes(database), before);
  await initPersonal(database, 'separate');
  const separate = new Workspace(database, 'separate', { mode: 'personal' });
  assert.equal((await separate.previewOpen(winner)).work.project, 'separate');
});

test('preview rejects a build, non-opening commands, invalid goal scope and inaccessible assignees', async (t) => {
  const { api, database } = await personal(t);
  const before = await changes(database);
  await assert.rejects(api.previewOpen({ ...opening(), content: content() }), { code: 'INPUT' });
  await assert.rejects(api.previewOpen(request('claim', { expected: 0 })), { code: 'INPUT' });
  for (const bad of [
    { ...opening(), expected: 1 },
    opening('w', { ...goal, independent: true }),
    opening('w', { ...goal, checks: [] }),
    opening('w', { ...goal, combinations: [{ ...goal.combinations[0], checks: ['missing'] }] }),
    opening('w', { ...goal, reviewer: 'missing' }),
    opening('w', { ...goal, executor: 'missing' }),
  ]) {
    await assert.rejects(api.previewOpen(bad));
    await assert.rejects(api.apply(bad));
  }
  assert.deepEqual(await changes(database), before);
});

test('the preview is personal only and saving still checks live permissions', async (t) => {
  const { api, database } = await personal(t);
  const token = await initTeam(database, 'shared', 'admin');
  const team = new Workspace(database, 'shared', { mode: 'team', token });
  await assert.rejects(team.previewOpen(opening()), { code: 'ROLE' });
  const draft = opening();
  await api.previewOpen(draft);
  for (const roles of [['contributor'], ['reader']]) {
    await database.transact('local', true, (tx) =>
      tx.run(
        'UPDATE cx_members SET roles=$1 WHERE project=$2 AND actor=$3',
        JSON.stringify(roles),
        'local',
        'self',
      ),
    );
    await assert.rejects(api.previewOpen(draft), { code: 'FORBIDDEN' });
    await assert.rejects(api.apply(draft), { code: 'FORBIDDEN' });
  }
  await assert.rejects(api.receipt(draft.requestId), { code: 'NOT_FOUND' });
});
