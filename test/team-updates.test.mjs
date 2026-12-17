import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bin, fixture, json, put } from './helpers.mjs';
import { addTeamMember, initTeamStore, rotateTeamMemberCredential } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { inspectTeamUpdates, previewTeamShare, shareTeamRequirement } from '../dist/team-share.js';

async function relay(t, upstream) {
  const controls = {
    transform: null,
    beforeEvents: null,
    largePath: null,
    largeBytes: 0,
    dropPost: false,
  };
  const calls = [];
  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    calls.push({ method: request.method, path });
    try {
      if (path === controls.largePath) {
        response.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': controls.largeBytes,
        });
        response.end(Buffer.alloc(controls.largeBytes, 120));
        return;
      }
      if (request.method === 'GET' && path.includes('/events?') && controls.beforeEvents) {
        const hook = controls.beforeEvents;
        controls.beforeEvents = null;
        await hook();
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const remote = await fetch(upstream + path, {
        method: request.method,
        headers: {
          Authorization: request.headers.authorization,
          Origin: upstream,
          ...(body.length ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body.length ? { body } : {}),
        redirect: 'error',
      });
      const value = await remote.json();
      if (request.method === 'POST' && controls.dropPost) {
        controls.dropPost = false;
        response.destroy();
        return;
      }
      if (controls.transform) controls.transform(path, value);
      response.writeHead(remote.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    } catch {
      response.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { origin: 'http://127.0.0.1:' + server.address().port, controls, calls };
}

async function setup(t, options = {}) {
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      "require('node:fs').writeFileSync('must-not-run', 'bad')",
    ];
  });
  const store = await mkdtemp(join(tmpdir(), 'clinx-updates-team-'));
  const credentials = await mkdtemp(join(tmpdir(), 'clinx-updates-credential-'));
  await initTeamStore(store, { name: 'Original updates fixture' });
  const author = await addTeamMember(store, {
    id: 'developer',
    name: 'Fixture developer',
    role: 'contributor',
  });
  const reviewer = await addTeamMember(store, {
    id: 'reviewer',
    name: 'Fixture reviewer',
    role: 'reviewer',
  });
  const credentialFile = join(credentials, 'author.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await Promise.all(
      [root, store, credentials].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  const proxy = await relay(t, server.origin);
  const input = {
    origin: proxy.origin,
    credentialFile,
    requestId: randomUUID(),
    allowLoopback: true,
  };
  const taskFile = join(root, 'clinx/tasks/change/contract.json');
  if (options.large) {
    const task = JSON.parse(await readFile(taskFile, 'utf8'));
    const original = task.obligations[0];
    task.obligations = Array.from({ length: 100 }, (_, index) => ({
      ...original,
      id: 'encoded-' + index,
      description: 'Criterion ' + index + ': ' + '\ud800'.repeat(1000),
    }));
    await json(taskFile, task);
  }
  const preview = await previewTeamShare(root, 'change', input);
  proxy.controls.dropPost = options.unknown === true;
  const publication = await shareTeamRequirement(root, 'change', input, preview.digest);
  assert.equal(
    publication.state,
    options.unknown ? 'unknown' : 'confirmed',
    publication.issue ?? undefined,
  );
  return {
    root,
    store,
    credentials,
    credentialFile,
    taskFile,
    author,
    reviewer,
    server,
    proxy,
    input,
    preview,
  };
}

