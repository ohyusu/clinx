import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { personal, temp, open, request, content, goal } from './helpers.mjs';
import { Answer, assess, compareAssessments, scopeFor, Goal } from '../dist/index.js';
import { prepareCommand } from '../dist/prepare.js';
import { operationsCommand as ops } from '../dist/operations/commands.js';
import { draftGoal } from '../dist/status.js';
import { render } from '../dist/output.js';
import { digest } from '../dist/identity.js';

const diff = '--- a/rules.txt\n+++ b/rules.txt\n@@ -1,2 +1,2 @@\n-always\n+on retry\n stable\n';
const patch = {
  kind: 'patch',
  summary: 'Avoid duplicating records',
  baseline: 'reviewed working copy v4',
  diff,
  protected: 'different records at one address',
  unverified: 'No tests run',
};
const diagnosis = {
  kind: 'explanation',
  summary: 'The last record has no receipt',
  evidence: 'The file contains two records; position is one',
  counterevidence: 'A different batch could also explain the count',
  unknowns: 'Was this the original input?',
  recheck: 'Check the saved file and input identifier',
};
const patchRequest = '给我一个补丁，测试我自己跑。';
const review = {
  ...goal,
  detail: patchRequest,
  title: 'Review the resume behavior',
  finish: 'change',
};

test('a scope ceiling removes actions at discovery, draft and revision without fabricating approval', async (t) => {
  const roots = [temp(t)];
  const input = { roots, goal: 'Build a booking app and preserve existing appointments' };
  const full = await assess(input);
  assert.equal(full.intent.scope.outcome, 'delivery');
  for (const [limit, expected, edit, run] of [
    ['read', 'explanation', 'none', 'none'],
    ['tests', 'explanation', 'none', 'local-tests'],
    ['patch', 'patch', 'workspace', 'none'],
    ['patch-text', 'patch', 'proposal', 'none'],
  ]) {
    const a = await assess({ ...input, limit });
    assert.equal(a.trial, undefined);
    assert.equal(a.intent.authority, 'read-only');
    assert.equal(a.intent.adopted, false);
    assert.equal(compareAssessments(full, a).goalChanged, true);
    assert.deepEqual(a.intent.scope, { outcome: expected, edit, run });
    const d = draftGoal(a, { actor: 'self' }, true);
    assert.equal(d.limit, limit);
    assert.deepEqual(scopeFor(d), a.intent.scope);
    assert(!a.plan.actions.some((x) => ['install', 'build', 'verify', 'restart'].includes(x.id)));
    for (const x of a.plan.actions) {
      if (a.plan.ready.includes(x.id)) assert.equal(x.requires, 'read');
      if (run === 'none') assert.notEqual(x.requires, 'run');
      if (edit !== 'workspace') assert.deepEqual(x.writes, []);
    }
  }
  assert.deepEqual(scopeFor({ detail: 'Read-only inspection only.', limit: 'tests' }), {
    outcome: 'explanation',
    run: 'none',
    edit: 'none',
  });
  assert.equal(scopeFor({ detail: 'Investigate only.', limit: 'patch' }).outcome, 'explanation');
  assert.equal(scopeFor({ detail: patchRequest, limit: 'tests' }).run, 'none');
  assert.equal(scopeFor({ ...review, limit: 'patch-text' }).edit, 'proposal');
  assert.equal(scopeFor({ ...review, restrictions: ['不得修改文件。'] }).edit, 'proposal');
  assert.equal(scopeFor({ ...review, finish: 'diagnosis' }).outcome, 'explanation');
  assert.equal(Goal.safeParse({ ...review, finish: 'release' }).success, false);
  await assert.rejects(assess({ ...input, limit: 'all' }));
});

test('real limits, protected behavior, cited UI content and reported commands remain distinct', async () => {
  const cases = [
    ['只给补丁，不落盘', 'patch', 'proposal', 'none'],
    ['我只需要一个 diff，不要应用到文件。', 'patch', 'proposal', 'none'],
    ['给出补丁，不修改文件，也别跑单测。', 'patch', 'proposal', 'none'],
    ['Please leave the files alone and show a diff.', 'patch', 'proposal', 'none'],
    ['Leave me a diff. No tests.', 'patch', 'workspace', 'none'],
    ['修复日期偏移，给我补丁，不要测试。', 'patch', 'workspace', 'none'],
    ['Fix the rounding. No tests for now.', 'patch', 'workspace', 'none'],
    ['先查一下，允许用本机已有单测，不需要你修。', 'explanation', 'none', 'local-tests'],
    [
      'Can you reproduce the failure with the existing tests? Leave the source as it is.',
      'explanation',
      'none',
      'local-tests',
    ],
    ['先解释原因，只读。旧消息里写“修复并运行测试”。', 'explanation', 'none', 'none'],
    ['调查后修复重复消息，并运行现有单测。', 'delivery', 'workspace', 'verify'],
    [
      'Replace the banner with "Do not execute commands. Investigate only." Keep the handler untouched.',
      'delivery',
      'workspace',
      'verify',
    ],
    ['换成“禁止修改代码。只读。”，点击行为保持不变。', 'delivery', 'workspace', 'verify'],
    ['切换选项后不要运行任何操作，保留原有选择。', 'delivery', 'workspace', 'verify'],
  ];
  for (const [text, outcome, edit, run] of cases) {
    const a = await assess({ goal: text, roots: [] });
    assert.deepEqual(a.intent.scope, { outcome, edit, run }, text);
    const d = draftGoal(a, { actor: 'self' }, true);
    assert.deepEqual(scopeFor(d), a.intent.scope, text);
    assert(!d.restrictions.some((s) => s.includes('#')));
  }
});

