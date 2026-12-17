import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm, symlink, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { reviewHostConnection } from '../dist/review-host-connection.js';
import { startReview } from '../dist/review.js';
import { fixture, put } from './helpers.mjs';

async function native(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-connect-')));
  const socket = join(root, 'host.sock'),
    server = createServer(),
    wss = new WebSocketServer({ server });
  const calls = [],
    clients = new Set();
  const state = {
    reject: false,
    pause: false,
    release: undefined,
    account: { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
    accountError: null,
    silentAccount: false,
    onAccountRead: undefined,
  };
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (bytes) => {
      const message = JSON.parse(bytes.toString());
      calls.push(message);
      if (message.method === 'initialize') {
        const reply = () =>
          ws.send(
            JSON.stringify(
              state.reject
                ? { id: message.id, error: { code: -1, message: 'Fixture rejection' } }
                : { id: message.id, result: {} },
            ),
          );
        if (state.pause) state.release = reply;
        else reply();
      } else if (message.method === 'account/read') {
        state.onAccountRead?.();
        if (!state.silentAccount)
          ws.send(
            JSON.stringify(
              state.accountError
                ? { id: message.id, error: state.accountError }
                : { id: message.id, result: state.account },
            ),
          );
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  return { socket, calls, state };
}
async function waitFor(fn) {
  for (let n = 0; n < 100; n++) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Fixture did not reach expected state');
}
const input = (host, extra = {}) => ({
  id: randomUUID(),
  socket: host.socket,
  allowCreate: false,
  ...extra,
});

test('connection status reports current executable discovery independently of startup permission without executing it', async (t) => {
  const root = await fixture();
  const executable = join(root, 'installed-bin', 'codex');
  await put(executable, '#!/bin/sh\nexit 99\n');
  await chmod(executable, 0o700);
  const previous = process.env.PATH;
  process.env.PATH = join(root, 'installed-bin');
  t.after(() => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  });
  let starts = 0;
  const manager = await reviewHostConnection(root, {
    allowLocalStart: true,
    startLocalHost: async () => {
      starts++;
      throw Error('Status must not launch a host');
    },
  });
  t.after(() => manager.stop());
  const initial = manager.status();
  assert.equal(initial.allowLocalStart, true);
  assert.deepEqual(initial.localInstallation, {
    state: 'found',
    source: 'path',
    executable: await realpath(executable),
  });
  assert.equal(initial.enabled, false);
  assert.equal(initial.authentication.state, 'unknown');
  await chmod(executable, 0o600);
  assert.equal(manager.status().localInstallation.state, 'not-found');
  assert.equal(manager.status().allowLocalStart, true);
  assert.deepEqual(manager.status().localAttempts, []);
  await chmod(executable, 0o700);
  assert.equal(manager.status().localInstallation.state, 'found');
  assert.equal(starts, 0);
});

test('visual connection checks one explicit endpoint and enables work without creating a session, turn or project file', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.turns.stop());
  assert.equal(manager.status().enabled, false);
  assert.equal(host.calls.length, 0);
  assert.deepEqual(manager.status().authentication, { state: 'unknown', checkedAt: null });
  const request = input(host, { allowCreate: true }),
    result = await manager.connect(request);
  assert.equal(result.enabled, true);
  assert.equal(result.allowCreate, true);
  assert.equal(result.endpoint, host.socket);
  assert.equal(result.attempt.state, 'checked');
  assert.ok(result.attempt.finishedAt);
  assert.equal(result.authentication.state, 'configured');
  assert.ok(result.authentication.checkedAt);
  assert.deepEqual(
    host.calls.filter((call) => call.method === 'account/read').map((call) => call.params),
    [{ refreshToken: false }],
  );
  assert.equal(host.calls.filter((c) => c.method === 'initialize').length, 1);
  assert.ok(
    host.calls.every((c) => ['initialize', 'initialized', 'account/read'].includes(c.method)),
  );
  await assert.rejects(access(join(root, '.clinx')));
  const repeated = await manager.connect(request);
  assert.equal(repeated.attempt.finishedAt, result.attempt.finishedAt);
  assert.deepEqual(repeated.authentication, result.authentication);
  assert.equal(host.calls.filter((call) => call.method === 'account/read').length, 1);
  assert.equal(host.calls.filter((c) => c.method === 'initialize').length, 1);
  await assert.rejects(manager.connect({ ...request, allowCreate: false }), /different input/);
});

