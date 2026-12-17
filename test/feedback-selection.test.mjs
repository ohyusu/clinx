import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, cli } from './helpers.mjs';
import { addFeedback, listFeedback, updateFeedback } from '../dist/feedback.js';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { prepareHostContinuation } from '../dist/host-continuation.js';
import { startReview } from '../dist/review.js';
import {
  hostContinuationInputSchema,
  hostContinuationRequestSchema,
  hostTurnPreviewInputSchema,
  hostTurnRequestSchema,
} from '../dist/schema.js';

const session = '12345678-1234-4234-8234-123456789abc';
const report = {
  id: 'consumer-mismatch',
  title: 'Saved filter is missing',
  reportedAt: '2026-01-01T00:00:00Z',
  reporter: 'Original fixture reviewer',
  target: { identity: 'Local filter result', revision: 'fixture-one' },
  expected: 'The saved filter is restored',
  actual: 'The default filter is shown',
  steps: ['Save a filter', 'Open it again'],
  references: [],
};
const update = {
  expectedSequence: 1,
  state: 'investigating',
  actor: 'Original fixture maintainer',
  summary: 'A second observation changes the next action',
  next: 'Inspect restoration after reload',
  references: [],
};
async function setup(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const saved = await addFeedback(root, 'change', report);
  const history = await listFeedback(root, 'change', report.id);
  const selection = { sequence: history.latest.sequence, digest: history.latestEventSha256 };
  return { root, saved, history, selection };
}

test('inspected feedback pins raw event bytes and read-only preparations preserve legacy records', async (t) => {
  const { root, saved, history, selection } = await setup(t);
  const bytes = await readFile(join(root, saved.path));
  assert.equal(selection.digest, sha256(bytes));
  assert.notEqual(selection.digest, sha256(canonical(history.latest)));
  const legacy = await taskHandoff(root, 'change', { feedback: report.id });
  const bound = await taskHandoff(root, 'change', {
    feedback: report.id,
    feedbackSelection: selection,
  });
  assert.equal(bound.digest, legacy.digest);
  assert.deepEqual(bound.selectedFeedback, {
    id: report.id,
    sequence: 1,
    latestEventSha256: selection.digest,
  });
  const options = { host: 'codex', session, feedback: report.id };
  const oldPlan = await prepareHostContinuation(root, 'change', options);
  assert.equal(Object.hasOwn(oldPlan.input, 'feedbackSelection'), false);
  const plan = await prepareHostContinuation(root, 'change', {
    ...options,
    feedbackSelection: selection,
  });
  assert.deepEqual(plan.input.feedbackSelection, selection);
  assert.deepEqual(JSON.parse(plan.argv[plan.argv.indexOf('--feedback-selection') + 1]), selection);
  assert.deepEqual(await readFile(join(root, saved.path)), bytes);
  assert.deepEqual(await readdir(join(root, '.clinx')), ['feedback']);
});

test('an append after inspection refuses preparation instead of silently selecting the new event', async (t) => {
  const { root, selection } = await setup(t);
  await updateFeedback(root, 'change', report.id, update);
  const selected = { feedback: report.id, feedbackSelection: selection };
  await assert.rejects(taskHandoff(root, 'change', selected), /feedback changed since inspection/);
  await assert.rejects(
    prepareHostContinuation(root, 'change', { host: 'codex', session, ...selected }),
    /feedback changed since inspection/,
  );
  const legacy = await taskHandoff(root, 'change', { feedback: report.id });
  assert.equal(legacy.selectedFeedback.sequence, 2);
  const current = await listFeedback(root, 'change', report.id);
  const fresh = await taskHandoff(root, 'change', {
    feedback: report.id,
    feedbackSelection: { sequence: 2, digest: current.latestEventSha256 },
  });
  assert.equal(fresh.selectedFeedback.sequence, 2);
});

test('same-sequence formatting changes invalidate the inspected raw digest', async (t) => {
  const { root, saved, history, selection } = await setup(t);
  const path = join(root, saved.path);
  const bytes = await readFile(path);
  const rewritten = JSON.stringify(JSON.parse(bytes)) + '\n';
  await writeFile(path, rewritten);
  const current = await listFeedback(root, 'change', report.id);
  assert.deepEqual(current.latest, history.latest);
  assert.equal(current.latest.sequence, selection.sequence);
  assert.equal(current.latestEventSha256, sha256(rewritten));
  assert.notEqual(current.latestEventSha256, selection.digest);
  await assert.rejects(
    taskHandoff(root, 'change', { feedback: report.id, feedbackSelection: selection }),
    /feedback changed since inspection/,
  );
  await assert.rejects(
    prepareHostContinuation(root, 'change', {
      host: 'codex',
      session,
      feedback: report.id,
      feedbackSelection: selection,
    }),
    /feedback changed since inspection/,
  );
  assert.equal(
    (await taskHandoff(root, 'change', { feedback: report.id })).selectedFeedback.latestEventSha256,
    current.latestEventSha256,
  );
});

