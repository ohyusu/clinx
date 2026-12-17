import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextCommand } from '../dist/context/commands.js';
import { reviewPullRequest } from '../dist/context/review.js';

const sha = 'a'.repeat(40),
  other = 'b'.repeat(40),
  repo = { full_name: 'example/reader', id: 12 };
const pull = { number: 9, head: { sha, repo }, base: { sha: other, repo } };
const check = {
  name: 'consumer',
  head_sha: sha,
  id: 7,
  app: { id: 4 },
  status: 'completed',
  conclusion: 'success',
  details_url: 'https://invalid.example/never',
};
const checks = { total_count: 1, check_runs: [check] };
const workflow = {
  id: 8,
  head_sha: sha,
  repository: repo,
  head_repository: repo,
  status: 'completed',
  conclusion: 'success',
};
const asset = {
  id: 2,
  name: 'app',
  digest: 'sha256:' + 'd'.repeat(64),
  expired: false,
  expires_at: '2100-01-01T00:00:00Z',
  workflow_run: { id: 8, head_sha: sha, repository_id: 12, head_repository_id: 12 },
};
const input = { repo: repo.full_name, number: 9, head: sha, app: 4, require: ['consumer'] };
function fetchQueue(t, values) {
  const requests = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url, options });
    const next = values.shift();
    return next instanceof Response ? next : Response.json(next);
  });
  return requests;
}

test('an imported report cannot self-assert a live producer or grant acceptance', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ctx-pr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'review.json');
  await writeFile(file, JSON.stringify({ pull, checks, source: 'github', acceptance: true }));
  const args = [
    'review',
    '--file',
    file,
    '--repo',
    input.repo,
    '--head',
    sha,
    '--app',
    '4',
    '--require',
    'consumer',
  ];
  const report = await contextCommand(args);
  assert.equal(report.identity, 'unverified');
  assert.equal(report.acceptance, 'not-assessed');
  assert.equal(report.checks[0].state, 'unresolved');
  assert.doesNotMatch(JSON.stringify(report), /invalid\.example/);
  await assert.rejects(contextCommand([...args, '--number', '4']), /identity/);
  await writeFile(file, '{');
  await assert.rejects(contextCommand(args), /snapshot/);
  await assert.rejects(contextCommand(['pr', '--repo', '../x', '--number', '2']));
});

test('read-only provider checks use exact repository, head, producer, run and artifact metadata', async (t) => {
  const calls = fetchQueue(t, [
    pull,
    checks,
    workflow,
    { total_count: 1, artifacts: [asset] },
    pull,
  ]);
  const value = await reviewPullRequest({ ...input, run: 8, artifact: ['app'] });
  assert.equal(value.checks[0].state, 'reported-success');
  assert.equal(value.artifacts[0].status, 'metadata-only');
  assert.equal(value.acceptance, 'not-assessed');
  assert.equal(calls.length, 5);
  assert.ok(
    calls.every(
      (c) =>
        c.url.startsWith('https://api.github.com/repos/example/reader/') &&
        c.options.redirect === 'error' &&
        c.options.method === 'GET' &&
        !('authorization' in c.options.headers),
    ),
  );
  assert.ok(calls[1].url.includes('/commits/' + sha + '/check-runs'));
});

test('concurrent head update, mismatched producer, partial list, skipped check and missing artifact remain gaps', async (t) => {
  fetchQueue(t, [
    pull,
    checks,
    { ...pull, head: { ...pull.head, sha: other } },
    pull,
    checks,
    pull,
    pull,
    { ...checks, total_count: 2 },
    pull,
    pull,
    { ...checks, check_runs: [{ ...check, conclusion: 'skipped' }] },
    workflow,
    { total_count: 0, artifacts: [] },
    pull,
    pull,
    new Response(null, { status: 403 }),
  ]);
  const stale = await reviewPullRequest(input);
  assert.equal(stale.identity, 'changed');
  assert.equal(stale.checks[0].state, 'stale');
  assert.equal((await reviewPullRequest({ ...input, app: 5 })).checks[0].state, 'unresolved');
  const partial = await reviewPullRequest(input);
  assert.equal(partial.coverage, 'partial');
  assert.equal(partial.checks[0].state, 'unresolved');
  const latest = await reviewPullRequest({ ...input, run: 8, artifact: ['app'] });
  assert.equal(latest.checks[0].state, 'unresolved');
  assert.ok(latest.gaps.some((v) => v.includes('artifact metadata')));
  const unavailable = await reviewPullRequest(input);
  assert.deepEqual(unavailable.checks, []);
  assert.equal(unavailable.identity, 'unknown');
});
