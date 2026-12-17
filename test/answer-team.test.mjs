import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { digest, newId } from '../dist/identity.js';
import { prepareCommand } from '../dist/prepare.js';
import { TeamClient } from '../dist/remote.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { goal, open, request, temp } from './helpers.mjs';

const finding = {
  kind: 'explanation',
  summary: 'The next-page query omits the city',
  evidence: 'The saved request has a page number but no city',
  counterevidence: 'A saved first-page request includes both',
  unknowns: 'The browser version was not recorded',
  recheck: 'Compare both parameter sets in the same trace',
};
const patch = {
  kind: 'patch',
  summary: 'Keep the city in the next-page query',
  baseline: 'Search form at test revision B',
  diff: '--- a/form.js\n+++ b/form.js\n@@ -1 +1 @@\n-next(page);\n+next(page, city);\n',
  protected: 'Keep the requested page number',
  unverified: 'No commands or tests were run',
};

// Preparation is offline, even with a view supplied by a read-only member.
// Exercise the actual CLI without credentials or a connection to the service.
async function prepare(t, view, answer) {
  const cwd = temp(t);
  const home = join(cwd, 'unused');
  writeFileSync(join(cwd, 'view.json'), JSON.stringify(view));
  writeFileSync(join(cwd, 'answer.json'), JSON.stringify(answer));
  const requestId = newId();
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url)),
      'prepare',
      '--from',
      'view.json',
      '--reply',
      'answer.json',
      '--request',
      requestId,
      '--project',
      view.work.project,
      '--json',
    ],
    { cwd, timeout: 30000, env: { PATH: process.env.PATH, HOME: cwd, CLINX_HOME: home } },
  );
  assert.equal(existsSync(home), false);
  const prepared = JSON.parse(stdout);
  assert.deepEqual(prepared, {
    via: 'apply',
    project: view.work.project,
    command: {
      type: 'reply',
      work: view.work.work,
      rev: view.work.rev,
      expected: view.work.seq,
      requestId,
      answer,
    },
  });
  return prepared.command;
}

const pg = process.env.CLINX_TEST_POSTGRES;
test(
  (pg ? 'PostgreSQL' : 'SQLite') +
    ' team answers bind the current executor, scoped readers, replay and revision history',
  async (t) => {
    const db = pg ? await TeamDatabase.open(pg, true) : new LocalDatabase(temp(t));
    t.after(() => db.close());
    const project = newId();
    const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
    const server = await serve({ db, project, team: true });
    t.after(() => server.close());
    const member = async (who, role, limit) => {
      const { token } = await setMember(db, project, admin, who, [role], 0, limit);
      return new TeamClient(server.origin, project, token);
    };
    const author = await member('requester', 'contributor');
    const builder = await member('builder', 'contributor');
    const replacement = await member('other', 'contributor');
    const qa = await member('qa', 'reviewer');
    const initial = {
      ...goal,
      detail: 'Read-only investigation of missing rows',
      finish: 'diagnosis',
      executor: 'builder',
      reviewer: 'qa',
      independent: true,
      restrictions: [],
    };
    const opened = await open(author, initial);
    await author.apply(request('open', { expected: 0, goal: initial }, 'separate'));
    const guest = await member('guest', 'reader', { work: 'w', expiresAt: Date.now() + 120000 });
    const inspected = await guest.result('w');
    const cmd = await prepare(t, inspected, finding);
    assert.throws(() => prepareCommand(inspected, newId(), 'reply', patch), { code: 'FINISH' });
    await assert.rejects(guest.result('separate'), { code: 'NOT_FOUND' });
    await assert.rejects(guest.history('separate', 0), { code: 'NOT_FOUND' });
    for (const reader of [guest, qa])
      await assert.rejects(reader.apply(cmd), { code: 'FORBIDDEN' });
    for (const peer of [author, replacement])
      await assert.rejects(peer.apply(cmd), { code: 'ASSIGNMENT' });
    assert.equal((await author.result('w')).work.seq, opened.seq);
    const [receipt, replay] = await Promise.all([builder.apply(cmd), builder.apply(cmd)]);
    assert.deepEqual(receipt, replay);
    assert.deepEqual(await builder.receipt(cmd.requestId), receipt);
    await assert.rejects(guest.receipt(cmd.requestId), { code: 'NOT_FOUND' });
    await assert.rejects(
      builder.apply({ ...cmd, answer: { ...finding, unknowns: 'Other detail' } }),
      { code: 'REQUEST_REUSED' },
    );
    const current = await guest.result('w');
    assert.equal(current.action, 'read-answer');
    assert.equal(current.work.reply.digest, digest(finding));
    assert.equal(current.work.reply.by, 'builder');
    assert.equal(current.work.reply.event, receipt.seq);
    assert.deepEqual(current.answer, finding);
    assert.equal(current.accepted, false);
    assert.equal(current.passing, 0);
    const history = await guest.history('w', opened.seq);
    assert.deepEqual(history.items, [{ command: cmd, receipt }]);

    await setMember(db, project, admin, 'builder', [], 1);
    await assert.rejects(builder.apply(cmd), { code: 'UNAVAILABLE' });
    await assert.rejects(builder.receipt(cmd.requestId), { code: 'UNAVAILABLE' });
    await assert.rejects(builder.result('w'), { code: 'UNAVAILABLE' });
    assert.deepEqual((await qa.result('w')).answer, finding);
    const revised = await author.apply(
      request('revise', {
        expected: receipt.seq,
        reason: 'Hand off a text patch without execution',
        goal: {
          ...initial,
          detail: 'Only send me a diff. No edits.',
          finish: 'change',
          executor: 'other',
        },
      }),
    );
    const next = await guest.result('w');
    assert.equal(next.work.reply, undefined);
    assert.equal(next.answer, undefined);
    assert.equal(next.action, 'prepare-patch');
    await assert.rejects(replacement.apply(cmd), { code: 'STALE' });
    await assert.rejects(replacement.apply({ ...cmd, rev: revised.rev, expected: revised.seq }), {
      code: 'FINISH',
    });
    const change = prepareCommand(next, newId(), 'reply', patch).command;
    const delivered = await replacement.apply(change);
    const changed = await guest.result('w');
    assert.deepEqual(changed.answer, patch);
    assert.equal(changed.work.reply.by, 'other');
    assert.equal(changed.work.reply.event, delivered.seq);
    assert.equal(changed.work.candidate, null);
    assert.equal(changed.accepted, false);
    const log = await guest.history('w', 0);
    assert.deepEqual(
      log.items.filter((r) => r.command.type === 'reply'),
      [
        { command: cmd, receipt },
        { command: change, receipt: delivered },
      ],
    );
    await setMember(db, project, admin, 'guest', [], 1);
    await assert.rejects(guest.result('w'), { code: 'UNAVAILABLE' });
    await assert.rejects(guest.history('w', 0), { code: 'UNAVAILABLE' });
    assert.deepEqual((await qa.result('w')).answer, patch);
  },
);
