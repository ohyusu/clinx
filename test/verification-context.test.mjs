import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fixture, cli, put, json, contract } from './helpers.mjs';
import { taskHandoff } from '../dist/task-handoff.js';
import { prepareHostContinuation } from '../dist/host-continuation.js';
import { startReview } from '../dist/review.js';

async function failure() {
  const root = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      'process.stdout.write(' +
        JSON.stringify(
          '<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure>Original sorting mismatch</failure></testcase></testsuite>',
        ) +
        ')',
    ];
  });
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 1, run.err);
  const bytes = await readFile(join(root, run.out.receipt));
  return {
    root,
    bytes,
    selection: {
      receipt: run.out.receipt,
      claim: 'local',
      digest: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}

test('selected failed run survives task handoff and terminal preparation without starting more work', async () => {
  const { root, selection, bytes } = await failure();
  const before = await readdir(join(root, '.clinx/runs'));
  const result = await taskHandoff(root, 'change', {
    verification: selection,
    focus: 'build',
    locale: 'zh-CN',
  });
  assert.deepEqual(result.selectedVerification, selection);
  assert.equal(result.snapshot.selectedVerification.verdict.decision, 'failed');
  assert.equal(result.snapshot.selectedVerification.verdict.applicability, 'current');
  assert.equal(result.snapshot.selectedVerification.recorded.checks[0].observation, 'fail');
  assert.ok(result.snapshot.selectedVerification.recorded.checks[0].artifacts.length);
  assert.match(result.markdown, /保留原失败记录/);
  assert.match(result.markdown, /unit.stdout/);
  const handoff = cli(
    root,
    'task',
    'handoff',
    'change',
    '--focus',
    'build',
    '--verification',
    JSON.stringify(selection),
  );
  assert.equal(handoff.status, 0, handoff.err);
  assert.equal(handoff.out.digest, result.digest);
  const plan = await prepareHostContinuation(root, 'change', {
    host: 'codex',
    session: '12345678-1234-4234-8234-123456789abc',
    verification: selection,
    focus: 'build',
  });
  assert.deepEqual(plan.input.verification, selection);
  assert.equal(plan.argv[plan.argv.indexOf('--verification') + 1], JSON.stringify(selection));
  assert.deepEqual(await readdir(join(root, '.clinx/runs')), before);
  assert.deepEqual(await readFile(join(root, selection.receipt)), bytes);
});

test('selected run rejects substituted receipts, wrong claims, another task and invalid locators', async () => {
  const { root, selection, bytes } = await failure();
  for (const value of [
    { ...selection, digest: '0'.repeat(64) },
    { ...selection, claim: 'other' },
    { ...selection, receipt: '../outside' },
    { ...selection, extra: true },
  ]) {
    await assert.rejects(taskHandoff(root, 'change', { verification: value }));
  }
  await json(join(root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  await assert.rejects(
    taskHandoff(root, 'other', { verification: selection }),
    /does not match this task/,
  );
  await put(join(root, selection.receipt), Buffer.concat([bytes, Buffer.from('\n')]));
  await assert.rejects(
    taskHandoff(root, 'change', { verification: selection }),
    /verification changed/,
  );
});

test('source changes make the selected failure historical and invalidate an earlier prepared handoff', async () => {
  const { root, selection } = await failure();
  const before = await taskHandoff(root, 'change', { verification: selection });
  await put(join(root, 'src/input.txt'), 'changed after first failure');
  await assert.rejects(
    taskHandoff(root, 'change', { verification: selection, expectedDigest: before.digest }),
    /continuation changed/,
  );
  const after = await taskHandoff(root, 'change', { verification: selection });
  assert.equal(after.snapshot.selectedVerification.verdict.applicability, 'stale');
  assert.notEqual(after.digest, before.digest);
  assert.equal(after.snapshot.selectedVerification.recorded.checks[0].observation, 'fail');
});

test('continuation HTTP preserves exact run context and rejects malformed or repeated selections', async (t) => {
  const { root, selection } = await failure(),
    server = await startReview(root, 'change');
  t.after(() => server.stop());
  const url = new URL(server.url),
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') };
  const q = new URLSearchParams({ verification: JSON.stringify(selection), focus: 'build' });
  const response = await fetch(url.origin + '/api/continuation?' + q, { headers });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.selectedVerification, selection);
  for (const invalid of [
    'verification=bad',
    'verification=null',
    q + '&verification=' + encodeURIComponent(JSON.stringify(selection)),
  ]) {
    assert.equal(
      (await fetch(url.origin + '/api/continuation?' + invalid, { headers })).status,
      400,
    );
  }
  q.set('digest', data.digest);
  await put(join(root, 'src/input.txt'), 'different');
  assert.equal((await fetch(url.origin + '/api/continuation?' + q, { headers })).status, 409);
});
