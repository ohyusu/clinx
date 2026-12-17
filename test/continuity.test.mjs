import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { newId, digest } from '../dist/identity.js';
import {
  goal,
  observe,
  content,
  opinion,
  request,
  open,
  deliver,
  record,
  target,
  temp,
  personal,
} from './helpers.mjs';

test('a later consumer switch cannot be masked by a previous successful check', async (t) => {
  const { api } = await personal(t);
  let r = await deliver(api, await open(api));
  r = await record(api, r, [observe(content()), observe(content(), 'query')]);
  assert.equal((await api.result('w')).ready, true);
  r = await record(api, r, [observe(content('unexpected'), 'page', 'unknown'), observe(content())]);
  const reading = await api.result('w');
  assert.equal(reading.ready, false);
  assert.equal(reading.action, 'check-components');
  await assert.rejects(
    api.apply(
      request('review', { ...target(r), evidence: reading.evidence, opinions: [opinion('page')] }),
    ),
    (e) => e.code === 'MISSING_EVIDENCE',
  );
  await record(api, r, [observe(content())]);
  assert.equal((await api.result('w')).ready, true);
});

for (const engine of ['sqlite', ...(process.env.CLINX_TEST_POSTGRES ? ['pg'] : [])]) {
  test(
    engine + ' handover with revocation, explicit release, claim and no stale acceptance',
    async (t) => {
      const db =
        engine === 'pg'
          ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
          : new LocalDatabase(temp(t));
      t.after(() => db.close());
      const id = newId(),
        owner = { mode: 'team', token: await initTeam(db, id, 'lead') };
      const grant = async (actor, roles) =>
        new Workspace(db, id, {
          mode: 'team',
          token: (await setMember(db, id, owner, actor, roles, 0)).token,
        });
      const author = await grant('builder', ['contributor', 'reviewer']),
        first = await grant('first', ['reviewer', 'verifier']),
        second = await grant('second', ['reviewer']);
      const g = { ...goal, executor: 'builder', reviewer: 'first', independent: true };
      let r = await deliver(author, await open(author, g));
      r = await record(first, r, [observe(content()), observe(content(), 'query')]);
      const review = async (api, r) =>
        api.apply(
          request('review', {
            ...target(r),
            evidence: (await api.result('w')).evidence,
            opinions: [opinion('page'), opinion('query')],
          }),
        );
      r = await review(first, r);
      assert.equal((await author.result('w')).accepted, true);
      const assign = (api, reviewer) =>
        api.apply(request('assign', { expected: r.seq, reviewer, reason: 'Rotation' }));
      await assert.rejects(assign(second, 'second'));
      await assert.rejects(assign(author, 'builder'));
      r = await assign(first, 'second');
      const view = await second.result('w');
      assert.equal(view.accepted, false);
      assert.equal(view.ready, true);
      await assert.rejects(review(first, r));
      r = await assign(second, 'first');
      assert.equal((await first.result('w')).accepted, false);
      await setMember(db, id, owner, 'first', [], 1);
      r = await assign(author, null);
      assert.equal((await second.list({ filter: 'unassigned' })).items.length, 1);
      await second.apply(request('claim', { expected: r.seq }));
      assert.equal((await second.result('w')).ready, false);
      assert.equal((await second.list({ filter: 'mine' })).items.length, 1);
    },
  );
  test(
    engine + ' request IDs are exclusive across different work items including reservations',
    async (t) => {
      const db =
        engine === 'pg'
          ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
          : new LocalDatabase(temp(t));
      t.after(() => db.close());
      const id = newId(),
        owner = { mode: 'team', token: await initTeam(db, id, 'lead') };
      const api = new Workspace(db, id, {
        mode: 'team',
        token: (await setMember(db, id, owner, 'author', ['contributor'], 0)).token,
      });
      const judge = new Workspace(db, id, {
        mode: 'team',
        token: (await setMember(db, id, owner, 'judge', ['verifier', 'contributor'], 0)).token,
      });
      const g = { ...goal, executor: 'author', reviewer: null, independent: true };
      const items = await Promise.all(
        ['a', 'b'].map(async (work) => {
          await api.apply(request('open', { expected: 0, goal: g }, work));
          return await api.apply(
            request('deliver', { expected: 1, rev: 1, content: content() }, work),
          );
        }),
      );
      const operation = newId();
      const tries = await Promise.allSettled(
        items.map((r) =>
          judge.reserveProbe(
            request('reserve', { ...target(r), operation, approval: digest('approval') }, r.work),
          ),
        ),
      );
      assert.equal(tries.filter((x) => x.status === 'fulfilled').length, 1);
      assert.equal(tries.find((x) => x.status === 'rejected').reason.code, 'REQUEST_REUSED');
      await assert.rejects(
        judge.apply(request('open', { expected: 0, requestId: operation, goal: g }, 'c')),
        (e) => e.code === 'REQUEST_REUSED',
      );
      const reserved = tries.find((x) => x.status === 'fulfilled').value;
      await judge.apply(
        request(
          'reconcile',
          { ...target(reserved), operation, confirmedStopped: true, reason: 'No host started' },
          reserved.work,
        ),
      );
      await assert.rejects(
        judge.apply(request('open', { expected: 0, requestId: operation, goal: g }, 'c')),
        (e) => e.code === 'REQUEST_REUSED',
      );
    },
  );
}

