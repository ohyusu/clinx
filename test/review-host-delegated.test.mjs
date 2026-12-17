import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { fixture } from './helpers.mjs';
import { reviewHostTurns } from '../dist/review-host-turns.js';

// Original local protocol fixture: no model, shell command or external service.
const session = '12345678-1234-4234-8234-123456789abc';
const turn = 'delegated-fixture-turn';

function barrier() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function waitFor(read) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await read();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Delegated protocol fixture did not reach the expected state');
}

async function setup(t) {
  const root = await fixture();
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cxd-')));
  const socket = join(directory, 's');
  const cwd = await realpath(root);
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const clients = new Set();
  const calls = [];
  const state = { policy: 'on-request', current: null, lost: false };
  const send = (ws, value) => ws.send(JSON.stringify(value));
  wss.on('connection', (ws) => {
    clients.add(ws);
    state.connections = (state.connections ?? 0) + 1;
    state.latestConnection = ws;
    ws.on('close', () => clients.delete(ws));
    ws.on('message', async (bytes) => {
      const message = JSON.parse(bytes.toString());
      calls.push(message);
      const thread = {
        id: session,
        cwd,
        status: { type: 'idle' },
        canAcceptDirectInput: null,
      };
      let result;
      if (message.method === 'initialize') result = {};
      if (message.method === 'thread/read') {
        await state.readBarrier?.promise;
        result = { thread };
      }
      if (message.method === 'thread/list') {
        await state.listBarrier?.promise;
        result = { data: [], nextCursor: null };
      }
      if (message.method === 'thread/resume') {
        result = {
          thread,
          cwd,
          model: 'delegated-original-fixture',
          modelProvider: 'fixture',
          approvalPolicy: state.policy,
          approvalsReviewer: 'user',
          sandbox: { type: 'readOnly', networkAccess: false, exactFixture: 'retain' },
          reasoningEffort: 'medium',
          serviceTier: 'fixture-tier',
          runtimeWorkspaceRoots: [cwd],
          instructionSources: [{ path: 'original-fixture-instruction' }],
          activePermissionProfile: { fixture: 'unchanged' },
          multiAgentMode: 'fixture-disabled',
        };
      }
      if (message.method === 'turn/start') {
        state.current = ws;
        if (state.lost) {
          ws.terminate();
          return;
        }
        result = { turn: { id: turn, status: 'inProgress' } };
      }
      if (message.method === 'turn/interrupt') {
        result = {};
        send(ws, {
          method: 'turn/completed',
          params: { threadId: session, turn: { id: turn, status: 'interrupted' } },
        });
      }
      if (result !== undefined && ws.readyState === 1) send(ws, { id: message.id, result });
    });
  });
  const mask = process.umask(0o077);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } finally {
    process.umask(mask);
  }
  await chmod(socket, 0o600);
  const bridge = await reviewHostTurns(root, socket, true);
  t.after(async () => {
    state.readBarrier?.release();
    state.listBarrier?.release();
    try {
      await bridge.stop();
    } finally {
      for (const ws of clients) ws.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });
  return {
    root,
    socket,
    bridge,
    state,
    calls,
    count: (method) => calls.filter((call) => call.method === method).length,
    question(id = 'delegated-question') {
      send(state.current, {
        id,
        method: 'item/tool/requestUserInput',
        params: {
          threadId: session,
          turnId: turn,
          itemId: 'delegated-question-item',
          questions: [{ id: 'behavior', question: 'Which original behavior applies?' }],
        },
      });
    },
    complete() {
      send(state.current, {
        method: 'turn/completed',
        params: { threadId: session, turn: { id: turn, status: 'completed' } },
      });
    },
    terminal: (id) =>
      waitFor(async () => {
        const record = await bridge.inspect('change', id);
        return record.result ? record : null;
      }),
  };
}

