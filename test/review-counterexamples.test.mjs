import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalDatabase } from '../dist/storage/database.js';
import { operationsCommand } from '../dist/operations/commands.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import {
  content,
  deliver,
  goal,
  observe,
  open,
  opinion,
  personal,
  record,
  request,
  target,
  temp,
} from './helpers.mjs';

const issue = {
  combination: 'local',
  check: 'page',
  description: 'A nearby city appears on page 2',
};
const feedback = (api, r) => api.apply(request('feedback', { ...target(r), issue }));
async function close(api, r) {
  const view = await api.result('w');
  return api.apply(
    request('close', {
      ...target(r),
      issueId: view.issues[0].id,
      evidence: view.evidence,
      reason: 'Reproduced and retested',
    }),
  );
}
async function team(t, scope = goal) {
  let now = 10_000;
  const db = new LocalDatabase(temp(t));
  t.after(() => db.close());
  const project = 'project',
    admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const grant = async (actor, roles, epoch = 0) => {
    const { token } = await setMember(db, project, admin, actor, roles, epoch);
    return new Workspace(db, project, { mode: 'team', token }, () => ++now);
  };
  const author = await grant('author', ['contributor']);
  const reporter = await grant('reporter', ['contributor']);
  const judge = await grant('qa', ['verifier']);
  const reviewer = await grant('reviewer', ['reviewer']);
  const r = await deliver(
    author,
    await open(author, { ...scope, independent: true, executor: 'author', reviewer: 'reviewer' }),
  );
  const observation = (check) => observe(content(), check, 'pass', ++now);
  return { r, grant, author, reporter, judge, reviewer, observation };
}

test('re-ingesting a passing observation captured before feedback cannot close it', async (t) => {
  let now = 1000;
  const { api } = await personal(t, () => now);
  let r = await deliver(api, await open(api));
  const old = observe(content(), 'page', 'pass', now);
  r = await record(api, r, [old]);
  now += 100;
  r = await feedback(api, r);
  now += 100;
  r = await record(api, r, [old]);
  await assert.rejects(close(api, r));
  assert.equal((await api.result('w')).issues[0].resolved, null);
});
test('a reporter now limited to reading cannot close feedback with a new token', async (t) => {
  const { r, grant, reporter, judge, reviewer, observation } = await team(t);
  const filed = await feedback(reporter, r);
  const checked = await record(judge, filed, [observation('page')]);
  const reader = await grant('reporter', ['reader'], 1);
  await assert.rejects(reporter.result('w'));
  await assert.rejects(close(reader, checked));
  assert.equal((await reader.result('w')).issues[0].resolved, null);
  await close(reviewer, checked);
});
for (const [description, change] of [
  [
    'reuse check ID for a weaker expectation',
    (g) => ({
      ...g,
      checks: g.checks.map((c) => (c.id === 'page' ? { ...c, expect: 'The page opens' } : c)),
    }),
  ],
  [
    'remove the disputed behavior',
    (g) => ({
      ...g,
      checks: g.checks.slice(1),
      combinations: [{ ...g.combinations[0], checks: ['query'] }],
    }),
  ],
  [
    'retarget a combination while retaining its ID',
    (g) => ({ ...g, combinations: [{ ...g.combinations[0], consumer: 'alternate client' }] }),
  ],
]) {
  test('an ordinary scope revision cannot silently ' + description, async (t) => {
    const { api } = await personal(t);
    const r = await feedback(api, await deliver(api, await open(api)));
    await assert.rejects(
      api.apply(
        request('revise', { expected: r.seq, goal: change(goal), reason: 'Narrow the target' }),
      ),
    );
    const view = await api.result('w');
    assert.equal(view.work.rev, 1);
    assert.equal(view.issues[0].resolved, null);
  });
}
test('a manual reviewer who positively identifies another build cannot satisfy this check', async (t) => {
  const { api } = await personal(t);
  const r = await deliver(
    api,
    await open(api, { ...goal, checks: goal.checks.map((c) => ({ ...c, method: 'review' })) }),
  );
  await record(api, r, [observe(content('stale'), 'page')], 'manual');
  const result = await api.result('w');
  assert.equal(result.passing, 0);
  assert.equal(result.cells[0].excluded[0].reason, 'wrong-components');
});
test('revocation invalidates decisions even after restoring the same member and reading the old receipt', async (t) => {
  const { r, grant, judge, reviewer, observation } = await team(t);
  const checked = await record(judge, r, [observation('page'), observation('query')]);
  const view = await reviewer.result('w');
  const command = request('review', {
    ...target(checked),
    evidence: view.evidence,
    opinions: [opinion('page'), opinion('query')],
  });
  const receipt = await reviewer.apply(command);
  assert.equal((await reviewer.result('w')).accepted, true);
  await grant('reviewer', [], 1);
  await assert.rejects(reviewer.apply(command));
  const restored = await grant('reviewer', ['reviewer'], 2);
  assert.equal((await restored.result('w')).accepted, false);
  assert.deepEqual(await restored.receipt(command.requestId), receipt);
  assert.equal((await restored.result('w')).accepted, false);
  const history = await restored.history('w');
  assert.equal(history.items.filter((i) => i.command.type === 'review').length, 1);
});
test('expiry of a late conflict does not revive a decision made before its arrival', async (t) => {
  let now = 1000;
  const { api } = await personal(t, () => now);
  let r = await deliver(api, await open(api, { ...goal, freshnessSeconds: 10 }));
  const failed = observe(content(), 'page', 'fail', now);
  now = 3000;
  r = await record(api, r, [
    observe(content(), 'page', 'pass', now),
    observe(content(), 'query', 'pass', now),
  ]);
  const view = await api.result('w');
  r = await api.apply(
    request('review', {
      ...target(r),
      evidence: view.evidence,
      opinions: [opinion('page'), opinion('query')],
    }),
  );
  assert.equal((await api.result('w')).accepted, true);
  now = 4000;
  await record(api, r, [failed]);
  assert.equal((await api.result('w')).accepted, false);
  now = 11500;
  assert.equal((await api.result('w')).accepted, false);
});