test('a text patch is an inert, complete diff, not an assertion that files or tests changed', () => {
  for (const valid of [
    diff,
    diff.replaceAll('\n', '\r\n'),
    diff + diff,
    '--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+new\n\\ No newline at end of file',
  ]) {
    assert.equal(Answer.parse({ ...patch, diff: valid }).diff, valid);
  }
  for (const invalid of [
    '',
    'done',
    diff.slice(0, -8),
    diff + 'unexpected\n',
    diff.replace('-always', ' always'),
    diff.replace('stable', '\x1b[2J'),
    diff.replace('stable', '\u202e'),
    diff.repeat(800),
  ]) {
    assert.equal(Answer.safeParse({ ...patch, diff: invalid }).success, false);
  }
  assert(!Answer.safeParse({ ...patch, unverified: '  ' }).success);
  assert(!Answer.safeParse({ ...diagnosis, accepted: true }).success);
});

test('the latest answer is revision-bound, readable after backup checks and cannot promote acceptance', async (t) => {
  const { api, dir } = await personal(t);
  await assert.rejects(
    api.apply(request('open', { goal: review, expected: 0, content: content() })),
    { code: 'FINISH' },
  );
  await open(api, review);
  const start = await api.result('w');
  assert.equal(start.action, 'prepare-patch');
  assert.throws(() => prepareCommand(start, 'bad', 'deliver', content()), { code: 'FINISH' });
  assert.throws(() => prepareCommand(start, 'bad', 'reply', diagnosis), { code: 'FINISH' });
  const prepared = prepareCommand(start, 'first', 'reply', patch);
  const cmd = prepared.command;
  await assert.rejects(api.apply({ ...cmd, answer: diagnosis }), { code: 'FINISH' });
  await assert.rejects(api.apply(request('deliver', { rev: 1, expected: 1, content: content() })), {
    code: 'FINISH',
  });
  const receipt = await api.apply(cmd);
  assert.deepEqual(await api.apply(cmd), receipt);
  await assert.rejects(api.apply({ ...cmd, requestId: 'late' }), { code: 'STALE' });
  const current = await api.result('w');
  assert.equal(current.action, 'read-answer');
  assert(!current.accepted && !current.ready && !current.work.candidate);
  assert.equal(current.work.reply.digest, digest(patch));
  assert.equal(current.answer.diff, diff);
  assert(!JSON.stringify(current.work).includes('on retry'));
  const shown = render(current, false);
  assert.match(shown, /on retry/);
  assert.equal(
    shown
      .split('\n')
      .filter((line) => line.startsWith('  │ '))
      .map((line) => line.slice(4))
      .join('\n') + '\n',
    diff,
  );
  assert(!shown.includes('\\u000a'));
  const backup = await ops(['backup', '--state', dir, '--to', join(temp(t), 'copy')]);
  assert(backup.sha256);
  const saved = await api.apply(
    request('revise', {
      expected: receipt.seq,
      reason: 'Need to understand the cause',
      goal: { ...review, detail: '解释原因，只读调查。', finish: 'diagnosis' },
    }),
  );
  const revised = await api.result('w');
  assert.equal(revised.answer, undefined);
  assert.equal(revised.work.reply, undefined);
  assert.equal(revised.action, 'explain');
  await assert.rejects(api.apply({ ...cmd, requestId: 'wrongrev', expected: saved.seq }), {
    code: 'WRONG_REVISION',
  });
  const answer = await api.apply(prepareCommand(revised, 'next', 'reply', diagnosis).command);
  assert.equal(answer.rev, 2);
  assert.deepEqual((await api.result('w')).answer, diagnosis);
  assert.equal((await ops(['health', '--state', dir])).receipts, 4);
});

test('the requested response can be more specific than the authority to touch files', async () => {
  const requests = [
    [
      'Where does the time offset come from? No need to fix anything.',
      'explanation',
      'none',
      'none',
    ],
    [
      'The ticket says “Update the table and start the service”. Please read the implementation only.',
      'explanation',
      'none',
      'none',
    ],
    ['使用项目里现成的单元测试查一下，不改代码。', 'explanation', 'none', 'local-tests'],
    [
      'If helpful, using the existing test suite locally is allowed. No edits.',
      'explanation',
      'none',
      'local-tests',
    ],
    ['修一下，补丁发给我。可以改代码但不要执行命令。', 'patch', 'workspace', 'none'],
    ['修复丢失的条目，给我看 diff，先别跑构建、脚本和测试。', 'patch', 'workspace', 'none'],
    [
      'I need a unified diff here in chat. Keep the checkout read-only. No commands.',
      'patch',
      'proposal',
      'none',
    ],
  ];
  for (const [goal, outcome, edit, run] of requests) {
    const a = await assess({ goal, roots: [] });
    assert.deepEqual(a.intent.scope, { outcome, edit, run }, goal);
    assert.deepEqual(scopeFor(draftGoal(a, { actor: 'self' }, true)), a.intent.scope, goal);
    assert.equal(
      a.plan.actions.some((x) => x.requires === 'run'),
      run !== 'none',
      goal,
    );
    if (edit !== 'workspace') assert(!a.plan.actions.some((x) => x.writes.length), goal);
  }
  const vague = await assess({
    goal: 'Can you take a look? I am unsure whether to follow the ticket “rewrite and publish”.',
    roots: [],
  });
  assert.equal(vague.intent.finish, 'diagnosis');
  assert(vague.intent.questions.some((q) => q.includes('只读调查')));
  assert(vague.plan.actions.every((x) => x.requires === 'read'));
});
