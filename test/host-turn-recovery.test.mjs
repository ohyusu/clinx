import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { fixture, put, json } from './helpers.mjs';
import { reviewHostTurns } from '../dist/review-host-turns.js';
import { startReview } from '../dist/review.js';
import { hostWorkIndex, withHostActivity } from '../dist/host-work.js';
import { readDeliveryProgress } from '../dist/delivery-progress.js';
import { socketIdentity } from '../dist/codex-socket.js';
import { canonical, sha256 } from '../dist/files.js';

const session = '12345678-1234-4234-8234-123456789abc';
const turn = 'original-turn';

async function native(t, root) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cx-reconcile-')));
  const socket = join(directory, 'host');
  const server = createServer();
  const wsServer = new WebSocketServer({ server });
  const clients = new Set();
  const calls = [];
  const state = {
    cwd: await realpath(root),
    threadId: session,
    pages: [{ data: [{ id: turn, status: 'completed', error: null }], nextCursor: null }],
    page: 0,
  };
  wsServer.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', async (bytes) => {
      const message = JSON.parse(bytes);
      calls.push(message);
      const send = (result) => ws.send(JSON.stringify({ id: message.id, result }));
      if (message.method === 'initialize') send({});
      if (message.method === 'thread/read')
        send({
          thread: {
            id: state.threadId,
            cwd: state.cwd,
            status: { type: state.active ? 'active' : 'idle' },
            canAcceptDirectInput: true,
          },
        });
      if (message.method === 'thread/turns/list') {
        if (state.silent) return;
        if (state.beforePage) await state.beforePage(message);
        if (state.error) {
          ws.send(
            JSON.stringify({
              id: message.id,
              error: { code: -32601, message: 'secret-native-diagnostic-do-not-echo' },
            }),
          );
        } else send(state.pages[Math.min(state.page++, state.pages.length - 1)]);
      }
      if (message.method === 'thread/resume')
        send({
          cwd: state.cwd,
          model: 'fixture-model',
          modelProvider: 'fixture',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandbox: { type: 'workspaceWrite' },
          thread: {
            id: state.threadId,
            cwd: state.cwd,
            status: { type: 'idle' },
            canAcceptDirectInput: true,
          },
        });
      if (message.method === 'turn/start') {
        state.active = true;
        send({ turn: { id: 'live-turn', status: 'inProgress' } });
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  t.after(async () => {
    for (const client of clients) client.terminate();
    await new Promise((resolve) => wsServer.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return { socket, state, calls };
}

async function setup(t, options = {}) {
  const root = await fixture();
  const host = await native(t, root);
  const id = randomUUID();
  const directory = join(root, '.clinx/browser-host-operations/change', id);
  const continuation = 'Original authorized task context.\n';
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session,
      locale: 'en',
      expectedDigest: sha256('original-context'),
      nativeDigest: sha256('original-native-policy'),
      instruction: 'Preserve the original user requirement.',
    },
    createdAt: new Date().toISOString(),
    cwd: await realpath(root),
    continuationDigest: sha256(continuation),
    socket: await socketIdentity(host.socket),
  };
  const requestDigest = sha256(canonical(request));
  const ack = { requestDigest, turn };
  const result = {
    version: 1,
    id,
    taskId: 'change',
    requestDigest,
    finishedAt: new Date().toISOString(),
    state: options.state ?? 'unknown',
    turn,
    error: options.state === 'completed' ? null : 'Connection was lost.',
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  if (options.ack !== false) await json(join(directory, 'ack.json'), ack);
  if (options.result !== false) await json(join(directory, 'result.json'), result);
  const bridge = await reviewHostTurns(root, host.socket);
  t.after(() => bridge.stop());
  const input = { requestDigest, turn };
  return { root, host, bridge, id, directory, request, requestDigest, ack, result, input };
}

const noRecovery = (directory) =>
  assert.rejects(readFile(join(directory, 'recovery.json')), { code: 'ENOENT' });

test('explicit reconciliation retains exact paginated native completion without replay or overwriting unknown originals', async (t) => {
  const f = await setup(t);
  const original = await readFile(join(f.directory, 'result.json'));
  const initial = await f.bridge.inspect('change', f.id);
  assert.equal(initial.state, 'unknown');
  assert.equal(initial.canReconcile, true);
  assert.equal(initial.continuationBasis, null);
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.recoveryCheck.state, 'confirmed');
  assert.equal(result.state, 'completed');
  assert.equal(result.result.state, 'unknown');
  assert.equal(result.nativeRecovery.turnId, turn);
  assert.equal(result.nativeRecovery.threadId, session);
  assert.equal(result.nativeRecovery.errorPresent, false);
  assert.deepEqual(await readFile(join(f.directory, 'result.json')), original);
  assert.equal(result.canReconcile, false);
  assert.ok(result.continuationBasis?.digest);
  assert.deepEqual(
    f.host.calls.filter((x) => x.method).map((x) => x.method),
    ['initialize', 'initialized', 'thread/read', 'thread/turns/list', 'thread/read'],
  );
  assert.equal(f.host.calls.find((x) => x.method === 'thread/read').params.includeTurns, false);
  assert.deepEqual(f.host.calls.find((x) => x.method === 'thread/turns/list').params, {
    threadId: session,
    limit: 50,
    sortDirection: 'desc',
    itemsView: 'summary',
  });
  const reopened = await reviewHostTurns(f.root, f.host.socket);
  t.after(() => reopened.stop());
  const count = f.host.calls.length;
  const restored = await reopened.inspect('change', f.id);
  assert.equal(restored.state, 'completed');
  assert.deepEqual(restored.nativeRecovery, result.nativeRecovery);
  assert.equal(f.host.calls.length, count);
  const index = await hostWorkIndex(f.root, 'change');
  assert.equal(index.nativeHistory, 'retained-reconciliation');
  assert.equal(index.records[0].state, 'completed');
  assert.equal(index.records[0].nativeRecovery.state, 'completed');
  await reopened.reconcile('change', f.id, f.input);
  assert.equal(f.host.calls.length, count);
});

test('acknowledged original turn can be reconciled after the original result was never persisted', async (t) => {
  const f = await setup(t, { result: false });
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'completed');
  assert.equal(result.result, null);
  assert.equal(result.nativeRecovery.resultDigest, null);
  assert.ok(result.continuationBasis);
  await assert.rejects(readFile(join(f.directory, 'result.json')), { code: 'ENOENT' });
});

