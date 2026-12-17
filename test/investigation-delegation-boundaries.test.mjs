import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import { inspectInvestigationRead } from '../dist/investigation-reader.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { delegationFixture, call, waitFor, barrier } from './investigation-delegation-fixture.mjs';

const input = (s, id = s.delegationId) => ({
  id,
  operation: s.origin.operation,
  expectedReportDigest: s.origin.reportDigest,
});
async function completedState(s, review, id = s.delegationId) {
  return waitFor(async () => {
    if (s.state.error) throw s.state.error;
    const observed = await call(review, '/api/investigation-delegations/' + id);
    assert.equal(observed.status, 200, JSON.stringify(observed.data));
    return ['completed', 'unknown', 'failed', 'stopped'].includes(observed.data.state)
      ? observed.data
      : null;
  });
}

// Protocol results below are synthetic. These assertions prove native request
// binding and real local captures, not model understanding or team efficiency.
test(
  'analysis receives an exact evidence-index hash whose content and receipts resolve to the actual captured bytes',
  { timeout: 30000 },
  async (t) => {
    const observed = [];
    const s = await delegationFixture(t, {
        beforeFinal: async ({ s, request }) => {
          if (request.input.purpose !== 'investigate') return;
          const match = /files it names: (\{[^}\n]+\})\./.exec(request.input.instruction);
          assert.ok(match, 'the actual analysis input includes the exact evidence locator');
          const pointer = JSON.parse(match[1]),
            bytes = await readFile(join(s.root, pointer.path));
          assert.equal(pointer.sha256, sha256(bytes));
          const index = JSON.parse(bytes.toString('utf8'));
          assert.equal(index.version, 1);
          assert.deepEqual(index.origin, request.input.investigationPrevious);
          assert.ok(index.reads.length > 0);
          for (const receipt of index.reads) {
            const checked = await inspectInvestigationRead(
              s.root,
              'change',
              index.delegation,
              receipt.id,
            );
            assert.equal(checked.state, 'completed');
            assert.equal(checked.receiptDigest, receipt.receiptDigest);
            assert.equal(checked.contentPath, receipt.contentPath);
            assert.equal(
              sha256(await readFile(join(s.root, receipt.contentPath))),
              checked.receipt.content.sha256,
            );
            assert.equal(
              checked.content,
              await readFile(join(s.root, checked.receipt.target.path), 'utf8'),
            );
          }
          observed.push({ operation: request.input.id, index, pointer });
        },
      }),
      review = await s.openReview(),
      contractPath = join(s.root, 'clinx/tasks/change/contract.json'),
      before = await readFile(contractPath);
    assert.equal((await call(review, '/api/investigation-delegations', input(s))).status, 202);
    const result = await completedState(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal(observed.length, 1);
    assert.equal(observed[0].operation, result.latestReport.operation);
    assert.equal(observed[0].index.reads.length, 2);
    assert.ok((await readFile(contractPath)).equals(before), 'the complete task is unchanged');
    const report = await readInvestigationArchive(s.root, 'change', result.latestReport.operation);
    assert.equal(report.report.findings[2].classification, 'decision');
    assert.equal(s.calls.filter((message) => message.method === 'turn/start').length, 3);
  },
);

test(
  'two capture cycles can use one delegation and stop at the four-turn budget without adopting the waiting business choice',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { secondCycleNovel: true }),
      review = await s.openReview(),
      contractPath = join(s.root, 'clinx/tasks/change/contract.json'),
      before = await readFile(contractPath);
    assert.equal((await call(review, '/api/investigation-delegations', input(s))).status, 202);
    const result = await completedState(s, review);
    assert.equal(result.state, 'completed', JSON.stringify(result));
    assert.equal(result.cycles, 2);
    assert.equal(s.state.starts, 4);
    assert.match(result.stopReasons.join(' '), /four-turn budget/);
    const reads = [];
    for (const id of await readdir(
      join(s.root, '.clinx/investigation-delegations/change', s.delegationId, 'reads'),
    ))
      reads.push(await inspectInvestigationRead(s.root, 'change', s.delegationId, id));
    assert.equal(reads.filter((read) => read.state === 'completed').length, 3);
    assert.equal(reads.filter((read) => read.state === 'failed').length, 0);
    assert.ok(
      reads.some((read) => read.receipt?.target.path === 'src/second-cycle.txt'),
      'the second cycle captured its distinct original file',
    );
    assert.ok((await readFile(contractPath)).equals(before));
    const latest = await readInvestigationArchive(s.root, 'change', result.latestReport.operation);
    assert.equal(latest.report.findings[2].classification, 'decision');
    assert.equal((await call(review, '/api/investigation-delegations', input(s))).status, 202);
    assert.equal(s.state.starts, 4, 'recovery cannot exceed the retained turn budget');
  },
);

test(
  'a lost analysis acknowledgement retains its exact second operation and never begins a replacement planner',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t, { lostStage: 'analysis' }),
      review = await s.openReview();
    assert.equal((await call(review, '/api/investigation-delegations', input(s))).status, 202);
    const result = await completedState(s, review);
    assert.equal(result.state, 'unknown', JSON.stringify(result));
    assert.equal(s.state.starts, 2);
    assert.ok(result.activeOperation);
    assert.equal(result.cycles, 0);
    assert.equal(result.latestReport, null);
    const request = JSON.parse(
      await readFile(
        join(
          s.root,
          '.clinx/browser-host-operations/change',
          result.activeOperation,
          'request.json',
        ),
        'utf8',
      ),
    );
    assert.equal(request.input.purpose, 'investigate');
    assert.deepEqual(request.input.investigationPrevious, {
      operation: s.origin.operation,
      reportDigest: s.origin.reportDigest,
    });
    for (const owner of [review, await s.openReview()]) {
      const count = s.calls.length;
      const recovered = await call(owner, '/api/investigation-delegations', input(s));
      assert.equal(recovered.data.activeOperation, result.activeOperation);
      assert.equal(recovered.data.state, 'unknown');
      assert.equal(s.calls.length, count, 'exact recovery never contacts the native host');
    }
    assert.equal(s.state.starts, 2);
  },
);

