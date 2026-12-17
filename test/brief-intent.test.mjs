import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeDocument, assess, Brief, compareAssessments, draftGoal } from '../dist/index.js';
import { temp } from './helpers.mjs';

async function selection(quote, kind, answer) {
  const doc = await analyzeDocument(Buffer.from(quote));
  const { when, expect, ...item } = doc.items[0];
  return Brief.parse({ ...doc, items: [{ ...item, kind, ...(answer ? { answer } : {}) }] });
}

test('product controls do not request release and a separate delivery instruction still counts', async () => {
  for (const goal of [
    '当用户点击发布按钮时，显示确认提示。',
    '点击「发布」时显示确认',
    '为部署按钮增加说明',
    '展览列表 /exhibitions 的筛选翻页与发布确认 browse filter page publish',
    '修复发布确认流程和部署前的弹窗',
    '发布前弹窗应列出未保存的内容',
    '为发布对话框增加取消选项',
    '发布时显示二次确认框',
    'Improve keyboard navigation in the release confirmation dialog.',
    'Update the deployment prompt and release-confirmation modal',
    'Show a confirmation when users click Release.',
    'Rename the Deploy button',
    'When I press the “Preview” button, the selected trip should appear.',
  ]) {
    const { intent } = await assess({ goal, roots: [] });
    assert.equal(intent.finish, 'change', goal);
    assert(!intent.questions.some((q) => q.includes('授权发布')));
  }
  for (const [goal, finish] of [
    ['修复发布按钮并部署到测试环境', 'release'],
    ['Fix the Release button, then deploy this build.', 'release'],
    ['部署并提供观察指标', 'release'],
    ['发布到生产前确认', 'release'],
    ['修改发布确认，完成后部署', 'release'],
    ['请发布确认过的版本', 'release'],
    ['Fix the release confirmation and deploy to staging.', 'release'],
    ['Release the confirmed build after review.', 'release'],
    ['修正部署按钮，在本机预览', 'preview'],
    ['调查为什么发布按钮没有反应', 'diagnosis'],
  ])
    assert.equal((await assess({ goal, roots: [] })).intent.finish, finish, goal);
});

test('a suggested summary and an explicit instruction are distinct for personal and team drafts', async () => {
  const goal = '部署新版本';
  const brief = await selection(goal, 'requirement');
  const input = { goal, brief, roots: [] };
  const suggestion = await assess({ ...input, goalSource: 'selection' });
  const request = await assess(input);
  for (const personal of [true, false]) {
    const author = { actor: 'owner' };
    const proposal = draftGoal(suggestion, author, personal);
    assert.equal(proposal.finish, 'change');
    assert.equal(proposal.checks[0].origin.line, 1);
    assert.equal(draftGoal(request, author, personal).finish, 'release');
  }
  assert.equal(suggestion.intent.authority, 'read-only');
  assert(!suggestion.intent.questions.some((q) => q.includes('授权发布')));
  assert(request.intent.questions.some((q) => q.includes('授权发布')));
  assert.equal(compareAssessments(suggestion, request).goalChanged, true);
  await assert.rejects(assess({ goal, roots: [], goalSource: 'selection' }));
});

test('question and answer both inform engineering discovery without setting the delivery stage', async (t) => {
  const root = temp(t);
  writeFileSync(join(root, 'query.js'), 'export const list = (filter, page) => ({filter,page});');
  writeFileSync(join(root, 'restore.js'), 'export function restoreApplied() {}');
  const question = '发布后，筛选再翻到第二页是否继续展示所有班次？';
  const answer = '使用 restoreApplied，仅展示命中的班次。';
  const brief = await selection(question, 'question', answer);
  const a = await assess({ goal: '班次列表', brief, roots: [root] });
  assert.equal(a.intent.finish, 'change');
  assert(a.cases.some((c) => c.id === 'pagination-counterexample'));
  assert.deepEqual(a.suggestions.map((s) => s.path).sort(), ['query.js', 'restore.js']);
  const goal = draftGoal(a, { actor: 'self' }, true);
  assert.deepEqual(
    goal.checks.filter((c) => c.category !== 'explore').map((c) => [c.when, c.expect]),
    [[question, answer]],
  );
});

test('a document-only suggestion cannot introduce a test run when saved under an investigation limit', async () => {
  const goal = 'Review the booking calendar and run the existing unit tests.';
  const brief = await selection(goal, 'requirement');
  const a = await assess({ goal, brief, goalSource: 'selection', roots: [], limit: 'tests' });
  assert.equal(a.intent.scope.run, 'none');
  assert(a.plan.actions.every((step) => step.requires === 'read'));
  const { scopeFor } = await import('../dist/index.js');
  const draft = draftGoal(a, { actor: 'self' }, true);
  assert.equal(draft.limit, 'read');
  assert.deepEqual(scopeFor(draft), a.intent.scope);
});
