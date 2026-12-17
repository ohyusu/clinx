import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearsal } from '../dist/context/rehearsal.js';
import { digest, newId } from '../dist/identity.js';
import { initPersonal, initTeam, setMember } from '../dist/storage/access.js';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { Workspace } from '../dist/task.js';
import { content, goal, observe, opinion, request, target, temp } from './helpers.mjs';

async function setup(t) {
  const db = process.env.CLINX_TEST_POSTGRES
    ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
    : new LocalDatabase(temp(t));
  t.after(() => db.close());
  let time = 1000;
  const clock = () => time;
  const project = newId();
  await initPersonal(db, project);
  const local = new Workspace(db, project, { mode: 'personal' }, clock);
  return { db, local, clock, tick: (delta = 1) => (time += delta) };
}
const create = (api, work, g = goal, build = content()) =>
  api.apply(request('open', { expected: 0, goal: g, ...(build ? { content: build } : {}) }, work));
const reserve = (api, r) =>
  api.reserveProbe(
    request('reserve', { ...target(r), operation: newId(), approval: digest('check') }, r.work),
  );
const report = (api, r) =>
  api.apply(
    request(
      'feedback',
      {
        ...target(r),
        issue: { combination: 'local', check: 'page', description: 'Unexpected destination' },
      },
      r.work,
    ),
  );
const pending = {
  detail: '筛选后翻页',
  pendingRule: { topic: 'filters', question: rehearsal('filters').question },
};
const ids = (page) => page.items.map((i) => [i.work.work, ...i.reasons]);
async function review(api, r, opinions) {
  const result = await api.result(r.work);
  return api.apply(
    request('review', { ...target(r), opinions, evidence: result.evidence }, r.work),
  );
}
async function record(api, r, now) {
  return api.observe(
    request(
      'record',
      { ...target(r), items: ['page', 'query'].map((id) => observe(content(), id, 'pass', now)) },
      r.work,
    ),
    'adapter',
  );
}

test('attention ranks across the full project, merges reasons and uses a stable boundary for tied times', async (t) => {
  const { local, tick } = await setup(t);
  const active = await reserve(local, await create(local, 'operation'));
  tick();
  await create(local, 'decide', { ...goal, ...pending }, null);
  tick();
  await report(local, await report(local, await create(local, 'reported')));
  tick();
  for (const id of ['bb', 'aa', 'cc']) await create(local, id);
  tick();
  for (let i = 1; i <= 42; i++) await create(local, 'other-' + i, { ...goal, reviewer: null });
  assert(!(await local.list()).items.some((w) => w.work === 'operation'));
  const expected = [
    ['operation', 'pending', 'assigned'],
    ['decide', 'rule'],
    ['reported', 'incoming', 'reported', 'assigned'],
    ['aa', 'assigned'],
    ['bb', 'assigned'],
    ['cc', 'assigned'],
  ];
  assert.deepEqual(ids(await local.attention()), expected);
  const fromPages = [];
  let after = '';
  do {
    const page = await local.attention({ limit: 2, after });
    assert.equal(page.items.length, 2);
    fromPages.push(...ids(page));
    after = page.next;
  } while (after);
  assert.deepEqual(fromPages, expected);
  assert.equal((await local.result(active.work)).work.seq, active.seq);
  for (const options of [
    { limit: 0 },
    { limit: 101 },
    { after: 'bad' },
    { after: 'a'.repeat(301) },
    { after: (await local.list({ limit: 1 })).next },
  ])
    await assert.rejects(local.attention(options));
});

test('only eligible principals receive personal work, including reassignments, grants and active reservations', async (t) => {
  const { db, clock, local } = await setup(t);
  const project = newId();
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const owner = new Workspace(db, project, admin, clock);
  async function grant(actor, roles, epoch = 0, work) {
    const limit = work ? { work, expiresAt: Date.now() + 60000 } : undefined;
    const { token } = await setMember(db, project, admin, actor, roles, epoch, limit);
    return new Workspace(db, project, { mode: 'team', token }, clock);
  }
  const maker = await grant('build', ['contributor']);
  const qa = await grant('review', ['reviewer']);
  const verifier = await grant('verify', ['verifier']);
  const next = await grant('other', ['contributor']);
  const g = { ...goal, executor: 'build', reviewer: 'review', independent: true };
  const r = await report(qa, await create(maker, 'report', g));
  const pendingBuild = await reserve(verifier, await create(maker, 'test', g));
  await create(maker, 'rule', { ...g, ...pending }, null);
  await create(maker, 'pool', { ...g, reviewer: null });
  assert.deepEqual(ids(await local.attention()), []);
  assert.deepEqual(ids(await maker.attention()), [
    ['rule', 'rule'],
    ['report', 'incoming'],
  ]);
  assert.deepEqual(ids(await verifier.attention()), [['test', 'pending']]);
  assert.deepEqual(ids(await owner.attention()), [
    ['test', 'pending'],
    ['rule', 'rule'],
  ]);
  assert.deepEqual(ids(await qa.attention()), [
    ['report', 'reported', 'assigned'],
    ['test', 'assigned'],
  ]);
  const first = await qa.attention({ limit: 1 });
  for (const api of [local, maker, owner])
    await assert.rejects(api.attention({ after: first.next }), { code: 'CURSOR' });
  const limited = await grant('review', ['reviewer'], 1, 'test');
  await assert.rejects(qa.attention(), { code: 'UNAVAILABLE' });
  await assert.rejects(limited.attention({ after: first.next }), { code: 'CURSOR' });
  assert.deepEqual(ids(await limited.attention({ limit: 1 })), [['test', 'assigned']]);
  const reader = await grant('review', ['reader'], 2, 'report');
  assert.deepEqual(ids(await reader.attention()), []);
  const restored = await grant('review', ['reviewer'], 3);
  const revised = await maker.apply(
    request(
      'revise',
      { expected: r.seq, reason: 'Hand over', goal: { ...g, executor: 'other' } },
      r.work,
    ),
  );
  assert.deepEqual(ids(await maker.attention()), [['rule', 'rule']]);
  assert.deepEqual(ids(await next.attention()), [['report', 'incoming']]);
  assert.deepEqual(ids(await restored.attention()), [
    ['report', 'reported'],
    ['test', 'assigned'],
  ]);
  await maker.apply(request('archive', { expected: revised.seq, reason: 'Pause' }, r.work));
  assert.deepEqual(ids(await next.attention()), []);
  assert.deepEqual(ids(await restored.attention()), [['test', 'assigned']]);
  const downgraded = await grant('verify', ['reader'], 1);
  assert.deepEqual(ids(await downgraded.attention()), []);
  const w = (await owner.result('test')).work;
  await owner.apply(
    request(
      'reconcile',
      {
        ...target(pendingBuild),
        operation: w.pending.id,
        confirmedStopped: true,
        reason: 'Nothing started',
      },
      w.work,
    ),
  );
  assert.deepEqual(ids(await owner.attention()), [['rule', 'rule']]);
});