const exploratoryGoal = {
  ...goal,
  freshnessSeconds: 10,
  checks: [goal.checks[0], { ...goal.checks[1], category: 'explore' }],
  combinations: [
    ...goal.combinations,
    { ...goal.combinations[0], id: 'alternate', consumer: 'mobile', checks: ['query'] },
  ],
};
function reviewCells(view) {
  return view.cells.map(({ check, combination, cellEvidence }) => ({
    ...opinion(check),
    combination,
    ...(cellEvidence ? { cellEvidence } : {}),
  }));
}

test('an exploratory conflict stays scoped to its combination after restart and expiry', async (t) => {
  let now = 1000;
  const clock = () => now;
  const { api, database, dir } = await personal(t, clock);
  let r = await deliver(api, await open(api, exploratoryGoal));
  const late = observe(content(), 'query', 'fail', now);
  now = 3000;
  const query = observe(content(), 'query', 'pass', now);
  r = await record(api, r, [
    observe(content(), 'page', 'pass', now),
    query,
    { ...query, combination: 'alternate' },
  ]);
  const initial = await api.result('w');
  const opinions = reviewCells(initial);
  assert.equal(opinions[0].cellEvidence, undefined);
  assert.match(opinions[1].cellEvidence, /^[a-f0-9]{64}$/);
  assert.notEqual(opinions[1].cellEvidence, opinions[2].cellEvidence);
  const command = request('review', { ...target(r), evidence: initial.evidence, opinions });
  r = await api.apply(command);
  assert.deepEqual(
    (await api.result('w')).cells.map((c) => c.opinion),
    opinions,
  );
  now = 4000;
  await record(api, r, [late]);
  await database.close();
  const reopened = new LocalDatabase(dir);
  t.after(() => reopened.close());
  const again = new Workspace(reopened, 'local', { mode: 'personal' }, clock);
  for (const [at, state] of [
    [4000, 'conflict'],
    [11500, 'pass'],
  ]) {
    now = at;
    const current = await again.result('w');
    assert.equal(current.evidence, initial.evidence);
    assert.equal(current.accepted, true);
    assert.equal(current.action, 'accepted');
    assert.equal(current.cells[1].state, state);
    assert.notEqual(current.cells[1].cellEvidence, opinions[1].cellEvidence);
    assert.deepEqual(
      current.cells.map((c) => c.opinion),
      [opinions[0], undefined, opinions[2]],
    );
  }
  assert.deepEqual((await again.history('w', r.seq - 1)).items[0].command, command);
  assert.equal((await operationsCommand(['health', '--state', dir])).storage, 'checked');
});

