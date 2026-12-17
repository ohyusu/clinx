import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalDatabase } from '../dist/storage/database.js';
import { initPersonal, initTeam, setMember } from '../dist/storage/access.js';
import { digest } from '../dist/identity.js';
import { Study } from '../dist/evaluation/model.js';
import { evaluate } from '../dist/evaluation/service.js';
import { pairedReport } from '../dist/evaluation/report.js';
import { evaluationCommand } from '../dist/evaluation/commands.js';

const file = (name) => fileURLToPath(new URL('../evals/' + name + '.json', import.meta.url));
const json = async (name) => JSON.parse(await readFile(file(name), 'utf8'));
const study = await json('study');
const data = await Promise.all(
  study.units.flatMap((u) => study.arms.map((a) => json('record-' + u.id + '-' + a.id))),
);
async function database(t) {
  const root = await mkdtemp(join(tmpdir(), 'eval-local-'));
  const db = new LocalDatabase(root);
  t.after(async () => {
    await db.close();
    await rm(root, { recursive: true, force: true });
  });
  return db;
}
test('frozen synthetic oracle rejects an incorrect consumer while direct API rows agree', async () => {
  const result = await evaluationCommand(['baseline']);
  assert.equal(result.valid, true);
  assert.equal(result.independentAgentEffect, 'not-measured');
  assert.equal(result.suite, study.units[0].oracle);
  assert.equal((await evaluationCommand(['grade', file('sample')])).failed.length, 0);
  const failed = await evaluationCommand(['grade', file('wrong-page')]);
  assert.equal(failed.failed.length, 1);
  assert.match(failed.failed[0].condition, /browser/);
});
test('personal fixture records paired measurements and never certifies an agent effect', async (t) => {
  const db = await database(t);
  await initPersonal(db, 'project');
  const ctx = { db, access: { mode: 'personal' }, project: 'project' };
  const action = (...args) => evaluationCommand(args, ctx);
  const frozen = await action('freeze', file('study'));
  assert.equal(frozen.registration, data[0].registration);
  assert.equal(frozen.assignments.length, 2);
  await assert.rejects(
    evaluate(ctx, 'freeze', { ...study, timeoutSeconds: 50 }),
    /original submission/,
  );
  await assert.rejects(
    evaluate(ctx, 'freeze', { ...study, phase: 'field', judges: ['other'] }),
    /team/,
  );
  let report = await action('report', study.id);
  assert.equal(report.status, 'incomplete');
  assert.equal(report.arms[0].missing, 2);
  assert.equal(report.arms[0].usageCoverage.unknownRate, 1);
  assert.equal(report.arms[0].stablePer100ActiveHours, null);
  assert.equal(report.arms[0].costPerStableMinor, null);
  for (const entry of data) await action('record', file('record-' + entry.unit + '-' + entry.arm));
  assert.equal((await evaluate(ctx, 'record', data[0])).replayed, true);
  await assert.rejects(
    evaluate(ctx, 'record', { ...data[0], outcome: 'fail', firstPass: false }),
    /different/,
  );
  await assert.rejects(
    evaluate(ctx, 'record', { ...data[0], task: digest('wrong') }),
    /pre-registered/,
  );
  report = await action('report', study.id);
  assert.equal(report.status, 'calibration-only');
  assert.equal(report.arms[0].stable, 1);
  assert.equal(report.arms[0].falseComplete, 1);
  assert.equal(report.arms[0].costMinor, 380);
  assert.equal(report.arms[0].usageCoverage.notSuggested, 2);
  assert.equal(report.arms[1].usageCoverage.used, 2);
  assert.equal(report.arms[1].usageCoverage.unknownRate, 0);
  // Both assignments contribute active time, including the failed one.
  assert.equal(report.arms[0].stablePer100ActiveHours, 360000 / (60 + 80));
  assert.equal(report.arms[1].stablePer100ActiveHours, 6000);
  assert.equal(report.arms[1].costPerStableMinor, 123);
  assert.equal(report.comparisons[0].estimate.gain, 0.5);
  assert.equal(report.comparisons[0].bounds.costRatio, null);
  assert.equal((await action('samples', study.id)).values.length, 4);
  assert.deepEqual((await action('registration', study.id)).assignments, frozen.assignments);
});
test('coverage uses all assignments and distinguishes missing records from unobserved usage in operator health', async (t) => {
  const { operationsCommand } = await import('../dist/operations/commands.js');
  const state = await mkdtemp(join(tmpdir(), 'eval-usage-'));
  const db = new LocalDatabase(state);
  t.after(async () => {
    await db.close();
    await rm(state, { recursive: true, force: true });
  });
  await initPersonal(db, 'example');
  const ctx = { db, project: 'example', access: { mode: 'personal' } };
  await evaluate(ctx, 'freeze', study);
  await evaluate(ctx, 'record', { ...data[0], usage: 'rejected' });
  await evaluate(ctx, 'record', { ...data[1], usage: 'unobserved' });
  await evaluate(ctx, 'record', { ...data[3], usage: 'misapplied' });
  const report = await evaluate(ctx, 'report', study.id);
  const [original, changed] = report.arms;
  assert.deepEqual(original.usageCoverage, {
    assigned: 2,
    missingAssignment: 1,
    reportedUnobserved: 0,
    unknown: 1,
    unknownRate: 0.5,
    known: 1,
    used: 0,
    rejected: 1,
    misapplied: 0,
    notSuggested: 0,
  });
  assert.deepEqual(changed.usageCoverage, {
    assigned: 2,
    missingAssignment: 0,
    reportedUnobserved: 1,
    unknown: 1,
    unknownRate: 0.5,
    known: 1,
    used: 0,
    rejected: 0,
    misapplied: 1,
    notSuggested: 0,
  });
  assert.equal(original.stable, 1);
  assert.equal(original.stablePer100ActiveHours, null);
  assert.equal(changed.stablePer100ActiveHours, 6000);
  assert.equal(report.status, 'incomplete');
  const health = await operationsCommand(['health', '--state', state]);
  const [summary] = health.studies;
  assert.equal(summary.missing, 1);
  assert.equal(summary.unknown, 1);
  assert.equal(
    summary.unobservedUse,
    report.arms.reduce((n, arm) => n + arm.usageCoverage.unknown, 0),
  );
  assert.equal(summary.unobservedUse, 2);
  assert.equal(health.attention, true);
});
test('delivery rate is withheld for zero or incomplete active time and preserves real zero deliveries', () => {
  const arm = (override) =>
    pairedReport(
      study,
      data.map((entry, i) => ({
        measurement: { ...entry, ...override(i) },
        judge: 'judge',
      })),
    ).arms[0];
  assert.equal(arm(() => ({ activeSeconds: 0 })).stablePer100ActiveHours, null);
  assert.equal(arm((i) => (i === 2 ? { activeSeconds: null } : {})).stablePer100ActiveHours, null);
  assert.equal(arm(() => ({ accepted: false })).stablePer100ActiveHours, 0);
  assert.equal(arm(() => ({ waitingSeconds: null })).stablePer100ActiveHours, 360000 / 140);
});
test('losses, handoff, unknown, contamination, incomplete time and severe events stay visible', () => {
  const rows = data.map((measurement) => ({ measurement, judge: 'judge' }));
  const report = (change) =>
    pairedReport(
      study,
      rows.map((r) => ({ ...r, measurement: { ...r.measurement, ...change } })),
    );
  for (const outcome of ['lost', 'takeover', 'skipped', 'incomparable', 'timeout', 'unknown']) {
    const r = report({ outcome, firstPass: false });
    assert.equal(r.assigned, 4);
    assert.equal(r.arms[0].stable, 0);
    assert.equal(r.arms[0].outcomes[outcome], 2);
  }
  assert.equal(report({ leaked: true }).status, 'contaminated');
  assert.equal(report({ severe: true }).status, 'stop');
  assert.equal(report({ followedUntil: null }).arms[0].stable, 0);
  assert.equal(report({ accepted: false }).arms[0].stable, 0);
  assert.equal(report({ cost: { ...data[0].cost, model: null } }).arms[0].costMinor, null);
  assert.throws(() => report({ currency: 'EUR' }), /currency/);
  assert.throws(() => pairedReport(study, [rows[0], rows[0]]), /multiple/);
  assert.throws(
    () => Study.parse({ ...study, arms: [study.arms[0], { ...study.arms[1], model: 'other' }] }),
    /same model/,
  );
  assert.throws(
    () =>
      Study.parse({
        ...study,
        units: [study.units[0], { ...study.units[1], task: study.units[0].task }],
      }),
    /cluster/,
  );
});
test('author, reviewer and third evaluator use different current memberships, scope and exact versions', async (t) => {
  const db = await database(t);
  const project = 'team',
    owner = { db, project, access: { mode: 'team', token: await initTeam(db, project, 'author') } };
  async function member(id, roles) {
    const { token } = await setMember(db, project, owner.access, id, roles, 0);
    return { db, project, access: { mode: 'team', token } };
  }
  const designer = await member('designer', ['contributor', 'reviewer']);
  const reviewer = await member('reviewer', ['reviewer', 'verifier']);
  const verifier = await member('judge', ['verifier']);
  const reader = await member('viewer', ['reader']);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const proposal = {
    id: 'filter',
    resource: 'filter-guidance',
    revision: study.arms[1].version,
    original: study.arms[0].version,
    originCluster: 'source',
    originTask: digest('source'),
    scope: 'catalog',
    expires: now + 30 * 86400000,
    reason: 'Preserve query parameters on page changes',
    failure: digest('failure'),
    protection: digest('neighbor'),
    irrelevant: digest('unrelated'),
  };
  const saved = await evaluate(designer, 'propose', proposal);
  const review = {
    id: proposal.id,
    proposal: saved.hash,
    privacyReviewed: true,
    decision: 'approve',
    regressionProof: digest('check'),
    protectionProof: digest('protection'),
    unrelatedProof: digest('control'),
  };
  await assert.rejects(evaluate(designer, 'review', review), /different member/);
  await evaluate(reviewer, 'review', review);
  const holdout = { ...study, phase: 'holdout', judges: ['judge'] };
  const { registration } = await evaluate(verifier, 'freeze', holdout);
  const posttest = {
    id: proposal.id,
    proposal: saved.hash,
    registration,
    study: study.id,
    arm: 'changed',
  };
  await assert.rejects(evaluate(reviewer, 'posttest', posttest), /third member/);
  await assert.rejects(evaluate(verifier, 'posttest', posttest), /every assigned/);
  await assert.rejects(evaluate(reader, 'samples', study.id), /role/);
  const updated = data.map((d) => ({
    ...d,
    registration,
    assignedAt: now,
    finishedAt: now + 90000,
    followedUntil: now + 90000 + 7 * 86400000,
  }));
  await assert.rejects(evaluate(verifier, 'record', updated[0]), /registration/);
  Date.now.mock.mockImplementation(() => now + 8 * 86400000);
  await assert.rejects(
    evaluate(verifier, 'record', { ...updated[0], executor: 'judge' }),
    /independent/,
  );
  for (const m of updated) await evaluate(verifier, 'record', m);
  const result = await evaluate(verifier, 'posttest', posttest);
  assert.equal(result.assessment.state, 'eligible');
  assert.equal(result.assessment.netMinor, 134);
  const request = { id: proposal.id, scope: 'catalog', revision: proposal.revision };
  assert.equal((await evaluate(reader, 'recommend', request)).eligible, true);
  assert.equal(
    (await evaluate(reader, 'recommend', { ...request, scope: 'other' })).eligible,
    false,
  );
  assert.equal(
    (await evaluate(reader, 'recommend', { ...request, revision: proposal.original })).eligible,
    false,
  );
  await setMember(db, project, owner.access, 'reviewer', [], 1);
  assert.equal((await evaluate(reader, 'recommend', request)).eligible, false);
  await setMember(db, project, owner.access, 'reviewer', ['reviewer'], 2);
  const stale = await evaluate(owner, 'improvement', proposal.id);
  assert.equal(stale.state, 'withheld');
  assert.equal(stale.current, false);
  assert.equal(stale.assessment.state, 'withheld');
  assert.equal((await evaluate(reader, 'recommend', request)).eligible, false);
  await evaluate(owner, 'withdraw', {
    id: proposal.id,
    proposal: saved.hash,
    reason: 'Scope changed',
  });
  assert.equal((await evaluate(reader, 'recommend', request)).eligible, false);
  assert.equal((await evaluate(owner, 'improvement', proposal.id)).state, 'withdrawn');
  await setMember(db, project, owner.access, 'judge', [], 1);
  await assert.rejects(evaluate(verifier, 'report', study.id), /available/);
  assert.equal((await evaluate(owner, 'report', study.id)).status, 'authorization-changed');
});

