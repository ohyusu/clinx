import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { serve } from '../dist/server.js';
import { TeamClient } from '../dist/remote.js';
import { addRegressions } from '../dist/status.js';
import { suggestion, matches } from '../dist/evaluation/regression.js';
import { digest, newId } from '../dist/identity.js';
import { temp, request } from './helpers.mjs';
import { journey, qualify, query, label } from './regression-journey.mjs';

const stale = { code: 'REGRESSION_STALE' };
const start = (work, goal) => request('open', { goal, expected: 0 }, work);
async function fixture(t, options = {}, pg = false) {
  const db = pg
    ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
    : new LocalDatabase(temp(t));
  const cleanups = [];
  t.after(async () => {
    for (const f of cleanups.reverse()) await f();
    await db.close();
  });
  const data = await journey(db, (fn) => cleanups.push(fn), options);
  return { ...data, db };
}
for (const engine of ['SQLite', ...(process.env.CLINX_TEST_POSTGRES ? ['PostgreSQL'] : [])]) {
  test(
    engine +
      ' verified feedback, independent holdout, team selection and withdrawal share one authority',
    async (t) => {
      const info = await fixture(t, {}, engine === 'PostgreSQL');
      const { db, project, owner, team, other, author, judge, g, proposed } = info;
      const guest = await setMember(db, project, owner, 'guest', ['reviewer'], 0, {
        work: 'w',
        expiresAt: Date.now() + 3600000,
      });
      await assert.rejects(
        new TeamClient(team.origin, project, guest.token).evaluate('suggest', query),
        { code: 'FORBIDDEN' },
      );
      const { proposal, hash } = await qualify(info);
      assert.ok(!JSON.stringify(proposal).includes('forty-nine'));
      assert.equal(proposal.scope, project);
      assert.deepEqual(await author.call('prepare', proposed), proposal);
      const results = await other.call('suggest', query);
      assert.equal(results.items.length, 1);
      assert.deepEqual((await other.call('suggest', { work: 'w', goal: query })).items, []);
      assert.deepEqual(results.items[0], suggestion(proposal, hash));
      assert.equal(results.items[0].check.expect, label);
      assert.equal(results.items[0].check.method, 'review');
      assert.equal(results.items[0].check.category, 'protect');
      assert.ok(!JSON.stringify(results).includes(proposed.regression.issue));
      assert.equal((await author.call('suggest', '只修改筛选项')).items.length, 0);
      assert.equal((await author.call('suggest', query + '和导出')).items.length, 0);
      const goal = addRegressions(g, [hash], results);
      const modified = structuredClone(goal);
      modified.checks.at(-1).when = 'Do something different';
      await assert.rejects(author.client.apply(start('later', modified)), stale);
      await assert.rejects(
        author.client.apply(start('later', { ...goal, detail: 'send a welcome letter' })),
        stale,
      );
      await assert.rejects(author.client.apply(start('w', goal)), stale);
      const real = start('later', goal);
      const receipt = await author.client.apply(real);
      assert.equal(
        (await other.client.result('later')).work.goal.checks.at(-1).regression.hash,
        hash,
      );
      assert.equal((await other.client.result('later')).accepted, false);
      const retry = {
        id: proposal.id,
        proposal: hash,
        reason: 'The next release replaces these rules',
      };
      await judge.call('withdraw', retry);
      assert.equal((await author.call('suggest', query)).items.length, 0);
      await assert.rejects(author.client.apply(start('third', goal)), stale);
      assert.deepEqual(await author.client.apply(real), receipt);
      assert.equal((await other.client.history('later', 0)).items.length, 1);
    },
  );
}
test('a verified new build is required. Withdrawal, same version and mismatched project cannot seed a regression', async (t) => {
  for (const options of [{ withdraw: true }, { same: true }]) {
    const { author, proposed } = await fixture(t, options);
    await assert.rejects(author.call('prepare', proposed), stale);
  }
  const { author, proposed, db, g } = await fixture(t);
  const preview = await author.call('prepare', proposed);
  await assert.rejects(author.call('propose', { ...preview, failure: digest('another') }), stale);
  await assert.rejects(author.call('propose', { ...preview, scope: 'other' }), stale);
  const other = newId();
  const token = await initTeam(db, other, 'manager');
  const service = await serve({ db, team: true, project: other });
  try {
    const foreign = new TeamClient(service.origin, other, token);
    await assert.rejects(foreign.evaluate('prepare', proposed), stale);
    await assert.rejects(foreign.evaluate('propose', preview), stale);
    assert.deepEqual((await foreign.evaluate('suggest', g.detail)).items, []);
  } finally {
    await service.close();
  }
});
test('changing the confirming membership or the posttest signer removes team suggestions permanently for those records', async (t) => {
  for (const [id, grants] of [
    ['qa', ['reviewer', 'verifier']],
    ['judge', ['verifier']],
    ['editor', ['reviewer']],
  ]) {
    const info = await fixture(t);
    const { db, owner, project, author, g } = info;
    const { hash } = await qualify(info);
    const picks = await author.call('suggest', query);
    const before = addRegressions(g, [hash], picks);
    await setMember(db, project, owner, id, [], 1);
    await setMember(db, project, owner, id, grants, 2);
    assert.equal((await author.call('suggest', query)).items.length, 0);
    await assert.rejects(author.client.apply(start('third', before)), stale);
  }
});
test('remote CLI drafts require an explicit choice and never add a suggestion by default', async (t) => {
  const info = await fixture(t);
  const { project, team, other } = info;
  const { hash } = await qualify(info);
  const path = temp(t);
  const run = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [join(process.cwd(), 'bin', 'clinx.mjs'), ...args, '--project', project, '--json'],
          {
            cwd: path,
            env: {
              ...process.env,
              CLINX_DATABASE_URL: '',
              CLINX_TEAM_ORIGIN: team.origin,
              CLINX_TOKEN: other.token,
            },
          },
        )
      ).stdout,
    );
  const result = await run('evaluate', 'suggest', query);
  assert.equal(result.items[0].check.regression.hash, hash);
  const defaults = await run('draft', query);
  assert.ok(!defaults.checks.some((c) => c.regression));
  const selected = await run('draft', query, '--with-regression', hash);
  assert.equal(selected.checks.at(-1).regression.hash, hash);
  assert.ok(selected.combinations[0].checks.includes(selected.checks.at(-1).id));
  await other.client.apply(start('new-task', selected));
});
test('phrase matches do not silently extend Latin words to unrelated identifiers', () => {
  const r = { terms: ['filter', '翻页'], exclude: ['export'] };
  assert.ok(matches(r, 'FILTER 和翻页操作'));
  assert.ok(!matches(r, 'prefilter 翻页'));
  assert.ok(!matches(r, 'filter_id 翻页'));
  assert.ok(!matches(r, 'filter 翻页 EXPORT'));
});

