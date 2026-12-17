import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDocument } from '../dist/context/document.js';
import { reviseFromBrief } from '../dist/context/requirements.js';
import { bytesHash } from '../dist/identity.js';
import { assess, compareAssessments } from '../dist/inspect.js';
import { bindingFor, Brief, Goal } from '../dist/schema.js';
import { draftGoal } from '../dist/status.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { Workspace } from '../dist/task.js';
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
} from './helpers.mjs';

const trip = '乘客打开行程时，应显示上车站。';
const preserve = '已购买的票价保持不变。';
const choice = '默认是否显示换乘时间？';
const answer = '默认显示分钟数。';
const input = '更新行程明细';
async function selection(lines, pick, decision = answer) {
  const doc = await analyzeDocument(Buffer.from(lines.join('\n')));
  return Brief.parse({
    ...doc,
    items: doc.items
      .filter((row) => pick.includes(row.line))
      .map(({ when, expect, ...item }) =>
        item.kind === 'question' ? { ...item, answer: decision } : item,
      ),
  });
}
const assessSelection = (brief) => assess({ goal: input, roots: [], brief });
async function plan(api, brief) {
  return draftGoal(await assessSelection(brief), await api.me(), true);
}
function linked(goal, line) {
  const check = goal.checks.find((c) => c.origin?.line === line);
  assert(check, 'No check for line ' + line);
  return check;
}
const revise = (api, work, goal) =>
  api.apply(
    request('revise', {
      expected: work.seq,
      goal,
      reason: 'Reviewed a new timetable specification',
    }),
  );

test('a reviewed selection retains exact quotes and decisions, while rereading it alone does not constitute a change', async (t) => {
  const { api } = await personal(t);
  const lines = ['# 乘客中心', trip, choice, preserve, 'Draft note that was never selected.'];
  const brief = await selection(lines, [1, 2, 3, 4]);
  const first = await assessSelection(brief);
  const reloaded = await assessSelection({ ...brief, readAt: brief.readAt + 1 });
  assert.equal(compareAssessments(first, reloaded).goalChanged, false);
  const different = await assessSelection(
    await selection(lines, [1, 2, 3, 4], '只在乘客主动展开时显示。'),
  );
  assert.equal(compareAssessments(first, different).goalChanged, true);
  const draft = draftGoal(first, await api.me(), true);
  assert.equal(brief.digest, bytesHash(lines.join('\n')));
  assert.deepEqual(
    draft.checks.filter((c) => c.origin).map((c) => c.origin.line),
    [2, 3, 4],
  );
  assert(draft.checks.filter((c) => !c.origin).every((c) => c.category === 'explore'));
  assert.equal(linked(draft, 3).expect, answer);
  assert.equal(linked(draft, 4).category, 'protect');
  await open(api, draft);
  const history = await api.history('w');
  assert.deepEqual(history.items[0].command.goal, draft);
  assert(!JSON.stringify(history).includes('never selected'));
  assert.equal((await api.result('w')).required, 3);
});

test('invalid line identities, removed answers and weakened criteria are rejected before writing the work', async (t) => {
  const { api } = await personal(t);
  const goal = await plan(api, await selection([trip, choice, preserve], [1, 2, 3]));
  for (const change of [
    (g) => {
      g.brief.digest = bytesHash('different text');
    },
    (g) => {
      g.brief.items[0].quote = preserve;
    },
    (g) => {
      g.brief.items[0].occurrences++;
    },
    (g) => {
      delete g.brief.items[1].answer;
    },
    (g) => {
      g.brief.items[1].answer = '默认隐藏。';
    },
    (g) => {
      g.brief.items[0].answer = 'Override';
    },
    (g) => {
      linked(g, 1).origin.binding = linked(g, 3).origin.binding;
    },
    (g) => {
      linked(g, 3).category = 'explore';
    },
    (g) => {
      linked(g, 3).category = 'required';
    },
    (g) => {
      delete linked(g, 1).origin;
    },
    (g) => {
      const id = linked(g, 3).id;
      g.combinations[0].checks = g.combinations[0].checks.filter((k) => k !== id);
    },
    (g) => {
      const id = linked(g, 2).id;
      g.checks = g.checks.filter((c) => c.id !== id);
      g.combinations[0].checks = g.combinations[0].checks.filter((k) => k !== id);
    },
  ]) {
    const bad = structuredClone(goal);
    change(bad);
    await assert.rejects(async () => open(api, bad), { name: 'ZodError' });
  }
  assert.deepEqual((await api.list()).items, []);
  assert.equal((await open(api, goal)).seq, 1);
});

