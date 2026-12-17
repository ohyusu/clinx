import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFile, rm, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { reviewSavedContext } from '../dist/review-saved-context.js';
import { startReview } from '../dist/review.js';

const checkpoint = (sequence = 1) => ({
  version: 2,
  sequence,
  createdAt: '2026-01-01T00:00:00Z',
  taskId: 'change',
  definitionDigest: 'a'.repeat(64),
  taskDigest: 'b'.repeat(64),
  sources: [{ id: 'main', digest: 'c'.repeat(64) }],
  note: {
    focus: 'build',
    state: 'blocked',
    summary: 'Original implementation notes',
    next: 'Investigate the recorded dependency',
    blockers: ['A fixture dependency needs investigation'],
    responsibility: { owner: 'Fixture owner', reviewer: 'Fixture reviewer' },
  },
});
async function setup(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('saved context reads complete notes without configuration, references, source scans or verdicts', async (t) => {
  const root = await setup(t),
    task = {
      ...contract(),
      context: [{ path: 'missing-requirement.md', why: 'Unreadable fixture' }],
    },
    note = checkpoint();
  note.note.summary = 'A complete long original note. '.repeat(200);
  note.note.blockers.push('Another complete blocker');
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await json(join(root, 'clinx/tasks/change/checkpoints/00000001.json'), note);
  await put(join(root, 'clinx.config.json'), '{not readable configuration');
  await rm(join(root, 'src'), { recursive: true });
  const result = await reviewSavedContext(root, 'change');
  assert.equal(result.kind, 'saved-task-context');
  assert.equal(result.sourceReview, 'not-performed');
  assert.equal(result.task.title, task.title);
  assert.deepEqual(result.checkpoint, note);
  assert.equal(result.sequence, 1);
  assert.deepEqual(result.issues, []);
  for (const key of ['delivery', 'taskDigest', 'applicability', 'decision', 'ready', 'evidence'])
    assert.equal(Object.hasOwn(result, key), false, key);
});

test('an unreadable newest checkpoint remains a gap rather than an older healthy note', async (t) => {
  const root = await setup(t);
  let result = await reviewSavedContext(root, 'change');
  assert.equal(result.checkpoint, null);
  assert.equal(result.sequence, 0);
  await json(join(root, 'clinx/tasks/change/checkpoints/00000001.json'), checkpoint());
  await put(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), '{incomplete');
  await json(join(root, 'clinx/tasks/change/checkpoints/.clinx-write-pending.tmp'), checkpoint(3));
  result = await reviewSavedContext(root, 'change');
  assert.equal(result.checkpoint, null);
  assert.equal(result.sequence, 2);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].path, /00000002\.json$/);
  assert.match(result.issues[0].error, /Invalid JSON/);
  await json(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), {
    ...checkpoint(2),
    taskId: 'another-task',
  });
  result = await reviewSavedContext(root, 'change');
  assert.equal(result.checkpoint, null);
  assert.match(result.issues[0].error, /identity mismatch/);
});

test('saved context rejects missing or malformed contracts and task path escapes', async (t) => {
  const root = await setup(t),
    path = join(root, 'clinx/tasks/change/contract.json');
  await assert.rejects(reviewSavedContext(root, '../change'), /Invalid task ID/);
  await assert.rejects(reviewSavedContext(root, 'missing'), /ENOENT/);
  await json(path, { ...contract(), id: 'another-task' });
  await assert.rejects(reviewSavedContext(root, 'change'), /does not match/);
  await put(path, '{damaged');
  await assert.rejects(reviewSavedContext(root, 'change'), /Invalid JSON/);
  await put(path, ' '.repeat(8 * 1024 * 1024 + 1));
  await assert.rejects(reviewSavedContext(root, 'change'), /bounded file/);
});

test('saved context refuses symlink contracts and checkpoint directories', async (t) => {
  const root = await setup(t),
    outside = await setup(t),
    contractPath = join(root, 'clinx/tasks/change/contract.json');
  await rm(contractPath);
  await symlink(join(outside, 'clinx/tasks/change/contract.json'), contractPath);
  await assert.rejects(reviewSavedContext(root, 'change'), /Symlink/);
  await rm(contractPath);
  await json(contractPath, contract());
  await symlink(outside, join(root, 'clinx/tasks/change/checkpoints'));
  await assert.rejects(reviewSavedContext(root, 'change'), /Symlink/);
});

