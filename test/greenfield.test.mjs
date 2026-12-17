import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assess, compareAssessments } from '../dist/inspect.js';
import { analyzeDocument } from '../dist/context/document.js';
import { reviseFromBrief } from '../dist/context/requirements.js';
import { draftGoal } from '../dist/status.js';
import { handoff } from '../dist/handoff.js';
import { Goal, Brief } from '../dist/schema.js';
import {
  content,
  deliver,
  observe,
  open,
  opinion,
  personal,
  record,
  request,
  target,
  temp,
} from './helpers.mjs';

const goal = '让同事能预约会议室，避免撞车，手机上也能取消';
const instant = { topic: 'allocation', path: 'reverse', option: 'instant' };
const author = { actor: 'self' };
const plan = (a, choice) => draftGoal(a, author, true, choice);
async function document(quote) {
  const doc = await analyzeDocument(Buffer.from(quote));
  return Brief.parse({ ...doc, items: doc.items.map(({ when, expect, ...item }) => item) });
}
test('only actually empty sources get a creation plan. Hidden or unsupported files and absent roots are unknown', async (t) => {
  const dir = temp(t),
    other = temp(t);
  const empty = await assess({ goal, roots: [dir] });
  assert.equal(empty.projectState, 'empty');
  assert.equal(empty.mode, 'static');
  assert.deepEqual(empty.plan.ready, ['specify']);
  assert.deepEqual(
    empty.plan.actions.map((a) => a.id),
    ['specify', 'build', 'install', 'verify', 'restart', 'review'],
  );
  assert.equal(empty.plan.actions[0].requires, 'read');
  assert(!/失败位置|未发现|缺少可区分/.test([empty.next, ...empty.gaps].join(' ')));
  assert.deepEqual(readdirSync(dir), []);
  assert(empty.intent.questions.some((q) => q.includes('代为取消')));
  assert(empty.intent.questions.some((q) => q.includes('访客')));
  writeFileSync(join(dir, '.hidden'), 'unrelated');
  const missing = await assess({ goal, roots: [dir] });
  assert.equal(compareAssessments(empty, missing).snapshotChanged, true);
  for (const roots of [[], [dir], [other, dir]]) {
    const report = await assess({ goal, roots });
    assert.equal(report.projectState, 'unread');
    assert(!report.plan.actions.some((a) => a.id === 'build'));
  }
  writeFileSync(join(other, 'app.ts'), 'throw Error("never run");');
  assert.equal((await assess({ goal, roots: [other] })).projectState, 'existing');
});

test('user request, selected document and adopted rule retain independent checks through revisions', async (t) => {
  const brief = await document('按钮文字必须显示确认');
  const a = await assess({ goal, roots: [temp(t)], brief });
  const g = plan(a, instant);
  assert(g.checks.some((c) => c.origin?.line === 1 && c.category === 'required'));
  const required = g.checks.filter((c) => c.category !== 'explore');
  for (const text of [
    '同时申请部分重叠',
    '在手机窄屏上',
    '在手机上',
    '重启服务',
    '无代办权限',
    '响应丢失',
  ])
    assert(
      required.some((c) => c.when.includes(text)),
      text,
    );
  assert(!g.checks.some((c) => /批准|审批/.test(c.when)));
  const { api } = await personal(t);
  await open(api, g);
  const before = await api.result('w');
  const next = reviseFromBrief(before.work, await document('按钮文字必须显示已收到'));
  assert.equal(next.impact.reviewDecision, g.decision.label);
  assert.deepEqual(next.draft.decision, g.decision);
  const other = plan(await assess({ goal: '避免筛选翻页后总数错误', roots: [] }), {
    topic: 'filters',
    option: 'live',
    path: 'clear',
  });
  for (const wrong of [
    { ...g, detail: other.detail },
    { ...g, pendingRule: { topic: a.trial.topic, question: a.trial.question } },
    { ...g, decision: { ...g.decision, option: 'hold' } },
    {
      ...g,
      checks: g.checks.map((c) => (c.id.endsWith('-race') ? { ...c, category: 'explore' } : c)),
    },
    {
      ...g,
      checks: g.checks.map((c) => (c.id.endsWith('-reverse') ? { ...c, when: 'unrelated' } : c)),
    },
  ])
    assert.equal(Goal.safeParse(wrong).success, false);
  assert.throws(() => plan(a, other.decision), { code: 'RULE_TOPIC' });
});