test('only current complete mandatory opinions suppress an assignment; expiry and a new window restore it', async (t) => {
  const { local, clock, tick } = await setup(t);
  let r = await record(local, await create(local, 'w'), clock());
  r = await review(local, r, [opinion('page')]);
  assert.deepEqual(ids(await local.attention()), [['w', 'assigned']]);
  r = await review(local, r, [opinion('query')]);
  assert.equal((await local.result('w')).accepted, true);
  assert.deepEqual(ids(await local.attention()), []);
  tick(goal.freshnessSeconds * 1000);
  assert.deepEqual(ids(await local.attention()), [['w', 'assigned']]);
  r = await review(local, r, [opinion('page', 'reject'), opinion('query', 'reject')]);
  assert.deepEqual(ids(await local.attention()), []);
  await local.apply(request('restart', { ...target(r), reason: 'Observed a new route' }));
  assert.deepEqual(ids(await local.attention()), [['w', 'assigned']]);
});

test('a bounded scan of already reviewed assignments advances to work beyond the initial page', async (t) => {
  const { local } = await setup(t);
  for (let i = 0; i < 21; i++) {
    const r = await create(local, 'complete-' + i);
    await review(local, r, [opinion('page', 'reject'), opinion('query', 'reject')]);
  }
  await create(local, 'unreviewed');
  const first = await local.attention({ limit: 1 });
  assert.deepEqual(ids(first), []);
  assert.ok(first.next);
  const second = await local.attention({ limit: 1, after: first.next });
  assert.deepEqual(ids(second), [['unreviewed', 'assigned']]);
  assert.equal(second.next, null);
});

test('newer feedback comes first and withdrawn feedback no longer counts for either side', async (t) => {
  const { local, tick } = await setup(t);
  const g = { ...goal, reviewer: null };
  await report(local, await create(local, 'a', g));
  tick();
  const latest = await report(local, await create(local, 'b', g));
  assert.deepEqual(ids(await local.attention()), [
    ['b', 'incoming', 'reported'],
    ['a', 'incoming', 'reported'],
  ]);
  const { issues, evidence } = await local.result(latest.work);
  await local.apply(
    request(
      'withdraw',
      {
        ...target(latest),
        issueId: issues[0].id,
        evidence,
        reason: 'Wrong sample',
      },
      latest.work,
    ),
  );
  assert.deepEqual(ids(await local.attention()), [['a', 'incoming', 'reported']]);
});

test('an opinion from a prior reviewer grant cannot suppress the new assignment', async (t) => {
  const { db, clock } = await setup(t);
  const project = newId();
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  async function member(actor, role, epoch = 0) {
    const { token } = await setMember(db, project, admin, actor, [role], epoch);
    return new Workspace(db, project, { mode: 'team', token }, clock);
  }
  const author = await member('author', 'contributor');
  const qa = await member('qa', 'reviewer');
  const r = await create(author, 'task', {
    ...goal,
    executor: 'author',
    reviewer: 'qa',
    independent: true,
  });
  await review(qa, r, [opinion('page', 'reject'), opinion('query', 'reject')]);
  assert.deepEqual(ids(await qa.attention()), []);
  const renewed = await member('qa', 'reviewer', 1);
  await assert.rejects(qa.attention(), { code: 'UNAVAILABLE' });
  assert.deepEqual(ids(await renewed.attention()), [['task', 'assigned']]);
});

test('a review history beyond the bounded recheck retains a neutral assignment', async (t) => {
  const { local } = await setup(t);
  const checks = Array.from({ length: 16 }, (_, i) => ({ ...goal.checks[0], id: 'check-' + i }));
  const combinations = Array.from({ length: 16 }, (_, i) => ({
    ...goal.combinations[0],
    id: 'group-' + i,
    checks: checks.map((c) => c.id),
  }));
  const opinions = combinations.flatMap((group) =>
    group.checks.map((id) => ({ ...opinion(id, 'reject'), combination: group.id })),
  );
  const r = await create(local, 'large', { ...goal, checks, combinations });
  const result = await review(local, r, opinions);
  assert.deepEqual(ids(await local.attention()), []);
  await review(local, result, [opinions[0]]);
  assert.deepEqual(ids(await local.attention()), [['large', 'assigned']]);
});