test('exact acknowledged failed and interrupted outcomes retain only a diagnostic-presence flag', async (t) => {
  for (const state of ['failed', 'interrupted']) {
    await t.test(state, async (t) => {
      const f = await setup(t);
      f.host.state.pages = [
        {
          data: [
            {
              id: turn,
              status: state,
              error: { message: 'secret-native-diagnostic-do-not-echo' },
            },
          ],
          nextCursor: null,
        },
      ];
      const result = await f.bridge.reconcile('change', f.id, f.input);
      assert.equal(result.state, state);
      assert.equal(result.nativeRecovery.errorPresent, true);
      assert.equal(JSON.stringify(result).includes('secret-native-diagnostic'), false);
      assert.equal(
        (await readFile(join(f.directory, 'recovery.json'), 'utf8')).includes(
          'secret-native-diagnostic',
        ),
        false,
      );
    });
  }
});

test('missing acknowledgement and stale request or turn selectors never query native history', async (t) => {
  const f = await setup(t, { ack: false });
  assert.equal((await f.bridge.inspect('change', f.id)).canReconcile, false);
  assert.equal(
    (await f.bridge.reconcile('change', f.id, f.input)).recoveryCheck.state,
    'unresolved',
  );
  await noRecovery(f.directory);
  assert.equal(f.host.calls.length, 0);
  await assert.rejects(
    f.bridge.reconcile('change', f.id, { ...f.input, requestDigest: sha256('other') }),
    /selection changed/,
  );
  await assert.rejects(
    f.bridge.reconcile('change', f.id, { ...f.input, turn: 'another-turn' }),
    /selection changed/,
  );
  assert.equal(f.host.calls.length, 0);
});

