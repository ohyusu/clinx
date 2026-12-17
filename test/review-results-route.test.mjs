import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { fixture, contract, json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { previewBoundChecks } from '../dist/verify.js';

const session = '12345678-1234-4234-8234-123456789abc';
const scenario = {
  id: 'read-list',
  title: 'Read an original list',
  surfaces: ['web'],
  entry: 'Original fixture view',
  preconditions: [],
  steps: ['Open the saved list'],
  expected: ['Original items appear'],
  recovery: 'Close the view',
  obligations: ['behavior'],
};
async function setup(t, options = {}, fixed = false) {
  const root = await fixture(),
    task = { ...contract(), title: 'PRIVATE_ORIGINAL_RESULTS_REQUIREMENT', scenarios: [scenario] };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const server = await startReview(root, fixed ? 'change' : undefined, options);
  t.after(() => server.stop());
  const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
  return {
    root,
    task,
    server,
    token,
    headers: { Authorization: `Bearer ${token}` },
    base: fixed ? '' : '/tasks/change',
  };
}
async function savedWork(root) {
  const id = randomUUID(),
    directory = join(root, '.clinx/browser-host-operations/change', id),
    continuation = 'Original fixture continuation';
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session,
      scenario: scenario.id,
      locale: 'en',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: root,
    continuationDigest: sha256(continuation),
    socket: { path: '/private/original-results-fixture.sock', dev: 1, ino: 1, uid: 501 },
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await json(join(directory, 'result.json'), {
    version: 1,
    id,
    taskId: 'change',
    requestDigest: sha256(canonical(request)),
    finishedAt: '2026-01-01T00:01:00Z',
    state: 'completed',
    turn: 'turn-1',
    error: null,
  });
  return { id, directory };
}
async function savedExecution(root) {
  const preview = await previewBoundChecks(await openWorkspace(root), 'change'),
    id = randomUUID(),
    runId = randomUUID();
  await json(join(root, '.clinx/review-operations/change', id, 'request.json'), {
    version: 1,
    taskId: 'change',
    input: { id, claim: 'local', expectedDigest: preview.digest, allowExternal: false },
    runId,
    createdAt: '2026-01-01T00:00:00Z',
    taskDigest: preview.taskDigest,
    definition: { sources: preview.plan.sources, checks: preview.plan.checks },
    directories: preview.directories,
  });
  return { id, path: `.clinx/runs/${runId}/receipt.json` };
}

test('results shell is public, scoped and protected by CSP without exposing private task bytes', async (t) => {
  const { root, server, token, base } = await setup(t);
  const response = await fetch(server.origin + base + '/results'),
    html = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.doesNotMatch(response.headers.get('content-security-policy'), /unsafe-eval/);
  assert.ok(!html.includes('PRIVATE_ORIGINAL_RESULTS_REQUIREMENT'));
  assert.ok(!html.includes(root));
  assert.ok(!html.includes(token));
  assert.match(html, /\/tasks\/change/);
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0);
  for (const [, script] of scripts) new Script(script);
});

test('results API requires authentication and same-origin requests, with independent truthful capabilities', async (t) => {
  const { server, headers, base } = await setup(t);
  const url = server.origin + base + '/api/results';
  assert.equal((await fetch(url)).status, 401);
  assert.equal(
    (await fetch(url, { headers: { Authorization: 'Bearer ' + '0'.repeat(64) } })).status,
    401,
  );
  assert.equal(
    (await fetch(url, { headers: { ...headers, Origin: 'http://unrelated.invalid' } })).status,
    403,
  );
  const response = await fetch(url, { headers }),
    result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.delivery.task.id, 'change');
  assert.equal(result.executed, false);
  assert.equal(result.selection.receipt, null);
  assert.equal(result.delivery.receipt.verdict, null);
  assert.deepEqual(result.capabilities, {
    allowTaskWrites: false,
    allowFeedback: false,
    allowAttachments: false,
    allowChecks: false,
    allowHostTurns: false,
  });
});