for (const engine of ['sqlite', ...(process.env.CLINX_TEST_POSTGRES ? ['pg'] : [])]) {
  test(
    engine + ' temporary review accesses one work only and cannot outlive the grant',
    async (t) => {
      const db =
        engine === 'pg'
          ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
          : new LocalDatabase(temp(t));
      t.after(() => db.close());
      const project = newId(),
        owner = { mode: 'team', token: await initTeam(db, project, 'lead') };
      const author = new Workspace(db, project, {
        mode: 'team',
        token: (await setMember(db, project, owner, 'maker', ['contributor'], 0)).token,
      });
      const goalForTeam = {
        ...goal,
        executor: 'maker',
        reviewer: null,
        independent: true,
        checks: goal.checks.map((c) => ({ ...c, method: 'review' })),
      };
      const actions = [];
      for (const name of ['one', 'two'])
        actions.push(
          await author.apply(
            request('open', { expected: 0, goal: goalForTeam, content: content() }, name),
          ),
        );
      const limit = { work: 'one', expiresAt: Date.now() + 100000 };
      await assert.rejects(setMember(db, project, owner, 'member', ['owner'], 0, limit));
      await assert.rejects(
        setMember(db, project, owner, 'member', ['reviewer'], 0, {
          ...limit,
          expiresAt: Date.now() - 1,
        }),
      );
      const member = await setMember(db, project, owner, 'member', ['reviewer'], 0, limit);
      const guest = new Workspace(db, project, { mode: 'team', token: member.token });
      assert.equal((await guest.me()).accessLimit.work, 'one');
      assert.deepEqual(
        (await guest.list()).items.map((w) => w.work),
        ['one'],
      );
      assert.equal((await guest.edition('one', 1)).content.label, 'first');
      for (const op of [
        () => guest.edition('two', 1),
        () => guest.result('two'),
        () => guest.history('two'),
        () => guest.apply(request('claim', { expected: 1 }, 'two')),
        () =>
          author.apply(
            request('assign', { expected: 1, reviewer: 'member', reason: 'test' }, 'two'),
          ),
      ])
        await assert.rejects(op, (e) => e.code === 'NOT_FOUND');
      let r = await guest.apply(request('claim', { expected: 1 }, 'one'));
      r = await guest.observe(
        request(
          'record',
          { ...target(r), items: [observe(content()), observe(content(), 'query')] },
          'one',
        ),
        'manual',
      );
      const signed = await guest.apply(
        request(
          'review',
          {
            ...target(r),
            opinions: [opinion('page'), opinion('query')],
            evidence: (await guest.result('one')).evidence,
          },
          'one',
        ),
      );
      assert.equal((await author.result('one')).accepted, true);
      await db.transact(project, true, (tx) =>
        tx.run(
          'UPDATE cx_members SET expires=$1 WHERE project=$2 AND actor=$3',
          String(Date.now() - 1).padStart(16, '0'),
          project,
          'member',
        ),
      );
      assert.equal((await author.result('one')).ready, false);
      await assert.rejects(guest.list(), (e) => e.code === 'UNAVAILABLE');
      const rotated = await setMember(db, project, owner, 'member', ['reader'], 1, {
        ...limit,
        work: 'two',
      });
      const newUser = new Workspace(db, project, { mode: 'team', token: rotated.token });
      await assert.rejects(newUser.receipt(signed.requestId), (e) => e.code === 'NOT_FOUND');
      assert.equal((await author.result('one')).accepted, false);
    },
  );
}