test('operator-held literal keys are pinned, protected and never echoed by the scorer', async () => {
  const { oracle } = await evaluationCommand(['grade', '--pin', file('key')]);
  const grade = (expected) =>
    evaluationCommand(['grade', file('facts'), '--oracle', file('key'), '--expect', expected]);
  const result = await grade(oracle);
  assert.equal(result.valid, false);
  assert.equal(result.passed, 2);
  assert.deepEqual(result.failed, [{ id: 'second-page', category: 'required', cause: 'mismatch' }]);
  assert.doesNotMatch(JSON.stringify(result), /gold|silver|review/);
  await assert.rejects(grade(digest('substitute')), /differs/);
  const { verifyFacts, pin } = await import('../dist/evaluation/oracle.js');
  const key = await json('key');
  const complete = { facts: key.checks.map(({ id, expected }) => ({ id, actual: expected })) };
  assert.equal(verifyFacts(complete, key, oracle).valid, true);
  assert.equal(
    verifyFacts({ facts: complete.facts.slice(0, -1) }, key, oracle).failed[0].category,
    'protect',
  );
  assert.equal(
    verifyFacts({ facts: [...complete.facts, { id: 'unknown', actual: 1 }] }, key, oracle).valid,
    false,
  );
  assert.throws(() => verifyFacts({ facts: [...complete.facts, complete.facts[0]] }, key, oracle));
  assert.throws(() => pin({ checks: [...key.checks, key.checks[0]] }), /distinct/);
});
test('harm stops a recommendation, while incomplete, unfamiliar or costly evidence cannot qualify', async () => {
  const { decidePosttest } = await import('../dist/evaluation/service.js');
  const proposal = {
    scope: study.audience,
    originCluster: 'different',
    originTask: digest('design'),
    original: study.arms[0].version,
    revision: study.arms[1].version,
  };
  const holdout = { ...study, phase: 'holdout', judges: ['judge'] };
  const decision = (change, registered = holdout, excluded = []) => {
    const hash = digest(registered);
    const entry = { hash, value: registered, recorded: 100, actor: 'judge' };
    const values = data.map((m) => ({
      measurement: { ...m, registration: hash, ...(m.arm === 'changed' ? change : {}) },
      judge: 'judge',
    }));
    return decidePosttest(proposal, { entry, values }, 'changed', excluded);
  };
  assert.equal(decision({}).state, 'eligible');
  for (const change of [{ severe: true }, { adjacentRegression: true }])
    assert.equal(decision(change).state, 'withdrawn');
  for (const change of [
    { leaked: true },
    { usage: 'misapplied' },
    { usage: 'rejected' },
    { usage: 'unobserved' },
    { outcome: 'lost', firstPass: false },
    { rework: true },
    { cost: { ...data[0].cost, maintenance: 10000 } },
    { waitingSeconds: null },
    { extraActions: null },
    { followedUntil: null },
  ]) {
    assert.equal(decision(change).state, 'withheld');
  }
  assert.throws(() => decision({}, { ...holdout, comparison: 'system' }), /holdout/);
  assert.throws(
    () => decision({}, { ...holdout, units: [{ ...holdout.units[0], task: proposal.originTask }] }),
    /outside/,
  );
  assert.throws(() => decision({}, holdout, ['judge']), /independent/);
  assert.throws(() => decision({ executor: 'designer' }, holdout, ['designer']), /independent/);
  assert.throws(() => decision({}, { ...holdout, judges: ['other'] }), /independent/);
  assert.throws(() => Study.parse({ ...study, phase: 'field' }), /Pre-register/);
  const transfer = pairedReport(
    study,
    data.map((m) => ({
      measurement: { ...m, outcome: 'takeover', accepted: true, rework: false, firstPass: false },
      judge: 'judge',
    })),
  );
  assert.equal(transfer.arms[0].teamDelivered, 2);
  assert.equal(transfer.arms[0].stable, 0);
  assert.equal(transfer.comparisons[0].thresholdMet, false);
});

