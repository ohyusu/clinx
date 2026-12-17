import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { digest } from '../dist/identity.js';
import { Reproduction } from '../dist/schema.js';
import { evaluate } from '../dist/verify.js';
import {
  content,
  deliver,
  goal,
  observe,
  open,
  personal,
  request,
  record,
  target,
} from './helpers.mjs';

const steps = {
  before: 'The list shows page one',
  steps: ['Filter by city', 'Go to the next page'],
  after: 'The filter disappears',
};
const problem = {
  combination: 'local',
  check: 'page',
  description: 'Retry lost the filter',
  reproduction: steps,
};
async function setup(t) {
  let now = 100000;
  const { api, dir } = await personal(t, () => ++now);
  const candidate = content();
  const initial = await deliver(api, await open(api), candidate);
  const view = () => api.result('w');
  const report = async (r, issue = problem) =>
    api.apply(request('feedback', { ...target(r), issue }));
  const capture = (c = candidate, check = 'page', outcome = 'pass') =>
    observe(c, check, outcome, ++now);
  const advance = () => {
    now += goal.freshnessSeconds * 1000;
  };
  return { api, dir, initial, candidate, view, report, capture, advance };
}
function confirmation(q) {
  const { event, finding } = q.retest;
  return { event, finding };
}
function close(view, confirmed, idx = 0) {
  return request('close', {
    ...target(view.work),
    issueId: view.issues[idx].id,
    evidence: view.evidence,
    ...(confirmed ? { confirmed } : {}),
    reason: 'Repeated the steps with the original data',
  });
}
test('a report is plain, bounded and rejects invisible instructions and missing steps without saving', async (t) => {
  const { report, initial, view } = await setup(t);
  for (const invalid of [
    { before: '' },
    { after: '\ntext' },
    { before: 'a'.repeat(601) },
    { steps: [] },
    { steps: [''] },
    { steps: Array(9).fill('click') },
    { steps: ['a'.repeat(241)] },
    { steps: ['\u202ereverse'] },
    { steps: ['one\ntwo'] },
    { steps: ['a\x1bb'] },
    { capture: 'file' },
  ]) {
    await assert.rejects(report(initial, { ...problem, reproduction: { ...steps, ...invalid } }));
  }
  assert.equal((await view()).work.seq, initial.seq);
  assert(
    Reproduction.safeParse({
      before: 'a'.repeat(600),
      steps: Array(8).fill('b'.repeat(240)),
      after: 'c'.repeat(600),
    }).success,
  );
});
test('fresh observations must match the issue, scope, candidate and the reviewed confirmation', async (t) => {
  const { api, initial, view, report, capture } = await setup(t);
  const r = await report(initial);
  const next = content('corrected');
  const replacement = await deliver(api, r, next);
  const other = await record(api, replacement, [capture(next, 'query')]);
  const waiting = await view();
  assert.equal(waiting.issues[0].retest.state, 'waiting');
  await assert.rejects(api.apply(close(waiting)), { code: 'RETEST' });
  const stale = await record(api, other, [capture()]);
  assert.equal((await view()).issues[0].retest.state, 'unconfirmed');
  const updated = await record(api, stale, [capture(next)]);
  const match = await view();
  const q = match.issues[0];
  assert.equal(q.retest.candidate, replacement.candidate);
  assert.equal(q.retest.state, 'ready');
  assert.equal(q.retest.finding, digest(match.cells.find((c) => c.check === 'page').facts.at(-1)));
  assert.equal(q.retest.event, updated.seq);
  assert.equal(match.accepted, false);
  const witness = confirmation(q);
  for (const value of [
    undefined,
    { ...witness, event: stale.seq },
    { ...witness, finding: digest('other') },
  ])
    await assert.rejects(api.apply(close(match, value)), { code: 'CONFIRM_RETEST' });
  const command = close(match, witness);
  const receipt = await api.apply(command);
  assert.deepEqual(receipt.retest, witness);
  assert.deepEqual(await api.apply(command), receipt);
  const final = await view();
  assert.deepEqual(final.issues[0].retest, { state: 'verified', candidate: replacement.candidate });
  assert.equal(final.accepted, false);
  assert.deepEqual((await api.history('w')).items.at(-1).command.confirmed, witness);
});
test('one observation cannot close a later report and a new pass displaces the earlier selection', async (t) => {
  const { api, initial, view, report, capture } = await setup(t);
  const first = await report(initial);
  const seen = await record(api, first, [capture()]);
  const proof = confirmation((await view()).issues[0]);
  const later = await report(seen);
  const after = await view();
  assert.deepEqual(
    after.issues.map((q) => q.retest.state),
    ['ready', 'waiting'],
  );
  await assert.rejects(api.apply(close(after, proof, 1)), { code: 'RETEST' });
  await record(api, later, [capture()]);
  const current = await view();
  await assert.rejects(api.apply(close(current, proof)), { code: 'CONFIRM_RETEST' });
  await api.apply(close(current, confirmation(current.issues[0])));
  assert.deepEqual(
    (await view()).issues.map((q) => q.retest.state),
    ['verified', 'ready'],
  );
});
test('expiry, unknown, conflict, pending reservations and partial reads cannot authorize closure', async (t) => {
  const { api, initial, view, report, capture, candidate, advance } = await setup(t);
  const opened = await report(initial);
  const checked = await record(api, opened, [capture()]);
  const current = await view();
  const findings = current.cells.flatMap((c) => c.facts);
  const snap = {
    work: current.work,
    content: candidate,
    findings,
    issues: current.issues,
    opinions: [],
    complete: true,
    revoked: new Set(),
    now: current.work.updatedAt,
  };
  const actor = await api.me();
  for (const [change, state] of [
    [{ complete: false }, 'incomplete'],
    [{ work: { ...snap.work, pending: {} } }, 'unconfirmed'],
    [{ revoked: new Set(['self']) }, 'unconfirmed'],
  ]) {
    const retest = evaluate({ ...snap, ...change }, actor).issues[0].retest;
    assert.equal(retest.state, state);
    assert.equal(retest.finding, undefined);
  }
  const old = close(current, confirmation(current.issues[0]));
  advance();
  assert.equal((await view()).issues[0].retest.state, 'unconfirmed');
  await assert.rejects(api.apply(old), { code: 'STALE_EVIDENCE' });
  const fail = await record(api, checked, [capture(candidate, 'page', 'fail')]);
  assert.equal((await view()).issues[0].retest.state, 'failed');
  await record(api, fail, [capture()]);
  const conflict = await view();
  assert.equal(conflict.issues[0].retest.state, 'conflict');
  await assert.rejects(api.apply(close(conflict)), { code: 'RETEST' });
});

