import test from 'node:test';
import assert from 'node:assert/strict';
import { inferIntent } from '../dist/context/intent.js';
import { copyEdit, investigation, proposalFor, readOnlyRequest } from '../dist/context/decision.js';
import { assess } from '../dist/inspect.js';
import { draftGoal } from '../dist/status.js';
import { sessionNote } from '../dist/session.js';

test('a named destination and neighbor become specific manual checks without an invented old value', async () => {
  for (const [goal, place, value, neighbor, keep] of [
    ['把首页标题改成 New，保留页脚 Stable。', '首页标题', 'New', '页脚', 'Stable'],
    [
      '请将登录页的标题设置为「欢迎回来」，页眉“账户中心”保持原样。',
      '登录页的标题',
      '欢迎回来',
      '页眉',
      '账户中心',
    ],
    [
      '将保存按钮的文案改为“确认提交”，保留取消按钮「关闭」。',
      '保存按钮的文案',
      '确认提交',
      '取消按钮',
      '关闭',
    ],
    ['把页脚改成 服务中心，保留副标题 帮助。', '页脚', '服务中心', '副标题', '帮助'],
    ['设置页标签换成「已完成」，保留页签「待处理」。', '设置页标签', '已完成', '页签', '待处理'],
    [
      'Change the home heading to New and keep the footer Stable.',
      'home heading',
      'New',
      'footer',
      'Stable',
    ],
    [
      'Set the primary button label to "Save now", preserve the secondary button as "Go back".',
      'primary button label',
      'Save now',
      'secondary button',
      'Go back',
    ],
    [
      'Please update the settings page title to “Hello, world!”, keep the label at "Account".',
      'settings page title',
      'Hello, world!',
      'label',
      'Account',
    ],
  ]) {
    assert.equal(copyEdit(goal), undefined, goal);
    const assessment = await assess({ goal, roots: [] });
    assert.equal(assessment.intent.authority, 'read-only');
    assert.equal(assessment.intent.adopted, false);
    assert(assessment.cases.every((c) => c.state === 'proposed'));
    const draft = draftGoal(assessment, { actor: 'self' }, true);
    assert.equal(draft.detail, goal);
    assert.equal(draft.finish, 'change');
    assert.equal(draft.checks.length, 3);
    assert(draft.checks.every((c) => c.method === 'review'));
    const [positive, counterexample, guard] = draft.checks;
    assert.equal(positive.category, 'required');
    assert.equal(positive.when, '从实际入口查看「' + place + '」', goal);
    assert.equal(positive.expect, '该处准确显示「' + value + '」');
    assert(counterexample.when.includes(place) && counterexample.when.includes('重新打开'));
    assert.equal(counterexample.expect, '该处仍显示「' + value + '」');
    assert.equal(guard.category, 'protect');
    assert(guard.when.includes(neighbor));
    assert.equal(guard.expect, '该处仍显示「' + keep + '」');
    assert(draft.restrictions.some((r) => r.includes(neighbor) && r.includes(keep)));
    const note = sessionNote(assessment);
    assert.equal(note.saved, false);
    assert(note.text.includes(guard.expect) && note.text.includes(positive.expect));
    assert(!note.text.includes('通用示例'));
  }
});

test('an unchanged control uses its own baseline, with no made-up displayed text', () => {
  for (const [goal, place] of [
    ['请将提交按钮文字改为「继续」，页脚保持不变。', '页脚'],
    ['Rename the dialog title to Confirm, keep the back button unchanged.', 'back button'],
  ]) {
    const { intent, cases } = inferIntent(goal);
    assert.equal(cases[2].expect, '该处的文字保持原样');
    assert(cases[2].when.includes(place));
    assert(intent.protect.some((v) => v.includes(place)));
  }
  const [first, , other] = inferIntent('将帮助页的副标题改为“使用指南”').cases;
  assert(first.expect.includes('使用指南'));
  assert(!other.expect.includes('使用指南'));
});

