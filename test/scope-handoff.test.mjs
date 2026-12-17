import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess } from '../dist/inspect.js';
import { draftGoal } from '../dist/status.js';
import { sessionNote } from '../dist/session.js';
import { handoff, repairHandoff } from '../dist/handoff.js';
import { canReturn, packageReturn, readReturn, returnKey } from '../dist/return.js';
import { scopeFor, scopeSummary } from '../dist/context/decision.js';
import { content, deliver, goal, open, personal, request, target, temp } from './helpers.mjs';

const investigate = '只读调查为什么切换月份后日期提前了一天，不要运行任何测试。';
const testOnly = '先查明日期偏移的原因，允许跑本地测试，不需要你修。';
const patch = '给我日期偏移的补丁，不要运行命令，不要修改文件。';
const edit = '修复日期偏移，给我补丁，测试我自己跑。';
const noBuild =
  /--return-to|clinx capture|独立安装|可运行成果|交回成果|开发步骤|先复现问题|按原顺序复现|交付新版|提交新版|再复现/;

const finding = {
  kind: 'explanation',
  summary: 'answer-summary',
  evidence: 'answer-source',
  counterevidence: 'answer-contradiction',
  unknowns: 'answer-gap',
  recheck: 'answer-recheck',
};
const difference = {
  kind: 'patch',
  summary: 'answer-summary',
  baseline: 'answer-baseline',
  diff: '--- a/calendar.js\n+++ b/calendar.js\n@@ -1 +1 @@\n-answer-before\n+answer-after\n',
  protected: 'answer-guard',
  unverified: 'answer-untested',
};

function restricted(work) {
  assert.equal(canReturn(work), false);
  const packet = packageReturn(returnKey(work), content('new'));
  assert.throws(() => readReturn(work, packet), { code: 'RETURN_SCOPE' });
}

test('continuing an assessment and reopening saved work preserve the same operation limits', async (t) => {
  for (const [detail, outcome, run] of [
    [investigate, 'explanation', 'none'],
    [testOnly, 'explanation', 'local-tests'],
    [patch, 'patch', 'none'],
    [edit, 'patch', 'none'],
  ]) {
    const a = await assess({ goal: detail, roots: [temp(t)] });
    const session = sessionNote(a);
    assert.equal(session.saved, false);
    assert.equal(a.intent.scope.outcome, outcome, detail);
    assert.equal(a.intent.scope.run, run, detail);
    const { api } = await personal(t);
    await open(api, draftGoal(a, { actor: 'self' }, true));
    const view = await api.result('w');
    restricted(view.work);
    const scope = scopeFor(view.work.goal);
    assert.deepEqual(scope, a.intent.scope);
    const builder = handoff(view, 'builder');
    const reviewer = handoff(view, 'reviewer');
    for (const note of [session, builder, reviewer]) {
      assert.ok(note.text.includes(detail));
      assert.ok(note.text.includes(scopeSummary(scope)));
      assert.doesNotMatch(note.text, noBuild);
      assert.doesNotMatch(note.text, /先取得对应交付物|请先核对新版成果|独立复验需先/);
      if (outcome === 'patch') {
        assert.match(note.text, /基准版本.*差异.*保护项/);
        assert.match(note.text, /未运行[\s\S]*未知/);
        assert.doesNotMatch(note.text, /仅作只读调查/);
      } else {
        assert.match(note.text, /依据.*反证/);
        assert.doesNotMatch(note.text, /准备补丁/);
        if (run === 'local-tests') {
          assert.match(note.text, /已有.*本机测试/);
          assert.match(note.text, /运行授权/);
          assert.match(note.text, /不联网/);
        }
      }
    }
    if (outcome === 'patch') {
      if (detail === edit) {
        assert.equal(scope.edit, 'workspace');
        assert.match(builder.text, /确认写入授权.*保留已有改动/);
        assert.match(builder.text, /没有写入授权时只给差异文本/);
      } else {
        assert.equal(scope.edit, 'proposal');
        assert.match(builder.text, /不要写入或应用补丁/);
      }
      assert.match(reviewer.text, /不要应用补丁/);
    }
    assert.deepEqual(await api.result('w'), view);
  }
});