test('schemas reject orphaned, malformed and mixed-purpose feedback versions without defaulting legacy archives', () => {
  const base = { session, feedback: report.id, locale: 'en' };
  const terminal = {
    id: session,
    host: 'codex',
    session,
    expectedDigest: 'a'.repeat(64),
    feedback: report.id,
    locale: 'en',
  };
  const selection = { sequence: 1, digest: 'b'.repeat(64) };
  for (const schema of [hostTurnPreviewInputSchema, hostContinuationInputSchema]) {
    const value = schema === hostTurnPreviewInputSchema ? base : terminal;
    assert.equal(Object.hasOwn(schema.parse(value), 'feedbackSelection'), false);
    assert.deepEqual(
      schema.parse({ ...value, feedbackSelection: selection }).feedbackSelection,
      selection,
    );
    const { feedback: _feedback, ...orphan } = value;
    assert.equal(schema.safeParse({ ...orphan, feedbackSelection: selection }).success, false);
    for (const invalid of [
      null,
      {},
      [],
      { sequence: 0, digest: selection.digest },
      { sequence: 257, digest: selection.digest },
      { sequence: 1.5, digest: selection.digest },
      { sequence: '1', digest: selection.digest },
      { sequence: 1, digest: 'B'.repeat(64) },
      { sequence: 1, digest: 'a'.repeat(63) },
      { ...selection, extra: true },
    ])
      assert.equal(schema.safeParse({ ...value, feedbackSelection: invalid }).success, false);
    for (const purpose of ['work-items', 'requirement', 'investigate']) {
      const mixed = schema.safeParse({
        ...value,
        purpose,
        feedbackSelection: selection,
        ...(purpose === 'investigate'
          ? { investigation: { id: session, digest: 'c'.repeat(64) } }
          : {}),
      });
      assert.equal(mixed.success, false);
      assert.ok(
        mixed.error.issues.some(
          (issue) =>
            issue.path[0] === 'feedbackSelection' && /without other selections/.test(issue.message),
        ),
      );
    }
  }
  const archive = {
    version: 1,
    taskId: 'change',
    input: terminal,
    createdAt: '2026-01-01T00:00:00Z',
    cwd: '/original-fixture',
    continuationDigest: 'c'.repeat(64),
  };
  const serialized = JSON.stringify(archive);
  assert.equal(
    JSON.stringify(hostContinuationRequestSchema.parse(JSON.parse(serialized))),
    serialized,
  );
  // The browser archive schema must keep the same omission behavior as preview inputs.
  assert.equal(
    Object.hasOwn(
      hostTurnRequestSchema.shape.input.parse({
        ...base,
        id: session,
        expectedDigest: 'a'.repeat(64),
        nativeDigest: 'c'.repeat(64),
      }),
      'feedbackSelection',
    ),
    false,
  );
});

test('authenticated continuation routes keep the selection and reject ambiguity and stale inspection', async (t) => {
  const { root, selection } = await setup(t);
  const server = await startReview(root, 'change');
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const suffix = new URLSearchParams({
    feedback: report.id,
    feedbackSelection: JSON.stringify(selection),
  });
  const routes = [
    '/api/continuation?',
    '/api/host-continuation?host=codex&session=' + session + '&',
  ];
  for (const route of routes) {
    const url = server.origin + route + suffix;
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const body = await response.json();
    if (body.input) assert.deepEqual(body.input.feedbackSelection, selection);
    else assert.equal(body.selectedFeedback.latestEventSha256, selection.digest);
    for (const extra of [
      '&feedbackSelection=' + encodeURIComponent(JSON.stringify(selection)),
      '&feedback=other',
    ])
      assert.equal((await fetch(url + extra, { headers })).status, 400);
    for (const bad of [
      new URLSearchParams({ feedbackSelection: JSON.stringify(selection) }),
      new URLSearchParams({ feedback: report.id, feedbackSelection: '{' }),
      new URLSearchParams({
        feedback: report.id,
        feedbackSelection: JSON.stringify(selection),
        purpose: 'requirement',
      }),
    ])
      assert.equal((await fetch(server.origin + route + bad, { headers })).status, 400);
  }
  await updateFeedback(root, 'change', report.id, update);
  for (const route of routes) {
    const response = await fetch(server.origin + route + suffix, { headers });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /feedback changed since inspection/);
  }
});

