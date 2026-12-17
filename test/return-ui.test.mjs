import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryCommand } from '../dist/delivery/commands.js';
import { serve } from '../dist/server.js';
import { open, goal, personal, temp, deliver, content, request, target } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 60000,
  skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE for browser recovery',
};
const button = (p, name) => p.getByRole('button', { name, exact: true });
const click = (p, name) => button(p, name).click();
async function shot(page, id) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.CLINX_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, id + '.png') });
}

async function fixture(t, withProfile = false, taskLabel = false) {
  const { database, dir, api } = await personal(t);
  const config = {
    db: database,
    project: 'local',
    team: false,
    roots: [realpathSync(temp(t))],
    personal: { state: dir },
  };
  const root = config.roots[0];
  const profile = join(temp(t), 'plan.json');
  const title = '换页保留出发站';
  const original = '<h1>旧站</h1><p>明天</p>';
  const index = join(root, 'index.html');
  let g = { ...goal, title };
  if (withProfile) {
    writeFileSync(index, original);
    writeFileSync(join(root, 'options.json'), '{}');
    writeFileSync(
      join(root, 'edit.mjs'),
      "import {appendFileSync} from 'node:fs';for await (const _ of process.stdin){}appendFileSync('index.html','<!-- once -->');setInterval(()=>{},500)",
    );
    const data = await deliveryCommand(
      [
        'web-profile',
        '--root',
        root,
        '--page',
        'index.html',
        '--write',
        'index.html',
        '--host',
        'command',
        '--executable',
        process.execPath,
        '--editor',
        'edit.mjs',
        '--base',
        'http://127.0.0.1:32101',
        '--browser',
        executablePath,
        '--config',
        'options.json',
        '--selector',
        'h1',
        '--expect',
        '新站',
        ...(taskLabel ? ['--task-label', '首页标题'] : []),
        '--protect',
        'p',
        '--keep',
        '明天',
      ],
      api,
      dir,
    );
    writeFileSync(profile, JSON.stringify(data), { mode: 0o600 });
    g = { ...g, checks: data.checks, combinations: data.combinations };
  }
  await open(api, g);
  const browser = await chromium.launch({ executablePath });
  const errors = [];
  const servers = [];
  t.after(async () => {
    await browser.close();
    await Promise.all(servers.map((s) => s.close()));
    assert.deepEqual(errors, []);
  });
  async function session(enable, width = 360) {
    const service = await serve({
      ...config,
      ...(enable ? { delivery: { scope: dir, profile } } : {}),
    });
    servers.push(service);
    const page = await browser.newPage({ viewport: { width, height: 872 } });
    page.setDefaultTimeout(10000);
    const posts = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      if (r.method() === 'POST') posts.push([new URL(r.url()).pathname, r.postDataJSON()]);
    });
    const close = async () => {
      await page.close();
      await service.close();
      servers.splice(servers.indexOf(service), 1);
    };
    return { page, posts, close, url: service.url };
  }
  return { api, session, title, index, original };
}