test('an unresolved report preserves historical actions but cannot restore previous execution scope', async (t) => {
  const { api } = await personal(t);
  const first = await deliver(api, await open(api), content());
  const issue = {
    check: 'page',
    combination: 'local',
    description: 'The selected day moved back',
    reproduction: {
      before: 'Month view',
      steps: ['Select next month', 'Run the old test command'],
      after: 'The previous day is shown',
    },
  };
  await api.apply(request('feedback', { ...target(first), issue }));
  let view = await api.result('w');
  const id = view.issues[0].id;
  const original = repairHandoff(view, id);
  assert.equal(original.mode, 'reproduce');
  assert.match(original.text, /--return-to/);
  const packet = packageReturn(returnKey(view.work), content('later'));
  for (const [detail, finish, mode] of [
    [investigate, 'diagnosis', 'explain'],
    [testOnly, 'diagnosis', 'explain'],
    [patch, 'change', 'prepare-patch'],
  ]) {
    await api.apply(
      request('revise', {
        expected: view.work.seq,
        goal: { ...goal, title: 'Month view', detail, finish, restrictions: [] },
        reason: 'The requester changed what to report',
      }),
    );
    view = await api.result('w');
    assert.equal(view.work.candidate, null);
    restricted(view.work);
    assert.throws(() => readReturn(view.work, packet), { code: 'RETURN_SCOPE' });
    const note = repairHandoff(view, id);
    assert.equal(note.mode, mode);
    assert.equal(note.changed, true);
    assert.deepEqual(note.original, original.original);
    assert.ok(note.text.includes(detail));
    assert.ok(note.text.includes(original.candidate));
    assert.match(note.text, /"Run the old test command"/);
    assert.match(note.text, /当时的情况/);
    assert.doesNotMatch(note.text, noBuild);
    if (mode === 'prepare-patch') {
      assert.match(note.text, /基准版本.*差异.*保护项/);
      assert.match(note.text, /未运行/);
    } else if (detail === testOnly) {
      assert.match(note.text, /已有.*本机测试/);
    } else {
      assert.match(note.text, /保持工程不变/);
      assert.doesNotMatch(note.text, /已有.*本机测试/);
    }
    assert.doesNotMatch(handoff(view, 'reviewer').text, /Run the old test command/);
    const missing = structuredClone(view);
    delete missing.issues[0].reproduction;
    const withheld = structuredClone(view);
    withheld.issues[0].reproduction.before = 'token=sample-redaction';
    for (const altered of [missing, withheld]) {
      const note = repairHandoff(altered, id);
      assert.equal(note.mode, 'clarify');
      assert.doesNotMatch(note.text, /sample-redaction/);
      assert.doesNotMatch(note.text, noBuild);
      assert.match(note.text, /请勿猜测/);
    }
    assert.deepEqual(await api.result('w'), view);
    assert.equal(view.work.reply, undefined);
    assert.equal(view.answer, undefined);
    const answer = mode === 'prepare-patch' ? difference : finding;
    const reply = await api.apply(
      request('reply', { expected: view.work.seq, rev: view.work.rev, answer }),
    );
    view = await api.result('w');
    assert.equal(view.work.reply.event, reply.seq);
    assert.equal(view.action, 'read-answer');
    assert.equal(view.accepted, false);
    assert.deepEqual(view.answer, answer);
    assert.equal(view.issues[0].resolved, null);
    const repair = repairHandoff(view, id);
    assert.equal(repair.mode, 'read-answer');
    for (const note of [repair, handoff(view, 'builder'), handoff(view, 'reviewer')]) {
      assert.ok(note.text.includes('已收到答复（事件 #' + reply.seq + '）'));
      assert.match(note.text, /工作详情/);
      assert.doesNotMatch(note.text, noBuild);
      assert.doesNotMatch(note.text, /调查步骤|补丁说明|提交答复前/);
      assert.doesNotMatch(JSON.stringify(note), /answer-|calendar\.js/);
      assert.ok(!JSON.stringify(note).includes(view.work.reply.digest));
    }
    const inconsistent = structuredClone(view);
    inconsistent.work.reply.event++;
    assert.throws(() => handoff(inconsistent, 'builder'), { code: 'HANDOFF_REPLY' });
    assert.throws(() => repairHandoff(inconsistent, id), { code: 'HANDOFF_REPLY' });
    restricted(view.work);
    assert.deepEqual(await api.result('w'), view);
  }
});