test('reconciliation refuses a replacement socket even when it advertises the same thread', async (t) => {
  const f = await setup(t);
  const replacementHost = await native(t, f.root);
  const replacement = await reviewHostTurns(f.root, replacementHost.socket);
  t.after(() => replacement.stop());
  const result = await replacement.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.recoveryCheck.state, 'unresolved');
  assert.match(result.reconcileReason, /socket identity/);
  assert.equal(replacementHost.calls.length, 0);
  await noRecovery(f.directory);
});

test('reconciliation follows bounded opaque pages and never uses a newer unrelated success', async (t) => {
  const f = await setup(t);
  f.host.state.pages = [
    { data: [{ id: 'unrelated-newer', status: 'completed' }], nextCursor: 'opaque-next' },
    { data: [{ id: turn, status: 'failed' }], nextCursor: null },
  ];
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'failed');
  const queries = f.host.calls.filter((x) => x.method === 'thread/turns/list');
  assert.equal(queries.length, 2);
  assert.equal(queries[1].params.cursor, 'opaque-next');
});

test('active, absent, malformed and conflicting native outcomes stay unknown and do not create evidence', async (t) => {
  const cases = [
    ['active', [{ data: [{ id: turn, status: 'inProgress' }], nextCursor: null }]],
    ['absent', [{ data: [{ id: 'other', status: 'completed' }], nextCursor: null }]],
    ['invalid-status', [{ data: [{ id: turn, status: 'done' }], nextCursor: null }]],
    [
      'contradictory-completion',
      [{ data: [{ id: turn, status: 'completed', error: {} }], nextCursor: null }],
    ],
    [
      'duplicate-turn',
      [
        {
          data: [
            { id: turn, status: 'completed' },
            { id: turn, status: 'failed' },
          ],
          nextCursor: null,
        },
      ],
    ],
    ['missing-cursor', [{ data: [{ id: 'other', status: 'completed' }] }]],
  ];
  for (const [name, pages] of cases) {
    await t.test(name, async (t) => {
      const f = await setup(t);
      f.host.state.pages = pages;
      const result = await f.bridge.reconcile('change', f.id, f.input);
      assert.equal(result.state, 'unknown');
      assert.equal(result.recoveryCheck.state, 'unresolved');
      assert.equal(result.nativeRecovery, null);
      await noRecovery(f.directory);
      assert.equal(
        f.host.calls.some((x) =>
          ['turn/start', 'thread/resume', 'thread/goal/set'].includes(x.method),
        ),
        false,
      );
    });
  }
});

test('cursor loops, repeated page turns, and page budget exhaustion never infer absence or replay', async (t) => {
  for (const mode of ['cursor-loop', 'turn-repeat', 'page-budget']) {
    await t.test(mode, async (t) => {
      const f = await setup(t);
      f.host.state.pages = Array.from({ length: 8 }, (_, i) => ({
        data: [{ id: mode === 'turn-repeat' ? 'same' : `other-${i}`, status: 'completed' }],
        nextCursor: mode === 'cursor-loop' ? 'same-cursor' : `cursor-${i}`,
      }));
      const result = await f.bridge.reconcile('change', f.id, f.input);
      assert.equal(result.recoveryCheck.state, 'unresolved');
      assert.equal(result.state, 'unknown');
      assert.ok(f.host.calls.filter((x) => x.method === 'thread/turns/list').length <= 8);
      await noRecovery(f.directory);
    });
  }
});