test('an expired suggestion cannot be committed, even when the preview was valid', async (t) => {
  const info = await fixture(t);
  const { author, g } = info;
  const { proposal, hash } = await qualify(info);
  const list = await author.call('suggest', query);
  const selected = addRegressions(g, [hash], list);
  t.mock.method(Date, 'now', () => proposal.expires);
  assert.deepEqual((await author.call('suggest', query)).items, []);
  await assert.rejects(author.client.apply(start('expired', selected)), stale);
  assert.throws(() => addRegressions(g, [hash], list), stale);
  assert.equal((await author.client.list({ filter: 'all', after: '' })).items.length, 1);
});

for (const engine of ['SQLite', ...(process.env.CLINX_TEST_POSTGRES ? ['PostgreSQL'] : [])]) {
  test(
    engine + ' cannot rebind prior feedback, the exact retest or closure to a replacement grant',
    async (t) => {
      for (const [actor, grants] of [
        ['other', ['contributor']],
        ['qa', ['reviewer', 'verifier']],
        ['judge', ['verifier']],
      ]) {
        const info = await fixture(
          t,
          { separateObserver: true, differentReporter: true },
          engine === 'PostgreSQL',
        );
        const { db, project, owner, author, proposed, qa } = info;
        const preview = await author.call('prepare', proposed);
        const result = await qa.client.history('w', 0);
        const close = result.items.at(-1).receipt;
        assert.equal(close.type, 'close');
        assert.equal(close.epoch, 1);
        assert.equal(close.retest.event, result.items.at(-2).receipt.seq);
        await setMember(db, project, owner, actor, [], 1);
        await setMember(db, project, owner, actor, grants, 2);
        await assert.rejects(author.call('prepare', { ...proposed, id: 'replacement' }), stale);
        await assert.rejects(author.call('propose', preview), stale);
      }
    },
  );
}

test('a team improvement depends on the exact reported steps and confirmation and never copies them into a proposal', async (t) => {
  const { author, db, project, proposed, qa, issue } = await fixture(t, { steps: true });
  const history = await qa.client.feedback('w', issue.id);
  assert.equal(history.project, project);
  assert.deepEqual(history.issue.reproduction, issue.reproduction);
  assert.equal(history.closure.actor, 'qa');
  assert.equal(history.closure.retest.finding, digest(history.observation));
  const preview = await author.call('prepare', proposed);
  assert(!JSON.stringify(preview).includes('Private fixture report'));
  await db.transact(project, true, async (tx) => {
    const [row] = await tx.rows('SELECT body FROM cx_issues WHERE project=$1', project);
    const item = JSON.parse(row.body);
    item.reproduction.steps[0] = 'Unrelated step';
    await tx.run('UPDATE cx_issues SET body=$1 WHERE project=$2', JSON.stringify(item), project);
  });
  await assert.rejects(author.call('prepare', proposed), stale);
  await assert.rejects(author.call('propose', preview), stale);
});