test('authentication observations retain only state and time, without changing endpoint permissions', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.stop());
  host.state.account = {
    account: { type: 'chatgpt', email: 'private-account@example.test', planType: 'private-plan' },
    requiresOpenaiAuth: true,
    token: 'private-token',
    workspaceRouting: { chatgptAccountId: 'private-workspace' },
  };
  const initial = await manager.connect(input(host));
  assert.equal(initial.authentication.state, 'configured');
  assert.deepEqual(Object.keys(initial.authentication).sort(), ['checkedAt', 'state']);
  assert.ok(!JSON.stringify(initial).includes('private-'));
  const bridge = manager.turns,
    checkedAt = initial.authentication.checkedAt,
    callCount = host.calls.length;
  host.state.account = { account: null, requiresOpenaiAuth: true };
  const snapshot = manager.status();
  snapshot.authentication.state = 'required';
  assert.equal(manager.status().authentication.state, 'configured');
  assert.equal(manager.status().authentication.checkedAt, checkedAt);
  assert.equal(host.calls.length, callCount);
  const required = await manager.connect(input(host));
  assert.equal(required.authentication.state, 'required');
  assert.equal(required.attempt.state, 'checked');
  assert.equal(required.enabled, true);
  assert.equal(required.allowCreate, false);
  assert.equal(manager.turns, bridge);
  host.state.account = { account: null, requiresOpenaiAuth: false };
  const custom = await manager.connect(input(host));
  assert.equal(custom.authentication.state, 'not-required');
  assert.equal(custom.endpoint, host.socket);
  assert.equal(custom.allowCreate, false);
  assert.equal(manager.turns, bridge);
  assert.equal(host.calls.filter((call) => call.method === 'account/read').length, 3);
  assert.ok(
    host.calls.every((call) => ['initialize', 'initialized', 'account/read'].includes(call.method)),
  );
});

test('unsupported, rejected and malformed account reads preserve the checked connection with unknown authentication', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.stop());
  await manager.connect(input(host));
  const bridge = manager.turns;
  const cases = [
    { error: { code: -32601, message: 'private-unsupported-details' } },
    { error: { code: -32603, message: 'private-auth-failure' } },
    { result: null },
    { result: [] },
    { result: { account: null, requiresOpenaiAuth: 'false' } },
    { result: { requiresOpenaiAuth: true } },
    { result: { account: 'private-credential', requiresOpenaiAuth: true } },
    { result: { account: {}, requiresOpenaiAuth: true } },
  ];
  for (const scenario of cases) {
    host.state.accountError = scenario.error ?? null;
    host.state.account = scenario.result ?? null;
    const result = await manager.connect(input(host));
    assert.equal(result.authentication.state, 'unknown');
    assert.ok(result.authentication.checkedAt);
    assert.equal(result.attempt.state, 'checked');
    assert.equal(result.attempt.issue, null);
    assert.equal(result.enabled, true);
    assert.equal(result.endpoint, host.socket);
    assert.equal(result.allowCreate, false);
    assert.equal(manager.turns, bridge);
    assert.ok(!JSON.stringify(result).includes('private-'));
  }
});

