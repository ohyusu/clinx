import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { render } from '../dist/output.js';
import { evaluate } from '../dist/verify.js';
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
} from './helpers.mjs';

const scope = {
  ...goal,
  checks: [
    goal.checks[0],
    { ...goal.checks[1], category: 'protect' },
    {
      ...goal.checks[0],
      id: 'hint',
      category: 'explore',
      method: 'review',
      when: 'Clear the filter',
      expect: 'Show the list of cities',
    },
  ],
  combinations: [
    { ...goal.combinations[0], checks: ['page', 'query', 'hint'] },
    {
      id: 'mobile',
      environment: 'staging',
      consumer: 'phone',
      data: 'cities-v2',
      checks: ['page'],
    },
  ],
};
async function setup(t, g = goal) {
  let now = Date.now() - 10000;
  const { api, dir } = await personal(t, () => ++now);
  const current = () => api.result('w');
  const build = { ...content('City filter'), preview: 'http://localhost:3000/cities' };
  const first = await open(api, g);
  const capture = (check = 'page', outcome = 'pass') => observe(build, check, outcome, ++now);
  const cli = (...args) =>
    execFileSync(process.execPath, [resolve('bin/clinx.mjs'), 'show', 'w', ...args], {
      cwd: dir,
      env: { HOME: dir, PATH: process.env.PATH, CLINX_HOME: dir },
      encoding: 'utf8',
    });
  return { api, build, first, current, capture, cli };
}
const show = (data) => render(data, false);
test('show from outside the checkout describes the handoff and each scoped check without writing', async (t) => {
  const { api, build, first, current, capture, cli } = await setup(t, scope);
  const initial = cli();
  assert.match(initial, /Delivery  none for this revision/);
  assert.match(initial, /Not accepted/);
  assert.match(initial, /Actual  no applicable observation/);
  const d = await deliver(api, first, build);
  const checked = await record(api, d, [
    capture(),
    capture('query'),
    { ...capture(), combination: 'mobile', actual: 'Beijing only on mobile' },
  ]);
  await record(
    api,
    checked,
    [{ ...capture('hint', 'unknown'), loaded: [], actual: 'No hint shown' }],
    'manual',
  );
  const view = await current();
  const text = cli();
  assert.equal(text, show(view) + '\n');
  assert.equal(cli('--json'), JSON.stringify(view) + '\n');
  assert.deepEqual(await current(), view);
  for (const item of [
    scope.title,
    'local/w  r1',
    'target preview',
    scope.detail,
    scope.restrictions[0],
    'Requested by  self',
    'executor self',
    'reviewer self',
    'Delivery  City filter',
    'by self',
    build.summary,
    build.preview,
    'verify the running version',
    d.candidate,
    'Required checks  3/3',
    'Not accepted',
    'Review the current evidence',
    'no decision',
    'environment test',
    'consumer browser',
    'data cities-v1',
    'environment staging',
    'consumer phone',
    'data cities-v2',
    'PASS  local/page  ·  required  ·  automated  ·  web',
    'PASS  local/query  ·  protection  ·  automated  ·  api',
    'UNKNOWN  local/hint  ·  exploratory  ·  manual review',
    'Actual  unknown  ·  No hint shown',
    'loaded build unverified',
    'run-1',
    'PASS  mobile/page',
    'Actual  pass  ·  Beijing only on mobile',
    ...scope.checks.flatMap((c) => ['When  ' + c.when, 'Expect  ' + c.expect]),
  ])
    assert.ok(text.includes(item), item);
  assert.equal(text.match(/Combination  local/g).length, 1);
  assert.equal(text.match(/loaded build unverified/g).length, 1);
  assert.deepEqual(JSON.parse(text.split('Request binding  ')[1]), {
    ...target(view.work),
    evidence: view.evidence,
  });
  const decide = async (stance) => {
    const r = await current();
    await api.apply(
      request('review', {
        ...target(r.work),
        evidence: r.evidence,
        opinions: [
          opinion('page', stance),
          opinion('query'),
          { ...opinion('page'), combination: 'mobile' },
        ],
      }),
    );
    return show(await current());
  };
  assert.match(
    await decide('reject'),
    /Not accepted.*reviewer.*\n[^]*Review  reject  ·  Checked the visible rows/,
  );
  assert.match(
    await decide('accept'),
    /Accepted for this goal and version only[^]*Review  accept  ·  Checked the visible rows/,
  );
});

test('summarizing repeated outcomes retains conflicts and separates inapplicable evidence', async (t) => {
  const { api, first, build, current, capture } = await setup(t);
  let r = await deliver(api, first, build);
  for (const actual of ['Early leak', 'Trial one', 'Trial two', 'Trial three', 'Last check']) {
    r = await record(api, r, [
      { ...capture('page', actual === 'Early leak' ? 'fail' : 'pass'), actual },
    ]);
  }
  await record(api, r, [{ ...capture('query'), actual: 'From a different build', loaded: [] }]);
  const text = show(await current());
  assert.match(text, /CONFLICT  local\/page/);
  assert.match(text, /Last recorded per outcome.*5 applicable observations/);
  assert.match(text, /Actual  fail  ·  Early leak/);
  assert.match(text, /Actual  pass  ·  Last check/);
  assert.match(text, /UNKNOWN  local\/query[^]*Excluded  1  ·  wrong-components/);
  assert.doesNotMatch(text, /Trial|From a different build|Accepted for/);
});