test('wrong thread metadata and unsupported host queries fail without echoing host diagnostics', async (t) => {
  for (const mode of ['thread', 'cwd', 'unsupported']) {
    await t.test(mode, async (t) => {
      const f = await setup(t);
      if (mode === 'thread') f.host.state.threadId = randomUUID();
      if (mode === 'cwd') f.host.state.cwd += '/different';
      if (mode === 'unsupported') f.host.state.error = true;
      const result = await f.bridge.reconcile('change', f.id, f.input);
      assert.equal(result.recoveryCheck.state, 'unresolved');
      assert.equal(JSON.stringify(result).includes('secret-native-diagnostic'), false);
      await noRecovery(f.directory);
    });
  }
});

test('original records changing during lookup prevent publication and preserve a separately saved result', async (t) => {
  const f = await setup(t);
  f.host.state.beforePage = () =>
    json(join(f.directory, 'result.json'), {
      ...f.result,
      state: 'interrupted',
      error: null,
    });
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'interrupted');
  assert.equal(result.recoveryCheck.state, 'unresolved');
  await noRecovery(f.directory);
});

test('damaged or conflicting retained evidence never replaces an original result or enables continuation', async (t) => {
  const f = await setup(t);
  const recovered = await f.bridge.reconcile('change', f.id, f.input);
  await json(join(f.directory, 'recovery.json'), {
    ...recovered.nativeRecovery,
    requestDigest: sha256('other'),
  });
  let inspected = await f.bridge.inspect('change', f.id);
  assert.equal(inspected.state, 'unknown');
  assert.equal(inspected.nativeRecovery, null);
  assert.ok(inspected.nativeRecoveryIssue);
  assert.equal(inspected.continuationBasis, null);
  assert.equal(inspected.canReconcile, false);
  const known = { ...f.result, state: 'interrupted', error: null };
  await json(join(f.directory, 'result.json'), known);
  await json(join(f.directory, 'recovery.json'), recovered.nativeRecovery);
  inspected = await f.bridge.inspect('change', f.id);
  assert.equal(inspected.state, 'unknown');
  assert.equal(inspected.result.state, 'interrupted');
  assert.match(inspected.nativeRecoveryIssue, /conflicts/);
  assert.equal(inspected.continuationBasis, null);
});

test('known original terminal outcomes are returned without querying or rewriting native history', async (t) => {
  const f = await setup(t, { state: 'completed' });
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'completed');
  assert.equal(result.nativeRecovery, null);
  assert.equal(result.canReconcile, false);
  assert.equal(f.host.calls.length, 0);
  await noRecovery(f.directory);
});

test('damaged original output stays unavailable after exact native completion is reconciled', async (t) => {
  const f = await setup(t);
  await json(join(f.directory, 'result.json'), {
    ...f.result,
    outputDigest: sha256('missing-output'),
  });
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'completed');
  assert.ok(result.outputIssue);
  assert.equal(result.output, null);
  assert.equal(result.continuationBasis, null);
});

test('live native work cannot be reconciled or converted into a replacement dispatch', async (t) => {
  const f = await setup(t);
  const prepared = await f.bridge.prepare('change', { session });
  const active = await f.bridge.start('change', prepared.input);
  assert.equal(active.connected, true);
  const count = f.host.calls.length;
  const result = await f.bridge.reconcile('change', prepared.input.id, {
    requestDigest: active.requestDigest,
    turn: active.turn,
  });
  assert.equal(result.recoveryCheck.state, 'unresolved');
  assert.equal(result.nativeRecovery, null);
  assert.equal(f.host.calls.length, count);
});

test('explicit continuation binds retained recovery and includes it in the original-task handoff', async (t) => {
  const f = await setup(t);
  const recovered = await f.bridge.reconcile('change', f.id, f.input);
  const prepared = await f.bridge.prepare('change', {
    session,
    previous: recovered.continuationBasis,
  });
  assert.deepEqual(prepared.input.previous, recovered.continuationBasis);
  assert.match(prepared.markdown, /recovery\.json/);
  assert.match(prepared.markdown, /does not replace the original result/);
  assert.equal(f.host.calls.filter((x) => x.method === 'turn/start').length, 0);
});

