import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { fixture, put, json, cli } from './helpers.mjs';
import { reviewHostTurns, inspectHostTurn } from '../dist/review-host-turns.js';
import { hostSessionScopes } from '../dist/host-sessions.js';
import { inspectHostSessionCreation } from '../dist/host-session-create.js';
import { socketIdentity } from '../dist/codex-socket.js';
import { startReview } from '../dist/review.js';
import { addFeedback, listFeedback, updateFeedback } from '../dist/feedback.js';
import { canonical, sha256 } from '../dist/files.js';
import {
  createProductResource,
  readProductResourceDetail,
  updateProductResource,
} from '../dist/product-catalog.js';
import { captureProductResource, projectCatalogSkill } from '../dist/product-resource-adapters.js';
import { previewMaterialAdoption, decideProductMaterial } from '../dist/product-materials.js';
import { taskNativeSkillChoices } from '../dist/task-native-skills.js';
import {
  readNativeSkillReadObservation,
  removeNativeSkillReadObservation,
  NativeSkillReadCollector,
} from '../dist/native-skill-observation.js';
import { configureActivity, captureActivity, activityReport } from '../dist/activity-ledger.js';
import { productMaterialRoute } from '../dist/product-material-routes.js';

const session = '12345678-1234-4234-8234-123456789abc',
  turn = 'turn-1';
async function native(root, mode = 'normal') {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ch-'))),
    socket = join(dir, 's');
  const server = createServer(),
    wss = new WebSocketServer({ server }),
    calls = [],
    clients = new Set();
  const state = {
    mode,
    policy: 'on-request',
    cwd: await realpath(root),
    count: 0,
    current: undefined,
  };
  const send = (ws, data) => ws.send(JSON.stringify(data));
  wss.on('connection', (ws) => {
    clients.add(ws);
    state.connections = (state.connections || 0) + 1;
    ws.on('close', () => clients.delete(ws));
    ws.on('message', async (bytes) => {
      const m = JSON.parse(bytes);
      calls.push(m);
      if ('result' in m && state.onReply) await state.onReply(m, ws);
      if (m.method === 'initialize') {
        if (state.beforeInitialize) await state.beforeInitialize();
        if (state.mode === 'initialize-lost') {
          ws.terminate();
          return;
        }
        send(ws, { id: m.id, result: {} });
      }
      const thread = {
        id: session,
        cwd: state.cwd,
        status: { type: ['active', 'notLoaded'].includes(state.mode) ? state.mode : 'idle' },
        canAcceptDirectInput: null,
      };
      if (m.method === 'thread/read') {
        if (state.mode === 'new-empty' && state.freshClient?.readyState !== 1) {
          send(ws, { id: m.id, error: { code: -32600, message: 'thread not loaded' } });
          return;
        }
        if (state.beforeRead) await state.beforeRead();
        send(ws, { id: m.id, result: { thread } });
      }
      if (m.method === 'thread/list') {
        if (state.beforeList) await state.beforeList();
        const item = {
          ...thread,
          name: 'Original <script>literal</script>',
          updatedAt: 1790000000,
        };
        send(ws, {
          id: m.id,
          result: {
            data: state.listData ?? [item],
            nextCursor: m.params.cursor ? null : 'next-page',
          },
        });
      }
      if (m.method === 'thread/start') {
        state.freshClient = ws;
        if (state.mode === 'fresh-many') thread.id = randomUUID();
        if (state.onCreate) await state.onCreate(m);
        if (state.mode === 'create-lost') {
          ws.terminate();
          return;
        }
        send(ws, {
          id: m.id,
          result: {
            cwd: state.cwd,
            model: 'fixture-model',
            modelProvider: 'fixture',
            approvalPolicy: state.policy,
            approvalsReviewer: 'user',
            sandbox: { type: 'workspaceWrite' },
            thread: { ...thread, ...(state.mode === 'create-wrong' ? { cwd: '/different' } : {}) },
          },
        });
      }
      if (m.method === 'thread/resume') {
        if (state.mode === 'new-empty') {
          send(ws, {
            id: m.id,
            error: { code: -32600, message: 'no rollout found for thread id' },
          });
          return;
        }
        if (state.mode === 'notLoaded') {
          state.mode = 'normal';
          thread.status.type = 'idle';
        }
        send(ws, {
          id: m.id,
          result: {
            thread,
            cwd: state.cwd,
            model: 'fixture-model',
            modelProvider: 'fixture',
            approvalPolicy: state.policy,
            approvalsReviewer: 'user',
            sandbox: { type: 'workspaceWrite' },
          },
        });
      }
      if (m.method === 'skills/list') {
        if (state.beforeSkills) await state.beforeSkills(m);
        send(ws, {
          id: m.id,
          result: state.skillResponse ?? {
            data: [{ cwd: state.cwd, skills: state.skillRows ?? [], errors: [] }],
          },
        });
      }
      if (m.method === 'turn/start') {
        if (state.mode === 'new-empty') {
          assert.equal(ws, state.freshClient);
          state.mode = 'normal';
        }
        state.count++;
        state.current = ws;
        if (state.onStart) await state.onStart(m);
        if (state.mode === 'lost') {
          ws.terminate();
          return;
        }
        if (state.mode === 'early')
          send(ws, {
            method: 'turn/completed',
            params: { threadId: session, turn: { id: turn, status: 'completed', error: null } },
          });
        send(ws, { id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
      }
      if (m.method === 'turn/interrupt') {
        send(ws, { id: m.id, result: {} });
        send(ws, {
          method: 'turn/completed',
          params: { threadId: session, turn: { id: turn, status: 'interrupted' } },
        });
      }
    });
  });
  await new Promise((r) => server.listen(socket, r));
  await chmod(socket, 0o600);
  return {
    socket,
    state,
    calls,
    send: (m) => send(state.current, m),
    async close() {
      for (const c of clients) c.terminate();
      await new Promise((r) => wss.close(r));
      await new Promise((r) => server.close(r));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
async function setup(t, mode, allowCreate = false) {
  const root = await fixture(),
    host = await native(root, mode),
    bridge = await reviewHostTurns(root, host.socket, allowCreate);
  t.after(async () => {
    await bridge.stop();
    await host.close();
  });
  return { root, host, bridge };
}
async function waitFor(fn) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for native state');
}
const approval = (id = 'approval', extra = {}) => ({
  id,
  method: 'item/commandExecution/requestApproval',
  params: {
    threadId: session,
    turnId: turn,
    itemId: 'command-1',
    command: 'original-fixture-command',
    cwd: '/fixture',
    ...extra,
  },
});

test('browser continuation previews effective policy, submits one bound handoff and persists completion', async (t) => {
  const { root, host, bridge } = await setup(t);
  const p = await bridge.prepare('change', { session });
  assert.equal(Object.hasOwn(p.input, 'instruction'), false);
  assert.equal(host.state.count, 0);
  assert.equal(p.native.model, 'fixture-model');
  let s = await bridge.start('change', p.input);
  assert.equal(s.state, 'submitted');
  assert.equal(host.state.count, 1);
  const prompt = host.calls.find((x) => x.method === 'turn/start').params.input[0].text;
  assert.match(prompt, /Preserve task mode/);
  assert.ok(!prompt.includes('Observe expected behavior'));
  assert.ok(!prompt.includes('Current user request ('));
  assert.match(prompt, /Otherwise, read repository instructions and the continuation/);
  assert.match(
    prompt,
    /When permitted by the current user request, re-read its current original records/,
  );
  const bytes = await readFile(
    join(root, '.clinx/browser-host-operations/change', p.input.id, 'continuation.md'),
    'utf8',
  );
  assert.match(bytes, /Observe expected behavior/);
  assert.equal(bytes, p.markdown);
  assert.doesNotMatch(bytes, /User request for this turn/);
  assert.equal((await bridge.start('change', p.input)).state, 'submitted');
  assert.equal(host.state.count, 1);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  await waitFor(async () => (await inspectHostTurn(root, 'change', p.input.id)).result);
  s = await bridge.inspect('change', p.input.id);
  assert.equal(s.state, 'completed');
  assert.equal(s.connected, false);
  await bridge.start('change', p.input);
  assert.equal(host.state.count, 1);
});

test('completed AI display output is bound, archived before its result and recovered without resubmission', async (t) => {
  const { root, host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session });
  await bridge.start('change', preview.input);
  const completed = (item, extra = {}) =>
    host.send({
      method: 'item/completed',
      params: { threadId: session, turnId: turn, item, ...extra },
    });
  completed({ type: 'agentMessage', id: 'answer', text: 'Earlier text', phase: 'commentary' });
  completed({
    type: 'agentMessage',
    id: 'answer',
    text: 'Saved final <script>text</script>',
    phase: 'final_answer',
  });
  completed({ type: 'agentMessage', id: 'other', text: 'Wrong turn' }, { turnId: 'another-turn' });
  completed({ type: 'reasoning', id: 'private', text: 'Do not archive private reasoning' });
  completed({ type: 'userMessage', id: 'user', text: 'Do not archive raw input' });
  completed({
    type: 'commandExecution',
    id: 'command',
    status: 'failed',
    exitCode: 1,
    aggregatedOutput: 'Do not archive tool output',
  });
  completed({
    type: 'fileChange',
    id: 'patch',
    status: 'completed',
    changes: [
      { path: 'reading.ts', kind: { type: 'update', move_path: 'list.ts' }, diff: '-old\n+new' },
    ],
  });
  host.send({
    method: 'turn/diff/updated',
    params: { threadId: session, turnId: turn, diff: 'Host observed aggregate diff' },
  });
  const live = await waitFor(async () => {
    const value = await bridge.inspect('change', preview.input.id);
    return value.output?.diff ? value : null;
  });
  assert.equal(live.outputSource, 'live');
  assert.equal(live.output.messages.length, 1);
  assert.ok(
    live.events.some(
      (event) => event.method === 'item/completed' && event.text.includes('"exitCode":1'),
    ),
  );
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const completedRecord = await waitFor(async () => {
    const value = await bridge.inspect('change', preview.input.id);
    return value.result ? value : null;
  });
  assert.equal(completedRecord.state, 'completed');
  assert.equal(completedRecord.outputSource, 'archive');
  assert.equal(completedRecord.outputIssue, null);
  const outputPath = join(
      root,
      '.clinx/browser-host-operations/change',
      preview.input.id,
      'output.json',
    ),
    bytes = await readFile(outputPath);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    completedRecord.result.outputDigest,
  );
  assert.doesNotMatch(bytes.toString(), /private reasoning|raw input|tool output|Wrong turn/);
  assert.equal(completedRecord.output.threadId, session);
  assert.equal(completedRecord.output.turnId, turn);
  assert.equal(completedRecord.output.messages[0].text, 'Saved final <script>text</script>');
  assert.equal(completedRecord.output.fileChanges[0].changes[0].movePath, 'list.ts');
  await bridge.stop();
  const reopened = await reviewHostTurns(root);
  t.after(() => reopened.stop());
  const restored = await reopened.start('change', preview.input);
  assert.deepEqual(restored.output, completedRecord.output);
  assert.equal(restored.outputSource, 'archive');
  assert.equal(restored.connected, false);
  assert.equal(host.state.count, 1);
});

test('output events before acknowledgement are collected only after the matching turn is known', async (t) => {
  const { root, host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session });
  host.state.onStart = () => {
    host.send({
      method: 'item/completed',
      params: {
        threadId: session,
        turnId: turn,
        item: {
          type: 'agentMessage',
          id: 'early-answer',
          text: 'Early complete answer',
          phase: null,
        },
      },
    });
    host.send({
      method: 'turn/completed',
      params: { threadId: session, turn: { id: turn, status: 'completed' } },
    });
  };
  const value = await bridge.start('change', preview.input);
  assert.equal(value.state, 'completed');
  assert.equal(value.outputSource, 'archive');
  assert.equal(value.output.messages[0].text, 'Early complete answer');
  assert.equal(
    (await inspectHostTurn(root, 'change', preview.input.id)).output.messages[0].phase,
    null,
  );
});

test('malformed display output does not erase a confirmed native terminal state', async (t) => {
  const { host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session });
  await bridge.start('change', preview.input);
  host.send({
    method: 'item/completed',
    params: {
      threadId: session,
      turnId: turn,
      item: { type: 'agentMessage', id: 'bad-answer', text: false },
    },
  });
  host.send({ method: 'turn/diff/updated', params: { threadId: session, turnId: turn, diff: 7 } });
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const record = await waitFor(async () => {
    const value = await bridge.inspect('change', preview.input.id);
    return value.result ? value : null;
  });
  assert.equal(record.state, 'completed');
  assert.equal(record.output.incomplete, true);
  assert.deepEqual(record.output.messages, []);
  assert.equal(record.output.diff, null);
});

test('failure to persist display output is isolated from the terminal result', async (t) => {
  const { root, host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session });
  await bridge.start('change', preview.input);
  await put(
    join(root, '.clinx/browser-host-operations/change', preview.input.id, 'output.json'),
    'existing unrelated bytes',
  );
  host.send({
    method: 'item/completed',
    params: {
      threadId: session,
      turnId: turn,
      item: { type: 'agentMessage', id: 'answer', text: 'Completed answer' },
    },
  });
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const record = await waitFor(async () => {
    const value = await bridge.inspect('change', preview.input.id);
    return value.result ? value : null;
  });
  assert.equal(record.state, 'completed');
  assert.equal(record.output, null);
  assert.equal(record.outputSource, 'unavailable');
  assert.match(record.outputIssue, /Could not persist host output/);
  assert.equal(record.result.outputDigest, undefined);
  assert.equal((await inspectHostTurn(root, 'change', preview.input.id)).state, 'completed');
});

