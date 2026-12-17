import assert from 'node:assert/strict';
import test from 'node:test';
import { newId } from '../dist/identity.js';
import { TeamClient } from '../dist/remote.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { Workspace } from '../dist/task.js';
import {
  content,
  deliver,
  goal,
  observe,
  open,
  personal,
  record,
  request,
  target,
  temp,
} from './helpers.mjs';

const issue = { combination: 'local', check: 'page', description: 'Unexpected row' };
const report = (api, r) => api.apply(request('feedback', { ...target(r), issue }, r.work));
const ids = (page) => page.items.map((w) => w.work);
const reported = { filter: 'reported', after: '' };
const incoming = { filter: 'incoming', after: '' };

test('my unresolved feedback follows revisions and new builds until each report is resolved', async (t) => {
  let now = 1000;
  const { api } = await personal(t, () => ++now);
  let r = await deliver(api, await open(api));
  r = await report(api, r);
  r = await report(api, r);
  const changeState = (type) =>
    api.apply(request(type, { expected: r.seq, reason: 'Pause and resume' }));
  r = await changeState('archive');
  assert.deepEqual(ids(await api.list(reported)), []);
  r = await changeState('reopen');
  r = await api.apply(
    request('revise', {
      expected: r.seq,
      goal: { ...goal, title: 'City search' },
      reason: 'Rename',
    }),
  );
  const revised = await api.list(reported);
  assert.deepEqual(ids(revised), ['w']);
  assert.deepEqual(await api.list(incoming), revised);
  assert.equal(revised.items[0].candidate, null);
  const build = content('second');
  r = await deliver(api, r, build);
  assert.equal((await api.list(reported)).items[0].candidate, r.candidate);
  async function resolve(type) {
    const view = await api.result('w');
    return api.apply(
      request(type, {
        ...target(r),
        issueId: view.issues.find((i) => !i.resolved).id,
        evidence: view.evidence,
        reason: 'Reviewed the updated result',
      }),
    );
  }
  r = await resolve('withdraw');
  assert.deepEqual(ids(await api.list(reported)), ['w']);
  r = await record(api, r, [observe(build, 'page', 'pass', ++now)]);
  await resolve('close');
  assert.deepEqual(ids(await api.list(reported)), []);
  assert.deepEqual(ids(await api.list(incoming)), []);
  assert.deepEqual(ids(await api.list({ filter: 'mine' })), ['w']);
});

async function setup(t, clock = () => 1000) {
  const db = process.env.CLINX_TEST_POSTGRES
    ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
    : new LocalDatabase(temp(t));
  t.after(() => db.close());
  async function team() {
    const project = newId();
    const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
    async function member(actor, roles, epoch = 0, limit) {
      const { token } = await setMember(db, project, admin, actor, roles, epoch, limit);
      return { token, api: new Workspace(db, project, { mode: 'team', token }, clock) };
    }
    const author = await member('builder', ['contributor']);
    const qa = await member('qa', ['reviewer']);
    const other = await member('QA', ['reviewer']);
    const create = (work) =>
      author.api.apply(
        request(
          'open',
          {
            expected: 0,
            goal: { ...goal, independent: true, executor: 'builder', reviewer: 'QA' },
            content: content(),
          },
          work,
        ),
      );
    return { project, create, author, qa, other, member };
  }
  return { db, team };
}

test('reported filters by project and reporter before paging, including restricted team access', async (t) => {
  const { db, team } = await setup(t);
  const { project, create, qa, other, member } = await team();
  const separate = await team();
  await report(separate.qa.api, await separate.create('a'));
  await report(other.api, await create('a'));
  await report(qa.api, await report(qa.api, await create('b')));
  await create('c');
  await report(qa.api, await create('d'));
  const first = await qa.api.list({ ...reported, limit: 1 });
  assert.deepEqual(ids(first), ['b']);
  assert.ok(first.next);
  const second = await qa.api.list({ ...reported, limit: 1, after: first.next });
  assert.deepEqual(ids(second), ['d']);
  assert.equal(second.next, null);
  assert.deepEqual(ids(await other.api.list(reported)), ['a']);
  assert.deepEqual(ids(await qa.api.list({ filter: 'mine' })), []);
  const server = await serve({ db, project, team: true });
  t.after(() => server.close());
  const remote = (token) => new TeamClient(server.origin, project, token);
  assert.deepEqual(ids(await remote(qa.token).list(reported)), ['b', 'd']);
  const limited = await member('qa', ['reviewer'], 1, { work: 'd', expiresAt: Date.now() + 60000 });
  await assert.rejects(remote(qa.token).list(reported), { code: 'UNAVAILABLE' });
  assert.deepEqual(ids(await remote(limited.token).list(reported)), ['d']);
});