test('results route rejects unknown, duplicate, blank, oversized and mutually exclusive selection values', async (t) => {
  const { server, headers, base } = await setup(t),
    id = randomUUID();
  const queries = [
    'unknown=value',
    `operation=${id}`,
    'claim=local&claim=local',
    `work=${id}&%77ork=${id}`,
    ...['work', 'execution', 'receipt', 'claim', 'scenario'].map((key) => `${key}=`),
    'work=../escape',
    'execution=not-a-uuid',
    'scenario=../escape',
    'receipt=../../outside.json&claim=local',
    `execution=${id}&claim=local`,
    `execution=${id}&receipt=${encodeURIComponent(`.clinx/runs/${id}/receipt.json`)}`,
    `receipt=${encodeURIComponent(`.clinx/runs/${id}/receipt.json`)}`,
  ];
  for (const query of queries) {
    const response = await fetch(server.origin + base + '/api/results?' + query, { headers });
    assert.equal(response.status, 400, query);
    assert.equal(typeof (await response.json()).error, 'string', query);
  }
  const tooLong = await fetch(server.origin + base + '/api/results?scenario=' + 'a'.repeat(4096), {
    headers,
  });
  assert.equal(tooLong.status, 400);
  assert.match((await tooLong.json()).error, /too long/i);
});

test('results query forwards explicit selections while AI work cannot choose a receipt and unknown execution cannot replay', async (t) => {
  const { root, server, headers, base } = await setup(t),
    work = await savedWork(root),
    execution = await savedExecution(root);
  const requestBytes = await readFile(join(work.directory, 'request.json'));
  const workResponse = await fetch(
    server.origin +
      base +
      '/api/results?' +
      new URLSearchParams({ work: work.id, scenario: scenario.id }),
    { headers },
  );
  assert.equal(workResponse.status, 200);
  const workResult = await workResponse.json();
  assert.equal(workResult.selection.work, work.id);
  assert.equal(workResult.selection.scenarioSource, 'explicit');
  assert.equal(workResult.work.state, 'completed');
  assert.equal(workResult.selection.receipt, null);
  assert.equal(workResult.delivery.receipt.verdict, null);
  const executionResponse = await fetch(
    server.origin + base + '/api/results?' + new URLSearchParams({ execution: execution.id }),
    { headers },
  );
  assert.equal(executionResponse.status, 200);
  const executionResult = await executionResponse.json();
  assert.equal(executionResult.selection.execution, execution.id);
  assert.equal(executionResult.selection.receipt, execution.path);
  assert.equal(executionResult.selection.claim, 'local');
  assert.equal(executionResult.execution.state, 'unknown');
  assert.equal(executionResult.delivery.receipt.verdict, null);
  assert.ok(executionResult.issues.some((entry) => entry.scope === 'receipt'));
  assert.deepEqual(await readFile(join(work.directory, 'request.json')), requestBytes);
  assert.equal((await readdir(join(root, '.clinx'))).includes('runs'), false);
});

test('fixed task results use root paths and workspace requests retain their own task selection', async (t) => {
  const fixed = await setup(
    t,
    { allowFeedback: true, allowAttachments: true, allowChecks: true },
    true,
  );
  assert.equal((await fetch(fixed.server.origin + '/results')).status, 200);
  const response = await fetch(fixed.server.origin + '/api/results', { headers: fixed.headers }),
    value = await response.json();
  assert.equal(response.status, 200);
  assert.equal(value.delivery.task.id, 'change');
  assert.deepEqual(value.capabilities, {
    allowTaskWrites: false,
    allowFeedback: true,
    allowAttachments: true,
    allowChecks: true,
    allowHostTurns: false,
  });
  const workspace = await setup(t);
  await json(join(workspace.root, 'clinx/tasks/other/contract.json'), {
    ...workspace.task,
    id: 'other',
    title: 'Other original requirement',
  });
  for (const id of ['change', 'other', 'change']) {
    const current = await fetch(workspace.server.origin + `/tasks/${id}/api/results`, {
      headers: workspace.headers,
    });
    assert.equal(current.status, 200);
    assert.equal((await current.json()).delivery.task.id, id);
  }
});

test('host input inspection is an authenticated read scoped to the selected task', async (t) => {
  const c = await setup(t),
    work = await savedWork(c.root);
  const path = '/api/host-turns/' + work.id + '/inputs',
    url = c.server.origin + c.base + path;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(
    (await fetch(url, { headers: { ...c.headers, Origin: 'https://invalid.example' } })).status,
    403,
  );
  const response = await fetch(url, { headers: c.headers });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.baseline, 'before-submission');
  assert.equal(data.executed, false);
  assert.equal(data.request.input.id, work.id);
  assert.equal(
    (await fetch(c.server.origin + '/tasks/other' + path, { headers: c.headers })).status,
    400,
  );
  assert.equal((await fetch(c.server.origin + path, { headers: c.headers })).status, 404);
  assert.equal(
    (await fetch(url, { method: 'POST', headers: { ...c.headers, Origin: c.server.origin } }))
      .status,
    403,
  );
});