test('archive digest, identity, schema and missing-file failures quarantine output even in the same live bridge', async (t) => {
  const { root, host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session });
  await bridge.start('change', preview.input);
  host.send({
    method: 'item/completed',
    params: {
      threadId: session,
      turnId: turn,
      item: { type: 'agentMessage', id: 'answer', text: 'Saved answer' },
    },
  });
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const record = await waitFor(async () => {
    const value = await bridge.inspect('change', preview.input.id);
    return value.result ? value : null;
  });
  const directory = join(root, '.clinx/browser-host-operations/change', preview.input.id),
    outputPath = join(directory, 'output.json'),
    resultPath = join(directory, 'result.json');
  const variants = [
    { bytes: 'not JSON', bind: false },
    { bytes: JSON.stringify({ ...record.output, turnId: 'other-turn' }), bind: true },
    {
      bytes: JSON.stringify({ ...record.output, threadId: '12345678-1234-4234-8234-123456789def' }),
      bind: true,
    },
    { bytes: JSON.stringify({ ...record.output, requestDigest: 'b'.repeat(64) }), bind: true },
    { bytes: JSON.stringify({ ...record.output, messages: 'bad shape' }), bind: true },
  ];
  for (const variant of variants) {
    await put(outputPath, variant.bytes);
    await json(resultPath, {
      ...record.result,
      outputDigest: variant.bind
        ? createHash('sha256').update(variant.bytes).digest('hex')
        : record.result.outputDigest,
    });
    const inspected = await bridge.inspect('change', preview.input.id);
    assert.equal(inspected.state, 'completed');
    assert.equal(inspected.output, null);
    assert.equal(inspected.outputSource, 'unavailable');
    assert.match(inspected.outputIssue, /Host output unavailable/);
  }
  await rm(outputPath);
  assert.equal((await bridge.inspect('change', preview.input.id)).state, 'completed');
  assert.equal((await bridge.inspect('change', preview.input.id)).output, null);
  for (const metadata of [{ outputDigest: 'invalid digest' }, { outputIssue: { invalid: true } }]) {
    await json(resultPath, { ...record.result, ...metadata });
    const inspected = await bridge.inspect('change', preview.input.id);
    assert.equal(inspected.state, 'completed');
    assert.equal(inspected.output, null);
    assert.equal(inspected.outputSource, 'unavailable');
    assert.match(inspected.outputIssue, /invalid output metadata/);
  }
  assert.equal(host.state.count, 1);
});

test('orphan output and legacy results are ignored while known messages survive disconnect as incomplete', async (t) => {
  const { root, host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session });
  await bridge.start('change', preview.input);
  const directory = join(root, '.clinx/browser-host-operations/change', preview.input.id),
    outputPath = join(directory, 'output.json');
  await put(outputPath, 'orphan bytes must not be parsed');
  const orphan = await inspectHostTurn(root, 'change', preview.input.id);
  assert.equal(orphan.result, null);
  assert.equal(orphan.output, null);
  assert.equal(orphan.outputIssue, null);
  await rm(outputPath);
  host.send({
    method: 'item/completed',
    params: {
      threadId: session,
      turnId: turn,
      item: {
        type: 'agentMessage',
        id: 'progress',
        text: 'Recorded progress',
        phase: 'commentary',
      },
    },
  });
  await waitFor(
    async () => (await bridge.inspect('change', preview.input.id)).output?.messages.length,
  );
  host.state.current.terminate();
  const record = await waitFor(async () => {
    const value = await bridge.inspect('change', preview.input.id);
    return value.result ? value : null;
  });
  assert.equal(record.state, 'unknown');
  assert.equal(record.output.messages[0].text, 'Recorded progress');
  assert.equal(record.output.incomplete, true);
  const { outputDigest, outputIssue, ...legacy } = record.result;
  await json(join(directory, 'result.json'), legacy);
  const old = await inspectHostTurn(root, 'change', preview.input.id);
  assert.equal(old.state, 'unknown');
  assert.equal(old.output, null);
  assert.equal(old.outputIssue, null);
});

test('current user restrictions reach the native turn before context-read guidance while archives stay exact', async (t) => {
  const { root, host, bridge } = await setup(t),
    taskPath = join(root, 'clinx/tasks/change/contract.json'),
    task = JSON.parse(await readFile(taskPath, 'utf8'));
  task.mode = 'design';
  task.authority = ['Design only'];
  await json(taskPath, task);
  const originalTask = await readFile(taskPath, 'utf8');
  const instruction =
    '  先分析当前需求的边界。不要使用终端，不要修改文件，不要访问网络。\n```text\n保留原记录\n```\n</textarea> 原文仍是文本\n';
  const preview = await bridge.prepare('change', {
    session,
    instruction,
    focus: 'contract',
    locale: 'zh-CN',
  });
  assert.equal(host.state.count, 0);
  assert.equal(preview.input.instruction, instruction);
  assert.match(preview.markdown, /用户本次工作要求/);
  assert.ok(preview.markdown.endsWith(`\n\n\`\`\`\`text\n${instruction}\n\`\`\`\`\n`));
  assert.match(preview.markdown, /保留现有任务模式、范围和权限/);
  assert.ok(preview.markdown.includes('"--work","' + preview.input.id + '"'));
  assert.match(preview.markdown, /关联本次工作的工程检查/);
  const archive = join(
    await realpath(root),
    '.clinx/browser-host-operations/change',
    preview.input.id,
    'continuation.md',
  );
  let hostRead;
  host.state.onStart = async (message) => {
    assert.deepEqual(Object.keys(message.params).sort(), ['input', 'threadId']);
    const prompt = message.params.input[0].text;
    assert.ok(prompt.includes(JSON.stringify(archive)));
    assert.match(prompt, /Preserve task mode, scope and authority/);
    assert.ok(prompt.includes(instruction));
    assert.ok(prompt.indexOf(instruction) < prompt.indexOf('Before taking any action'));
    assert.match(prompt, /before any tool use or context read/);
    assert.match(prompt, /If reading local context would violate those limits, do not read it/);
    hostRead = await readFile(archive, 'utf8');
  };
  const result = await bridge.start('change', preview.input);
  assert.equal(result.state, 'submitted');
  assert.equal(host.state.count, 1);
  assert.equal(hostRead, preview.markdown);
  assert.equal(await readFile(archive, 'utf8'), preview.markdown);
  assert.equal(result.request.input.instruction, instruction);
  assert.match(result.request.taskDigest, /^[a-f0-9]{64}$/);
  assert.equal(
    result.request.continuationDigest,
    createHash('sha256').update(preview.markdown).digest('hex'),
  );
  assert.equal(await readFile(taskPath, 'utf8'), originalTask);
  assert.equal(host.state.policy, 'on-request');
});

test('changing or omitting a reviewed instruction requires a new preview and cannot replace a saved operation', async (t) => {
  const { host, bridge } = await setup(t),
    preview = await bridge.prepare('change', { session, instruction: 'Inspect this requirement.' });
  const { instruction: _instruction, ...omitted } = preview.input;
  for (const input of [
    omitted,
    { ...preview.input, instruction: 'Inspect another requirement.' },
    { ...preview.input, instruction: 'Inspect this requirement. ' },
  ]) {
    await assert.rejects(bridge.start('change', input), /preview is missing, changed or expired/);
    assert.equal(host.state.count, 0);
  }
  await bridge.start('change', preview.input);
  assert.equal(host.state.count, 1);
  await assert.rejects(
    bridge.start('change', { ...preview.input, instruction: 'Different intent on the same ID.' }),
    /already exists with different input/,
  );
  await bridge.start('change', preview.input);
  assert.equal(host.state.count, 1);
});

test('instruction validation rejects blank, oversized and malformed values before opening a native connection', async (t) => {
  const { host, bridge } = await setup(t);
  for (const instruction of ['', ' \n\t ', 'x'.repeat(8193), 'with\0nul', null, 42])
    await assert.rejects(bridge.prepare('change', { session, instruction }));
  assert.equal(host.calls.length, 0);
  assert.equal(host.state.count, 0);
  const instruction = ' '.repeat(3) + '文'.repeat(8186) + '\n  ',
    preview = await bridge.prepare('change', { session, instruction });
  assert.equal(instruction.length, 8192);
  assert.equal(preview.input.instruction, instruction);
  assert.ok(preview.markdown.includes(instruction));
  assert.equal(host.state.count, 0);
});

test('instruction-bound unknown operations recover their original identity without replay after restart', async (t) => {
  const { root, host, bridge } = await setup(t, 'lost'),
    preview = await bridge.prepare('change', {
      session,
      instruction: 'Inspect the original issue.',
    });
  assert.equal((await bridge.start('change', preview.input)).state, 'unknown');
  await bridge.stop();
  const replacement = await reviewHostTurns(root, host.socket);
  t.after(() => replacement.stop());
  const recovered = await replacement.start('change', preview.input);
  assert.equal(recovered.state, 'unknown');
  assert.equal(recovered.request.input.instruction, 'Inspect the original issue.');
  await assert.rejects(
    replacement.start('change', { ...preview.input, instruction: 'Retry with a new intent.' }),
    /already exists with different input/,
  );
  assert.equal(host.state.count, 1);
});

test('selected feedback is bound through native preview and submission; intervening updates require preparation again', async (t) => {
  const { root, host, bridge } = await setup(t);
  await addFeedback(root, 'change', {
    id: 'selected-problem',
    title: 'Original problem',
    reportedAt: '2026-01-01T00:00:00Z',
    reporter: 'Fixture',
    target: { identity: 'Local fixture', revision: 'one' },
    expected: 'Expected consumer behavior',
    actual: 'Consumer mismatch',
    steps: ['Observe fixture'],
    references: [],
  });
  const stale = await bridge.prepare('change', { session, feedback: 'selected-problem' });
  assert.equal(stale.input.feedback, 'selected-problem');
  assert.deepEqual(stale.contextSummary.feedback, {
    id: 'selected-problem',
    title: 'Original problem',
  });
  assert.match(stale.markdown, /Consumer mismatch/);
  await updateFeedback(root, 'change', 'selected-problem', {
    expectedSequence: 1,
    state: 'investigating',
    actor: 'Fixture maintainer',
    summary: 'The investigation changed',
    next: 'Inspect the new evidence',
    references: [],
  });
  await assertNotStarted(bridge.start('change', stale.input), /changed since inspection/);
  assert.equal(host.state.count, 0);
  const fresh = await bridge.prepare('change', { session, feedback: 'selected-problem' });
  await assert.rejects(
    bridge.start('change', { ...fresh.input, feedback: 'different-problem' }),
    /preview is missing/,
  );
  assert.equal(host.state.count, 0);
  assert.equal((await bridge.start('change', fresh.input)).state, 'submitted');
  assert.equal(host.state.count, 1);
  const archived = await readFile(
    join(root, '.clinx/browser-host-operations/change', fresh.input.id, 'continuation.md'),
    'utf8',
  );
  assert.match(archived, /selected-problem/);
  assert.match(archived, /The investigation changed/);
  assert.equal(
    (await inspectHostTurn(root, 'change', fresh.input.id)).request.input.feedback,
    'selected-problem',
  );
  await bridge.start('change', fresh.input);
  assert.equal(host.state.count, 1);
});

