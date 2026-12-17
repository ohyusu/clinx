import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, realpath, chmod, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { investigationFixture } from './investigation-fixtures.mjs';
import { reviewHostTurns, inspectHostTurn, inspectHostInputs } from '../dist/review-host-turns.js';
import { readInvestigation } from '../dist/investigations.js';
import { main } from '../dist/cli.js';

const session = '12345678-1234-4234-8234-123456789abc';
async function native(t, root) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cix-'))),
    socket = join(directory, 's'),
    cwd = await realpath(root),
    server = createServer(),
    wss = new WebSocketServer({ server }),
    clients = new Set(),
    calls = [],
    thread = { id: session, cwd, status: { type: 'idle' } };
  let active;
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (bytes) => {
      const message = JSON.parse(bytes);
      calls.push(message);
      let result;
      if (message.method === 'initialize') result = {};
      if (message.method === 'thread/read') result = { thread };
      if (message.method === 'thread/resume')
        result = {
          thread,
          cwd,
          model: 'original-fixture',
          modelProvider: 'fixture',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandbox: { type: 'workspaceWrite' },
        };
      if (message.method === 'turn/start') {
        active = ws;
        result = { turn: { id: 'investigation-turn', status: 'inProgress' } };
      }
      if (result) ws.send(JSON.stringify({ id: message.id, result }));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await chmod(socket, 0o600);
  const bridge = await reviewHostTurns(root, socket);
  t.after(async () => {
    await bridge.stop();
    for (const ws of clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return {
    bridge,
    calls,
    complete(report) {
      active.send(
        JSON.stringify({
          method: 'item/completed',
          params: {
            threadId: session,
            turnId: 'investigation-turn',
            item: {
              id: 'original-investigation-answer',
              type: 'agentMessage',
              phase: 'final_answer',
              text: '```clinx-investigation\n' + JSON.stringify(report) + '\n```',
            },
          },
        }),
      );
      active.send(
        JSON.stringify({
          method: 'turn/completed',
          params: { threadId: session, turn: { id: 'investigation-turn', status: 'completed' } },
        }),
      );
    },
  };
}
async function completed(root, id) {
  for (let i = 0; i < 100; i++) {
    const state = await inspectHostTurn(root, 'change', id);
    if (state.result) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Synthetic investigation did not finish archiving');
}

// This is an original local protocol fixture, not a real model or quality trial.
test('native investigate preserves exact input through preparation, explicit dispatch, archive, read and recovery', async (t) => {
  const s = await investigationFixture(t),
    host = await native(t, s.root),
    contract = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  const before = host.calls.length;
  await assert.rejects(host.bridge.prepare('change', { session, purpose: 'investigate' }));
  assert.equal(host.calls.length, before, 'Invalid selection never contacts the host');
  const preview = await host.bridge.prepare('change', {
    session,
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  assert.equal(preview.input.focus, 'discover');
  assert.deepEqual(preview.input.investigation, s.prepared.selection);
  assert.equal(preview.contextSummary.purpose, 'investigate');
  assert.match(preview.markdown, /clinx-investigation/);
  assert.doesNotMatch(
    preview.markdown,
    /Associate checks with this work|When existing task authority permits the declared checks/,
  );
  assert.equal(host.calls.filter((call) => call.method === 'turn/start').length, 0);
  assert.equal((await host.bridge.start('change', preview.input)).state, 'submitted');
  const start = host.calls.find((call) => call.method === 'turn/start');
  assert.match(JSON.stringify(start.params.input), /Investigate every selected original question/);
  assert.match(JSON.stringify(start.params.input), /Do not implement, deploy/);
  host.complete({ ...s.report, basisDigest: preview.input.expectedDigest });
  const archived = await completed(s.root, preview.input.id);
  assert.equal(archived.state, 'completed');
  assert.equal(archived.request.input.purpose, 'investigate');
  assert.deepEqual(archived.request.input.investigation, s.prepared.selection);
  assert.equal(archived.outputIssue, null);
  assert.equal((await inspectHostInputs(s.root, 'change', preview.input.id)).state, 'same');
  const report = await readInvestigation(s.root, 'change', preview.input.id);
  assert.equal(report.current, 'current');
  assert.deepEqual(report.input.questions, s.questions);
  assert.deepEqual(report.report.findings, s.report.findings);
  await host.bridge.start('change', preview.input);
  assert.equal(
    host.calls.filter((call) => call.method === 'turn/start').length,
    1,
    'Exact operation recovery never redispatches',
  );
  await assert.rejects(
    host.bridge.start('change', {
      ...preview.input,
      investigation: { ...s.prepared.selection, digest: 'c'.repeat(64) },
    }),
    /different input/,
  );
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), contract);
  await assert.rejects(stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(stat(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
});

async function invoke(argv) {
  let output = '',
    errors = '';
  const stdout = process.stdout.write,
    stderr = process.stderr.write;
  process.stdout.write = (value) => {
    output += String(value);
    return true;
  };
  process.stderr.write = (value) => {
    errors += String(value);
    return true;
  };
  try {
    return {
      code: await main(argv),
      get output() {
        return output && JSON.parse(output);
      },
      get errors() {
        return errors;
      },
    };
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
}
test('installed-style command arguments preserve investigation purpose and original input without host execution', async (t) => {
  const s = await investigationFixture(t),
    base = ['--json', '--root', s.root, 'task'];
  const handoff = await invoke([
    ...base,
    'handoff',
    'change',
    '--purpose',
    'investigate',
    '--investigation',
    JSON.stringify(s.prepared.selection),
  ]);
  assert.equal(handoff.code, 0, handoff.errors);
  assert.equal(handoff.output.focus, 'discover');
  assert.deepEqual(handoff.output.investigation, s.prepared.selection);
  const terminal = await invoke([
    ...base,
    'continue',
    'change',
    '--host',
    'codex',
    '--session',
    session,
    '--purpose',
    'investigate',
    '--investigation',
    JSON.stringify(s.prepared.selection),
  ]);
  assert.equal(terminal.code, 0, terminal.errors);
  assert.deepEqual(terminal.output.input.investigation, s.prepared.selection);
  assert.equal(terminal.output.input.focus, 'discover');
  const invalid = await invoke([...base, 'handoff', 'change', '--purpose', 'investigate']);
  assert.notEqual(invalid.code, 0);
  await assert.rejects(stat(join(s.root, '.clinx/browser-host-operations')), { code: 'ENOENT' });
});
