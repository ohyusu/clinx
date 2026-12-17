import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { delegationFixture, call, waitFor, barrier } from './investigation-delegation-fixture.mjs';
import { addFeedback } from '../dist/feedback.js';
import { checkpoint } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import {
  reviewInvestigation,
  saveInvestigationDecisions,
} from '../dist/investigation-decisions.js';
import { canonical, sha256 } from '../dist/files.js';
import { readHostTurn } from '../dist/host-turn-records.js';
import { readInvestigation } from '../dist/investigations.js';
import { inspectInvestigationRead } from '../dist/investigation-reader.js';
import { json, put } from './helpers.mjs';

const input = (s) => ({
  id: s.delegationId,
  operation: s.origin.operation,
  expectedReportDigest: s.origin.reportDigest,
});
const status = async (s, review) =>
  (await call(review, '/api/investigation-delegations/' + s.delegationId)).data;
async function waiting(s, review, observe) {
  return waitFor(async () => {
    if (s.state.error) throw s.state.error;
    const value = await status(s, review);
    observe?.(value);
    if (['failed', 'unknown', 'stopped'].includes(value.state))
      throw new Error(JSON.stringify(value));
    return value.state === 'waiting' && value.decisionWait ? value : null;
  });
}
async function terminal(s, review, observe) {
  return waitFor(async () => {
    if (s.state.error) throw s.state.error;
    const value = await status(s, review);
    observe?.(value);
    return ['completed', 'failed', 'unknown', 'stopped'].includes(value.state) ? value : null;
  });
}
async function answer(s, operation = s.origin.operation) {
  const report = await reviewInvestigation(s.root, 'change', operation);
  return {
    expectedReportDigest: report.reportDigest,
    expectedConfigDigest: report.configDigest,
    expectedContractDigest: report.contractDigest,
    choices: [{ questionIndex: 2, option: report.report.findings[2].options[0].id }],
  };
}
async function records(s) {
  const folder = join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'reads');
  return Promise.all(
    (await readdir(folder)).map((id) =>
      inspectInvestigationRead(s.root, 'change', s.delegationId, id),
    ),
  );
}

test(
  'v2 publishes independent findings before an answer, then saves once and resumes the exact dependent branch',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true }),
      review = await s.openReview();
    const original = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
    assert.equal((await call(review, '/api/investigation-delegations', input(s))).status, 202);
    const before = await waiting(s, review);
    assert.equal(before.reads, 2);
    assert.deepEqual(before.decisionWait, {
      operation: before.latestReport.operation,
      reportDigest: before.latestReport.reportDigest,
      questionIndices: [2],
    });
    assert.equal(s.state.starts, 2);
    assert.equal(before.cycles, 1);
    const independent = await readInvestigation(s.root, 'change', before.latestReport.operation);
    assert.equal(independent.report.findings[0].classification, 'follow-up');
    assert.equal(independent.report.findings[1].classification, 'fact');
    assert.equal(independent.report.findings[2].classification, 'decision');
    assert.equal((await records(s)).length, 2);
    assert.ok((await records(s)).every((record) => record.state === 'completed'));
    assert.ok((await readFile(join(s.root, 'clinx/tasks/change/contract.json'))).equals(original));
    const value = await answer(s, before.latestReport.operation),
      saved = await call(
        review,
        '/api/investigations/' + before.latestReport.operation + '/decisions',
        value,
      );
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.saved, true);
    assert.equal(saved.data.decisionContinuation.state, 'queued', JSON.stringify(saved.data));
    const committed = saved.data.decisionIntent;
    assert.equal(committed.intent.target.kind, 'investigation');
    assert.equal(committed.intent.target.ownerId, s.delegationId);
    assert.equal(committed.intent.source.operation, before.latestReport.operation);
    const epoch = JSON.parse(
      await readFile(
        join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'rebinds/001.json'),
      ),
    );
    assert.equal(epoch.intentId, committed.intent.id);
    const result = await terminal(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal(result.reads, 3);
    assert.equal(s.state.starts, 4);
    assert.equal(result.cycles, 2);
    const captured = await records(s);
    assert.equal(captured.length, 3);
    assert.ok(captured.every((record) => record.state === 'completed'));
    assert.equal(
      captured.filter((record) => record.receipt.target.path === 'src/business-dependent.txt')
        .length,
      1,
    );
    assert.equal(
      (await readInvestigation(s.root, 'change', s.origin.operation)).current,
      'changed',
    );
    const inherited = await review.owner.investigations.effectiveDecisions(
      'change',
      result.latestReport.operation,
      result.latestReport.reportDigest,
    );
    assert.equal(inherited.state, 'recorded', JSON.stringify(inherited));
    assert.deepEqual(inherited.choices, value.choices);
    assert.deepEqual(inherited.provenance, {
      operation: before.latestReport.operation,
      reportDigest: before.latestReport.reportDigest,
    });
    const request = JSON.parse(
      await readFile(
        join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'request.json'),
      ),
    );
    assert.equal(request.version, 2);
    const firstClaim = JSON.parse(
      await readFile(
        join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'claims/001.json'),
      ),
    );
    const secondClaim = JSON.parse(
      await readFile(
        join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'claims/003.json'),
      ),
    );
    assert.equal(firstClaim.taskDigest, request.taskDigest);
    assert.notEqual(secondClaim.taskDigest, request.taskDigest);
    assert.equal(s.calls.filter((message) => message.method === 'turn/interrupt').length, 0);
    const other = await s.openReview(),
      calls = s.calls.length;
    for (const owner of [review.owner, other.owner]) {
      const available = await owner.investigations.availability(
        'change',
        result.latestReport.operation,
        result.latestReport.reportDigest,
      );
      assert.equal(available.available, false);
      assert.equal(available.current.id, s.delegationId);
      assert.equal(available.current.state, 'completed');
      assert.deepEqual(available.current.latestReport, result.latestReport);
    }
    assert.equal(
      s.calls.length,
      calls,
      'reading final report membership never resumes native work',
    );
    assert.equal(s.state.starts, 4);
  },
);

