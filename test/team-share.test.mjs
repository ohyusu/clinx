import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bin, fixture, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';
import {
  addTeamMember,
  getTeamRequirement,
  initTeamStore,
  listTeamRequirements,
  rotateTeamMemberCredential,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { inspectTeamShare, previewTeamShare, shareTeamRequirement } from '../dist/team-share.js';

async function setup(t, role = 'contributor') {
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      "require('node:fs').writeFileSync('must-not-run', 'bad')",
    ];
  });
  const taskFile = join(root, 'clinx/tasks/change/contract.json');
  const task = JSON.parse(await readFile(taskFile, 'utf8'));
  task.context = [{ path: 'notes.md', why: 'Local reference material' }];
  task.authority = ['An unrelated local authority statement'];
  await json(taskFile, task);
  await put(join(root, 'notes.md'), 'PRIVATE MATERIAL CONTENT');
  await put(join(root, 'src/private.txt'), 'PRIVATE SOURCE CONTENT');
  const store = await mkdtemp(join(tmpdir(), 'clinx-share-team-'));
  const credentialDirectory = await mkdtemp(join(tmpdir(), 'clinx-share-credential-'));
  await initTeamStore(store, { name: 'Original example team' });
  const issued = await addTeamMember(store, { id: 'developer', name: 'Example developer', role });
  const credentialFile = join(credentialDirectory, 'member.json');
  await json(credentialFile, issued);
  await chmod(credentialFile, 0o600);
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await Promise.all(
      [root, store, credentialDirectory].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  const input = {
    origin: server.origin,
    credentialFile,
    requestId: randomUUID(),
    allowLoopback: true,
  };
  return { root, store, server, input, issued, taskFile, credentialFile, credentialDirectory };
}