async function post(local, operation, body, credential = local.author.credential) {
  const response = await fetch(local.server.origin + '/api/team/requirements/change/' + operation, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + credential,
      Origin: local.server.origin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  assert.equal(response.status, 200, JSON.stringify(value));
  return value;
}

function contentOf(preview) {
  const { id: _id, ...content } = preview.payload.requirement;
  return content;
}
async function snapshot(directory) {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const result = {};
  for (const entry of entries) {
    const path = join(directory, entry.name);
    result[entry.name] = entry.isDirectory()
      ? await snapshot(path)
      : (await readFile(path)).toString('base64');
  }
  return result;
}
async function feedback(
  local,
  expectedRevision,
  text = 'Named member feedback',
  requirementRevision = 1,
) {
  return post(
    local,
    'feedback',
    {
      requestId: randomUUID(),
      expectedRevision,
      feedback: { requirementRevision, text },
    },
    local.reviewer.credential,
  );
}
async function cli(root, ...args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, '--json', '--root', root, ...args], { env });
    let output = '',
      error = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Team updates CLI timed out'));
    }, 20000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      error += chunk;
    });
    child.once('error', (failure) => {
      clearTimeout(timer);
      reject(failure);
    });
    child.once('close', (status) => {
      clearTimeout(timer);
      try {
        resolve({ status, data: output ? JSON.parse(output) : null, error });
      } catch (failure) {
        reject(failure);
      }
    });
  });
}

test('explicit updates read named candidate decisions and feedback without changing either workspace', async (t) => {
  const local = await setup(t);
  await post(local, 'candidates', {
    requestId: randomUUID(),
    expectedRevision: 1,
    candidate: {
      id: 'candidate-a',
      requirementRevision: 1,
      sourceRevision: 'fixture-source-1',
      artifactRevision: 'fixture-build-1',
      url: 'https://example.test/result/a',
      summary: 'A supplied result to review',
    },
  });
  const candidateView = await inspectTeamUpdates(local.root, 'change', local.input);
  const candidate = candidateView.events.find((event) => event.kind === 'candidate').data;
  const reference = { id: candidate.id, digest: candidate.digest };
  await post(
    local,
    'decisions',
    {
      requestId: randomUUID(),
      expectedRevision: 2,
      decision: {
        kind: 'candidate',
        requirementRevision: 1,
        candidate: reference,
        verdict: 'accepted',
        reason: 'Reviewer observed this exact fixture.',
      },
    },
    local.reviewer.credential,
  );
  await post(
    local,
    'feedback',
    {
      requestId: randomUUID(),
      expectedRevision: 3,
      feedback: {
        requirementRevision: 1,
        candidate: reference,
        text: 'Keep the recovery explanation beside this result.',
      },
    },
    local.reviewer.credential,
  );
  const before = await Promise.all([snapshot(local.root), snapshot(local.store)]);
  local.proxy.calls.length = 0;
  const result = await inspectTeamUpdates(local.root, 'change', local.input);
  assert.deepEqual(
    result.events.map((event) => event.kind),
    ['feedback', 'decision', 'candidate', 'created'],
  );
  assert.equal(result.events[0].actor.id, 'reviewer');
  assert.equal(result.events[1].data.candidate.digest, reference.digest);
  assert.equal(result.events[2].data.artifactRevision, 'fixture-build-1');
  assert.ok(result.events.every((event) => event.appliesToCurrentRequirement));
  assert.deepEqual(result.comparison, { content: 'matches', taskDigest: 'matches' });
  assert.equal(result.eventsPartial, false);
  assert.equal(result.nextAfter, null);
  assert.equal(result.localApplicability, 'not-assessed');
  assert.equal(result.acceptance, 'not-assessed');
  assert.equal(result.executed, false);
  assert.equal(result.publicationReceipt, 'not-checked');
  assert.deepEqual(local.proxy.calls, [
    { method: 'GET', path: '/api/team/me' },
    { method: 'GET', path: '/api/team/requirements/change' },
    { method: 'GET', path: '/api/team/requirements/change/events?limit=20&order=desc' },
  ]);
  assert.deepEqual(await Promise.all([snapshot(local.root), snapshot(local.store)]), before);
  assert.equal(JSON.stringify(result).includes(local.author.credential), false);
  await assert.rejects(readFile(join(local.root, 'must-not-run')), { code: 'ENOENT' });
});

