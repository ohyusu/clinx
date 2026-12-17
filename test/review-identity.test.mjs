import assert from 'node:assert/strict';
import test from 'node:test';
import { reconstructRetest } from '../dist/feedback.js';
import { bytesHash, digest } from '../dist/identity.js';
import { prepareCommand } from '../dist/prepare.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { evaluate, goalId, matchesBuild } from '../dist/verify.js';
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

const agreed = {
  ...goal,
  freshnessSeconds: 10,
  checks: [{ ...goal.checks[0], method: 'review' }],
  combinations: [{ ...goal.combinations[0], checks: ['page'] }],
};
const report = { check: 'page', combination: 'local', description: 'Filter disappeared' };
const manual = (api, r, ...items) => record(api, r, items, 'manual');

test('subjective passes still count but cannot erase an identified mismatch, even on expiry', async (t) => {
  let now = 1000;
  const { api } = await personal(t, () => now);
  let r = await deliver(api, await open(api, agreed));
  const read = () => api.result('w');
  const pass = () => observe(content(), 'page', 'pass', now);
  const empty = () => ({ ...pass(), loaded: [] });
  r = await api.apply(request('feedback', { ...target(r), issue: report }));
  now = 2000;
  r = await manual(api, r, empty());
  const initial = await read();
  assert(initial.ready);
  assert.equal(initial.issues[0].retest.state, 'ready');
  assert(!matchesBuild(initial.cells[0].facts[0], initial.content));
  now = 3000;
  r = await manual(api, r, observe(content('other'), 'page', 'pass', now), pass());
  assert.equal((await read()).action, 'check-components');
  now = 4000;
  r = await manual(api, r, empty());
  for (const time of [4000, 13000]) {
    now = time;
    const v = await read();
    assert.equal(v.action, 'check-components');
    assert.equal(v.ready, false);
    assert.equal(v.cells[0].state, 'unknown');
    assert.equal(v.issues[0].retest.state, 'unconfirmed');
    await assert.rejects(
      api.apply(
        request('close', {
          ...target(r),
          evidence: v.evidence,
          issueId: v.issues[0].id,
          reason: 'Rechecked',
        }),
      ),
      { code: 'RETEST' },
    );
  }
  now = 14000;
  r = await manual(api, r, pass());
  const corrected = await read();
  assert(corrected.ready);
  assert.equal(corrected.issues[0].retest.event, r.seq);
  r = await api.apply(
    request('close', {
      ...target(r),
      issueId: corrected.issues[0].id,
      evidence: corrected.evidence,
      reason: 'Rechecked',
    }),
  );
  r = await api.apply(
    request('review', {
      ...target(r),
      evidence: (await read()).evidence,
      opinions: [opinion('page')],
    }),
  );
  assert((await read()).accepted);
  now = 15000;
  r = await manual(api, r, empty());
  now = 24000;
  assert.equal((await read()).action, 'check-components');
  r = await api.apply(request('restart', { ...target(r), reason: 'Reset consumer' }));
  await manual(api, r, empty());
  assert((await read()).ready);
});

test('only a fresh, later, complete load in the affected cell resolves component drift', async (t) => {
  const { api } = await personal(t, () => 1000);
  const build = content();
  build.components.push({ ...content('second').components[0], id: 'api' });
  const scope = {
    ...agreed,
    combinations: [...agreed.combinations, { ...agreed.combinations[0], id: 'other' }],
  };
  await deliver(api, await open(api, scope), build);
  const { work } = await api.result('w');
  const viewer = await api.me();
  const full = {
    ...observe(build, 'page', 'pass', 4000),
    method: 'review',
    producer: 'self',
    event: 5,
    candidate: work.candidate,
    rev: work.rev,
    window: work.window,
    policy: goalId(work),
  };
  const empty = { ...full, loaded: [], observedAt: 5000, event: 6 };
  const wrong = { ...full, loaded: full.loaded.slice(1), observedAt: 3000, event: 4 };
  const read = (rows, revoked = new Set()) =>
    evaluate(
      {
        work,
        content: build,
        findings: [...rows, empty, { ...empty, combination: 'other' }],
        issues: [],
        opinions: [],
        revoked,
        now: 6000,
        complete: true,
      },
      viewer,
    );
  for (const loaded of [
    wrong.loaded,
    [full.loaded[0], full.loaded[0]],
    [...full.loaded, ...wrong.loaded],
    observe(content('old')).loaded,
  ]) {
    const v = read([{ ...wrong, loaded }]);
    assert.deepEqual(
      v.cells.map((c) => c.state),
      ['unknown', 'pass'],
    );
    assert.equal(v.action, 'check-components');
  }
  for (const change of [
    { observedAt: 2999 },
    { observedAt: 3000 },
    { event: 4 },
    { method: 'automated' },
    { method: 'note' },
    { window: 2 },
    { rev: 2 },
    { policy: digest('stale') },
    { combination: 'other' },
    { observedAt: 7000 },
  ]) {
    assert.equal(read([wrong, { ...full, ...change }]).ready, false, JSON.stringify(change));
  }
  assert(!read([wrong, full], new Set(['self/5'])).ready);
  assert(!read([wrong], new Set(['self/4'])).ready);
  assert(read([wrong, { ...full, loaded: [...full.loaded].reverse() }]).ready);
  assert(
    read([
      { ...wrong, observedAt: 999 },
      { ...wrong, method: 'note' },
      { ...wrong, window: 2 },
    ]).ready,
  );
  assert.equal(read([wrong, { ...full, outcome: 'fail' }]).cells[0].state, 'conflict');
});

