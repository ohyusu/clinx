import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, chmod, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocketServer } from 'ws';
import { CodexSocket, socketIdentity } from '../dist/codex-socket.js';

test('native diagnostics identify missing sessions without echoing arbitrary response data', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cx-diag-')));
  const socket = join(directory, 's');
  const server = createServer();
  const wss = new WebSocketServer({ server });
  let error = null;
  wss.on('connection', (ws) =>
    ws.on('message', (bytes) => {
      const input = JSON.parse(bytes);
      if (input.id === undefined) return;
      ws.send(
        JSON.stringify(
          input.method === 'initialize' ? { id: input.id, result: {} } : { id: input.id, error },
        ),
      );
    }),
  );
  t.after(async () => {
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  await chmod(socket, 0o600);
  const client = await CodexSocket.connect(await socketIdentity(socket));
  t.after(() => client.close());
  error = {
    code: -32600,
    message: 'no rollout found for thread id private-session',
    data: { secret: 'never-expose' },
  };
  await assert.rejects(client.call('thread/resume', {}), (e) => {
    assert.match(e.message, /no saved history.*nothing was replayed/);
    assert.doesNotMatch(e.message, /private-session|never-expose/);
    return true;
  });
  error = { code: -32600, message: 'thread not loaded: private-session' };
  await assert.rejects(client.call('thread/read', {}), /no saved history/);
  error = { code: -32000, message: 'private document contents', data: { secret: 'never-expose' } };
  await assert.rejects(client.call('turn/start', {}), (e) => {
    assert.match(e.message, /turn\/start, code -32000/);
    assert.doesNotMatch(e.message, /private document|never-expose/);
    return true;
  });
  error = { code: 'private-code', message: 'no rollout found for thread id private-session' };
  await assert.rejects(client.call('turn/start', {}), /turn\/start, code unknown/);
});
