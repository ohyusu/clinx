import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { initTeam, setMember, initPersonal } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { newId } from '../dist/identity.js';
import {
  personal,
  temp,
  open,
  deliver,
  observe,
  opinion,
  goal,
  content,
  target,
  request,
  record,
} from './helpers.mjs';
const code = (code) => (e) => e.code === code;

test('request identity, revision CAS, immutable history and fresh database handles', async (t) => {
  const { api, dir } = await personal(t);
  const input = request('open', { expected: 0, goal });
  const [a, b] = await Promise.all([api.apply(input), api.apply(input)]);
  assert.deepEqual(a, b);
  await assert.rejects(
    api.apply({ ...input, goal: { ...goal, title: 'new' } }),
    code('REQUEST_REUSED'),
  );
  assert.equal((await api.history('w')).items.length, 1);
  const race = await Promise.allSettled([deliver(api, a), deliver(api, a, content('other'))]);
  assert.deepEqual(
    race.map((r) => r.status),
    ['fulfilled', 'rejected'],
  );
  const db = new LocalDatabase(dir);
  t.after(() => db.close());
  const reopened = new Workspace(db, 'local', { mode: 'personal' });
  assert.equal((await reopened.result('w')).work.seq, 2);
  assert.deepEqual(await reopened.receipt(input.requestId), a);
  assert.equal((await api.list({ filter: 'mine' })).items.length, 1);
  assert.equal((await api.list({ filter: 'unassigned' })).items.length, 0);
  await assert.rejects(
    api.apply(request('revise', { goal: { ...goal, checks: [] }, reason: 'ignore', expected: 2 })),
  );
});
test('manual notes do not satisfy automated checks, stale and wrong component results remain visible', async (t) => {
  const time = Date.now(),
    { api } = await personal(t, () => time);
  const a = await deliver(api, await open(api)),
    c = content();
  let r = await api.apply(
    request('record', { ...target(a), items: [observe(c, 'page', 'pass', time)] }),
  );
  r = await record(api, r, [
    observe(content('wrong'), 'query', 'pass', time),
    observe(c, 'query', 'pass', time - 3600000),
  ]);
  const view = await api.result('w');
  assert.equal(view.passing, 0);
  assert.equal(view.action, 'check-components');
  assert.deepEqual(
    view.cells.flatMap((c) => c.excluded.map((x) => x.reason)),
    ['attachment-only', 'wrong-components', 'expired'],
  );
  await assert.rejects(record(api, r, [observe(c, 'page', 'pass', time + 1)]), code('FUTURE'));
  r = await record(api, r, [observe(c, 'query', 'pass', time), observe(c, 'page', 'fail', time)]);
  assert.equal((await api.result('w')).action, 'check-page');
  r = await record(api, r, [observe(c, 'page', 'pass', time)]);
  assert.equal((await api.result('w')).action, 'investigate-conflict');
  r = await api.apply(
    request('restart', { ...target(r), reason: 'Reset the browser profile after isolating cache' }),
  );
  assert.equal((await api.result('w')).passing, 0);
  assert.equal(r.window, 2);
});
test('evidence expiry, indivisible item decisions, same-request retries and independent acceptance of later content', async (t) => {
  let time = Date.now();
  const { api } = await personal(t, () => time);
  const a = content(),
    b = content('second');
  let r = await deliver(api, await open(api));
  r = await record(api, r, [observe(a, 'query', 'pass', time), observe(a, 'page', 'pass', time)]);
  let result = await api.result('w');
  assert.equal(result.ready, true);
  assert.equal(result.accepted, false);
  const decide = (r, checks) =>
    request('review', {
      ...target(r),
      evidence: result.evidence,
      opinions: checks.map((k) => opinion(k)),
    });
  await assert.rejects(api.apply(decide(r, ['query', 'wrong'])), code('WRONG_SCOPE'));
  assert.ok((await api.result('w')).cells.every((c) => !c.opinion));
  const batch = decide(r, ['query', 'page']);
  r = await api.apply(batch);
  assert.deepEqual(await api.apply(batch), r);
  assert.equal((await api.result('w')).accepted, true);
  r = await api.apply(
    request('feedback', {
      ...target(r),
      issue: {
        combination: 'local',
        check: 'page',
        description: 'One row is from a different city',
      },
    }),
  );
  result = await api.result('w');
  assert.equal(result.accepted, false);
  const close = (r) =>
    api.apply(
      request('close', {
        ...target(r),
        issueId: result.issues[0].id,
        evidence: result.evidence,
        reason: 'Verified using the new data',
      }),
    );
  await assert.rejects(close(r), code('RETEST'));
  time += 1;
  r = await deliver(api, r, b);
  result = await api.result('w');
  assert.equal(result.passing, 0);
  await assert.rejects(
    api.apply({ ...batch, requestId: newId(), expected: r.seq }),
    code('WRONG_TARGET'),
  );
  r = await record(api, r, [observe(b, 'query', 'pass', time), observe(b, 'page', 'pass', time)]);
  result = await api.result('w');
  assert.equal(result.action, 'retest-feedback');
  r = await close(r);
  result = await api.result('w');
  assert.equal(result.action, 'review');
  await api.apply(decide(r, ['query', 'page']));
  assert.equal((await api.result('w')).accepted, true);
  time += 3600000;
  assert.equal((await api.result('w')).accepted, false);
});
async function team(t, db) {
  t.after(() => db.close());
  const project = newId();
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const grant = async (actor, roles, epoch = 0) =>
    setMember(db, project, admin, actor, roles, epoch);
  const member = async (actor, ...roles) =>
    new Workspace(db, project, { mode: 'team', token: (await grant(actor, roles)).token });
  const author = await member('author', 'contributor', 'reviewer', 'verifier'),
    checker = await member('qa', 'verifier'),
    reviewer = await member('person', 'reviewer');
  const viewer = await member('other', 'reader');
  const g = { ...goal, executor: 'author', reviewer: null, independent: true };
  const c = content();
  await assert.rejects(open(author, { ...g, independent: false }), code('INDEPENDENCE'));
  let r = await deliver(author, await open(author, g));
  await assert.rejects(author.apply(request('claim', { expected: r.seq })), code('INDEPENDENCE'));
  r = await reviewer.apply(request('claim', { expected: r.seq }));
  const items = [observe(c), observe(c, 'query')];
  await assert.rejects(record(author, r, items), code('INDEPENDENCE'));
  await assert.rejects(record(viewer, r, items), code('FORBIDDEN'));
  r = await record(checker, r, items);
  const v = await reviewer.result('w');
  const decision = request('review', {
    ...target(r),
    evidence: v.evidence,
    opinions: [opinion('page'), opinion('query')],
  });
  await assert.rejects(viewer.apply(decision), code('ASSIGNMENT'));
  await reviewer.apply(decision);
  assert.equal((await viewer.result('w')).accepted, true);
  await grant('qa', [], 1);
  await assert.rejects(checker.result('w'), code('UNAVAILABLE'));
  assert.equal((await viewer.result('w')).ready, false);
  await assert.rejects(initPersonal(db, project));
  const outsider = new Workspace(db, newId(), admin);
  await assert.rejects(outsider.result('w'), code('UNAVAILABLE'));
}
test('SQLite independent principals, revocation and tenant boundaries', async (t) =>
  team(t, new LocalDatabase(temp(t))));
