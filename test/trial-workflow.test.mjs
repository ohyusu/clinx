import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { personal, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = { skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE for Chromium' };

async function start(t, goal, viewport) {
  const { database: db, api } = await personal(t);
  const server = await serve({ db, project: 'local', team: false, roots: [temp(t)] });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, colorScheme: 'light' });
  page.setDefaultTimeout(10000);
  const errors = [],
    commands = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push([r.status(), new URL(r.url()).pathname]);
  });
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/commands') commands.push(req.postDataJSON().type);
  });
  t.after(() => assert.deepEqual(errors, []));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const panel = page.locator('#rehearsal');
  await page.goto(server.url);
  await page.getByLabel('你希望用户能做什么？').fill(goal);
  await click('查看建议');
  await panel.getByRole('heading', { name: '先试一次' }).waitFor();
  assert.equal(await panel.locator('#trial-state').innerText(), '待定');
  assert.equal(await panel.locator('button:not([type="button"])').count(), 0);

  async function capture(file) {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth));
    if (process.env.CLINX_SCREENSHOTS) {
      await page.mouse.move(0, 0);
      await panel.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, file) });
    }
  }
  async function save(revision = false) {
    if (revision) await page.getByLabel('变更原因').fill('根据使用者的反馈重新确认规则');
    else assert.deepEqual(commands, []);
    await click(revision ? '保存新修订' : '保存工作');
    await button('开发交接说明').waitFor();
    assert.deepEqual(commands, revision ? ['open', 'revise'] : ['open']);
    const id = new URL(page.url()).hash.split('/').at(-1);
    const result = await api.result(id);
    assert.equal(result.accepted, false);
    assert.equal(result.passing, 0);
    assert.equal(result.action, result.work.goal.pendingRule ? 'resolve-rule' : 'deliver');
    assert.equal(result.work.rev, revision ? 2 : 1);
    assert.equal(result.work.goal.detail, goal);
    return result.work.goal;
  }
  async function handoff(name, copy = false) {
    if (copy)
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
    await click(name);
    // Closing the previous dialog keeps its fields mounted while the next request runs.
    const preview = page.getByRole('dialog').getByLabel('交接说明全文');
    await preview.waitFor();
    const text = await preview.inputValue();
    assert(await preview.evaluate((field) => field.readOnly));
    assert(text.includes(goal));
    if (copy) {
      await click('复制说明');
      await page.getByText(/已复制当前版本的交接说明/).waitFor();
      assert(
        await page.evaluate(
          async (value) => (await navigator.clipboard.readText()) === value,
          text,
        ),
      );
    } else await click('取消');
    await page.locator('dialog').waitFor({ state: 'hidden' });
    return text;
  }
  return { page, panel, click, save, capture, handoff };
}