test(
  'a held approval response can be looked up without replay; a cold visit without a profile finds the interrupted edit',
  live,
  async (t) => {
    const { session, title, index, original, api } = await fixture(t, true);
    const first = await session(true, 1180);
    const { page } = first;
    const release = Promise.withResolvers();
    const reserved = Promise.withResolvers();
    await page.route('**/api/delivery/run', async (route) => {
      try {
        const response = await route.fetch();
        reserved.resolve(await response.json());
      } catch (error) {
        reserved.reject(error);
        return route.abort();
      }
      await release.promise;
      await route.abort('connectionreset');
    });
    await page.goto(first.url + '&work=w');
    await click(page, '核对本机交付');
    await click(page, '授权本次交付');
    const { request } = await reserved.promise;
    await page.getByText('请求号 ' + request, { exact: true }).waitFor();
    await click(page, '查询原交付');
    await button(page, '停止交付').waitFor();
    release.resolve();
    await button(page, '停止交付').waitFor();
    for (let i = 0; i < 100 && readFileSync(index, 'utf8') === original; i++)
      await new Promise((r) => setTimeout(r, 40));
    assert.equal(readFileSync(index, 'utf8'), original + '<!-- once -->');
    assert.equal(first.posts.filter(([p]) => p.endsWith('/run')).length, 1);
    await first.close();
    const cold = await session(false);
    await cold.page.goto(cold.url);
    await cold.page.getByText('核对交付', { exact: true }).waitFor();
    assert.equal(await cold.page.getByRole('link', { name: new RegExp(title) }).count(), 1);
    await cold.page.getByRole('link', { name: new RegExp(title) }).click();
    await cold.page.getByText('执行结果待核对', { exact: true }).waitFor();
    await cold.page.getByText(/暂勿重新发起/).waitFor();
    assert.equal(await button(cold.page, '核对本机交付').count(), 0);
    assert.equal(await button(cold.page, '停止交付').count(), 0);
    assert.equal(await button(cold.page, '开发交接说明').count(), 1);
    await shot(cold.page, 'return-cold-360');
    await cold.page.getByText('查看交付步骤和查询命令').click();
    await cold.page
      .getByText('clinx deliver recovery w --project local --request ' + request, { exact: true })
      .waitFor();
    assert(!(await cold.page.locator('main').innerText()).includes(index));
    assert.deepEqual(cold.posts, []);
    assert.equal((await api.result('w')).work.seq, 1);
    assert.equal(readFileSync(index, 'utf8'), original + '<!-- once -->');
  },
);

test(
  'returning to a stale project or a mismatched receipt never announces a current result',
  live,
  async (t) => {
    const { session } = await fixture(t);
    const { page, url, posts } = await session(false);
    const job = {
      request: 'original',
      revision: 1,
      updatedAt: Date.now(),
      state: 'ready-for-review',
      sameRevision: true,
      sameRoot: false,
      stillCurrent: false,
      steps: [
        {
          kind: 'build',
          id: 'build',
          round: 0,
          state: 'completed',
          holdsResources: false,
          answer: null,
          host: 'command',
          hasTurn: false,
        },
      ],
      next: 'review',
    };
    let project = 'local';
    const lookup = [];
    await page.route('**/api/recovery?*', (route) => {
      lookup.push(new URL(route.request().url()).searchParams.get('request'));
      return route.fulfill({ json: { project, work: 'w', delivery: job } });
    });
    await page.goto(url + '&work=w');
    await page.getByText(/原工程与本次目录不符/).waitFor();
    await page.getByText(/旧记录仅供对照/).waitFor();
    job.request = 'other';
    await click(page, '重读交付记录');
    await page.getByText(/暂未核对到原交付/).waitFor();
    job.request = 'original';
    project = 'other';
    await click(page, '重读交付记录');
    await button(page, '重读交付记录').waitFor();
    assert.deepEqual(lookup, [null, 'original', 'original']);
    await page.getByText(/暂未核对到原交付/).waitFor();
    assert.equal(await page.getByText(/原工程与本次目录不符/).count(), 0);
    project = 'local';
    Object.assign(job, { state: 'unconfirmed', next: 'inspect-execution', sameRoot: null });
    Object.assign(job.steps[0], {
      kind: 'host',
      host: 'codex',
      hasTurn: true,
      state: 'waiting',
      answer: 'saved',
    });
    await click(page, '重读交付记录');
    await page.getByText(/已保存决定，尚未确认领取/).waitFor();
    await page.getByText(/原记录含 Codex 回合/).waitFor();
    assert.equal(await button(page, '查询原 Codex 回合').count(), 0);
    assert.deepEqual(posts, []);
  },
);

