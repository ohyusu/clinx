import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import WebSocket from 'ws';
import { canonical } from './files.js';
import { version } from './version.js';

export type NativeMessage = Record<string, unknown>;
export async function socketIdentity(path: string) {
  if (!isAbsolute(path) || /[:?#%\u0000-\u0020\u007f]/.test(path))
    throw new Error('Use an absolute Unix socket path without URL delimiters or whitespace');
  const info = await lstat(path);
  if (!info.isSocket() || info.isSymbolicLink() || (await realpath(path)) !== path)
    throw new Error('Codex endpoint must be a canonical Unix socket, without symlinks');
  if (process.getuid?.() !== info.uid || (info.mode & 0o077) !== 0)
    throw new Error('Codex socket must be owned by this user and inaccessible to group/others');
  return { path, dev: info.dev, ino: info.ino, uid: info.uid };
}
export type SocketIdentity = Awaited<ReturnType<typeof socketIdentity>>;
export function object(value: unknown): NativeMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Malformed native object');
  return value as NativeMessage;
}
export class CodexSocket {
  private ws: WebSocket;
  private next = 0;
  private pending = new Map<
    number,
    {
      resolve: (x: unknown) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      method: string;
    }
  >();
  private ended = false;
  onMessage: (message: NativeMessage) => void = () => {};
  onDisconnect: (reason: string) => void = () => {};
  private constructor(
    readonly identity: SocketIdentity,
    maxPayloadBytes: number,
  ) {
    this.ws = new WebSocket(`ws+unix:${identity.path}:/`, {
      handshakeTimeout: 5000,
      maxPayload: maxPayloadBytes,
      perMessageDeflate: false,
      followRedirects: false,
    });
    this.ws.on('error', () => this.fail('Native socket transport failed'));
    this.ws.on('close', () =>
      this.fail('Native socket disconnected; inspect native history before further action'),
    );
    this.ws.on('message', (bytes, binary) => {
      try {
        if (binary) throw new Error('Unexpected binary native message');
        const value = object(JSON.parse(bytes.toString()));
        if (typeof value.method === 'string') this.onMessage(value);
        else {
          const call = typeof value.id === 'number' ? this.pending.get(value.id) : undefined;
          if (!call) throw new Error('Unexpected native response identity');
          this.pending.delete(value.id as number);
          clearTimeout(call.timer);
          if ('error' in value) {
            const rejection =
              value.error && typeof value.error === 'object'
                ? (value.error as Record<string, unknown>)
                : {};
            const code = Number.isSafeInteger(rejection.code) ? String(rejection.code) : 'unknown';
            const method = /^[a-zA-Z0-9/_-]{1,80}$/.test(call.method) ? call.method : 'unknown';
            // Never echo arbitrary native diagnostic data, which may contain paths,
            // prompt content or credentials. Map only observed lifecycle failures.
            const missingSession =
              ['thread/read', 'thread/resume'].includes(method) &&
              typeof rejection.message === 'string' &&
              /^(?:thread not loaded: |no rollout found for thread id )/.test(rejection.message);
            call.reject(
              new Error(
                missingSession
                  ? 'Native session has no saved history or is no longer loaded. Inspect existing sessions before explicitly creating another; nothing was replayed.'
                  : `Native host rejected request (${method}, code ${code}); inspect its configuration/history`,
              ),
            );
          } else if ('result' in value) call.resolve(value.result);
          else {
            call.reject(new Error('Missing native result'));
            throw new Error('Malformed native response');
          }
        }
      } catch (error) {
        this.fail(String(error));
      }
    });
  }
  static async connect(
    expected: SocketIdentity,
    options: {
      experimentalApi?: boolean;
      maxPayloadBytes?: number;
      onMessage?: (message: NativeMessage) => void;
    } = {},
  ) {
    const maxPayloadBytes = options.maxPayloadBytes ?? 1024 * 1024;
    if (
      !Number.isSafeInteger(maxPayloadBytes) ||
      maxPayloadBytes < 1024 * 1024 ||
      maxPayloadBytes > 16 * 1024 * 1024
    )
      throw new Error('Native response buffer must be between 1 MiB and 16 MiB');
    if (canonical(await socketIdentity(expected.path)) !== canonical(expected))
      throw new Error('Native socket identity changed; restart review with the intended endpoint');
    const client = new CodexSocket(expected, maxPayloadBytes);
    if (options.onMessage) client.onMessage = options.onMessage;
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = () => reject(new Error('Cannot connect to configured native socket'));
        client.ws.once('error', fail);
        client.ws.once('close', fail);
        client.ws.once('open', () => {
          client.ws.off('error', fail);
          client.ws.off('close', fail);
          resolve();
        });
      });
      if (canonical(await socketIdentity(expected.path)) !== canonical(expected))
        throw new Error('Native socket identity changed during connection');
      // Unsolicited requests during connection/preparation cannot grant permissions.
      if (!options.onMessage)
        client.onMessage = (m) => {
          if ('id' in m) client.unsupported(m.id);
        };
      await client.call('initialize', {
        clientInfo: { name: 'clinx_local_review', version },
        ...(options.experimentalApi ? { capabilities: { experimentalApi: true } } : {}),
      });
      client.send({ method: 'initialized', params: {} });
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }
  send(message: unknown) {
    const data = JSON.stringify(message);
    if (this.ended || this.ws.readyState !== WebSocket.OPEN)
      throw new Error('Native connection is closed');
    if (Buffer.byteLength(data) > 256 * 1024 || this.ws.bufferedAmount > 256 * 1024)
      throw new Error('Native output budget exceeded');
    this.ws.send(data, (error) => {
      if (error) this.fail('Native send failed; delivery may be unknown');
    });
  }
  call(method: string, params: unknown): Promise<unknown> {
    if (this.ended || this.ws.readyState !== WebSocket.OPEN)
      return Promise.reject(new Error('Native connection is closed'));
    if (this.pending.size >= 8)
      return Promise.reject(new Error('Too many pending native requests'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.fail('Native response timed out; delivery may be unknown'),
        15000,
      );
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.send({ id, method, params });
      } catch (e) {
        this.fail(String(e));
      }
    });
  }
  unsupported(id: unknown) {
    this.send({
      id,
      error: { code: -32601, message: 'Request unsupported by this client; no permission granted' },
    });
  }
  close() {
    this.fail('Review connection closed; native turn is not automatically interrupted');
  }
  private fail(reason: string) {
    if (this.ended) return;
    this.ended = true;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(reason));
    }
    this.pending.clear();
    this.ws.terminate();
    this.onDisconnect(reason);
  }
}
