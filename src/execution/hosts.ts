import { StringDecoder } from 'node:string_decoder';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { Channel, RunOptions, RunResult } from '../runner.js';
import { hostIdentifier, type Request } from './model.js';

export const executionHosts = [
  {
    host: 'command',
    transport: 'local argv',
    identityEvidence: 'local process group',
    canQuery: 'local receipt',
    canCancel: 'signal group',
    canResume: false,
    canApprove: false,
  },
  {
    host: 'codex',
    transport: 'app-server stdio v2',
    identityEvidence: 'thread and turn',
    canQuery: 'thread/read for a retained turn',
    canCancel: 'signal group',
    canResume: 'explicit reviewed inactive thread',
    canApprove: 'one command or shown patch on the same connection',
  },
  {
    host: 'claude',
    transport: 'print stream-json',
    identityEvidence: 'selected session and result',
    canQuery: 'local receipt',
    canCancel: 'signal group',
    canResume: false,
    canApprove: false,
  },
].map((host) => ({
  ...host,
  idempotencyScope: 'local state, work and operation only',
  installed: 'not-checked',
}));

type Events = {
  progress: (message: string, session?: string, turn?: string) => void;
  ask: (kind: string, detail: string, data: unknown) => void;
};
type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Expected host object');
  return value as RecordValue;
}
function identifier(value: unknown) {
  return hostIdentifier.parse(value);
}
function message(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing host message');
  return value;
}
const packet = (data: unknown) => JSON.stringify(data) + '\n';