async function headingFirst(page, title) {
  const dialog = page.getByRole('dialog');
  const head = dialog.getByRole('heading', { level: 2, name: title, exact: true });
  await head.waitFor();
  assert(await head.evaluate((h) => document.activeElement === h));
  assert.equal(await dialog.evaluate((d) => d.scrollTop), 0);
  await page.keyboard.press('Enter');
  assert(await head.evaluate((h) => document.activeElement === h && h.closest('dialog').open));
}
async function codexFixture(t, feedback = false) {
  const { session, api } = await fixture(t);
  if (feedback) {
    const report = async (w, label) =>
      api.apply(
        request('feedback', {
          ...target(w),
          issue: {
            combination: 'local',
            check: 'page',
            description: label,
            reproduction: {
              before: '保留 ' + label,
              steps: ['打开下一页'],
              after: '没有显示筛选结果',
            },
          },
        }),
      );
    const old = await deliver(api, (await api.result('w')).work);
    const outdated = await report(old, '前一版');
    const revised = await deliver(api, outdated, content('revision'));
    await report(await report(revised, '选择一'), '选择二');
  }
  const { work, issues } = await api.result('w');
  const { page, posts, url } = await session(false, feedback ? 390 : 360);
  const root = '/project';
  const profile = {
    title: '本地修改',
    root,
    ttlSeconds: 300,
    maxRepairs: 0,
    host: 'codex',
    checks: work.goal.checks,
    combinations: work.goal.combinations,
  };
  const binding = { project: 'local', work: 'w', request: 'original', approval: 'a'.repeat(64) };
  const op = {
    session: 'origin-session',
    turn: 'original-turn',
    state: feedback ? 'completed' : 'failed',
  };
  const job = {
    ...binding,
    actor: 'self',
    revision: work.rev,
    state: feedback ? 'ready-for-review' : 'blocked',
    reason: feedback ? 'REVIEW' : 'EXECUTION',
    actions: [{ id: 'action', kind: 'host', round: 0 }],
    observations: [{ id: 'action', execution: op }],
    rounds: feedback ? [{ round: 0, candidate: work.candidate, changed: [] }] : [],
    updatedAt: Date.now(),
    startedAt: Date.now(),
    root,
    stillCurrent: false,
  };
  const ticket = {
    ...binding,
    action: 'action',
    session: op.session,
    turn: op.turn,
    cwd: root,
    executable: '/tools/codex',
    timeoutMs: 15000,
    maxOutputBytes: 32768,
    review: '',
  };
  let reads = 0;
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...(await response.json()), delivery: profile } });
  });
  await page.route('**/api/delivery/status?*', (route) => {
    ticket.review = String(++reads).padStart(64, '0');
    return route.fulfill({ json: { delivery: job, inspect: ticket, canStop: false, live: false } });
  });
  return { page, posts, url: url + '&work=w', job, ticket, work, issues };
}

