import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOST_TURN_OUTPUT_BYTES,
  HostTurnOutputCollector,
  serializeHostTurnOutput,
  parseHostTurnResult,
} from '../dist/host-turn-output.js';
import { hostTurnOutputSchema, hostTurnResultSchema } from '../dist/schema.js';

const binding = {
  id: '12345678-1234-4234-8234-123456789abc',
  taskId: 'change',
  requestDigest: 'a'.repeat(64),
  threadId: '12345678-1234-4234-8234-123456789def',
  turnId: 'turn-1',
};
const params = (item, extra = {}) => ({
  threadId: binding.threadId,
  turnId: binding.turnId,
  item,
  ...extra,
});
const message = (id, text, phase = null) => ({ type: 'agentMessage', id, text, phase });

test('host output retains only matching completed display items and latest aggregate diff', () => {
  const collector = new HostTurnOutputCollector(binding);
  for (const type of ['reasoning', 'userMessage', 'commandExecution', 'mcpToolCall'])
    collector.observe('item/completed', params({ type, id: type, text: 'private raw content' }));
  collector.observe('item/started', params(message('started', 'not completed')));
  collector.observe('item/agentMessage/delta', { ...params(null), delta: 'stream text' });
  collector.observe(
    'item/completed',
    params(message('other-thread', 'ignore'), { threadId: 'other' }),
  );
  collector.observe('item/completed', params(message('other-turn', 'ignore'), { turnId: 'other' }));
  collector.observe(
    'item/completed',
    params(message('answer', '<script>literal</script>', 'final_answer')),
  );
  collector.observe('turn/diff/updated', { ...params(null), diff: 'first diff' });
  collector.observe('turn/diff/updated', { ...params(null), diff: 'latest diff' });
  const output = collector.snapshot();
  assert.deepEqual(output.messages, [
    { id: 'answer', text: '<script>literal</script>', phase: 'final_answer', truncated: false },
  ]);
  assert.deepEqual(output.diff, { text: 'latest diff', truncated: false });
  assert.equal(output.incomplete, false);
  assert.ok(!serializeHostTurnOutput(output).includes('private raw content'));
});

test('completed messages replace the same id and accept omitted or null phase', () => {
  const collector = new HostTurnOutputCollector(binding);
  collector.observe('item/completed', params(message('same', 'earlier', 'commentary')));
  collector.observe(
    'item/completed',
    params({ type: 'agentMessage', id: 'same', text: 'final complete text' }),
  );
  collector.observe('item/completed', params(message('null-phase', 'known text')));
  assert.deepEqual(
    collector.snapshot().messages.map(({ id, text, phase }) => ({ id, text, phase })),
    [
      { id: 'same', text: 'final complete text', phase: null },
      { id: 'null-phase', text: 'known text', phase: null },
    ],
  );
  collector.observe('item/completed', params({ type: 'agentMessage', id: 'same', text: 7 }));
  assert.deepEqual(
    collector.snapshot().messages.map((x) => x.id),
    ['null-phase'],
  );
  assert.equal(collector.snapshot().incomplete, true);
});

test('native file change kind objects normalize move_path and preserve host status', () => {
  const collector = new HostTurnOutputCollector(binding);
  for (const status of ['inProgress', 'completed', 'failed', 'declined']) {
    collector.observe(
      'item/completed',
      params({
        type: 'fileChange',
        id: status,
        status,
        changes: [
          { path: 'new.ts', kind: { type: 'add' }, diff: '+new' },
          { path: 'old.ts', kind: { type: 'delete' }, diff: '-old' },
          { path: 'before.ts', kind: { type: 'update', move_path: 'after.ts' }, diff: 'change' },
          { path: 'same.ts', kind: { type: 'update', move_path: null }, diff: 'same path' },
        ],
      }),
    );
  }
  const output = collector.snapshot();
  assert.deepEqual(
    output.fileChanges.map((x) => x.status),
    ['inProgress', 'completed', 'failed', 'declined'],
  );
  assert.deepEqual(
    output.fileChanges[0].changes.map(({ kind, movePath }) => ({ kind, movePath })),
    [
      { kind: 'add', movePath: null },
      { kind: 'delete', movePath: null },
      { kind: 'update', movePath: 'after.ts' },
      { kind: 'update', movePath: null },
    ],
  );
  assert.equal(output.incomplete, false);
});