test('a moved unique line preserves reviewed steps and both consumer combinations, while dropped lines remain for review', async (t) => {
  const { api } = await personal(t);
  const goal = await plan(api, await selection([trip, preserve], [1, 2]));
  const check = linked(goal, 1),
    old = linked(goal, 2);
  old.source = '售票记录与原始收据';
  Object.assign(check, {
    when: '打开上一张已使用的票',
    expect: '上车站显示售票时的原站名',
    method: 'review',
    subject: 'web',
  });
  const alternate = { ...check, id: 'reader-copy', when: '打开语音版车票', expect: '读出同一站名' };
  goal.checks.push(alternate);
  goal.combinations.push({
    ...goal.combinations[0],
    id: 'reader',
    consumer: 'voice',
    checks: [check.id, alternate.id, old.id],
  });
  await open(api, goal);
  const { work } = await api.result('w');
  const revised = await selection(['# 上车站', trip], [2]);
  const { draft, impact } = reviseFromBrief(work, revised);
  assert.deepEqual(new Set(impact.retained), new Set([check.id, alternate.id]));
  assert.deepEqual(impact.carried, [old.id]);
  assert.deepEqual(impact.added, []);
  for (const prior of [check, alternate]) {
    const moved = draft.checks.find((c) => c.id === prior.id);
    assert.deepEqual(moved, { ...prior, origin: bindingFor(revised, revised.items[0]) });
    assert.notEqual(moved.origin.binding, prior.origin.binding);
  }
  const carried = draft.checks.find((c) => c.id === old.id);
  assert(!carried.origin);
  assert.equal(carried.category, 'protect');
  assert.equal(carried.expect, old.expect);
  assert.equal(carried.source, old.source);
  assert.deepEqual(draft.combinations, goal.combinations);
  assert.deepEqual(work.goal, goal);
  await revise(api, work, draft);
  assert.deepEqual((await api.result('w')).work.goal, draft);
});

test('identical wording at the same line cannot carry an unrelated decision between document versions', async (t) => {
  const { api } = await personal(t);
  const source = await selection(['# 乘客', trip, '# 司机', trip], [2, 4]);
  const goal = await plan(api, source);
  linked(goal, 2).when = '乘客打开电子车票';
  linked(goal, 4).when = '司机核对站点名单';
  const original = [linked(goal, 2).id, linked(goal, 4).id];
  await open(api, goal);
  const { work } = await api.result('w');
  const reread = reviseFromBrief(work, { ...source, readAt: source.readAt + 1 });
  assert.deepEqual(reread.impact.retained, original);
  const next = await selection(['# 司机', trip], [2]);
  const { draft, impact } = reviseFromBrief(work, next);
  assert.deepEqual(impact.retained, []);
  assert.deepEqual(impact.carried, original);
  assert.deepEqual(impact.added, [linked(draft, 2).id]);
  assert(!original.includes(linked(draft, 2).id));
  await revise(api, work, draft);
  const result = await api.result('w');
  assert.equal(result.required, 3);
  for (const id of original) assert(!result.work.goal.checks.find((c) => c.id === id).origin);
});