test(
  'a fresh review is required for each host query and the new plan cannot inherit a prior approval',
  live,
  async (t) => {
    const { page, posts, url, ticket, work } = await codexFixture(t);
    const outcome = {
      project: ticket.project,
      work: ticket.work,
      request: ticket.request,
      action: ticket.action,
      session: ticket.session,
      turn: ticket.turn,
      recorded: 'failed',
      queryState: 'completed',
      hostState: 'failed',
      observedAt: Date.now(),
      canContinue: true,
      continuationKind: 'checks',
      latest: true,
      idle: true,
    };
    let result;
    await page.route('**/api/delivery/inspect', (route) => route.fulfill({ json: result }));
    const plan = {
      root: ticket.cwd,
      host: {
        host: 'codex',
        session: ticket.session,
        priorTurn: ticket.turn,
        executable: ticket.executable,
        args: [],
        timeoutMs: 15000,
        maxOutputBytes: 32768,
      },
      writable: ['index.html'],
      probes: [],
      expiresAt: Date.now() + 180000,
    };
    const approval = 'b'.repeat(64);
    await page.route('**/api/delivery/preview', (route) =>
      route.fulfill({
        json: {
          request: 'new-request',
          approval,
          preview: {
            digest: approval,
            plan,
            work,
            prompt: {
              continuation: { remainder: { failed: ['local/page'], preserve: ['local/query'] } },
            },
          },
        },
      }),
    );
    await page.goto(url);
    const review = async () => {
      await click(page, '查询原 Codex 回合');
      await headingFirst(page, '核对本次查询');
      const dialog = page.getByRole('dialog');
      const text = await dialog.innerText();
      for (const term of [
        ticket.cwd,
        ticket.executable,
        ticket.session,
        ticket.turn,
        '不发送新回合',
        '不确认验收',
      ])
        assert(text.includes(term));
    };
    await review();
    await click(page, '取消');
    assert.deepEqual(posts, []);
    const continueLabel = '用原会话核对新计划';
    const failures = [
      [{ turn: 'other' }, '未能确认原回合'],
      [{ queryState: 'failed' }, '原回合状态未明'],
      [{ hostState: 'inProgress' }, '宿主报告仍在执行'],
      [{ latest: false }, '会话中有更新的回合'],
      [{ canContinue: false }, '宿主执行失败'],
      [{ continuationKind: 'feedback' }, '宿主执行失败'],
    ];
    for (const [delta, label] of failures) {
      result = { ...outcome, ...delta };
      await review();
      const submitted = { ...ticket };
      await click(page, '确认查询');
      await page.getByText(label, { exact: false }).first().waitFor();
      assert.deepEqual(posts.at(-1), ['/api/delivery/inspect', submitted]);
      assert.equal(await button(page, continueLabel).count(), 0);
      assert.equal(await button(page, '查询原 Codex 回合').count(), 0);
      if (delta.hostState === 'inProgress')
        assert.equal(await button(page, '核对本机交付').count(), 0);
      await click(page, '重新核对查询条件');
      await button(page, '查询原 Codex 回合').waitFor();
      assert.notEqual(ticket.review, submitted.review);
    }
    result = outcome;
    await review();
    await click(page, '确认查询');
    await button(page, continueLabel).waitFor();
    await shot(page, 'return-queried-turn-360');
    await click(page, continueLabel);
    const summary = page.getByRole('dialog');
    await summary.getByText('新一轮授权').waitFor();
    await headingFirst(page, '核对本机交付');
    assert(await summary.evaluate((d) => d.scrollHeight > d.clientHeight));
    await summary.getByText('上次未通过', { exact: true }).waitFor();
    await summary.getByText('需要保持通过', { exact: true }).waitFor();
    const visible = await summary.innerText();
    for (const term of [ticket.session, ticket.turn, '此前的授权和验收不会沿用'])
      assert(visible.includes(term));
    assert.deepEqual(
      posts.filter(([p]) => p.endsWith('/preview')),
      [
        [
          '/api/delivery/preview',
          {
            work: 'w',
            expected: work.seq,
            withSkills: false,
            continueFrom: { request: ticket.request, action: ticket.action, turn: ticket.turn },
          },
        ],
      ],
    );
    await button(page, '授权本次交付').waitFor();
    await click(page, '取消');
    assert.equal(posts.filter(([p]) => p.endsWith('/run')).length, 0);
    assert.equal(posts.filter(([p]) => p.endsWith('/inspect')).length, 1 + failures.length);
  },
);

test(
  'a pending authorization rejects a receipt for another approval even with the same request',
  live,
  async (t) => {
    const { page, url, posts, ticket } = await codexFixture(t);
    await page.addInitScript(
      (request) =>
        sessionStorage.setItem(
          'delivery:' + JSON.stringify(['local', 'self', 'w']),
          JSON.stringify({ request, approval: 'c'.repeat(64) }),
        ),
      ticket.request,
    );
    await page.goto(url);
    await page.getByText(/本次授权尚未查到回执/).waitFor();
    assert.equal(await button(page, '核对本机交付').count(), 0);
    assert.equal(await button(page, '查询原 Codex 回合').count(), 0);
    await page
      .getByText('clinx deliver recovery w --project local --request original', { exact: true })
      .waitFor();
    assert.deepEqual(posts, []);
  },
);

test(
  'a late home recovery read merges a pinned item with attention and preserves new typing',
  live,
  async (t) => {
    const { session, api, title } = await fixture(t);
    const { page, url, posts } = await session(false);
    const { work } = await api.result('w');
    const release = Promise.withResolvers();
    await page.route('**/api/notes', (route) =>
      route.fulfill({
        json: { pin: { seq: work.seq, work: work.work, version: 1 }, pinned: work, draft: null },
      }),
    );
    await page.route('**/api/attention', (route) =>
      route.fulfill({ json: { items: [{ work, reasons: ['pending'] }], next: null } }),
    );
    await page.route('**/api/recovery/active', async (route) => {
      await release.promise;
      await route.fulfill({
        json: { project: 'local', items: [{ work, request: 'original' }], more: false },
      });
    });
    await page.goto(url);
    const input = page.getByLabel('你希望用户能做什么？');
    await input.fill('刚写下的内容');
    await page.getByText('已固定', { exact: true }).waitFor();
    await page.getByText('核对原操作', { exact: true }).waitFor();
    release.resolve();
    await page.getByText('核对交付', { exact: true }).waitFor();
    const links = page.getByRole('link', { name: new RegExp(title) });
    assert.equal(await links.count(), 1);
    for (const text of ['已固定', '核对原操作', '核对交付'])
      assert((await links.innerText()).includes(text));
    assert.equal(await input.inputValue(), '刚写下的内容');
    assert(await input.evaluate((el) => el === document.activeElement));
    assert.deepEqual(posts, []);
    await shot(page, 'return-draft-360');
  },
);