test('read-only history restores the report and exact closure after later scope and candidate changes', async (t) => {
  const { api, dir, initial, view, report, capture, advance } = await setup(t);
  const cli = (...args) =>
    execFileSync(process.execPath, [resolve('bin/clinx.mjs'), 'show', 'w', ...args], {
      cwd: dir,
      env: { HOME: dir, PATH: process.env.PATH, CLINX_HOME: dir },
      encoding: 'utf8',
    });
  const revise = (r, changes) =>
    api.apply(
      request('revise', {
        expected: r.seq,
        reason: 'Updated instructions',
        goal: { ...goal, ...changes },
      }),
    );
  const updated = await revise(initial, { title: 'Keep selected city' });
  const a = await deliver(api, updated, content('before'));
  const opened = await report(a);
  const { id } = (await view()).issues[0];
  const read = () => api.feedback('w', id);
  await assert.rejects(read(), { code: 'NOT_FOUND' });
  const revision = await revise(opened, { detail: 'Recheck the filter on page two' });
  const b = content('after');
  const next = await deliver(api, revision, b);
  await record(api, next, [capture(b, 'query'), capture(b)]);
  const now = await view();
  const confirmed = confirmation(now.issues[0]);
  const closure = await api.apply(close(now, confirmed));
  const history = await read();
  assert.equal(history.issue.candidate, a.candidate);
  assert.equal(history.issue.rev, a.rev);
  assert.equal(history.observation.rev, revision.rev);
  assert.equal(history.observation.candidate, next.candidate);
  assert.deepEqual(history.criterion, goal.checks[0]);
  assert.deepEqual(history.group, goal.combinations[0]);
  assert.equal(digest(history.observation), confirmed.finding);
  assert.deepEqual(history.closure, closure);
  const changed = await revise(closure, {
    checks: [{ ...goal.checks[0], expect: 'Different route' }, goal.checks[1]],
  });
  const c = content('later');
  await record(api, await deliver(api, changed, c), [capture(c)]);
  advance();
  const before = await view();
  assert.deepEqual(await read(), history);
  assert.match(cli(), new RegExp('clinx show w --feedback ' + id));
  assert.equal(JSON.parse(cli('--json')).work.rev, changed.rev);
  assert.deepEqual(JSON.parse(cli('--feedback', id, '--json')), history);
  await assert.rejects(api.feedback('elsewhere', id), { code: 'NOT_FOUND' });
  assert.equal((await view()).work.seq, before.work.seq);
});