test('saved submission remains readable with damaged local files and a rotated credential; identity and binding stay pinned', async (t) => {
  const local = await setup(t, { unknown: true });
  await put(local.taskFile, '{changed after the original request');
  await put(join(local.root, 'clinx.config.json'), '{no current configuration');
  const rotated = await rotateTeamMemberCredential(local.store, 'developer');
  await json(local.credentialFile, rotated);
  await chmod(local.credentialFile, 0o600);
  const before = await snapshot(local.root);
  const result = await inspectTeamUpdates(local.root, 'change', local.input);
  assert.equal(result.comparison.content, 'matches');
  assert.equal(result.publicationReceipt, 'not-checked');
  assert.deepEqual(await snapshot(local.root), before);
  const receipt = join(
    local.root,
    '.clinx/team-shares/change',
    local.input.requestId,
    'receipt.json',
  );
  await assert.rejects(readFile(receipt), { code: 'ENOENT' });
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', { ...local.input, origin: local.server.origin }),
    /original origin and requirement/,
  );
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', { ...local.input, requirementId: 'other' }),
    /original origin and requirement/,
  );
  await json(local.credentialFile, local.reviewer);
  await chmod(local.credentialFile, 0o600);
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input),
    /original team or member/,
  );
  await json(local.credentialFile, rotated);
  await chmod(local.credentialFile, 0o600);
  local.proxy.controls.transform = (path, value) => {
    if (path === '/api/team/me') value.workspace.id = randomUUID();
  };
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input),
    /original team or member/,
  );
  local.proxy.controls.transform = (path, value) => {
    if (path === '/api/team/requirements/change')
      value.requirement.externalRef.taskId = 'another-task';
  };
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input),
    /original external task binding/,
  );
});

test('content and task digest comparisons are independent and old member decisions stay historical', async (t) => {
  const local = await setup(t);
  await post(
    local,
    'decisions',
    {
      requestId: randomUUID(),
      expectedRevision: 1,
      decision: {
        kind: 'requirement',
        requirementRevision: 1,
        questionId: 'recovery',
        question: 'Keep the original change?',
        answer: 'Yes',
        reason: 'A fixture requirement decision.',
      },
    },
    local.reviewer.credential,
  );
  const original = contentOf(local.preview);
  await post(local, 'revisions', {
    requestId: randomUUID(),
    expectedRevision: 2,
    content: { ...original, title: 'Changed shared requirement' },
    reason: 'An explicit shared revision.',
  });
  const changed = await inspectTeamUpdates(local.root, 'change', local.input);
  assert.deepEqual(changed.comparison, { content: 'changed', taskDigest: 'matches' });
  assert.equal(changed.requirement.contentRevision, 2);
  assert.equal(
    changed.events.find((event) => event.kind === 'decision').appliesToCurrentRequirement,
    false,
  );
  await post(local, 'revisions', {
    requestId: randomUUID(),
    expectedRevision: 3,
    content: { ...original, externalRef: { ...original.externalRef, taskDigest: 'a'.repeat(64) } },
    reason: 'The same shared descriptions now name a different local snapshot.',
  });
  const digestChanged = await inspectTeamUpdates(local.root, 'change', local.input);
  assert.deepEqual(digestChanged.comparison, { content: 'matches', taskDigest: 'changed' });
  assert.equal(digestChanged.submitted.taskDigest, original.externalRef.taskDigest);
});