test('a scene retest must identify the same component on the current build, through closure and history', async (t) => {
  const db = new LocalDatabase(temp(t));
  t.after(() => db.close());
  let now = Date.now();
  const project = 'group',
    owner = { mode: 'team', token: await initTeam(db, project, 'owner') };
  async function grant(actor, roles) {
    const { token } = await setMember(db, project, owner, actor, roles, 0);
    return new Workspace(db, project, { mode: 'team', token }, () => ++now);
  }
  const author = await grant('author', ['contributor']);
  const qa = await grant('qa', ['reviewer']);
  const scope = { ...agreed, independent: true, executor: 'author', reviewer: 'qa' };
  const bytes = Buffer.from('<button>Next</button>');
  const artifact = bytesHash(bytes);
  const original = content();
  original.components[0].artifact = artifact;
  let r = await deliver(author, await open(author, scope), original);
  r = await author.attach(
    request('attach', {
      ...target(r),
      project,
      publisher: 'author',
      publisherEpoch: 1,
      recipient: 'qa',
      recipientEpoch: 1,
      component: 'app',
      size: bytes.length,
      artifact,
      format: 'html',
      expiresAt: now + 600000,
    }),
    bytes.toString('base64'),
  );
  const scene = {
    event: r.seq,
    component: 'app',
    artifact,
    width: 800,
    height: 600,
    actions: [{ kind: 'button', name: 'Next' }],
  };
  const reproduction = {
    before: 'Filtered',
    steps: ['点击「Next」'],
    after: 'Not filtered',
    scene,
  };
  r = await qa.apply(request('feedback', { ...target(r), issue: { ...report, reproduction } }));
  const read = () => qa.result('w');
  const capture = (c) => observe(c, 'page', 'pass', ++now);
  const other = content('other');
  other.components[0].id = 'different';
  r = await manual(qa, await deliver(author, r, other), capture(other));
  assert.equal((await read()).issues[0].retest.state, 'unconfirmed');
  const fixed = content('fixed');
  const empty = () => ({ ...capture(fixed), loaded: [] });
  r = await manual(qa, await deliver(author, r, fixed), empty());
  const first = await read();
  const issueId = first.issues[0].id;
  const reason = 'Replayed the original steps';
  assert(first.ready);
  assert(!first.accepted);
  assert.equal(first.issues[0].retest.state, 'unconfirmed');
  const forged = { event: r.seq, finding: digest(first.cells[0].facts[0]) };
  await assert.rejects(
    qa.apply(
      request('close', {
        ...target(r),
        issueId,
        evidence: first.evidence,
        reason,
        confirmed: forged,
      }),
    ),
    { code: 'RETEST' },
  );
  Object.assign(first.issues[0].retest, forged, { state: 'ready', factIndex: 0 });
  assert.throws(() => prepareCommand(first, 'forged', 'close', { issueId, event: r.seq, reason }), {
    code: 'RETEST',
  });
  const prior = capture(fixed);
  r = await manual(qa, r, capture(original));
  assert.equal((await read()).action, 'check-components');
  r = await manual(qa, r, capture(fixed), empty());
  const proof = r.seq;
  r = await manual(qa, r, prior, empty());
  const current = await read();
  const witness = current.issues[0].retest;
  assert.equal(witness.event, proof);
  assert.equal(witness.factIndex, 1);
  assert.equal(witness.finding, digest(current.cells[0].facts[1]));
  const actor = await qa.me();
  const snap = {
    work: current.work,
    content: fixed,
    findings: [...current.cells[0].facts, ...current.cells[0].excluded.map((x) => x.fact)].sort(
      (a, b) => a.event - b.event,
    ),
    issues: current.issues,
    opinions: [],
    complete: true,
    revoked: new Set(),
    now,
  };
  for (const outcome of ['unknown', 'fail']) {
    const extra = { ...snap.findings.at(-1), outcome };
    const conflict = evaluate({ ...snap, findings: [...snap.findings, extra] }, actor);
    assert.equal(
      conflict.issues[0].retest.state,
      outcome === 'unknown' ? 'unconfirmed' : 'conflict',
    );
    assert.equal(conflict.issues[0].retest.finding, undefined);
  }
  assert.equal(
    evaluate({ ...snap, revoked: new Set(['qa/' + proof]) }, actor).issues[0].retest.state,
    'unconfirmed',
  );
  const command = prepareCommand(current, 'verified', 'close', {
    issueId,
    event: proof,
    reason,
  }).command;
  const closure = await qa.apply(command);
  const history = await qa.feedback('w', issueId);
  assert.deepEqual(history.observation, current.cells[0].facts[1]);
  assert.equal(
    reconstructRetest(
      project,
      'w',
      history.issue,
      first.cells[0].facts[0],
      { ...closure, retest: forged },
      scope,
      scope,
      fixed,
    ),
    null,
  );
});
