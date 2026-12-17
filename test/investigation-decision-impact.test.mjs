import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { canonical, sha256 } from '../dist/files.js';
import {
  decisionOnlyContractRevision,
  investigationDecisionImpact,
} from '../dist/investigation-decision-impact.js';
import { readInvestigation } from '../dist/investigations.js';
import { readHostTurn } from '../dist/host-turn-records.js';
import { rebindInvestigationDecisions } from '../dist/investigation-decision-basis.js';
import { saveInvestigationDecisions } from '../dist/investigation-decisions.js';
import { archiveInvestigation, investigationFixture } from './investigation-fixtures.mjs';
import { json } from './helpers.mjs';
import { delegationFixture, waitFor } from './investigation-delegation-fixture.mjs';

async function completed(t) {
  const s = await delegationFixture(t, { businessDependent: true }),
    review = await s.openReview();
  await review.owner.investigations.start('change', {
    id: s.delegationId,
    operation: s.origin.operation,
    expectedReportDigest: s.origin.reportDigest,
  });
  await waitFor(async () => {
    if (s.state.error) throw s.state.error;
    const current = await review.owner.investigations.inspect('change', s.delegationId);
    if (['unknown', 'failed', 'stopped'].includes(current.state))
      throw Error(JSON.stringify(current));
    return current.state === 'waiting' && current.decisionWait;
  });
  await review.owner.investigations.stopTask('change', s.delegationId);
  const base = join(s.root, '.clinx/investigation-delegations/change', s.delegationId),
    claims = JSON.parse(await readFile(join(base, 'claims/001.json'), 'utf8')),
    planPath = join(base, 'plans', claims.operation + '.json'),
    archived = JSON.parse(await readFile(planPath, 'utf8'));
  const impact = (origin = s.origin) =>
    investigationDecisionImpact(
      s.root,
      'change',
      { operation: origin.operation, reportDigest: origin.reportDigest },
      [{ questionIndex: 2, option: 'preserve' }],
    );
  return { s, review, base, claims, planPath, archived, impact };
}

test(
  'decision impact binds typed dependencies to the exact planner, native output and report without dispatch',
  { timeout: 30000 },
  async (t) => {
    const { s, archived, impact } = await completed(t),
      before = s.calls.length;
    const observed = await impact();
    assert.equal(observed.state, 'affected', JSON.stringify(observed));
    assert.deepEqual(observed.answeredQuestionIndices, [2]);
    assert.deepEqual(observed.affectedQuestionIndices, [2]);
    assert.deepEqual(observed.branches, [
      {
        delegation: s.delegationId,
        planOperation: archived.operation,
        planDigest: archived.planDigest,
        stepIds: ['needs-choice'],
        questionIndices: [2],
      },
    ]);
    assert.deepEqual(observed.issues, []);
    assert.equal(s.calls.length, before, 'inspection never connects, prepares or starts');
    const other = await impact({ operation: randomUUID(), reportDigest: 'd'.repeat(64) });
    assert.equal(other.state, 'no-dependent-branch');
    assert.deepEqual(other.branches, []);
  },
);

test(
  'a valid dependency cannot conceal a malformed plan in the same bounded scan',
  { timeout: 30000 },
  async (t) => {
    const { s, base, impact } = await completed(t),
      before = s.calls.length;
    await json(join(base, 'plans', randomUUID() + '.json'), { plan: { nope: true } });
    const observed = await impact();
    assert.equal(observed.state, 'unavailable');
    assert.equal(observed.branches.length, 1, 'the valid branch remains historical information');
    assert.ok(observed.issues.length);
    assert.equal(s.calls.length, before);
  },
);