for (const engine of ['sqlite', ...(process.env.CLINX_TEST_POSTGRES ? ['pg'] : [])]) {
  test(
    engine + ' owner inspects cross-work obligations before and after expiring a project grant',
    async (t) => {
      const { memberImpact } = await import('../dist/storage/impact.js');
      const dir = temp(t);
      const db =
        engine === 'pg'
          ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
          : new LocalDatabase(dir);
      t.after(() => db.close());
      const project = newId();
      const owner = { mode: 'team', token: await initTeam(db, project, 'lead') };
      const expires = Date.now() + 120000;
      const writer = {
        mode: 'team',
        token: (await setMember(db, project, owner, 'builder', ['contributor'], 0)).token,
      };
      const author = new Workspace(db, project, writer);
      const key = await setMember(
        db,
        project,
        owner,
        'qa',
        ['reviewer', 'verifier'],
        0,
        undefined,
        expires,
      );
      const qa = { mode: 'team', token: key.token };
      const checker = new Workspace(db, project, qa);
      assert.equal((await checker.me()).projectExpiresAt, expires);
      await assert.rejects(
        setMember(db, project, owner, 'temp', ['owner'], 0, undefined, expires),
        { code: 'BAD_GRANT' },
      );
      await assert.rejects(setMember(db, project, owner, 'temp', ['reader'], 0, undefined, 1), {
        code: 'BAD_GRANT',
      });
      const g = { ...goal, executor: 'builder', reviewer: 'qa', independent: true };
      let r = await deliver(author, await open(author, g));
      r = await record(checker, r, [observe(content()), observe(content(), 'query')]);
      r = await checker.apply(
        request('review', {
          ...target(r),
          evidence: (await checker.result('w')).evidence,
          opinions: [opinion('page'), opinion('query')],
        }),
      );
      assert.equal((await author.result('w')).accepted, true);
      r = await checker.apply(
        request('feedback', {
          ...target(r),
          issue: {
            combination: 'local',
            check: 'page',
            description: 'Private feedback for follow-up',
          },
        }),
      );
      const operation = newId();
      await checker.reserveProbe(
        request('reserve', { ...target(r), operation, approval: digest('verify') }),
      );
      for (let i = 0; i < 25; i++)
        await author.apply(request('open', { expected: 0, goal: g }, 'zz' + i));
      const inspect = (after) => memberImpact(db, project, owner, 'qa', after);
      const page = await inspect();
      assert.equal(page.state, 'active');
      assert.equal(page.epoch, 1);
      assert.equal(page.items.length, 25);
      assert.equal(page.feedbackTruncated, false);
      assert.equal((await inspect(page.next)).items.length, 1);
      const item = page.items.find((w) => w.work === 'w');
      assert.equal(item.openFeedback, 1);
      assert.equal(item.review, true);
      assert.equal(item.operation, operation);
      assert.equal(item.observations.sameGrant, 2);
      assert.equal(item.opinions.sameGrant, 2);
      assert.ok(!JSON.stringify(page).includes('Private feedback'));
      assert.ok(!JSON.stringify(page).includes(key.token));
      assert.ok(!JSON.stringify(page).includes('Search by city'));
      await assert.rejects(memberImpact(db, project, qa, 'builder'), { code: 'FORBIDDEN' });
      await assert.rejects(memberImpact(db, newId(), owner, 'qa'), { code: 'UNAVAILABLE' });
      await assert.rejects(memberImpact(db, project, owner, 'builder', page.next), {
        code: 'STALE',
      });
      await assert.rejects(inspect('!'), { code: 'INPUT' });
      if (engine === 'pg') {
        const { execFileSync } = await import('node:child_process');
        const run = (...args) =>
          JSON.parse(
            execFileSync(
              process.execPath,
              ['bin/clinx.mjs', 'team', ...args, '--project', project, '--json'],
              {
                encoding: 'utf8',
                env: {
                  ...process.env,
                  CLINX_DATABASE_URL: process.env.CLINX_TEST_POSTGRES,
                  CLINX_TOKEN: owner.token,
                  CLINX_TEAM_ORIGIN: '',
                },
              },
            ),
          );
        assert.equal(run('impact', '--actor', 'qa').items[0].operation, operation);
        assert.equal(
          run(
            'member',
            '--actor',
            'guest',
            '--roles',
            'reader',
            '--epoch',
            '0',
            '--expires',
            String(expires),
          ).projectExpiresAt,
          expires,
        );
      }
      t.mock.method(Date, 'now', () => expires);
      await assert.rejects(checker.list(), { code: 'UNAVAILABLE' });
      const expired = await inspect();
      assert.equal(expired.state, 'expired');
      assert.equal(expired.items[0].observations.sameGrant, 0);
      assert.equal((await author.result('w')).passing, 0);
      await assert.rejects(inspect(page.next), { code: 'STALE' });
      await setMember(db, project, owner, 'qa', [], 1);
      assert.equal((await inspect()).state, 'revoked');
      const rotated = await setMember(db, project, owner, 'qa', ['reviewer', 'verifier'], 2);
      assert.notEqual(rotated.token, key.token);
      assert.equal((await inspect()).items[0].opinions.sameGrant, 0);
      assert.equal((await author.result('w')).passing, 0);
      if (engine === 'sqlite') {
        const { operationsCommand } = await import('../dist/operations/commands.js');
        assert.equal((await operationsCommand(['health', '--state', dir])).coverage.ignored, 2);
      }
    },
  );
}