test(
  'a pending branch may concern an unchanged business question while independent findings become readable',
  { timeout: 30000 },
  async (t) => {
    let interimInstruction, s;
    let phase = 'preparing fixture',
      lastObserved = null,
      diagnosticSent = false;
    const observe = (value) => {
      lastObserved = {
        state: value.state,
        cycles: value.cycles,
        reads: value.reads,
        expiresAt: value.expiresAt ?? null,
        latestReport: value.latestReport ?? null,
        activeOperation:
          typeof value.activeOperation === 'string'
            ? value.activeOperation
            : (value.activeOperation?.id ?? null),
        decisionWaiting: Boolean(value.decisionWait),
        stopReasons: value.stopReasons?.slice(0, 3),
      };
    };
    const diagnose = () => {
      if (diagnosticSent) return;
      diagnosticSent = true;
      t.diagnostic(
        JSON.stringify({
          kind: 'investigation-decision-continuation-observation',
          phase,
          starts: s?.state.starts ?? null,
          nativeReads: s?.state.reads ?? null,
          fixtureError: s?.state.error?.name ?? null,
          lastObserved,
        }),
      );
    };
    t.signal.addEventListener('abort', diagnose, { once: true });
    try {
      s = await delegationFixture(t, {
        businessDependent: true,
        transformResult: ({ result, state, request }) => {
          if (!request.input.purpose) {
            result.steps.find((step) => step.id === 'needs-choice').questionIndices = [2];
          } else if (state.starts === 2) interimInstruction = request.input.instruction;
          return result;
        },
      });
      // Registered after fixture cleanup, so a timeout there retains this diagnostic.
      t.after(() => t.signal.removeEventListener('abort', diagnose));
      phase = 'opening review';
      const review = await s.openReview();
      phase = 'starting delegation';
      await call(review, '/api/investigation-delegations', input(s));
      phase = 'waiting for independent findings';
      const before = await waiting(s, review, observe);
      phase = 'reading interim findings';
      const interim = await readInvestigation(s.root, 'change', before.latestReport.operation);
      assert.equal(before.cycles, 1);
      assert.equal(before.reads, 2);
      assert.equal(s.state.starts, 2);
      assert.equal(interim.report.findings[1].classification, 'fact');
      assert.deepEqual(interim.report.findings[2], s.report.findings[2]);
      assert.deepEqual(before.decisionWait.questionIndices, [2]);
      assert.match(
        interimInstruction,
        /affected questionIndex that is not an original business decision/,
      );
      assert.match(interimInstruction, /including any questionIndex affected by a pending branch/);
      assert.ok(
        (await records(s)).every(
          (record) => record.receipt.target.path !== 'src/business-dependent.txt',
        ),
      );
      phase = 'preparing decision';
      const value = await answer(s, before.latestReport.operation);
      phase = 'saving decision';
      const saved = await call(
        review,
        '/api/investigations/' + before.latestReport.operation + '/decisions',
        value,
      );
      assert.equal(saved.data.saved, true);
      assert.equal(saved.data.decisionContinuation.state, 'queued');
      phase = 'waiting for decision continuation';
      const result = await terminal(s, review, observe);
      assert.equal(result.state, 'completed', JSON.stringify(result));
      assert.equal(result.cycles, 2);
      assert.equal(result.reads, 3);
      assert.equal(s.state.starts, 4);
      assert.equal(
        (await records(s)).filter(
          (record) => record.receipt.target.path === 'src/business-dependent.txt',
        ).length,
        1,
      );
      phase = 'reading final findings and inherited decisions';
      const final = await readInvestigation(s.root, 'change', result.latestReport.operation),
        inherited = await review.owner.investigations.effectiveDecisions(
          'change',
          result.latestReport.operation,
          result.latestReport.reportDigest,
        );
      assert.deepEqual(final.report.findings[2], s.report.findings[2]);
      assert.equal(inherited.state, 'recorded', JSON.stringify(inherited));
      assert.deepEqual(inherited.choices, value.choices);
      phase = 'awaiting fixture cleanup';
    } catch (error) {
      diagnose();
      throw error;
    } finally {
      if (!s) t.signal.removeEventListener('abort', diagnose);
    }
  },
);