test(
  'an explicit reservation rule survives handoff and reopens on its original path',
  live,
  async (t) => {
    const { page, panel, click, save, capture, handoff } = await start(
      t,
      '让同事能预约会议室，避免撞车，手机上也能取消',
      { width: 1440, height: 1024 },
    );
    const selected = panel.locator('.trial-decision strong');
    const checks = page.locator('form legend').filter({ hasText: /^已选规则/ });
    await page.getByText('编辑目标、检查和验证条件').click();
    const edited = page.getByLabel('应该出现什么结果').first();
    const expected = (await edited.inputValue()) + '。在手机上刷新后仍能查看取消记录。';
    await edited.fill(expected);
    await click('下一步 · 甲提交申请');
    await click('下一步 · 乙提交申请');
    const rows = panel.locator('.trial-result');
    const states = await rows.allTextContents();
    assert.match(states[0], /甲提交时已确认.*乙时段冲突/);
    assert.match(states[1], /甲待审，已留位.*乙时段冲突/);
    assert.match(states[2], /甲待审，未留位.*乙待审，未留位/);
    await capture('trial-options.png');
    await click('直达最后一步');
    assert.match(await rows.last().textContent(), /甲未获选.*乙已获批/);
    await panel.locator('#trial-back').press('Enter');
    assert.equal(await panel.locator('[aria-current="step"]').innerText(), '尝试批准乙的申请');
    await click('重置');
    assert.equal(await rows.count(), 0);
    assert.equal(await checks.count(), 0);

    await click('采用 · 提交即确认');
    assert.equal(await selected.innerText(), '已采用 · 提交即确认');
    await click('采用 · 待审先留位');
    assert.deepEqual(await checks.allTextContents(), Array(4).fill('已选规则 · 待审先留位'));
    await click('写自己的规则');
    const custom = {
      when: '甲从手机取消预约',
      expect: '甲看到<b>已取消</b>',
      protectWhen: '甲从手机取消预约',
      protectExpect: '原时段仍由甲使用',
    };
    for (const [key, value] of Object.entries(custom))
      await page.locator('#trial-' + key).fill(value);
    await click('采用我的规则');
    assert.match(await panel.locator('#trial-error').innerText(), /反例/);
    assert.equal(await selected.innerText(), '已采用 · 待审先留位');
    assert.equal(await checks.count(), 4);
    await page.locator('#trial-protectWhen').fill('乙尝试取消甲的预约');
    await click('采用我的规则');
    assert.deepEqual(await checks.allTextContents(), Array(2).fill('已选规则 · 自定规则'));
    assert((await page.locator('main form').innerText()).includes(custom.expect));
    await click('移除选择');
    assert.equal(await checks.count(), 0);
    assert.equal(await panel.locator('#trial-state').innerText(), '待定');
    await click('写自己的规则');
    assert.equal(await page.locator('#trial-expect').inputValue(), custom.expect);
    await click('取消后再申请');
    await click('直达最后一步');
    await click('采用 · 多人申请，择一确认');
    assert.equal(await edited.inputValue(), expected);
    const goal = await save();
    assert.equal(goal.decision.path, 'cancel');
    assert.equal(goal.decision.option, 'queue');
    assert.equal(goal.pendingRule, undefined);
    assert(goal.checks.some((c) => c.expect === expected));
    const ruleIds = goal.checks.filter((c) => c.id.startsWith('rule-')).map((c) => c.id);
    assert.deepEqual(ruleIds.sort(), [
      'rule-queue-cancel',
      'rule-queue-expiry',
      'rule-queue-race',
      'rule-queue-reverse',
    ]);
    const builder = await handoff('开发交接说明', true);
    assert.match(builder, /已采用的规则.*多人申请，择一确认/);
    assert.doesNotMatch(builder, /rule-instant-|rule-hold-|自定规则|<b>已取消/);
    assert(builder.includes(expected));
    for (const id of ruleIds) assert(builder.includes(id));

    await page.reload();
    await page.getByText('工作信息与更多操作', { exact: true }).click();
    const reviewer = await handoff('复验交接说明');
    assert.match(reviewer, /独立复验交接/);
    assert.match(reviewer, /rule-queue-cancel/);
    await click('修改目标');
    assert.equal(await selected.innerText(), '已采用 · 多人申请，择一确认');
    assert.equal(await panel.locator('[aria-pressed=true]').innerText(), '取消后再申请');
    assert.equal(await edited.inputValue(), expected);
    await click('采用 · 提交即确认');
    const revised = await save(true);
    assert.equal(revised.decision.option, 'instant');
    assert.equal(revised.decision.path, 'cancel');
    assert.equal(revised.checks.filter((c) => c.id.startsWith('rule-instant-')).length, 4);
    const fresh = await handoff('开发交接说明');
    assert.match(fresh, /目标 r2/);
    assert.match(fresh, /已采用的规则.*提交即确认/);
    assert.doesNotMatch(fresh, /rule-queue-|多人申请，择一确认/);
  },
);

test(
  'mobile filters distinguish a postponed decision from an out-of-scope question',
  live,
  async (t) => {
    const { page, panel, click, save, capture, handoff } = await start(
      t,
      '让同事能按区域筛选班次，翻页后仍然只看所选区域',
      { width: 390, height: 844 },
    );
    const question = await panel.locator('.trial-question').innerText();
    await click('下一步 · 改为西区，未点应用');
    await capture('trial-mobile.png');
    await click('直达最后一步');
    const rows = await panel.locator('.trial-result').allTextContents();
    assert.match(rows[0], /第 2 页显示 4 号/);
    assert.match(rows[1], /第 2 页显示 3 号/);
    await click('暂缓选择');
    assert(await panel.locator('#trial-body').isHidden());
    const goal = await save();
    assert.deepEqual(goal.pendingRule, { topic: 'filters', question });
    assert.equal(goal.decision, undefined);
    const pending = await handoff('开发交接说明');
    assert(pending.includes(question));
    assert.match(pending, /待决定/);
    assert.doesNotMatch(pending, /rule-(applied|live)-|已采用的规则/);

    await page.reload();
    await click('决定规则');
    await panel.getByRole('checkbox', { name: /这个问题与目标无关/ }).check();
    assert.equal(await panel.locator('#trial-state').innerText(), '已排除');
    const revised = await save(true);
    assert.equal(revised.pendingRule, undefined);
    assert.equal(revised.decision, undefined);
    assert.equal(await page.getByRole('button', { name: '决定规则' }).count(), 0);
    assert.deepEqual(revised.checks, goal.checks);
    const excluded = await handoff('开发交接说明');
    assert(!excluded.includes(question));
    assert.doesNotMatch(excluded, /待决定|已采用的规则/);
  },
);
