import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startReview } from '../dist/review.js';
import { createReviewOwner } from '../dist/review-owner.js';
import { repairFixture } from './feedback-repair-fixture.mjs';

function trackedCheck(config) {
  config.checks[0].command = [
    process.execPath,
    '-e',
    `const fs=require('node:fs');fs.appendFileSync('.clinx/check-count','x');const ok=fs.readFileSync('src/input.txt','utf8')==='repaired';process.stdout.write('<testsuite tests="1" failures="'+(ok?0:1)+'"><testcase classname="C" name="works">'+(ok?'':'<failure message="selection missing"/>')+'</testcase></testsuite>');process.exitCode=ok?0:1;`,
  ];
}
async function waitFor(fn) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for the exact HTTP repair cycle');
}
const enabledOptions = (f) => ({
  allowFeedback: true,
  allowHostTurns: true,
  allowChecks: true,
  codexSocket: f.socket,
});
async function serve(f, enabled = true, owner) {
  const review = await startReview(f.root, 'change', enabled ? enabledOptions(f) : {}, owner);
  const url = new URL(review.url);
  const headers = {
    authorization: 'Bearer ' + url.hash.slice('#token='.length),
    origin: url.origin,
    'content-type': 'application/json',
  };
  const request = async (path, body, extra = {}) => {
    const response = await fetch(url.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: await response.json() };
  };
  return { review, request };
}
async function selection(service, f) {
  const input = await f.input();
  const offer = await service.request('/api/feedback-repairs/availability', { input: input.input });
  assert.equal(offer.status, 200);
  assert.equal(offer.value.repairPolicy.available, true);
  return {
    ...input,
    verification: offer.value.verification.selection,
    repairPolicy: offer.value.repairPolicy.selection,
  };
}

test(
  'HTTP failed checks continue the same problem into a second repair and exact verified result',
  { timeout: 30000 },
  async (t) => {
    const f = await repairFixture(t, { editConfig: trackedCheck });
    const service = await serve(f);
    const input = await selection(service, f);
    let terminal;
    try {
      f.state.hold = true;
      const started = await service.request('/api/feedback-repairs', input);
      assert.equal(started.status, 202);
      await waitFor(() => f.state.starts === 2);
      f.complete(); // The first repair leaves the actual local check failing.
      try {
        await waitFor(() => f.state.starts === 3);
      } catch (error) {
        const observed = await service.request('/api/feedback-repairs/' + input.id);
        throw new Error(error.message + '\n' + JSON.stringify(observed.value, null, 2));
      }
      const second = await waitFor(async () => {
        const response = await service.request('/api/feedback-repairs/' + input.id);
        return response.value.cycle?.round === 2 && response.value.cycle.current.operation?.turn
          ? response.value
          : null;
      });
      assert.equal(second.cycle.round, 2);
      assert.notEqual(second.cycle.current.operationId, input.id);
      assert.equal(second.cycle.current.operation.request.input.previous.id, input.id);
      assert.equal(second.cycle.current.operation.request.input.feedback, input.input.id);
      assert.equal(
        second.cycle.current.operation.request.input.verification.receipt,
        second.verification.result.receipt,
      );
      await writeFile(join(f.root, 'src/input.txt'), 'repaired');
      f.complete();
      terminal = await waitFor(async () => {
        const response = await service.request('/api/feedback-repairs/' + input.id);
        assert.equal(response.status, 200);
        return response.value.cycle.state === 'finished' ? response.value : null;
      });
      assert.equal(terminal.cycle.round, 2);
      assert.equal(
        terminal.cycle.current.verification.delivery.receipt.verdict.decision,
        'supported',
      );
      assert.equal(
        terminal.cycle.current.verification.delivery.receipt.verdict.applicability,
        'current',
      );
      assert.equal(terminal.cycle.current.verification.work.id, second.cycle.current.operationId);
      assert.notEqual(
        terminal.cycle.current.verification.execution,
        terminal.verification.execution,
      );
      assert.equal(terminal.cycle.rounds.length, 2);
      assert.equal(await readFile(join(f.root, '.clinx/check-count'), 'utf8'), 'xx');
      assert.equal(
        (await service.request('/api/feedback/' + input.input.id)).value.recordedState,
        'open',
      );
      const result = await service.request(
        '/api/results?' +
          new URLSearchParams({
            work: terminal.cycle.current.work.id,
            execution: terminal.cycle.current.verification.execution,
          }),
      );
      assert.equal(result.status, 200);
      assert.equal(result.value.selection.execution, terminal.cycle.current.verification.execution);
      assert.equal((await service.request('/api/feedback-repairs', input)).status, 202);
      assert.equal(f.state.starts, 3, 'same parent input never starts a fourth native turn');
    } finally {
      await service.review.stop();
    }
    const calls = f.calls.length;
    const restored = await serve(f, false);
    try {
      const after = await restored.request('/api/feedback-repairs/' + input.id);
      assert.equal(after.status, 200);
      assert.equal(after.value.cycle.state, 'finished');
      assert.equal(after.value.cycle.current.operationId, terminal.cycle.current.operationId);
      assert.equal(
        f.calls.length,
        calls,
        'a restarted read-only owner never reconnects native work',
      );
      assert.equal(await readFile(join(f.root, '.clinx/check-count'), 'utf8'), 'xx');
    } finally {
      await restored.review.stop();
    }
  },
);