if (process.env.CLINX_TEST_POSTGRES)
  test('PostgreSQL independent principals, revocation and tenant boundaries', async (t) =>
    team(t, await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)));

test('one atomic observation batch preserves all 256 slots and a reserved retry returns only its final receipt', async (t) => {
  const db = process.env.CLINX_TEST_POSTGRES
    ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
    : new LocalDatabase(temp(t));
  t.after(() => db.close());
  const project = newId();
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const grant = async (actor, role) => ({
    mode: 'team',
    token: (await setMember(db, project, admin, actor, [role], 0)).token,
  });
  const author = new Workspace(db, project, await grant('author', 'contributor'));
  const verifier = await grant('judge', 'verifier');
  let inserts = 0,
    short = false;
  const traced = {
    transact: (p, w, fn, scope) =>
      db.transact(
        p,
        w,
        (tx) =>
          fn({
            ...tx,
            run: async (sql, ...params) => {
              const n = await tx.run(sql, ...params);
              if (!sql.startsWith('INSERT INTO cx_observations')) return n;
              inserts++;
              return short ? n - 1 : n;
            },
          }),
        scope,
      ),
  };
  const judge = new Workspace(traced, project, verifier);
  const r = await deliver(
    author,
    await open(author, { ...goal, executor: 'author', independent: true, reviewer: null }),
  );
  const operation = newId();
  const intent = request('reserve', { ...target(r), operation, approval: content().configuration });
  const reserved = await judge.reserveProbe(intent);
  const items = Array.from({ length: 256 }, (_, i) => ({
    ...observe(content(), 'page', i === 255 ? 'fail' : 'pass'),
    actual: 'Item ' + i + " / 聚合 ' $1",
    route: 'client-' + i,
  }));
  const command = request('record', { ...target(reserved), requestId: operation, items });
  const submit = () => judge.observe(command, 'adapter');
  const records = () =>
    db.transact(project, false, (tx) =>
      tx.rows(
        'SELECT producer,epoch,slot,seq,body FROM cx_observations WHERE project=$1 AND work=$2 ORDER BY seq,slot',
        project,
        'w',
      ),
    );
  await assert.rejects(
    judge.observe(
      { ...command, items: [...items.slice(0, -1), { ...items.at(-1), check: 'missing' }] },
      'adapter',
    ),
    code('WRONG_SCOPE'),
  );
  assert.equal(inserts, 0);
  short = true;
  await assert.rejects(submit(), code('INCONSISTENT'));
  assert.equal(inserts, 1);
  assert.deepEqual(await records(), []);
  await assert.rejects(judge.receipt(operation), code('NOT_FOUND'));
  assert.equal((await judge.result('w')).work.pending.id, operation);
  short = false;
  const done = await submit();
  assert.equal(done.seq, reserved.seq + 1);
  assert.deepEqual(await submit(), done);
  assert.deepEqual(await judge.receipt(operation), done);
  assert.deepEqual(await judge.receipt(intent.requestId), reserved);
  await assert.rejects(
    judge.observe({ ...command, items: items.slice(1) }, 'adapter'),
    code('REQUEST_REUSED'),
  );
  assert.equal(inserts, 2);
  const stored = await records();
  assert.equal(stored.length, 256);
  for (const [i, row] of stored.entries()) {
    assert.equal(row.seq, done.seq);
    assert.equal(row.slot, i);
    assert.equal(row.producer, 'judge');
    assert.equal(row.epoch, done.epoch);
    assert.equal(JSON.parse(row.body).actual, items[i].actual);
  }
  const result = await author.result('w');
  assert.equal(result.cells[0].state, 'conflict');
  assert.deepEqual(
    result.cells[0].facts.map((f) => f.route),
    items.map((i) => i.route),
  );
  await setMember(db, project, admin, 'judge', [], 1);
  await setMember(db, project, admin, 'judge', ['verifier'], 2);
  assert.equal(
    (await author.result('w')).cells[0].excluded.filter((e) => e.reason === 'revoked').length,
    256,
  );
});

