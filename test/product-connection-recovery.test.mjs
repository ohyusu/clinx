import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { reviewHostConnection } from '../dist/review-host-connection.js';
import { fixture } from './helpers.mjs';

async function native(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cx-cr-')));
  const socket = join(directory, 'host.sock');
  const server = createServer(),
    wss = new WebSocketServer({ server });
  const calls = [],
    clients = new Set();
  let release,
    held = false;
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (bytes) => {
      const message = JSON.parse(bytes.toString());
      calls.push(message.method);
      const reply = () =>
        ws.send(
          JSON.stringify({
            id: message.id,
            result:
              message.method === 'account/read'
                ? { account: { type: 'apiKey' }, requiresOpenaiAuth: true }
                : {},
          }),
        );
      if (message.method === 'initialize' && held) release = reply;
      else if (['initialize', 'account/read'].includes(message.method)) reply();
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  t.after(async () => {
    clients.forEach((ws) => ws.terminate());
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return {
    socket,
    calls,
    hold: () => {
      held = true;
    },
    ready: () => !!release,
    release: () => {
      held = false;
      release?.();
    },
  };
}

test('connection outcomes survive later diagnostics and the lifetime limit without replay', async (t) => {
  const root = await fixture(),
    host = await native(t);
  const manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.stop());
  const make = () => ({
    id: randomUUID(),
    socket: host.socket,
    allowCreate: false,
    expectedInstanceId: manager.status().instanceId,
  });
  const first = make(),
    saved = await manager.connect(first);
  for (let index = 1; index < 32; index++) await manager.connect(make());
  const before = host.calls.length;
  assert.deepEqual((await manager.connect(first)).attempt, saved.attempt);
  assert.equal(host.calls.length, before, 'Re-reading an original ID never handshakes again');
  const next = make(),
    capped = await manager.connect(next);
  assert.equal(capped.connectionRefusal.id, next.id);
  assert.equal(capped.connectionRefusal.state, 'not-started');
  assert.equal(capped.connectionLimitReached, true);
  assert.equal(capped.connectionAttempts.length, 32);
  assert.deepEqual(capped.connectionAttempts[0], saved.attempt);
  capped.connectionAttempts[0].state = 'checking';
  assert.equal(manager.status().connectionAttempts[0].state, 'checked');
  assert.equal(host.calls.length, before);
  assert.ok(
    host.calls.every((method) => ['initialize', 'initialized', 'account/read'].includes(method)),
  );
});

test('a competing refusal remains recoverable without replacing the in-flight connection', async (t) => {
  const root = await fixture(),
    host = await native(t);
  const manager = await reviewHostConnection(root, { allowSetup: true });
  t.after(() => manager.stop());
  const make = () => ({
    id: randomUUID(),
    socket: host.socket,
    allowCreate: false,
    expectedInstanceId: manager.status().instanceId,
  });
  const first = make(),
    second = make();
  host.hold();
  const waiting = manager.connect(first);
  for (let index = 0; index < 100 && !host.ready(); index++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(host.ready());
  await assert.rejects(manager.connect(second), /in progress/);
  assert.equal(manager.status().attempt.input.id, first.id);
  assert.equal(
    manager.status().connectionAttempts.find((entry) => entry.input.id === second.id).state,
    'failed',
  );
  host.release();
  await waiting;
  const before = host.calls.length;
  assert.equal((await manager.connect(second)).attempt.state, 'failed');
  assert.equal(host.calls.length, before);
});

test('an original request cannot cross a connection owner restart', async (t) => {
  const root = await fixture(),
    host = await native(t);
  let starts = 0;
  const options = {
    allowSetup: true,
    allowLocalStart: true,
    startLocalHost: async () => {
      starts++;
      throw new Error('Must not launch');
    },
  };
  const original = await reviewHostConnection(root, options);
  const expectedInstanceId = original.status().instanceId;
  await original.stop();
  const replacement = await reviewHostConnection(root, options);
  t.after(() => replacement.stop());
  assert.notEqual(replacement.status().instanceId, expectedInstanceId);
  await assert.rejects(
    replacement.connect({
      id: randomUUID(),
      socket: host.socket,
      allowCreate: true,
      expectedInstanceId,
    }),
    /owner changed/,
  );
  await assert.rejects(
    replacement.startLocal({ id: randomUUID(), expectedInstanceId }),
    /owner changed/,
  );
  assert.equal(starts, 0);
  assert.equal(host.calls.length, 0);
  assert.equal(replacement.status().connectionAttempts.length, 0);
  assert.equal(replacement.status().localAttempts.length, 0);
});
