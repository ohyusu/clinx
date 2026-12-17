import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, readdir, readFile, chmod, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bin, fixture, cli, put, json } from './helpers.mjs';
import { startReview } from '../dist/review.js';

async function start(t, root, args = [], machine = true) {
  const child = spawn(
    process.execPath,
    [bin, 'workbench', '--root', root, ...(machine ? ['--json'] : []), ...args],
    { cwd: tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const closed = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await closed;
      clearTimeout(timer);
    }
  });
  let output = '',
    errors = '';
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Workbench startup timed out: ' + errors)), 15000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(Error('Workbench startup failed: ' + errors));
    });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timer);
        resolve(output.split('\n')[0]);
      }
    });
  });
  const startup = machine
    ? JSON.parse(first)
    : { url: first.match(/http:\/\/127\.0\.0\.1:[0-9]+\/[^\s]*/)[0] };
  const url = new URL(startup.url),
    headers = {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
      Origin: url.origin,
      'Content-Type': 'application/json',
    };
  return {
    startup,
    output: () => output,
    closed,
    child,
    origin: url.origin,
    headers,
    async call(path, value, overrides = {}) {
      const response = await fetch(url.origin + path, {
        method: value === undefined ? 'GET' : 'POST',
        headers: { ...headers, ...overrides },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      });
      return { status: response.status, data: await response.json() };
    },
  };
}

test('workbench starts without configuration and supports reviewed setup and requirement intake without execution', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'clinx-workbench-'));
  await put(join(root, 'src/example.txt'), 'original project content');
  await json(join(root, 'package.json'), { scripts: { test: 'node must-not-run.js' } });
  const before = await readdir(root),
    server = await start(t, root);
  assert.equal(server.startup.mode, 'workbench');
  assert.equal(server.startup.taskId, null);
  assert.equal(server.startup.allowLocalHostStart, process.platform !== 'win32');
  for (const capability of [
    'allowFeedback',
    'allowTaskWrites',
    'allowWorkspaceSetup',
    'allowSourceRegistration',
    'allowSourceRelocation',
    'allowCheckWrites',
    'allowAttachments',
  ])
    assert.equal(server.startup[capability], true, capability);
  for (const capability of ['allowChecks', 'allowHostRead', 'allowHostTurns', 'allowHostCreate'])
    assert.equal(server.startup[capability], false, capability);
  assert.deepEqual(await readdir(root), before);
  const entry = await server.call('/api/workspace/entry');
  assert.equal(entry.data.workspace.state, 'absent');
  assert.equal(entry.data.allowWorkspaceSetup, true);
  const setup = { name: 'original-project', sources: [{ id: 'main', path: '.', inputs: ['src'] }] };
  const preview = await server.call('/api/workspace/preview', setup);
  assert.equal(preview.status, 200);
  assert.deepEqual(await readdir(root), before);
  const save = await server.call('/api/workspace', { setup, expectedDigest: preview.data.digest });
  assert.equal(save.status, 200);
  const agreement = await server.call('/api/agreement');
  const intake = {
    expectedConfigDigest: agreement.data.workspace.configDigest,
    expectedContractDigest: null,
    intake: {
      id: 'reading-sync',
      text: 'Keep the reading list synchronized after retry.',
      sources: ['main'],
      locale: 'en',
    },
  };
  assert.equal(
    (await server.call('/api/tasks', intake, { Origin: 'http://outside.test' })).status,
    403,
  );
  assert.equal((await server.call('/api/tasks', intake, { Authorization: '' })).status, 401);
  const created = await server.call('/api/tasks', intake);
  assert.equal(created.status, 200);
  const task = (await server.call('/tasks/reading-sync/api/agreement')).data.task;
  assert.equal(task.mode, 'design');
  assert.equal(task.intake.text, intake.intake.text);
  assert.deepEqual(task.authority, []);
  assert.equal((await server.call('/tasks/reading-sync/api/executions', {})).status, 403);
  assert.equal(
    (await server.call('/tasks/reading-sync/api/host-session-creations', {})).status,
    403,
  );
  assert.equal(await readFile(join(root, 'src/example.txt'), 'utf8'), 'original project content');
  assert.equal((await readdir(join(root, '.clinx'))).includes('runs'), false);
  server.child.kill('SIGTERM');
  assert.deepEqual(await server.closed, [0, null]);
  await assert.rejects(fetch(server.origin));
});

test('workbench enables check execution only on explicit opt-in without executing on startup or preview', async (t) => {
  const root = await fixture(),
    server = await start(t, root, ['--allow-checks']);
  assert.equal(server.startup.allowChecks, true);
  const view = await server.call('/tasks/change/api/delivery');
  assert.equal(view.status, 200);
  assert.equal((await server.call('/tasks/change/api/executions', {})).status, 400);
  assert.equal((await readdir(root)).includes('.clinx'), false);
});

