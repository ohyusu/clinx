import test from 'node:test';
import assert from 'node:assert/strict';
import { assess } from '../dist/inspect.js';
import { copyEdit, proposalFor } from '../dist/context/decision.js';
import { draftGoal } from '../dist/status.js';

async function propose(goal) {
  const proposed = await assess({ goal, roots: [] });
  const draft = draftGoal(proposed, { actor: 'self' }, true);
  assert.equal(proposed.intent.authority, 'read-only');
  assert.equal(proposed.intent.adopted, false);
  assert.equal(draft.detail, goal);
  return { draft, proposed };
}

test('a literal UI edit proposes an exact replacement, a reload and the requested guard', async () => {
  for (const [goal, target, original, replacement, guard] of [
    [
      '把首页标题从「路线」改成「班次」，页脚「服务中心」保持不变',
      '首页标题',
      '路线',
      '班次',
      '页脚「服务中心」保持不变',
    ],
    [
      '只把页面上的‘刷新’按钮文案改成‘重载’，不涉及同步逻辑。',
      '按钮文案',
      '刷新',
      '重载',
      '不涉及同步逻辑',
    ],
    [
      '只把保存按钮的文案从‘提交’改成‘保存’，不要改提交行为。',
      '保存按钮',
      '提交',
      '保存',
      '不要改提交行为',
    ],
    ['将‘提价’更正为‘提交’，只改首页标题。', '首页标题', '提价', '提交', '保持不变'],
    [
      '把首页标题从“预约，筛选下一页”改成“重试并发布”，不要实现断网同步。',
      '首页标题',
      '预约，筛选下一页',
      '重试并发布',
      '不要实现断网同步',
    ],
    [
      'Change the home title from “Retry” to “Preview”, keep “Refresh” unchanged.',
      'home title',
      'Retry',
      'Preview',
      'keep “Refresh” unchanged.',
    ],
  ]) {
    const { draft, proposed } = await propose(goal);
    assert.equal(draft.finish, 'change', goal);
    assert.equal(proposalFor(goal), undefined, goal);
    assert.deepEqual(proposed.intent.questions, [], goal);
    assert.deepEqual(
      proposed.cases.map((c) => c.id),
      ['copy-positive', 'copy-counterexample', 'copy-neighbor'],
      goal,
    );
    const [first, reload, neighbor] = draft.checks;
    assert.equal(first.category, 'required');
    assert(first.when.includes(target) && first.when.includes(original), goal);
    assert(first.expect.includes(replacement), goal);
    assert(reload.expect.includes(replacement), goal);
    assert.equal(neighbor.category, 'protect');
    assert(neighbor.expect.includes(guard), goal);
    if (goal.includes(guard))
      assert(
        draft.restrictions.some((r) => r.includes(guard)),
        goal,
      );
  }
});

test('other requested actions and explicit read-only limits survive a copy edit', async () => {
  for (const [goal, expected, finish, topic] of [
    [
      '把首页标题从「刷新」改成「重载」，筛选翻页时选择保持不变',
      'pagination-positive',
      'change',
      'filters',
    ],
    ['修复断网同步并把首页标题从「路线」改成「班次」', 'sync-positive', 'change'],
    ['把首页标题从「路线」改成「预约」并支持筛选翻页', 'pagination-positive', 'change', 'filters'],
    [
      '把首页标题从「取消」改成「预览」，同时实现会议室预约。',
      'booking-positive',
      'change',
      'allocation',
    ],
    ['把按钮文案从“部署”改为“完成”，然后发布。', 'copy-positive', 'release'],
    ['只读分析，把首页标题从「路线」改成「班次」，不要改代码。', 'copy-positive', 'diagnosis'],
  ]) {
    const { draft, proposed } = await propose(goal);
    const ids = proposed.cases.map((c) => c.id);
    assert(ids.includes(expected) && ids.includes('copy-positive'), goal);
    assert(!ids.includes('booking-cancel'), goal);
    assert.equal(draft.finish, finish, goal);
    assert.equal(draft.pendingRule?.topic, topic, goal);
  }
});

test('ambiguous pairs and arbitrary non-UI replacements do not become a literal UI promise', () => {
  for (const goal of [
    '将超时时间从“30”改成“90”',
    '把首页标题从「路线」改成「路线」',
    '调查首页标题从「路线」改成「班次」',
    '请不要把首页标题从「路线」改成「班次」',
    '把首页标题从「路线」改成「班次」，把页脚文案从「中心」改成「页面」',
    '把首页标题从「路线」改成「班次」或「换乘」',
    '把首页标题从「路线」改成「班次”',
  ])
    assert.equal(copyEdit(goal), undefined, goal);
});

test('UI literals do not grant or remove permission and adjacent actions remain visible', async () => {
  const label = '把首页标题从「路线」改成「不要修改代码」';
  assert.equal((await propose(label)).draft.finish, 'change');
  assert.equal((await propose(label + '，不要修改代码')).draft.finish, 'diagnosis');
  const combined = '标题“旧”改成“新”，保留“取消”功能并支持翻页筛选';
  assert.equal(proposalFor(combined), 'filters');
  const requirement = '把「重试」按钮改成「保存」，保留“筛选”按钮并实现离线同步';
  assert((await propose(requirement)).proposed.cases.some((c) => c.id === 'sync-positive'));
  const exclusion = '把「重试」按钮改成「保存」，不要实现离线同步';
  assert(!(await propose(exclusion)).proposed.cases.some((c) => c.id === 'sync-positive'));
});
