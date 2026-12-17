import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LocalDatabase } from '../dist/storage/database.js';
import { digest } from '../dist/identity.js';
import { addRegressions } from '../dist/status.js';
import { temp, request } from './helpers.mjs';
import { journey, query } from './regression-journey.mjs';

const data = (name) =>
  JSON.parse(readFileSync(new URL('../evals/' + name + '.json', import.meta.url), 'utf8'));

// Freeze independent synthetic holdouts first, then control posttest order
// independently of proposal IDs, revision digests and registration times.
async function versions(t) {
  const db = new LocalDatabase(temp(t));
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    await db.close();
  });
  const { author, editor, judge, other, project, proposed, g } = await journey(db, (fn) =>
    cleanup.push(fn),
  );
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  async function register(id, generic = false) {
    const revision = digest(['version', id]);
    const p = await author.call('prepare', { ...proposed, id, revision });
    if (generic) {
      delete p.regression;
      p.scope = 'external-catalog';
      p.failure = digest(['example', id]);
    }
    const { hash } = await author.call('propose', p);
    await editor.call('review', {
      id,
      proposal: hash,
      decision: 'approve',
      privacyReviewed: true,
      regressionProof: digest(['failure', id]),
      protectionProof: digest(['control', id]),
      unrelatedProof: digest(['unrelated', id]),
    });
    const study = {
      ...data('study'),
      id: 'trial-' + id,
      phase: 'holdout',
      judges: ['judge'],
      audience: generic ? p.scope : project,
    };
    study.arms[1].version = revision;
    const { registration } = await judge.call('freeze', study);
    const assignedAt = now++;
    return {
      id,
      hash,
      async posttest() {
        for (const unit of study.units)
          for (const arm of study.arms) {
            const row = data('record-' + unit.id + '-' + arm.id);
            await judge.call('record', {
              ...row,
              registration,
              study: study.id,
              version: arm.version,
              proof: digest([id, row.proof]),
              assignedAt,
              finishedAt: assignedAt + 90000,
              followedUntil: assignedAt + 90000 + 7 * 86400000,
            });
          }
        const result = await judge.call('posttest', {
          id,
          proposal: hash,
          registration,
          study: study.id,
          arm: 'changed',
        });
        assert.equal(result.state, 'eligible');
      },
      recommend: () => other.call('recommend', { id, scope: p.scope, revision }),
      history: () => other.call('improvement', id),
      withdraw: () => judge.call('withdraw', { id, proposal: hash, reason: 'Retire this version' }),
    };
  }
  return {
    register,
    advance: (ms = 1) => {
      now += ms;
    },
    suggest: () => other.call('suggest', query),
    open: (goal) => author.client.apply(request('open', { goal, expected: 0 }, 'later')),
    g,
  };
}

test('posttest order supersedes registration order, and withdrawal cannot revive a prior version', async (t) => {
  const { register, advance, suggest, open, g } = await versions(t);
  const next = await register('a');
  const old = await register('z');
  advance(8 * 86400000);
  await old.posttest();
  assert.equal((await old.recommend()).eligible, true);
  const selected = addRegressions(g, [old.hash], await suggest());
  advance();
  await next.posttest();
  assert.equal((await old.history()).state, 'eligible');
  assert.equal((await old.recommend()).eligible, false);
  assert.equal((await next.recommend()).eligible, true);
  assert.deepEqual(
    (await suggest()).items.map((s) => s.id),
    [next.id],
  );
  await assert.rejects(open(selected), { code: 'REGRESSION_STALE' });
  await next.withdraw();
  assert.equal((await next.recommend()).eligible, false);
  assert.equal((await old.recommend()).eligible, false);
  assert.deepEqual((await suggest()).items, []);
  await assert.rejects(open(selected), { code: 'REGRESSION_STALE' });
});

test('tied latest posttests withhold both regression versions, even after one is withdrawn', async (t) => {
  const { register, advance, suggest } = await versions(t);
  const first = await register('first');
  const second = await register('second');
  advance(8 * 86400000);
  await first.posttest();
  await second.posttest();
  assert.deepEqual((await suggest()).items, []);
  assert.equal((await first.recommend()).eligible, false);
  assert.equal((await second.recommend()).eligible, false);
  await second.withdraw();
  assert.equal((await first.recommend()).eligible, false);
  assert.deepEqual((await suggest()).items, []);
});

test('non-regression recommendations keep their version-specific external scope', async (t) => {
  const { register, advance, suggest } = await versions(t);
  const first = await register('external-one', true);
  const second = await register('external-two', true);
  advance(8 * 86400000);
  await first.posttest();
  advance();
  await second.posttest();
  assert.equal((await first.recommend()).eligible, true);
  assert.equal((await second.recommend()).eligible, true);
  await second.withdraw();
  assert.equal((await first.recommend()).eligible, true);
  assert.equal((await second.recommend()).eligible, false);
  assert.deepEqual((await suggest()).items, []);
});