test('malformed selected output is isolated and marks incompleteness', () => {
  const collector = new HostTurnOutputCollector(binding);
  collector.observe(
    'item/completed',
    params({
      type: 'fileChange',
      id: 'files',
      status: 'completed',
      changes: [
        { path: 'good.ts', kind: { type: 'update' }, diff: 'safe text' },
        { path: 'bad.ts', kind: 'update', diff: 'old unsupported shape' },
      ],
    }),
  );
  collector.observe('item/completed', params(message('bad-phase', 'text', 'analysis')));
  collector.observe('turn/diff/updated', { ...params(null), diff: {} });
  collector.observe('item/completed', params(null));
  const output = collector.snapshot();
  assert.equal(output.incomplete, true);
  assert.equal(output.fileChanges[0].changes.length, 1);
  assert.equal(output.messages.length, 0);
  assert.equal(output.diff, null);
});

test('bounded archive counts escaped UTF-8 bytes and marks all truncated or dropped content', () => {
  const collector = new HostTurnOutputCollector(binding);
  for (let i = 0; i < 70; i++)
    collector.observe('item/completed', params(message(`message-${i}`, '\u0001😀'.repeat(24000))));
  collector.observe(
    'item/completed',
    params({
      type: 'fileChange',
      id: 'many-files',
      status: 'completed',
      changes: Array.from({ length: 70 }, (_, i) => ({
        path: `file-${i}`,
        kind: { type: 'add' },
        diff: '+line\n'.repeat(15000),
      })),
    }),
  );
  const output = collector.snapshot(),
    bytes = serializeHostTurnOutput(output);
  assert.ok(Buffer.byteLength(bytes) <= HOST_TURN_OUTPUT_BYTES);
  assert.ok(output.messages.length <= 64);
  assert.ok(output.fileChanges.every((x) => x.changes.length <= 64));
  assert.equal(output.incomplete, true);
  assert.ok(
    output.messages.some((x) => x.truncated) ||
      output.fileChanges.some((x) => x.changes.some((change) => change.truncated)),
  );
  assert.ok(hostTurnOutputSchema.safeParse(JSON.parse(bytes)).success);
});

test('collector snapshots are isolated and schema keeps old result records compatible', () => {
  const collector = new HostTurnOutputCollector(binding);
  collector.observe('item/completed', params(message('answer', 'original')));
  const copy = collector.snapshot();
  copy.messages[0].text = 'changed';
  assert.equal(collector.snapshot().messages[0].text, 'original');
  assert.equal(
    hostTurnOutputSchema.safeParse({ ...copy, reasoning: 'never stored' }).success,
    false,
  );
  assert.equal(
    hostTurnResultSchema.safeParse({
      version: 1,
      id: binding.id,
      taskId: binding.taskId,
      requestDigest: binding.requestDigest,
      finishedAt: new Date().toISOString(),
      state: 'completed',
      turn: binding.turnId,
      error: null,
    }).success,
    true,
  );
});

test('refusal diagnostics cannot turn submitted or unknown outcomes into safe retry records', () => {
  const base = {
    version: 1,
    id: binding.id,
    taskId: binding.taskId,
    requestDigest: binding.requestDigest,
    finishedAt: new Date().toISOString(),
    state: 'not-started',
    turn: null,
    error: 'Context changed',
    refusal: 'context',
  };
  assert.equal(parseHostTurnResult(base).result.refusal, 'context');
  for (const state of ['completed', 'failed', 'interrupted', 'unknown'])
    assert.throws(() => parseHostTurnResult({ ...base, state }), /Refusal metadata/);
  assert.throws(() => parseHostTurnResult({ ...base, turn: 'turn-1' }), /Refusal metadata/);
  assert.throws(() => parseHostTurnResult({ ...base, refusal: 'guess' }));
});