test('a delegation never steals an existing user preview, active operation or busy lookup', async (t) => {
  const s = await setup(t);
  assert.throws(() => s.bridge.acquireDelegation('not-an-id'));
  const preview = await s.bridge.prepare('change', { session });
  const before = s.calls.length;
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  assert.equal(s.calls.length, before);
  assert.equal((await s.bridge.start('change', preview.input)).state, 'submitted');
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  assert.equal(s.count('turn/start'), 1);
  s.complete();
  await s.terminal(preview.input.id);
  s.state.listBarrier = barrier();
  const lookup = s.bridge.sessions('change', { host: 'codex' });
  await waitFor(() => s.count('thread/list'));
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  s.state.listBarrier.release();
  await lookup;
  s.bridge.acquireDelegation(randomUUID()).release();
});

test('a live delegation excludes ordinary prepare, discovery, creation and start without native effects', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  assert.equal(Object.isFrozen(lease), true);
  const before = s.calls.length;
  await assert.rejects(s.bridge.prepare('change', { session }), /delegated operation owns/);
  await assert.rejects(s.bridge.sessions('change', { host: 'codex' }), /delegated operation owns/);
  await assert.rejects(s.bridge.createSession('change', {}), /delegated operation owns/);
  await assert.rejects(s.bridge.start('change', {}), /delegated operation owns/);
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  await assert.rejects(lease.prepare('change', { session }, 'invalid'));
  assert.equal(s.calls.length, before);
  const reserved = randomUUID();
  const preview = await lease.prepare('change', { session }, reserved);
  assert.equal(preview.input.id, reserved);
  const after = s.calls.length;
  await assert.rejects(s.bridge.prepare('change', { session }), /delegated operation owns/);
  await assert.rejects(s.bridge.start('change', preview.input), /delegated operation owns/);
  await assert.rejects(lease.prepare('change', { session }, reserved), /already prepared/);
  assert.equal(s.calls.length, after, 'blocked calls neither replace the preview nor resume');
  assert.equal((await lease.start('change', preview.input)).state, 'submitted');
  assert.equal((await lease.start('change', preview.input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
  assert.equal((await lease.inspect('change', reserved)).request.input.id, reserved);
});

test('a lease starts only its exact task and prepared input and preserves the full native policy', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  const preview = await lease.prepare(
    'change',
    { session, instruction: 'Inspect the original source.' },
    randomUUID(),
  );
  assert.deepEqual(preview.native.sandbox, {
    type: 'readOnly',
    networkAccess: false,
    exactFixture: 'retain',
  });
  assert.equal(preview.native.approvalPolicy, 'on-request');
  assert.equal(preview.native.reasoningEffort, 'medium');
  assert.equal(preview.native.serviceTier, 'fixture-tier');
  assert.deepEqual(preview.native.activePermissionProfile, { fixture: 'unchanged' });
  const before = s.calls.length;
  await assert.rejects(lease.start('other', preview.input), /only its own exact/);
  await assert.rejects(
    lease.start('change', { ...preview.input, id: randomUUID() }),
    /only its own exact/,
  );
  await assert.rejects(
    lease.start('change', { ...preview.input, instruction: 'Different request' }),
    /only its own exact/,
  );
  assert.equal(s.calls.length, before);
  assert.equal((await lease.start('change', preview.input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
});

test('delegated start still rechecks native policy and archives a refusal without dispatch', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  const preview = await lease.prepare('change', { session }, randomUUID());
  s.state.policy = 'different-policy';
  const refused = await lease.start('change', preview.input);
  assert.equal(refused.state, 'not-started');
  assert.match(refused.error, /Native settings or source binding changed/);
  assert.equal(s.count('turn/start'), 0);
  const before = s.calls.length;
  assert.equal((await lease.start('change', preview.input)).state, 'not-started');
  assert.equal(s.calls.length, before, 'record recovery does not reconnect or resume');
});

test('release invalidates the lease, releases only its preview and cannot erase a later user preview', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  const delegated = await lease.prepare('change', { session }, randomUUID());
  lease.release();
  const before = s.calls.length;
  await assert.rejects(lease.prepare('change', { session }, randomUUID()), /no longer active/);
  await assert.rejects(lease.start('change', delegated.input), /no longer active/);
  assert.equal(s.calls.length, before);
  const ordinary = await s.bridge.prepare('change', { session });
  lease.release();
  assert.equal((await s.bridge.start('change', ordinary.input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
});

test('release does not interrupt live work or consume its request, and inspect/reply/interrupt remain available', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  const preview = await lease.prepare('change', { session }, randomUUID());
  await lease.start('change', preview.input);
  s.question('active-lease-question');
  const activeRequest = await waitFor(async () => {
    const record = await s.bridge.inspect('change', preview.input.id);
    return record.pending.length ? record : null;
  });
  await s.bridge.reply('change', preview.input.id, {
    request: activeRequest.pending[0].key,
    turn,
    answers: { behavior: 'The active lease permits this explicit user response.' },
  });
  await waitFor(() => s.calls.some((call) => call.id === 'active-lease-question' && call.result));
  assert.equal(
    s.calls.filter((call) => call.id === 'active-lease-question' && call.result).length,
    1,
  );
  s.question();
  const pending = await waitFor(async () => {
    const record = await s.bridge.inspect('change', preview.input.id);
    return record.pending.length ? record : null;
  });
  const before = s.calls.length;
  lease.release();
  assert.equal(s.calls.length, before);
  assert.equal(s.count('turn/interrupt'), 0);
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  assert.equal((await lease.inspect('change', preview.input.id)).pending.length, 1);
  await s.bridge.reply('change', preview.input.id, {
    request: pending.pending[0].key,
    turn,
    answers: { behavior: 'Keep the original behavior.' },
  });
  await waitFor(() => s.calls.some((call) => call.id === 'delegated-question' && call.result));
  assert.equal(s.calls.filter((call) => call.id === 'delegated-question' && call.result).length, 1);
  await s.bridge.interrupt('change', preview.input.id, { turn });
  assert.equal((await s.terminal(preview.input.id)).state, 'interrupted');
  assert.equal(s.count('turn/interrupt'), 1);
  s.bridge.acquireDelegation(randomUUID()).release();
});

test('a lost acknowledgment retains one exact operation and is never re-prepared or redispatched', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  const preview = await lease.prepare('change', { session }, randomUUID());
  s.state.lost = true;
  assert.equal((await lease.start('change', preview.input)).state, 'unknown');
  const before = s.calls.length;
  assert.equal((await lease.start('change', preview.input)).state, 'unknown');
  assert.equal(s.calls.length, before);
  assert.equal(s.count('turn/start'), 1);
  lease.release();
  const next = s.bridge.acquireDelegation(randomUUID());
  await assert.rejects(next.start('change', preview.input), /only its own exact/);
  await assert.rejects(
    next.prepare('change', { session }, preview.input.id),
    /already has a record/,
  );
  assert.equal(s.calls.length, before);
  next.release();
  assert.equal((await s.bridge.start('change', preview.input)).state, 'unknown');
  assert.equal(s.calls.length, before);
});

test('release during preparation blocks a later resume and does not publish a stale preview', async (t) => {
  const s = await setup(t);
  s.state.readBarrier = barrier();
  const lease = s.bridge.acquireDelegation(randomUUID());
  const preparing = lease.prepare('change', { session }, randomUUID());
  await waitFor(() => s.count('thread/read'));
  lease.release();
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  s.state.readBarrier.release();
  await assert.rejects(preparing, /no longer active/);
  assert.equal(s.count('thread/resume'), 0);
  assert.equal(s.count('turn/start'), 0);
  const next = s.bridge.acquireDelegation(randomUUID());
  next.release();
  const ordinary = await s.bridge.prepare('change', { session });
  assert.equal((await s.bridge.start('change', ordinary.input)).state, 'submitted');
});

test('stop invalidates a lease and preserves ordinary read-only recovery of its recorded operation', async (t) => {
  const s = await setup(t);
  const lease = s.bridge.acquireDelegation(randomUUID());
  const preview = await lease.prepare('change', { session }, randomUUID());
  await lease.start('change', preview.input);
  await s.bridge.stop();
  const before = s.calls.length;
  await assert.rejects(
    lease.prepare('change', { session }, randomUUID()),
    /stopped|no longer active/,
  );
  await assert.rejects(lease.start('change', preview.input), /no longer active/);
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /stopped/);
  assert.equal((await s.bridge.inspect('change', preview.input.id)).state, 'unknown');
  assert.equal((await s.bridge.start('change', preview.input)).state, 'unknown');
  assert.equal(s.calls.length, before);
  assert.equal(s.count('turn/interrupt'), 0);
});

test('prepared delegation adopts the exact reviewed connection and immutable basis without preparing again', async (t) => {
  const s = await setup(t);
  const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  const input = structuredClone(reviewed.input);
  const native = structuredClone(reviewed.native);
  const before = s.calls.length;
  const connections = s.state.connections;
  const client = s.state.latestConnection;
  // Public response objects must not be the owner's retained authoritative data.
  reviewed.input.instruction = 'Caller-side mutation must not change the prepared input.';
  reviewed.native.sandbox.networkAccess = true;
  reviewed.checkout.state = 'caller-side-mutation';
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', input);
  assert.equal(Object.isFrozen(adopted), true);
  assert.equal(Object.isFrozen(adopted.lease), true);
  assert.deepEqual(adopted.preview.input, input);
  assert.deepEqual(adopted.preview.native, native);
  assert.deepEqual(adopted.preview.checkout, { state: 'unavailable' });
  assert.equal(adopted.preview.cwd, await realpath(s.root));
  assert.equal(adopted.preview.socket.path, s.socket);
  assert.equal(adopted.preview.expiresAt, reviewed.expiresAt);
  assert.match(adopted.preview.taskDigest, /^[a-f0-9]{64}$/);
  assert.match(adopted.preview.sourceDigest, /^[a-f0-9]{64}$/);
  assert.equal(s.calls.length, before, 'adoption performs no RPC, resume or preparation');
  assert.equal(s.state.connections, connections);
  adopted.preview.input.instruction = 'Returned adoption data is also only a copy.';
  adopted.preview.native.sandbox.networkAccess = true;
  await assert.rejects(s.bridge.start('change', input), /delegated operation owns/);
  await assert.rejects(s.bridge.prepare('change', { session }), /delegated operation owns/);
  assert.equal((await adopted.lease.start('change', input)).state, 'submitted');
  assert.equal(s.state.current, client, 'the actual turn uses the original prepared client');
  assert.equal(s.state.connections, connections);
  assert.equal((await adopted.lease.start('change', input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
});

test('prepared delegation rejects changed identity and task without consuming the original preview', async (t) => {
  const s = await setup(t);
  const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  const before = s.calls.length;
  for (const patch of [
    { id: randomUUID() },
    { session: randomUUID() },
    { expectedDigest: 'f'.repeat(64) },
    { nativeDigest: 'e'.repeat(64) },
    { instruction: 'Different request' },
    { source: 'main' },
    { locale: 'zh-CN' },
  ]) {
    assert.throws(
      () =>
        s.bridge.acquirePreparedDelegation(randomUUID(), 'change', { ...reviewed.input, ...patch }),
      /missing, changed or expired/,
    );
  }
  assert.throws(
    () => s.bridge.acquirePreparedDelegation(randomUUID(), 'other', reviewed.input),
    /missing, changed or expired/,
  );
  assert.throws(() => s.bridge.acquireDelegation(randomUUID()), /cannot replace/);
  assert.equal(s.calls.length, before);
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input);
  assert.throws(
    () => s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input),
    /another operation or delegation/,
  );
  assert.equal((await adopted.lease.start('change', reviewed.input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
});

test('a replaced preview cannot be adopted and another owner cannot recover its transport', async (t) => {
  const s = await setup(t);
  const old = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  const current = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  const other = await reviewHostTurns(s.root, s.socket, true);
  t.after(() => other.stop());
  const before = s.calls.length;
  assert.throws(
    () => s.bridge.acquirePreparedDelegation(randomUUID(), 'change', old.input),
    /missing, changed or expired/,
  );
  assert.throws(
    () => other.acquirePreparedDelegation(randomUUID(), 'change', current.input),
    /missing, changed or expired/,
  );
  assert.equal(s.calls.length, before);
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', current.input);
  assert.equal((await adopted.lease.start('change', current.input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
});

test('adoption retains the original expiry timer rather than giving the preview a fresh lifetime', async (t) => {
  const s = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  t.mock.timers.tick(299000);
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input);
  assert.equal(adopted.preview.expiresAt, reviewed.expiresAt);
  const before = s.calls.length;
  t.mock.timers.tick(1001);
  await assert.rejects(
    adopted.lease.start('change', reviewed.input),
    /missing, changed or expired/,
  );
  assert.equal(s.calls.length, before);
  assert.equal(s.count('turn/start'), 0);
  assert.equal(s.count('turn/interrupt'), 0);
  adopted.lease.release();
  assert.throws(
    () => s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input),
    /missing, changed or expired/,
  );
  t.mock.timers.reset();
});

test('a busy native lookup prevents adoption without replacing the waiting preview', async (t) => {
  const s = await setup(t);
  const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  s.state.listBarrier = barrier();
  const lookup = s.bridge.sessions('change', { host: 'codex' });
  await waitFor(() => s.count('thread/list'));
  const before = s.calls.length;
  assert.throws(
    () => s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input),
    /another operation or delegation/,
  );
  assert.equal(s.calls.length, before);
  s.state.listBarrier.release();
  await lookup;
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input);
  assert.equal((await adopted.lease.start('change', reviewed.input)).state, 'submitted');
});

test('adopted start rechecks source and native policy and never promotes the snapshot to permission', async (t) => {
  for (const kind of ['policy', 'source']) {
    await t.test(kind, async (t) => {
      const s = await setup(t);
      const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
      const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input);
      if (kind === 'policy') s.state.policy = 'different-policy';
      else await writeFile(join(s.root, 'src/input.txt'), 'changed after the reviewed preview');
      const state = await adopted.lease.start('change', reviewed.input);
      assert.equal(state.state, 'not-started');
      assert.equal(s.count('turn/start'), 0);
      const before = s.calls.length;
      assert.equal((await adopted.lease.start('change', reviewed.input)).state, 'not-started');
      assert.equal(s.calls.length, before);
    });
  }
});

test('lost adopted acknowledgment retains one operation and a new owner cannot readopt or replay it', async (t) => {
  const s = await setup(t);
  const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input);
  s.state.lost = true;
  assert.equal((await adopted.lease.start('change', reviewed.input)).state, 'unknown');
  const requestPath = join(
    s.root,
    '.clinx/browser-host-operations/change',
    reviewed.input.id,
    'request.json',
  );
  const original = await readFile(requestPath);
  const before = s.calls.length;
  assert.equal((await adopted.lease.start('change', reviewed.input)).state, 'unknown');
  adopted.lease.release();
  assert.throws(
    () => s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input),
    /missing, changed or expired/,
  );
  const other = await reviewHostTurns(s.root, s.socket, true);
  t.after(() => other.stop());
  assert.throws(
    () => other.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input),
    /missing, changed or expired/,
  );
  assert.equal((await other.inspect('change', reviewed.input.id)).state, 'unknown');
  assert.equal((await other.start('change', reviewed.input)).state, 'unknown');
  assert.deepEqual(await readFile(requestPath), original);
  assert.equal(s.calls.length, before);
  assert.equal(s.count('turn/start'), 1);
});

test('releasing an adopted preview does not erase a later ordinary preview', async (t) => {
  const s = await setup(t);
  const reviewed = await s.bridge.prepare('change', { session, purpose: 'requirement' });
  const adopted = s.bridge.acquirePreparedDelegation(randomUUID(), 'change', reviewed.input);
  adopted.lease.release();
  await assert.rejects(adopted.lease.start('change', reviewed.input), /no longer active/);
  const ordinary = await s.bridge.prepare('change', { session });
  adopted.lease.release();
  assert.equal((await s.bridge.start('change', ordinary.input)).state, 'submitted');
  assert.equal(s.count('turn/start'), 1);
});