for (const mutation of ['omit', 'target', 'dependency', 'question'])
  test(
    'the second planner cannot silently change the retained pending branch: ' + mutation,
    { timeout: 30000 },
    async (t) => {
      const s = await delegationFixture(t, {
          businessDependent: true,
          transformResult: ({ result, state, request }) => {
            if (state.starts !== 3 || request.input.purpose) return result;
            const step = result.steps.find((item) => item.id === 'needs-choice');
            if (mutation === 'omit')
              result.steps = result.steps.filter((item) => item.id !== 'needs-choice');
            else if (mutation === 'target') step.read.path = 'src/interface.txt';
            else if (mutation === 'dependency') step.requiresDecisions = [];
            else step.questionIndices = [1];
            return result;
          },
        }),
        review = await s.openReview();
      await call(review, '/api/investigation-delegations', input(s));
      const before = await waiting(s, review),
        saved = await call(
          review,
          '/api/investigations/' + before.latestReport.operation + '/decisions',
          await answer(s, before.latestReport.operation),
        );
      assert.equal(saved.data.saved, true);
      assert.equal(saved.data.decisionContinuation.state, 'queued');
      const result = await terminal(s, review);
      assert.equal(result.state, 'unknown', JSON.stringify(result));
      assert.match(result.stopReasons.join(' '), /omitted or changed an exact retained pending/);
      assert.deepEqual(result.latestReport, before.latestReport);
      assert.equal(result.cycles, 1);
      assert.equal(s.state.starts, 3);
      assert.equal((await records(s)).length, 2);
      assert.ok(
        (await records(s)).every(
          (record) => record.receipt.target.path !== 'src/business-dependent.txt',
        ),
      );
    },
  );

for (const mutation of ['decision-definition', 'pending-fact'])
  test(
    'an interim report cannot change business meaning or complete an unread branch: ' + mutation,
    { timeout: 30000 },
    async (t) => {
      const s = await delegationFixture(t, {
          businessDependent: true,
          transformResult: ({ result, state, request }) => {
            if (state.starts !== 2 || request.input.purpose !== 'investigate') return result;
            if (mutation === 'decision-definition') result.findings[2].answer += ' Changed scope.';
            else result.findings[0].classification = 'fact';
            return result;
          },
        }),
        review = await s.openReview();
      await call(review, '/api/investigation-delegations', input(s));
      const result = await terminal(s, review);
      assert.equal(result.state, 'unknown', JSON.stringify(result));
      assert.match(
        result.stopReasons.join(' '),
        /changed or answered an original business decision|pending branch is already a resolved fact/,
      );
      assert.equal(result.latestReport, null);
      assert.equal(result.cycles, 0);
      assert.equal(result.decisionWait, undefined);
      assert.equal(s.state.starts, 2);
      assert.equal((await records(s)).length, 2);
      assert.equal(
        (await readHostTurn(s.root, 'change', result.activeOperation)).state,
        'completed',
      );
      assert.equal(
        (
          JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json'))).decisions ??
          []
        ).length,
        0,
      );
    },
  );