test(
  '390px feedback continuation only sends deliberately selected current reports, preserving edits and a separate grant',
  live,
  async (t) => {
    const { page, posts, url, ticket, work, issues } = await codexFixture(t, true);
    const selected = issues.find((q) => q.description === '选择二');
    const { project, request, action, session, turn } = ticket;
    let continuationKind = 'checks';
    await page.route('**/api/delivery/inspect', (route) =>
      route.fulfill({
        json: {
          project,
          work: work.work,
          request,
          action,
          session,
          turn,
          recorded: 'completed',
          queryState: 'completed',
          hostState: 'completed',
          observedAt: Date.now(),
          canContinue: true,
          latest: true,
          idle: true,
          continuationKind,
        },
      }),
    );
    const plan = {
      root: ticket.cwd,
      host: {
        host: 'codex',
        session,
        priorTurn: turn,
        executable: ticket.executable,
        args: [],
        timeoutMs: 15000,
        maxOutputBytes: 32768,
      },
      writable: ['index.html'],
      probes: [],
      expiresAt: Date.now() + 180000,
    };
    const approval = 'b'.repeat(64);
    await page.route('**/api/delivery/preview', (route) => {
      const { followUp } = route.request().postDataJSON();
      const prompt = {
        followUp: followUp.map((report) => ({
          ...report,
          original: { candidate: work.candidate, revision: work.rev },
          combination: selected.combination,
          check: selected.check,
        })),
      };
      return route.fulfill({
        json: {
          request: 'new-request',
          approval,
          preview: { digest: approval, plan: { ...plan, followUp }, work, prompt },
        },
      });
    });
    await page.goto(url);
    const query = async () => {
      await click(page, '查询原 Codex 回合');
      await headingFirst(page, '核对本次查询');
      await click(page, '确认查询');
      await button(page, '重新核对查询条件').waitFor();
    };
    await query();
    assert.equal(await button(page, '用原会话核对新计划').count(), 0);
    assert.equal(await button(page, '用原会话核对反馈').count(), 0);
    continuationKind = 'feedback';
    await click(page, '重新核对查询条件');
    await query();
    await click(page, '用原会话核对反馈');
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByRole('checkbox').count(), 3);
    assert.equal(await dialog.locator('input:checked').count(), 0);
    assert(await dialog.getByRole('checkbox', { name: '前一版' }).isDisabled());
    assert((await dialog.innerText()).includes('可取消后选择「根据反馈准备修复」'));
    await click(page, '核对修复计划');
    await dialog.getByText('请选择 1 到 12 条待修复反馈。').waitFor();
    assert.equal(posts.filter(([p]) => p.endsWith('/preview')).length, 0);
    await dialog.getByRole('checkbox', { name: '选择二' }).check();
    const before = dialog.getByLabel('复现前的状态').filter({ visible: true });
    await before.fill('已脱敏');
    await click(page, '核对修复计划');
    await headingFirst(page, '核对本机交付');
    await shot(page, 'return-feedback-390');
    assert(await dialog.evaluate((d) => d.scrollHeight > d.clientHeight));
    assert((await dialog.innerText()).includes('已脱敏'));
    await click(page, '返回修改复现内容');
    assert.equal(await before.inputValue(), '已脱敏');
    await before.fill('重新编辑');
    await click(page, '核对修复计划');
    await headingFirst(page, '核对本机交付');
    await click(page, '取消');
    const previews = posts.filter(([p]) => p.endsWith('/preview'));
    assert.equal(previews.length, 2);
    for (const [index, [, body]] of previews.entries()) {
      assert.deepEqual(body.continueFrom, { request, action, turn });
      assert.deepEqual(body.followUp, [
        { issueId: selected.id, ...selected.reproduction, before: index ? '重新编辑' : '已脱敏' },
      ]);
    }
    assert.equal(posts.filter(([p]) => p.endsWith('/run')).length, 0);
  },
);