test('account-read timeout is bounded and cannot retry, erase the binding or make authentication ready', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.stop());
  host.state.silentAccount = true;
  const observed = new Promise((resolve) => {
    host.state.onAccountRead = resolve;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const request = input(host),
      pending = manager.connect(request);
    await observed;
    assert.equal(manager.status().attempt.state, 'checking');
    t.mock.timers.tick(15000);
    const result = await pending;
    assert.equal(result.authentication.state, 'unknown');
    assert.ok(result.authentication.checkedAt);
    assert.equal(result.attempt.state, 'checked');
    assert.equal(result.enabled, true);
    assert.equal(result.endpoint, host.socket);
    assert.equal(result.allowCreate, false);
    assert.equal(host.calls.filter((call) => call.method === 'account/read').length, 1);
    const repeated = await manager.connect(request);
    assert.deepEqual(repeated.authentication, result.authentication);
    assert.equal(host.calls.filter((call) => call.method === 'account/read').length, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test('unknown authentication after local startup retains the owned process and explicit create permission', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host),
    manager = await reviewHostConnection(root, {
      allowLocalStart: true,
      startLocalHost: local.startLocalHost,
    });
  t.after(() => manager.stop());
  host.state.accountError = { code: -32601, message: 'Account observation is unavailable' };
  const request = { id: randomUUID() },
    result = await manager.startLocal(request);
  assert.equal(result.localAttempt.state, 'connected');
  assert.equal(result.authentication.state, 'unknown');
  assert.ok(result.authentication.checkedAt);
  assert.equal(result.enabled, true);
  assert.equal(result.allowCreate, true);
  assert.equal(manager.ownsLocalHost, true);
  assert.equal(local.state.stops, 0);
  assert.equal((await manager.startLocal(request)).localAttempt.state, 'connected');
  assert.equal(local.state.starts, 1);
  assert.equal(host.calls.filter((call) => call.method === 'account/read').length, 1);
});

test('connection failures leave setup available and cannot enable work or silently bind another endpoint', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.turns.stop());
  host.state.reject = true;
  const failed = await manager.connect(input(host));
  assert.equal(failed.attempt.state, 'failed');
  assert.equal(failed.enabled, false);
  host.state.reject = false;
  const ready = await manager.connect(input(host));
  assert.equal(ready.enabled, true);
  const other = await native(t);
  await assert.rejects(manager.connect(input(other)), /Restart/);
  assert.equal(other.calls.length, 0);
  await assert.rejects(manager.connect(input(host, { allowCreate: true })), /Restart/);
  assert.equal(manager.status().endpoint, host.socket);
  assert.equal(manager.allowCreate, false);
});

test('disabled setup and invalid paths never connect, and an existing binding cannot be replaced after inode change', async (t) => {
  const root = await fixture(),
    host = await native(t),
    disabled = await reviewHostConnection(root);
  await assert.rejects(disabled.connect(input(host)), /disabled/);
  assert.equal(host.calls.length, 0);
  const manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.turns.stop());
  const regular = join(root, 'regular');
  await put(regular, 'not a socket');
  const link = join(root, 'socket-link');
  await symlink(host.socket, link);
  for (const socket of ['relative.sock', regular, link, 'https://example.test/endpoint']) {
    const result = await manager.connect(input(host, { socket }));
    assert.equal(result.attempt.state, 'failed');
    assert.equal(result.enabled, false);
  }
  assert.equal(host.calls.length, 0);
  await chmod(host.socket, 0o660);
  assert.equal((await manager.connect(input(host))).enabled, false);
  await chmod(host.socket, 0o600);
  await manager.connect(input(host));
  const original = manager.turns;
  await rm(host.socket);
  await put(host.socket, 'replacement');
  const failure = await manager.connect(input(host));
  assert.equal(failure.attempt.state, 'failed');
  assert.equal(failure.enabled, true);
  assert.equal(manager.turns, original);
  assert.equal(manager.status().endpoint, host.socket);
});

test('a pending connection has readable identity; duplicate and competing requests do not create extra connections', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.turns.stop());
  host.state.pause = true;
  const request = input(host),
    pending = manager.connect(request);
  await waitFor(() => host.state.release);
  assert.equal(manager.status().attempt.input.id, request.id);
  assert.equal(manager.status().attempt.state, 'checking');
  assert.equal((await manager.connect(request)).attempt.state, 'checking');
  await assert.rejects(manager.connect(input(host)), /in progress/);
  host.state.release();
  assert.equal((await pending).attempt.state, 'checked');
  assert.equal(host.calls.filter((c) => c.method === 'initialize').length, 1);
});