test('updates read exactly one descending page and reject stale cursors, skipped events and mixed snapshots', async (t) => {
  const local = await setup(t);
  for (let revision = 1; revision <= 21; revision++)
    await feedback(local, revision, 'Feedback ' + revision);
  local.proxy.calls.length = 0;
  const first = await inspectTeamUpdates(local.root, 'change', local.input);
  assert.equal(first.events.length, 20);
  assert.deepEqual(
    first.events.map((event) => event.sequence),
    Array.from({ length: 20 }, (_, index) => 22 - index),
  );
  assert.equal(first.eventsPartial, true);
  assert.ok(first.nextAfter);
  assert.equal(local.proxy.calls.length, 3);
  const last = await inspectTeamUpdates(local.root, 'change', local.input, {
    after: first.nextAfter,
  });
  assert.deepEqual(
    last.events.map((event) => event.sequence),
    [2, 1],
  );
  assert.equal(last.eventsPartial, true);
  assert.equal(last.nextAfter, null);
  await assert.rejects(inspectTeamUpdates(local.root, 'change', local.input, { limit: 51 }));
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input, { after: 'x'.repeat(1025) }),
  );
  for (const corrupt of [
    (page) => {
      page.items.splice(1, 1);
    },
    (page) => {
      page.nextCursor = null;
    },
  ]) {
    local.proxy.controls.transform = (path, value) => {
      if (path.includes('/events?')) corrupt(value);
    };
    await assert.rejects(
      inspectTeamUpdates(local.root, 'change', local.input),
      /event|page|cursor/i,
    );
  }
  local.proxy.controls.transform = (path, value) => {
    if (path.includes('/events?')) value.nextCursor = 'not-a-real-next-page';
  };
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input, { limit: 50 }),
    /event|page|cursor/i,
  );
  local.proxy.controls.transform = null;
  local.proxy.controls.beforeEvents = () => feedback(local, 22, 'Arrived between the two reads');
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input),
    /changed|inconsistent/,
  );
  await post(local, 'revisions', {
    requestId: randomUUID(),
    expectedRevision: 23,
    content: { ...contentOf(local.preview), outcome: 'A changed shared outcome' },
    reason: 'Invalidate the old event content snapshot.',
  });
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input, { after: first.nextAfter }),
    /HTTP 409/,
  );
});

test('large legal requirement views use the bounded record budget while identity and oversized responses remain rejected', async (t) => {
  const local = await setup(t, { large: true });
  const response = await fetch(local.server.origin + '/api/team/requirements/change', {
    headers: { Authorization: 'Bearer ' + local.author.credential },
  });
  assert.equal(response.status, 200);
  const detailBytes = Buffer.byteLength(await response.text());
  assert.ok(detailBytes > 1024 * 1024);
  assert.ok(detailBytes < 2 * 1024 * 1024);
  const result = await inspectTeamUpdates(local.root, 'change', local.input);
  assert.equal(result.requirement.acceptance.length, 100);
  assert.equal(result.eventsPartial, false);
  const revisionPreview = await previewTeamShare(local.root, 'change', {
    ...local.input,
    requestId: randomUUID(),
    expectedRevision: 1,
  });
  assert.equal(revisionPreview.payload.expectedRevision, 1);
  local.proxy.controls.largePath = '/api/team/requirements/change';
  local.proxy.controls.largeBytes = 2 * 1024 * 1024 + 1;
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input),
    /response exceeds the JSON limit/,
  );
  local.proxy.controls.largePath = '/api/team/me';
  local.proxy.controls.largeBytes = 1024 * 1024 + 1;
  await assert.rejects(
    inspectTeamUpdates(local.root, 'change', local.input),
    /response exceeds the JSON limit/,
  );
});

test('the actual CLI reads one explicit update page while the local HTTP service is live', async (t) => {
  const local = await setup(t);
  await feedback(local, 1);
  const inputFile = join(local.root, 'share-input.json');
  await json(inputFile, local.input);
  await put(local.taskFile, '{damaged after sharing');
  local.proxy.calls.length = 0;
  const result = await cli(
    local.root,
    'team',
    'updates',
    'change',
    '--file',
    inputFile,
    '--limit',
    '1',
  );
  assert.equal(result.status, 0, result.error);
  assert.equal(result.data.events.length, 1);
  assert.equal(result.data.events[0].kind, 'feedback');
  assert.equal(result.data.selection.limit, 1);
  assert.equal(result.data.eventsPartial, true);
  assert.ok(result.data.nextAfter);
  const second = await cli(
    local.root,
    'team',
    'updates',
    'change',
    '--file',
    inputFile,
    '--limit',
    '1',
    '--after',
    result.data.nextAfter,
  );
  assert.equal(second.status, 0, second.error);
  assert.equal(second.data.events[0].kind, 'created');
  assert.equal(second.data.nextAfter, null);
  assert.ok(local.proxy.calls.every((call) => call.method === 'GET'));
  assert.equal(JSON.stringify([result, second]).includes(local.author.credential), false);
});