test('unbounded, ambiguous, private or compound requests retain ordinary suggestions', () => {
  for (const goal of [
    '把首页和详情页标题改为“首页”',
    '把首页标题改成 New 或 Better',
    '把标题改为「首页」或「欢迎」',
    '把标题改为“已完成',
    '把标题改成“已完成”，把页脚改成“未完成”',
    '把首页标题改成 New，保留标题 Stable。',
    '把按钮文案改成两个',
    '把标题改成红色',
    '把标题改成更好看',
    '把保存按钮改成禁用',
    '把标题改成「验证码」',
    '把标题改成「客服@example.org」',
    '把标题改成「文字\u202e」',
    '将第一个标签改成「成功」',
    '把首页标题改成 New，保留页脚 Stable，修改导航',
    '将利率改为 New',
    'Set the button to disabled',
    'Change both headings to Success',
    'Change the home title to Details and keep heading Unrelated',
    'Change the footer to New and update the title to Revised',
    'Set the title to "Two buttons"',
    'Set the title to "Private key"',
    'Change the heading to New and keep footer "Secret"',
    'Change the heading to New or Improved',
    'Change the heading to Read More',
    'Do not change the heading to New',
    'Change the timeout to Pending',
    'Change the heading from Pending to Approved',
    '把标题改成「' + '甲'.repeat(400) + '」',
  ]) {
    const { cases, intent } = inferIntent(goal);
    assert.equal(intent.goal, goal);
    assert(
      cases.every((c) => !c.expect.includes('「')),
      goal,
    );
  }
});

test('previous quoted replacements, read-only requests, trial decisions and specific domains keep priority', () => {
  const old = '把首页标题从「路线」改成「班次」，页脚「服务中心」保持不变';
  assert.equal(copyEdit(old).before, '路线');
  assert(inferIntent(old).cases[0].when.includes('原文为「路线」'));
  const selected = inferIntent('Change the heading to New', 'selection');
  assert.equal(selected.cases[0].signal, 'general');
  for (const [goal, finish, topic, id] of [
    ['只读分析，把首页标题改成 New，不要改代码。', 'diagnosis', undefined, 'behavior-positive'],
    ['把首页标题改成 New，然后发布。', 'release', undefined, 'behavior-positive'],
    ['把首页标题改成 New，同时实现筛选翻页', 'change', 'filters', 'pagination-positive'],
    ['把首页标题改成 New，同时实现会议室预约', 'change', 'allocation', 'booking-positive'],
    ['把首页标题改成 New，保护授权范围。', 'change', undefined, 'access-positive'],
    ['Set the label to Ready and support offline use', 'change', undefined, 'sync-positive'],
  ]) {
    assert.equal(proposalFor(goal), topic);
    const { cases, intent } = inferIntent(goal);
    assert.equal(intent.finish, finish);
    assert.equal(cases[0].id, id);
    assert(!cases.some((c) => c.expect.includes('「New」')));
  }
});

test('explicit limits survive a change request, disallowing a trial or delegation', async () => {
  for (const goal of [
    '不要执行任何命令。把首页标题改成 New，保留页脚 Stable。',
    '把首页标题改成 New，但先不要执行。',
    '看看能不能把首页标题改成 New，先不要改。',
    '先别动代码，只给方案。',
    '暂不修改任何文件，先看看预约流程。',
    '请只提供一个方案。',
    '本次先不要执行任何 Shell 命令。',
    '不要执行任何操作。',
    '修复筛选翻页，暂时不要运行脚本。',
    '把标题改成「不要执行」，先不要执行。',
    'Change the heading to New, do not execute any commands.',
    'Don’t edit files. Change heading to New.',
    'No code changes. Advise on the export.',
    'Do not run any shell commands.',
    "Please don't run anything yet.",
    'Change the title but do not make any changes for now.',
    'Plan only. Redesign meeting room bookings.',
  ]) {
    const a = await assess({ goal, roots: [] });
    assert.equal(readOnlyRequest(goal), true, goal);
    assert.equal(a.intent.finish, 'diagnosis', goal);
    assert.equal(a.trial, undefined, goal);
    assert(!a.plan.actions.some((c) => c.requires === 'change'), goal);
    const draft = draftGoal(a, { actor: 'self' }, true);
    assert.equal(investigation({ ...draft, finish: 'change' }), true, goal);
  }
});