test('stale or missing exploratory evidence rejects the batch even with the same work sequence and a remaining pass', async (t) => {
  let now = 1000;
  const { api } = await personal(t, () => now);
  let r = await deliver(api, await open(api, exploratoryGoal));
  const old = observe(content(), 'query', 'pass', now);
  now = 3000;
  const query = observe(content(), 'query', 'pass', now);
  r = await record(api, r, [
    old,
    observe(content(), 'page', 'pass', now),
    query,
    { ...query, combination: 'alternate' },
  ]);
  const initial = await api.result('w');
  const opinions = reviewCells(initial);
  const review = (items) =>
    api.apply(
      request('review', {
        ...target(r),
        evidence: initial.evidence,
        opinions: items,
      }),
    );
  now = 11000;
  const changed = await api.result('w');
  assert.equal(changed.cells[1].state, 'pass');
  assert.notEqual(changed.cells[1].cellEvidence, opinions[1].cellEvidence);
  for (const stale of [opinions[1], opinion('query'), { ...opinions[2], combination: 'local' }]) {
    await assert.rejects(review([opinions[0], stale]), { code: 'STALE_EVIDENCE' });
    const unchanged = await api.result('w');
    assert.equal(unchanged.work.seq, r.seq);
    assert.ok(unchanged.cells.every((cell) => !cell.opinion));
  }
  await review(reviewCells(changed));
  assert.equal((await api.result('w')).accepted, true);
});

test('revoking the exploratory verifier leaves mandatory decisions intact and requires a new opinion on fresh evidence', async (t) => {
  const { r, grant, judge, reviewer, observation } = await team(t, exploratoryGoal);
  const other = await grant('other', ['verifier']);
  const required = await record(judge, r, [observation('page')]);
  const observed = await record(other, required, [observation('query')]);
  const initial = await reviewer.result('w');
  const signed = await reviewer.apply(
    request('review', {
      ...target(observed),
      evidence: initial.evidence,
      opinions: reviewCells(initial).slice(0, 2),
    }),
  );
  await grant('other', [], 1);
  const revoked = await reviewer.result('w');
  assert.equal(revoked.accepted, true);
  assert.equal(revoked.cells[1].state, 'unknown');
  assert.equal(revoked.cells[1].opinion, undefined);
  await record(judge, signed, [observation('query')]);
  const fresh = await reviewer.result('w');
  assert.equal(fresh.accepted, true);
  assert.equal(fresh.cells[1].state, 'pass');
  assert.equal(fresh.cells[1].opinion, undefined);
});