test('incoming follows the current executor across revisions, retests and resolution', async (t) => {
  let now = 1000;
  const { team } = await setup(t, () => ++now);
  const { create, author, qa, other, member } = await team();
  const next = await member('Builder', ['contributor']);
  const verifier = await member('observer', ['verifier']);
  const inbox = async (user) => ids(await user.api.list(incoming));
  let r = await report(qa.api, await create('w'));
  assert.deepEqual(await inbox(author), ['w']);
  assert.deepEqual(await inbox(qa), []);
  assert.deepEqual(await inbox(other), []);
  assert.deepEqual(await inbox(next), []);
  r = await author.api.apply(
    request('revise', {
      expected: r.seq,
      goal: { ...goal, independent: true, executor: 'Builder', reviewer: 'QA' },
      reason: 'Hand off to a different engineer',
    }),
  );
  assert.deepEqual(await inbox(author), []);
  assert.deepEqual(await inbox(next), ['w']);
  assert.equal((await next.api.list(incoming)).items[0].candidate, null);
  const updated = content('second');
  r = await deliver(next.api, r, updated);
  assert.equal((await next.api.list(incoming)).items[0].candidate, r.candidate);
  const resolve = async (type) => {
    const view = await qa.api.result('w');
    return qa.api.apply(
      request(type, {
        ...target(r),
        evidence: view.evidence,
        issueId: view.issues.find((i) => !i.resolved).id,
        reason: 'Checked the reported steps',
      }),
    );
  };
  r = await record(verifier.api, r, [observe(updated, 'page', 'pass', ++now)]);
  assert.deepEqual(await inbox(next), ['w']);
  r = await resolve('close');
  assert.deepEqual(await inbox(next), []);
  r = await report(qa.api, r);
  assert.deepEqual(await inbox(next), ['w']);
  r = await author.api.apply(request('archive', { expected: r.seq, reason: 'Pause' }));
  assert.deepEqual(await inbox(next), []);
  r = await author.api.apply(request('reopen', { expected: r.seq, reason: 'Continue' }));
  assert.deepEqual(await inbox(next), ['w']);
  await resolve('withdraw');
  assert.deepEqual(await inbox(next), []);
});

test('incoming filters by project and grant before paging remote work with multiple reports', async (t) => {
  const { db, team } = await setup(t);
  const { project, create, author, qa, other, member } = await team();
  const separate = await team();
  await report(separate.qa.api, await separate.create('a'));
  await create('a');
  const works = Array.from({ length: 43 }, (_, i) => 'w' + String(i).padStart(2, '0'));
  for (const work of works) {
    const r = await report(qa.api, await create(work));
    if (work === 'w00') await report(other.api, r);
  }
  const server = await serve({ db, project, team: true });
  t.after(() => server.close());
  const remote = (user) => new TeamClient(server.origin, project, user.token);
  const first = await remote(author).list(incoming);
  assert.deepEqual(ids(first), works.slice(0, 40));
  assert.ok(first.next);
  const second = await remote(author).list({ ...incoming, after: first.next });
  assert.deepEqual(ids(second), works.slice(40));
  assert.equal(second.next, null);
  assert.deepEqual(ids(await remote(other).list(incoming)), []);
  const limited = await member('builder', ['reader'], 1, {
    work: 'w42',
    expiresAt: Date.now() + 60000,
  });
  await assert.rejects(remote(author).list(incoming), { code: 'UNAVAILABLE' });
  const restricted = await remote(limited).list(incoming);
  assert.deepEqual(ids(restricted), ['w42']);
  assert.equal(restricted.next, null);
});