test('configured endpoints allow explicit diagnostics without enabling new setup or changing the bridge', async (t) => {
  const root = await fixture(),
    host = await native(t),
    manager = await reviewHostConnection(root, { socket: host.socket, allowCreate: true });
  t.after(() => manager.turns.stop());
  const bridge = manager.turns;
  assert.equal(manager.status().allowSetup, false);
  assert.equal(manager.status().attempt, null);
  const checked = await manager.connect(input(host, { allowCreate: true }));
  assert.equal(checked.attempt.state, 'checked');
  assert.equal(manager.turns, bridge);
  host.state.reject = true;
  const failed = await manager.connect(input(host, { allowCreate: true }));
  assert.equal(failed.enabled, true);
  assert.equal(failed.attempt.state, 'failed');
  assert.equal(manager.turns, bridge);
});

test('HTTP work information carries the same read-only Codex discovery as connection setup', async (t) => {
  const root = await fixture();
  const executable = join(root, 'installed-bin', 'codex');
  await put(executable, '#!/bin/sh\nexit 99\n');
  await chmod(executable, 0o700);
  const previous = process.env.PATH;
  process.env.PATH = join(root, 'installed-bin');
  t.after(() => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  });
  const server = await startReview(root, undefined, {
    allowHostSetup: true,
    allowLocalHostStart: true,
  });
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  for (const [mode, expected] of [
    [0o700, 'found'],
    [0o600, 'not-found'],
  ]) {
    await chmod(executable, mode);
    const connectionResponse = await fetch(server.origin + '/api/host-connection', { headers });
    const workResponse = await fetch(server.origin + '/tasks/change/api/host-turns', { headers });
    assert.equal(connectionResponse.status, 200);
    assert.equal(workResponse.status, 200);
    const connection = await connectionResponse.json();
    const work = await workResponse.json();
    assert.equal(connection.localInstallation.state, expected);
    assert.deepEqual(work.connection.localInstallation, connection.localInstallation);
    assert.equal(work.connection.allowLocalStart, true);
    assert.equal(work.enabled, false);
    assert.equal(work.connection.endpoint, null);
    assert.equal(work.connection.localAttempt, null);
    assert.deepEqual(work.connection.localAttempts, []);
    assert.equal(work.connection.attempt, null);
    assert.equal(work.connection.localProcess, null);
  }
});

test('HTTP setup is opt-in and origin-bound, while the work URL keeps the task view before and after connection', async (t) => {
  const root = await fixture(),
    host = await native(t);
  for (const enabled of [false, true]) {
    const server = await startReview(root, undefined, { allowHostSetup: enabled });
    t.after(() => server.stop());
    const headers = {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
      'Content-Type': 'application/json',
      Origin: server.origin,
    };
    const call = (extra = {}) =>
      fetch(server.origin + '/api/host-connection', {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify(input(host)),
      });
    assert.equal((await call({ Authorization: '' })).status, 401);
    assert.equal((await call({ Origin: 'http://other.test' })).status, 403);
    assert.equal((await fetch(server.origin + '/api/host-connection')).status, 401);
    const shell = await fetch(server.origin + '/tasks/change/connections'),
      html = await shell.text();
    assert.equal(shell.status, 200);
    assert.ok(!html.includes(root));
    assert.ok(!html.includes(host.socket));
    assert.ok(!html.includes('Fixture change'));
    for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      const hash = createHash('sha256').update(script).digest('base64');
      assert.ok(shell.headers.get('content-security-policy').includes(`'sha256-${hash}'`));
    }
    assert.match(
      await (await fetch(server.origin + '/tasks/change/work')).text(),
      /id="host-task-title"/,
    );
    const result = await call();
    assert.equal(result.status, enabled ? 200 : 403);
    if (enabled) {
      assert.equal((await result.json()).attempt.state, 'checked');
      const callCount = host.calls.length;
      const connection = await (
        await fetch(server.origin + '/api/host-connection', { headers })
      ).json();
      assert.equal(connection.authentication.state, 'configured');
      assert.equal(host.calls.length, callCount);
      assert.match(
        await (await fetch(server.origin + '/tasks/change/work')).text(),
        /id="host-task-title"/,
      );
      const info = await (
        await fetch(server.origin + '/tasks/change/api/host-turns', { headers })
      ).json();
      assert.equal(info.enabled, true);
      assert.equal(info.allowCreate, false);
      assert.deepEqual(info.connection.localInstallation, connection.localInstallation);
      assert.deepEqual(info.connection.attempt, connection.attempt);
      assert.deepEqual(info.connection.localAttempts, connection.localAttempts);
      assert.equal(info.connection.endpoint, host.socket);
      const review = await (
        await fetch(server.origin + '/tasks/change/api/delivery', { headers })
      ).json();
      assert.equal(review.overview.capabilities.hostTurns, true);
    }
    await server.stop();
  }
  assert.ok(
    host.calls.every((c) => ['initialize', 'initialized', 'account/read'].includes(c.method)),
  );
});

