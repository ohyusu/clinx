import assert from 'node:assert/strict';
import test from 'node:test';
import { rehearsal } from '../dist/context/rehearsal.js';

const topics = {
  allocation: {
    options: ['instant', 'hold', 'queue'],
    paths: ['reverse', 'expiry', 'cancel'],
  },
  filters: { options: ['applied', 'live'], paths: ['page', 'clear'] },
};

test('every option follows the same actions and carries a complete, independent check set', () => {
  const ids = new Set();
  for (const [topic, { options, paths }] of Object.entries(topics)) {
    const trial = rehearsal(topic);
    assert.equal(trial.topic, topic);
    assert.ok(trial.premise && trial.question);
    assert.deepEqual(
      trial.paths.map((p) => p.id),
      paths,
    );
    const baseline = trial.paths[0].options;
    for (const { checks, id } of baseline) {
      assert.ok(checks.length >= 2 && checks.length <= 4);
      assert.ok(checks.some((c) => c.category === 'required'));
      assert.ok(checks.some((c) => c.category === 'protect'));
      for (const check of checks) {
        assert.match(check.id, /^rule-[a-z][a-z0-9-]{0,34}$/);
        assert.ok(check.id.startsWith('rule-' + id + '-'));
        assert.ok(!ids.has(check.id), check.id);
        ids.add(check.id);
        assert.ok(check.when && check.expect);
        assert.ok(['required', 'protect'].includes(check.category));
      }
    }
    for (const path of trial.paths) {
      assert.deepEqual(
        path.options.map((o) => o.id),
        options,
      );
      const actions = path.options[0].steps.map((s) => s.action);
      assert.ok(actions.length >= 2);
      assert.equal(new Set(path.options.map((o) => o.steps.at(-1).result)).size, options.length);
      for (const [i, option] of path.options.entries()) {
        assert.deepEqual(
          option.steps.map((s) => s.action),
          actions,
        );
        assert.ok(option.steps.every((s) => s.action && s.result && s.consequence));
        assert.deepEqual(option.checks, baseline[i].checks);
        assert.equal(option.tradeoff, baseline[i].tradeoff);
        const check = option.checks.find((c) => c.id === 'rule-' + option.id + '-' + path.id);
        if (option.id === 'instant') {
          assert.doesNotMatch(check.when, /审批|批准/);
          assert.match(check.when, /09:00–10:00.*09:30–10:30/);
          assert.match(check.when, /甲提交成功后乙再提交/);
        } else {
          assert.ok(check.when.includes(path.setup));
          assert.ok(check.when.includes(actions.join(' → ')));
        }
        assert.ok(check.expect.includes(option.steps.at(-1).result));
      }
    }
    baseline[0].checks[0].expect = 'edited locally';
    assert.notEqual(trial.paths[1].options[0].checks[0].expect, 'edited locally');
    assert.deepEqual(rehearsal(topic), JSON.parse(JSON.stringify(rehearsal(topic))));
    assert.notEqual(rehearsal(topic).paths[0].options[0].checks[0].expect, 'edited locally');
  }
  for (const topic of [null, undefined, '', 'constructor', 'unknown'])
    assert.throws(() => rehearsal(topic));
});

function choices(topic, path) {
  const row = rehearsal(topic).paths.find((p) => p.id === path);
  return Object.fromEntries(row.options.map((o) => [o.id, o.steps]));
}

test('two overlapping requests separate immediate use, reserved capacity and unreserved review', () => {
  const trial = rehearsal('allocation');
  assert.doesNotMatch(JSON.stringify(trial), /分钟|小时/);
  for (const path of trial.paths) {
    for (const option of path.options) {
      for (const { result } of option.steps) {
        assert.match(result, /甲.+。乙.+。/);
        assert.ok((result.match(/可按约使用/g) ?? []).length <= 1, result);
      }
      const race = option.checks.find((c) => c.id.endsWith('-race'));
      assert.match(race.when, /同时提交/);
      assert.match(race.expect, /持久记录.*相邻/);
    }
  }
  const { instant, hold, queue } = choices('allocation', 'reverse');
  assert.match(instant[1].result, /甲提交时已确认.*乙.*未受理/);
  assert.equal(instant[3].result, instant[1].result);
  assert.match(hold[1].result, /甲待审，已留位.*尚不能使用.*乙.*未受理/);
  assert.equal(hold[2].result, hold[1].result);
  assert.match(hold[3].result, /甲已获批.*乙.*未受理/);
  assert.match(queue[1].result, /甲待审，未留位.*乙待审，未留位/);
  assert.match(queue[2].result, /甲未获选.*乙已获批/);
  assert.equal(queue[3].result, queue[2].result);
});

test('a deadline expires only outstanding applications and a late approval cannot reclaim capacity', () => {
  const { instant, hold, queue } = choices('allocation', 'expiry');
  assert.match(instant[2].result, /甲提交时已确认/);
  assert.match(hold[2].result, /甲已过期.*乙.*未受理/);
  assert.match(queue[2].result, /甲已过期.*乙已过期/);
  for (const steps of [hold, queue]) {
    assert.match(steps[2].consequence, /可再申请/);
    assert.match(steps[3].consequence, /迟到的批准无效/);
  }
  for (const steps of [instant, hold, queue]) assert.equal(steps[3].result, steps[2].result);
});

test('approval for a cancelled application cannot confirm a new one by the same person', () => {
  const { instant, hold, queue } = choices('allocation', 'cancel');
  for (const steps of [instant, hold, queue]) {
    assert.match(steps[2].result, /甲已取消/);
    assert.match(steps[3].result, /甲的新申请/);
    assert.match(steps[4].action, /甲的原申请/);
    assert.equal(steps[4].result, steps[3].result);
  }
  assert.match(instant.at(-1).result, /甲的新申请提交时已确认.*乙.*未受理/);
  assert.match(hold.at(-1).result, /甲的新申请待审，已留位.*乙.*未受理/);
  assert.match(queue[2].result, /乙待审/);
  assert.match(queue[4].result, /甲的新申请待审，未留位.*乙待审/);
  assert.match(queue.at(-1).result, /甲的新申请未获选.*乙已获批/);
});

test('changing or clearing an input can change the query, page, total and row independently', () => {
  function expectView(step, input, active, page, row, total) {
    assert.equal(step.result, `输入框为${input}，第 ${page} 页显示 ${row} 号，共 ${total} 条。`);
    assert.ok(step.consequence.includes(`查询${active}第 ${page} 页`));
    assert.equal(step.consequence.includes('尚未应用'), input !== active && active !== '全部地区');
  }
  const page = choices('filters', 'page');
  expectView(page.applied[0], '西区', '东区', 1, 1, 3);
  expectView(page.applied[1], '西区', '东区', 2, 4, 3);
  expectView(page.live[0], '西区', '西区', 1, 2, 4);
  expectView(page.live[1], '西区', '西区', 2, 3, 4);
  const clear = choices('filters', 'clear');
  assert.deepEqual(clear.applied[0], clear.live[0]);
  expectView(clear.applied[0], '东区', '东区', 2, 4, 3);
  expectView(clear.applied[1], '空白', '东区', 2, 4, 3);
  expectView(clear.applied[2], '空白', '东区', 3, 6, 3);
  expectView(clear.live[1], '空白', '全部地区', 1, 1, 7);
  expectView(clear.live[2], '空白', '全部地区', 2, 2, 7);
});