test(
  'a stop at the final idle recheck prevents the first delegated turn from being sent',
  { timeout: 30000 },
  async (t) => {
    const held = barrier(),
      entered = barrier();
    const s = await delegationFixture(t, {
        onRead: async ({ state }) => {
          if (state.reads === 3) {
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
    const stopped = await stopping;
    assert.equal(stopped.state, 'stopped');
    assert.equal(s.state.starts, 0);
    assert.equal(s.calls.filter((message) => message.method === 'turn/interrupt').length, 0);
    const operation = JSON.parse(
      await readFile(
        join(
          s.root,
          '.clinx/browser-host-operations/change',
          stopped.activeOperation,
          'result.json',
        ),
        'utf8',
      ),
    );
    assert.equal(operation.state, 'not-started');
  },
);

test(
  'two independent owners racing one predecessor cannot create two delegated native chains',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t),
      first = await s.openReview(),
      second = await s.openReview(),
      otherId = randomUUID();
    const results = await Promise.all([
      call(first, '/api/investigation-delegations', input(s)),
      call(second, '/api/investigation-delegations', input(s, otherId)),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), [202, 400]);
    const winnerIndex = results.findIndex((result) => result.status === 202),
      winner = winnerIndex === 0 ? first : second,
      winnerId = winnerIndex === 0 ? s.delegationId : otherId,
      ended = await completedState(s, winner, winnerId);
    assert.equal(ended.state, 'completed', JSON.stringify(ended));
    assert.equal(s.state.starts, 3);
    const advance = JSON.parse(
      await readFile(
        join(
          s.root,
          '.clinx/investigation-delegations/change/advances',
          s.origin.operation + '-' + s.origin.reportDigest,
          'owner.json',
        ),
        'utf8',
      ),
    );
    assert.equal(advance.delegation, winnerId);
    assert.equal(canonical(advance.predecessor), canonical(ended.origin));
  },
);

test(
  'a new owner racing the original next cycle can atomically claim the latest report only once',
  { timeout: 30000 },
  async (t) => {
    const s = await delegationFixture(t),
      original = await s.openReview(),
      competing = await s.openReview(),
      held = barrier(),
      originalLink = fs.link;
    let intercepted;
    fs.link = async function (from, to, ...args) {
      const path = String(to),
        advances = join(s.root, '.clinx/investigation-delegations/change/advances') + '/';
      if (
        !intercepted &&
        path.startsWith(advances) &&
        path.endsWith('/owner.json') &&
        !path.includes('/' + s.origin.operation + '-' + s.origin.reportDigest + '/')
      ) {
        intercepted = path;
        await held.promise;
      }
      return originalLink.call(this, from, to, ...args);
    };
    syncBuiltinESMExports();
    try {
      assert.equal((await call(original, '/api/investigation-delegations', input(s))).status, 202);
      await waitFor(async () => {
        if (s.state.error) throw s.state.error;
        if (intercepted) return true;
        return false;
      });
      // The owner publication is held inside the run's journal. Read the latest
      // already-published event rather than waiting on its serialized UI inspect.
      const events = join(
          s.root,
          '.clinx/investigation-delegations/change',
          s.delegationId,
          'events',
        ),
        latestEvent = (await readdir(events))
          .filter((path) => path.endsWith('.json'))
          .sort()
          .at(-1),
        current = JSON.parse(await readFile(join(events, latestEvent), 'utf8'));
      assert.equal(current.cycles, 1);
      assert.ok(current.latestReport);
      assert.equal(s.state.starts, 2);
      const nextId = randomUUID(),
        nextInput = {
          id: nextId,
          operation: current.latestReport.operation,
          expectedReportDigest: current.latestReport.reportDigest,
        },
        second = await call(competing, '/api/investigation-delegations', nextInput);
      assert.equal(second.status, 202, JSON.stringify(second.data));
      held.release();
      const [oldResult, newResult] = await Promise.all([
        completedState(s, original),
        completedState(s, competing, nextId),
      ]);
      assert.equal(oldResult.state, 'failed', JSON.stringify(oldResult));
      assert.match(oldResult.stopReasons.join(' '), /another advance owner/);
      assert.equal(newResult.state, 'completed', JSON.stringify(newResult));
      assert.equal(
        s.state.starts,
        5,
        'one original cycle plus one competing chain, with no duplicate next planner',
      );
      const advance = JSON.parse(await readFile(intercepted, 'utf8'));
      assert.equal(advance.delegation, nextId);
      assert.deepEqual(advance.predecessor, current.latestReport);
      const planClaim = JSON.parse(
        await readFile(join(intercepted.slice(0, -'/owner.json'.length), 'plan.json'), 'utf8'),
      );
      assert.equal(planClaim.delegation, nextId);
    } finally {
      held.release();
      fs.link = originalLink;
      syncBuiltinESMExports();
    }
  },
);