test(
  'the host approval opens at the heading and Enter cannot authorize the operation',
  live,
  async (t) => {
    const { page, url, job, posts } = await codexFixture(t);
    await page.setViewportSize({ width: 390, height: 760 });
    job.state = 'running';
    job.expiresAt = Date.now() + 120000;
    const op = job.observations[0].execution;
    op.state = 'waiting';
    op.question = {
      kind: 'item/fileChange/requestApproval',
      digest: 'd'.repeat(64),
      detail: '核对变更\n'.repeat(70),
      decision: null,
    };
    await page.route('**/api/delivery/status?*', (route) =>
      route.fulfill({ json: { delivery: job, canStop: true, live: true } }),
    );
    await page.goto(url);
    await click(page, '核对并允许');
    await headingFirst(page, '宿主请求修改文件');
    await button(page, '允许这一次').waitFor();
    await click(page, '取消');
    assert.deepEqual(posts, []);
  },
);

const firstGoal = '把首页标题改成 新站，保留页脚 明天。';
test(
  'one review before any write, an interrupted opening reply and a new work handoff do not run twice',
  live,
  async (t) => {
    const { session, index, original, api } = await fixture(t, true);
    const { page, posts, url, close } = await session(true, 390);
    const release = Promise.withResolvers();
    const reserved = Promise.withResolvers();
    await page.route('**/api/delivery/begin', async (route) => {
      try {
        const response = await route.fetch();
        reserved.resolve(await response.json());
        await release.promise;
      } catch (err) {
        reserved.reject(err);
      }
      await route.abort('connectionreset');
    });
    await page.goto(url);
    const input = page.getByLabel('你希望用户能做什么？');
    await input.fill(firstGoal);
    await click(page, '核对本机交付');
    const form = page.locator('dialog[open]');
    await button(page, '保存并授权本次交付').waitFor();
    assert(
      await form.evaluate(
        (d) => d.scrollTop === 0 && d.querySelector('h2') === document.activeElement,
      ),
    );
    await page.keyboard.press('Enter');
    assert.equal((await api.list({})).items.length, 1);
    assert.equal(readFileSync(index, 'utf8'), original);
    assert.deepEqual(
      posts.map(([p]) => p),
      ['/api/delivery/preview-new'],
    );
    await shot(page, 'begin-review-390');
    await click(page, '取消');
    assert.equal(await input.inputValue(), firstGoal);
    await click(page, '核对本机交付');
    await click(page, '保存并授权本次交付');
    const receipt = await reserved.promise;
    assert.equal(receipt.delivery?.state, 'registered', JSON.stringify(receipt));
    const permit = posts.find(([p]) => p.endsWith('/begin'))[1];
    assert.equal(receipt.requestId, permit.openRequest);
    assert.equal(receipt.work, permit.work);
    assert.equal(receipt.delivery.request, permit.request);
    assert.equal(receipt.delivery.approval, permit.approval);
    assert(!JSON.stringify(permit).includes(firstGoal));
    assert(!(await page.evaluate((s) => JSON.stringify(sessionStorage).includes(s), firstGoal)));
    await button(page, '查询原操作').waitFor();
    await shot(page, 'begin-wait-390');
    await click(page, '查询原操作');
    await button(page, '停止交付').waitFor();
    release.resolve();
    assert(page.url().endsWith('#work/' + permit.work));
    assert.equal((await api.result(permit.work)).work.goal.detail, firstGoal);
    for (let i = 0; i < 100 && readFileSync(index, 'utf8') === original; i++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(readFileSync(index, 'utf8'), original + '<!-- once -->');
    assert.equal((await api.list({})).items.length, 2);
    assert.equal(posts.filter(([p]) => p.endsWith('/begin')).length, 1);
    assert.equal(posts.filter(([p]) => p.endsWith('/run')).length, 0);
    await close();
  },
);
test(
  'the first plan cannot replace an edited draft or hide a read-only goal, rule or mismatched preview',
  live,
  async (t) => {
    const { session, index, original, api } = await fixture(t, true);
    const { page, posts, url } = await session(true, 360);
    await page.goto(url);
    const input = page.getByLabel('你希望用户能做什么？');
    const ready = Promise.withResolvers(),
      release = Promise.withResolvers();
    await page.route(
      '**/api/delivery/preview-new',
      async (route) => {
        const response = await route.fetch();
        ready.resolve();
        await release.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await input.fill(firstGoal);
    await click(page, '核对本机交付');
    await ready.promise;
    const changed = firstGoal + ' 先核对原本的页面。';
    await input.fill(changed);
    release.resolve();
    await page.getByText('需求已变更，请核对当前内容。', { exact: true }).waitFor();
    assert.equal(await input.inputValue(), changed);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.route(
      '**/api/delivery/preview-new',
      async (route) => {
        const response = await route.fetch(),
          plan = await response.json();
        plan.preview.plan.writable = ['other.html'];
        await route.fulfill({ response, json: plan });
      },
      { times: 1 },
    );
    await input.fill(firstGoal);
    await click(page, '核对本机交付');
    await page.getByText(/本次授权与工程、目标或预览不一致/).waitFor();
    assert.equal(await button(page, '保存并授权本次交付').count(), 0);
    await click(page, '核对本机交付');
    await click(page, '编辑目标与检查');
    await button(page, '保存工作').waitFor();
    assert((await page.locator('main').innerText()).includes(firstGoal));
    await click(page, '返回修改原话');
    assert.equal(await input.inputValue(), firstGoal);
    await input.fill('把首页标题改成 Spring，保留页脚 明天。');
    await click(page, '核对本机交付');
    await page.getByText(/本次要求「Spring」，项目仍检查「新站」/).waitFor();
    assert.equal(await button(page, '保存并授权本次交付').count(), 0);
    assert.equal(await input.inputValue(), '把首页标题改成 Spring，保留页脚 明天。');
    for (const goal of [
      '先别动代码，只给方案。',
      '只读检查页面标题，不要修改文件。',
      '筛选后点下一页时，筛选条件丢失。',
    ]) {
      await input.fill(goal);
      await click(page, '核对本机交付');
      await button(page, '保存工作').waitFor();
      assert.equal(await button(page, '保存并授权本次交付').count(), 0);
      await click(page, '返回修改原话');
      assert.equal(await input.inputValue(), goal);
    }
    assert.equal((await api.list({})).items.length, 1);
    assert.equal(readFileSync(index, 'utf8'), original);
    assert(posts.every(([p]) => p.endsWith('preview-new') || p.endsWith('assess')));
  },
);

for (const n of [1, 2, 0])
  test('record ' + n + ' eligible groups one visit at a time', live, async (t) => {
    const { dir, database, api } = await personal(t);
    const checks = [
      ...goal.checks.map((c, i) => ({
        ...c,
        method: 'review',
        category: i ? 'protect' : 'required',
      })),
      { ...goal.checks[0], id: 'extra', method: 'review' },
      { ...goal.checks[0], id: 'explore', method: 'review', category: 'explore' },
      { ...goal.checks[0], id: 'auto' },
    ];
    const combinations = Array.from({ length: n || 3 }, (_, i) => ({
      ...goal.combinations[0],
      id: 'group' + i,
      data: 'data' + i,
      checks: n ? checks.map((c) => c.id) : [checks[i].id, ...(i === 0 ? ['explore', 'auto'] : [])],
    }));
    const orig = await deliver(api, await open(api, { ...goal, checks, combinations }));
    const app = await serve({
      db: database,
      team: false,
      project: 'local',
      personal: { state: dir, work: 'w' },
    });
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: n === 2 ? 1080 : 360, height: 790 },
      });
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e));
      const posted = [];
      page.on('request', (r) => {
        if (r.url().includes('/api/manual')) posted.push(r.postDataJSON());
      });
      await page.goto(app.url);
      const btn = (name) => page.getByRole('button', { name, exact: true });
      await page
        .getByRole('button', { name: '逐项审阅', exact: true })
        .waitFor({ state: 'attached' });
      if (!n) {
        assert.equal(await btn('一起记录体验').count(), 0);
        return;
      }
      await btn('一起记录体验').click();
      const dialog = page.locator('dialog[open]');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'dialog-title');
      const pick = dialog.getByRole('combobox', { name: '验证条件', exact: true });
      if (n === 2) {
        assert.equal(await dialog.locator('fieldset').count(), 0);
        await pick.selectOption('group0');
        await pick.selectOption('group1');
      }
      const manual = dialog.locator('[data-experience-check]');
      assert.equal(await manual.count(), 3);
      assert(
        await manual.evaluateAll((items) => items.every((i) => !i.querySelector('select').value)),
      );
      await dialog.getByLabel('操作来源').selectOption('human');
      await dialog.getByLabel('在哪里体验的？').fill('My laptop');
      if (n === 2) assert(await pick.isDisabled());
      await shot(page, 'experience-group-' + n);
      assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
      await btn('保存本组体验').click();
      assert.equal(posted.length, 0);
      await manual.first().getByLabel('本项结果').selectOption('pass');
      await btn('保存本组体验').click();
      assert.equal(posted.length, 0);
      await manual.first().getByLabel('实际看到了什么？').fill('Correct rows');
      await manual.nth(1).getByLabel('实际看到了什么？').fill('List still loading');
      await btn('保存本组体验').click();
      assert.equal(posted.length, 0);
      assert.equal(
        await manual.first().getByLabel('实际看到了什么？').inputValue(),
        'Correct rows',
      );
      await manual
        .nth(1)
        .getByLabel('本项结果')
        .selectOption(n === 1 ? 'fail' : 'unknown');
      const response = page.waitForResponse((r) => r.url().includes('/api/manual'));
      await btn('保存本组体验').click();
      assert((await response).ok());
      assert.equal(posted.length, 1);
      const [req] = posted;
      assert.equal(req.items.length, 2);
      assert.equal(req.window, orig.window);
      assert.equal(req.candidate, orig.candidate);
      assert.equal(req.rev, orig.rev);
      assert.equal(req.expected, orig.seq);
      for (const { reference, ...item } of req.items) {
        assert.deepEqual(item.loaded, []);
        assert.equal(item.combination, 'group' + (n - 1));
        assert.equal(item.route, 'My laptop');
        assert.equal(item.operator, 'human');
        assert.equal(reference, createHash('sha256').update(JSON.stringify(item)).digest('hex'));
      }
      const now = await api.result('w');
      assert.deepEqual(errors, []);
      assert.equal(now.accepted, false);
      assert.equal(now.work.seq, orig.seq + 1);
      const found = now.cells.flatMap((c) => c.facts);
      assert.equal(found.length, 2);
      assert.equal(found[0].event, found[1].event);
      assert.deepEqual(
        found.map((f) => f.outcome),
        ['pass', n === 1 ? 'fail' : 'unknown'],
      );
      assert((await api.result('w')).cells.filter((c) => c.state === 'pass').length === 1);
    } finally {
      await browser.close();
      await app.close();
    }
  });

