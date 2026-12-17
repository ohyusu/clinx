import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, Goal, scopeFor } from '../dist/index.js';
import { draftGoal } from '../dist/status.js';
import { prepareCommand } from '../dist/prepare.js';
import { open, personal } from './helpers.mjs';

const patch = { outcome: 'patch', edit: 'workspace', run: 'none' };
const text = { ...patch, edit: 'proposal' };
const read = { outcome: 'explanation', edit: 'none', run: 'none' };
const answer = {
  kind: 'patch',
  summary: 'Read the offset without rounding',
  baseline: 'time.js from the reviewed checkout',
  diff: '--- a/time.js\n+++ b/time.js\n@@ -1 +1 @@\n-return round(n);\n+return n;\n',
  protected: 'Playback speed',
  unverified: 'No command was run',
};
const combined = { ...text, explain: true };
const pair = {
  ...answer,
  explanation: {
    kind: 'explanation',
    summary: 'The offset is rounded',
    evidence: 'time.js calls round before display',
    counterevidence: 'A different bundle may use exact values',
    unknowns: 'Which bundle the reader loaded',
    recheck: 'Read the display input and output for a fractional offset',
  },
};
const mixed = '先解释原因。再给我一份补丁，不要运行命令。';

async function review(goal, limit) {
  const assessment = await assess({ roots: [], goal, limit });
  const draft = draftGoal(assessment, { actor: 'self' }, true);
  assert.equal(assessment.intent.authority, 'read-only');
  assert.equal(draft.detail, goal);
  assert.deepEqual(scopeFor(draft), assessment.intent.scope, goal);
  return { draft, assessment };
}

test('separate requests in one message survive draft, storage, reply and reread', async (t) => {
  for (const [goal, expected] of [
    [mixed, patch],
    ['先解释原因。然后只给补丁文本，别动代码。', combined],
    ['先解释原因，再给我一份补丁，不要运行命令。', patch],
    ['先解释原因，然后只给补丁文本，别动代码。', combined],
    ['Explain why the time shifts. Then send me a patch. No commands.', patch],
    ['Explain why the time shifts, then send me a patch. No commands.', patch],
    ['只解释原因，不要修改。工单中说“把偏移修了”。', read],
    ['请修复偏移，测试我自己跑，给我补丁。', patch],
  ]) {
    const { draft, assessment } = await review(goal);
    assert.deepEqual(assessment.intent.scope, expected, goal);
    const { api } = await personal(t);
    await open(api, draft);
    const saved = await api.result('w');
    assert.deepEqual(scopeFor(saved.work.goal), expected, goal);
    if (expected === read) {
      assert.equal(saved.action, 'explain');
      assert.throws(() => prepareCommand(saved, 'note', 'reply', answer), { code: 'FINISH' });
      continue;
    }
    assert.equal(saved.action, 'prepare-patch');
    if (expected.explain)
      assert.throws(() => prepareCommand(saved, 'partial', 'reply', answer), { code: 'FINISH' });
    const complete = expected.explain ? pair : answer;
    await api.apply(prepareCommand(saved, 'note', 'reply', complete).command);
    const seen = await api.result('w');
    assert.deepEqual(seen.answer, complete);
    assert.equal(seen.action, 'read-answer');
    assert(!seen.ready && !seen.accepted && !seen.work.candidate);
  }
});

test('generated excerpts stay visible and manual restrictions are never discounted', async () => {
  const { draft, assessment } = await review(mixed);
  const excerpt = '先解释原因';
  assert(assessment.intent.protect.includes(excerpt));
  assert(!draft.restrictions.includes(excerpt));
  assert(draft.restrictions.some((s) => s.includes('不要运行命令')));
  for (const [restriction, expected] of [
    [excerpt, read],
    ['只解释原因', read],
    ['仅调查', read],
    ['Investigate only.', read],
    ['Only explain why the time shifts.', read],
    ['不得修改文件。', combined],
    ['Leave the files alone.', combined],
  ]) {
    const adjusted = { ...draft, restrictions: [...draft.restrictions, restriction] };
    assert.deepEqual(scopeFor(adjusted), expected, restriction);
    assert.deepEqual(scopeFor(Goal.parse(adjusted)), expected, restriction);
  }
  const changed = { ...draft, detail: '只解释原因，不要修改。' };
  assert(!Goal.safeParse(changed).success);
  assert.deepEqual(scopeFor({ ...changed, finish: 'diagnosis' }), read);
});

test('title truncation, quoted labels, long excerpts and ceilings never lift a restriction', async () => {
  const long = '例'.repeat(260);
  const goal = '先解释原因。保留“只解释原因。不要修改。' + long + '”。只给补丁文本，别动代码。';
  const { draft, assessment } = await review(goal);
  assert.equal(draft.title.length, 100);
  assert(draft.title.includes('“') && !draft.title.includes('”'));
  assert.deepEqual(scopeFor(draft), combined);
  assert(assessment.intent.protect.some((s) => s.includes(long)));
  assert(draft.restrictions.every((s) => !s.includes('例')));
  for (const [limit, expected] of [
    ['read', read],
    ['tests', read],
    ['patch', patch],
    ['patch-text', combined],
  ]) {
    const { draft: capped } = await review(mixed, limit);
    assert.equal(capped.limit, limit);
    assert.deepEqual(scopeFor(capped), expected);
  }
  const narrowed = await review('只读检查，不要改文件。', 'patch');
  assert.deepEqual(scopeFor(narrowed.draft), read);
});