test('quoted interface text and restrictions on product behavior remain editable', async () => {
  for (const goal of [
    '把标题改成「不要执行」。',
    '把按钮改成「不要修改代码」。',
    '把按钮文案从“先别动代码”改成“只给方案”。',
    '把首页标题改成 New，不要改页脚。',
    '提交失败后不要执行重复提交。',
    '不要运行过期任务，保持列表不变。',
    '禁止访客执行任何命令。',
    '用户点击取消后不要执行任何操作。',
    '只改标题，不要执行重复提交。',
    '将执行按钮设为禁用。',
    'Set the label to “Don’t edit files”.',
    'Change the heading to "Do not modify code".',
    'Do not execute the export twice.',
    'Change the title and do not change the footer.',
    'Do not run “Export”.',
  ]) {
    const a = await assess({ goal, roots: [] });
    assert.equal(readOnlyRequest(goal), false, goal);
    assert.equal(a.intent.finish, 'change', goal);
    assert.equal(investigation(draftGoal(a, { actor: 'self' }, true)), false, goal);
  }
});

test('restoring the right record is distinct from an offline merge or a page refresh', () => {
  const goals = [
    '展开原始记录，显示了别次运行的编号。请恢复对应的事件，保留当前建议。',
    '恢复按钮颜色，打开订单详情时显示对应记录。',
    'Open the record and restore its original reference.',
  ];
  for (const goal of goals) {
    const { intent, cases } = inferIntent(goal);
    assert.deepEqual(intent.questions, []);
    assert.equal(intent.finish, 'change');
    assert(cases.some((c) => c.id === 'record-counterexample' && c.when.includes('标识不同')));
    assert(!cases.some((c) => c.id.startsWith('sync-')));
  }
  for (const goal of [
    '刷新页面后保留当前值。',
    '设置持久化，重新打开后仍保留。',
    'Refresh the dashboard.',
    '恢复旧样式，不涉及同步。',
  ]) {
    const { intent, cases } = inferIntent(goal);
    assert.deepEqual(intent.questions, []);
    assert(!cases.some((c) => c.id.startsWith('sync-')));
    if (!goal.includes('旧样式')) assert(cases.some((c) => c.id === 'reopen-positive'));
  }
  for (const goal of [
    '离线时两端修改，刷新后同步。',
    '恢复网络连接后合并两端数据。',
    '网络恢复时处理冲突。',
    '重连后拉取更新。',
    'Expand the record after reconnecting.',
    'Support offline edits and refresh.',
  ]) {
    const { intent, cases } = inferIntent(goal);
    assert(
      intent.questions.some((q) => q.includes('两端')),
      goal,
    );
    assert(cases.some((c) => c.id === 'sync-counterexample'));
    assert(!cases.some((c) => c.id.startsWith('reopen-')));
  }
  assert.equal(
    inferIntent('只读调查，为什么打开记录详情后看到另一个订单？').intent.finish,
    'diagnosis',
  );
});

test('a filtered page proposal checks all returned rows as well as the rendered result', () => {
  const { cases } = inferIntent('筛选条件在下一页丢失，帮我修好。');
  const check = cases.find((c) => c.id === 'pagination-counterexample');
  assert.match(check.observe, /本页条数与每行标识/);
  assert.match(check.expect, /响应与页面都只有第三条原记录/);
  assert(cases.some((c) => c.id === 'pagination-neighbor' && c.when.includes('清空条件')));
});

test('an existing filtered page that includes unrelated rows needs no new rule about pending input', async () => {
  const request = '筛选过班次，下一页混入了其他城市，帮我修复。';
  const a = await assess({ goal: request, roots: [] });
  assert.equal(a.trial, undefined);
  assert.deepEqual(a.intent.questions, []);
  assert(a.cases.some((c) => c.id === 'pagination-counterexample'));
  for (const goal of [
    '筛选后翻页',
    '修复筛选后翻页问题，没点应用就混入其他记录。',
    '让同事按城市筛选，下一页只显示该城市。',
    request + '条件尚未提交时也检查。',
  ]) {
    const b = await assess({ goal, roots: [] });
    assert.equal(b.trial?.topic, 'filters', goal);
  }
});
