import { chromium } from 'playwright-core';
import { SkillLibrary } from '../dist/skills/service.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Workspace } from '../dist/task.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { initPersonal, initTeam, setMember } from '../dist/storage/access.js';
import { serve } from '../dist/server.js';
import { content } from '../test/helpers.mjs';
import { journey, qualify, query } from '../test/regression-journey.mjs';
import { TeamClient } from '../dist/remote.js';
import { feedbackBrowser } from './feedback-browser.mjs';
import { receiptBrowser } from './receipt-browser.mjs';
import { briefBrowser } from './brief-browser.mjs';
import { deliveryBrowser } from './delivery-browser.mjs';
import { artifactBrowser } from './artifact-browser.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'clinx-journeys-'));
const db = new LocalDatabase(tmp);
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CLINX_BROWSER_EXECUTABLE
    ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
    : {}),
});
const errors = [],
  servers = [];
async function makePage(width, url, options = {}) {
  const page = await browser.newPage({ viewport: { width, height: 860 }, ...options });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text());
  });
  page.on('response', async (r) => {
    if (r.status() >= 400)
      errors.push([r.status(), new URL(r.url()).pathname, await r.text().catch(() => '')]);
  });
  await page.goto(url);
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function start(page, team = false) {
  await page.getByLabel('你希望用户能做什么？').fill('改正出发地名称中的错别字');
  await button(page, '查看建议').click();
  await page.getByRole('heading', { name: '确认工作目标' }).waitFor();
  assert.equal(await button(page, '加入项目验证项').count(), 0);
  if (team) {
    await page.getByLabel('审阅者，留空由团队认领').fill('qa');
    await page.getByLabel('执行什么操作').first().fill('切换出发地为北站并打开第一条班次');
    await page.getByLabel('应该出现什么结果').first().fill('列表与班次详情均显示北站');
  }
  await button(page, '保存工作').click();
  await page.getByText('等待第一份成果').waitFor();
  assert.equal(await button(page, '核对本机交付').count(), 0);
}
async function submitVersion(page, label) {
  const file = join(tmp, label + '.json');
  writeFileSync(file, JSON.stringify(content(label)));
  await button(page, label === 'first' ? '交付成果' : '交付新版本').click();
  await page.locator('[type=file]').setInputFiles(file);
  await page
    .locator('dialog pre')
    .last()
    .getByText(label, { exact: false })
    .or(page.locator('dialog pre').last().filter({ hasText: label }))
    .first()
    .waitFor();
  await button(page, '交付本版').click();
  await page.getByRole('heading', { name: label, exact: true }).waitFor();
}
async function checkAll(page) {
  const n = await button(page, '记录体验').count();
  assert.ok(n >= 1);
  for (let i = 0; i < n; i++) {
    await button(page, '记录体验').nth(i).click();
    await page.getByLabel('实际看到了什么？').fill('已核对第 ' + (i + 1) + ' 项');
    await page.getByLabel('在哪里体验的？').fill('班次列表页面');
    await page.getByLabel('本项结果').selectOption('pass');
    await button(page, '保存体验记录').click();
    await page
      .getByText('已核对第 ' + (i + 1) + ' 项', { exact: true })
      .first()
      .waitFor();
  }
}
async function approve(page) {
  await button(page, '逐项审阅').click();
  const decisions = page.locator('dialog fieldset select');
  assert.ok((await decisions.count()) > 0);
  for (let i = 0; i < (await decisions.count()); i++) {
    assert.equal(await decisions.nth(i).inputValue(), '');
    await decisions.nth(i).selectOption('accept');
    await page.locator('dialog textarea').nth(i).fill('使用独立验收数据确认');
  }
  await button(page, '提交已选意见').click();
  await page.getByText('本版已按当前目标接受').waitFor();
}
// Both clocks cross the same boundary without changing the fixture's stored data.
async function evidenceExpiry(service, work) {
  let now = Date.now();
  const workspace = new Workspace(db, 'local', { mode: 'personal' }, () => now);
  const accepted = await workspace.result(work);
  assert(accepted.accepted);
  const times = accepted.cells.flatMap((c) =>
    c.facts.map((f) => f.observedAt + accepted.work.goal.freshnessSeconds * 1000),
  );
  const deadline = Math.min(...times);
  assert(Number.isFinite(deadline));
  now = deadline - 5000;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  const writes = [];
  page.on('request', (req) => {
    if (req.method() === 'POST') writes.push(req.url());
  });
  const label = page.getByText('本版已按当前目标接受', { exact: true });
  const visible = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  let hold,
    unreachable = false;
  await page.route('**/api/works/' + work + '/result', async (route) => {
    if (unreachable) return route.abort('failed');
    const result = await workspace.result(work);
    if (hold) await hold;
    await route.fulfill({ json: result });
  });
  await page.clock.install({ time: new Date(deadline - 10000) });
  await page.clock.pauseAt(new Date(now));
  await page.goto(service.url);
  await page.getByRole('heading', { name: '近期工作' }).waitFor();
  const open = () => page.evaluate((id) => (location.hash = 'work/' + id), work);
  await open();
  await label.waitFor();
  await button(page, '反馈问题').first().click();
  const draft = page.getByLabel('重现步骤、预期和实际差异');
  await draft.fill('保留这条尚未提交的反馈');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  assert(!(await label.isVisible()));
  await button(page, '提交反馈').click();
  assert.equal(await draft.inputValue(), '保留这条尚未提交的反馈');
  assert.deepEqual(writes, []);
  unreachable = true;
  await visible();
  await page
    .locator('dialog')
    .getByText(/暂时无法核对当前证据/)
    .waitFor();
  assert(!(await label.isVisible()));
  assert.equal(await draft.inputValue(), '保留这条尚未提交的反馈');
  unreachable = false;
  await button(page.locator('dialog'), '重新核对证据').click();
  await label.waitFor();
  now = Math.max(...times) + 1;
  await page.clock.fastForward(5001);
  await page
    .locator('dialog')
    .getByText(/工作或证据已变化/)
    .waitFor();
  assert(!(await label.isVisible()));
  assert.equal(await draft.inputValue(), '保留这条尚未提交的反馈');
  await button(page, '取消').click();
  await page.getByText('还有待验证的事项').waitFor();
  assert(!(await label.isVisible()));
  // A slow foreground check must not navigate back from a later page.
  now = deadline - 5000;
  await page.clock.setSystemTime(new Date(now));
  await button(page, '刷新').click();
  await label.waitFor();
  const gate = Promise.withResolvers();
  now = Math.max(...times) + 1;
  hold = gate.promise;
  const received = page.waitForResponse((r) => r.url().endsWith('/result'));
  const checking = page.waitForRequest((q) => q.url().endsWith('/result'));
  await visible();
  await checking;
  await page.getByRole('link', { name: '工程与能力' }).click();
  await page.getByLabel('输入工作内容，检查适用能力').fill('保留新路由');
  gate.resolve();
  await (await received).finished();
  assert.equal(await page.getByLabel('输入工作内容，检查适用能力').inputValue(), '保留新路由');
  await page.close();
  console.log('Evidence expiry, draft retention, offline review and late response checks passed');
}
async function layout(page) {
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'Unexpected horizontal overflow',
  );
  const view = page.viewportSize();
  if (process.env.CLINX_SCREENSHOTS)
    await page.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, 'clinx-' + view.width + '.png'),
    });
}
try {
  await initPersonal(db, 'local');
  const s = await serve({
    db,
    project: 'local',
    team: false,
    roots: [],
    library: join(tmp, 'skills'),
  });
  servers.push(s);
  for (const width of [1366, 390]) {
    const page = await makePage(width, s.url);
    await start(page);
    await page.getByText('为本次工作选择能力').click();
    await page.locator('label').filter({ hasText: 'clinx-delivery' }).first().click();
    await button(page, '预览选择').click();
    await button(page, '锁定这些版本').click();
    await page.getByText('本轮使用的能力').waitFor();
    const section = page
      .locator('details')
      .filter({ has: page.getByText('本轮使用的能力', { exact: true }) })
      .first();
    await section.getByText('宿主是否读取仍未知').waitFor();
    const task = await section.locator('pre').first().textContent();
    const lib = new SkillLibrary(join(tmp, 'skills'));
    try {
      const item = lib.inspect(task).selected[0];
      const reading = {
        name: item.name,
        digest: item.digest,
        kind: 'read',
        host: 'private-station',
        evidence: 'case-private',
      };
      lib.observe(task, reading);
      const response = page.waitForResponse((r) => r.url().endsWith('/library/current'));
      await button(section, '刷新能力记录').click();
      const body = await (await response).text();
      assert(!body.includes('private-station') && !body.includes('case-private'));
      await section.getByText(/自报读取 1 次/).waitFor();
      await section.getByText('宿主是否读取仍未知').waitFor();
      lib.observe(task, { ...reading, evidence: 'adapter-sample' }, 'adapter');
      lib.stopObserving(task);
      await button(section, '刷新能力记录').click();
      await section.getByText('适配器观察到 1 次读取').waitFor();
      await section.getByText(/本轮已停止接收/).waitFor();
      await section.getByText(/增益未评测/).waitFor();
      await section.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.CLINX_SCREENSHOTS)
        await section.screenshot({
          path: join(process.env.CLINX_SCREENSHOTS, 'skill-activity-' + width + '.png'),
        });
      const deletion = lib.forgetObservations(task, 'all');
      lib.forgetObservations(task, 'all', deletion.previewDigest);
      await button(section, '刷新能力记录').click();
      await section.getByText(/自报读取 0 次/).waitFor();
      await section.getByText('宿主是否读取仍未知').waitFor();
      console.log(
        width + 'px Skill reports, adapter observation, stop, removal and activity privacy passed.',
      );
    } finally {
      lib.close();
    }
    await submitVersion(page, 'first');
    await checkAll(page);
    await approve(page);
    const permalink = await page.getByRole('link', { name: '本版固定链接' }).getAttribute('href');
    assert.ok(permalink.startsWith('#version/local/') && !permalink.includes('key='));
    await page.goto(s.origin + '/' + permalink);
    await page.getByText('本版已按当前目标接受').waitFor();
    await button(page, '反馈问题').first().click();
    await page.getByLabel('重现步骤、预期和实际差异').fill('选择第二个地区后仍显示旧名称');
    await button(page, '提交反馈').click();
    await page.getByText('等待复验原反馈').waitFor();
    assert.equal(await button(page, '确认已解决').count(), 0);
    await submitVersion(page, 'second');
    await checkAll(page);
    await button(page, '确认已解决').click();
    await page.getByLabel('理由与依据').fill('换地区后更新正确');
    await button(page, '关闭本条反馈').click();
    await page.getByText('已复验', { exact: true }).waitFor();
    await approve(page);
    await layout(page);
    if (width === 390) await evidenceExpiry(s, new URL(page.url()).hash.split('/')[1]);
    await button(page, '读取变更记录').click();
    await page.locator('summary').filter({ hasText: 'feedback' }).waitFor();
    await page.reload();
    await page.getByText('本版已按当前目标接受').waitFor();
    await page.goto(s.origin + '/' + permalink);
    await page.getByText('旧版链接 · 只读').waitFor();
    await page.getByText('当前版本　second', { exact: true }).waitFor();
    assert.equal(await button(page, '逐项审阅').count(), 0);
    assert.equal(await button(page, '交付新版本').count(), 0);
    await page.getByRole('link', { name: '工程与能力' }).click();
    await page.getByLabel('输入工作内容，检查适用能力').fill('修复页面回归');
    await button(page, '查找').click();
    await page.getByText(/符合条件 [1-9]/).waitFor();
    await page.close();
    console.log('Personal delivery, feedback and independent navigation passed at width ' + width);
  }
  await receiptBrowser({ browser, db, url: s.url, button });
  const project = 'shared';
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const { token: writer } = await setMember(db, project, admin, 'builder', ['contributor'], 0);
  const { token: reader } = await setMember(db, project, admin, 'qa', ['reviewer'], 0);
  const team = await serve({ db, project, team: true });
  servers.push(team);
  const author = await makePage(1024, team.url + '#key=' + writer);
  await start(author, true);
  await submitVersion(author, 'first');
  assert.equal(await button(author, '逐项审阅').count(), 0);
  const reviewer = await makePage(768, team.url + '#key=' + reader);
  await reviewer.getByRole('link', { name: '分配给我审阅' }).click();
  await reviewer.locator('a.entry').first().click();
  await reviewer.getByText('还有待验证的事项').waitFor();
  await checkAll(reviewer);
  await approve(reviewer);
  await layout(reviewer);
  await button(author, '刷新').click();
  await author.getByText('本版已按当前目标接受').waitFor();
  await reviewer.getByText('工作信息与更多操作').click();
  await button(reviewer, '交接审阅').click();
  await reviewer.getByLabel('交接说明').fill('下一班复验');
  await button(reviewer, '确认交接').click();
  await reviewer.getByText('等待认领审阅').waitFor();
  await button(reviewer, '认领审阅').click();
  await reviewer.getByText('已具备审阅条件，等待你的决定').waitFor();
  await approve(reviewer);
  await feedbackBrowser({
    author,
    reviewer,
    button,
    submitVersion,
    approve,
    client: new TeamClient(team.origin, project, reader),
  });
  const until = Date.now() + 60000;
  const guest = await setMember(db, project, admin, 'guest', ['reader'], 0, undefined, until);
  const temporary = await makePage(768, team.url + '#key=' + guest.token);
  await temporary
    .locator('#project')
    .getByText(/项目授权至/)
    .or(temporary.locator('#project').filter({ hasText: /项目授权至/ }))
    .first()
    .waitFor();
  await temporary.locator('a.entry').first().waitFor();
  await temporary.clock.install({ time: new Date(until + 1) });
  await temporary.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await temporary.getByRole('heading', { name: '连接工作区' }).waitFor();
  assert.equal(await temporary.locator('a.entry').count(), 0);
  assert.equal(await temporary.evaluate(() => sessionStorage.getItem('access')), null);
  await temporary.close();
  console.log('Grant expiry clears the team view and the tab credential on foreground.');
  console.log(
    'Two authorized test identities completed the same work in separate browser contexts.',
  );
  const learning = await journey(db, (close) => servers.push({ close }));
  const { team: workspace, author: maintainer, other: adopter, proposed } = learning;
  const proposer = await makePage(390, workspace.url + '#key=' + maintainer.token);
  await proposer.locator('a.entry').first().click();
  proposed.expires = Math.floor(proposed.expires / 60000) * 60000;
  const expiry = await proposer.evaluate(
    (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16),
    proposed.expires,
  );
  const { proposal, hash } = await qualify(learning, async (expected) => {
    await button(proposer, '准备回归建议').click();
    const dialog = proposer.locator('dialog[open]');
    const r = proposed.regression;
    const values = {
      建议标识: proposed.id,
      资源标识: proposed.resource,
      来源工程组: proposed.originCluster,
      '有效期至（本地时间）': expiry,
      建议理由: proposed.reason,
      适用词: r.terms.join('，'),
      排除词: r.exclude.join(','),
      执行什么操作: r.when,
      应该出现什么结果: r.expect,
      原资源版本: proposed.original,
      新资源版本: proposed.revision,
      保护样例: proposed.protection,
      无关样例: proposed.irrelevant,
    };
    for (const [name, value] of Object.entries(values))
      await dialog.getByLabel(name, { exact: true }).fill(value);
    await dialog.getByLabel('观察位置').selectOption(r.subject);
    await button(proposer, '预览回归建议').click();
    await button(proposer, '确认提交建议').waitFor();
    assert.deepEqual(JSON.parse(await dialog.locator('pre').textContent()), expected);
    assert.equal(await dialog.getByText(/Internal note/).count(), 0);
    assert.ok(
      await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
      'Regression preview overflows phone screen',
    );
    await button(proposer, '返回修改').click();
    assert.equal(await dialog.getByLabel('建议标识').inputValue(), proposed.id);
    await button(proposer, '预览回归建议').click();
    const response = proposer.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/evaluate/propose',
    );
    await button(proposer, '确认提交建议').click();
    await proposer.getByText('已提交回归建议').waitFor();
    return (await response).json();
  });
  await proposer.close();
  const recipient = await makePage(390, workspace.url + '#key=' + adopter.token);
  await recipient.getByLabel('你希望用户能做什么？').fill(query);
  await button(recipient, '查看建议').click();
  // A team regression and a product decision are separate choices.
  await recipient.locator('#trial-last').click();
  await recipient.locator('[data-trial-option="applied"]').click();
  await button(recipient, '加入验收例子').waitFor();
  assert.equal(await button(recipient, '移除回归检查').count(), 0);
  assert.ok(await recipient.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.CLINX_SCREENSHOTS) {
    await recipient.getByRole('heading', { name: '团队回归建议' }).scrollIntoViewIfNeeded();
    await recipient.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, 'clinx-regression-390.png'),
    });
  }
  for (let i = 0; i < 2; i++) {
    await button(recipient, '加入验收例子').click();
    await button(recipient, '确认加入').click();
    await button(recipient, '移除回归检查').waitFor();
    if (!i) await button(recipient, '移除回归检查').click();
  }
  await button(recipient, '保存工作').click();
  await recipient.getByText('等待第一份成果').waitFor();
  const active = await adopter.client.result(new URL(recipient.url()).hash.split('/').at(-1));
  assert.equal(active.work.goal.decision.option, 'applied');
  assert.equal(active.work.goal.pendingRule, undefined);
  assert(active.work.goal.checks.some((c) => c.id === 'rule-applied-page'));
  assert.equal(active.work.goal.checks.filter((c) => c.regression).length, 1);
  assert.equal(active.work.goal.checks.at(-1).regression.revision, proposal.revision);
  assert.equal(active.accepted, false);
  assert.equal(active.ready, false);
  console.log(
    'New candidate retest, explicit proposal, simulated holdout and selective adoption by a different browser identity passed at 390px.',
  );
  await recipient.close();
  // An approval can disappear after preview. Treat the one conflict as an
  // expected response and verify no command or input was silently lost.
  const stale = await browser.newPage({ viewport: { width: 768, height: 860 } });
  stale.on('pageerror', (e) => errors.push(e.message));
  await stale.goto(workspace.url + '#key=' + adopter.token);
  await stale.getByLabel('你希望用户能做什么？').fill(query);
  await button(stale, '查看建议').click();
  await stale.locator('#trial-last').click();
  await stale.locator('[data-trial-option="live"]').click();
  await button(stale, '加入验收例子').click();
  await button(stale, '确认加入').click();
  await button(stale, '移除回归检查').waitFor();
  await stale.getByLabel('工作名称').fill('Preserve this edited title');
  await learning.judge.call('withdraw', {
    id: proposal.id,
    proposal: hash,
    reason: 'Stop recommending this version',
  });
  const conflict = stale.waitForResponse((r) => new URL(r.url()).pathname === '/api/commands');
  await button(stale, '保存工作').click();
  assert.equal((await conflict).status(), 409);
  await stale
    .getByText(/回归建议已失效或不再适用/)
    .first()
    .waitFor();
  assert.equal(await stale.getByLabel('工作名称').inputValue(), 'Preserve this edited title');
  assert.equal((await adopter.client.list({ filter: 'all', after: '' })).items.length, 2);
  await button(stale, '移除回归检查').click();
  await button(stale, '重新匹配建议').click();
  await stale.getByText('本次未找到适用的建议。').waitFor();
  await button(stale, '保存工作').click();
  await stale.getByText('等待第一份成果').waitFor();
  const retained = await adopter.client.result(new URL(stale.url()).hash.split('/').at(-1));
  assert.equal(retained.work.goal.decision.option, 'live');
  assert(retained.work.goal.checks.some((c) => c.id === 'rule-live-page'));
  assert(!retained.work.goal.checks.some((c) => c.regression));
  assert.equal((await adopter.client.list({ filter: 'all', after: '' })).items.length, 3);
  console.log(
    'Withdrawn recommendation rejected at save. Draft stayed editable, removal and fresh submission passed.',
  );
  await stale.close();
  await briefBrowser({ makePage, button, url: team.url + '#key=' + writer });
  await deliveryBrowser({ tmp, makePage, button });
  await artifactBrowser({ db, tmp, makePage, button, start });
  assert.deepEqual(errors, []);
} catch (e) {
  for (const ctx of browser.contexts())
    for (const p of ctx.pages())
      console.error((await p.locator('body').innerText()).slice(0, 1600), errors);
  throw e;
} finally {
  await browser.close();
  for (const server of servers) await server.close();
  await db.close();
  rmSync(tmp, { recursive: true, force: true });
}
