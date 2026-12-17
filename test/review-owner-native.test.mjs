import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { fixture, contract, json } from './helpers.mjs';
import { createReviewOwner } from '../dist/review-owner.js';
import { startReview } from '../dist/review.js';
import { inspectHostTurn } from '../dist/review-host-turns.js';

const session = '12345678-1234-4234-8234-123456789abc';
const turn = 'owner-fixture-turn';

async function native(root, mode = 'normal') {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'co-native-')));
  const socket = join(directory, 's');
  const server = createServer();
  const sockets = new Set();
  const wss = new WebSocketServer({ server });
  const calls = [];
  const state = { current: undefined, starts: 0, connections: 0 };
  const cwd = await realpath(root);
  const send = (ws, value) => ws.send(JSON.stringify(value));
  wss.on('connection', (ws) => {
    sockets.add(ws);
    state.connections++;
    ws.on('close', () => sockets.delete(ws));
    ws.on('message', (bytes) => {
      const message = JSON.parse(bytes.toString());
      calls.push(message);
      const thread = { id: session, cwd, status: { type: 'idle' }, canAcceptDirectInput: null };
      if (message.method === 'initialize') send(ws, { id: message.id, result: {} });
      else if (message.method === 'thread/read') send(ws, { id: message.id, result: { thread } });
      else if (message.method === 'thread/resume')
        send(ws, {
          id: message.id,
          result: {
            thread,
            cwd,
            model: 'owner-fixture-model',
            modelProvider: 'fixture',
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            sandbox: { type: 'workspaceWrite' },
          },
        });
      else if (message.method === 'turn/start') {
        state.starts++;
        state.current = ws;
        if (mode === 'lost') ws.terminate();
        else send(ws, { id: message.id, result: { turn: { id: turn, status: 'inProgress' } } });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  await chmod(socket, 0o600);
  return {
    socket,
    calls,
    state,
    send: (value) => send(state.current, value),
    async close() {
      for (const ws of sockets) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

const token = (interface_) =>
  new URLSearchParams(new URL(interface_.url).hash.slice(1)).get('token');

async function call(interface_, path, value, overrides = {}) {
  const headers = {
    Authorization: 'Bearer ' + token(interface_),
    Origin: interface_.origin,
    'Content-Type': 'application/json',
    ...overrides,
  };
  for (const [key, value] of Object.entries(headers)) if (value === null) delete headers[key];
  const response = await fetch(interface_.origin + path, {
    method: value === undefined ? 'GET' : 'POST',
    headers,
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
}

async function waitFor(read) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Native owner fixture did not reach the expected state');
}

const approval = () => ({
  id: 'owner-approval',
  method: 'item/commandExecution/requestApproval',
  params: {
    threadId: session,
    turnId: turn,
    itemId: 'owner-command',
    command: 'fixture-tool inspect --literal "<fixture>"',
    cwd: '/synthetic-owner-fixture',
    reason: 'Original fixture reason must remain readable.',
    proposedExecpolicyAmendment: ['fixture-tool', 'inspect'],
    additionalPermissions: { unknownFixturePermission: 'retain the original value' },
  },
});

async function setup(t, mode) {
  const root = await fixture();
  const host = await native(root, mode);
  const options = { allowHostTurns: true, codexSocket: host.socket };
  const owner = await createReviewOwner(root, 'change', options);
  const interfaces = [];
  t.after(async () => {
    try {
      await owner.stop();
    } finally {
      try {
        for (const interface_ of interfaces) await interface_.closeInterface();
      } finally {
        await host.close();
        await rm(root, { recursive: true, force: true });
      }
    }
  });
  const open = async (changes = {}, selectedRoot = root, task = 'change') => {
    const interface_ = await startReview(selectedRoot, task, { ...options, ...changes }, owner);
    interfaces.push(interface_);
    return interface_;
  };
  return { root, host, owner, options, open };
}

async function start(interface_) {
  const prepared = await call(interface_, '/api/host-turns/preview', { session });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.data));
  const started = await call(interface_, '/api/host-turns', prepared.data.input);
  assert.equal(started.status, 202, JSON.stringify(started.data));
  return { input: prepared.data.input, record: started.data };
}

async function pending(interface_, operation) {
  return waitFor(async () => {
    const result = await call(interface_, '/api/host-turns/' + operation);
    assert.equal(result.status, 200);
    return result.data.pending.length ? result.data : null;
  });
}

const replies = (host) =>
  host.calls.filter((message) => message.id === 'owner-approval' && 'result' in message);

test('a pending native approval survives closing one HTTP interface and is answered once through its replacement', async (t) => {
  const { root, host, owner, open } = await setup(t);
  const first = await open();
  assert.equal(first.owner, owner);
  const { input, record } = await start(first);
  assert.equal(record.state, 'submitted');
  host.send(approval());
  const before = await pending(first, input.id);
  assert.equal(before.connected, true);
  assert.deepEqual(before.pending[0].params, approval().params);
  const connection = host.state.current;
  const connections = host.state.connections;
  let ownerClosed = false;
  owner.closed.then(() => {
    ownerClosed = true;
  });
  await first.closeInterface();
  await first.closed;
  await assert.rejects(fetch(first.origin));
  assert.equal(ownerClosed, false);
  assert.equal(connection.readyState, 1);
  assert.equal(host.state.starts, 1);
  assert.equal(replies(host).length, 0);
  assert.equal(host.calls.filter((message) => message.method === 'turn/interrupt').length, 0);

  const second = await open({ locale: 'zh-CN', port: 0 });
  assert.equal(second.owner, owner);
  const after = await pending(second, input.id);
  assert.equal(after.connected, true);
  assert.equal(after.turn, turn);
  assert.deepEqual(after.request, before.request);
  assert.deepEqual(after.pending, before.pending);
  assert.equal(host.state.current, connection);
  assert.equal(host.state.connections, connections);
  const reply = { request: after.pending[0].key, turn, decision: 'accept' };
  assert.equal((await call(second, '/api/host-turns/' + input.id + '/reply', reply)).status, 200);
  await waitFor(() => replies(host).length === 1);
  assert.deepEqual(replies(host)[0].result, { decision: 'accept' });
  const repeated = await call(second, '/api/host-turns/' + input.id + '/reply', reply);
  assert.notEqual(repeated.status, 200);
  assert.equal(replies(host).length, 1);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const completed = await waitFor(async () => {
    const result = await call(second, '/api/host-turns/' + input.id);
    return result.status === 200 && result.data.state === 'completed' ? result.data : null;
  });
  assert.equal(completed.connected, false);
  assert.deepEqual(completed.pending, []);
  const archived = await inspectHostTurn(root, 'change', input.id);
  assert.equal(archived.state, 'completed');
  assert.equal(archived.approvalHistory.entries[0].reply.state, 'send-attempted');
  assert.equal(archived.approvalHistory.entries[0].hostApplied, 'unknown');
  assert.equal(host.state.starts, 1);
});

test('an unknown native start stays unknown across HTTP replacement and exact recovery cannot replay it', async (t) => {
  const { host, open } = await setup(t, 'lost');
  const first = await open();
  const { input, record } = await start(first);
  assert.equal(record.state, 'unknown');
  assert.equal(host.state.starts, 1);
  const calls = host.calls.length;
  await first.closeInterface();
  const second = await open();
  const recovered = await call(second, '/api/host-turns/' + input.id);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.state, 'unknown');
  assert.equal(recovered.data.connected, false);
  assert.deepEqual(recovered.data.pending, []);
  assert.deepEqual(recovered.data.request.input, input);
  const repeated = await call(second, '/api/host-turns', input);
  assert.equal(repeated.status, 202);
  assert.equal(repeated.data.state, 'unknown');
  assert.equal(host.calls.length, calls);
  assert.equal(host.state.starts, 1);
});

test('a replacement interface cannot change the owner root, task or capabilities or stop the original native operation', async (t) => {
  const { root, host, open } = await setup(t);
  const first = await open();
  const { input } = await start(first);
  host.send(approval());
  const before = await pending(first, input.id);
  const otherRoot = await fixture();
  t.after(() => rm(otherRoot, { recursive: true, force: true }));
  await json(join(root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  await assert.rejects(open({}, otherRoot));
  await assert.rejects(open({}, root, 'other'));
  for (const capability of [
    'allowHostCreate',
    'allowHostRead',
    'allowHostSetup',
    'allowLocalHostStart',
    'allowChecks',
    'allowTaskWrites',
    'allowFeedback',
    'allowAttachments',
  ])
    await assert.rejects(open({ [capability]: true }), undefined, capability);
  const second = await open({ locale: 'zh-CN' });
  for (const interface_ of [first, second]) {
    const current = await pending(interface_, input.id);
    assert.equal(current.connected, true);
    assert.deepEqual(current.pending, before.pending);
    assert.equal((await call(interface_, '/api/host-session-creations', {})).status, 403);
    assert.equal((await call(interface_, '/api/executions', {})).status, 403);
    assert.equal((await call(interface_, '/api/feedback', {})).status, 403);
  }
  assert.equal(host.state.starts, 1);
  assert.equal(replies(host).length, 0);
  assert.equal(host.state.current.readyState, 1);
});

test('interfaces sharing an operation owner retain separate tokens and same-origin approval checks', async (t) => {
  const { host, open } = await setup(t);
  const first = await open();
  const { input } = await start(first);
  host.send(approval());
  const waiting = await pending(first, input.id);
  const second = await open();
  assert.notEqual(token(second), token(first));
  assert.notEqual(second.origin, first.origin);
  const path = '/api/host-turns/' + input.id;
  const reply = { request: waiting.pending[0].key, turn, decision: 'accept' };
  const calls = host.calls.length;
  for (const [interface_, foreign] of [
    [second, first],
    [first, second],
  ]) {
    for (const value of ['', 'Bearer ' + token(foreign)]) {
      const refused = await call(interface_, path, undefined, { Authorization: value });
      assert.equal(refused.status, 401);
      assert.equal(JSON.stringify(refused.data).includes(approval().params.command), false);
      assert.equal(
        (await call(interface_, path + '/reply', reply, { Authorization: value })).status,
        401,
      );
    }
    for (const origin of [null, foreign.origin, 'https://unrelated.invalid'])
      assert.equal(
        (await call(interface_, path + '/reply', reply, { Origin: origin })).status,
        403,
      );
  }
  assert.equal(host.calls.length, calls);
  assert.equal(replies(host).length, 0);
  await first.closeInterface();
  assert.deepEqual((await pending(second, input.id)).pending, waiting.pending);
  assert.equal((await call(second, path + '/reply', reply)).status, 200);
  await waitFor(() => replies(host).length === 1);
  assert.equal(host.state.starts, 1);
});

test('an occupied replacement HTTP port does not close the owner or its pending native approval', async (t) => {
  const { host, open } = await setup(t);
  const first = await open();
  const { input } = await start(first);
  host.send(approval());
  const before = await pending(first, input.id);
  const connection = host.state.current;
  const connections = host.state.connections;
  await assert.rejects(open({ port: Number(new URL(first.origin).port) }), /EADDRINUSE/);
  assert.deepEqual((await pending(first, input.id)).pending, before.pending);
  assert.equal(connection.readyState, 1);
  const second = await open();
  const after = await pending(second, input.id);
  assert.equal(after.connected, true);
  assert.deepEqual(after.pending, before.pending);
  assert.equal(host.state.current, connection);
  assert.equal(host.state.connections, connections);
  assert.equal(host.state.starts, 1);
  assert.equal(replies(host).length, 0);
});

test('HTTP interface reopening is authenticated and idempotent while its native approval remains owned until final stop', async (t) => {
  const { root, host, owner, open } = await setup(t);
  const first = await open();
  const { input } = await start(first);
  host.send(approval());
  const waiting = await pending(first, input.id);
  const calls = host.calls.length;
  const connection = host.state.current;
  const connections = host.state.connections;
  const path = '/api/interface/reopen';
  const request = { id: randomUUID() };
  for (const origin of [null, 'https://unrelated.invalid'])
    assert.equal((await call(first, path, request, { Origin: origin })).status, 403);
  assert.equal((await call(first, path, request, { Authorization: '' })).status, 401);
  for (const invalid of [
    {},
    { id: 'invalid' },
    { ...request, allowHostCreate: true },
    { ...request, taskId: 'other' },
    { ...request, url: 'https://unrelated.invalid' },
  ])
    assert.equal((await call(first, path, invalid)).status, 400);
  assert.equal(host.calls.length, calls);

  const [opened, repeated] = await Promise.all([
    call(first, path, request),
    call(first, path, request),
  ]);
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.equal(repeated.status, 200, JSON.stringify(repeated.data));
  assert.deepEqual(repeated.data, opened.data);
  assert.equal(opened.data.id, request.id);
  assert.equal(opened.data.taskId, 'change');
  const address = new URL(opened.data.url);
  assert.equal(address.hostname, '127.0.0.1');
  assert.equal(address.pathname, '/');
  assert.equal(address.search, '');
  assert.match(address.hash, /^#token=[a-f0-9]{64}$/);
  const second = { url: opened.data.url, origin: address.origin };
  assert.notEqual(token(second), token(first));
  assert.notEqual(second.origin, first.origin);
  assert.equal(
    (
      await call(second, '/api/host-turns/' + input.id, undefined, {
        Authorization: 'Bearer ' + token(first),
      })
    ).status,
    401,
  );
  await first.closeInterface();
  await first.closed;
  await assert.rejects(fetch(first.origin));
  const current = await pending(second, input.id);
  assert.equal(current.connected, true);
  assert.deepEqual(current.pending, waiting.pending);
  assert.deepEqual(current.request, waiting.request);
  assert.equal((await call(second, '/api/host-session-creations', {})).status, 403);
  assert.equal((await call(second, '/api/executions', {})).status, 403);
  const recovered = await call(second, path, request);
  assert.equal(recovered.status, 200);
  assert.deepEqual(recovered.data, opened.data);

  const another = await call(second, path, { id: randomUUID() });
  assert.equal(another.status, 200, JSON.stringify(another.data));
  assert.equal(another.data.taskId, 'change');
  assert.notEqual(another.data.url, opened.data.url);
  const third = { url: another.data.url, origin: new URL(another.data.url).origin };
  assert.deepEqual((await pending(third, input.id)).pending, waiting.pending);
  assert.equal(host.state.current, connection);
  assert.equal(connection.readyState, 1);
  assert.equal(host.state.connections, connections);
  assert.equal(
    host.calls.length,
    calls,
    'reopening never initializes, resumes or starts native work',
  );
  assert.equal(host.state.starts, 1);
  assert.equal(replies(host).length, 0);

  await owner.stop();
  await owner.closed;
  await assert.rejects(fetch(second.origin));
  await assert.rejects(fetch(third.origin));
  await waitFor(() => connection.readyState === 3);
  const archived = await inspectHostTurn(root, 'change', input.id);
  assert.equal(archived.state, 'unknown');
  assert.equal(archived.approvalHistory.entries[0].reply.state, 'not-recorded');
  assert.equal(host.state.starts, 1);
  assert.equal(replies(host).length, 0);
  assert.equal(host.calls.filter((message) => message.method === 'turn/interrupt').length, 0);
});

test('the HTTP interface opening limit preserves its exact error contract and all previously opened entries', async (t) => {
  const root = await fixture();
  const first = await startReview(root, 'change');
  t.after(async () => {
    try {
      await first.owner.stop();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  const path = '/api/interface/reopen';
  const entries = [];
  for (let index = 0; index < 8; index++) {
    const input = { id: randomUUID() };
    const opened = await call(first, path, input);
    assert.equal(opened.status, 200, JSON.stringify(opened.data));
    assert.equal(opened.data.id, input.id);
    assert.equal(opened.data.taskId, 'change');
    entries.push(opened.data);
  }
  assert.equal(new Set(entries.map((entry) => entry.url)).size, 8);
  const refused = await call(first, path, { id: randomUUID() });
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.data, {
    code: 'INTERFACE_OPEN_LIMIT',
    error: 'Interface opening limit reached; use an existing workbench entry',
    hint: 'Continue using an existing workbench entry.',
  });
  for (const entry of entries) {
    const retained = await call(first, path, { id: entry.id });
    assert.equal(retained.status, 200);
    assert.deepEqual(retained.data, entry);
    const interface_ = { url: entry.url, origin: new URL(entry.url).origin };
    const native = await call(interface_, '/api/host-turns');
    assert.equal(native.status, 200);
    assert.equal(native.data.enabled, false);
    assert.equal(native.data.allowCreate, false);
  }
  await first.owner.stop();
  await first.owner.closed;
  await first.closed;
  await assert.rejects(fetch(first.origin));
  for (const entry of entries) await assert.rejects(fetch(new URL(entry.url).origin));
});