test('no hidden write delegation for read-only instructions, unrelated copy, scope exclusions and explicit custom outcomes', async (t) => {
  for (const text of [
    '只读查看预约页面，不要修改工程',
    '仅分析预约权限的现状，禁止写入',
    '仅调查筛选翻页为什么改变，不要改任何文件',
    'Read-only review of reservations. Do not edit code.',
  ]) {
    const a = await assess({ goal: text, roots: [temp(t)] });
    assert.equal(a.intent.finish, 'diagnosis', text);
    assert.equal(a.trial, undefined);
    assert(!a.plan.actions.some((c) => c.requires === 'change'));
    const g = plan(a);
    const { api } = await personal(t);
    await open(api, g);
    const note = handoff(await api.result('w'), 'builder');
    assert.match(note.text, /调查步骤/);
    assert.doesNotMatch(note.text, /开发步骤/);
    assert(!Goal.safeParse({ ...g, finish: 'change' }).success);
  }
  for (const text of [
    '只改预约按钮文案',
    '修正预约页的错别字',
    '不要实现预约，只做座位信息',
    'Edit a book title',
  ]) {
    const a = await assess({ goal: text, roots: [] });
    assert(!a.trial);
    assert(!a.cases.some((c) => c.id.startsWith('booking-')));
  }
  for (const text of [
    '预约，明确不做取消功能',
    '只实现一键预订，不包含取消功能',
    '仅支持预约，不允许取消',
  ]) {
    const g = plan(await assess({ goal: text, roots: [] }));
    assert(!g.checks.some((c) => /取消/.test(c.when)), text);
    assert(g.restrictions.some((s) => s.includes('取消')));
  }
  const mixed = await assess({ goal: '让同事预约会议室并支持手机取消，顺便改按钮文案', roots: [] });
  assert(mixed.cases.some((c) => c.id === 'booking-cancel'));
  assert(mixed.cases.some((c) => c.id === 'copy-positive'));
  const custom = {
    when: '同一空位在同一批次有两人同时申请',
    expect: '两人都失败，退回重新选择',
    protectWhen: '只有一个人申请',
    protectExpect: '申请成功',
  };
  const g = plan(await assess({ goal: goal + '。冲突时都退回。', roots: [] }), {
    ...instant,
    option: 'custom',
    custom,
  });
  assert(!g.checks.some((c) => c.expect.includes('恰好一人')));
  assert.equal(g.checks.filter((c) => c.id.startsWith('rule-')).length, 2);
  assert.throws(() =>
    plan(mixed, { ...instant, option: 'custom', custom: { ...custom, when: custom.protectWhen } }),
  );
});

async function observed(t, choice, failure) {
  const { api } = await personal(t);
  const g = plan(await assess({ goal, roots: [temp(t)] }), choice);
  const version = content();
  const sent = await deliver(api, await open(api, g), version);
  const bad = g.checks.find((c) => failure && c.when.includes(failure));
  if (failure) assert(bad);
  const items = g.checks.map((c) => ({
    ...observe(version, c.id, bad === c ? 'fail' : 'pass'),
    combination: 'primary',
    actual: bad === c ? 'counterexample reproduced' : 'checked test row',
  }));
  const submission = await record(api, sent, items, 'manual');
  const result = await api.result('w');
  const accept = () =>
    api.apply(
      request('review', {
        ...target(submission),
        evidence: result.evidence,
        opinions: g.checks.map((c) => ({ ...opinion(c.id), combination: 'primary' })),
      }),
    );
  return { api, result, accept };
}

test('one failed conflict, mobile cancellation, recovery or adopted condition defeats otherwise unanimous acceptance', async (t) => {
  for (const failure of [
    '两人同时申请部分重叠',
    '从本人已确认',
    '无代办权限',
    '取消已提交但响应丢失',
    '重启服务',
    '甲提交成功后乙再提交',
  ]) {
    const { api, result, accept } = await observed(t, instant, failure);
    assert.equal(result.action, 'reproduce', failure);
    assert(!result.ready);
    await assert.rejects(accept(), { code: 'MISSING_EVIDENCE' });
    assert(!(await api.result('w')).accepted);
  }
});
test('a postponed question is visible and blocks acceptance; changing a chosen rule retires previous opinions', async (t) => {
  const pending = await observed(t);
  assert.equal(pending.result.action, 'resolve-rule');
  assert(!pending.result.ready);
  await assert.rejects(pending.accept(), { code: 'RULE_PENDING' });
  const { api, accept } = await observed(t, instant);
  await accept();
  const first = await api.result('w');
  assert(first.accepted);
  const replacement = plan(await assess({ goal, roots: [temp(t)] }), {
    ...instant,
    option: 'queue',
  });
  const revised = await api.apply(
    request('revise', {
      expected: first.work.seq,
      goal: replacement,
      reason: 'Changed allocation policy',
    }),
  );
  await deliver(api, revised, content());
  const after = await api.result('w');
  assert(!after.ready && !after.accepted);
  assert(!after.cells.some((c) => c.opinion));
  assert.notEqual(after.evidence, first.evidence);
  const review = handoff(after, 'reviewer');
  assert.match(review.text, /rule-queue/);
  assert.doesNotMatch(review.text, /rule-instant|rule-hold/);
});

test('a document edit cannot silently carry an old approval rule and change authorization into a read-only investigation', async (t) => {
  const { serve } = await import('../dist/server.js');
  const { database: db, api } = await personal(t);
  const old = plan(await assess({ goal, roots: [] }), { ...instant, option: 'hold' });
  await open(api, old);
  const server = await serve({ db, project: 'local', team: false });
  t.after(() => server.close());
  const res = await fetch(new URL('/api/assess', server.url), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + new URL(server.url).hash.slice(5),
    },
    body: JSON.stringify({
      goal: '仅调查筛选翻页为什么改变，不要改任何文件',
      brief: await document('下一页必须保留当前筛选条件'),
      revising: { work: 'w', expected: 1 },
    }),
  });
  assert.equal(res.status, 200);
  const { draft, impact } = await res.json();
  assert.equal(impact.reviewDecision, old.decision.label);
  assert.equal(draft.finish, 'diagnosis');
  assert(draft.restrictions.some((s) => s.includes('不要改')));
  assert(!Goal.safeParse(draft).success, 'The old decision requires explicit reconciliation');
  assert(!Goal.safeParse({ ...draft, finish: 'change' }).success);
  assert.deepEqual((await api.result('w')).work.goal, old);
});