test('invalid or missing selected feedback is rejected before opening the native endpoint', async (t) => {
  const { host, bridge } = await setup(t);
  for (const feedback of ['../escape', 'missing-report'])
    await assert.rejects(bridge.prepare('change', { session, feedback }));
  assert.equal(host.calls.length, 0);
  assert.equal(host.state.count, 0);
});
test('lost native acknowledgement stays unknown across review restart and same ID is never replayed', async (t) => {
  const { root, host, bridge } = await setup(t, 'lost'),
    p = await bridge.prepare('change', { session });
  assert.equal((await bridge.start('change', p.input)).state, 'unknown');
  await bridge.stop();
  const replacement = await reviewHostTurns(root, host.socket);
  t.after(() => replacement.stop());
  assert.equal((await replacement.start('change', p.input)).state, 'unknown');
  assert.equal(host.state.count, 1);
  await assert.rejects(
    replacement.start('change', { ...p.input, session: '22345678-1234-4234-8234-123456789abc' }),
    /different input/,
  );
});
test('native directory, activity, and effective policy changes fail before submission', async (t) => {
  const { host, bridge } = await setup(t);
  for (const mode of ['active', 'notLoaded']) {
    host.state.mode = mode;
    await assert.rejects(bridge.prepare('change', { session }), /already be loaded/);
  }
  host.state.mode = 'normal';
  const p = await bridge.prepare('change', { session });
  host.state.policy = 'never';
  await assertNotStarted(bridge.start('change', p.input), /changed since/);
  host.state.cwd = '/outside';
  await assert.rejects(bridge.prepare('change', { session }), /directory/);
  assert.equal(host.state.count, 0);
});
test('source bytes changing after preview prevent native submission', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await put(join(root, 'src/input.txt'), 'changed');
  await assertNotStarted(bridge.start('change', p.input), /changed/);
  assert.equal(host.state.count, 0);
});
test('approvals preserve native request identity, reject other turns and never grant session permissions', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  host.send(approval('wrong', { turnId: 'other' }));
  await waitFor(() => host.calls.find((x) => x.id === 'wrong' && x.error));
  host.send(approval());
  let s = await waitFor(async () => {
    const x = await bridge.inspect('change', p.input.id);
    return x.pending.length ? x : null;
  });
  const key = s.pending[0].key;
  assert.equal(s.approvalHistory.status, 'available');
  assert.equal(s.approvalHistory.entries[0].reply.state, 'not-recorded');
  assert.equal(s.approvalHistory.entries[0].request.command.state, 'omitted');
  assert.equal(bridge.activity('change').pendingRequests, 1);
  assert.equal(bridge.activity('change').connected, true);
  assert.equal(bridge.activity('other'), null);
  await assert.rejects(
    bridge.reply('change', p.input.id, { request: key, turn: 'other', decision: 'accept' }),
    /matching/,
  );
  await assert.rejects(
    bridge.reply('change', p.input.id, { request: key, turn, decision: 'acceptForSession' }),
  );
  await bridge.reply('change', p.input.id, { request: key, turn, decision: 'accept' });
  await waitFor(() => host.calls.find((x) => x.id === 'approval' && x.result));
  assert.deepEqual(host.calls.find((x) => x.id === 'approval' && x.result).result, {
    decision: 'accept',
  });
  await assert.rejects(
    bridge.reply('change', p.input.id, { request: key, turn, decision: 'accept' }),
    /already answered/,
  );
  assert.equal(host.calls.filter((x) => x.id === 'approval' && x.result).length, 1);
  s = await inspectHostTurn(root, 'change', p.input.id);
  assert.equal(s.approvalHistory.entries[0].reply.state, 'send-attempted');
  assert.equal(s.approvalHistory.entries[0].reply.decision, 'accept');
  assert.equal(s.approvalHistory.entries[0].hostApplied, 'unknown');
});
test('approval request archives survive disconnection without storing free-text secrets or replaying replies', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  host.send(
    approval('private-command', {
      command: 'tool --credential no-key-pattern-secret',
      reason: 'business-private-value',
      cwd: '/private-project-path',
      proposedExecpolicyAmendment: ['future-secret'],
      extraPrivateField: { token: 'another-secret' },
    }),
  );
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length);
  await bridge.stop();
  const recovered = await inspectHostTurn(root, 'change', p.input.id);
  assert.equal(recovered.state, 'unknown');
  assert.equal(recovered.approvalHistory.status, 'available');
  assert.equal(recovered.approvalHistory.entries[0].reply.state, 'not-recorded');
  const bytes = JSON.stringify(recovered.approvalHistory);
  for (const secret of [
    'no-key-pattern-secret',
    'business-private-value',
    '/private-project-path',
    'future-secret',
    'another-secret',
  ])
    assert.equal(bytes.includes(secret), false);
  assert.equal(host.calls.filter((x) => x.id === 'private-command' && x.result).length, 0);
  assert.equal(host.state.count, 1);
});
test('changed approval summaries cannot authorize a reply or silently become a new request', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  host.send(approval());
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length);
  const hash = createHash('sha256').update('"approval"').digest('hex');
  await put(
    join(root, '.clinx/browser-host-operations/change', p.input.id, `approval-${hash}.json`),
    '{}',
  );
  const result = await bridge.reply('change', p.input.id, {
    request: '"approval"',
    turn,
    decision: 'accept',
  });
  assert.equal(result.state, 'unknown');
  assert.equal(result.approvalHistory.status, 'unavailable');
  assert.equal(host.calls.filter((x) => x.id === 'approval' && x.result).length, 0);
});
test('native completion racing a reply archive never promotes send attempts to host application or replays', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  host.send(approval());
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length);
  host.state.onReply = (message, ws) => {
    if (message.id !== 'approval') return;
    ws.send(
      JSON.stringify({
        method: 'serverRequest/resolved',
        params: { threadId: session, requestId: 'approval' },
      }),
    );
    ws.send(
      JSON.stringify({
        method: 'turn/completed',
        params: { threadId: session, turn: { id: turn, status: 'completed' } },
      }),
    );
  };
  await bridge.reply('change', p.input.id, {
    request: '"approval"',
    turn,
    decision: 'accept',
  });
  const terminal = await waitFor(async () => {
    const current = await inspectHostTurn(root, 'change', p.input.id);
    return current.result ? current : null;
  });
  assert.equal(terminal.state, 'completed');
  assert.equal(terminal.approvalHistory.entries[0].reply.state, 'send-attempted');
  assert.equal(terminal.approvalHistory.entries[0].hostApplied, 'unknown');
  await bridge.start('change', p.input);
  assert.equal(host.state.count, 1);
  assert.equal(host.calls.filter((item) => item.id === 'approval' && item.result).length, 1);
});
test('question answers cover exact requested IDs, secret/unknown requests are not answered', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  const question = {
    id: 'question',
    method: 'item/tool/requestUserInput',
    params: {
      threadId: session,
      turnId: turn,
      itemId: 'question-1',
      isBlocking: true,
      questions: [{ id: 'scope', question: 'Which behavior?', header: 'Scope' }],
    },
  };
  host.send(question);
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length);
  await assert.rejects(
    bridge.reply('change', p.input.id, { request: '"question"', turn, answers: { wrong: 'x' } }),
    /each current/,
  );
  await bridge.reply('change', p.input.id, {
    request: '"question"',
    turn,
    answers: { scope: 'private answer' },
  });
  await waitFor(() => host.calls.find((x) => x.id === 'question' && x.result));
  assert.deepEqual(host.calls.find((x) => x.id === 'question' && x.result).result, {
    answers: { scope: { answers: ['private answer'] } },
  });
  const { readdir } = await import('node:fs/promises');
  const path = join(root, '.clinx/browser-host-operations/change', p.input.id);
  for (const file of await readdir(path))
    assert.ok(!(await readFile(join(path, file), 'utf8')).includes('private answer'));
  host.send({
    ...question,
    id: 'secret',
    params: {
      ...question.params,
      questions: [{ id: 'token', question: 'Token?', isSecret: true }],
    },
  });
  await waitFor(() => host.calls.find((x) => x.id === 'secret' && x.error));
  host.send({
    id: 'unsupported',
    method: 'item/permissions/requestApproval',
    params: { threadId: session, turnId: turn, itemId: 'permission' },
  });
  await waitFor(() => host.calls.find((x) => x.id === 'unsupported' && x.error));
});
test('turn completion before acknowledgement is retained after durable ack', async (t) => {
  const { root, bridge } = await setup(t, 'early'),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  await waitFor(async () => (await inspectHostTurn(root, 'change', p.input.id)).result);
  assert.equal((await bridge.inspect('change', p.input.id)).state, 'completed');
});
test('scoped interruption has a one-shot identity and does not report acceptance', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  await assert.rejects(bridge.interrupt('change', p.input.id, { turn: 'wrong' }), /matching/);
  await bridge.interrupt('change', p.input.id, { turn });
  await waitFor(async () => (await inspectHostTurn(root, 'change', p.input.id)).result);
  assert.equal((await bridge.inspect('change', p.input.id)).state, 'interrupted');
  assert.equal(host.calls.filter((x) => x.method === 'turn/interrupt').length, 1);
});
test('stop and disconnect retain unknown outcome without host interrupt or automatic replay', async (t) => {
  const { host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  await bridge.stop();
  assert.equal((await bridge.inspect('change', p.input.id)).state, 'unknown');
  assert.equal(host.calls.filter((x) => x.method === 'turn/interrupt').length, 0);
});
test('socket admission rejects regular files, symlinks and other-user access', async (t) => {
  const { root, host } = await setup(t);
  await assert.rejects(socketIdentity(join(root, 'src/input.txt')), /Unix socket/);
  const link = join(root, 'socket');
  await symlink(host.socket, link);
  await assert.rejects(socketIdentity(link), /Unix socket/);
  await chmod(host.socket, 0o660);
  await assert.rejects(socketIdentity(host.socket), /inaccessible/);
});
test('HTTP turn capability is independent and requires token, origin and explicit socket', async (t) => {
  const { root, host } = await setup(t);
  await assert.rejects(startReview(root, 'change', { allowHostTurns: true }), /together/);
  for (const enabled of [false, true]) {
    const server = await startReview(
      root,
      'change',
      enabled
        ? { allowHostTurns: true, codexSocket: host.socket }
        : { allowFeedback: true, allowHostRead: true },
    );
    try {
      const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
        headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
      const call = (path, h = {}) =>
        fetch(server.origin + path, {
          method: 'POST',
          headers: { ...headers, ...h },
          body: JSON.stringify({ session }),
        });
      assert.equal((await call('/api/host-turns/preview')).status, 403);
      assert.equal(
        (await call('/api/host-turns/preview', { Origin: 'http://outside.test' })).status,
        403,
      );
      assert.equal(
        (await call('/api/host-turns/preview', { Origin: server.origin, Authorization: '' }))
          .status,
        401,
      );
      assert.equal(
        (await call('/api/host-turns/preview', { Origin: server.origin })).status,
        enabled ? 200 : 403,
      );
      const info = await (await fetch(server.origin + '/api/host-turns', { headers })).json();
      assert.equal(info.enabled, enabled);
      assert.deepEqual(info.task, { id: 'change', title: 'Fixture change' });
      const before = host.calls.length;
      for (const path of ['/agent', '/work']) {
        const workResponse = await fetch(server.origin + path);
        const work = await workResponse.text();
        assert.equal(workResponse.status, 200);
        assert.ok(!work.includes('Fixture change'));
        const primary = work.match(/<nav class="wb-primary-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
        assert.ok(primary, 'The native page retains the current-work navigation');
        const primaryLinks = primary.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) ?? [];
        assert.equal(primaryLinks.length, 1, 'This work has one primary entry');
        assert.match(primaryLinks[0], /\bid="wb-task-current"/);
        assert.match(primaryLinks[0], /\bhref="\/"/);
        assert.match(primaryLinks[0], /\baria-current="page"/);
        assert.match(primaryLinks[0], /\bdata-work-entry-base=""/);
        assert.match(primaryLinks[0], /<span>当前工作<\/span>/);
        const details = work.match(
          /<details\b[^>]*data-nav-group="delivery-details"[^>]*>([\s\S]*?)<\/details>/,
        )?.[1];
        assert.ok(details, 'Execution details remain available in the secondary tools');
        assert.match(details, /<a\b[^>]*href="\/work"[^>]*>/);
        assert.ok(
          work.includes('id="host-task-title"'),
          'The work page stays native before connection',
        );
        assert.ok(
          !work.includes('id="continue-task"'),
          'Portable continuation has its own explicit route',
        );
        for (const [, script] of work.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
          const digest = createHash('sha256').update(script).digest('base64');
          assert.ok(
            workResponse.headers.get('content-security-policy').includes(`'sha256-${digest}'`),
          );
        }
      }
      assert.equal(
        host.calls.length,
        before,
        'opening either native work shell never contacts the native host',
      );
    } finally {
      await server.stop();
    }
  }
});

test('oversized native frame and unsupported malformed stream preserve unknown outcome', async (t) => {
  for (const mode of ['oversized', 'malformed']) {
    const { host, bridge } = await setup(t),
      p = await bridge.prepare('change', { session });
    await bridge.start('change', p.input);
    host.state.current.send(mode === 'oversized' ? 'x'.repeat(1024 * 1024 + 1) : '{broken');
    const s = await waitFor(async () => {
      const state = await bridge.inspect('change', p.input.id);
      return state.result ? state : null;
    });
    assert.equal(s.state, 'unknown');
    assert.equal(host.state.count, 1);
  }
});
test('resolved native requests disappear and changed archives cannot authorize replies', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  host.send(approval());
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length);
  host.send({
    method: 'serverRequest/resolved',
    params: { threadId: session, requestId: 'approval' },
  });
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length === 0);
  const history = (await bridge.inspect('change', p.input.id)).approvalHistory;
  assert.equal(history.entries[0].reply.state, 'not-recorded');
  assert.equal(history.entries[0].hostApplied, 'unknown');
  await assert.rejects(
    bridge.reply('change', p.input.id, { request: '"approval"', turn, decision: 'accept' }),
    /resolved/,
  );
  host.send(approval('next'));
  await waitFor(async () => (await bridge.inspect('change', p.input.id)).pending.length);
  await put(
    join(root, '.clinx/browser-host-operations/change', p.input.id, 'continuation.md'),
    'tampered',
  );
  const result = await bridge.reply('change', p.input.id, {
    request: '"next"',
    turn,
    decision: 'accept',
  });
  assert.equal(result.state, 'unknown');
  assert.equal(host.calls.filter((x) => x.id === 'next' && x.result).length, 0);
});
test('browser native script parses and uses a hash CSP without unsafe evaluation', async () => {
  const { Script } = await import('node:vm'),
    { hostTurnHtml, hostTurnPolicy } = await import('../dist/review-host-ui.js');
  for (const locale of ['en', 'zh-CN']) {
    const html = hostTurnHtml(locale);
    new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
    const sendButtons = [...html.matchAll(/<button\b(?=[^>]*\sid="send"(?:\s|>))[^>]*>/g)];
    assert.equal(sendButtons.length, 1);
    const send = sendButtons[0][0];
    assert.match(send, /\sdisabled(?:\s|>)/);
    assert.match(send, /\stype="button"(?:\s|>)/);
    assert.match(send, /\saria-describedby="send-notice"(?:\s|>)/);
    const notices = [
      ...html.matchAll(/<p\b(?=[^>]*\sid="send-notice"(?:\s|>))([^>]*)>([^<]*)<\/p>/g),
    ];
    assert.equal(notices.length, 1);
    assert.doesNotMatch(notices[0][1], /\shidden(?:\s|=|$)/);
    assert.equal(
      notices[0][2],
      locale === 'en'
        ? 'Review the task and permissions, and stop simultaneous input in other clients. Start work sends this request.'
        : '请核对任务与权限，并停止其他客户端同时输入。点击“开始工作”后发送本次请求。',
    );
  }
  assert.match(hostTurnPolicy, /script-src 'sha256-/);
  assert.doesNotMatch(hostTurnPolicy, /unsafe-eval/);
});

test('advanced AI work fields explain when internal IDs are needed', async () => {
  const { hostTurnHtml } = await import('../dist/review-host-ui.js');
  for (const [locale, labels] of [
    [
      'en',
      [
        'Related scenario (paste ID, optional)',
        'Related problem (paste ID, optional)',
        'Known session (paste ID)',
        'Work record ID (for inspection)',
      ],
    ],
    [
      'zh-CN',
      [
        '关联场景（粘贴 ID，可选）',
        '关联问题（粘贴 ID，可选）',
        '已知会话（粘贴 ID）',
        '工作记录 ID（用于核对）',
      ],
    ],
  ]) {
    const html = hostTurnHtml(locale);
    for (const label of labels) assert.ok(html.includes(label), `missing ${label}`);
    assert.match(html, /Most work does not need these fields|大多数工作不需要填写这些字段/);
    assert.doesNotMatch(html, /Scenario ID — optional|场景 ID，可选/);
    assert.doesNotMatch(html, /Existing session UUID|已有会话 UUID/);
  }
});

test('terminal persistence refuses a replaced operation directory symlink', async (t) => {
  const { root, host, bridge } = await setup(t),
    p = await bridge.prepare('change', { session });
  await bridge.start('change', p.input);
  const { rename, mkdir } = await import('node:fs/promises'),
    path = join(root, '.clinx/browser-host-operations/change', p.input.id),
    outside = join(root, 'outside');
  await mkdir(outside);
  await rename(path, path + '-retained');
  await symlink(outside, path);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(bridge.inspect('change', p.input.id), /Symlink/);
  await assert.rejects(readFile(join(outside, 'result.json')), (e) => e.code === 'ENOENT');
});

test('configured endpoint discovery is bounded and scoped, and does not attach or send work', async (t) => {
  const { host, bridge } = await setup(t, 'notLoaded');
  const page = await bridge.sessions('change', { host: 'codex' });
  assert.equal(page.sessions[0].title, 'Original <script>literal</script>');
  assert.equal(page.sessions[0].selectable, true);
  assert.equal(page.sessions[0].status, 'notLoaded');
  assert.equal(page.endpoint, host.socket);
  assert.equal(page.nextCursor, 'next-page');
  const next = await bridge.sessions('change', { host: 'codex', cursor: page.nextCursor });
  assert.equal(next.nextCursor, null);
  assert.equal(
    host.calls.filter((x) => x.method === 'thread/resume' || x.method === 'turn/start').length,
    0,
  );
  const read = host.calls.find((x) => x.method === 'thread/list');
  assert.equal(read.params.limit, 25);
  assert.equal(read.params.useStateDbOnly, true);
  assert.equal(read.params.cwd, host.state.cwd);
});
test('configured session lookup rejects malformed, duplicate, wrong-directory and drifting results', async (t) => {
  const { root, host, bridge } = await setup(t);
  const item = {
    id: session,
    cwd: host.state.cwd,
    status: { type: 'idle' },
    updatedAt: 1790000000,
  };
  for (const data of [
    [{ ...item, cwd: '/outside' }],
    [item, item],
    [{ ...item, status: null }],
    [...Array(26)].map(() => item),
  ]) {
    host.state.listData = data;
    await assert.rejects(bridge.sessions('change', { host: 'codex' }));
  }
  host.state.listData = [item];
  host.state.beforeList = async () => {
    const path = join(root, 'clinx/tasks/change/contract.json'),
      task = JSON.parse(await readFile(path));
    task.outcome += ' changed';
    await put(path, JSON.stringify(task));
  };
  await assert.rejects(bridge.sessions('change', { host: 'codex' }), /binding changed/);
  assert.equal(host.state.count, 0);
});
test('explicit unloaded-session attachment retains its connection until submission and excludes history', async (t) => {
  const { host, bridge } = await setup(t, 'notLoaded');
  await assert.rejects(bridge.prepare('change', { session }), /explicitly selected/);
  assert.equal(host.calls.filter((x) => x.method === 'thread/resume').length, 0);
  const preview = await bridge.prepare('change', { session, allowLoad: true });
  assert.equal(preview.input.allowLoad, true);
  assert.ok(Date.parse(preview.expiresAt) > Date.now());
  assert.equal(host.state.count, 0);
  const connections = host.state.connections;
  const result = await bridge.start('change', preview.input);
  assert.equal(result.state, 'submitted');
  assert.equal(host.state.connections, connections);
  assert.equal(host.state.count, 1);
  for (const call of host.calls.filter((x) => x.method === 'thread/resume'))
    assert.deepEqual(call.params, { threadId: session, excludeTurns: true });
});
test('explicit attachment cannot bypass active state and submission cannot reload a lost attachment', async (t) => {
  const { host, bridge } = await setup(t, 'active');
  await assert.rejects(bridge.prepare('change', { session, allowLoad: true }), /observed: active/);
  assert.equal(host.calls.filter((x) => x.method === 'thread/resume').length, 0);
  host.state.mode = 'notLoaded';
  const preview = await bridge.prepare('change', { session, allowLoad: true });
  host.state.mode = 'notLoaded';
  await assertNotStarted(bridge.start('change', preview.input), /explicitly selected/);
  assert.equal(host.calls.filter((x) => x.method === 'thread/resume').length, 1);
  assert.equal(host.state.count, 0);
});
test('replaced or expired previews never dispatch a work turn', async (t) => {
  const { host, bridge } = await setup(t);
  const first = await bridge.prepare('change', { session }),
    second = await bridge.prepare('change', { session });
  await assert.rejects(bridge.start('change', first.input), /missing, changed or expired/);
  await bridge.start('change', second.input);
  assert.equal(host.state.count, 1);
});
test('preview timeout releases the connection without submitting or interrupting work', async (t) => {
  const { host, bridge } = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const preview = await bridge.prepare('change', { session });
  t.mock.timers.tick(300001);
  await assert.rejects(bridge.start('change', preview.input), /expired/);
  assert.equal(host.state.count, 0);
  assert.equal(host.calls.filter((x) => x.method === 'turn/interrupt').length, 0);
  t.mock.timers.reset();
});
test('calling a closed native transport rejects promptly instead of leaving an unresolved RPC', async (t) => {
  const { host } = await setup(t),
    { CodexSocket } = await import('../dist/codex-socket.js');
  const c = await CodexSocket.connect(await socketIdentity(host.socket));
  c.close();
  await assert.rejects(c.call('thread/read', { threadId: session, includeTurns: false }), /closed/);
});

test('browser host scenario selection is bound before a turn and archived without replay', async (t) => {
  const { root, host, bridge } = await setup(t),
    task = JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'));
  task.scenarios = [
    {
      id: 'consumer-path',
      title: 'Original consumer path',
      surfaces: ['web'],
      entry: 'Original entry',
      preconditions: [],
      steps: ['Original step'],
      expected: ['Expected result'],
      recovery: 'Stop owned session',
      obligations: ['behavior'],
    },
  ];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  for (const scenario of ['../escape', 'missing'])
    await assert.rejects(bridge.prepare('change', { session, scenario }));
  assert.equal(host.calls.length, 0);
  const stale = await bridge.prepare('change', { session, scenario: 'consumer-path' });
  assert.equal(stale.input.scenario, 'consumer-path');
  assert.match(stale.markdown, /Original step/);
  task.scenarios[0].expected = ['Revised expected result'];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await assertNotStarted(bridge.start('change', stale.input), /changed since inspection/);
  assert.equal(host.state.count, 0);
  const fresh = await bridge.prepare('change', { session, scenario: 'consumer-path' });
  await assert.rejects(
    bridge.start('change', { ...fresh.input, scenario: 'different' }),
    /preview is missing/,
  );
  assert.equal(host.state.count, 0);
  await bridge.start('change', fresh.input);
  assert.equal(host.state.count, 1);
  assert.equal(
    (await inspectHostTurn(root, 'change', fresh.input.id)).request.input.scenario,
    'consumer-path',
  );
  const archived = await readFile(
    join(root, '.clinx/browser-host-operations/change', fresh.input.id, 'continuation.md'),
    'utf8',
  );
  assert.match(archived, /Revised expected result/);
  await bridge.start('change', fresh.input);
  assert.equal(host.state.count, 1);
});

async function completedParent(root, host, bridge, input = {}) {
  const preview = await bridge.prepare('change', { session, ...input });
  await bridge.start('change', preview.input);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  await waitFor(async () => (await inspectHostTurn(root, 'change', preview.input.id)).result);
  return inspectHostTurn(root, 'change', preview.input.id);
}

async function syntheticUserRequest(root, template, options = {}) {
  const id = options.id ?? randomUUID(),
    path = join(root, '.clinx/browser-host-operations/change', id),
    continuation = '# Original synthetic legacy context\n',
    request = {
      ...template,
      input: { ...template.input, id },
      continuationDigest: sha256(continuation),
    };
  delete request.input.instruction;
  delete request.input.previous;
  delete request.inheritedUserRequests;
  if (options.instruction !== undefined) request.input.instruction = options.instruction;
  if (options.previous) request.input.previous = options.previous;
  if (options.inheritedUserRequests) request.inheritedUserRequests = options.inheritedUserRequests;
  const bytes = JSON.stringify(request) + '\n' + ' '.repeat(options.padding ?? 0);
  await put(join(path, 'request.json'), bytes);
  await put(join(path, 'continuation.md'), continuation);
  await json(join(path, 'result.json'), {
    version: 1,
    id,
    taskId: 'change',
    requestDigest: sha256(canonical(request)),
    finishedAt: new Date().toISOString(),
    state: 'completed',
    turn,
    error: null,
  });
  return inspectHostTurn(root, 'change', id);
}

test('a blank ordinary continuation locates the checked original constraints without repeating them as a new user command', async (t) => {
  const { root, host, bridge } = await setup(t);
  const canonicalRoot = await realpath(root);
  const originalInstruction = 'Inspect only the existing retry behavior; do not change any files.';
  const parent = await completedParent(root, host, bridge, { instruction: originalInstruction });
  for (const locale of ['en', 'zh-CN']) {
    const count = host.state.count;
    const child = await bridge.prepare('change', {
      session,
      locale,
      previous: parent.continuationBasis,
    });
    assert.notEqual(child.input.id, parent.request.input.id);
    assert.equal(child.input.instruction, undefined);
    assert.ok(child.markdown.includes(JSON.stringify(parent.continuationBasis.digest)));
    assert.ok(
      child.markdown.includes(
        JSON.stringify(
          join(canonicalRoot, '.clinx/browser-host-operations/change', parent.request.input.id),
        ),
      ),
    );
    assert.match(child.markdown, /request\.json/);
    assert.match(child.markdown, /result\.json/);
    assert.match(child.markdown, /output\.json/);
    assert.doesNotMatch(child.markdown, /## User request for this turn|## 用户本次工作要求/);
    assert.ok(!child.markdown.includes(originalInstruction));
    assert.match(
      child.markdown,
      locale === 'en'
        ? /No additional instruction does not revoke/
        : /没有补充要求不表示撤销原约束/,
    );
    assert.match(child.markdown, locale === 'en' ? /without automatic replay/ : /不自动重放/);
    assert.equal(host.state.count, count);
  }
});

test('flat original-request sources survive two blank continuations in both locales without replaying instruction text', async (t) => {
  const { root, host, bridge } = await setup(t);
  const canonicalRoot = await realpath(root);
  for (const locale of ['en', 'zh-CN']) {
    const instruction = 'Read only the selected interface; do not change files or deploy.';
    const first = await completedParent(root, host, bridge, { instruction, locale });
    assert.deepEqual(first.request.inheritedUserRequests, { version: 1, sources: [] });
    const expected = {
      version: 1,
      sources: [
        {
          operation: first.request.input.id,
          requestDigest: sha256(canonical(first.request)),
        },
      ],
    };
    const second = await completedParent(root, host, bridge, {
      previous: first.continuationBasis,
      locale,
    });
    assert.deepEqual(second.request.inheritedUserRequests, expected);
    assert.equal(second.request.input.instruction, undefined);
    const third = await bridge.prepare('change', {
      session,
      previous: second.continuationBasis,
      locale,
    });
    assert.equal(third.input.instruction, undefined);
    assert.equal(Object.hasOwn(third.input, 'inheritedUserRequests'), false);
    assert.ok(
      third.markdown.includes(
        JSON.stringify(
          join(
            canonicalRoot,
            '.clinx/browser-host-operations/change',
            first.request.input.id,
            'request.json',
          ),
        ),
      ),
    );
    assert.ok(third.markdown.includes(expected.sources[0].requestDigest));
    assert.ok(!third.markdown.includes(instruction));
    assert.match(
      third.markdown,
      locale === 'en' ? /oldest-to-newest.*checking requestDigest/ : /从早到晚.*requestDigest/,
    );
    assert.match(
      third.markdown,
      locale === 'en'
        ? /historical context.*not automatically extracted/
        : /历史上下文.*未被自动提炼/,
    );
    const count = host.state.count;
    await bridge.start('change', third.input);
    assert.equal(host.state.count, count + 1);
    const thirdRecord = await inspectHostTurn(root, 'change', third.input.id);
    assert.deepEqual(thirdRecord.request.inheritedUserRequests, expected);
    const sent = await readFile(
      join(root, '.clinx/browser-host-operations/change', third.input.id, 'continuation.md'),
      'utf8',
    );
    assert.equal(sent, third.markdown);
    host.send({
      method: 'turn/completed',
      params: { threadId: session, turn: { id: turn, status: 'completed' } },
    });
    await waitFor(async () => (await inspectHostTurn(root, 'change', third.input.id)).result);
  }
});

test('flat user-request sources preserve chronological distinct instructions and do not traverse their ancestors', async (t) => {
  const { root, host, bridge } = await setup(t);
  const empty = await completedParent(root, host, bridge);
  const first = await completedParent(root, host, bridge, {
    previous: empty.continuationBasis,
    instruction: 'Inspect only.',
  });
  const second = await completedParent(root, host, bridge, {
    previous: first.continuationBasis,
    instruction: 'Also retain the existing public behavior.',
  });
  await rm(join(root, '.clinx/browser-host-operations/change', empty.request.input.id), {
    recursive: true,
  });
  const third = await bridge.prepare('change', {
    session,
    previous: second.continuationBasis,
  });
  await bridge.start('change', third.input);
  const record = await inspectHostTurn(root, 'change', third.input.id);
  assert.deepEqual(
    record.request.inheritedUserRequests.sources,
    [first, second].map((entry) => ({
      operation: entry.request.input.id,
      requestDigest: sha256(canonical(entry.request)),
    })),
  );
  assert.equal(third.input.instruction, undefined);
});

test('legacy continuation walks exact bounded predecessor bindings once and flattens their user-request sources', async (t) => {
  const { root, host, bridge } = await setup(t),
    seed = await completedParent(root, host, bridge);
  const first = await syntheticUserRequest(root, seed.request, {
    instruction: 'Preserve the original read-only boundary.',
  });
  const empty = await syntheticUserRequest(root, seed.request, {
    previous: first.continuationBasis,
  });
  const second = await syntheticUserRequest(root, seed.request, {
    previous: empty.continuationBasis,
    instruction: 'Report only the bounded findings.',
  });
  assert.equal(Object.hasOwn(second.request, 'inheritedUserRequests'), false);
  const fresh = await bridge.prepare('change', { session, previous: second.continuationBasis });
  await bridge.start('change', fresh.input);
  const record = await inspectHostTurn(root, 'change', fresh.input.id);
  assert.deepEqual(
    record.request.inheritedUserRequests.sources,
    [first, second].map((entry) => ({
      operation: entry.request.input.id,
      requestDigest: sha256(canonical(entry.request)),
    })),
  );
  assert.equal(Object.hasOwn(first.request, 'inheritedUserRequests'), false);
});

test('missing, changed or differently bound flat instruction sources fail before native preparation and cannot be silently dropped', async (t) => {
  const { root, host, bridge } = await setup(t),
    first = await completedParent(root, host, bridge, { instruction: 'Do not modify files.' }),
    second = await completedParent(root, host, bridge, { previous: first.continuationBasis }),
    path = join(
      root,
      '.clinx/browser-host-operations/change',
      first.request.input.id,
      'request.json',
    ),
    original = await readFile(path);
  for (const change of [
    null,
    { ...first.request, input: { ...first.request.input, instruction: 'Changed scope.' } },
    { ...first.request, taskId: 'different' },
    { ...first.request, input: { ...first.request.input, session: randomUUID() } },
    { ...first.request, input: { ...first.request.input, source: 'different' } },
    {
      ...first.request,
      input: {
        ...first.request.input,
        workItem: { id: 'different', declarationDigest: 'd'.repeat(64) },
      },
    },
    { ...first.request, cwd: '/different' },
    { ...first.request, socket: { ...first.request.socket, path: '/different.sock' } },
  ]) {
    if (change === null) await rm(path);
    else await json(path, change);
    const calls = host.calls.length;
    await assert.rejects(
      bridge.prepare('change', { session, previous: second.continuationBasis }),
      /ENOENT|Earlier user-request/,
    );
    assert.equal(host.calls.length, calls);
    await put(path, original);
  }
  assert.equal(host.state.count, 2);
});

test('a flat instruction source changed after preview is refused before sending while the reviewed source list remains archived', async (t) => {
  const { root, host, bridge } = await setup(t),
    first = await completedParent(root, host, bridge, { instruction: 'Inspect only.' }),
    second = await completedParent(root, host, bridge, { previous: first.continuationBasis }),
    third = await bridge.prepare('change', { session, previous: second.continuationBasis });
  await json(
    join(root, '.clinx/browser-host-operations/change', first.request.input.id, 'request.json'),
    { ...first.request, input: { ...first.request.input, instruction: 'Changed instruction.' } },
  );
  const stopped = await bridge.start('change', third.input);
  assert.equal(stopped.state, 'not-started');
  assert.equal(stopped.result.refusal, 'previous');
  assert.match(stopped.error, /Earlier user-request source is changed/);
  assert.deepEqual(stopped.request.inheritedUserRequests, second.request.inheritedUserRequests);
  assert.equal(host.state.count, 2);
  await bridge.start('change', third.input);
  assert.equal(host.state.count, 2);
});

test('legacy missing and changed predecessor bindings fail rather than claiming complete constraint coverage', async (t) => {
  const { root, host, bridge } = await setup(t),
    seed = await completedParent(root, host, bridge);
  const missing = await syntheticUserRequest(root, seed.request, {
    previous: { id: randomUUID(), digest: 'a'.repeat(64) },
  });
  await assert.rejects(
    bridge.prepare('change', { session, previous: missing.continuationBasis }),
    /ENOENT/,
  );
  const changed = await syntheticUserRequest(root, seed.request, {
    previous: { ...seed.continuationBasis, digest: 'b'.repeat(64) },
  });
  await assert.rejects(
    bridge.prepare('change', { session, previous: changed.continuationBasis }),
    /Preceding operation is unknown, damaged or changed/,
  );
  const selfId = randomUUID();
  const cycle = await syntheticUserRequest(root, seed.request, {
    id: selfId,
    previous: { id: selfId, digest: 'c'.repeat(64) },
  });
  await assert.rejects(
    bridge.prepare('change', { session, previous: cycle.continuationBasis }),
    /contains a cycle/,
  );
  assert.equal(host.state.count, 1);
});

test('flat self-links, duplicate references and source count overflow fail closed without silently truncating', async (t) => {
  const { root, host, bridge } = await setup(t),
    seed = await completedParent(root, host, bridge);
  const sources = [];
  for (let i = 0; i < 32; i++) {
    const source = await syntheticUserRequest(root, seed.request, {
      instruction: `Original limit ${i}.`,
    });
    sources.push({
      operation: source.request.input.id,
      requestDigest: sha256(canonical(source.request)),
    });
  }
  const selfId = randomUUID();
  for (const options of [
    {
      id: selfId,
      inheritedUserRequests: {
        version: 1,
        sources: [{ operation: selfId, requestDigest: 'a'.repeat(64) }],
      },
    },
    { inheritedUserRequests: { version: 1, sources: [sources[0], sources[0]] } },
    { inheritedUserRequests: { version: 1, sources }, instruction: 'A further explicit limit.' },
  ]) {
    const parent = await syntheticUserRequest(root, seed.request, options);
    await assert.rejects(
      bridge.prepare('change', { session, previous: parent.continuationBasis }),
      /self-link or duplicate|source limit exceeded/,
    );
  }
  assert.equal(host.state.count, 1);
});

test('legacy hop and aggregate source-byte budgets stop incomplete reconstruction without contacting the host', async (t) => {
  const { root, host, bridge } = await setup(t),
    seed = await completedParent(root, host, bridge);
  let parent = await syntheticUserRequest(root, seed.request, {
    instruction: 'Original boundary.',
  });
  for (let i = 0; i < 32; i++)
    parent = await syntheticUserRequest(root, seed.request, { previous: parent.continuationBasis });
  const before = host.calls.length;
  await assert.rejects(
    bridge.prepare('change', { session, previous: parent.continuationBasis }),
    /exceeds 32 hops/,
  );
  assert.equal(host.calls.length, before);
  const sources = [];
  for (let i = 0; i < 17; i++) {
    const source = await syntheticUserRequest(root, seed.request, {
      instruction: `Original constraint ${i}.`,
      padding: 64 * 1024,
    });
    sources.push({
      operation: source.request.input.id,
      requestDigest: sha256(canonical(source.request)),
    });
  }
  const flat = await syntheticUserRequest(root, seed.request, {
    inheritedUserRequests: { version: 1, sources },
  });
  await assert.rejects(
    bridge.prepare('change', { session, previous: flat.continuationBasis }),
    /1 MiB read budget/,
  );
  assert.equal(host.calls.length, before);
});

test('explicit predecessor survives a new bridge and recovery never submits the child twice', async (t) => {
  const { root, host, bridge } = await setup(t);
  const parent = await completedParent(root, host, bridge);
  assert.equal(parent.previousOperation, null);
  const child = await bridge.prepare('change', {
    session,
    previous: parent.continuationBasis,
    instruction: 'Review the remaining work.',
  });
  assert.match(child.markdown, /Explicit preceding operation/);
  assert.ok(child.markdown.includes(parent.request.input.id));
  await bridge.start('change', child.input);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  await waitFor(async () => (await inspectHostTurn(root, 'change', child.input.id)).result);
  await bridge.stop();
  const reopened = await reviewHostTurns(root, host.socket);
  t.after(() => reopened.stop());
  const restored = await reopened.inspect('change', child.input.id);
  assert.deepEqual(restored.previousOperation, {
    id: parent.request.input.id,
    state: 'completed',
    issue: null,
  });
  assert.deepEqual(restored.request.input.previous, parent.continuationBasis);
  assert.equal(restored.state, 'completed');
  await reopened.start('change', child.input);
  assert.equal(host.state.count, 2);
  // Missing parent makes the relationship unavailable, not the child's result.
  await rm(join(root, '.clinx/browser-host-operations/change', parent.request.input.id), {
    recursive: true,
  });
  const damaged = await reopened.inspect('change', child.input.id);
  assert.equal(damaged.state, 'completed');
  assert.equal(damaged.previousOperation.state, null);
  assert.match(damaged.previousOperation.issue, /ENOENT/);
  await reopened.start('change', child.input);
  assert.equal(host.state.count, 2);
});

test('a predecessor must match the reviewed digest, session and configured endpoint before native contact', async (t) => {
  const { root, host, bridge } = await setup(t);
  const parent = await completedParent(root, host, bridge);
  const count = host.calls.length;
  await assert.rejects(
    bridge.prepare('change', {
      session,
      previous: { ...parent.continuationBasis, digest: 'f'.repeat(64) },
    }),
    /changed/,
  );
  await assert.rejects(
    bridge.prepare('change', {
      session: '22222222-2222-4222-8222-222222222222',
      previous: parent.continuationBasis,
    }),
    /different session/,
  );
  assert.equal(host.calls.length, count);
  const otherHost = await native(root);
  const otherBridge = await reviewHostTurns(root, otherHost.socket);
  t.after(async () => {
    await otherBridge.stop();
    await otherHost.close();
  });
  await assert.rejects(
    otherBridge.prepare('change', { session, previous: parent.continuationBasis }),
    /host endpoint/,
  );
  assert.equal(otherHost.calls.length, 0);
});

test('changed predecessor after preview prevents submission while preserving its original result', async (t) => {
  const { root, host, bridge } = await setup(t);
  const parent = await completedParent(root, host, bridge);
  const child = await bridge.prepare('change', { session, previous: parent.continuationBasis });
  await put(
    join(root, `.clinx/browser-host-operations/change/${parent.request.input.id}/continuation.md`),
    'Changed archive',
  );
  await assertNotStarted(bridge.start('change', child.input), /damaged or changed/);
  assert.equal(host.state.count, 1);
  const changed = await inspectHostTurn(root, 'change', parent.request.input.id);
  assert.equal(changed.state, 'completed');
  assert.equal(changed.continuationBasis, null);
});

test('an unknown predecessor cannot be continued through a new bridge', async (t) => {
  const { root, host, bridge } = await setup(t, 'lost');
  const parent = await bridge.prepare('change', { session });
  await bridge.start('change', parent.input).catch(() => {});
  await bridge.stop();
  const reopened = await reviewHostTurns(root, host.socket);
  t.after(() => reopened.stop());
  const unknown = await reopened.inspect('change', parent.input.id);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.continuationBasis, null);
  await assert.rejects(
    reopened.prepare('change', {
      session,
      previous: { id: parent.input.id, digest: 'a'.repeat(64) },
    }),
    /unknown/,
  );
  assert.equal(host.state.count, 1);
});

test('independent turns in the same session do not infer a predecessor', async (t) => {
  const { root, host, bridge } = await setup(t);
  await completedParent(root, host, bridge);
  const independent = await completedParent(root, host, bridge);
  assert.equal(independent.previousOperation, null);
  assert.equal(independent.request.input.previous, undefined);
});

const checkoutGit = (root, ...args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
async function checkoutFixture(t) {
  const value = await setup(t);
  checkoutGit(value.root, 'init', '-b', 'feature/original');
  checkoutGit(
    value.root,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'Original fixture',
  );
  return value;
}
test('native preview binds checkout branch and commit and preserves exact-operation recovery', async (t) => {
  const { root, host, bridge } = await checkoutFixture(t);
  const p = await bridge.prepare('change', { session });
  assert.equal(p.checkout.branch, 'feature/original');
  assert.equal(p.checkout.commit, checkoutGit(root, 'rev-parse', 'HEAD'));
  checkoutGit(root, 'checkout', '-b', 'feature/other');
  const stopped = await bridge.start('change', p.input);
  assert.equal(stopped.state, 'not-started');
  assert.match(stopped.result.error, /Checkout changed/);
  assert.equal(host.state.count, 0);
  const fresh = await bridge.prepare('change', { session });
  const submitted = await bridge.start('change', fresh.input);
  assert.deepEqual(submitted.request.checkout, fresh.checkout);
  checkoutGit(root, 'checkout', 'feature/original');
  await bridge.start('change', fresh.input);
  assert.equal(host.state.count, 1);
});
test('same branch new commit invalidates native preview without starting work', async (t) => {
  const { root, host, bridge } = await checkoutFixture(t);
  const p = await bridge.prepare('change', { session });
  checkoutGit(
    root,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'Second fixture',
  );
  const stopped = await bridge.start('change', p.input);
  assert.equal(stopped.state, 'not-started');
  assert.match(stopped.result.error, /Checkout changed/);
  assert.equal(host.state.count, 0);
});

test('checkout change at the final idle read records not-started and never sends a turn', async (t) => {
  const { root, host, bridge } = await checkoutFixture(t);
  const p = await bridge.prepare('change', { session });
  let reads = 0;
  host.state.beforeRead = () => {
    if (++reads === 2) checkoutGit(root, 'checkout', '-b', 'feature/late-change');
  };
  const stopped = await bridge.start('change', p.input);
  assert.equal(stopped.state, 'not-started');
  assert.match(stopped.result.error, /Checkout changed before submission/);
  assert.equal(host.state.count, 0);
  const recovered = await bridge.start('change', p.input);
  assert.equal(recovered.state, 'not-started');
  assert.equal(recovered.request.checkout.branch, 'feature/original');
  assert.equal(host.state.count, 0);
});

async function assertNotStarted(promise, reason) {
  const result = await promise;
  assert.equal(result.state, 'not-started');
  assert.equal(result.result.state, 'not-started');
  assert.equal(result.result.turn, null);
  assert.match(result.result.error, reason);
  assert.equal(result.continuationIssue, null);
  assert.match(result.result.refusal, /^(record|source|context|previous|host|checkout)$/);
  return result;
}
test('missing task input is a durable refusal and survives restart without rereading damaged setup', async (t) => {
  const { root, host, bridge } = await setup(t);
  const preview = await bridge.prepare('change', {
    session,
    instruction: 'Retain the original request',
  });
  await rm(join(root, 'clinx.config.json'));
  const stopped = await assertNotStarted(
    bridge.start('change', preview.input),
    /ENOENT|not found|config/i,
  );
  assert.deepEqual(stopped.request.input, preview.input);
  assert.equal(host.state.count, 0);
  await bridge.stop();
  const reopened = await reviewHostTurns(root, host.socket);
  t.after(() => reopened.stop());
  const recovered = await reopened.start('change', preview.input);
  assert.equal(recovered.state, 'not-started');
  assert.equal(host.state.count, 0);
  assert.deepEqual(recovered.request, stopped.request);
});
test('source rebinding is archived against the reviewed directory and cannot attach to the replacement', async (t) => {
  const { root, host, bridge } = await setup(t);
  const preview = await bridge.prepare('change', { session, source: 'main' });
  const config = JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
  config.sources[0].path = 'replacement';
  await put(join(root, 'replacement/src/input.txt'), 'Original replacement');
  await json(join(root, 'clinx.config.json'), config);
  const before = host.calls.length;
  const stopped = await assertNotStarted(
    bridge.start('change', preview.input),
    /Source binding changed/,
  );
  assert.equal(stopped.request.cwd, await realpath(root));
  assert.equal(host.calls.length, before);
  assert.equal(host.state.count, 0);
});
test('a refused turn with an unwritable terminal result stays unknown and has no recovery basis', async (t) => {
  const { root, host, bridge } = await setup(t);
  const preview = await bridge.prepare('change', { session });
  host.state.beforeRead = async () => {
    const dir = join(root, '.clinx/browser-host-operations/change', preview.input.id);
    await symlink(join(root, 'missing-target'), join(dir, 'result.json'));
    host.state.policy = 'never';
  };
  await assert.rejects(bridge.start('change', preview.input), /Symlink/);
  assert.equal(host.state.count, 0);
  await assert.rejects(bridge.inspect('change', preview.input.id), /Symlink/);
});

const creationId = '44444444-4444-4444-8444-444444444444';
async function creationInput(root) {
  return { id: creationId, expectedDigest: (await hostSessionScopes(root, 'change')).digest };
}
test('explicit creation uses only native defaults and never starts a work turn; replay returns the record', async (t) => {
  const { root, host, bridge } = await setup(t, 'normal', true);
  const input = await creationInput(root);
  const created = await bridge.createSession('change', input);
  assert.equal(created.state, 'created');
  assert.equal(created.result.session, session);
  assert.deepEqual(
    host.calls.filter((x) => x.method === 'thread/start').map((x) => x.params),
    [{ cwd: await realpath(root) }],
  );
  assert.equal(
    host.calls.some((x) => ['thread/resume', 'turn/start'].includes(x.method)),
    false,
  );
  assert.deepEqual(await bridge.createSession('change', input), created);
  assert.equal(host.calls.filter((x) => x.method === 'thread/start').length, 1);
  const reopened = await reviewHostTurns(root, host.socket, true);
  t.after(() => reopened.stop());
  assert.deepEqual(await reopened.createSession('change', input), created);
  assert.equal(host.calls.filter((x) => x.method === 'thread/start').length, 1);
});
test('creation is separately opted in and rejects stale inputs before native calls', async (t) => {
  const disabled = await setup(t);
  await assert.rejects(() => disabled.bridge.createSession('change', {}), /disabled/);
  assert.equal(disabled.host.calls.length, 0);
  const { root, host, bridge } = await setup(t, 'normal', true);
  await assert.rejects(
    bridge.createSession('change', {
      ...(await creationInput(root)),
      expectedDigest: '0'.repeat(64),
    }),
    /changed/,
  );
  assert.equal(host.calls.length, 0);
  await assert.rejects(startReview(root, 'change', { allowHostCreate: true }), /requires/);
});
for (const mode of ['create-lost', 'create-wrong']) {
  test('uncertain creation stays recorded without replay: ' + mode, async (t) => {
    const { root, host, bridge } = await setup(t, mode, true),
      input = await creationInput(root);
    const result = await bridge.createSession('change', input);
    assert.equal(result.state, 'unknown');
    assert.match(result.result.error, mode === 'create-lost' ? /disconnected/ : /directory/);
    assert.deepEqual(await bridge.createSession('change', input), result);
    assert.deepEqual(await inspectHostSessionCreation(root, 'change', input.id), result);
    assert.equal(host.calls.filter((x) => x.method === 'thread/start').length, 1);
    assert.equal(
      host.calls.some((x) => x.method === 'turn/start'),
      false,
    );
  });
}
test('a task changed during creation preserves session identity without offering it as ready', async (t) => {
  const { root, host, bridge } = await setup(t, 'normal', true),
    input = await creationInput(root);
  host.state.onCreate = async () => {
    const file = join(root, 'clinx/tasks/change/contract.json');
    const task = JSON.parse(await readFile(file, 'utf8'));
    task.title = 'Changed requirement';
    await json(file, task);
  };
  const result = await bridge.createSession('change', input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.result.session, session);
  assert.match(result.result.error, /binding changed/);
});
test('HTTP creation requires its own capability, token, origin and durable request identity', async (t) => {
  const { root, host } = await setup(t);
  for (const allowHostCreate of [false, true]) {
    const server = await startReview(root, 'change', {
      allowHostTurns: true,
      codexSocket: host.socket,
      allowHostCreate,
    });
    try {
      const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
      const headers = {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Origin: server.origin,
      };
      const input = await creationInput(root);
      const post = (extra) =>
        fetch(server.origin + '/api/host-session-creations', {
          method: 'POST',
          headers: { ...headers, ...extra },
          body: JSON.stringify(input),
        });
      assert.equal((await post({ Authorization: '' })).status, 401);
      assert.equal((await post({ Origin: 'http://outside.test' })).status, 403);
      const response = await post({});
      assert.equal(response.status, allowHostCreate ? 200 : 403);
      const info = await (await fetch(server.origin + '/api/host-turns', { headers })).json();
      assert.equal(info.allowCreate, allowHostCreate);
      if (allowHostCreate) {
        const record = await response.json();
        assert.equal(record.state, 'created');
        assert.deepEqual(
          await (
            await fetch(server.origin + '/api/host-session-creations/' + input.id, { headers })
          ).json(),
          record,
        );
      }
    } finally {
      await server.stop();
    }
  }
  assert.equal(host.calls.filter((x) => x.method === 'thread/start').length, 1);
});

test('a reserved creation without a terminal record stays unknown across restart without native contact', async (t) => {
  const { root, host, bridge } = await setup(t, 'normal', true),
    input = await creationInput(root);
  await bridge.createSession('change', input);
  await rm(join(root, '.clinx/browser-host-sessions/change', input.id, 'result.json'));
  const calls = host.calls.length;
  const restarted = await reviewHostTurns(root, host.socket, true);
  t.after(() => restarted.stop());
  const recovered = await restarted.createSession('change', input);
  assert.equal(recovered.state, 'unknown');
  assert.equal(recovered.result, null);
  assert.equal(host.calls.length, calls);
});
test('creation refuses reused IDs, altered result bindings and escaped record paths', async (t) => {
  const { root, host, bridge } = await setup(t, 'normal', true),
    input = await creationInput(root);
  const created = await bridge.createSession('change', input),
    calls = host.calls.length;
  await assert.rejects(
    bridge.createSession('change', { ...input, source: 'main' }),
    /another request/,
  );
  await assert.rejects(inspectHostSessionCreation(root, 'change', '../escape'), /Invalid/);
  await json(join(root, '.clinx/browser-host-sessions/change', input.id, 'result.json'), {
    ...created.result,
    requestDigest: '0'.repeat(64),
  });
  await assert.rejects(inspectHostSessionCreation(root, 'change', input.id), /identity changed/);
  assert.equal(host.calls.length, calls);
});

test('failed native initialization is durably not-created, and a new explicit attempt can succeed', async (t) => {
  const { root, host, bridge } = await setup(t, 'initialize-lost', true),
    input = await creationInput(root);
  const refused = await bridge.createSession('change', input);
  assert.equal(refused.state, 'not-created');
  assert.equal(refused.result.dispatch, 'not-sent');
  assert.equal(refused.result.session, null);
  assert.equal(
    host.calls.some((x) => x.method === 'thread/start'),
    false,
  );
  const calls = host.calls.length;
  host.state.mode = 'normal';
  assert.deepEqual(await bridge.createSession('change', input), refused);
  assert.equal(host.calls.length, calls);
  const next = await bridge.createSession('change', {
    ...input,
    id: '55555555-5555-4555-8555-555555555555',
  });
  assert.equal(next.state, 'created');
  assert.equal(next.result.dispatch, 'attempted');
  assert.equal(host.calls.filter((x) => x.method === 'thread/start').length, 1);
  assert.equal(
    host.calls.some((x) => x.method === 'turn/start'),
    false,
  );
});
test('source drift before dispatch is not-created while a lost response after dispatch stays unknown', async (t) => {
  const before = await setup(t, 'normal', true),
    input = await creationInput(before.root);
  before.host.state.beforeInitialize = async () => {
    const path = join(before.root, 'clinx/tasks/change/contract.json');
    const task = JSON.parse(await readFile(path, 'utf8'));
    task.title = 'New scope';
    await json(path, task);
  };
  const refused = await before.bridge.createSession('change', input);
  assert.equal(refused.state, 'not-created');
  assert.equal(refused.result.dispatch, 'not-sent');
  assert.equal(
    before.host.calls.some((x) => x.method === 'thread/start'),
    false,
  );
  const after = await setup(t, 'create-lost', true);
  const unknown = await after.bridge.createSession('change', await creationInput(after.root));
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.result.dispatch, 'attempted');
});
test('dispatch records prevent a returned creation from masquerading as a safe retry', async (t) => {
  const { root, bridge } = await setup(t, 'normal', true),
    input = await creationInput(root);
  const created = await bridge.createSession('change', input);
  const directory = join(root, '.clinx/browser-host-sessions/change', input.id);
  await json(join(directory, 'result.json'), {
    ...created.result,
    state: 'not-created',
    dispatch: 'not-sent',
    session: null,
    error: 'changed',
  });
  await assert.rejects(inspectHostSessionCreation(root, 'change', input.id), /conflicts/);
  await json(join(directory, 'result.json'), created.result);
  await rm(join(directory, 'dispatch.json'));
  await assert.rejects(inspectHostSessionCreation(root, 'change', input.id), /conflicts/);
  await json(join(directory, 'result.json'), { ...created.result, dispatch: undefined });
  assert.equal((await inspectHostSessionCreation(root, 'change', input.id)).state, 'created');
});
test('creation refuses mismatched dispatch identities and unsafe not-created record shapes', async (t) => {
  const { root, bridge } = await setup(t, 'normal', true),
    input = await creationInput(root);
  const created = await bridge.createSession('change', input),
    directory = join(root, '.clinx/browser-host-sessions/change', input.id);
  const path = join(directory, 'dispatch.json'),
    dispatch = JSON.parse(await readFile(path, 'utf8'));
  await json(path, { ...dispatch, requestDigest: '0'.repeat(64) });
  await assert.rejects(inspectHostSessionCreation(root, 'change', input.id), /identity changed/);
  await json(path, dispatch);
  await json(join(directory, 'result.json'), { ...created.result, state: 'not-created' });
  await assert.rejects(inspectHostSessionCreation(root, 'change', input.id), /pre-dispatch/);
});

test('native repair work binds the selected run and refuses a changed receipt before sending', async (t) => {
  const { root, host, bridge } = await setup(t);
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const bytes = await readFile(join(root, run.out.receipt));
  const verification = {
    receipt: run.out.receipt,
    claim: 'local',
    digest: createHash('sha256').update(bytes).digest('hex'),
  };
  const prepared = await bridge.prepare('change', { session, verification, focus: 'build' });
  assert.deepEqual(prepared.input.verification, verification);
  assert.match(prepared.markdown, /selectedVerification/);
  assert.ok(prepared.markdown.includes(verification.receipt));
  await put(join(root, verification.receipt), Buffer.concat([bytes, Buffer.from('\n')]));
  const state = await bridge.start('change', prepared.input);
  assert.equal(state.state, 'not-started');
  assert.equal(host.state.count, 0);
  assert.match(state.error, /verification changed/);
});

// The host below is a protocol fixture, not a real AI. Its engineering check
// commands run locally; these assertions establish continuity, not AI delivery.
test('HTTP follow-up prepares explicit new context from a terminal parent without inheriting omitted selectors or sending on reads', async (t) => {
  const { root, host, bridge } = await setup(t);
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskPath = join(root, 'clinx/tasks/change/contract.json');
  const task = JSON.parse(await readFile(taskPath, 'utf8'));
  task.scenarios = ['original-path', 'repair-path'].map((id) => ({
    id,
    title: id === 'original-path' ? 'Original fixture path' : 'Selected repair path',
    surfaces: ['web'],
    entry: 'Original local fixture entry',
    preconditions: [],
    steps: ['Read the fixture output'],
    expected: ['The expected fixture value is visible'],
    recovery: 'Discard the isolated fixture',
    obligations: ['behavior'],
  }));
  await json(taskPath, task);
  const proofs = [];
  for (const scenario of task.scenarios) {
    const run = cli(root, 'verify', 'change', '--run');
    assert.equal(run.status, 0, run.err);
    proofs.push({
      receipt: run.out.receipt,
      claim: 'local',
      digest: createHash('sha256')
        .update(await readFile(join(root, run.out.receipt)))
        .digest('hex'),
    });
    await addFeedback(root, 'change', {
      id: scenario.id + '-problem',
      scenario: scenario.id,
      title: scenario.title + ' feedback',
      reportedAt: '2026-01-01T00:00:00Z',
      reporter: 'Original fixture reviewer',
      target: { identity: 'Original local fixture', revision: 'one' },
      expected: 'The expected fixture behavior',
      actual: 'A recorded fixture mismatch',
      steps: scenario.steps,
      references: [{ kind: 'receipt', path: run.out.receipt }],
    });
  }
  const original = await completedParent(root, host, bridge, {
    source: 'main',
    focus: 'verify',
    scenario: 'original-path',
    feedback: 'original-path-problem',
    verification: proofs[0],
  });
  await bridge.stop();
  const server = await startReview(root, 'change', {
    allowHostTurns: true,
    codexSocket: host.socket,
  });
  try {
    const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
    const headers = { Authorization: 'Bearer ' + token };
    const selectedContext = {
      focus: 'build',
      scenario: 'repair-path',
      feedback: 'repair-path-problem',
      verification: proofs[1],
    };
    const fragment = new URLSearchParams({
      previous: JSON.stringify(original.continuationBasis),
      ...selectedContext,
      verification: JSON.stringify(selectedContext.verification),
    });
    const callsBeforeRead = host.calls.length;
    assert.equal((await fetch(server.origin + '/agent#' + fragment)).status, 200);
    const response = await fetch(server.origin + '/api/host-turns/' + original.request.input.id, {
      headers,
    });
    assert.equal(response.status, 200);
    const inspected = await response.json();
    assert.equal(inspected.state, 'completed');
    assert.equal(inspected.connected, false);
    assert.deepEqual(inspected.continuationBasis, original.continuationBasis);
    assert.equal((await fetch(server.origin + '/api/host-turns', { headers })).status, 200);
    assert.equal(
      host.calls.length,
      callsBeforeRead,
      'shell and operation GETs do not contact the host',
    );
    const binding = {
      previous: inspected.continuationBasis,
      session: inspected.request.input.session,
      source: inspected.request.input.source,
    };
    const prepare = async (input) => {
      const response = await fetch(server.origin + '/api/host-turns/preview', {
        method: 'POST',
        headers: { ...headers, Origin: server.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const value = await response.json();
      assert.equal(response.status, 200, JSON.stringify(value));
      return value;
    };
    const next = await prepare({ ...binding, ...selectedContext });
    assert.notEqual(next.input.id, original.request.input.id);
    for (const [key, value] of Object.entries({ ...binding, ...selectedContext }))
      assert.deepEqual(next.input[key], value, key);
    assert.equal(next.contextSummary.focus, 'build');
    assert.equal(next.contextSummary.scenario.id, 'repair-path');
    assert.equal(next.contextSummary.feedback.id, 'repair-path-problem');
    assert.ok(next.markdown.includes(proofs[1].receipt));
    assert.ok(next.markdown.includes(original.continuationBasis.digest));
    assert.equal(host.state.count, 1, 'preparation does not submit a child turn');

    const withoutContext = await prepare(binding);
    for (const field of ['focus', 'scenario', 'feedback', 'verification'])
      assert.equal(Object.hasOwn(withoutContext.input, field), false, field);
    assert.deepEqual(withoutContext.input.previous, original.continuationBasis);
    assert.equal(withoutContext.input.session, original.request.input.session);
    assert.equal(withoutContext.input.source, original.request.input.source);
    assert.equal(withoutContext.contextSummary.scenario, null);
    assert.equal(withoutContext.contextSummary.feedback, null);
    assert.deepEqual(
      (await inspectHostTurn(root, 'change', original.request.input.id)).request,
      original.request,
    );
    assert.equal(host.state.count, 1);
  } finally {
    await server.stop();
  }
});

test('native preview keeps the recorded next step for locator-only context without sending it as an instruction', async (t) => {
  const { root, host, bridge } = await setup(t);
  const taskPath = join(root, 'clinx/tasks/change/contract.json');
  const task = JSON.parse(await readFile(taskPath, 'utf8'));
  task.scope = Array.from({ length: 12 }, () => 'x'.repeat(16384));
  await json(taskPath, task);
  const { checkpoint } = await import('../dist/task.js');
  const { openWorkspace } = await import('../dist/workspace.js');
  const next = 'Recorded guidance for the large task';
  await checkpoint(await openWorkspace(root), 'change', {
    focus: 'verify',
    state: 'handoff',
    summary: 'Ready for review',
    next,
    blockers: [],
  });
  const preview = await bridge.prepare('change', {
    session,
    instruction: 'This round has its own explicit request.',
  });
  assert.equal(preview.contextSummary.next, next);
  assert.equal(preview.contextSummary.focus, 'verify');
  assert.equal(preview.input.instruction, 'This round has its own explicit request.');
  assert.match(preview.markdown, /128 KiB/);
  assert.ok(!preview.markdown.includes(next));
  assert.equal(host.state.count, 0);
});

test('a new empty native session stays on its creating connection through preview refresh and its first turn', async (t) => {
  const { root, host, bridge } = await setup(t, 'new-empty', true);
  const created = await bridge.createSession('change', await creationInput(root));
  const first = await bridge.prepare('change', {
    session: created.result.session,
    allowLoad: true,
  });
  assert.equal(first.native.policyOrigin, 'session-creation');
  assert.equal(first.native.approvalPolicy, 'on-request');
  const second = await bridge.prepare('change', {
    session: created.result.session,
    instruction: 'Updated request',
  });
  assert.equal(second.native.policyOrigin, 'session-creation');
  assert.equal(host.calls.filter((c) => c.method === 'thread/resume').length, 0);
  assert.equal(host.calls.filter((c) => c.method === 'thread/start').length, 1);
  assert.equal(host.state.count, 0);
  await bridge.start('change', second.input);
  assert.equal(host.state.count, 1);
  assert.equal(host.state.connections, 1);
});

test('new-session connection survives a confirmed pre-dispatch context refusal and cannot change source binding', async (t) => {
  const { root, host, bridge } = await setup(t, 'new-empty', true);
  await bridge.createSession('change', await creationInput(root));
  const preview = await bridge.prepare('change', { session });
  await put(join(root, 'src/input.txt'), 'updated source');
  const refused = await bridge.start('change', preview.input);
  assert.equal(refused.state, 'not-started');
  assert.equal(host.state.count, 0);
  await assert.rejects(
    bridge.prepare('change', { session, source: 'main' }),
    /another task or project/,
  );
  const retried = await bridge.prepare('change', { session });
  assert.equal(retried.native.policyOrigin, 'session-creation');
  await bridge.start('change', retried.input);
  assert.equal(host.state.count, 1);
  assert.equal(host.calls.filter((c) => c.method === 'thread/start').length, 1);
});

test('new-session holds are bounded without replaying a known creation or dispatching a ninth creation', async (t) => {
  const { root, host, bridge } = await setup(t, 'fresh-many', true);
  const first = await creationInput(root);
  const saved = await bridge.createSession('change', first);
  for (let i = 1; i < 8; i++)
    assert.equal(
      (await bridge.createSession('change', { ...first, id: randomUUID() })).state,
      'created',
    );
  assert.deepEqual(await bridge.createSession('change', first), saved);
  const limited = await bridge.createSession('change', { ...first, id: randomUUID() });
  assert.equal(limited.state, 'not-created');
  assert.equal(limited.result.dispatch, 'not-sent');
  assert.match(limited.result.error, /Eight new sessions/);
  assert.equal(host.calls.filter((c) => c.method === 'thread/start').length, 8);
  assert.equal(host.state.count, 0);
});

for (const mutation of ['append', 'raw-format'])
  test(`inspected feedback ${mutation} changes before prepare or send never start a native turn`, async (t) => {
    const { root, host, bridge } = await setup(t);
    const saved = await addFeedback(root, 'change', {
      id: 'versioned-problem',
      title: 'Restored selection differs',
      reportedAt: '2026-01-01T00:00:00Z',
      reporter: 'Original fixture reviewer',
      target: { identity: 'Local restored view', revision: 'fixture-one' },
      expected: 'Saved selection appears',
      actual: 'Default selection appears',
      steps: ['Save', 'Reopen'],
      references: [],
    });
    const history = await listFeedback(root, 'change', 'versioned-problem');
    const feedbackSelection = { sequence: 1, digest: history.latestEventSha256 };
    const selected = { session, feedback: 'versioned-problem', feedbackSelection };
    const prepared = await bridge.prepare('change', selected);
    assert.deepEqual(prepared.input.feedbackSelection, feedbackSelection);
    assert.equal(host.state.count, 0);
    if (mutation === 'append')
      await updateFeedback(root, 'change', 'versioned-problem', {
        expectedSequence: 1,
        state: 'investigating',
        actor: 'Original fixture maintainer',
        summary: 'The next investigation step changed',
        next: 'Inspect restored data',
        references: [],
      });
    else {
      const path = join(root, saved.path);
      await writeFile(path, JSON.stringify(JSON.parse(await readFile(path, 'utf8'))) + '\n');
    }
    await assertNotStarted(
      bridge.start('change', prepared.input),
      /feedback changed since inspection/,
    );
    assert.equal(host.state.count, 0);
    const callsBeforePrepare = host.calls.length;
    await assert.rejects(bridge.prepare('change', selected), /feedback changed since inspection/);
    assert.equal(
      host.calls.length,
      callsBeforePrepare,
      'stale selection fails before native lookup',
    );
    const current = await listFeedback(root, 'change', 'versioned-problem');
    const freshSelection = { sequence: current.latest.sequence, digest: current.latestEventSha256 };
    const fresh = await bridge.prepare('change', {
      ...selected,
      feedbackSelection: freshSelection,
    });
    const { feedbackSelection: _selection, ...dropped } = fresh.input;
    await assert.rejects(bridge.start('change', dropped), /preview is missing/);
    assert.equal(host.state.count, 0);
    assert.equal((await bridge.start('change', fresh.input)).state, 'submitted');
    assert.equal(host.state.count, 1);
    host.send({
      method: 'turn/completed',
      params: { threadId: session, turn: { id: turn, status: 'completed' } },
    });
    const completed = await waitFor(async () => {
      const operation = await bridge.inspect('change', fresh.input.id);
      return operation.result ? operation : null;
    });
    assert.deepEqual(completed.request.input.feedbackSelection, freshSelection);
    const bytes = await readFile(
      join(root, '.clinx/browser-host-operations/change', fresh.input.id, 'request.json'),
    );
    const following = await bridge.prepare('change', {
      ...selected,
      feedbackSelection: freshSelection,
      previous: completed.continuationBasis,
    });
    assert.deepEqual(following.input.feedbackSelection, freshSelection);
    assert.deepEqual(following.input.previous, completed.continuationBasis);
    await bridge.stop();
    const replacement = await reviewHostTurns(root, host.socket);
    t.after(() => replacement.stop());
    const reopened = await replacement.inspect('change', fresh.input.id);
    assert.deepEqual(reopened.request.input.feedbackSelection, freshSelection);
    await replacement.start('change', fresh.input);
    assert.equal(host.state.count, 1, 'reopening an existing identity never resends it');
    assert.deepEqual(
      await readFile(
        join(root, '.clinx/browser-host-operations/change', fresh.input.id, 'request.json'),
      ),
      bytes,
    );
  });

async function nativeSkillFixture(root, host, useAs = 'method') {
  const name = 'review-boundaries';
  const bytes = Buffer.from('# Exact historical guide\n');
  const { resource } = await createProductResource(root, {
    requestId: randomUUID(),
    resource: {
      type: 'skill',
      name: 'Boundary review',
      skillName: name,
      description: 'Review an exact fixture boundary.',
      content: 'Read [guide](references/guide.md).',
      skillFiles: [{ path: 'references/guide.md', dataBase64: bytes.toString('base64') }],
    },
  });
  const detail = await readProductResourceDetail(root, resource.id);
  const selection = {
    connectionId: null,
    resourceId: resource.id,
    revision: 1,
    digest: detail.digest,
  };
  const preview = await projectCatalogSkill(root, selection);
  assert.equal(
    (await projectCatalogSkill(root, { ...selection, previewDigest: preview.previewDigest }, true))
      .outputVerified,
    true,
  );
  const saved = await captureProductResource(root, {
    id: randomUUID(),
    taskId: 'change',
    resourceId: resource.id,
    expectedRevision: 1,
    expectedDigest: detail.digest,
  });
  const adoption = await previewMaterialAdoption(root, 'change', saved.id, { useAs });
  assert.equal(
    (
      await decideProductMaterial(root, {
        id: randomUUID(),
        taskId: 'change',
        snapshotId: saved.id,
        decision: 'adopt',
        useAs,
        reason: 'Select exact method.',
        expectedPreviewDigest: adoption.previewDigest,
      })
    ).state,
    'adopted',
  );
  const path = join(await realpath(root), '.agents/skills', name, 'SKILL.md');
  host.state.skillRows = [
    { name, path, scope: 'repo', enabled: true, description: 'not retained' },
  ];
  return {
    name,
    bytes,
    resource,
    detail,
    selection,
    saved,
    skills: [{ snapshotId: saved.id, contentDigest: saved.contentDigest }],
    path,
    attachment: join(root, '.agents/skills', name, 'references/guide.md'),
  };
}

test('explicit native Skill input uses the task-selected historical bytes and is retained as a request, not invocation evidence', async (t) => {
  const { root, host, bridge } = await setup(t);
  const f = await nativeSkillFixture(root, host);
  const choices = await taskNativeSkillChoices(root, 'change');
  assert.equal(choices.verified, false);
  assert.equal(choices.items.length, 1);
  assert.equal(choices.items[0].snapshotId, f.saved.id);
  assert.equal(choices.items[0].revision, 1);
  // Updating the catalog does not change the installed or adopted exact v1.
  await updateProductResource(root, f.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: {
      skillFiles: [
        {
          path: 'references/guide.md',
          dataBase64: Buffer.from('# Latest is different\n').toString('base64'),
        },
      ],
    },
  });
  const ordinary = await bridge.prepare('change', {
    session,
    instruction: 'Review the current boundary.',
  });
  assert.equal(Object.hasOwn(ordinary, 'nativeSkills'), false);
  assert.equal(host.calls.filter((x) => x.method === 'skills/list').length, 0);
  const prepared = await bridge.prepare('change', {
    session,
    instruction: 'Use the selected method only within this task.',
    skills: f.skills,
  });
  assert.equal(host.state.count, 0);
  assert.deepEqual(prepared.input.skills, f.skills);
  assert.equal(prepared.nativeSkills.length, 1);
  assert.equal(prepared.nativeSkills[0].resourceDigest, f.detail.digest);
  assert.equal(prepared.nativeSkills[0].path, f.path);
  assert.equal(prepared.nativeSkills[0].revision, 1);
  assert.deepEqual(await readFile(f.attachment), f.bytes);
  assert.deepEqual(
    host.calls.filter((x) => x.method === 'skills/list').map((x) => x.params),
    [{ cwds: [await realpath(root)], forceReload: true }],
  );
  const { skills: _omitted, ...changed } = prepared.input;
  await assert.rejects(bridge.start('change', changed), /preview is missing, changed or expired/);
  assert.equal(host.state.count, 0);
  const record = await bridge.start('change', prepared.input);
  assert.equal(record.state, 'submitted');
  assert.deepEqual(record.request.nativeSkills, prepared.nativeSkills);
  const sent = host.calls.find((x) => x.method === 'turn/start').params;
  assert.equal(sent.input.length, 2);
  assert.deepEqual(sent.input[1], { type: 'skill', name: f.name, path: f.path });
  assert.match(sent.input[0].text, /Use the selected method only within this task/);
  assert.equal(host.calls.filter((x) => x.method === 'skills/list').length, 2);
  assert.equal((await bridge.start('change', prepared.input)).state, 'submitted');
  assert.equal(host.state.count, 1);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const done = await waitFor(async () => {
    const x = await inspectHostTurn(root, 'change', prepared.input.id);
    return x.result ? x : null;
  });
  assert.equal(done.state, 'completed');
  assert.deepEqual(done.request.nativeSkills, prepared.nativeSkills);
  assert.equal(host.state.count, 1);
});

test('only an explicitly adopted method may be selected, and preview rejects disabled, conflicting, excluded and duplicate inputs', async (t) => {
  const { root, host, bridge } = await setup(t);
  const f = await nativeSkillFixture(root, host, 'reference');
  const prepare = () => bridge.prepare('change', { session, skills: f.skills });
  assert.equal((await taskNativeSkillChoices(root, 'change')).items.length, 0);
  await assert.rejects(prepare(), /adopted as a method/);
  const adoption = await previewMaterialAdoption(root, 'change', f.saved.id, { useAs: 'method' });
  await decideProductMaterial(root, {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: f.saved.id,
    decision: 'adopt',
    useAs: 'method',
    reason: 'Change explicit use.',
    expectedPreviewDigest: adoption.previewDigest,
  });
  await assert.rejects(
    bridge.prepare('change', { session, purpose: 'work-items', skills: f.skills }),
  );
  await assert.rejects(bridge.prepare('change', { session, skills: [...f.skills, ...f.skills] }));
  const lease = bridge.acquireDelegation(randomUUID());
  try {
    await assert.rejects(
      lease.prepare('change', { session, skills: f.skills }, randomUUID()),
      /cannot select explicit native Skill/,
    );
  } finally {
    lease.release();
  }
  const match = host.state.skillRows[0];
  for (const rows of [
    [{ ...match, enabled: false }],
    [],
    [match, { ...match, path: '/unrelated/SKILL.md', scope: 'user' }],
    [{ ...match, scope: 'user' }],
  ]) {
    host.state.skillRows = rows;
    await assert.rejects(prepare(), /not uniquely enabled/);
  }
  host.state.skillRows = [match];
  const cfg = join(root, 'clinx.config.json');
  const original = JSON.parse(await readFile(cfg, 'utf8'));
  await json(cfg, {
    ...original,
    context: [
      {
        path: '.agents/skills/review-boundaries/references/guide.md',
        description: 'Exclude auxiliary file',
        when: ['always'],
        use: 'exclude',
      },
    ],
  });
  await assert.rejects(prepare(), /excludes a selected native Skill file/);
  // The exclusion must win even over corrupt local bytes, and before the
  // complete-image check reads an unowned file or an ownership record.
  await writeFile(f.attachment, 'excluded changed bytes');
  await assert.rejects(prepare(), /excludes a selected native Skill file/);
  await writeFile(f.attachment, f.bytes);
  for (const path of [
    '.agents/skills/review-boundaries/unowned.txt',
    '.clinx/install/resources/review-boundaries.json',
    '.clinx/install/resource-pending/review-boundaries.json',
  ]) {
    await json(cfg, {
      ...original,
      context: [{ path, description: 'Exclude image input', when: ['always'], use: 'exclude' }],
    });
    await assert.rejects(prepare(), /excludes a selected native Skill file or ownership record/);
  }
  await json(cfg, original);
  assert.equal((await prepare()).nativeSkills.length, 1);
  assert.equal(host.state.count, 0);
});

test('a missing or changed native binding stops before turn/start and retains the exact original reservation', async (t) => {
  const { root, host, bridge } = await setup(t);
  const f = await nativeSkillFixture(root, host);
  const preview = () => bridge.prepare('change', { session, skills: f.skills });
  let p = await preview();
  host.state.skillRows[0].enabled = false;
  let result = await bridge.start('change', p.input);
  assert.equal(result.state, 'not-started');
  assert.equal(host.state.count, 0);
  assert.deepEqual(result.request.nativeSkills, p.nativeSkills);
  assert.equal((await bridge.start('change', p.input)).state, 'not-started');
  host.state.skillRows[0].enabled = true;
  p = await preview();
  // Mutate one attachment during the pre-dispatch native listing, not merely
  // before the caller begins. A matching host path is insufficient.
  host.state.beforeSkills = async () => {
    await writeFile(f.attachment, 'Changed during discovery');
  };
  result = await bridge.start('change', p.input);
  assert.equal(result.state, 'not-started');
  assert.equal(host.state.count, 0);
  assert.equal(await readFile(f.attachment, 'utf8'), 'Changed during discovery');
  host.state.beforeSkills = undefined;
  await writeFile(f.attachment, f.bytes);
  p = await preview();
  await updateProductResource(root, f.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  result = await bridge.start('change', p.input);
  assert.equal(result.state, 'not-started');
  assert.equal(host.state.count, 0);
  assert.equal((await bridge.start('change', p.input)).state, 'not-started');
});

test('a forged ownership manifest cannot replace the exact task Skill bytes', async (t) => {
  const { root, host, bridge } = await setup(t);
  const f = await nativeSkillFixture(root, host);
  const changed = Buffer.from('# Different guide with matching forged ownership digest\n');
  await writeFile(f.attachment, changed);
  const manifest = join(root, '.clinx/install/resources', f.name + '.json');
  const record = JSON.parse(await readFile(manifest, 'utf8'));
  record.files.find((x) => x.path === 'references/guide.md').sha256 = sha256(changed);
  await json(manifest, record);
  await assert.rejects(
    bridge.prepare('change', { session, skills: f.skills }),
    /does not match the task-selected saved version/,
  );
  assert.equal(host.state.count, 0);
  assert.equal(host.calls.filter((x) => x.method === 'skills/list').length, 0);
});

test('optional native read metadata is consent-bound, matches exact completed host classifications and can be erased independently', async (t) => {
  const { root, host, bridge } = await setup(t),
    f = await nativeSkillFixture(root, host);
  await assert.rejects(bridge.prepare('change', { session, observeSkillReads: true }));
  const p = await bridge.prepare('change', {
    session,
    skills: f.skills,
    observeSkillReads: true,
    instruction: 'Check the selected entry without expanding scope.',
  });
  const { observeSkillReads: _omitted, ...changed } = p.input;
  await assert.rejects(bridge.start('change', changed), /preview is missing, changed or expired/);
  const record = await bridge.start('change', p.input);
  assert.equal(record.state, 'submitted');
  const entry = {
    type: 'commandExecution',
    id: 'PRIVATE_NATIVE_ITEM',
    source: 'agent',
    status: 'completed',
    exitCode: 0,
    cwd: await realpath(root),
    command: 'PRIVATE_COMMAND_BYTES',
    aggregatedOutput: 'PRIVATE_COMMAND_OUTPUT',
    commandActions: [{ type: 'read', path: f.path, name: 'SKILL.md', command: 'PRIVATE_ACTION' }],
  };
  const send = (item, threadId = session, turnId = turn, method = 'item/completed') =>
    host.send({ method, params: { threadId, turnId, item } });
  send(entry);
  send(entry);
  send({
    ...entry,
    id: 'private-relative',
    commandActions: [{ type: 'read', path: '.agents/skills/' + f.name + '/SKILL.md' }],
  });
  send({ ...entry, id: 'other-file', commandActions: [{ type: 'read', path: f.attachment }] });
  send({
    ...entry,
    id: 'unrelated',
    commandActions: [{ type: 'read', path: '/private/unselected-file' }],
  });
  send({ ...entry, id: 'failed', exitCode: 1 });
  send({ ...entry, id: 'user', source: 'userShell' });
  send({ ...entry, id: 'multi', commandActions: [...entry.commandActions, { type: 'unknown' }] });
  send({ ...entry, id: 'started' }, session, turn, 'item/started');
  send({ ...entry, id: 'wrong-thread' }, 'wrong-thread');
  send({ ...entry, id: 'wrong-turn' }, session, 'wrong-turn');
  send({ ...entry, id: 'contradiction' });
  send({ ...entry, id: 'contradiction', exitCode: 1 });
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const observed = await waitFor(async () => {
    const value = await readNativeSkillReadObservation(root, 'change', p.input.id);
    return value.state === 'available' ? value : null;
  });
  assert.equal(observed.observation.coverage, 'partial');
  assert.equal(observed.observation.skills.length, 1);
  assert.equal(observed.observation.skills[0].completedReadItems, 2);
  assert.equal(observed.observation.skills[0].snapshotId, f.saved.id);
  const settings = { enabled: true, retentionDays: 30 };
  const consent = await configureActivity(root, settings);
  await configureActivity(root, settings, consent.previewDigest);
  const selection = { taskId: 'change', kind: 'native-skill-read', recordId: p.input.id };
  const activity = await captureActivity(root, selection);
  assert.equal(activity.facts[0].occurredAt, null);
  await captureActivity(root, selection, activity.previewDigest);
  assert.equal((await captureActivity(root, selection, activity.previewDigest)).replayed, true);
  const history = await activityReport(root, 'change');
  assert.equal(history.retainedFacts, 1);
  assert.equal(history.resources[0].completedReadItems, 2);
  assert.equal(history.resources[0].partialNativeObservations, 1);
  assert.equal(history.causalImpact, 'not-established');
  const raw = JSON.stringify(observed);
  for (const value of [
    root,
    f.path,
    'PRIVATE_NATIVE_ITEM',
    'PRIVATE_COMMAND_BYTES',
    'PRIVATE_COMMAND_OUTPUT',
    'PRIVATE_ACTION',
    '/private/unselected-file',
  ])
    assert.equal(raw.includes(value), false);
  const original = await inspectHostTurn(root, 'change', p.input.id);
  assert.equal(original.state, 'completed');
  const request = {
    root,
    method: 'GET',
    pathname: '/api/product/materials/native-observations/' + p.input.id,
    searchParams: new URLSearchParams({ task: 'change' }),
  };
  assert.deepEqual((await productMaterialRoute(request, {})).body, observed);
  assert.equal(
    (
      await productMaterialRoute(
        {
          ...request,
          method: 'POST',
          pathname: request.pathname + '/remove',
          body: { digest: observed.digest },
        },
        {},
      )
    ).status,
    403,
  );
  await assert.rejects(
    removeNativeSkillReadObservation(root, 'change', p.input.id, { digest: '0'.repeat(64) }),
    /bytes changed/,
  );
  const cliRead = cli(root, 'resource', 'observation', p.input.id, '--task', 'change');
  assert.equal(cliRead.status, 0, cliRead.err);
  assert.deepEqual(cliRead.out, observed);
  assert.equal(
    cli(root, 'resource', 'observation-remove', p.input.id, '--task', 'change').status,
    3,
  );
  const removed = cli(
    root,
    'resource',
    'observation-remove',
    p.input.id,
    '--task',
    'change',
    '--apply',
    '--digest',
    observed.digest,
  );
  assert.equal(removed.status, 0, removed.err);
  assert.equal(removed.out.removed, true);
  assert.equal(
    (await readNativeSkillReadObservation(root, 'change', p.input.id)).state,
    'not-retained',
  );
  assert.deepEqual((await inspectHostTurn(root, 'change', p.input.id)).result, original.result);
  assert.equal((await bridge.start('change', p.input)).state, 'completed');
  assert.equal(
    (await readNativeSkillReadObservation(root, 'change', p.input.id)).state,
    'not-retained',
  );
  assert.equal(host.state.count, 1);
});

test('no extra native read observation is retained without opt-in; bound collector limit is partial rather than nonuse', async (t) => {
  const { root, host, bridge } = await setup(t),
    f = await nativeSkillFixture(root, host);
  const p = await bridge.prepare('change', { session, skills: f.skills });
  const record = await bridge.start('change', p.input);
  assert.throws(() => new NativeSkillReadCollector(record.request, turn), /consent/);
  const event = {
    threadId: session,
    turnId: turn,
    item: {
      type: 'commandExecution',
      id: 'one',
      source: 'agent',
      status: 'completed',
      exitCode: 0,
      cwd: root,
      commandActions: [{ type: 'read', path: f.path }],
    },
  };
  host.send({ method: 'item/completed', params: event });
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  await waitFor(async () => {
    const x = await inspectHostTurn(root, 'change', p.input.id);
    return x.result ? x : null;
  });
  assert.equal(
    (await readNativeSkillReadObservation(root, 'change', p.input.id)).state,
    'disabled',
  );
  const optIn = { ...record.request, input: { ...record.request.input, observeSkillReads: true } };
  const collector = new NativeSkillReadCollector(optIn, turn);
  for (let i = 0; i < 300; i++)
    collector.observe('item/completed', { ...event, item: { ...event.item, id: 'item-' + i } });
  const bounded = collector.snapshot(false, '0'.repeat(64));
  assert.equal(bounded.skills[0].completedReadItems, 256);
  assert.equal(bounded.coverage, 'partial');
  assert.equal(
    new NativeSkillReadCollector(optIn, turn).snapshot(true, '0'.repeat(64)).coverage,
    'partial',
  );
});

test('corrupt optional observation is never interpreted as evidence and can be removed by exact raw digest', async (t) => {
  const { root, host, bridge } = await setup(t),
    f = await nativeSkillFixture(root, host);
  const p = await bridge.prepare('change', { session, skills: f.skills, observeSkillReads: true });
  await bridge.start('change', p.input);
  host.send({
    method: 'turn/completed',
    params: { threadId: session, turn: { id: turn, status: 'completed' } },
  });
  const saved = await waitFor(async () => {
    const v = await readNativeSkillReadObservation(root, 'change', p.input.id);
    return v.state === 'available' ? v : null;
  });
  assert.equal(saved.observation.skills[0].completedReadItems, 0);
  const file = join(
    root,
    '.clinx/browser-host-operations/change',
    p.input.id,
    'skill-read-observation.json',
  );
  const original = JSON.parse(await readFile(file, 'utf8'));
  original.observation.skills[0].completedReadItems = 5;
  await writeFile(file, JSON.stringify(original));
  assert.equal((await readNativeSkillReadObservation(root, 'change', p.input.id)).state, 'invalid');
  await writeFile(file, 'private malformed metadata');
  const invalid = await readNativeSkillReadObservation(root, 'change', p.input.id);
  assert.equal(invalid.state, 'invalid');
  assert.equal(invalid.observation, null);
  assert.equal(JSON.stringify(invalid).includes('private malformed metadata'), false);
  assert.equal(
    (await removeNativeSkillReadObservation(root, 'change', p.input.id, { digest: invalid.digest }))
      .removed,
    true,
  );
  assert.equal((await inspectHostTurn(root, 'change', p.input.id)).state, 'completed');
});
