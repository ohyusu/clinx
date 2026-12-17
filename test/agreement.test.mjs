import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, Goal, scopeFor } from '../dist/index.js';
import { draftGoal } from '../dist/status.js';
import { prepareCommand } from '../dist/prepare.js';
import { render } from '../dist/output.js';
import { digest } from '../dist/identity.js';
import { content, deliver, goal, open, personal, request } from './helpers.mjs';

const combined = { outcome: 'patch', edit: 'proposal', run: 'none', explain: true };
const diagnosis = { outcome: 'explanation', edit: 'none', run: 'none' };
const explanation = {
  kind: 'explanation',
  summary: 'The start is inclusive',
  evidence: 'bounds.js compares with >',
  counterevidence: 'A stale index can also hide a row',
  unknowns: 'The active index version',
  recheck: 'Compare a fresh index at the first row',
};
const patch = {
  kind: 'patch',
  summary: 'Include the first row',
  baseline: 'bounds.js from the inspected tree',
  diff: '--- a/bounds.js\n+++ b/bounds.js\n@@ -1 +1 @@\n-return n > start;\n+return n >= start;\n',
  protected: 'Keep the last row visible',
  unverified: 'No commands run',
};
const both = { ...patch, explanation };
async function draft(result, detail = 'Review the first visible row', limit) {
  const a = await assess({ goal: detail, result, limit, roots: [] });
  const g = draftGoal(a, { actor: 'self' }, true);
  assert.equal(g.result, result);
  assert.deepEqual(scopeFor(g), a.intent.scope);
  return g;
}

test('choose what to receive independently of edit and run restrictions', async () => {
  for (const limit of [undefined, 'patch', 'patch-text']) {
    const g = await draft(
      'both',
      '定位列表第一行的问题。不能修改任何文件，也不能运行命令。',
      limit,
    );
    assert.deepEqual(scopeFor(g), combined);
    assert(!Goal.safeParse({ ...g, restrictions: ['不需要补丁'] }).success);
  }
  assert.deepEqual(scopeFor(await draft('patch')), {
    outcome: 'patch',
    edit: 'proposal',
    run: 'none',
  });
  assert.deepEqual(
    scopeFor(await draft('explanation', 'Fix the first row. No commands.')),
    diagnosis,
  );
  for (const [goal, result, limit] of [
    ['Review bounds', 'both', 'tests'],
    ['Review bounds', 'patch', 'read'],
    ['不要提供补丁，只分析原因。', 'patch'],
    ['只要补丁，不需要解释。', 'both'],
    ['No patch. Only explain the cause.', 'both'],
  ]) {
    await assert.rejects(
      assess({ goal, result, limit, roots: ['never-read-this-path'] }),
      { code: 'RESULT_CONFLICT' },
      goal,
    );
    assert.deepEqual(scopeFor({ detail: goal, result, limit }), diagnosis);
  }
});

test('a combined reply is atomic, visible, repeatable and never a build', async (t) => {
  const { api } = await personal(t);
  const g = await draft('both');
  const first = await open(api, g);
  const view = await api.result('w');
  assert.deepEqual(first.agreement, view.work.agreement);
  assert.equal(first.agreement.source, digest(view.work.goal));
  assert.deepEqual((await api.receipt(first.requestId)).agreement, first.agreement);
  assert.deepEqual(view.scope, combined);
  assert.throws(() => prepareCommand({ ...view, scope: diagnosis }, 'misleading', 'reply', both), {
    code: 'SCOPE',
  });
  assert.throws(() =>
    prepareCommand(
      { ...view, work: { ...view.work, goal: { ...g, title: 'unapproved' } } },
      'changed',
      'reply',
      both,
    ),
  );
  const cmd = prepareCommand(view, 'report', 'reply', both).command;
  for (const answer of [explanation, patch]) {
    assert.throws(() => prepareCommand(view, 'partial', 'reply', answer), { code: 'FINISH' });
    await assert.rejects(api.apply({ ...cmd, answer }), { code: 'FINISH' });
  }
  await assert.rejects(deliver(api, first, content()), { code: 'FINISH' });
  const receipt = await api.apply(cmd);
  assert.deepEqual(await api.apply(cmd), receipt);
  const saved = await api.result('w');
  assert.deepEqual(saved.answer, both);
  assert.equal(saved.work.reply.digest, digest(both));
  assert(!saved.ready && !saved.accepted && !saved.work.candidate);
  const shown = render(saved, false);
  for (const value of [
    explanation.evidence,
    explanation.counterevidence,
    patch.baseline,
    '+return n >= start',
  ])
    assert(shown.includes(value), value);
  const revised = await api.apply(
    request('revise', {
      expected: receipt.seq,
      reason: 'No explanation required',
      goal: await draft('patch'),
    }),
  );
  assert.equal(revised.agreement.rev, 2);
  assert.equal(revised.agreement.event, 3);
  const next = await api.result('w');
  assert.equal(next.answer, undefined);
  assert.throws(() => prepareCommand(next, 'extra', 'reply', both), { code: 'FINISH' });
  await assert.rejects(api.apply({ ...cmd, requestId: 'old', expected: 3 }), {
    code: 'WRONG_REVISION',
  });
  const history = await api.history('w', 0);
  assert.deepEqual(
    history.items.map((x) => x.receipt.agreement),
    [first.agreement, undefined, revised.agreement],
  );
});