test('a matching completed turn cannot bypass a repeated cursor on its own page', async (t) => {
  const f = await setup(t);
  f.host.state.pages = [
    { data: [{ id: 'newer', status: 'completed' }], nextCursor: 'again' },
    { data: [{ id: turn, status: 'completed' }], nextCursor: 'again' },
  ];
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.recoveryCheck.state, 'unresolved');
  assert.match(result.recoveryCheck.reason, /cursor/);
  await noRecovery(f.directory);
});

test('an ended in-memory observation cannot overwrite retained native recovery or its conflict', async (t) => {
  const f = await setup(t);
  const recovered = await f.bridge.reconcile('change', f.id, f.input);
  let index = await hostWorkIndex(f.root, 'change');
  withHostActivity(index, {
    id: f.id,
    requestDigest: f.requestDigest,
    state: 'unknown',
    turn,
    connected: false,
    pendingRequests: 0,
  });
  assert.equal(index.records[0].state, 'completed');
  await json(join(f.directory, 'result.json'), { ...f.result, state: 'failed', error: null });
  index = await hostWorkIndex(f.root, 'change');
  assert.ok(index.records[0].nativeRecoveryIssue);
  withHostActivity(index, {
    id: f.id,
    requestDigest: f.requestDigest,
    state: 'failed',
    turn,
    connected: false,
    pendingRequests: 0,
  });
  assert.equal(index.records[0].state, 'unknown');
  assert.equal(recovered.result.state, 'unknown');
});