test('duplicates outside the selection prevent automatic relocation on either side of a revision', async (t) => {
  const { api } = await personal(t);
  const one = await selection(['# 售票', trip], [2]);
  const several = await selection(['# 站点', trip, '# 售票', trip], [2]);
  assert.equal(several.items[0].occurrences, 2);
  await open(api, await plan(api, one));
  const { work } = await api.result('w');
  const first = reviseFromBrief(work, several);
  assert.deepEqual(first.impact.retained, []);
  assert.deepEqual(first.impact.carried, [linked(work.goal, 2).id]);
  await revise(api, work, first.draft);
  const current = (await api.result('w')).work;
  const sibling = await selection(['# 站点', trip, '# 售票', trip], [4]);
  assert.equal(sibling.digest, several.digest);
  const reselected = reviseFromBrief(current, sibling);
  assert.deepEqual(reselected.impact.retained, []);
  assert.deepEqual(reselected.impact.carried, [linked(current.goal, 2).id]);
  assert.deepEqual(reselected.impact.added, [linked(reselected.draft, 4).id]);
  const next = reviseFromBrief(current, one);
  assert.deepEqual(next.impact.retained, []);
  assert.deepEqual(next.impact.carried, [linked(current.goal, 2).id]);
  assert.notEqual(linked(next.draft, 2).id, linked(work.goal, 2).id);
  assert(Goal.safeParse(next.draft).success);
});

test('changing a decision on the same source requires fresh evidence and review even when the exact build is delivered again', async (t) => {
  const { api, dir, database } = await personal(t);
  const brief = await selection([choice], [1]);
  const goal = await plan(api, brief);
  const prior = linked(goal, 1);
  const candidate = content();
  const delivered = await deliver(api, await open(api, goal), candidate);
  const observed = await record(
    api,
    delivered,
    [{ ...observe(candidate, prior.id), combination: 'primary' }],
    'manual',
  );
  const before = await api.result('w');
  assert.equal(before.ready, true);
  await api.apply(
    request('review', {
      ...target(observed),
      evidence: before.evidence,
      opinions: [{ ...opinion(prior.id), combination: 'primary' }],
    }),
  );
  const accepted = await api.result('w');
  assert.equal(accepted.accepted, true);
  const updated = await selection([choice], [1], '仅在乘客点开时显示。');
  assert.equal(updated.digest, brief.digest);
  const { draft, impact } = reviseFromBrief(accepted.work, updated);
  assert.deepEqual(impact.carried, [prior.id]);
  assert.equal(linked(draft, 1).expect, updated.items[0].answer);
  assert.notEqual(linked(draft, 1).origin.binding, prior.origin.binding);
  const revised = await revise(api, accepted.work, draft);
  assert.equal(revised.rev, 2);
  assert.equal(revised.candidate, null);
  const repeated = await deliver(api, revised, candidate);
  assert.equal(repeated.candidate, delivered.candidate);
  await database.close();
  const reopened = new LocalDatabase(dir);
  t.after(() => reopened.close());
  const current = new Workspace(reopened, 'local', { mode: 'personal' });
  const result = await current.result('w');
  assert.equal(result.work.rev, 2);
  assert.equal(result.accepted, false);
  assert.equal(result.ready, false);
  assert.equal(result.passing, 0);
  assert(result.cells.every((c) => !c.opinion && !c.facts.length));
  const history = await current.history('w');
  assert.deepEqual(history.items[0].command.goal.brief, brief);
  assert.deepEqual(
    history.items.find((entry) => entry.receipt.rev === 2).command.goal.brief,
    updated,
  );
});

test('a source revision cannot erase or replace an unresolved disputed check', async (t) => {
  const { api } = await personal(t);
  const goal = await plan(api, await selection([trip, preserve], [1, 2]));
  const check = linked(goal, 2);
  const delivery = await deliver(api, await open(api, goal));
  const issue = {
    combination: 'primary',
    check: check.id,
    description: '退票后重新打开时票价发生了变化',
  };
  const ticket = await api.apply(request('feedback', { ...target(delivery), issue }));
  const { work } = await api.result('w');
  const updated = await selection([trip], [1]);
  const scope = await plan(api, updated);
  const carried = reviseFromBrief(work, updated).draft;
  const removed = structuredClone(carried);
  removed.checks = removed.checks.filter((c) => c.id !== check.id);
  removed.combinations[0].checks = removed.combinations[0].checks.filter((id) => id !== check.id);
  const changed = structuredClone(carried);
  changed.checks.find((c) => c.id === check.id).expect = '只检查本次查询成功';
  for (const next of [scope, removed, changed]) {
    Goal.parse(next);
    await assert.rejects(revise(api, work, next), { code: 'DISPUTED' });
  }
  const view = await api.result('w');
  assert.equal(view.work.seq, ticket.seq);
  assert.equal(view.work.rev, 1);
  assert.equal(view.issues[0].resolved, null);
  assert.deepEqual(view.work.goal, goal);
});

