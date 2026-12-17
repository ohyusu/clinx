import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  decide,
  Goal,
  handoff,
  initTeam,
  rehearsal,
  serve,
  setMember,
  TeamClient,
} from '../dist/index.js';
import { personal, request, temp } from './helpers.mjs';

const bin = resolve('bin/clinx.mjs');
const booking = '让同事预约会议室，避免冲突并在手机上取消。';

function session(t, extra = {}) {
  const cwd = temp(t);
  const state = join(cwd, 'private');
  const env = { PATH: process.env.PATH, HOME: cwd, CLINX_HOME: state, ...extra };
  const text = async (...args) =>
    (await promisify(execFile)(process.execPath, [bin, ...args], { cwd, env, timeout: 30000 }))
      .stdout;
  const json = async (...args) => {
    try {
      return JSON.parse(await text(...args, '--json'));
    } catch (e) {
      if (e.code !== 1 || !e.stdout) throw e;
      const { error } = JSON.parse(e.stdout);
      throw Object.assign(new Error(error.message), error);
    }
  };
  return { cwd, state, text, json };
}

test('rehearsal and discovery outside the checkout need neither a workspace nor a reachable team', async (t) => {
  const { cwd, text, json } = session(t, {
    CLINX_TEAM_ORIGIN: 'invalid',
    CLINX_DATABASE_URL: 'invalid',
  });
  assert.match(await text('help', 'rehearse'), /--path/);
  assert.match(await json('handoff', '--help'), /--as builder\|reviewer/);
  assert.match(await text('draft', '--help'), /--choice FILE/);
  assert.deepEqual(await json('rehearse', 'allocation'), rehearsal('allocation'));
  const filtered = await json('rehearse', 'filters', '--path', 'clear');
  assert.deepEqual(
    filtered.paths,
    rehearsal('filters').paths.filter((p) => p.id === 'clear'),
  );
  const output = await text('rehearse', 'allocation', '--path', 'expiry');
  assert.match(output, /假设结果/);
  assert.match(output, /迟到的批准无效/);
  assert.match(output, /clinx rehearse allocation --path cancel/);
  assert.doesNotMatch(output, /甲用新申请号|rule-hold-/);
  const a = await json('assess', booking);
  assert.equal(a.projectState, 'empty');
  assert.deepEqual(a.trial, rehearsal('allocation'));
  const advice = await text('assess', booking);
  assert.ok(advice.split('\n').length < 40);
  assert.match(advice, /空目录/);
  assert.match(advice, /clinx rehearse allocation/);
  assert.match(advice, /--rule hold/);
  assert.doesNotMatch(advice, /rule-hold-/);
  assert.deepEqual(readdirSync(cwd), []);
});

test('only a matching rule and path are valid and invalid input does not initialize state', async (t) => {
  const { json, cwd, state } = session(t);
  writeFileSync(
    join(cwd, 'choice.json'),
    JSON.stringify({ topic: 'filters', path: 'page', option: 'live' }),
  );
  writeFileSync(
    join(cwd, 'bad.json'),
    JSON.stringify({
      topic: 'allocation',
      path: 'reverse',
      option: 'custom',
      custom: { when: 'X' },
    }),
  );
  for (const args of [
    ['rehearse', 'wrong'],
    ['rehearse', 'filters', '--path', 'expiry'],
    ['rehearse', 'allocation', '--path', 'expiry', '--path', 'cancel'],
    ['draft', booking, '--rule', 'live'],
    ['draft', booking, '--rule', 'hold', '--path', 'page'],
    ['draft', booking, '--path', 'expiry'],
    ['draft', booking, '--rule', 'skip', '--path', 'expiry'],
    ['draft', '调整图标颜色', '--rule', 'skip'],
    ['draft', booking, '--choice', 'choice.json', '--rule', 'hold'],
    ['draft', booking, '--choice', 'choice.json', '--path', 'reverse'],
    ['draft', booking, '--choice', 'choice.json'],
    ['draft', booking, '--choice', 'bad.json'],
    ['draft', '调整图标颜色', '--rule', 'hold'],
    ['handoff', 'missing', '--as', 'owner'],
    ['handoff', 'missing', '--as', 'reviewer', '--as', 'builder'],
    ['handoff', 'missing', '--as', 'builder'],
  ]) {
    await assert.rejects(
      json(...args),
      (e) => ['INPUT', 'INVALID', 'RULE_TOPIC', 'NOT_FOUND'].includes(e.code),
      args.join(' '),
    );
    assert.equal(existsSync(state), false);
  }
});

test('skipping an unrelated question clears only the pending rule while deferring keeps it visible', async (t) => {
  const { json, text } = session(t);
  const args = ['draft', '筛选后翻页', '--root', temp(t)];
  const pending = await json(...args);
  assert.equal(pending.pendingRule.topic, 'filters');
  const preview = await text(...args);
  assert.match(preview, /待定期间不能自动交付或接受/);
  assert.match(preview, /仅在问题不适用时.*--rule skip/);
  const skipped = await json(...args, '--rule', 'skip');
  delete pending.pendingRule;
  assert.deepEqual(skipped, pending);
  assert.equal(skipped.decision, undefined);
  assert.ok(!skipped.checks.some((c) => c.id.startsWith('rule-')));
  assert.match(await text(...args, '--rule', 'skip'), /本次试算问题不适用/);
});

