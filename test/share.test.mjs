import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '../dist/server.js';
import { TeamClient } from '../dist/remote.js';
import { share } from '../dist/share.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { snapshot } from '../dist/operations/snapshot.js';
import { inspectSnapshot } from '../dist/operations/health.js';
import { open, deliver, content, goal, personal, request, target } from './helpers.mjs';

test('one reviewed team delivery is atomic. Local notes, identity, decisions and original preview stay on the device', async (t) => {
  const { api, database, dir } = await personal(t);
  const p = 'team',
    admin = { mode: 'team', token: await initTeam(database, p, 'lead') };
  const { token } = await setMember(database, p, admin, 'maker', ['contributor'], 0);
  const { token: other } = await setMember(database, p, admin, 'qa', ['reviewer'], 0);
  const server = await serve({ db: database, team: true, project: p });
  t.after(() => server.close());
  const { origin } = server;
  const local = await deliver(api, await open(api, { ...goal, detail: 'private-material' }), {
    ...content(),
    label: 'private-name',
    summary: 'private-note',
    preview: 'http://127.0.0.1/private',
  });
  const plan = {
    origin,
    from: 'w',
    destination: p,
    requestId: 'one',
    work: 'public',
    goal: { ...goal, executor: 'maker', reviewer: 'qa', independent: true },
    label: 'release',
    summary: 'For review',
  };
  const view = await share(api, plan);
  assert.ok(!JSON.stringify(view.send).includes('private'));
  assert.equal(
    (await new TeamClient(origin, p, other).list({ filter: 'all', after: '' })).items.length,
    0,
  );
  await assert.rejects(
    share(api, { ...plan, summary: 'edited' }, view.digest, token),
    (e) => e.code === 'STALE',
  );
  await assert.rejects(share(api, plan, view.digest, other), (e) => e.code === 'ASSIGNMENT');
  await api.apply(
    request('feedback', {
      ...target(local),
      issue: { combination: 'local', check: 'page', description: 'private-comment' },
    }),
  );
  await assert.rejects(share(api, plan, view.digest, token), (e) => e.code === 'STALE');
  const { digest, openLocalFeedback } = await share(api, plan);
  assert.equal(openLocalFeedback, 1);
  const r = await share(api, plan, digest, token);
  assert.equal(r.seq, 1);
  assert.equal(r.candidate, local.candidate);
  assert.deepEqual(await share(api, plan, digest, token), r);
  const author = new TeamClient(origin, p, token),
    qa = new TeamClient(origin, p, other);
  assert.deepEqual(await author.receipt('one'), r);
  const result = await qa.result('public');
  assert.equal(result.accepted, false);
  assert.equal(result.passing, 0);
  assert.equal(result.issues.length, 0);
  const history = await qa.history('public', 0);
  assert.equal(history.items.length, 1);
  assert.ok(!JSON.stringify(history).includes('private'));
  const wrong = new TeamClient(origin, 'foreign', token);
  await assert.rejects(wrong.result('public'), (e) => e.code === 'UNAVAILABLE');
  await assert.rejects(
    wrong.apply({ ...view.send.command, work: 'other', requestId: 'two' }),
    (e) => e.code === 'UNAVAILABLE',
  );
  const bin = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
  const cli = async (args, env) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [bin, ...args, '--json'], {
          cwd: dir,
          env: { PATH: process.env.PATH, HOME: dir, CLINX_TOKEN: token, CLINX_HOME: dir, ...env },
          timeout: 20000,
        })
      ).stdout,
    );
  writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
  assert.deepEqual(await cli(['share', '--file', 'plan.json', '--approve', digest]), r);
  assert.equal(
    (await cli(['show', 'public', '--project', p], { CLINX_TEAM_ORIGIN: origin })).work.candidate,
    local.candidate,
  );
  await setMember(database, p, admin, 'maker', [], 1);
  await assert.rejects(author.receipt('one'), (e) => e.code === 'UNAVAILABLE');
  assert.equal(inspectSnapshot(await snapshot({ state: dir })).workItems, 2);
});