test('a saved narrower interpretation outlives the parser, only with its matching receipt', async (t) => {
  const { api, database } = await personal(t);
  const first = await open(api, goal);
  const { work } = await api.result('w');
  assert.equal(scopeFor(work.goal).outcome, 'delivery');
  // Simulate a structurally supported version with a different interpretation.
  // No public command can supply the agreement or edit the original receipt.
  const { seal, ...data } = work.agreement;
  const fields = { ...data, scope: diagnosis, rule: 'scope-v9' };
  const agreement = {
    ...fields,
    seal: digest({ project: work.project, work: work.work, ...fields }),
  };
  const write = (sql, value) =>
    database.transact('local', true, (tx) => tx.run(sql, JSON.stringify(value), 'local', 'w'));
  await write('UPDATE cx_works SET body=$1 WHERE project=$2 AND work=$3', { ...work, agreement });
  await assert.rejects(api.result('w'), { code: 'INCONSISTENT' });
  await write('UPDATE cx_log SET receipt=$1 WHERE project=$2 AND work=$3 AND seq=1', {
    ...first,
    agreement,
  });
  const current = await api.result('w');
  assert.deepEqual(current.scope, diagnosis);
  assert.equal(current.action, 'explain');
  await assert.rejects(deliver(api, first), { code: 'FINISH' });
  await api.apply(prepareCommand(current, 'reply', 'reply', explanation).command);
  assert.deepEqual((await api.result('w')).answer, explanation);
  const history = await api.history('w');
  const original = history.items[0].command;
  await write('UPDATE cx_log SET body=$1 WHERE project=$2 AND work=$3 AND seq=1', {
    ...original,
    goal: { ...original.goal, title: 'changed history' },
  });
  await assert.rejects(api.history('w'), { code: 'INCONSISTENT' });
});

test('distinguish the working environment and quoted labels from actual product behavior', async () => {
  for (const goal of [
    '只允许跑本地单元测试，断网查，别写文件。',
    '两台机器不通，没法同步。把差异贴给我。',
    'Investigate offline. Leave the files alone.',
    '把按钮标题改成「取消预约」，只换文字。',
  ]) {
    const a = await assess({ goal, roots: [] });
    assert(!a.cases.some((c) => /^(sync|booking)-/.test(c.id)), goal);
    assert.equal(a.trial, undefined);
  }
  for (const goal of [
    '修复收藏夹无法同步的问题。',
    'Investigate offline edits that disappear during sync.',
  ]) {
    const a = await assess({ goal, roots: [] });
    assert(
      a.cases.some((c) => c.id.startsWith('sync-')),
      goal,
    );
  }
});

test('plain language can require a complete written pair with no additional selector', async (t) => {
  for (const detail of [
    '解释原因并贴补丁，别改文件。',
    '先说明为什么，给我差异文本。',
    'Explain why and paste the diff here. Do not edit anything.',
  ]) {
    const a = await assess({ goal: detail, roots: [] });
    assert.deepEqual(a.intent.scope, combined, detail);
    assert(
      a.plan.actions.some(
        (v) => v.depends.includes('draft-patch') && v.depends.includes('explain-cause'),
      ),
    );
    const g = draftGoal(a, { actor: 'self' }, true);
    assert.equal(g.result, undefined);
    const { api } = await personal(t);
    const receipt = await open(api, g);
    assert.deepEqual(receipt.agreement.scope, combined);
    const view = await api.result('w');
    assert.throws(() => prepareCommand(view, 'partial', 'reply', patch), { code: 'FINISH' });
    await api.apply(prepareCommand(view, 'pair', 'reply', both).command);
    assert.deepEqual((await api.result('w')).answer, both);
    assert.deepEqual(scopeFor({ ...g, limit: 'read' }), diagnosis);
    assert.deepEqual(scopeFor({ ...g, result: 'patch' }), {
      outcome: 'patch',
      edit: 'proposal',
      run: 'none',
    });
  }
  for (const detail of [
    '把标题改成「解释原因」，只要补丁文本。',
    '不用解释，只给我补丁文本。',
    'Paste a patch here. The notice should say “Explain why”.',
  ]) {
    assert.deepEqual(
      scopeFor({ detail }),
      { outcome: 'patch', edit: 'proposal', run: 'none' },
      detail,
    );
  }
});