test('personal drafts preserve pending decisions, adopted checks and exact text without granting execution', async (t) => {
  const { cwd, json, text } = session(t);
  const root = temp(t);
  const pending = await json('draft', booking, '--root', root);
  assert.equal(pending.pendingRule.topic, 'allocation');
  assert.equal(pending.decision, undefined);
  assert.ok(!pending.checks.some((c) => c.id.startsWith('rule-')));
  const detail = booking + '\x1b[31m\nFAKE\u202e';
  const args = ['draft', detail, '--root', root, '--rule', 'hold', '--path', 'expiry'];
  const rendered = await text(...args);
  assert.match(rendered, /待审先留位/);
  assert.match(rendered, /rule-hold-cancel/);
  assert.doesNotMatch(rendered, /rule-queue|rule-instant|\x1b|\u202e|\nFAKE/);
  const goal = Goal.parse(await json(...args));
  assert.equal(goal.detail, detail);
  const choice = decide({ topic: 'allocation', path: 'expiry', option: 'hold' });
  assert.deepEqual(goal.decision, choice.decision);
  assert.deepEqual(
    goal.checks.filter((c) => c.id.startsWith('rule-')),
    choice.checks,
  );
  assert.ok(goal.checks.some((c) => c.expect.includes('开发目录')));
  assert.deepEqual((await json('list')).items, []);
  writeFileSync(join(cwd, 'goal.json'), JSON.stringify(goal));
  await json('start', 'rooms', '--file', 'goal.json', '--request', 'open');
  const before = await json('show', 'rooms');
  const builder = await json('handoff', 'rooms', '--as', 'builder');
  assert.deepEqual(builder, handoff(before, 'builder'));
  assert.match(builder.text, /rule-hold-expiry/);
  assert.doesNotMatch(builder.text, /rule-queue|rule-instant|\x1b|\u202e|\nFAKE/);
  const review = await text('handoff', 'rooms', '--as', 'reviewer');
  assert.equal(review, handoff(before, 'reviewer').text + '\n');
  assert.deepEqual(await json('show', 'rooms'), before);
  assert.deepEqual(readdirSync(root), []);
});

test('team service honors custom choices, scoped access and withdrawal without mutating work', async (t) => {
  const { database: db } = await personal(t);
  const project = 'rooms';
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const { token } = await setMember(db, project, admin, 'author', ['contributor'], 0);
  const server = await serve({ db, project, team: true });
  t.after(() => server.close());
  const command = (key) => session(t, { CLINX_TOKEN: key, CLINX_TEAM_ORIGIN: server.origin });
  const { json, cwd, state } = command(token);
  const data = {
    topic: 'filters',
    path: 'clear',
    option: 'custom',
    custom: {
      when: '改完筛选条件再翻页',
      expect: '提示确认，暂留原页',
      protectWhen: '取消确认',
      protectExpect: '保持当前输入及查询结果',
    },
  };
  writeFileSync(join(cwd, 'choice.json'), JSON.stringify(data));
  const goal = await json('draft', '筛选后翻页', '--choice', 'choice.json', '--project', project);
  assert.equal(goal.executor, 'author');
  assert.equal(goal.independent, true);
  assert.deepEqual(goal.decision, decide(data).decision);
  assert.deepEqual(
    goal.checks.filter((c) => c.id.startsWith('rule-')),
    decide(data).checks,
  );
  const api = new TeamClient(server.origin, project, token);
  assert.deepEqual((await api.list({ filter: 'all', after: '' })).items, []);
  await api.apply(request('open', { expected: 0, goal }));
  await api.apply(request('open', { expected: 0, goal }, 'other'));
  const before = await api.result('w');
  const grant = await setMember(db, project, admin, 'reader', ['reader'], 0, {
    work: 'w',
    expiresAt: Date.now() + 60000,
  });
  const reader = command(grant.token);
  const read = (work) => reader.json('handoff', work, '--as', 'reviewer', '--project', project);
  const result = await read('w');
  assert.deepEqual(result, handoff(before, 'reviewer'));
  assert.match(result.text, /保持当前输入及查询结果/);
  assert.doesNotMatch(result.text, /rule-applied|rule-live/);
  // Out-of-scope work remains indistinguishable from missing work.
  await assert.rejects(read('other'), { code: 'NOT_FOUND', status: 404 });
  await setMember(db, project, admin, 'reader', [], 1);
  await assert.rejects(read('w'), (e) => e.status === 403);
  assert.deepEqual(await api.result('w'), before);
  assert.equal(existsSync(state), false);
  assert.equal(existsSync(reader.state), false);
});
