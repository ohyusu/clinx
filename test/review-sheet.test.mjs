import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { Workspace } from '../dist/task.js';
import { temp, goal, open, deliver, record, observe, content } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
test(
  'QA chooses each decision explicitly and restores only same-view reasons after reauthorization',
  { skip: executablePath ? false : 'Chromium required', timeout: 60000 },
  async (t) => {
    const db = new LocalDatabase(temp(t));
    t.after(() => db.close());
    const project = 'catalog';
    const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
    async function grant(actor, roles) {
      const { token } = await setMember(db, project, admin, actor, roles, 0);
      return { token, api: new Workspace(db, project, { mode: 'team', token }) };
    }
    const { api: dev } = await grant('builder', ['contributor']);
    const { api: qa, token } = await grant('qa', ['verifier', 'reviewer']);
    const start = await open(dev, {
      ...goal,
      title: '翻页保留已选城市',
      executor: 'builder',
      reviewer: 'qa',
      independent: true,
    });
    const delivered = await deliver(dev, start);
    await record(qa, delivered, [observe(content(), 'page'), observe(content(), 'query')]);
    const server = await serve({ db, project, team: true });
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
    page.setDefaultTimeout(6000);
    const writes = [],
      errors = [];
    page.on('request', (req) => {
      if (req.method() === 'POST') writes.push(req.postDataJSON());
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server.url + '#key=' + token + '&work=w');
    const dialog = page.getByRole('dialog');
    const items = dialog.locator('fieldset');
    const decision = items.first().locator('select');
    const reason = items.first().locator('textarea');
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const edit = () => click('逐项审阅');
    const save = () => click('暂存依据并关闭');
    const restore = () => click('恢复暂存依据');
    const submit = () => click('提交已选意见');
    const draft = '第二页的城市与首页一致';
    const withheld = '只留本机的另一项观察';
    await edit();
    assert.equal(await items.count(), 2);
    assert.equal(await decision.inputValue(), '');
    assert.equal(await dialog.locator('input[type=checkbox]').count(), 0);
    await submit();
    await dialog.getByText('请明确选择至少一项意见。').waitFor();
    await decision.selectOption('accept');
    await submit();
    assert.ok(await reason.evaluate((el) => el.validity.valueMissing));
    await reason.fill(draft);
    await items.last().locator('textarea').fill(withheld);
    await save();
    await edit();
    assert.equal(await reason.inputValue(), '');
    // A slow authorization check must not overwrite edits made while it was in flight.
    const gate = Promise.withResolvers();
    await page.route(
      '**/api/works/w/result',
      async (route) => {
        await gate.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const sent = page.waitForRequest((req) => req.url().endsWith('/w/result'));
    await restore();
    await sent;
    await reason.fill('核对中另写的依据');
    gate.resolve();
    await dialog.getByText(/已保留核对期间的输入/).waitFor();
    assert.equal(await reason.inputValue(), '核对中另写的依据');
    await reason.fill('');
    await restore();
    await dialog.getByText(/已恢复依据/).waitFor();
    assert.equal(await reason.inputValue(), draft);
    assert.equal(await decision.inputValue(), '');
    assert.ok(await decision.evaluate((el) => el === document.activeElement));
    await decision.press('Tab');
    assert.ok(await reason.evaluate((el) => el === document.activeElement));
    await decision.selectOption('accept');
    await dialog.getByText(/本次提交 1 \/ 2 项/).waitFor();
    assert.equal(await decision.inputValue(), 'accept');
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.CLINX_SCREENSHOTS)
      await dialog.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'review-360.png') });
    const saved = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
    assert.ok(!saved.includes(draft) && !saved.includes(withheld));
    assert.deepEqual(writes, []);
    await submit();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].opinions.length, 1);
    assert.equal(writes[0].opinions[0].reason, draft);
    assert.equal(writes[0].opinions[0].stance, 'accept');
    assert.ok(!JSON.stringify(writes).includes(withheld));
    assert.equal((await qa.result('w')).accepted, false);

    await edit();
    await reason.fill(draft);
    await save();
    await edit();
    await click('丢弃暂存');
    await click('取消');
    await edit();
    assert.equal(await button('恢复暂存依据').count(), 0);
    await reason.fill(draft);
    await save();
    await page.reload();
    await edit();
    assert.equal(await button('恢复暂存依据').count(), 0);

    await reason.fill(draft);
    await save();
    await edit();
    await record(qa, (await qa.result('w')).work, [observe(content(), 'query')]);
    await restore();
    await dialog.getByText(/暂存已失效/).waitFor();
    assert.equal(await reason.inputValue(), '');
    assert.ok(await button('提交已选意见').isDisabled());
    await page.reload();
    await edit();
    await reason.fill(draft);
    await save();
    await edit();
    await setMember(db, project, admin, 'qa', [], 1);
    await restore();
    await page.getByRole('heading', { name: '连接工作区' }).waitFor();
    assert.equal(writes.length, 1);
    assert.deepEqual(errors, []);
  },
);