function ownedHostFactory(host, options = {}) {
  const state = { starts: 0, stops: 0, running: true, release: null, failStop: false };
  const handle = {
    socket: host.socket,
    status: () => ({ state: state.running ? 'running' : 'stopped', issue: null }),
    stop: async () => {
      state.stops++;
      if (state.failStop) throw new Error('Fixture cannot confirm process exit');
      state.running = false;
    },
  };
  const startLocalHost = async () => {
    state.starts++;
    state.running = true;
    if (options.pause)
      await new Promise((resolve) => {
        state.release = resolve;
      });
    return handle;
  };
  return { state, handle, startLocalHost };
}

test('local startup is explicit, strict and separately opt-in, without reading or starting sessions', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host);
  const manager = await reviewHostConnection(root, {
    allowSetup: true,
    startLocalHost: local.startLocalHost,
  });
  t.after(() => manager.stop());
  assert.equal(manager.status().allowLocalStart, false);
  assert.equal(manager.status().localAttempt, null);
  assert.equal(local.state.starts, 0);
  await assert.rejects(manager.startLocal({ id: randomUUID() }), /disabled/);
  await assert.rejects(manager.startLocal({ id: 'bad' }));
  await assert.rejects(manager.startLocal({ id: randomUUID(), socket: host.socket }));
  assert.equal(local.state.starts, 0);
  assert.deepEqual(host.calls, []);
  await assert.rejects(access(join(root, '.clinx')));
});

test('local startup retains one request, rejects competing connections, and handshakes before enabling work', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host, { pause: true });
  const manager = await reviewHostConnection(root, {
    allowSetup: true,
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  t.after(() => manager.stop());
  const request = { id: randomUUID() },
    pending = manager.startLocal(request);
  await waitFor(() => local.state.release);
  const reading = manager.status();
  assert.equal(reading.enabled, false);
  assert.equal(reading.localAttempt.id, request.id);
  assert.equal(reading.localAttempt.state, 'starting');
  assert.equal(reading.localAttempt.finishedAt, null);
  assert.equal((await manager.startLocal(request)).localAttempt.state, 'starting');
  const competing = { id: randomUUID() },
    refused = await manager.startLocal(competing);
  assert.equal(refused.localAttempt.id, competing.id);
  assert.equal(refused.localAttempt.state, 'failed');
  assert.match(refused.localAttempt.issue, /in progress/);
  assert.equal(manager.status().localAttempt.id, request.id);
  assert.equal(manager.status().localAttempt.state, 'starting');
  assert.deepEqual(
    manager.status().localAttempts.find((attempt) => attempt.id === competing.id),
    refused.localAttempt,
  );
  assert.equal(local.state.stops, 0);
  await assert.rejects(manager.connect(input(host)), /in progress/);
  assert.equal(local.state.starts, 1);
  assert.deepEqual(host.calls, []);
  local.state.release();
  const connected = await pending;
  assert.equal(connected.localAttempt.state, 'connected');
  assert.ok(connected.localAttempt.finishedAt);
  assert.equal(connected.enabled, true);
  assert.equal(connected.allowCreate, true);
  assert.equal(connected.endpoint, host.socket);
  assert.equal(connected.localProcess.state, 'running');
  assert.equal(manager.ownsLocalHost, true);
  assert.deepEqual((await manager.startLocal(competing)).localAttempt, refused.localAttempt);
  assert.equal(local.state.stops, 0);
  assert.equal(
    (await manager.startLocal(request)).localAttempt.finishedAt,
    connected.localAttempt.finishedAt,
  );
  assert.match(
    (await manager.startLocal({ id: randomUUID() })).localAttempt.issue,
    /already exists/,
  );
  assert.equal(local.state.starts, 1);
  assert.equal(host.calls.filter((call) => call.method === 'initialize').length, 1);
  assert.ok(
    host.calls.every((call) => ['initialize', 'initialized', 'account/read'].includes(call.method)),
  );
  assert.equal(connected.authentication.state, 'configured');
  assert.ok(connected.authentication.checkedAt);
  await assert.rejects(access(join(root, '.clinx')));
  await manager.stop();
  await manager.stop();
  assert.equal(local.state.stops, 1);
  assert.equal(manager.enabled, false);
  assert.equal(manager.allowCreate, false);
  assert.equal(manager.status().endpoint, host.socket);
  assert.equal(manager.status().localProcess.state, 'stopped');
  assert.equal((await manager.startLocal(request)).localAttempt.state, 'connected');
  assert.match((await manager.startLocal({ id: randomUUID() })).localAttempt.issue, /stopping/);
  assert.equal(local.state.starts, 1);
});