test('operator health preserves all costs while applying the same outcome rules as paired reports', async (t) => {
  const { operationsCommand } = await import('../dist/operations/commands.js');
  const clean = data.map((entry) => ({
    ...entry,
    outcome: 'pass',
    accepted: true,
    firstPass: true,
    claimedComplete: true,
    leaked: false,
    rework: false,
    severe: false,
    adjacentRegression: false,
    exception: false,
  }));
  const cases = [
    [{}, 'calibration-only', null],
    [{ followedUntil: null }, 'incomplete', 'incompleteObservation'],
    [{ extraActions: null }, 'incomplete', null],
    [{ leaked: true }, 'contaminated', 'contaminated'],
    [{ severe: true, leaked: true }, 'stop', 'severe'],
    [{ outcome: 'incomparable', firstPass: false }, 'incomplete', 'incomparable'],
    [{ adjacentRegression: true }, 'calibration-only', 'adjacentRegression'],
    [{ rework: true }, 'calibration-only', 'rework'],
    [{ outcome: 'fail', firstPass: false }, 'calibration-only', 'falseComplete'],
  ];
  for (const [change, expected, field] of cases) {
    const state = await mkdtemp(join(tmpdir(), 'eval-ops-'));
    const db = new LocalDatabase(state);
    try {
      await initPersonal(db, 'example');
      const ctx = { db, project: 'example', access: { mode: 'personal' } };
      await evaluate(ctx, 'freeze', study);
      const entries = clean.map((entry, i) => (i === 0 ? { ...entry, ...change } : entry));
      for (const entry of entries) await evaluate(ctx, 'record', entry);
      const report = await evaluate(ctx, 'report', study.id);
      const health = await operationsCommand(['health', '--state', state]);
      const result = health.studies[0];
      const label = JSON.stringify(change);
      assert.equal(report.status, expected, label);
      assert.equal(result.status, report.status, label);
      assert.equal(result.assigned, 4);
      assert.equal(result.totalMinor, String(report.arms.reduce((n, arm) => n + arm.costMinor, 0)));
      assert.equal(
        result.stable,
        report.arms.reduce((n, arm) => n + arm.stable, 0),
      );
      if (field) assert.equal(result[field], 1, label);
      assert.equal(health.attention, Object.keys(change).length > 0, label);
    } finally {
      await db.close();
      await rm(state, { recursive: true, force: true });
    }
  }
});

