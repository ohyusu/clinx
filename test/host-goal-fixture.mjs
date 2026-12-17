import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { fixture } from './helpers.mjs';

export async function untilGoal(read, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Native goal fixture did not reach the expected state');
}
export function nativeTurn(id, status = 'completed', text = 'Verified native result') {
  return {
    id,
    rootTurnId: null,
    itemsView: 'full',
    status,
    error: null,
    items: [
      {
        type: 'agentMessage',
        id: id + '-message',
        phase: 'final_answer',
        text,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    ],
    startedAt: 1,
    completedAt: status === 'inProgress' ? null : 2,
    durationMs: 1000,
  };
}
/** Real Unix WebSocket JSON-RPC fixture. It never invokes a model or project command. */
export async function nativeGoalFixture(t, options = {}) {
  const root = options.root ?? (await fixture());
  if (!options.root) t.after(() => rm(root, { recursive: true, force: true }));
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cx-goal-')));
  const socket = join(directory, 'host');
  const server = createServer();
  const wsServer = new WebSocketServer({ server });
  const clients = new Set(),
    calls = [];
  const state = {
    cwd: await realpath(root),
    threadId: randomUUID(),
    goal: null,
    turns: [],
    active: false,
    activeFlags: [],
    created: false,
    nativePolicy: {
      model: 'fixture-model',
      modelProvider: 'fixture',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: { type: 'workspaceWrite' },
    },
    ...options.state,
  };
  const thread = () => ({
    id: state.threadId,
    cwd: state.cwd,
    status: state.active ? { type: 'active', activeFlags: state.activeFlags } : { type: 'idle' },
    canAcceptDirectInput: true,
  });
  function event(method, params) {
    for (const ws of clients)
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ method, params }));
  }
  wsServer.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', async (bytes) => {
      const message = JSON.parse(bytes);
      calls.push(message);
      const send = (result) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ id: message.id, result }));
      };
      const error = () => {
        if (ws.readyState === ws.OPEN)
          ws.send(
            JSON.stringify({
              id: message.id,
              error: { code: -32601, message: 'private-native-diagnostic-never-echo' },
            }),
          );
      };
      if (!message.method || message.method === 'initialized') return;
      if (options.beforeCall && (await options.beforeCall({ message, state, ws, send, error })))
        return;
      if (state.beforeCall && (await state.beforeCall({ message, state, ws, send, error }))) return;
      if (message.method === 'initialize') {
        send({});
        return;
      }
      if (message.method === 'thread/start') {
        state.created = true;
        if (state.dropThreadAck) {
          ws.terminate();
          return;
        }
        send({ ...state.nativePolicy, cwd: state.cwd, thread: thread() });
      } else if (message.method === 'thread/read') {
        if (state.rejectRead) error();
        else send({ thread: thread() });
      } else if (message.method === 'thread/goal/get') {
        if (state.rejectGoalGet) error();
        else send({ goal: state.goal });
      } else if (message.method === 'thread/goal/set') {
        if (state.rejectGoalSet) {
          error();
          return;
        }
        if (message.params.objective !== undefined) {
          const now = Math.floor(Date.now() / 1000);
          state.goal = {
            threadId: state.threadId,
            objective: message.params.objective,
            status: 'active',
            tokenBudget: message.params.tokenBudget ?? state.hostTokenBudget ?? null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: now,
            updatedAt: now,
          };
          state.active = true;
          if (state.initialTurns) state.turns = state.initialTurns;
        } else if (state.goal) {
          state.goal = {
            ...state.goal,
            status: message.params.status,
            updatedAt: state.goal.updatedAt + 1,
          };
        }
        if (state.afterSet) await state.afterSet({ message, state, ws });
        if (state.dropGoalAck && message.params.objective !== undefined) {
          ws.terminate();
          return;
        }
        send({ goal: state.goal });
        if (state.notifyGoal)
          event('thread/goal/updated', { threadId: state.threadId, goal: state.goal });
      } else if (message.method === 'thread/turns/list') {
        if (state.rejectHistory) {
          error();
          return;
        }
        if (state.pages) {
          const index = message.params.cursor
            ? Number(message.params.cursor.replace('page-', ''))
            : 0;
          send(
            typeof state.pages === 'function' ? state.pages(message.params) : state.pages[index],
          );
          return;
        }
        const offset = message.params.cursor
          ? Number(message.params.cursor.replace('page-', ''))
          : 0;
        const limit = message.params.limit ?? 10;
        const data = state.turns
          .slice(offset, offset + limit)
          .map((turn) =>
            message.params.itemsView === 'notLoaded'
              ? { ...turn, items: [], itemsView: 'notLoaded' }
              : turn,
          );
        send({
          data,
          nextCursor: offset + limit < state.turns.length ? 'page-' + (offset + limit) : null,
          backwardsCursor: null,
        });
      } else if (message.method === 'turn/interrupt') {
        if (state.dropInterrupt) {
          ws.terminate();
          return;
        }
        const target = state.turns.find((turn) => turn.id === message.params.turnId);
        if (!target || target.status !== 'inProgress') {
          error();
          return;
        }
        target.status = 'interrupted';
        state.active = false;
        send({});
        event('turn/completed', { threadId: state.threadId, turn: target });
      } else error();
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  let stopping;
  const stop = () => {
    stopping ??= (async () => {
      for (const ws of clients) ws.terminate();
      await new Promise((resolve) => wsServer.close(resolve));
      await new Promise((resolve) => server.close(resolve));
      await rm(directory, { recursive: true, force: true });
    })();
    return stopping;
  };
  t.after(stop);
  return {
    root,
    socket,
    state,
    calls,
    event,
    clients,
    stop,
    request(id, method, params) {
      for (const ws of clients)
        if (ws.readyState === ws.OPEN)
          ws.send(
            JSON.stringify({
              id,
              method,
              params: { threadId: state.threadId, ...params },
            }),
          );
    },
    complete(turns) {
      state.turns = turns;
      state.active = false;
      state.goal = {
        ...state.goal,
        status: 'complete',
        tokensUsed: 12345,
        timeUsedSeconds: 4000,
        updatedAt: state.goal.updatedAt + 1,
      };
      event('thread/goal/updated', { threadId: state.threadId, goal: state.goal });
      if (turns[0]) event('turn/completed', { threadId: state.threadId, turn: turns[0] });
    },
  };
}
