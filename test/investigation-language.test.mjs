import assert from 'node:assert/strict';
import test from 'node:test';
import { investigation, proposalFor, readOnlyRequest } from '../dist/context/decision.js';
import { inferIntent, shouldTraceFileOutput } from '../dist/context/intent.js';
import { assess } from '../dist/inspect.js';
import { draftGoal } from '../dist/status.js';
import { Goal } from '../dist/schema.js';

test('investigation limits survive natural phrasing, drafts and a conflicting request to edit', async () => {
  for (const goal of [
    '预订时段时网页卡住了，麻烦只查原因。',
    '筛选条件丢了。只帮我看看。',
    '请帮忙先别动代码，修复失败的发布流程需要做什么？',
    '只帮我查一下重复扣款的原因。',
    '能帮忙只读排查一个权限问题吗？',
    '帮我先看看对账慢出在哪一步。',
    'Just inspect the page filter.',
    'Could you please only investigate booking failures?',
    'Show what happens on release. Read-only please.',
    'Find the broken link without changing anything.',
    'Check the crash. No code changes.',
    '把标题改成“先别动代码”，但先不要执行命令。',
  ]) {
    assert.equal(readOnlyRequest(goal), true, goal);
    assert.equal(proposalFor(goal), undefined, goal);
    const result = await assess({ goal, roots: [] });
    assert.equal(result.intent.finish, 'diagnosis', goal);
    assert(!result.plan.actions.some((a) => a.requires === 'change'), goal);
    const draft = draftGoal(result, { actor: 'self' }, true);
    const overridden = { ...draft, finish: 'change' };
    assert(investigation(overridden), goal);
    assert(!Goal.safeParse(overridden).success, goal);
  }
});

test('scoped product constraints, read-only roles and quoted control names remain editable', () => {
  for (const goal of [
    '把按钮标签从“只查原因”换成“只帮我看看”。',
    '开启只读模式，保留当前权限。',
    '只读用户不能编辑记录，管理员可以。',
    '调整页脚，不要改已有行为。',
    '更新列表样式，不要修改代码的行为。',
    'Change the label to “No code changes”.',
    'Update the “Just inspect” button.',
    'Add a read-only mode without changing existing behavior.',
    'Fix the filter without changing anything else.',
    'Rename the API, do not change code behavior.',
  ]) {
    assert(!readOnlyRequest(goal), goal);
    assert.equal(inferIntent(goal).intent.finish, 'change', goal);
  }
});

test('spoken interruption and continuation stay with the selected file and off unrelated delivery channels', () => {
  for (const text of [
    '在线报表导出中途挂了，再跑一遍开头重复了。只查原因。',
    '提单下载失败后继续跑，最前面几行没了。只帮忙看看。',
    'I stopped my weekly download, then ran it again. Just inspect.',
    'Entries are missing after restarting an export. Read only please.',
    'Check repeated rows in my CSV without changing anything.',
  ]) {
    assert(shouldTraceFileOutput(text), text);
    assert.equal(inferIntent(text).intent.finish, 'diagnosis', text);
  }
  for (const text of [
    '发票提醒重发后客户收了两遍。只查原因。',
    'Retry the webhook after a restart. Just inspect.',
    '下载已完成，接着跑支付扣款。只帮我看看。',
  ]) {
    assert(!shouldTraceFileOutput(text), text);
    assert.equal(inferIntent(text).intent.finish, 'diagnosis', text);
  }
});