async function proxy(t, upstream) {
  const controls = {
    dropPost: false,
    hideReceipts: false,
    corruptPostReceipt: false,
    changedTeamId: null,
    redirectMe: false,
    oversizedMe: false,
  };
  const calls = [];
  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    calls.push({ method: request.method, path });
    try {
      if (controls.redirectMe && path === '/api/team/me') {
        response.writeHead(302, {
          Location: '/should-not-receive-credentials',
          'Content-Type': 'application/json',
        });
        response.end('{}');
        return;
      }
      if (controls.oversizedMe && path === '/api/team/me') {
        response.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': 1024 * 1024 + 1,
        });
        response.end(Buffer.alloc(1024 * 1024 + 1, 120));
        return;
      }
      if (controls.hideReceipts && path.includes('/requests/')) {
        response.writeHead(404, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({ error: { code: 'not_found', message: 'No receipt observed now' } }),
        );
        return;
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
      if (path === '/api/team/me' && controls.changedTeamId)
        value.workspace.id = controls.changedTeamId;
      if (request.method === 'POST' && controls.corruptPostReceipt && value.receipt) {
        controls.corruptPostReceipt = false;
        value.receipt.inputDigest = 'a'.repeat(64);
      }
      if (request.method === 'POST' && controls.dropPost) {
        controls.dropPost = false;
        response.destroy();
        return;
      }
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

const posts = (proxy) => proxy.calls.filter((call) => call.method === 'POST').length;
const apply = async (root, input) => {
  const preview = await previewTeamShare(root, 'change', input);
  return shareTeamRequirement(root, 'change', input, preview.digest);
};
async function absent(path) {
  await assert.rejects(readFile(path), { code: 'ENOENT' });
}
async function retainedText(directory) {
  let text = '';
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    text += entry.isDirectory() ? await retainedText(path) : await readFile(path, 'utf8');
  }
  return text;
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
      reject(new Error('Team share CLI test timed out'));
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

test('preview and publication share only reviewed requirement fields and bind a real team receipt', async (t) => {
  const local = await setup(t);
  const relay = await proxy(t, local.server.origin);
  const input = { ...local.input, origin: relay.origin };
  const before = await readdir(local.root);
  const preview = await previewTeamShare(local.root, 'change', input);
  assert.deepEqual(await readdir(local.root), before);
  assert.equal((await listTeamRequirements(local.store, local.issued.credential)).items.length, 0);
  assert.deepEqual(
    relay.calls.map((call) => call.path),
    ['/api/team/me'],
  );
  assert.deepEqual(preview.payload.requirement.acceptance, ['expected behavior']);
  const localTask = await readTask(await openWorkspace(local.root), 'change');
  assert.deepEqual(preview.payload.requirement.externalRef, {
    workspaceId: 'fixture',
    taskId: 'change',
    taskDigest: localTask.taskDigest,
  });
  assert.equal(
    preview.inputDigest,
    sha256(
      canonical({
        operation: 'created',
        requirementId: 'change',
        input: preview.payload,
      }),
    ),
  );
  for (const privateValue of [
    local.issued.credential,
    local.credentialFile,
    local.root,
    'PRIVATE MATERIAL CONTENT',
    'PRIVATE SOURCE CONTENT',
    'notes.md',
    process.execPath,
    'An unrelated local authority statement',
  ])
    assert.equal(JSON.stringify(preview).includes(privateValue), false);
  const result = await shareTeamRequirement(local.root, 'change', input, preview.digest);
  assert.equal(result.state, 'confirmed');
  assert.equal(result.receipt.actorId, 'developer');
  assert.equal(result.receipt.inputDigest, preview.inputDigest);
  assert.equal(result.acceptance, 'not-assessed');
  assert.equal(result.executed, false);
  const request = JSON.parse(await readFile(join(local.root, result.requestPath), 'utf8'));
  assert.deepEqual(request.payload, preview.payload);
  const remote = await getTeamRequirement(local.store, local.issued.credential, 'change');
  assert.equal(remote.requirement.externalRef.taskDigest, localTask.taskDigest);
  const repeated = await shareTeamRequirement(local.root, 'change', input, preview.digest);
  assert.equal(repeated.state, 'confirmed');
  assert.equal(repeated.observation, 'receipt-query');
  assert.equal(posts(relay), 1);
  assert.equal(
    (await getTeamRequirement(local.store, local.issued.credential, 'change')).events.items.length,
    1,
  );
  const records = await retainedText(join(local.root, '.clinx/team-shares'));
  assert.equal(records.includes(local.issued.credential), false);
  assert.equal(records.includes(local.credentialFile), false);
  assert.equal(records.includes(local.root), false);
  await absent(join(local.root, 'must-not-run'));
  await assert.rejects(readdir(join(local.root, '.clinx/runs')), { code: 'ENOENT' });
});

test('updates use aggregate revision checks and cannot replace an existing local-task binding', async (t) => {
  const local = await setup(t);
  assert.equal((await apply(local.root, local.input)).state, 'confirmed');
  const task = JSON.parse(await readFile(local.taskFile, 'utf8'));
  task.title = 'Reviewed revised requirement';
  await json(local.taskFile, task);
  const update = {
    ...local.input,
    requestId: randomUUID(),
    expectedRevision: 1,
    reason: 'Reviewed local requirement change',
  };
  const updated = await apply(local.root, update);
  assert.equal(updated.state, 'confirmed');
  assert.equal(updated.receipt.revision, 2);
  const stale = await apply(local.root, { ...update, requestId: randomUUID() });
  assert.equal(stale.state, 'rejected');
  assert.equal(stale.receipt, null);
  assert.match(stale.issue, /HTTP 409/);
  const configPath = join(local.root, 'clinx.config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.name = 'different-local-project';
  await json(configPath, config);
  const rebound = await apply(local.root, {
    ...update,
    requestId: randomUUID(),
    expectedRevision: 2,
  });
  assert.equal(rebound.state, 'rejected');
  const remote = await getTeamRequirement(local.store, local.issued.credential, 'change');
  assert.equal(remote.requirement.revision, 2);
  assert.equal(remote.requirement.externalRef.workspaceId, 'fixture');
  assert.equal(remote.requirement.title, task.title);
});

test('a lost POST response stays unknown, never replays, and can recover after task damage and credential rotation', async (t) => {
  const local = await setup(t);
  const relay = await proxy(t, local.server.origin);
  const input = { ...local.input, origin: relay.origin };
  const preview = await previewTeamShare(local.root, 'change', input);
  relay.controls.dropPost = true;
  const unknown = await shareTeamRequirement(local.root, 'change', input, preview.digest);
  assert.equal(unknown.state, 'unknown');
  assert.equal(posts(relay), 1);
  await absent(join(local.root, unknown.requestPath.replace('request.json', 'receipt.json')));
  relay.controls.hideReceipts = true;
  const repeated = await shareTeamRequirement(local.root, 'change', input, preview.digest);
  assert.equal(repeated.state, 'unknown');
  assert.match(repeated.issue, /does not establish non-execution/);
  assert.equal(posts(relay), 1);
  const originalRequest = await readFile(join(local.root, unknown.requestPath));
  await put(local.taskFile, '{damaged current task');
  await put(join(local.root, 'clinx.config.json'), '{damaged current config');
  await assert.rejects(
    shareTeamRequirement(local.root, 'change', input, preview.digest),
    /team share-status/,
  );
  const rotated = await rotateTeamMemberCredential(local.store, 'developer');
  await json(local.credentialFile, rotated);
  relay.controls.hideReceipts = false;
  const recovered = await inspectTeamShare(local.root, 'change', input);
  assert.equal(recovered.state, 'confirmed');
  assert.equal(recovered.observation, 'receipt-query');
  assert.equal(recovered.target.credentialVersion, 1);
  assert.equal(recovered.receipt.inputDigest, preview.inputDigest);
  assert.equal(posts(relay), 1);
  assert.deepEqual(await readFile(join(local.root, unknown.requestPath)), originalRequest);
  assert.equal(await readFile(local.taskFile, 'utf8'), '{damaged current task');
  const records = await retainedText(join(local.root, '.clinx/team-shares'));
  assert.equal(records.includes(local.issued.credential), false);
  assert.equal(records.includes(rotated.credential), false);
});

test('publication rejects local-version and target-identity drift and never trusts a mismatched mutation receipt', async (t) => {
  const local = await setup(t);
  const relay = await proxy(t, local.server.origin);
  const input = { ...local.input, origin: relay.origin };
  const initial = await previewTeamShare(local.root, 'change', input);
  const task = JSON.parse(await readFile(local.taskFile, 'utf8'));
  task.outcome = 'A concurrent local requirement revision';
  await json(local.taskFile, task);
  await assert.rejects(
    shareTeamRequirement(local.root, 'change', input, initial.digest),
    /changed since preview/,
  );
  assert.equal(posts(relay), 0);
  const reviewed = await previewTeamShare(local.root, 'change', input);
  relay.controls.changedTeamId = randomUUID();
  await assert.rejects(
    shareTeamRequirement(local.root, 'change', input, reviewed.digest),
    /changed since preview/,
  );
  assert.equal(posts(relay), 0);
  relay.controls.changedTeamId = null;
  relay.controls.corruptPostReceipt = true;
  const unknown = await shareTeamRequirement(local.root, 'change', input, reviewed.digest);
  assert.equal(unknown.state, 'unknown');
  await absent(join(local.root, unknown.requestPath.replace('request.json', 'receipt.json')));
  assert.equal((await inspectTeamShare(local.root, 'change', input)).state, 'confirmed');
  assert.equal(posts(relay), 1);
  relay.controls.changedTeamId = randomUUID();
  await assert.rejects(inspectTeamShare(local.root, 'change', input), /original team or member/);
  assert.equal(posts(relay), 1);
});

test('historical status uses the recorded custom requirement ID when the caller does not override it', async (t) => {
  const local = await setup(t);
  const input = { ...local.input, requirementId: 'shared-requirement' };
  assert.equal((await apply(local.root, input)).state, 'confirmed');
  const recovered = await inspectTeamShare(local.root, 'change', local.input);
  assert.equal(recovered.state, 'confirmed');
  assert.equal(recovered.requirementId, 'shared-requirement');
  await assert.rejects(
    inspectTeamShare(local.root, 'change', { ...local.input, requirementId: 'different' }),
    /original origin and requirement/,
  );
});

test('read-only members cannot publish and historical queries cannot swap actor, origin or requirement', async (t) => {
  const viewer = await setup(t, 'viewer');
  const denied = await apply(viewer.root, viewer.input);
  assert.equal(denied.state, 'rejected');
  assert.match(denied.issue, /HTTP 403/);
  assert.equal(
    (await listTeamRequirements(viewer.store, viewer.issued.credential)).items.length,
    0,
  );
  const local = await setup(t);
  assert.equal((await apply(local.root, local.input)).state, 'confirmed');
  await assert.rejects(
    inspectTeamShare(local.root, 'change', { ...local.input, requirementId: 'other' }),
    /original origin and requirement/,
  );
  const relay = await proxy(t, local.server.origin);
  await assert.rejects(
    inspectTeamShare(local.root, 'change', { ...local.input, origin: relay.origin }),
    /original origin and requirement/,
  );
  const other = await addTeamMember(local.store, {
    id: 'observer',
    name: 'Example observer',
    role: 'viewer',
  });
  const otherFile = join(local.credentialDirectory, 'observer.json');
  await json(otherFile, other);
  await chmod(otherFile, 0o600);
  await assert.rejects(
    inspectTeamShare(local.root, 'change', { ...local.input, credentialFile: otherFile }),
    /original team or member/,
  );
});

test('origins, redirects, bounded JSON and explicit private credentials cannot widen the destination or leak tokens', async (t) => {
  const local = await setup(t);
  const relay = await proxy(t, local.server.origin);
  for (const origin of [
    'http://example.test',
    'http://127.1:1234',
    'https://member@example.test',
    'https://@example.test',
    'https://example.test/a/..',
    'https://example.test?',
    'https://example.test#',
    'https://example.test/path',
    'https://example.test\\other',
  ])
    await assert.rejects(previewTeamShare(local.root, 'change', { ...local.input, origin }));
  await assert.rejects(
    previewTeamShare(local.root, 'change', { ...local.input, allowLoopback: false }),
    /requires HTTPS/,
  );
  const input = { ...local.input, origin: relay.origin };
  relay.controls.redirectMe = true;
  await assert.rejects(previewTeamShare(local.root, 'change', input), /could not be established/);
  assert.equal(
    relay.calls.some((call) => call.path === '/should-not-receive-credentials'),
    false,
  );
  relay.controls.redirectMe = false;
  relay.controls.oversizedMe = true;
  await assert.rejects(previewTeamShare(local.root, 'change', input), /JSON limit/);
  relay.controls.oversizedMe = false;
  await chmod(local.credentialFile, 0o644);
  await assert.rejects(previewTeamShare(local.root, 'change', input), /private regular credential/);
  await chmod(local.credentialFile, 0o600);
  const alias = join(local.credentialDirectory, 'alias.json');
  await symlink(local.credentialFile, alias);
  await assert.rejects(
    previewTeamShare(local.root, 'change', { ...input, credentialFile: alias }),
    /Symlink/,
  );
  // Atomic write publication may leave its temporary hard link after a crash.
  await link(local.credentialFile, join(local.credentialDirectory, 'retained-write.tmp'));
  const allowed = await previewTeamShare(local.root, 'change', input);
  assert.equal(allowed.target.memberId, 'developer');
  const task = JSON.parse(await readFile(local.taskFile, 'utf8'));
  task.outcome = local.issued.credential;
  await json(local.taskFile, task);
  await assert.rejects(previewTeamShare(local.root, 'change', input), /credential material/);
  assert.equal(posts(relay), 0);
  await assert.rejects(readdir(join(local.root, '.clinx/team-shares')), { code: 'ENOENT' });
});

test('tasks without a verification plan share an empty acceptance list without inventing conditions', async (t) => {
  const local = await setup(t);
  const task = JSON.parse(await readFile(local.taskFile, 'utf8'));
  delete task.claims;
  delete task.defaultClaim;
  delete task.obligations;
  task.mode = 'design';
  await json(local.taskFile, task);
  const preview = await previewTeamShare(local.root, 'change', local.input);
  assert.deepEqual(preview.payload.requirement.acceptance, []);
  const result = await shareTeamRequirement(local.root, 'change', local.input, preview.digest);
  assert.equal(result.state, 'confirmed');
  assert.deepEqual(
    (await getTeamRequirement(local.store, local.issued.credential, 'change')).requirement
      .acceptance,
    [],
  );
});

test('a near-limit escaped payload retains readable local metadata and recovers without another POST', async (t) => {
  const local = await setup(t);
  const relay = await proxy(t, local.server.origin);
  const input = {
    ...local.input,
    origin: relay.origin,
    // Creation notes stay in the local request, outside the HTTP creation payload.
    reason: '说明'.repeat(2048),
  };
  const initial = await previewTeamShare(local.root, 'change', input);
  const payload = JSON.parse(JSON.stringify(initial.payload));
  payload.requirement.acceptance = [];
  const targetBytes = 1024 * 1024 - 8192;
  // Both current schemas accept these JSON-escaped code units. This exercises
  // encoded bytes, rather than assuming one character occupies one byte.
  for (let index = 0; index < 128; index++) {
    const prefix = 'Criterion ' + index + ': ';
    const overhead = prefix.length + 2 + (payload.requirement.acceptance.length ? 1 : 0);
    const remaining = targetBytes - Buffer.byteLength(JSON.stringify(payload)) - overhead;
    const count = Math.min(2048 - prefix.length, Math.floor(remaining / 6));
    if (count < 1) break;
    payload.requirement.acceptance.push(prefix + '\ud800'.repeat(count));
  }
  const task = JSON.parse(await readFile(local.taskFile, 'utf8'));
  const original = task.obligations[0];
  task.obligations = payload.requirement.acceptance.map((description, index) => ({
    ...original,
    id: 'encoded-' + index,
    description,
  }));
  await json(local.taskFile, task);
  // readTask and preview both validate the ordinary task/team schemas.
  const validated = await readTask(await openWorkspace(local.root), 'change');
  assert.equal(validated.task.obligations.length, task.obligations.length);
  const preview = await previewTeamShare(local.root, 'change', input);
  const payloadBytes = Buffer.byteLength(JSON.stringify(preview.payload));
  assert.ok(payloadBytes <= targetBytes);
  assert.ok(payloadBytes > 1024 * 1024 - 9000);
  const result = await shareTeamRequirement(local.root, 'change', input, preview.digest);
  assert.equal(result.state, 'confirmed', result.issue ?? undefined);
  const requestPath = join(
    local.root,
    '.clinx/team-shares/change',
    input.requestId,
    'request.json',
  );
  const bytes = await readFile(requestPath);
  assert.ok(bytes.length > 1024 * 1024, 'The durable wrapper must cross the former read limit.');
  assert.ok(bytes.length < 2 * 1024 * 1024);
  const retained = JSON.parse(bytes.toString('utf8'));
  assert.equal(retained.note, input.reason);
  assert.equal(retained.inputDigest, result.receipt.inputDigest);
  assert.equal(posts(relay), 1);
  const status = await inspectTeamShare(local.root, 'change', input);
  assert.equal(status.state, 'confirmed', status.issue ?? undefined);
  assert.deepEqual(status.receipt, result.receipt);
  const again = await shareTeamRequirement(local.root, 'change', input, preview.digest);
  assert.equal(again.state, 'confirmed');
  assert.equal(posts(relay), 1);
});

test('schema-valid encoded content above the HTTP limit is rejected before reservation or POST', async (t) => {
  const local = await setup(t);
  const relay = await proxy(t, local.server.origin);
  const input = { ...local.input, origin: relay.origin };
  const task = JSON.parse(await readFile(local.taskFile, 'utf8'));
  const original = task.obligations[0];
  task.obligations = Array.from({ length: 128 }, (_, index) => {
    const prefix = 'Criterion ' + index + ': ';
    return {
      ...original,
      id: 'large-' + index,
      description: prefix + '\ud800'.repeat(2048 - prefix.length),
    };
  });
  await json(local.taskFile, task);
  const validated = await readTask(await openWorkspace(local.root), 'change');
  assert.equal(validated.task.obligations.length, 128);
  // The 1 MiB HTTP budget is reached before the 2 MiB local-record budget for
  // valid public inputs. Do not bypass schema checks to manufacture another path.
  await assert.rejects(
    previewTeamShare(local.root, 'change', input),
    /exceeds the team request limit/,
  );
  await assert.rejects(
    shareTeamRequirement(local.root, 'change', input, '0'.repeat(64)),
    /exceeds the team request limit/,
  );
  assert.equal(posts(relay), 0);
  await assert.rejects(readdir(join(local.root, '.clinx/team-shares')), { code: 'ENOENT' });
  assert.equal((await listTeamRequirements(local.store, local.issued.credential)).items.length, 0);
});

test('the real CLI previews, publishes and queries a share while its HTTP service remains live', async (t) => {
  const local = await setup(t);
  const inputFile = join(local.root, 'share-input.json');
  await json(inputFile, local.input);
  const preview = await cli(local.root, 'team', 'share', 'change', '--file', inputFile);
  assert.equal(preview.status, 0, preview.error);
  assert.ok(preview.data.digest);
  assert.equal((await listTeamRequirements(local.store, local.issued.credential)).items.length, 0);
  const missingDigest = await cli(
    local.root,
    'team',
    'share',
    'change',
    '--file',
    inputFile,
    '--apply',
  );
  assert.notEqual(missingDigest.status, 0);
  const published = await cli(
    local.root,
    'team',
    'share',
    'change',
    '--file',
    inputFile,
    '--apply',
    '--digest',
    preview.data.digest,
  );
  assert.equal(published.status, 0, published.error);
  assert.equal(published.data.state, 'confirmed');
  await put(local.taskFile, '{damaged after publication');
  const status = await cli(local.root, 'team', 'share-status', 'change', '--file', inputFile);
  assert.equal(status.status, 0, status.error);
  assert.equal(status.data.state, 'confirmed');
  assert.equal(
    JSON.stringify([preview, published, status]).includes(local.issued.credential),
    false,
  );
});