test(
  'an answer saved during the interim analysis is absorbed once without losing the pending branch or restarting its wait',
  // Four native turns and two publication barriers; the watchdog is not the
  // delegation's cumulative deadline or a latency requirement.
  { timeout: 90000 },
  async (t) => {
    const nativeHeld = barrier(),
      nativeEntered = barrier(),
      savedEntered = barrier(),
      savedHeld = barrier();
    const s = await delegationFixture(t, {
        businessDependent: true,
        beforeFinal: async ({ state }) => {
          if (state.starts === 2) {
            nativeEntered.release();
            await nativeHeld.promise;
          }
        },
      }),
      review = await s.openReview();
    try {
      await call(review, '/api/investigation-delegations', input(s));
      await nativeEntered.promise;
      const active = await status(s, review),
        nativePath = join(
          s.root,
          '.clinx/browser-host-operations/change',
          active.activeOperation,
          'request.json',
        ),
        nativeBefore = await readFile(nativePath),
        value = await answer(s),
        saving = review.owner.investigations.withDecisionSave(
          'change',
          s.origin.operation,
          value,
          async (target) => {
            const result = await saveInvestigationDecisions(
              s.root,
              'change',
              s.origin.operation,
              value,
              target,
            );
            savedEntered.release();
            await savedHeld.promise;
            return result;
          },
        );
      await savedEntered.promise;
      nativeHeld.release();
      await waitFor(
        async () =>
          (await readHostTurn(s.root, 'change', active.activeOperation)).state === 'completed',
      );
      assert.equal(s.state.starts, 2);
      assert.equal((await status(s, review)).latestReport, null);
      savedHeld.release();
      assert.equal((await saving).decisionContinuation.state, 'queued');
      const result = await terminal(s, review);
      assert.equal(result.state, 'completed', JSON.stringify(result));
      assert.equal(result.cycles, 2);
      assert.equal(result.reads, 3);
      assert.equal(s.state.starts, 4);
      assert.ok((await readFile(nativePath)).equals(nativeBefore));
      assert.equal((await records(s)).length, 3);
      assert.equal(
        JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json'))).decisions
          .length,
        1,
      );
      const inherited = await review.owner.investigations.effectiveDecisions(
        'change',
        result.latestReport.operation,
        result.latestReport.reportDigest,
      );
      assert.equal(inherited.state, 'recorded', JSON.stringify(inherited));
      assert.deepEqual(inherited.provenance, {
        operation: s.origin.operation,
        reportDigest: s.origin.reportDigest,
      });
    } finally {
      nativeHeld.release();
      savedHeld.release();
    }
  },
);

test(
  'a plan with no independent captures waits without inventing an interim report or consuming an analysis turn',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, {
        businessDependent: true,
        transformResult: ({ result, request }) => {
          if (!request.input.purpose)
            result.steps = result.steps.filter((step) => step.id === 'needs-choice');
          return result;
        },
      }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    const before = await waiting(s, review);
    assert.equal(before.reads, 0);
    assert.equal(before.latestReport, null);
    assert.equal(s.state.starts, 1);
    assert.deepEqual(before.decisionWait, {
      operation: s.origin.operation,
      reportDigest: s.origin.reportDigest,
      questionIndices: [2],
    });
    const saved = await call(
      review,
      '/api/investigations/' + s.origin.operation + '/decisions',
      await answer(s),
    );
    assert.equal(saved.data.decisionContinuation.state, 'queued');
    const result = await terminal(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal(result.reads, 1);
    assert.equal(result.cycles, 1);
    assert.equal(s.state.starts, 3);
  },
);