test('outstanding feedback follows a unique unchanged decision but cannot be moved to a duplicate, a different decision or a different consumer', async (t) => {
  const { api } = await personal(t);
  const original = await plan(api, await selection([trip, choice], [1, 2]));
  const primary = linked(original, 2);
  primary.expect = '换乘时间按分钟显示，例如 12 分钟。';
  const delivered = await deliver(api, await open(api, original));
  const ticket = await api.apply(
    request('feedback', {
      ...target(delivered),
      issue: {
        combination: 'primary',
        check: primary.id,
        description: '换乘时间只显示秒数。',
      },
    }),
  );
  const { work } = await api.result('w');
  const changed = await selection([trip, choice], [1, 2], '换乘时间改成小时。');
  const duplicate = await selection([choice, trip, choice], [2, 3]);
  const moved = await selection([preserve, trip, choice], [1, 2, 3]);
  const next = reviseFromBrief(work, moved);
  assert(next.impact.retained.includes(primary.id));
  assert.equal(linked(next.draft, 3).expect, primary.expect);
  for (const [replacement, line] of [
    [changed, 2],
    [duplicate, 3],
  ]) {
    const tampered = structuredClone(original);
    tampered.brief = replacement;
    for (const c of tampered.checks)
      if (c.origin) {
        const index =
          c.id === primary.id ? line : replacement.items.find((r) => r.quote === trip).line;
        c.origin = bindingFor(
          replacement,
          replacement.items.find((r) => r.line === index),
        );
      }
    Goal.parse(tampered);
    await assert.rejects(revise(api, work, tampered), { code: 'DISPUTED' });
  }
  for (const change of [
    (d) => {
      linked(d, 3).expect += '或显示秒数。';
    },
    (d) => {
      linked(d, 3).when = '仅在晚班车检查';
    },
    (d) => {
      d.combinations[0].consumer = 'another-client';
    },
    (d) => {
      d.combinations[0].data = 'empty';
    },
    (d) => {
      d.combinations[0].environment = 'different';
    },
  ]) {
    const draft = structuredClone(next.draft);
    change(draft);
    Goal.parse(draft);
    await assert.rejects(revise(api, work, draft), { code: 'DISPUTED' });
  }
  assert.equal((await api.result('w')).work.seq, ticket.seq);
  await revise(api, work, next.draft);
  const current = await api.result('w');
  assert.equal(current.work.rev, 2);
  assert.equal(current.issues.length, 1);
  assert.equal(current.issues[0].resolved, null);
  assert.equal(current.issues[0].check, primary.id);
  assert.equal(current.accepted, false);
  assert.equal(current.passing, 0);
  const corrected = content('corrected-minutes');
  const replacement = await deliver(api, current.work, corrected);
  const close = async (receipt) =>
    api.apply(
      request('close', {
        ...target(receipt),
        issueId: current.issues[0].id,
        evidence: (await api.result('w')).evidence,
        reason: '复查相同班次的换乘时间。',
      }),
    );
  await assert.rejects(close(replacement), { code: 'RETEST' });
  const observed = await record(
    api,
    replacement,
    [
      {
        ...observe(corrected, primary.id),
        combination: 'primary',
        actual: '在同一班次看到 12 分钟。',
      },
    ],
    'manual',
  );
  await close(observed);
  const final = await api.result('w');
  assert.equal(final.issues[0].resolved.kind, 'verified');
  assert.equal(final.issues[0].resolved.on, replacement.candidate);
  assert.equal(final.accepted, false);
});