test('expired project grants stop supporting study outcomes without losing the cost record', async (t) => {
  const { operationsCommand } = await import('../dist/operations/commands.js');
  const state = await mkdtemp(join(tmpdir(), 'study-expiry-'));
  const db = new LocalDatabase(state);
  t.after(async () => {
    await db.close();
    await rm(state, { recursive: true, force: true });
  });
  const project = 'example';
  const owner = {
    db,
    project,
    access: { mode: 'team', token: await initTeam(db, project, 'admin') },
  };
  const end = Date.now() + 60000;
  const { token } = await setMember(
    db,
    project,
    owner.access,
    'judge',
    ['verifier'],
    0,
    undefined,
    end,
  );
  const participant = { db, project, access: { mode: 'team', token } };
  await evaluate(participant, 'freeze', study);
  for (const row of data) await evaluate(participant, 'record', row);
  const baseline = await evaluate(owner, 'report', study.id);
  assert.ok(baseline.current);
  const before = await operationsCommand(['health', '--state', state]);
  t.mock.method(Date, 'now', () => end);
  await assert.rejects(evaluate(participant, 'report', study.id), { code: 'UNAVAILABLE' });
  const report = await evaluate(owner, 'report', study.id);
  assert.equal(report.status, 'authorization-changed');
  const result = await operationsCommand(['health', '--state', state]);
  assert.equal(result.studies[0].status, report.status);
  assert.equal(result.studies[0].currentSigners, false);
  assert.equal(result.studies[0].totalMinor, before.studies[0].totalMinor);
  assert.equal(result.attention, true);
});