test(
  'the readable waiting report retains its original delegation owner across another workbench process',
  // Includes two real workbench processes and four native reply/archive cycles.
  // Bound fixture observation time separately from production owner and dispatch rules.
  { timeout: 90000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true }),
      review = await s.openReview(),
      other = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    const before = await waiting(s, review),
      calls = s.calls.length,
      next = {
        id: randomUUID(),
        operation: before.latestReport.operation,
        expectedReportDigest: before.latestReport.reportDigest,
      };
    const ready = await other.owner.investigations.availability(
      'change',
      next.operation,
      next.expectedReportDigest,
    );
    assert.equal(ready.available, false);
    assert.equal(ready.current.id, s.delegationId);
    assert.equal(ready.current.ownerPresent, false);
    await assert.rejects(
      other.owner.investigations.start('change', next),
      /cannot start another delegation/,
    );
    assert.equal(s.calls.length, calls);
    assert.equal(s.state.starts, 2);
    const saved = await call(
      review,
      '/api/investigations/' + before.latestReport.operation + '/decisions',
      await answer(s, before.latestReport.operation),
    );
    assert.equal(saved.data.decisionContinuation.state, 'queued');
    assert.equal((await terminal(s, review)).state, 'completed');
    assert.equal(s.state.starts, 4);
  },
);

for (const mutation of ['missing', 'changed'])
  test(
    'a ' + mutation + ' retained pending record cannot be recovered by replaying a delegation',
    { timeout: 30000 },
    async (t) => {
      const s = await delegationFixture(t, { businessDependent: true }),
        review = await s.openReview();
      await call(review, '/api/investigation-delegations', input(s));
      await waiting(s, review);
      await review.owner.investigations.stop('change', s.delegationId);
      await terminal(s, review);
      const path = join(
        s.root,
        '.clinx/investigation-delegations/change',
        s.delegationId,
        'pending/001.json',
      );
      if (mutation === 'missing') await rm(path);
      else {
        const record = JSON.parse(await readFile(path));
        record.stepIds = ['interface'];
        await json(path, record);
      }
      const calls = s.calls.length;
      await assert.rejects(
        review.owner.investigations.inspect('change', s.delegationId),
        /archive is incomplete|pending-read record binding mismatch/,
      );
      await assert.rejects(
        review.owner.investigations.start('change', input(s)),
        /archive is incomplete|pending-read record binding mismatch/,
      );
      assert.equal(s.calls.length, calls);
      assert.equal(s.state.starts, 2);
    },
  );

test(
  'successful answer save is not reported as a save failure when an unrelated source changed',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await waiting(s, review);
    const value = await answer(s);
    const result = await review.owner.investigations.withDecisionSave(
      'change',
      s.origin.operation,
      value,
      async (target) => {
        const saved = await saveInvestigationDecisions(
          s.root,
          'change',
          s.origin.operation,
          value,
          target,
        );
        await put(join(s.root, 'src/interface.txt'), 'changed independently\n');
        return saved;
      },
    );
    assert.equal(result.saved, true);
    assert.equal(result.decisionContinuation.state, 'blocked');
    assert.match(result.decisionContinuation.issue, /source|scope|inputs|context/i);
    await terminal(s, review);
    assert.equal(s.state.starts, 2);
    assert.equal((await records(s)).length, 2);
  },
);

test(
  'stopping while business answers are being saved cannot revive the delegated owner',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await waiting(s, review);
    const value = await answer(s),
      entered = barrier(),
      held = barrier();
    const saving = review.owner.investigations.withDecisionSave(
      'change',
      s.origin.operation,
      value,
      async (target) => {
        const saved = await saveInvestigationDecisions(
          s.root,
          'change',
          s.origin.operation,
          value,
          target,
        );
        entered.release();
        await held.promise;
        return saved;
      },
    );
    await entered.promise;
    const stopping = review.owner.investigations.stopTask('change', s.delegationId);
    held.release();
    const result = await saving;
    assert.equal(result.saved, true);
    assert.equal(result.decisionContinuation.state, 'blocked');
    assert.equal((await stopping).state, 'stopped');
    assert.equal(s.state.starts, 2);
  },
);