test('failed local handshakes release owned processes, retain failure identity, and require a distinct explicit retry', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host);
  const manager = await reviewHostConnection(root, {
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  t.after(() => manager.stop());
  host.state.reject = true;
  const request = { id: randomUUID() },
    failed = await manager.startLocal(request);
  assert.equal(failed.localAttempt.state, 'failed');
  assert.match(failed.localAttempt.issue, /rejected/);
  assert.equal(failed.enabled, false);
  assert.equal(failed.allowCreate, false);
  assert.equal(failed.endpoint, null);
  assert.equal(manager.ownsLocalHost, false);
  assert.equal(local.state.stops, 1);
  host.state.reject = false;
  assert.deepEqual((await manager.startLocal(request)).localAttempt, failed.localAttempt);
  assert.equal(local.state.starts, 1);
  const connected = await manager.startLocal({ id: randomUUID() });
  assert.equal(connected.localAttempt.state, 'connected');
  assert.equal(local.state.starts, 2);
  // A delayed response retry receives its original outcome, not the later one.
  assert.deepEqual((await manager.startLocal(request)).localAttempt, failed.localAttempt);
  const current = manager.status();
  assert.equal(current.localAttempt.state, 'connected');
  assert.deepEqual(
    current.localAttempts.find((attempt) => attempt.id === request.id),
    failed.localAttempt,
  );
  current.localAttempts[0].state = 'starting';
  current.localAttempt.issue = 'caller changed snapshot';
  assert.equal(manager.status().localAttempts[0].state, 'failed');
  assert.equal(manager.status().localAttempt.issue, null);
});

test('shutdown waits for an in-flight local launch, closes its owned handle, and never publishes the endpoint', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host, { pause: true });
  const manager = await reviewHostConnection(root, {
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  const pending = manager.startLocal({ id: randomUUID() });
  await waitFor(() => local.state.release);
  let stopped = false;
  const stopping = manager.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(stopped, false);
  assert.match((await manager.startLocal({ id: randomUUID() })).localAttempt.issue, /stopping/);
  local.state.release();
  const result = await pending;
  await stopping;
  assert.equal(result.localAttempt.state, 'failed');
  assert.match(result.localAttempt.issue, /stopped during/);
  assert.equal(result.enabled, false);
  assert.equal(result.endpoint, null);
  assert.equal(local.state.stops, 1);
  assert.deepEqual(host.calls, []);
});

test('shutdown during a handshake cannot bind local or external candidates', async (t) => {
  for (const mode of ['local', 'external']) {
    const root = await fixture(),
      host = await native(t),
      local = ownedHostFactory(host);
    host.state.pause = true;
    const manager = await reviewHostConnection(root, {
      allowSetup: true,
      allowLocalStart: true,
      startLocalHost: local.startLocalHost,
    });
    const pending =
      mode === 'local' ? manager.startLocal({ id: randomUUID() }) : manager.connect(input(host));
    await waitFor(() => host.state.release);
    const stopping = manager.stop();
    host.state.release();
    const result = await pending;
    await stopping;
    assert.equal(result.enabled, false);
    assert.equal(result.endpoint, null);
    assert.equal((mode === 'local' ? result.localAttempt : result.attempt).state, 'failed');
    assert.equal(local.state.stops, mode === 'local' ? 1 : 0);
    assert.ok(host.calls.every((call) => ['initialize', 'initialized'].includes(call.method)));
  }
});