test(
  'HTTP cycle cancellation is exact, authenticated and same-origin',
  { timeout: 30000 },
  async (t) => {
    const f = await repairFixture(t, { editConfig: trackedCheck });
    const owner = await createReviewOwner(f.root, 'change', enabledOptions(f));
    const service = await serve(f, true, owner);
    const blocking = await owner.attach(f.root, 'change', enabledOptions(f));
    const releases = [];
    try {
      const input = await selection(service, f);
      f.state.hold = true;
      const started = await service.request('/api/feedback-repairs', input);
      assert.equal(started.status, 202);
      await waitFor(() => f.state.starts === 2);
      const path = '/api/feedback-repairs/' + input.id + '/cancel';
      const body = { requestDigest: started.value.requestDigest };
      assert.equal((await service.request(path, body, { authorization: '' })).status, 401);
      assert.equal(
        (await service.request(path, body, { origin: 'http://untrusted.invalid' })).status,
        403,
      );
      assert.equal((await service.request(path, {})).status, 400);
      assert.equal((await service.request(path, { requestDigest: '0'.repeat(64) })).status, 400);
      assert.equal(
        f.calls.some((call) => call.method === 'turn/interrupt'),
        false,
      );
      releases.push(blocking.admit(false), blocking.admit(false));
      assert.ok(releases.every((release) => typeof release === 'function'));
      const rejected = await service.request(path, body);
      assert.equal(rejected.status, 503);
      assert.equal(rejected.value.cancelNotRecorded, true);
      assert.equal(rejected.value.taskId, 'change');
      assert.equal(rejected.value.id, input.id);
      assert.equal(
        f.calls.some((call) => call.method === 'turn/interrupt'),
        false,
      );
      for (const release of releases.splice(0)) release();
      const stopping = service.request(path, body);
      await waitFor(() => f.calls.some((call) => call.method === 'turn/interrupt'));
      f.complete(); // The observation confirms terminal native state after stop was requested.
      const response = await stopping;
      assert.equal(response.status, 200);
      const stopped = await waitFor(async () => {
        const result = await service.request('/api/feedback-repairs/' + input.id);
        return ['stopped', 'unknown'].includes(result.value.cycle?.state) ? result.value : null;
      });
      assert.ok(stopped.cycle.stop);
      assert.equal(f.state.starts, 2);
      await assert.rejects(readFile(join(f.root, '.clinx/check-count')), { code: 'ENOENT' });
    } finally {
      for (const release of releases) release?.();
      blocking.release();
      await service.review.stop();
      await owner.stop();
    }
  },
);