test(
  'simultaneous exact answer retries append one revision and one immutable epoch',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await waiting(s, review);
    const value = await answer(s);
    const save = () =>
      review.owner.investigations.withDecisionSave('change', s.origin.operation, value, (target) =>
        saveInvestigationDecisions(s.root, 'change', s.origin.operation, value, target),
      );
    const results = await Promise.all([save(), save()]);
    assert.ok(results.every((result) => result.saved));
    assert.ok(
      results.every((result) =>
        ['queued', 'continued'].includes(result.decisionContinuation.state),
      ),
      JSON.stringify(results),
    );
    assert.equal(
      (
        await readdir(
          join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'rebinds'),
        )
      ).length,
      1,
    );
    const contract = JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json')));
    assert.equal(contract.decisions.length, 1);
    assert.equal((await terminal(s, review)).state, 'completed');
  },
);

test(
  'exact historical task-contract citations survive a proven append without being promoted to current',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true, contractCitation: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await waiting(s, review);
    const saved = await call(
      review,
      '/api/investigations/' + s.origin.operation + '/decisions',
      await answer(s),
    );
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.decisionContinuation.state, 'queued', JSON.stringify(saved.data));
    const result = await terminal(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal((await records(s)).filter((record) => record.state === 'completed').length, 3);
    const old = await readInvestigation(s.root, 'change', s.origin.operation);
    assert.equal(old.current, 'changed');
    assert.ok(old.citations.some((citation) => citation.state === 'changed'));
    const inherited = await review.owner.investigations.effectiveDecisions(
      'change',
      result.latestReport.operation,
      result.latestReport.reportDigest,
    );
    assert.equal(inherited.state, 'recorded', JSON.stringify(inherited));
  },
);

for (const dependency of [[31], [0]])
  test(
    'invalid business dependency ' + dependency + ' fails before queuing a nonexistent answer',
    { timeout: 30000 },
    async (t) => {
      const s = await delegationFixture(t, {
          businessDependent: true,
          requiresDecisions: dependency,
        }),
        review = await s.openReview();
      await call(review, '/api/investigation-delegations', input(s));
      const result = await terminal(s, review);
      assert.equal(result.decisionWait, undefined);
      assert.match(result.stopReasons.join(' '), /unknown question|business decision/);
      assert.equal(s.state.starts, 1);
      assert.equal(result.reads, 0);
    },
  );

for (const mutation of ['scope', 'config-bytes', 'feedback', 'checkpoint', 'workspace-reference'])
  test(
    'saved answers cannot absorb unrelated ' + mutation + ' changes',
    { timeout: 30000 },
    async (t) => {
      const s = await delegationFixture(t, {
          businessDependent: true,
          prepareFixture: async (fixture) => {
            if (mutation !== 'workspace-reference') return;
            const path = join(fixture.root, 'clinx.config.json'),
              config = JSON.parse(await readFile(path));
            await put(join(fixture.root, 'coordination.txt'), 'reviewed coordination reference\n');
            (config.context ??= []).push({
              path: 'coordination.txt',
              description: 'Original coordination context',
              when: ['discover'],
            });
            await json(path, config);
          },
        }),
        review = await s.openReview();
      await call(review, '/api/investigation-delegations', input(s));
      await waiting(s, review);
      const value = await answer(s);
      const saved = await review.owner.investigations.withDecisionSave(
        'change',
        s.origin.operation,
        value,
        async (target) => {
          const result = await saveInvestigationDecisions(
            s.root,
            'change',
            s.origin.operation,
            value,
            target,
          );
          if (mutation === 'scope') {
            const path = join(s.root, 'clinx/tasks/change/contract.json'),
              task = JSON.parse(await readFile(path));
            task.authority.push('An unrelated new authority');
            await json(path, task);
          } else if (mutation === 'config-bytes') {
            const path = join(s.root, 'clinx.config.json');
            await put(path, (await readFile(path, 'utf8')) + '\n');
          } else if (mutation === 'feedback')
            await addFeedback(s.root, 'change', {
              id: 'changed-feedback',
              title: 'New consumer observation',
              reportedAt: '2026-01-01T00:00:00.000Z',
              reporter: 'Original fixture',
              target: { identity: 'isolated consumer', revision: 'fixture' },
              expected: 'Original behavior',
              actual: 'Different behavior',
              steps: ['Inspect existing fixture'],
              references: [],
            });
          else if (mutation === 'checkpoint')
            await checkpoint(await openWorkspace(s.root), 'change', {
              state: 'active',
              summary: 'New independent checkpoint',
              next: 'Read the changed context',
              focus: 'discover',
            });
          else await put(join(s.root, 'coordination.txt'), 'changed coordination context\n');
          return result;
        },
      );
      assert.equal(saved.saved, true);
      assert.equal(saved.decisionContinuation.state, 'blocked', JSON.stringify(saved));
      await terminal(s, review);
      assert.equal(s.state.starts, 2);
    },
  );