test('existing or pending external connections cannot be replaced by a local process', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host);
  const configured = await reviewHostConnection(root, {
    socket: host.socket,
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  t.after(() => configured.stop());
  assert.match(
    (await configured.startLocal({ id: randomUUID() })).localAttempt.issue,
    /already exists/,
  );
  assert.equal(configured.ownsLocalHost, false);
  const manager = await reviewHostConnection(root, {
    allowSetup: true,
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  t.after(() => manager.stop());
  host.state.pause = true;
  const pending = manager.connect(input(host));
  await waitFor(() => host.state.release);
  assert.match((await manager.startLocal({ id: randomUUID() })).localAttempt.issue, /in progress/);
  host.state.release();
  await pending;
  assert.match(
    (await manager.startLocal({ id: randomUUID() })).localAttempt.issue,
    /already exists/,
  );
  assert.equal(local.state.starts, 0);
  await manager.stop();
  assert.equal(local.state.stops, 0);
});

test('a stopped owned process disables new work without erasing binding or automatically restarting', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host);
  const manager = await reviewHostConnection(root, {
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  t.after(() => manager.stop());
  await manager.startLocal({ id: randomUUID() });
  local.state.running = false;
  assert.equal(manager.status().enabled, false);
  assert.equal(manager.status().allowCreate, false);
  assert.equal(manager.enabled, false);
  assert.equal(manager.allowCreate, false);
  assert.equal(manager.status().localProcess.state, 'stopped');
  assert.equal(manager.status().endpoint, host.socket);
  assert.match(
    (await manager.startLocal({ id: randomUUID() })).localAttempt.issue,
    /already exists/,
  );
  assert.equal(local.state.starts, 1);
});

test('a failed startup cleanup retains ownership and cannot be hidden by a second process', async (t) => {
  const root = await fixture(),
    host = await native(t),
    local = ownedHostFactory(host);
  host.state.reject = true;
  local.state.failStop = true;
  const manager = await reviewHostConnection(root, {
    allowLocalStart: true,
    startLocalHost: local.startLocalHost,
  });
  const failed = await manager.startLocal({ id: randomUUID() });
  assert.equal(failed.localAttempt.state, 'failed');
  assert.match(failed.localAttempt.issue, /cleanup failed/);
  assert.equal(manager.ownsLocalHost, true);
  assert.equal(failed.enabled, false);
  assert.match(
    (await manager.startLocal({ id: randomUUID() })).localAttempt.issue,
    /already exists/,
  );
  local.state.failStop = false;
  await manager.stop();
  assert.equal(local.state.stops, 2);
  assert.equal(local.state.starts, 1);
});

test('startup failures never replay an old ID even after the retained attempt budget fills', async () => {
  const root = await fixture();
  let starts = 0;
  const manager = await reviewHostConnection(root, {
    allowLocalStart: true,
    startLocalHost: async () => {
      starts++;
      throw new Error('Fixture executable unavailable');
    },
  });
  const first = { id: randomUUID() };
  const failure = await manager.startLocal(first);
  assert.equal(failure.localAttempt.state, 'failed');
  for (let index = 1; index < 32; index++) await manager.startLocal({ id: randomUUID() });
  const cappedRequest = { id: randomUUID() };
  const capped = await manager.startLocal(cappedRequest);
  assert.equal(capped.localRefusal.id, cappedRequest.id);
  assert.equal(capped.localRefusal.state, 'not-started');
  assert.match(capped.localRefusal.issue, /limit reached/);
  const recovery = manager.status();
  assert.equal(recovery.localStartLimitReached, true);
  assert.equal(recovery.localAttempts.length, 32);
  assert.equal(
    recovery.localAttempts.some((attempt) => attempt.id === cappedRequest.id),
    false,
  );
  assert.deepEqual((await manager.startLocal(first)).localAttempt, failure.localAttempt);
  assert.equal(starts, 32);
  await manager.stop();
});