test('revoking the verifier of a new conflict must not resurrect a historical acceptance', async (t) => {
  const { r, grant, judge, reviewer, observation } = await team(t);
  const second = await grant('second', ['verifier']);
  const checked = await record(judge, r, [observation('page'), observation('query')]);
  const view = await reviewer.result('w');
  const signed = await reviewer.apply(
    request('review', {
      ...target(checked),
      evidence: view.evidence,
      opinions: [opinion('page'), opinion('query')],
    }),
  );
  assert.equal((await reviewer.result('w')).accepted, true);
  await record(second, signed, [{ ...observation('query'), outcome: 'fail' }]);
  assert.equal((await reviewer.result('w')).accepted, false);
  await grant('second', [], 1);
  const current = await reviewer.result('w');
  assert.equal(current.accepted, false);
  assert.ok(current.cells.every((c) => c.opinion === undefined));
});
test('withdrawal requires current permission, the exact evidence and an explicit reason, then permits a scope change', async (t) => {
  const { r, grant, author, reporter, reviewer } = await team(t);
  const other = await grant('other', ['reviewer']);
  const filed = await feedback(reporter, r);
  const view = await reviewer.result('w');
  const command = request('withdraw', {
    ...target(filed),
    issueId: view.issues[0].id,
    evidence: view.evidence,
    reason: 'This behavior belongs to another request',
  });
  await assert.rejects(author.apply(command));
  await assert.rejects(other.apply(command));
  const reader = await grant('reporter', ['reader'], 1);
  await assert.rejects(reader.apply(command));
  await assert.rejects(reviewer.apply({ ...command, reason: ' ' }));
  await assert.rejects(reviewer.apply({ ...command, evidence: '0'.repeat(64) }));
  const receipt = await reviewer.apply(command);
  const resolved = (await reviewer.result('w')).issues[0].resolved;
  assert.equal(resolved.kind, 'withdrawn');
  assert.equal(resolved.reason, command.reason);
  assert.equal(resolved.by, 'reviewer');
  const origin = (await author.result('w')).work.goal;
  const updated = {
    ...origin,
    checks: origin.checks.slice(1),
    combinations: [{ ...origin.combinations[0], checks: ['query'] }],
  };
  const revision = await author.apply(
    request('revise', { expected: receipt.seq, goal: updated, reason: 'Focus on the API' }),
  );
  assert.equal(revision.rev, 2);
  assert.deepEqual(await reviewer.apply(command), receipt);
  const next = await author.result('w');
  assert.equal(next.work.seq, revision.seq);
  assert.equal(next.accepted, false);
  assert.equal(next.issues[0].candidate, r.candidate);
  assert.deepEqual(next.issues[0].resolved, resolved);
  const history = await reviewer.history('w', filed.seq);
  assert.deepEqual(
    history.items.map((x) => x.command.type),
    ['withdraw', 'revise'],
  );
  assert.deepEqual(history.items[0].command, command);
});
test('unrelated revisions retain the original issue and require new delivery and review', async (t) => {
  const { r, author, reporter, judge, reviewer, observation } = await team(t);
  const filed = await feedback(reporter, r);
  const { work, issues } = await author.result('w');
  const g = {
    ...work.goal,
    checks: work.goal.checks.map((c) =>
      c.id === 'query' ? { ...c, expect: 'City ID remains in the query string' } : c,
    ),
  };
  const updated = await author.apply(
    request('revise', {
      expected: filed.seq,
      goal: g,
      reason: 'Clarify the separate API requirement',
    }),
  );
  const pending = await reviewer.result('w');
  assert.equal(pending.work.candidate, null);
  const stored = ({ retest, ...ticket }) => ticket;
  assert.deepEqual(pending.issues.map(stored), issues.map(stored));
  assert.deepEqual(issues[0].retest, { state: 'waiting', candidate: r.candidate });
  assert.deepEqual(pending.issues[0].retest, { state: 'waiting', candidate: null });
  const second = await deliver(author, updated);
  const checked = await record(judge, second, [observation('query')]);
  await assert.rejects(close(reviewer, checked));
  const retested = await record(judge, checked, [observation('page')]);
  await close(reviewer, retested);
  const result = await reviewer.result('w');
  assert.equal(result.issues[0].resolved.kind, 'verified');
  assert.equal(result.issues[0].rev, 1);
  assert.equal(result.work.rev, 2);
  assert.equal(result.accepted, false);
});