test(
  'a terminal old-generation native result waits for an in-progress answer rebind before consumption',
  { timeout: 30000 },
  async (t) => {
    const nativeHeld = barrier(),
      nativeEntered = barrier(),
      savedEntered = barrier(),
      savedHeld = barrier();
    const s = await delegationFixture(t, {
        businessDependent: true,
        beforeFinal: async ({ state }) => {
          if (state.starts === 1) {
            nativeEntered.release();
            await nativeHeld.promise;
          }
        },
      }),
      review = await s.openReview();
    try {
      await call(review, '/api/investigation-delegations', input(s));
      await nativeEntered.promise;
      const active = await status(s, review),
        nativeBefore = await readFile(
          join(
            s.root,
            '.clinx/browser-host-operations/change',
            active.activeOperation,
            'request.json',
          ),
        );
      const value = await answer(s);
      const saving = review.owner.investigations.withDecisionSave(
        'change',
        s.origin.operation,
        value,
        async (target) => {
          const result = await saveInvestigationDecisions(
            s.root,
            'change',
            s.origin.operation,
            value,
            target,
          );
          savedEntered.release();
          await savedHeld.promise;
          return result;
        },
      );
      await savedEntered.promise;
      nativeHeld.release();
      await waitFor(
        async () =>
          (await readHostTurn(s.root, 'change', active.activeOperation)).state === 'completed',
      );
      assert.equal(s.state.starts, 1);
      assert.equal((await status(s, review)).state, 'planning');
      savedHeld.release();
      assert.equal((await saving).decisionContinuation.state, 'queued');
      const result = await terminal(s, review);
      assert.equal(result.state, 'completed', JSON.stringify(result));
      assert.ok(
        (
          await readFile(
            join(
              s.root,
              '.clinx/browser-host-operations/change',
              active.activeOperation,
              'request.json',
            ),
          )
        ).equals(nativeBefore),
      );
      assert.equal(s.state.starts, 3);
    } finally {
      nativeHeld.release();
      savedHeld.release();
    }
  },
);

test(
  'saving during native preparation waits for its exact reservation rather than changing its generation',
  { timeout: 30000 },
  async (t) => {
    const prepareHeld = barrier(),
      prepareEntered = barrier();
    const s = await delegationFixture(t, {
        businessDependent: true,
        onRead: async ({ state }) => {
          if (state.reads === 1) {
            prepareEntered.release();
            await prepareHeld.promise;
          }
        },
      }),
      review = await s.openReview();
    try {
      await call(review, '/api/investigation-delegations', input(s));
      await prepareEntered.promise;
      const value = await answer(s);
      let enteredSave = false;
      const saving = review.owner.investigations.withDecisionSave(
        'change',
        s.origin.operation,
        value,
        async (target) => {
          enteredSave = true;
          assert.equal(s.state.starts, 1);
          return saveInvestigationDecisions(s.root, 'change', s.origin.operation, value, target);
        },
      );
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(enteredSave, false);
      prepareHeld.release();
      assert.equal((await saving).decisionContinuation.state, 'queued');
      assert.equal((await terminal(s, review)).state, 'completed');
      assert.equal(s.state.starts, 3);
    } finally {
      prepareHeld.release();
    }
  },
);

test(
  'an unknown delegated native result never gains a successor from a later saved answer',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true, lost: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    assert.equal((await terminal(s, review)).state, 'unknown');
    const saved = await call(
      review,
      '/api/investigations/' + s.origin.operation + '/decisions',
      await answer(s),
    );
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.saved, true);
    assert.equal(saved.data.decisionContinuation.state, 'not-owned');
    assert.equal((await status(s, review)).state, 'unknown');
    assert.equal(s.state.starts, 1);
  },
);