test('native reconciliation cannot promote a complete progress payload from an original unknown result', async (t) => {
  const f = await setup(t);
  const request = { ...f.request, input: { ...f.request.input, focus: 'build' } };
  const requestDigest = sha256(canonical(request));
  const delivery = randomUUID();
  const report = {
    version: 1,
    kind: 'clinx-delivery-progress',
    taskId: 'change',
    delivery,
    operation: f.id,
    basisDigest: request.input.expectedDigest,
    disposition: 'continue',
    summary: 'More authorized work remains.',
    remaining: ['Continue the implementation.'],
    blockers: [],
  };
  const output =
    JSON.stringify({
      version: 1,
      id: f.id,
      taskId: 'change',
      requestDigest,
      threadId: session,
      turnId: turn,
      recordedAt: new Date().toISOString(),
      messages: [
        { id: 'final', text: JSON.stringify(report), phase: 'final_answer', truncated: false },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    }) + '\n';
  await json(join(f.directory, 'request.json'), request);
  await json(join(f.directory, 'ack.json'), { requestDigest, turn });
  await put(join(f.directory, 'output.json'), output);
  await json(join(f.directory, 'result.json'), {
    ...f.result,
    requestDigest,
    state: 'unknown',
    error: null,
    outputDigest: sha256(output),
  });
  const result = await f.bridge.reconcile('change', f.id, { requestDigest, turn });
  assert.equal(result.state, 'completed');
  assert.equal(result.result.state, 'unknown');
  assert.equal(result.output.incomplete, false);
  await assert.rejects(
    readDeliveryProgress(f.root, 'change', { operation: f.id, delivery }),
    /no intact confirmed completed reply/,
  );
});

test('native history timeout retains unknown and never retries a query or dispatches work', async (t) => {
  const f = await setup(t);
  f.host.state.silent = true;
  const result = await f.bridge.reconcile('change', f.id, f.input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.recoveryCheck.state, 'unresolved');
  await noRecovery(f.directory);
  assert.equal(f.host.calls.filter((x) => x.method === 'thread/turns/list').length, 1);
  assert.equal(
    f.host.calls.some((x) => ['turn/start', 'thread/resume', 'thread/goal/set'].includes(x.method)),
    false,
  );
});

test('an unresolved read releases its slot so the user can explicitly reconcile the same turn later', async (t) => {
  for (const mode of ['in-progress', 'not-found']) {
    await t.test(mode, async (t) => {
      const f = await setup(t);
      f.host.state.pages = [
        {
          data: mode === 'in-progress' ? [{ id: turn, status: 'inProgress' }] : [],
          nextCursor: null,
        },
      ];
      const unresolved = await f.bridge.reconcile('change', f.id, f.input);
      assert.equal(unresolved.state, 'unknown');
      assert.equal(unresolved.recoveryCheck.state, 'unresolved');
      assert.equal(unresolved.canReconcile, true);
      assert.equal(unresolved.reconcileReason, null);
      await noRecovery(f.directory);
      f.host.state.pages = [{ data: [{ id: turn, status: 'completed' }], nextCursor: null }];
      const confirmed = await f.bridge.reconcile('change', f.id, f.input);
      assert.equal(confirmed.state, 'completed');
      assert.equal(confirmed.recoveryCheck.state, 'confirmed');
      assert.equal(f.host.calls.filter((x) => x.method === 'thread/turns/list').length, 2);
      assert.equal(
        f.host.calls.some((x) =>
          ['turn/start', 'thread/resume', 'thread/goal/set'].includes(x.method),
        ),
        false,
      );
    });
  }
});

test('HTTP reconciliation requires native capability, token and origin; GET reads retained evidence without native calls', async (t) => {
  const f = await setup(t);
  const path = '/api/host-turns/' + f.id;
  for (const enabled of [false, true]) {
    const server = await startReview(
      f.root,
      'change',
      enabled
        ? { allowHostTurns: true, codexSocket: f.host.socket }
        : { allowFeedback: true, allowHostRead: true },
    );
    try {
      const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
      const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
      const post = (extra = {}) =>
        fetch(server.origin + path + '/reconcile', {
          method: 'POST',
          headers: { ...headers, ...extra },
          body: JSON.stringify(f.input),
        });
      const before = f.host.calls.length;
      const initial = await fetch(server.origin + path, { headers });
      assert.equal(initial.status, 200);
      assert.equal((await initial.json()).state, 'unknown');
      assert.equal((await post({ Origin: server.origin, Authorization: '' })).status, 401);
      assert.equal((await post()).status, 403);
      assert.equal((await post({ Origin: 'http://untrusted.test' })).status, 403);
      assert.equal((await fetch(server.origin + path + '/reconcile', { headers })).status, 405);
      assert.equal(f.host.calls.length, before);
      const response = await post({ Origin: server.origin });
      assert.equal(response.status, enabled ? 200 : 403);
      if (!enabled) {
        assert.equal(f.host.calls.length, before);
        await noRecovery(f.directory);
        continue;
      }
      const confirmed = await response.json();
      assert.equal(confirmed.state, 'completed');
      assert.equal(confirmed.result.state, 'unknown');
      assert.equal(confirmed.recoveryCheck.state, 'confirmed');
      assert.equal(confirmed.nativeRecovery.turnId, turn);
      const queried = f.host.calls.length;
      const retained = await fetch(server.origin + path, { headers });
      assert.equal(retained.status, 200);
      const observed = await retained.json();
      assert.equal(observed.state, 'completed');
      assert.deepEqual(observed.nativeRecovery, confirmed.nativeRecovery);
      assert.equal(f.host.calls.length, queried);
      const work = await fetch(server.origin + '/api/host-work', { headers });
      assert.equal(work.status, 200);
      const index = await work.json();
      assert.equal(index.records.find((x) => x.id === f.id).state, 'completed');
      assert.equal(f.host.calls.length, queried);
      assert.equal(
        f.host.calls.some((x) =>
          ['turn/start', 'thread/resume', 'thread/goal/set'].includes(x.method),
        ),
        false,
      );
    } finally {
      await server.stop();
    }
  }
});