test('workbench socket option enables native actions without contacting the host on startup', async (t) => {
  const root = await fixture(),
    dir = await realpath(await mkdtemp(join(tmpdir(), 'cw-'))),
    socket = join(dir, 's');
  let connections = 0;
  const native = createServer((client) => {
    connections++;
    client.destroy();
  });
  await new Promise((resolve) => native.listen(socket, resolve));
  await chmod(socket, 0o600);
  t.after(() => new Promise((resolve) => native.close(resolve)));
  const server = await start(t, root, ['--codex-socket', socket]);
  assert.equal(server.startup.allowHostTurns, true);
  assert.equal(server.startup.allowHostCreate, true);
  assert.equal(server.startup.allowChecks, false);
  assert.equal(server.startup.allowHostRead, false);
  const info = await server.call('/tasks/change/api/host-turns');
  assert.equal(info.data.endpoint, socket);
  assert.equal(info.data.allowCreate, true);
  assert.equal(connections, 0);
});

test('workbench rejects task IDs, review-only flags, invalid ports and non-socket endpoints', async () => {
  const root = await fixture();
  for (const args of [
    ['change'],
    ['--allow-feedback'],
    ['--receipt', 'receipt.json'],
    ['--port', '65536'],
    ['--codex-socket', join(root, 'src/input.txt')],
  ]) {
    const result = cli(root, 'workbench', ...args);
    assert.notEqual(result.status, 0);
    assert.match(result.err, /USAGE|Unix socket|port/);
  }
  assert.equal((await readdir(root)).includes('.clinx'), false);
});

test('workbench human startup explains editing, command execution and AI connection in the selected language', async (t) => {
  const root = await fixture(),
    server = await start(t, root, [], false);
  assert.match(server.output(), /clinx 工作台：/);
  assert.match(server.output(), /本地编辑：已启用/);
  assert.match(server.output(), /工程检查：未启用/);
  assert.match(server.output(), /可在 AI 连接页点击连接本机 Codex/);
  for (const path of [
    '/',
    '/app/projects?view=active',
    '/legacy',
    '/new',
    '/workspace',
    '/tasks/change/',
    '/tasks/change/work',
    '/tasks/change/investigation',
    '/tasks/change/results',
  ]) {
    assert.match(
      await (await fetch(server.origin + path)).text(),
      /<html\b[^>]*\blang="zh-CN"(?:\s|>)/,
      path,
    );
  }
  const english = await start(t, root, ['--locale', 'en'], false);
  assert.match(english.output(), /clinx workbench:/);
  for (const path of ['/', '/app/projects', '/legacy', '/tasks/change/work']) {
    assert.match(
      await (await fetch(english.origin + path)).text(),
      /<html\b[^>]*\blang="en"(?:\s|>)/,
      path,
    );
  }
});

test('visual AI setup is independently enabled from the workbench command without contacting a host', async (t) => {
  const root = await fixture();
  const workbench = await start(t, root, ['--allow-host-setup']);
  assert.equal(workbench.startup.allowHostSetup, true);
  assert.equal(workbench.startup.allowHostTurns, false);
  assert.equal(workbench.startup.allowHostCreate, false);
  const response = await fetch(workbench.origin + '/api/host-connection', {
    headers: workbench.headers,
  });
  const status = await response.json();
  assert.equal(status.allowSetup, true);
  assert.equal(status.enabled, false);
  assert.equal(status.endpoint, null);
  assert.equal(status.attempt, null);
});

test('in-place local startup is a workbench action with independent authentication, origin and input checks', async (t) => {
  const root = await fixture(),
    workbench = await start(t, root),
    review = await startReview(root, undefined, { allowHostSetup: true });
  t.after(() => review.stop());
  const status = await workbench.call('/api/host-connection');
  assert.equal(status.data.allowLocalStart, process.platform !== 'win32');
  assert.equal(status.data.localAttempt, null);
  assert.equal(status.data.enabled, false);
  assert.equal(status.data.localProcess, undefined);
  assert.equal(workbench.startup.ownsCodexHost, false);
  const path = '/api/host-connection/local';
  assert.equal((await workbench.call(path, {}, { Authorization: '' })).status, 401);
  assert.equal(
    (await workbench.call(path, {}, { Origin: 'http://unrelated.invalid' })).status,
    403,
  );
  const noOrigin = { ...workbench.headers };
  delete noOrigin.Origin;
  assert.equal(
    (await fetch(workbench.origin + path, { method: 'POST', headers: noOrigin, body: '{}' }))
      .status,
    403,
  );
  assert.equal((await workbench.call(path, { id: 'invalid' })).status, 400);
  assert.equal(
    (
      await workbench.call(path, {
        id: '10000000-0000-4000-8000-000000000001',
        executable: 'must-not-run',
      })
    ).status,
    400,
  );
  const reviewHeaders = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(review.url).hash.slice(1)).get('token'),
    Origin: review.origin,
    'Content-Type': 'application/json',
  };
  assert.equal(
    (await fetch(review.origin + path, { method: 'POST', headers: reviewHeaders, body: '{}' }))
      .status,
    403,
  );
  assert.equal(
    (await (await fetch(review.origin + '/api/host-connection', { headers: reviewHeaders })).json())
      .allowLocalStart,
    false,
  );
  const after = await workbench.call('/api/host-connection');
  assert.equal(after.data.localAttempt, null);
  assert.equal(after.data.endpoint, null);
});
