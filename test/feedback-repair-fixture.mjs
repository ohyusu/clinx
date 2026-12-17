import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { WebSocketServer } from 'ws';
import { fixture, json } from './helpers.mjs';
import { reviewHostTurns } from '../dist/review-host-turns.js';
import { feedbackRepairs } from '../dist/feedback-repair.js';
import { reviewExecutions } from '../dist/review-execution.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';

export const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
export async function until(fn) {
  // Native requests have a 15s timeout. Observe that outcome plus publication
  // time, rather than expiring after a machine-dependent number of disk reads.
  const started = performance.now(),
    timeoutMs = 20000,
    intervalMs = 50;
  let polls = 0;
  while (performance.now() - started < timeoutMs) {
    polls++;
    const result = await fn();
    const remaining = timeoutMs - (performance.now() - started);
    if (remaining <= 0) break;
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, remaining)));
  }
  const details = {
    timeoutMs,
    elapsedMs: Math.round(performance.now() - started),
    polls,
  };
  throw new Error(
    'Timed out waiting for the original protocol fixture: ' + JSON.stringify(details),
  );
}

// An original local protocol fixture. No model, business service or project
// verification command runs; turn/start counts are actual socket messages.
export async function repairFixture(t, options = {}) {
  const root = await realpath(await fixture(options.editConfig));
  const contractPath = join(root, 'clinx/tasks/change/contract.json');
  const contract = JSON.parse(await readFile(contractPath, 'utf8'));
  contract.mode = options.mode ?? 'implementation';
  contract.scenarios = [
    {
      id: 'primary',
      title: 'Restore an original selection',
      surfaces: ['web'],
      entry: 'Saved selections',
      preconditions: [],
      steps: ['Open the saved selection'],
      expected: ['The saved value is retained'],
      recovery: 'Keep the original value',
      obligations: ['behavior'],
    },
  ];
  await json(contractPath, contract);
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cxfr-'))),
    socket = join(directory, 's'),
    server = createServer(),
    wss = new WebSocketServer({ server }),
    clients = new Set(),
    calls = [];
  const state = {
    session: randomUUID(),
    starts: 0,
    enabled: true,
    status: 'idle',
    approvalPolicy: 'on-request',
    sandbox: { type: 'workspaceWrite' },
    lost: false,
    hold: false,
    current: null,
    beforeRead: null,
    checksEnabled: options.checksEnabled ?? false,
  };
  const send = (ws, message) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(message));
  };
  const complete = (ws = state.current?.ws, turn = state.current?.turn) =>
    send(ws, {
      method: 'turn/completed',
      params: { threadId: state.session, turn: { id: turn, status: 'completed', error: null } },
    });
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', async (bytes) => {
      const message = JSON.parse(bytes);
      calls.push(message);
      const thread = { id: state.session, cwd: root, status: { type: state.status } };
      if (message.method === 'initialize') send(ws, { id: message.id, result: {} });
      if (message.method === 'thread/read') {
        if (state.beforeRead) await state.beforeRead();
        send(ws, { id: message.id, result: { thread } });
      }
      if (message.method === 'thread/resume')
        send(ws, {
          id: message.id,
          result: {
            thread,
            cwd: root,
            model: 'original-repair-fixture',
            modelProvider: 'fixture',
            approvalPolicy: state.approvalPolicy,
            approvalsReviewer: 'user',
            sandbox: state.sandbox,
          },
        });
      if (message.method === 'turn/start') {
        state.starts++;
        if (options.onStart) await options.onStart({ root, state, message });
        const turn = `original-turn-${state.starts}`;
        state.current = { ws, turn };
        if (state.lost) {
          ws.terminate();
          return;
        }
        send(ws, { id: message.id, result: { turn: { id: turn, status: 'inProgress' } } });
        if (options.afterAcknowledgement)
          await options.afterAcknowledgement({ root, state, message });
        if (!state.hold) setImmediate(() => complete(ws, turn));
      }
      if (message.method === 'turn/interrupt') send(ws, { id: message.id, result: {} });
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  const bridge = await reviewHostTurns(root, socket);
  const executions = reviewExecutions(root);
  const repairs = feedbackRepairs(
    root,
    { enabled: () => state.enabled, turns: () => bridge },
    { enabled: () => state.checksEnabled, executions: () => executions },
  );
  t.after(async () => {
    await repairs.stop();
    await executions.stop();
    await bridge.stop();
    for (const ws of clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });
  const preview = await bridge.prepare('change', {
    session: state.session,
    source: 'main',
    scenario: 'primary',
    locale: 'zh-CN',
    ...(options.purpose ? { purpose: options.purpose } : {}),
  });
  await bridge.start('change', preview.input);
  const original = await until(async () => {
    const record = await bridge.inspect('change', preview.input.id);
    return record.state === 'completed' ? record : null;
  });
  async function input(overrides = {}) {
    return {
      version: 1,
      id: randomUUID(),
      input: {
        id: 'problem-' + randomUUID(),
        reportedAt: '2026-01-01T00:00:00.000Z',
        locale: 'zh-CN',
        origin: {
          kind: 'scenario',
          id: 'primary',
          taskDigest: (await readTask(await openWorkspace(root), 'change')).taskDigest,
        },
        actual: 'The saved selection disappears after reload',
        work: original.continuationBasis,
        ...overrides,
      },
    };
  }
  const settled = (id) =>
    until(async () => {
      const view = await repairs.inspect('change', id);
      return ['completed', 'not-started', 'unknown', 'failed', 'interrupted'].includes(view.state)
        ? view
        : null;
    });
  return {
    root,
    socket,
    bridge,
    repairs,
    executions,
    state,
    calls,
    original,
    contractPath,
    input,
    settled,
    complete,
  };
}