test('saved context endpoint requires authentication, rejects selectors, and never mutates records', async (t) => {
  const root = await setup(t),
    server = await startReview(root, 'change'),
    url = new URL(server.url),
    endpoint = url.origin + '/api/saved-context',
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') };
  t.after(() => server.stop());
  const path = join(root, 'clinx/tasks/change/contract.json'),
    before = await readFile(path);
  await json(join(root, 'clinx/tasks/change/checkpoints/00000001.json'), checkpoint());
  // Existing task records remain readable when a source or configuration breaks.
  await put(join(root, 'clinx.config.json'), '{invalid');
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal(
    (await fetch(endpoint, { headers: { ...headers, Origin: 'http://unrelated.invalid' } })).status,
    403,
  );
  for (const suffix of ['', '?']) {
    const response = await fetch(endpoint + suffix, { headers });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.checkpoint.note.next, checkpoint().note.next);
    assert.equal(result.sourceReview, 'not-performed');
  }
  for (const suffix of ['?receipt=old', '?claim=local', '?task=other', '?source=main&source=other'])
    assert.equal((await fetch(endpoint + suffix, { headers })).status, 400);
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual(
    JSON.parse(await readFile(join(root, 'clinx/tasks/change/checkpoints/00000001.json'), 'utf8')),
    checkpoint(),
  );
});

async function waitForGate(waiting) {
  let timeout;
  try {
    await Promise.race([
      waiting,
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('The controlled endpoint did not reach its file read')),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

test('saved context remains readable while two ordinary endpoint slots are occupied without admitting a third ordinary read', async (t) => {
  const root = await fs.realpath(await setup(t)),
    configFile = join(root, 'clinx.config.json'),
    definition = JSON.parse(await readFile(configFile, 'utf8'));
  definition.checks[0].command = [
    process.execPath,
    '-e',
    "require('node:fs').writeFileSync('unexpected-command', 'executed')",
  ];
  await json(configFile, definition);
  const server = await startReview(root, 'change'),
    url = new URL(server.url),
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') },
    before = await readFile(configFile),
    taskBefore = await readFile(join(root, 'clinx/tasks/change/contract.json')),
    originalOpen = fs.open;
  t.after(() => server.stop());
  let release,
    entered,
    blocked = 0;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    waiting = new Promise((resolve) => {
      entered = resolve;
    });
  fs.open = async function (path, ...args) {
    if (String(path) === configFile && blocked < 2) {
      blocked++;
      if (blocked === 2) entered();
      await gate;
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const firstDelivery = fetch(url.origin + '/api/delivery', {
        headers,
        signal: AbortSignal.timeout(10_000),
      }),
      delivery = fetch(url.origin + '/api/delivery', {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
    await waitForGate(waiting);
    const rejected = await fetch(url.origin + '/api/delivery', { headers });
    assert.equal(rejected.status, 503);
    assert.match((await rejected.json()).error, /busy/i);
    // Saved declarations have their own bounded read lane, too; they no longer
    // occupy either ordinary work-inspection slot.
    const plan = await fetch(url.origin + '/api/plan', { headers });
    assert.equal(plan.status, 200);
    await plan.json();
    const light = await fetch(url.origin + '/api/saved-context', { headers });
    assert.equal(light.status, 200);
    const saved = await light.json();
    assert.equal(saved.kind, 'saved-task-context');
    assert.equal(saved.task.title, contract().title);
    assert.equal(saved.sourceReview, 'not-performed');
    assert.equal(Object.hasOwn(saved, 'delivery'), false);
    release();
    for (const response of await Promise.all([firstDelivery, delivery])) {
      assert.equal(response.status, 200);
      await response.json();
    }
    assert.deepEqual(await readFile(configFile), before);
    assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), taskBefore);
    await assert.rejects(fs.stat(join(root, 'unexpected-command')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
  } finally {
    release();
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});

test('saved context has one bounded slot of its own and shutdown waits for that in-flight reader', async (t) => {
  const root = await fs.realpath(await setup(t)),
    server = await startReview(root, 'change'),
    url = new URL(server.url),
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') },
    contractFile = join(root, 'clinx/tasks/change/contract.json'),
    originalOpen = fs.open;
  t.after(() => server.stop());
  let release,
    entered,
    intercepted = false;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    waiting = new Promise((resolve) => {
      entered = resolve;
    });
  fs.open = async function (path, ...args) {
    if (String(path) === contractFile && !intercepted) {
      intercepted = true;
      entered();
      await gate;
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const reading = fetch(url.origin + '/api/saved-context', {
      headers,
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (response) => ({ status: response.status, value: await response.json() }))
      .catch((error) => ({ error }));
    await waitForGate(waiting);
    const second = await fetch(url.origin + '/api/saved-context', { headers });
    assert.equal(second.status, 503);
    assert.match((await second.json()).error, /busy/i);
    const normal = await fetch(url.origin + '/api/agreement', { headers });
    assert.equal(normal.status, 200, 'The light read must not consume an ordinary endpoint slot');
    await normal.json();
    let stopped = false;
    const closing = server.stop().then(() => {
      stopped = true;
    });
    // Shutdown closes the client connection before waiting for filesystem work.
    // Observing that closure proves stop has entered its shutdown path; the
    // still-held gate then proves it cannot have finished the saved reader.
    const result = await reading;
    assert.ok(result.error, 'Shutdown closes the in-flight HTTP connection');
    assert.equal(stopped, false, 'Shutdown must wait for the saved-context file read');
    release();
    await closing;
    await server.closed;
    assert.equal(stopped, true);
    await assert.rejects(fs.stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
  } finally {
    release();
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});