test('review assignment and pending or partial state describe the current work, without guessing', async (t) => {
  const { api, current } = await setup(t);
  const { work } = await current();
  const reviewer = await api.me();
  const snapshot = {
    work: {
      ...work,
      goal: { ...work.goal, independent: true, executor: 'developer', reviewer: 'previous' },
      assigned: 'inspector',
    },
    content: null,
    findings: [],
    issues: [],
    opinions: [],
    complete: false,
    revoked: new Set(),
    now: Date.now(),
  };
  const text = show(evaluate(snapshot, reviewer));
  assert.match(text, /partial result set.*independent review required/);
  assert.match(text, /executor developer.*reviewer inspector/);
  assert.doesNotMatch(text, /previous/);
  snapshot.work.assigned = null;
  snapshot.work.pending = { id: 'retry', actor: 'owner', at: Number.MAX_SAFE_INTEGER };
  const pending = show(evaluate(snapshot, reviewer));
  assert.match(pending, /reviewer unassigned/);
  assert.match(pending, /Pending operation  retry.*owner.*time unavailable/);
  assert.match(pending, /Do not send it again/);
});

test('a structured retest can be traced to its exact observation and read back as history', async (t) => {
  const { api, first, current, build, capture, cli } = await setup(t);
  const d = await deliver(api, first, build);
  const issue = {
    combination: 'local',
    check: 'page',
    description: 'Filter lost',
    reproduction: {
      before: 'City selected',
      steps: ['Go to page two'],
      after: 'All cities listed',
    },
  };
  const reported = await api.apply(request('feedback', { ...target(d), issue }));
  assert.match(show(await current()), /Retest  waiting/);
  const seen = await record(api, reported, [{ ...capture(), actual: 'Only 南京 returned' }]);
  const view = await current();
  const q = view.issues[0];
  const text = show(view);
  assert.match(text, /Before  City selected[^]*1\. Go to page two[^]*After  All cities listed/);
  assert.equal(text.match(/Only 南京 returned/g).length, 1);
  assert.ok(text.includes('Retest  ready  ·  #' + seen.seq));
  const confirmed = JSON.parse(text.split('Confirmation  ')[1].split('\n')[0]);
  assert.deepEqual(confirmed, { event: seen.seq, finding: q.retest.finding });
  for (const bad of [{ factIndex: 99 }, { event: 0 }, { finding: 'bogus' }]) {
    const changed = structuredClone(view);
    Object.assign(changed.issues[0].retest, bad);
    const output = show(changed);
    assert.match(output, /observation unavailable/);
    assert.doesNotMatch(output, /Retest  ready|Confirmation  /);
  }
  await api.apply(
    request('close', {
      ...target(view.work),
      issueId: q.id,
      confirmed,
      evidence: view.evidence,
      reason: 'Rechecked the second page',
    }),
  );
  const before = await current();
  const history = await api.feedback('w', q.id);
  const historical = cli('--feedback', q.id);
  assert.equal(historical, show(history) + '\n');
  assert.equal(cli('--feedback', q.id, '--json'), JSON.stringify(history) + '\n');
  assert.deepEqual(await current(), before);
  for (const item of [
    'Historical retest',
    'read only',
    'Current validity and acceptance are separate',
    'Only 南京 returned',
    'Closed by  self',
    goal.checks[0].expect,
    'Rechecked the second page',
    confirmed.finding,
  ])
    assert.ok(historical.includes(item), item);
  history.observation.actual = 'No longer the recorded observation';
  assert.throws(() => show(history), /Retest history does not match/);
});

test('plain text escapes injected terminal controls without mutating data or changing JSON bytes', async (t) => {
  const { api, first, build, current, capture } = await setup(t);
  await record(api, await deliver(api, first, build), [capture()]);
  const view = await current();
  const bad = '杭州🍀\x1b[31m\r\nFAKE\u009b\u202e\u2028\u2029\u200f\u200b\u0000\ud800';
  view.work.goal.detail = bad;
  view.work.goal.combinations[0].data = bad;
  view.content.summary = bad;
  view.cells[0].criterion.expect = bad;
  view.cells[0].facts[0].actual = bad;
  view.cells[0].opinion = { ...opinion('page'), reason: bad };
  const json = JSON.stringify(view);
  const text = show(view);
  assert.doesNotMatch(
    text,
    /[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Bidi_Control}\u2028\u2029\u200b\p{Cs}]/u,
  );
  assert.equal(text.match(/杭州🍀\\u001b\[31m\\u000d\\u000aFAKE/g).length, 6);
  assert.equal(render(view, true), json);
  assert.equal(JSON.stringify(view), json);
});