test(
  'unbound or rewritten dependency archives fail closed even with a self-consistent plan hash',
  { timeout: 30000 },
  async (t) => {
    const { s, base, claims, planPath, archived, impact } = await completed(t),
      advance = join(
        s.root,
        '.clinx/investigation-delegations/change/advances',
        s.origin.operation + '-' + s.origin.reportDigest,
      ),
      originalCalls = s.calls.length;
    const mutations = [
      ['native-request-digest', planPath, (value) => ({ ...value, requestDigest: 'f'.repeat(64) })],
      ['native-output-digest', planPath, (value) => ({ ...value, outputDigest: 'f'.repeat(64) })],
      [
        'self-hashed-plan',
        planPath,
        (value) => {
          const plan = structuredClone(value.plan);
          plan.steps[0].requiresDecisions = [];
          return { ...value, plan, planDigest: sha256(canonical(plan)) };
        },
      ],
      [
        'cross-task-plan',
        planPath,
        (value) => {
          const plan = { ...value.plan, taskId: 'another' };
          return { ...value, plan, planDigest: sha256(canonical(plan)) };
        },
      ],
      [
        'cross-investigation',
        planPath,
        (value) => {
          const plan = {
            ...value.plan,
            investigation: { ...value.plan.investigation, id: randomUUID() },
          };
          return { ...value, plan, planDigest: sha256(canonical(plan)) };
        },
      ],
      ['delegation-task', join(base, 'request.json'), (value) => ({ ...value, taskId: 'another' })],
      [
        'local-claim',
        join(base, 'claims/001.json'),
        (value) => ({ ...value, requestDigest: 'f'.repeat(64) }),
      ],
      [
        'global-claim',
        join(advance, 'plan.json'),
        (value) => ({ ...value, operation: randomUUID() }),
      ],
      [
        'advance-owner',
        join(advance, 'owner.json'),
        (value) => ({ ...value, delegation: randomUUID() }),
      ],
      [
        'prepared-input',
        join(base, 'prepared', claims.operation + '.json'),
        (value) => ({ ...value, input: { ...value.input, instruction: 'Other request' } }),
      ],
    ];
    for (const [name, path, mutate] of mutations) {
      await t.test(name, async () => {
        const original = await readFile(path);
        try {
          await json(path, mutate(JSON.parse(original.toString('utf8'))));
          const observed = await impact();
          assert.equal(observed.state, 'unavailable', JSON.stringify(observed));
          assert.equal(observed.branches.length, 0);
          assert.ok(observed.issues.length);
        } finally {
          await writeFile(path, original);
        }
      });
    }
    const standalone = randomUUID(),
      location = join(s.root, '.clinx/investigation-delegations/change', standalone);
    await json(join(location, 'plans', archived.operation + '.json'), archived);
    const incomplete = await impact();
    assert.equal(incomplete.state, 'unavailable', 'a copied valid plan has no delegation binding');
    assert.equal(incomplete.branches.length, 1);
    await rm(location, { recursive: true });
    assert.equal((await impact()).state, 'affected');
    assert.equal(s.calls.length, originalCalls);
    assert.ok((await readdir(base)).includes('claims'));
  },
);

test(
  'v2 dependency diagnostics reject an unknown epoch with absent task digests',
  { timeout: 30000 },
  async (t) => {
    const { s, base, claims, planPath, impact } = await completed(t),
      nativeBase = join(s.root, '.clinx/browser-host-operations/change', claims.operation),
      globalClaimPath = join(
        s.root,
        '.clinx/investigation-delegations/change/advances',
        s.origin.operation + '-' + s.origin.reportDigest,
        'plan.json',
      ),
      paths = [
        globalClaimPath,
        join(base, 'claims/001.json'),
        join(base, 'prepared', claims.operation + '.json'),
        join(nativeBase, 'request.json'),
        join(nativeBase, 'output.json'),
        join(nativeBase, 'result.json'),
        join(nativeBase, 'ack.json'),
        planPath,
      ],
      originals = new Map(
        await Promise.all(paths.map(async (path) => [path, await readFile(path)])),
      ),
      value = (path) => JSON.parse(originals.get(path).toString('utf8')),
      beforeCalls = s.calls.length;
    try {
      const claim = { ...claims, basisDigest: 'f'.repeat(64) };
      delete claim.taskDigest;
      await json(globalClaimPath, claim);
      await json(join(base, 'claims/001.json'), claim);
      const preparedPath = join(base, 'prepared', claims.operation + '.json');
      await json(preparedPath, { ...value(preparedPath), claim });
      const request = value(join(nativeBase, 'request.json'));
      delete request.taskDigest;
      const requestDigest = sha256(canonical(request));
      await json(join(nativeBase, 'request.json'), request);
      await json(join(nativeBase, 'output.json'), {
        ...value(join(nativeBase, 'output.json')),
        requestDigest,
      });
      const outputDigest = sha256(await readFile(join(nativeBase, 'output.json')));
      await json(join(nativeBase, 'result.json'), {
        ...value(join(nativeBase, 'result.json')),
        requestDigest,
        outputDigest,
      });
      await json(join(nativeBase, 'ack.json'), {
        ...value(join(nativeBase, 'ack.json')),
        requestDigest,
      });
      await json(planPath, { ...value(planPath), requestDigest, outputDigest });
      const native = await readHostTurn(s.root, 'change', claims.operation);
      assert.equal(native.state, 'completed');
      assert.equal(native.outputIssue, null, 'the legacy native archive remains internally intact');
      assert.equal(native.request.taskDigest, undefined);
      const observed = await impact();
      assert.equal(observed.state, 'unavailable');
      assert.deepEqual(observed.branches, []);
      assert.match(observed.issues.join('\n'), /advance claim binding mismatch/);
      assert.equal(s.calls.length, beforeCalls);
    } finally {
      for (const [path, bytes] of originals) await writeFile(path, bytes);
    }
    assert.equal((await impact()).state, 'affected');
  },
);