test(
  'new feedback after a successful rebind prevents a further successor from the running analysis',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, {
        businessDependent: true,
        beforeFinal: async ({ s, request, state }) => {
          if (request.input.purpose !== 'investigate' || state.starts !== 4) return;
          await addFeedback(s.root, 'change', {
            id: 'later-feedback',
            title: 'A separate consumer report',
            reportedAt: '2026-01-01T00:00:00.000Z',
            reporter: 'Original fixture',
            target: { identity: 'isolated consumer', revision: 'fixture' },
            expected: 'Original behavior',
            actual: 'Different behavior',
            steps: ['Inspect the existing fixture'],
            references: [],
          });
        },
      }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await waiting(s, review);
    const saved = await call(
      review,
      '/api/investigations/' + s.origin.operation + '/decisions',
      await answer(s),
    );
    assert.equal(saved.data.decisionContinuation.state, 'queued');
    const result = await terminal(s, review);
    assert.equal(result.state, 'unknown');
    assert.match(result.stopReasons.join(' '), /declarations|source inputs|context policy/);
    assert.equal(s.state.starts, 4);
  },
);

test(
  'time expiry during a successful save cannot extend the original delegation budget',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { businessDependent: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await waiting(s, review);
    const value = await answer(s),
      request = JSON.parse(
        await readFile(
          join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'request.json'),
        ),
      );
    const result = await review.owner.investigations.withDecisionSave(
      'change',
      s.origin.operation,
      value,
      async (target) => {
        const saved = await saveInvestigationDecisions(
          s.root,
          'change',
          s.origin.operation,
          value,
          target,
        );
        t.mock.method(Date, 'now', () => Date.parse(request.expiresAt) + 1);
        return saved;
      },
    );
    assert.equal(result.saved, true);
    assert.equal(result.decisionContinuation.state, 'blocked');
    assert.match(result.decisionContinuation.issue, /time budget/);
    assert.equal((await terminal(s, review)).state, 'stopped');
    assert.equal(s.state.starts, 2);
    t.mock.restoreAll();
  },
);

test(
  'version one archives retain their original meaning and cannot gain automatic decision epochs',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { empty: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await terminal(s, review);
    const directory = join(s.root, '.clinx/investigation-delegations/change', s.delegationId),
      request = JSON.parse(await readFile(join(directory, 'request.json')));
    request.version = 1;
    delete request.basis;
    const requestDigest = sha256(canonical(request));
    await json(join(directory, 'request.json'), request);
    const claim = JSON.parse(await readFile(join(directory, 'claims/001.json')));
    claim.version = 1;
    delete claim.basisDigest;
    claim.requestDigest = requestDigest;
    await json(join(directory, 'claims/001.json'), claim);
    const prepared = JSON.parse(
      await readFile(join(directory, 'prepared', claim.operation + '.json')),
    );
    prepared.claim = claim;
    await json(join(directory, 'prepared', claim.operation + '.json'), prepared);
    const advance = join(
      s.root,
      '.clinx/investigation-delegations/change/advances',
      s.origin.operation + '-' + s.origin.reportDigest,
    );
    await json(join(advance, 'plan.json'), claim);
    const owner = JSON.parse(await readFile(join(advance, 'owner.json')));
    owner.requestDigest = requestDigest;
    await json(join(advance, 'owner.json'), owner);
    await json(
      join(
        s.root,
        '.clinx/investigation-delegations/change/origins',
        s.origin.operation + '-' + s.origin.reportDigest + '.json',
      ),
      { id: s.delegationId, requestDigest },
    );
    let previousDigest = null;
    for (const name of (await readdir(join(directory, 'events'))).sort()) {
      const path = join(directory, 'events', name),
        event = JSON.parse(await readFile(path));
      event.requestDigest = requestDigest;
      event.previousDigest = previousDigest;
      delete event.decisionWait;
      await json(path, event);
      previousDigest = sha256(canonical(event));
    }
    const other = await s.openReview(),
      restored = await status(s, other);
    assert.equal(restored.state, 'completed', JSON.stringify(restored));
    assert.equal(restored.ownerPresent, false);
    const after = await call(other, '/api/investigation-delegations', input(s));
    assert.equal(after.data.state, 'completed');
    assert.equal(JSON.parse(await readFile(join(directory, 'request.json'))).version, 1);
    assert.equal(s.state.starts, 1);
  },
);