test(
  'a task-specific web check survives editing, binds its one permit and leaves a changed project untouched',
  live,
  async (t) => {
    const { session, index, api } = await fixture(t, true, true);
    const { page, posts, url } = await session(true, 390);
    await page.goto(url);
    const input = page.getByLabel('你希望用户能做什么？');
    const wanted = '把首页标题改成 Spring，保留页脚 明天。';
    await input.fill(wanted);
    await click(page, '核对本机交付');
    const dialog = page.locator('dialog[open]');
    await dialog.getByText(/本次按目标检查「Spring」/).waitFor();
    await shot(page, 'task-text-390');
    await click(page, '编辑目标与检查');
    await click(page, '加入项目验证项');
    assert.equal(
      await page
        .locator('main input,main textarea')
        .evaluateAll((items) => items.filter((e) => e.value === 'Spring').length),
      1,
    );
    await click(page, '返回修改原话');
    await click(page, '核对本机交付');
    await dialog.getByText(/本次按目标检查「Spring」/).waitFor();
    writeFileSync(index, 'other edits remain');
    await click(page, '保存并授权本次交付');
    const spent = button(page, '请取消后重新核对');
    await spent.waitFor();
    assert(await spent.isDisabled());
    await click(page, '取消');
    assert.equal(await input.inputValue(), wanted);
    assert.equal((await api.list({})).items.length, 1);
    assert.equal(readFileSync(index, 'utf8'), 'other edits remain');
    assert.equal(posts.filter(([p]) => p.endsWith('/begin')).length, 1);
  },
);
