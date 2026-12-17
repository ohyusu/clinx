import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, readdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { previewReviewExecution, reviewExecutions } from '../dist/review-execution.js';
import { reviewResults } from '../dist/review-results.js';
import { startReview } from '../dist/review.js';

async function original() {
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      `const fs=require('fs');fs.appendFileSync('unit-effects.txt','run\\n');const ok=fs.readFileSync('src/input.txt','utf8')==='fixed';process.stdout.write('<testsuite tests="1" failures="'+(ok?0:1)+'"><testcase classname="C" name="works">'+(ok?'':'<failure>Ordering mismatch</failure>')+'</testcase></testsuite>');process.exitCode=ok?0:1;`,
    ];
    config.checks.push({
      ...config.checks[0],
      id: 'other',
      description: 'Unrelated scope',
      command: [
        process.execPath,
        '-e',
        "require('fs').writeFileSync('unrelated-effects.txt','unexpected')",
      ],
      result: { format: 'exit-code' },
    });
  });
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    defaultClaim: 'other',
    claims: ['other', 'local'],
    obligations: [
      ...contract().obligations,
      { id: 'other', description: 'Unrelated', claims: ['other'], checks: ['other'] },
    ],
  });
  const failed = cli(root, 'verify', 'change', '--claim', 'local', '--run');
  assert.equal(failed.status, 1, failed.err);
  const bytes = await readFile(join(root, failed.out.receipt));
  return {
    root,
    bytes,
    selection: {
      receipt: failed.out.receipt,
      claim: 'local',
      digest: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}
const input = (preview, verification) => ({
  id: randomUUID(),
  claim: preview.plan.claim,
  expectedDigest: preview.digest,
  allowExternal: false,
  verification,
});
async function finished(manager, id) {
  for (let i = 0; i < 200; i++) {
    const value = await manager.inspect('change', id);
    if (!['starting', 'running', 'finishing', 'cancelling'].includes(value.state)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error('Execution did not finish');
}

test('recheck retains a non-default scope, original failure and exact linkage through actual execution and results', async (t) => {
  const { root, selection, bytes } = await original();
  await put(join(root, 'src/input.txt'), 'fixed');
  const preview = await previewReviewExecution(root, 'change', undefined, undefined, selection);
  assert.equal(preview.plan.claim, 'local');
  assert.deepEqual(
    preview.plan.checks.map((c) => c.id),
    ['unit'],
  );
  assert.equal(preview.verification.verdict.applicability, 'stale');
  assert.notEqual(preview.digest, preview.boundDigest);
  const manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const request = input(preview, selection);
  await manager.start('change', request);
  const done = await finished(manager, request.id);
  assert.equal(done.state, 'finished');
  assert.equal(done.checks[0].observation, 'pass');
  assert.deepEqual(done.request.input.verification, selection);
  const results = await reviewResults(
    root,
    'change',
    { execution: request.id },
    { executions: manager },
  );
  assert.equal(results.delivery.receipt.verdict.decision, 'supported');
  assert.deepEqual(results.recheck.selection, selection);
  assert.equal(results.recheck.original.recorded.checks[0].observation, 'fail');
  assert.deepEqual(await readFile(join(root, selection.receipt)), bytes);
  assert.equal((await readFile(join(root, 'unit-effects.txt'), 'utf8')).split('run').length - 1, 2);
  await assert.rejects(access(join(root, 'unrelated-effects.txt')));
  assert.equal((await readdir(join(root, '.clinx/runs'))).length, 2);
});

test('scope substitution, unbound digests, changed originals and changed inputs cannot start a recheck', async (t) => {
  const { root, selection, bytes } = await original(),
    manager = reviewExecutions(root);
  t.after(() => manager.stop());
  await assert.rejects(
    previewReviewExecution(root, 'change', 'other', undefined, selection),
    /scope does not match/,
  );
  const preview = await previewReviewExecution(root, 'change', 'local', undefined, selection);
  await assert.rejects(
    manager.start('change', { ...input(preview, selection), expectedDigest: preview.boundDigest }),
    /changed since/,
  );
  await put(join(root, selection.receipt), Buffer.concat([bytes, Buffer.from('\n')]));
  await assert.rejects(
    manager.start('change', input(preview, selection)),
    /Selected verification changed/,
  );
  await put(join(root, selection.receipt), bytes);
  await put(join(root, 'src/input.txt'), 'changed');
  await assert.rejects(manager.start('change', input(preview, selection)), /changed since/);
  assert.equal((await readdir(join(root, '.clinx/runs'))).length, 1);
});

test('a damaged original does not erase the separate new result or fabricate a comparison', async (t) => {
  const { root, selection } = await original();
  await put(join(root, 'src/input.txt'), 'fixed');
  const manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const request = input(
    await previewReviewExecution(root, 'change', 'local', undefined, selection),
    selection,
  );
  await manager.start('change', request);
  await finished(manager, request.id);
  await put(join(root, selection.receipt), 'unreadable original');
  const result = await reviewResults(
    root,
    'change',
    { execution: request.id },
    { executions: manager },
  );
  assert.equal(result.delivery.receipt.verdict.decision, 'supported');
  assert.equal(result.recheck.original, null);
  assert.ok(result.recheck.issue);
  assert.equal(
    result.issues.some((i) => i.scope === 'recheck'),
    true,
  );
});

test('HTTP recheck preview is read-only and rejects repeated, malformed or conflicting selectors', async (t) => {
  const { root, selection } = await original(),
    server = await startReview(root, 'change');
  t.after(() => server.stop());
  const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
  const call = (path) =>
    fetch(server.origin + path, { headers: { Authorization: 'Bearer ' + token } });
  const query = new URLSearchParams({ verification: JSON.stringify(selection) }),
    response = await call('/api/execution-plan?' + query);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.preview.plan.claim, 'local');
  assert.equal(data.allowChecks, false);
  for (const suffix of [query + '&verification={}', query + '&claim=other', 'verification=invalid'])
    assert.equal((await call('/api/execution-plan?' + suffix)).status, 400);
  assert.equal((await readdir(join(root, '.clinx/runs'))).length, 1);
});