test(
  'v2 dependency epochs require their exact delegation report ancestry without dispatch',
  { timeout: 30000 },
  async (t) => {
    const { s, base, impact } = await completed(t),
      request = JSON.parse(await readFile(join(base, 'request.json'), 'utf8')),
      contractPath = join(s.root, 'clinx/tasks/change/contract.json'),
      originalContract = await readFile(contractPath),
      rebindPath = join(base, 'rebinds/001.json'),
      beforeCalls = s.calls.length;
    async function retainAnswer(operation) {
      const report = await readInvestigation(s.root, 'change', operation),
        input = {
          expectedReportDigest: report.reportDigest,
          expectedConfigDigest: report.configDigest,
          expectedContractDigest: report.contractDigest,
          choices: [{ questionIndex: 2, option: 'preserve' }],
        };
      assert.equal(report.current, 'current');
      const saved = await saveInvestigationDecisions(s.root, 'change', operation, input, {
        kind: 'investigation',
        ownerId: request.id,
        authorityRef: sha256(canonical(request)),
        hostId: 'codex',
        sessionId: request.native.session,
        bindingDigest: sha256(canonical(request.native)),
        basisDigest: sha256(canonical(request.basis)),
        expiresAt: request.expiresAt,
      });
      assert.ok(saved.decisionIntent);
      const rebind = await rebindInvestigationDecisions(
        s.root,
        request.basis,
        {
          sequence: 1,
          requestDigest: sha256(canonical(request)),
          origin: { operation, reportDigest: report.reportDigest },
          investigation: request.investigation,
          input,
        },
        saved.decisionIntent,
      );
      await json(rebindPath, rebind);
    }
    const foreign = await archiveInvestigation(s);
    await retainAnswer(foreign.operation);
    const rejected = await impact();
    assert.equal(rejected.state, 'unavailable');
    assert.deepEqual(rejected.branches, []);
    assert.match(rejected.issues.join('\n'), /report outside this delegation/);
    assert.equal(s.calls.length, beforeCalls);

    // The same complete epoch machinery must accept a genuinely bound origin.
    // Restoring this fixture's contract does not replay any native operation.
    await rm(rebindPath);
    await writeFile(contractPath, originalContract);
    await retainAnswer(s.origin.operation);
    const accepted = await impact();
    assert.equal(accepted.state, 'affected', JSON.stringify(accepted));
    assert.equal(accepted.branches.length, 1);
    assert.equal(s.calls.length, beforeCalls);
    assert.equal(
      (await readInvestigation(s.root, 'change', s.origin.operation)).current,
      'changed',
    );
  },
);

test('decision-only rebinding requires the exact revision and appended entries', async (t) => {
  const s = await investigationFixture(t);
  const archived = await archiveInvestigation(s);
  const report = await readInvestigation(s.root, 'change', archived.operation);
  const previous = JSON.parse(
    await (
      await import('node:fs/promises')
    ).readFile(join(s.root, 'clinx/tasks/change/contract.json'), 'utf8'),
  );
  const previousContractDigest = sha256(canonical(previous));
  const entries = [
    {
      question: s.questions[2],
      choice: 'Preserve the pending choice',
      basis: canonical({
        kind: 'clinx-investigation-decision',
        version: 1,
        operation: archived.operation,
        reportDigest: report.reportDigest,
        questionIndex: 2,
        option: 'preserve',
      }),
    },
  ];
  await saveInvestigationDecisions(s.root, 'change', archived.operation, {
    expectedReportDigest: report.reportDigest,
    expectedConfigDigest: report.configDigest,
    expectedContractDigest: previousContractDigest,
    choices: [{ questionIndex: 2, option: 'preserve' }],
  });
  const result = await decisionOnlyContractRevision(
    s.root,
    'change',
    previousContractDigest,
    entries,
  );
  assert.equal(result.valid, true, result.issue);
  if (result.valid) {
    assert.equal(result.previousContractDigest, previousContractDigest);
    assert.notEqual(result.currentContractDigest, previousContractDigest);
  }
});
