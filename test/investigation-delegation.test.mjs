import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { delegationFixture, call, waitFor, barrier } from './investigation-delegation-fixture.mjs';
import { inspectInvestigationRead } from '../dist/investigation-reader.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { startReview } from '../dist/review.js';

const input = (s) => ({
  id: s.delegationId,
  operation: s.origin.operation,
  expectedReportDigest: s.origin.reportDigest,
});
const status = (review, id) => call(review, '/api/investigation-delegations/' + id);
async function terminal(s, review) {
  return waitFor(async () => {
    if (s.state.error) throw s.state.error;
    const r = await status(review, s.delegationId);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return ['completed', 'failed', 'unknown', 'stopped'].includes(r.data.state) ? r.data : null;
  });
}

test(
  'one delegation reads independent real files without inventing business-dependent work or answers',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t),
      review = await s.openReview();
    const contractBefore = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
    const before = await call(
      review,
      '/api/investigation-delegations?operation=' +
        s.origin.operation +
        '&reportDigest=' +
        s.origin.reportDigest,
    );
    assert.equal(before.data.available, true);
    assert.equal(s.state.starts, 0);
    const started = await call(review, '/api/investigation-delegations', input(s));
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const result = await terminal(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal(result.cycles, 1);
    assert.equal(result.reads, 2);
    assert.ok(result.bytes > 0);
    assert.equal(s.state.starts, 3, 'plan, analysis, bounded duplicate-read plan; no fourth start');
    const dir = join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'reads'),
      records = [];
    for (const id of await readdir(dir))
      records.push(await inspectInvestigationRead(s.root, 'change', s.delegationId, id));
    assert.equal(records.filter((r) => r.state === 'completed').length, 2);
    assert.equal(records.filter((r) => r.receipt?.state === 'failed').length, 0);
    assert.ok(records.some((r) => r.content?.includes('2.4.1')));
    assert.ok(records.some((r) => r.content?.includes('requestId')));
    const latest = await readInvestigationArchive(s.root, 'change', result.latestReport.operation);
    assert.equal(latest.report.findings[2].classification, 'decision');
    const contractAfter = await readFile(join(s.root, 'clinx/tasks/change/contract.json')),
      task = JSON.parse(contractAfter.toString('utf8'));
    assert.equal(task.mode, 'design');
    assert.deepEqual(
      contractAfter,
      contractBefore,
      'the exact task and business decisions stay unchanged',
    );
    assert.equal(s.calls.filter((m) => m.method === 'turn/interrupt').length, 0);
    const again = await call(review, '/api/investigation-delegations', input(s));
    assert.equal(again.data.id, s.delegationId);
    assert.equal(s.state.starts, 3);
    const newInterface = await startReview(
      s.root,
      undefined,
      { allowHostTurns: true, codexSocket: s.endpoint.path },
      review.owner,
    );
    await review.closeInterface();
    const retained = await status(newInterface, s.delegationId);
    assert.equal(retained.data.latestReport.operation, result.latestReport.operation);
    assert.equal(s.state.starts, 3);
    await newInterface.closeInterface();
  },
);

test(
  'host navigation APIs expose one typed summary for the whole delegated investigation',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t),
      review = await s.openReview();
    const started = await call(review, '/api/investigation-delegations', input(s));
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const active = await waitFor(async () => {
      const response = await call(review, '/api/host-work');
      const summary = response.data.investigationDelegation;
      return summary?.delegation === s.delegationId &&
        (summary.currentOperation || summary.lastOperation)
        ? summary
        : null;
    });
    assert.equal(active.kind, 'investigation-delegation-summary');
    assert.equal(active.taskId, 'change');
    assert.equal(active.origin.operation, s.origin.operation);
    assert.equal(active.ownerPresent, true);
    assert.ok(
      ['planning', 'reading', 'investigating', 'waiting', 'completed'].includes(active.state),
    );
    assert.ok(active.currentOperation || active.lastOperation);
    const turns = await call(review, '/api/host-turns');
    assert.equal(turns.data.investigationDelegation.delegation, s.delegationId);
    const result = await terminal(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    const finished = (await call(review, '/api/host-work')).data.investigationDelegation;
    assert.equal(finished.delegation, s.delegationId);
    assert.equal(finished.state, 'completed');
    assert.equal(finished.scope, 'last-owner');
    assert.equal(finished.ownerPresent, true);
    assert.equal(finished.advancing, false);
    assert.equal(finished.currentOperation, null);
    assert.equal(finished.lastOperation.stage, 'plan');
    assert.equal(finished.lastOperation.readiness.claim, 'retained');
    assert.equal(finished.lastOperation.readiness.request, 'available');
    assert.equal(finished.lastOperation.readiness.result, 'available');
    const other = await s.openReview();
    const restored = (await call(other, '/api/host-work')).data.investigationDelegation;
    assert.equal(restored.delegation, s.delegationId);
    assert.equal(restored.state, 'completed');
    assert.equal(restored.ownerPresent, false);
    assert.equal(restored.scope, 'single-archive');
    assert.equal(restored.advancing, false);
  },
);

