import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startReview } from '../dist/review.js';
import { repairFixture, until } from './feedback-repair-fixture.mjs';

function trackedCheck(config) {
  config.checks[0].description = 'Check the retained selection after the repair';
  config.checks[0].command = [
    process.execPath,
    '-e',
    `const fs=require('node:fs');fs.appendFileSync('.clinx/recheck-count','check\\n');const ok=fs.readFileSync('src/input.txt','utf8')==='repaired';process.stdout.write('<testsuite tests="1" failures="'+(ok?0:1)+'"><testcase classname="C" name="works">'+(ok?'':'<failure message="selection still missing"/>')+'</testcase></testsuite>');process.exitCode=ok?0:1;`,
  ];
}

async function serve(f, allowChecks) {
  const review = await startReview(f.root, 'change', {
    allowFeedback: true,
    allowHostTurns: true,
    codexSocket: f.socket,
    allowChecks,
  });
  const url = new URL(review.url);
  const request = async (path, body, extra = {}) => {
    const response = await fetch(url.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + url.hash.slice('#token='.length),
        origin: url.origin,
        'content-type': 'application/json',
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: await response.json() };
  };
  return { review, request };
}

test('HTTP repair recheck requires independent local execution capability, not native permissions', async (t) => {
  const f = await repairFixture(t, { editConfig: trackedCheck });
  const input = await f.input();
  const allowed = await serve(f, true);
  const offered = await allowed.request('/api/feedback-repairs/availability', {
    input: input.input,
  });
  assert.equal(offered.status, 200);
  assert.equal(offered.value.verification.available, true);
  assert.equal(offered.value.verification.selection.executionBoundary, 'local-process');
  assert.deepEqual(offered.value.verification.checks[0].command.slice(0, 2), [
    process.execPath,
    '-e',
  ]);
  assert.equal(offered.value.verification.checks[0].sideEffects, 'local');
  assert.equal(typeof offered.value.verification.checks[0].timeoutMs, 'number');
  await allowed.review.stop();
  const denied = await serve(f, false);
  try {
    const unavailable = await denied.request('/api/feedback-repairs/availability', {
      input: input.input,
    });
    assert.equal(unavailable.value.available, true, 'repair itself remains available');
    assert.equal(unavailable.value.verification.available, false);
    const submitted = { ...input, verification: offered.value.verification.selection };
    const refused = await denied.request('/api/feedback-repairs', submitted);
    assert.equal(refused.status, 400);
    assert.equal(refused.value.notRecorded, true);
    assert.deepEqual(refused.value.input, submitted);
    assert.equal(f.state.starts, 1, 'no repair was dispatched through the missing capability');
    await assert.rejects(readFile(join(f.root, '.clinx/recheck-count')), { code: 'ENOENT' });
  } finally {
    await denied.review.stop();
  }
});

for (const fixed of [true, false]) {
  test(`HTTP repair returns accurately associated ${fixed ? 'passing' : 'failing'} local checks and reads never replay`, async (t) => {
    const f = await repairFixture(t, { editConfig: trackedCheck });
    const input = await f.input();
    const service = await serve(f, true);
    let execution;
    try {
      const available = await service.request('/api/feedback-repairs/availability', {
        input: input.input,
      });
      assert.equal(available.value.verification.available, true);
      const submitted = { ...input, verification: available.value.verification.selection };
      f.state.hold = true;
      const start = await service.request('/api/feedback-repairs', submitted);
      assert.equal(start.status, 202);
      await until(() => f.state.starts === 2);
      await assert.rejects(readFile(join(f.root, '.clinx/recheck-count')), { code: 'ENOENT' });
      if (fixed) await writeFile(join(f.root, 'src/input.txt'), 'repaired');
      f.complete();
      const result = await until(async () => {
        const response = await service.request('/api/feedback-repairs/' + input.id);
        assert.equal(response.status, 200);
        return response.value.verification?.state === 'finished' ? response.value : null;
      });
      assert.equal(result.state, 'completed', 'native turn completion remains separate');
      assert.equal(result.verification.result.state, 'finished');
      assert.equal(result.verification.delivery.receipt.state, 'evaluated');
      assert.equal(result.verification.delivery.receipt.verdict.applicability, 'current');
      assert.equal(
        result.verification.delivery.receipt.verdict.decision,
        fixed ? 'supported' : 'failed',
      );
      assert.equal(result.verification.work.id, input.id);
      execution = result.verification.execution;
      const checks = await service.request('/api/executions/' + execution);
      assert.deepEqual(checks.value.request.input.work, result.verification.work);
      const results = await service.request(
        '/api/results?' + new URLSearchParams({ work: input.id, execution }),
      );
      assert.equal(results.status, 200, 'exact work and check can be opened together');
      const report = await service.request('/api/feedback/' + input.input.id);
      assert.equal(report.value.recordedState, 'open', 'checks cannot close the user problem');
      const index = await service.request('/api/feedback-repairs');
      assert.ok(index.value.records.some((record) => record.id === input.id));
      const activity = await service.request('/api/host-work');
      assert.ok(activity.value.feedbackRepairs.records.some((record) => record.id === input.id));
      assert.equal((await service.request('/api/feedback-repairs', submitted)).status, 202);
      assert.equal(f.state.starts, 2);
      assert.equal(await readFile(join(f.root, '.clinx/recheck-count'), 'utf8'), 'check\n');
      const changed = {
        ...submitted,
        verification: { ...submitted.verification, scopeDigest: '0'.repeat(64) },
      };
      assert.equal((await service.request('/api/feedback-repairs', changed)).status, 409);
    } finally {
      await service.review.stop();
    }
    const reopened = await serve(f, true);
    try {
      const calls = f.calls.length;
      const restored = await reopened.request('/api/feedback-repairs/' + input.id);
      assert.equal(restored.status, 200);
      assert.equal(restored.value.verification.execution, execution);
      assert.equal(restored.value.verification.state, 'finished');
      await reopened.request('/api/host-work');
      assert.equal(f.calls.length, calls, 'history reads do not reconnect the native host');
      assert.equal(await readFile(join(f.root, '.clinx/recheck-count'), 'utf8'), 'check\n');
      // A later source edit invalidates this receipt without running new checks.
      await writeFile(join(f.root, 'src/input.txt'), 'changed later');
      const stale = await reopened.request('/api/feedback-repairs/' + input.id);
      assert.notEqual(stale.value.verification.delivery.receipt.verdict?.applicability, 'current');
      assert.equal(await readFile(join(f.root, '.clinx/recheck-count'), 'utf8'), 'check\n');
    } finally {
      await reopened.review.stop();
    }
  });
}

test('legacy HTTP repair remains a single native turn without automatic checks', async (t) => {
  const f = await repairFixture(t, { editConfig: trackedCheck });
  const service = await serve(f, true);
  try {
    const input = await f.input();
    input.id = randomUUID();
    assert.equal((await service.request('/api/feedback-repairs', input)).status, 202);
    const result = await until(async () => {
      const response = await service.request('/api/feedback-repairs/' + input.id);
      return response.value.state === 'completed' ? response.value : null;
    });
    assert.equal(result.verification.state, 'not-selected');
    assert.equal(f.state.starts, 2);
    await assert.rejects(readFile(join(f.root, '.clinx/recheck-count')), { code: 'ENOENT' });
  } finally {
    await service.review.stop();
  }
});