// A short row count must never leave a partial vote or a misleading receipt.
// Run against the same backends as the real approval path.
test('batch reviews are indivisible and metadata reads reject mismatched identities', async (t) => {
  const db = process.env.CLINX_TEST_POSTGRES
    ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
    : new LocalDatabase(temp(t));
  t.after(() => db.close());
  const project = newId();
  await initPersonal(db, project);
  let writes = 0,
    short = false;
  const api = new Workspace(
    {
      transact: (p, w, fn, scope) =>
        db.transact(
          p,
          w,
          (tx) =>
            fn({
              ...tx,
              run: async (sql, ...params) => {
                const n = await tx.run(sql, ...params);
                if (!sql.startsWith('INSERT INTO cx_reviews')) return n;
                writes++;
                return short ? n - 1 : n;
              },
            }),
          scope,
        ),
    },
    project,
    { mode: 'personal' },
  );
  let r = await deliver(api, await open(api));
  r = await record(api, r, [observe(content(), 'page'), observe(content(), 'query')]);
  const view = await api.result('w');
  const c = request('review', {
    ...target(r),
    opinions: [opinion('query'), opinion('page')],
    evidence: view.evidence,
  });
  await assert.rejects(
    api.apply({ ...c, opinions: [opinion('query'), opinion('query')] }),
    code('DUPLICATE'),
  );
  assert.equal(writes, 0);
  short = true;
  await assert.rejects(api.apply(c), code('INCONSISTENT'));
  await assert.rejects(api.receipt(c.requestId), code('NOT_FOUND'));
  assert.ok((await api.result('w')).cells.every((row) => !row.opinion));
  short = false;
  const voted = await api.apply(c);
  assert.deepEqual(await api.apply(c), voted);
  assert.equal(writes, 2);
  assert.equal((await api.result('w')).accepted, true);
  const rows = await db.transact(project, false, (tx) =>
    tx.rows('SELECT body FROM cx_reviews WHERE project=$1 ORDER BY seq,slot', project),
  );
  assert.deepEqual(
    rows.map((row) => JSON.parse(row.body).opinion),
    c.opinions,
  );
  const report = await api.apply(
    request('feedback', {
      ...target(voted),
      issue: { combination: 'local', check: 'page', description: 'Unexpected second page' },
    }),
  );
  const next = await api.result('w');
  assert.equal(next.issues.length, 1);
  assert.equal(next.accepted, false);
  assert.equal(next.issues[0].opened, report.seq);
  const corrupt = async (sql, undo) => {
    await db.transact(project, true, (tx) => tx.run(sql, project));
    await assert.rejects(api.result('w'), code('INCONSISTENT'));
    await db.transact(project, true, (tx) => tx.run(undo, project));
    assert.deepEqual(await api.result('w'), next);
  };
  await corrupt(
    'UPDATE cx_issues SET seq=seq+1 WHERE project=$1',
    'UPDATE cx_issues SET seq=seq-1 WHERE project=$1',
  );
  await corrupt(
    "UPDATE cx_candidates SET author='other' WHERE project=$1",
    "UPDATE cx_candidates SET author='self' WHERE project=$1",
  );
  await corrupt(
    'UPDATE cx_reviews SET seq=seq+1 WHERE project=$1',
    'UPDATE cx_reviews SET seq=seq-1 WHERE project=$1',
  );
  await corrupt(
    "UPDATE cx_observations SET producer='other' WHERE project=$1",
    "UPDATE cx_observations SET producer='self' WHERE project=$1",
  );
});
