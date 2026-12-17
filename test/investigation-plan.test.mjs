import test from 'node:test';
import assert from 'node:assert/strict';
import { assess } from '../dist/index.js';
import { sessionNote } from '../dist/session.js';
import { requestedReproduction } from '../dist/context/plan.js';

test('a diagnostic plan returns an explanation without turning hypothetical checks into operations', async () => {
  for (const goal of [
    '只读排查导出中断后恢复时为什么缺少一行。',
    'Why does filtering reset? Read only please.',
    '先查原因。复现步骤在原文里，不要运行。',
    'Investigate how to reproduce the issue. Do not modify code.',
    '只调查一下。界面显示“运行测试”。',
  ]) {
    const a = await assess({ goal, roots: [] });
    assert.equal(a.intent.finish, 'diagnosis', goal);
    assert.ok(
      a.plan.actions.every((x) => x.requires === 'read' && x.writes.length === 0),
      goal,
    );
    assert.equal(a.plan.actions.at(-1).id, 'explain');
    assert.match(sessionNote(a).text, /仅作只读调查/);
  }
});
test('explicit investigation with a reproduction may propose running but has no repair step', async () => {
  for (const goal of [
    '请调查原因。请在本机复现一次，不要修改代码。',
    'Please investigate and run the tests. Do not edit any files.',
  ]) {
    const a = await assess({ goal, roots: [] });
    assert.equal(a.intent.finish, 'diagnosis', goal);
    assert.ok(
      a.plan.actions.some((x) => x.requires === 'run'),
      goal,
    );
    assert.ok(!a.plan.actions.some((x) => x.requires === 'change'), goal);
    assert.equal(a.plan.ready.includes('reproduce'), false);
    assert.match(sessionNote(a).text, /运行授权/);
  }
  for (const goal of [
    'Please run the tests. Read-only inspection only.',
    'Please investigate. I used to run tests.',
    '只读。请复现。',
    '先调查。复现步骤见上文',
    'Do not run the tests.',
    'The menu item is “run tests”.',
  ]) {
    assert.equal(requestedReproduction(goal), false, goal);
  }
});