test(
  'a retained claim before native preparation is visible without an operation navigation target or host calls',
  { timeout: 30000 },
  async (t) => {
    const held = barrier(),
      entered = barrier();
    const s = await delegationFixture(t, {
      onRead: async ({ state }) => {
        if (state.reads === 1) {
          entered.release();
          await held.promise;
        }
      },
    });
    const review = await s.openReview();
    try {
      await call(review, '/api/investigation-delegations', input(s));
      await entered.promise;
      const calls = s.calls.length;
      const summary = await review.owner.investigations.summary('change');
      assert.equal(summary.scope, 'current-owner');
      assert.equal(summary.state, 'planning');
      assert.equal(summary.advancing, true);
      assert.equal(summary.ownerPresent, true);
      assert.equal(summary.operations.length, 1);
      assert.equal(summary.currentOperation.requestDigest, null);
      assert.deepEqual(summary.currentOperation.readiness, {
        claim: 'retained',
        prepared: 'missing',
        request: 'missing',
        acknowledgement: 'missing',
        result: 'missing',
      });
      assert.equal(s.state.starts, 0);
      assert.equal(s.calls.length, calls, 'summary reads cannot prepare or resume a session');
    } finally {
      held.release();
    }
    await terminal(s, review);
  },
);

test(
  'a lost native start acknowledgement remains one exact unknown operation across repeated reads, POSTs and another owner',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { lost: true }),
      review = await s.openReview();
    assert.equal((await call(review, '/api/investigation-delegations', input(s))).status, 202);
    const result = await terminal(s, review);
    assert.equal(result.state, 'unknown');
    assert.ok(result.activeOperation);
    assert.equal(s.state.starts, 1);
    for (let i = 0; i < 3; i++) {
      assert.equal(
        (await call(review, '/api/investigation-delegations', input(s))).data.activeOperation,
        result.activeOperation,
      );
      await status(review, s.delegationId);
    }
    const other = await s.openReview(),
      before = s.calls.length;
    const restored = await status(other, s.delegationId);
    assert.equal(restored.data.state, 'unknown');
    assert.equal(restored.data.ownerPresent, false);
    assert.equal(
      (await call(other, '/api/investigation-delegations', input(s))).data.activeOperation,
      result.activeOperation,
    );
    assert.equal(s.calls.length, before, 'cross-owner recovery never resumes or sends');
    assert.equal(s.state.starts, 1);
  },
);

test(
  'stopping future investigation preserves a pending native request and does not approve or interrupt it',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { pending: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    const pending = await waitFor(async () => {
      const r = await status(review, s.delegationId);
      return r.data.state === 'waiting' ? r.data : null;
    });
    const stopped = await call(
      review,
      '/api/investigation-delegations/' + s.delegationId + '/stop',
      {},
    );
    assert.equal(stopped.data.state, 'stopped');
    assert.equal(stopped.data.activeOperation, pending.activeOperation);
    const summary = await review.owner.investigations.summary('change');
    assert.equal(summary.scope, 'last-owner');
    assert.equal(summary.ownerPresent, true);
    assert.equal(summary.advancing, false);
    assert.equal(summary.state, 'stopped');
    assert.equal(summary.currentOperation.id, pending.activeOperation);
    assert.equal(summary.currentOperation.readiness.request, 'available');
    const native = await call(review, '/api/host-turns/' + pending.activeOperation);
    assert.equal(native.data.pending.length, 1);
    assert.equal(s.state.starts, 1);
    assert.equal(s.calls.filter((m) => m.id === 'delegation-approval' && 'result' in m).length, 0);
    assert.equal(s.calls.filter((m) => m.method === 'turn/interrupt').length, 0);
  },
);

test(
  'a stop while start is rechecking the native thread prevents sending the delegated turn',
  { timeout: 30000 },
  async (t) => {
    const held = barrier(),
      entered = barrier();
    const s = await delegationFixture(t, {
        onRead: async ({ state }) => {
          if (state.reads === 2) {
            entered.release();
            await held.promise;
          }
        },
      }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    await entered.promise;
    const stopping = review.owner.investigations.stopTask('change', s.delegationId);
    held.release();
    assert.equal((await stopping).state, 'stopped');
    assert.equal(s.state.starts, 0);
  },
);

test(
  'an empty typed plan stops without fabricating evidence or adopting business answers',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { empty: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    const result = await terminal(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal(result.reads, 0);
    assert.equal(result.bytes, 0);
    assert.equal(result.cycles, 0);
    assert.equal(result.latestReport, null);
    assert.equal(s.state.starts, 1);
  },
);

test(
  'a broader native policy is retained but cannot start continuous investigation',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { writable: true }),
      review = await s.openReview();
    await call(review, '/api/investigation-delegations', input(s));
    const result = await terminal(s, review);
    assert.equal(s.state.starts, 0);
    assert.match(result.stopReasons.join(' '), /read-only policy/);
    assert.equal(s.calls.filter((m) => m.method === 'thread/resume').length, 1);
  },
);

test(
  'the delegation HTTP surface requires independent exact credentials, origin and task scope',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t),
      review = await s.openReview();
    assert.equal(
      (
        await fetch(review.origin + '/tasks/change/api/investigation-delegations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input(s)),
        })
      ).status,
      401,
    );
    const headers = {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(review.url).hash.slice(1)).get('token'),
      'Content-Type': 'application/json',
    };
    assert.equal(
      (
        await fetch(review.origin + '/tasks/change/api/investigation-delegations', {
          method: 'POST',
          headers,
          body: JSON.stringify(input(s)),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(
          review,
          '/api/investigation-delegations?operation=' +
            s.origin.operation +
            '&reportDigest=' +
            s.origin.reportDigest +
            '&unexpected=1',
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await call(review, '/api/investigation-delegations', {
          ...input(s),
          id: randomUUID(),
          extra: true,
        })
      ).status,
      400,
    );
    assert.equal(s.state.starts, 0);
  },
);