type WireTurn = 'completed' | 'failed' | 'interrupted' | 'inProgress';
type History = { id: string; status: WireTurn }[];
function checkedHistory(thread: RecordValue) {
  if (!Array.isArray(thread.turns)) throw Error('No turn history');
  const seen = new Set<string>();
  const turns: History = thread.turns.map((item) => {
    const turn = object(item);
    const id = identifier(turn.id);
    if (seen.has(id)) throw Error('Ambiguous host history');
    seen.add(id);
    const status = turn.status;
    if (
      status !== 'completed' &&
      status !== 'failed' &&
      status !== 'interrupted' &&
      status !== 'inProgress'
    )
      throw Error('Unknown turn status');
    if (status === 'completed' && turn.error != null) throw Error('Contradictory host result');
    return { id, status };
  });
  // A newly connected app-server reports historical threads as notLoaded.
  // There is no global lock against activity in another native client.
  const type = thread.status === undefined ? null : object(thread.status).type;
  const idle =
    (type === 'idle' || type === 'notLoaded') && turns.every((t) => t.status !== 'inProgress');
  return { turns, type, idle };
}
export class HostProtocol {
  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';
  private conversation = '';
  private dispatched = false;
  private prior: History | undefined;
  private observation: { state: WireTurn; latest: boolean; idle: boolean } | undefined;
  readback() {
    return this.observation;
  }
  private turn = '';
  private expected = 1;
  private finished = false;
  private ok = false;
  private text = '';
  private pending: { channel: Channel; id: string | number } | null = null;
  private readonly seen = new Set<string>();
  private readonly patches = new Map<string, unknown>();
  private readonly claudeId = randomUUID();
  constructor(
    private readonly input: Pick<
      Request,
      'host' | 'cwd' | 'session' | 'prompt' | 'priorTurn' | 'args' | 'additionalWriteRoots'
    >,
    private readonly events: Events,
    private readonly query?: { session: string; turn: string },
  ) {}
  transport(): Pick<RunOptions, 'args' | 'onStart' | 'onData'> {
    if (this.input.host === 'command') return { args: this.input.args };
    const codex = this.input.host === 'codex';
    return {
      args: codex
        ? ['app-server', '--stdio']
        : [
            '-p',
            '--input-format',
            'text',
            '--output-format',
            'stream-json',
            '--verbose',
            '--permission-mode',
            'default',
            '--strict-mcp-config',
            '--tools',
            'Read,Glob,Grep,Edit,Write',
            ...(this.input.additionalWriteRoots
              ? ['--add-dir', ...this.input.additionalWriteRoots]
              : []),
            '--session-id',
            this.claudeId,
          ],
      onStart: (channel) => {
        this.events.progress('connected');
        if (codex)
          this.rpc(channel, 1, 'initialize', {
            clientInfo: { name: 'clinx', title: 'clinx', version: '1.0.0' },
          });
        else {
          this.dispatched = true;
          channel.send(this.input.prompt! + '\n');
          channel.end();
        }
      },
      onData: (chunk, channel) => {
        this.buffer += this.decoder.write(chunk);
        let end;
        while ((end = this.buffer.indexOf('\n')) !== -1) {
          const line = this.buffer.slice(0, end).trim();
          this.buffer = this.buffer.slice(end + 1);
          if (!line) continue;
          const data = object(JSON.parse(line));
          if (codex) this.codex(data, channel);
          else this.claude(data);
        }
      },
    };
  }
  private rpc(channel: Channel, id: number, method: string, params: RecordValue) {
    this.expected = id;
    channel.send(packet({ id, method, params }));
  }
  private claude(data: RecordValue) {
    if (data.session_id !== this.claudeId) throw Error('Mismatched session');
    if (data.type === 'system' && data.subtype === 'init') {
      this.conversation = this.claudeId;
      this.events.progress('session-confirmed', this.conversation);
    } else if (data.type === 'result') {
      if (!this.conversation || this.finished) throw Error('Unexpected result');
      this.finished = true;
      this.ok =
        data.subtype === 'success' &&
        data.is_error === false &&
        Array.isArray(data.permission_denials) &&
        data.permission_denials.length === 0;
      this.text = typeof data.result === 'string' ? data.result : '';
      this.events.progress('result-received', this.conversation);
    }
  }
  private readTurn(thread: RecordValue, channel: Channel) {
    const { turns, idle } = checkedHistory(thread);
    const turn = turns.find((t) => t.id === this.query!.turn);
    if (!turn) throw Error('No unique original turn');
    this.observation = { state: turn.status, latest: turn === turns.at(-1), idle };
    this.ok = true;
    this.finished = true;
    this.text = String(turn.status);
    channel.end('readback');
  }
  private reply(data: RecordValue, channel: Channel) {
    if (!this.expected || data.id !== this.expected || this.finished)
      throw Error('Mismatched reply');
    if ('error' in data) {
      if ('result' in data) throw Error('Ambiguous host response');
      object(data.error);
      this.finished = true;
      this.ok = false;
      this.text = 'Host rejected a protocol request';
      channel.end();
      return;
    }
    const result = object(data.result);
    const cwd = this.input.cwd;
    const target = this.query?.session ?? this.input.session;
    switch (this.expected) {
      case 1:
        channel.send(packet({ method: 'initialized' }));
        if (this.query && !target) throw Error('Missing original query target');
        if (target) this.rpc(channel, 2, 'thread/read', { threadId: target, includeTurns: true });
        else
          this.rpc(channel, 3, 'thread/start', {
            cwd,
            approvalPolicy: 'untrusted',
            approvalsReviewer: 'user',
            sandbox: 'workspace-write',
          });
        break;
      case 2: {
        const thread = object(result.thread);
        if (thread.id !== target || thread.cwd !== cwd)
          throw Error('Mismatched thread or working directory');
        if (this.query) {
          this.readTurn(thread, channel);
          return;
        }
        const { turns, idle } = checkedHistory(thread);
        if (!idle || (this.input.priorTurn && turns.at(-1)?.id !== this.input.priorTurn))
          throw Error('Active or changed thread');
        this.prior = turns;
        this.rpc(channel, 3, 'thread/resume', {
          threadId: target,
          cwd,
          approvalPolicy: 'untrusted',
          approvalsReviewer: 'user',
          sandbox: 'workspace-write',
        });
        break;
      }
      case 3: {
        const thread = object(result.thread);
        const policy = object(result.sandbox);
        if (
          (target && thread.id !== target) ||
          result.cwd !== cwd ||
          thread.cwd !== cwd ||
          result.approvalPolicy !== 'untrusted' ||
          result.approvalsReviewer !== 'user' ||
          !['workspaceWrite', 'readOnly'].includes(String(policy.type)) ||
          policy.networkAccess === true ||
          (Array.isArray(policy.writableRoots) && policy.writableRoots.some((path) => path !== cwd))
        )
          throw Error('Unexpected host scope');
        if (target) {
          const { turns, type, idle } = checkedHistory(thread);
          if (
            !idle ||
            type !== 'idle' ||
            !this.prior ||
            JSON.stringify(turns) !== JSON.stringify(this.prior)
          )
            throw Error('Thread changed during resume');
        }
        if (this.input.additionalWriteRoots && policy.type !== 'workspaceWrite')
          throw Error('Native host did not confirm workspace write access');
        this.conversation = identifier(thread.id);
        this.events.progress('session-confirmed', this.conversation);
        this.dispatched = true;
        this.rpc(channel, 4, 'turn/start', {
          threadId: this.conversation,
          ...(this.input.additionalWriteRoots
            ? {
                sandboxPolicy: {
                  ...policy,
                  type: 'workspaceWrite',
                  networkAccess: false,
                  writableRoots: [...this.input.additionalWriteRoots],
                },
              }
            : {}),
          input: [{ type: 'text', text: this.input.prompt, text_elements: [] }],
        });
        break;
      }
      case 4: {
        const turn = object(result.turn);
        this.turn = identifier(turn.id);
        if (this.prior?.some((t) => t.id === this.turn)) throw Error('Reused a previous turn');
        this.expected = 0;
        this.events.progress('turn-confirmed', this.conversation, this.turn);
        break;
      }
    }
  }
  private codex(data: RecordValue, channel: Channel) {
    if (data.id !== undefined && data.method === undefined) {
      this.reply(data, channel);
      return;
    }
    if (this.finished) {
      if (data.id !== undefined) throw Error('Unexpected request after turn');
      return;
    }
    if (!data.params) return;
    const params = object(data.params);
    if (data.id !== undefined) {
      if (
        this.query ||
        this.pending ||
        !this.turn ||
        params.threadId !== this.conversation ||
        params.turnId !== this.turn
      )
        throw Error('Unexpected host approval scope');
      const id =
        typeof data.id === 'number' && Number.isSafeInteger(data.id)
          ? data.id
          : identifier(data.id);
      if (this.seen.has(String(id))) throw Error('Repeated host approval');
      this.seen.add(String(id));
      const itemId = identifier(params.itemId);
      let detail: string;
      if (
        data.method === 'item/commandExecution/requestApproval' &&
        typeof params.cwd === 'string' &&
        realpathSync(params.cwd) === this.input.cwd &&
        !params.networkApprovalContext
      ) {
        detail = JSON.stringify({
          cwd: params.cwd,
          command: message(params.command),
          reason: params.reason,
        });
      } else if (
        data.method === 'item/fileChange/requestApproval' &&
        !params.grantRoot &&
        this.patches.has(itemId)
      ) {
        detail = JSON.stringify({ changes: this.patches.get(itemId), reason: params.reason });
      } else throw Error('Unsupported host approval');
      if (detail.length > 16384) throw Error('Host request too large to display');
      this.pending = { channel, id };
      this.events.ask(String(data.method), detail, data);
      return;
    }
    if (data.method === 'turn/completed') {
      const turn = object(params.turn);
      if (
        !this.turn ||
        params.threadId !== this.conversation ||
        turn.id !== this.turn ||
        (turn.status !== 'completed' &&
          turn.status !== 'failed' &&
          turn.status !== 'interrupted') ||
        (turn.status === 'completed' && turn.error != null) ||
        this.pending
      )
        throw Error('Unexpected turn completion');
      this.finished = true;
      this.ok = turn.status === 'completed' && !turn.error;
      this.events.progress('result-received');
      channel.end();
      return;
    }
    if (!this.turn || params.threadId !== this.conversation || params.turnId !== this.turn) return;
    if (data.method === 'item/started' || data.method === 'item/completed') {
      const item = object(params.item);
      if (
        item.type === 'fileChange' &&
        data.method === 'item/started' &&
        Array.isArray(item.changes) &&
        item.changes.length
      )
        this.patches.set(identifier(item.id), item.changes);
      if (data.method === 'item/completed' && item.type === 'agentMessage')
        this.text = message(item.text);
    }
  }
  answer(decision: 'allow' | 'deny') {
    if (!this.pending) throw Error('Lost original approval channel');
    const { channel, id } = this.pending;
    this.pending = null;
    channel.send(packet({ id, result: { decision: decision === 'allow' ? 'accept' : 'decline' } }));
  }
  result(outcome: RunResult): RunResult {
    if (this.input.host === 'command') return outcome;
    // A nonzero exit from a host subprocess is not a definitive reply from
    // an already dispatched turn. Keep the original operation quarantined.
    if (this.dispatched && !this.finished && outcome.state === 'failed')
      return {
        ...outcome,
        stdout: this.text,
        state: 'unknown',
        reason: 'Host exited without a matching terminal result. Check the original operation.',
      };
    const state =
      outcome.state !== 'completed'
        ? outcome.state
        : !this.finished || this.buffer.trim()
          ? 'unknown'
          : this.ok
            ? 'completed'
            : 'failed';
    return {
      ...outcome,
      stdout: this.text,
      state,
      reason:
        outcome.state !== 'completed'
          ? outcome.reason
          : state === 'unknown'
            ? 'No complete matching host result'
            : state === 'failed'
              ? 'Host request failed or was denied'
              : this.query
                ? 'Original turn status read'
                : 'Host result observed. Execution alone does not establish correctness.',
    };
  }
}