test('CLI preserves exact feedback versions and rejects duplicates instead of using the last selector', async (t) => {
  const { root, selection } = await setup(t);
  const encoded = JSON.stringify(selection);
  for (const args of [
    ['task', 'handoff', 'change'],
    ['task', 'continue', 'change', '--host', 'codex', '--session', session],
  ]) {
    const bound = cli(root, ...args, '--feedback', report.id, '--feedback-selection', encoded);
    assert.equal(bound.status, 0, bound.err);
    if (bound.out.input) assert.deepEqual(bound.out.input.feedbackSelection, selection);
    else assert.equal(bound.out.selectedFeedback.latestEventSha256, selection.digest);
    for (const extra of [
      ['--feedback-selection', encoded],
      ['--feedback', report.id],
    ]) {
      const result = cli(
        root,
        ...args,
        '--feedback',
        report.id,
        '--feedback-selection',
        encoded,
        ...extra,
      );
      assert.equal(result.status, 3);
      assert.match(result.err, /only once/);
    }
    assert.notEqual(cli(root, ...args, '--feedback-selection', encoded).status, 0);
  }
  await updateFeedback(root, 'change', report.id, update);
  const stale = cli(
    root,
    'task',
    'handoff',
    'change',
    '--feedback',
    report.id,
    '--feedback-selection',
    encoded,
  );
  assert.equal(stale.status, 3);
  assert.match(stale.err, /feedback changed since inspection/);
});

test('fixed-task identity stays authenticated and readable when project inspection is unavailable', async (t) => {
  const { root } = await setup(t);
  const server = await startReview(root, 'change');
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const unauthorized = await fetch(server.origin + '/api/task-identity');
  assert.equal(unauthorized.status, 401);
  assert.equal(Object.hasOwn(await unauthorized.json(), 'taskId'), false);
  const foreign = await fetch(server.origin + '/api/task-identity', {
    headers: { ...headers, Origin: 'https://unrelated.example' },
  });
  assert.equal(foreign.status, 403);
  const shell = await (await fetch(server.origin + '/')).text();
  assert.doesNotMatch(shell, /"taskId"\s*:\s*"change"/);
  await rm(join(root, 'clinx.config.json'));
  const overview = await fetch(server.origin + '/api/overview', { headers });
  assert.notEqual(overview.status, 200, 'project inspection actually fails');
  const response = await fetch(server.origin + '/api/task-identity', { headers });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: 'clinx-task-identity', taskId: 'change' });
  assert.equal(
    (await fetch(server.origin + '/tasks/other/api/task-identity', { headers })).status,
    404,
  );
});

test('workspace task identity is the explicit route without a mutable current task or existence claim', async (t) => {
  const { root } = await setup(t);
  const server = await startReview(root);
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  assert.equal((await fetch(server.origin + '/api/task-identity', { headers })).status, 400);
  for (const task of ['change', 'another-original-task', 'change']) {
    const path = '/tasks/' + task + '/api/task-identity';
    assert.equal((await fetch(server.origin + path)).status, 401);
    const response = await fetch(server.origin + path, { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { kind: 'clinx-task-identity', taskId: task });
  }
  assert.equal((await fetch(server.origin + '/api/task-identity', { headers })).status, 400);
});

test('feedback handoff route pins same-sequence raw bytes while keeping legacy sequence-only reads', async (t) => {
  const { root, selection, saved } = await setup(t);
  const server = await startReview(root, 'change');
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const base = server.origin + '/api/feedback/' + report.id + '/handoff';
  const query = '?sequence=1&digest=' + selection.digest;
  assert.equal((await fetch(base + query)).status, 401);
  const response = await fetch(base + query, { headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).latestEventSha256, selection.digest);
  assert.equal(
    (await fetch(base + '?digest=' + selection.digest + '&sequence=1', { headers })).status,
    200,
  );
  for (const invalid of [
    '?digest=' + selection.digest,
    '?sequence=0',
    '?sequence=257',
    '?sequence=1&digest=bad',
    query + '&digest=' + selection.digest,
    query + '&sequence=1',
    query + '&unknown=1',
  ])
    assert.equal((await fetch(base + invalid, { headers })).status, 400);
  const path = join(root, saved.path);
  const rewritten = JSON.stringify(JSON.parse(await readFile(path, 'utf8'))) + '\n';
  await writeFile(path, rewritten);
  assert.equal((await fetch(base + query, { headers })).status, 409);
  const legacy = await fetch(base + '?sequence=1', { headers });
  assert.equal(legacy.status, 200);
  assert.equal((await legacy.json()).latestEventSha256, sha256(rewritten));
});
