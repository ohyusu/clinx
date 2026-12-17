import { test } from 'node:test';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { personal, temp } from './helpers.mjs';
import { serve } from '../dist/server.js';
import { assess } from '../dist/inspect.js';
import { sessionNote } from '../dist/session.js';
import { captureBuild } from '../dist/evidence.js';
import { packageReturn, returnKey } from '../dist/return.js';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const goal = '把首页标题从「路线」改成「班次」，页脚「服务中心」保持不变';
test('session notes preserve scope and withhold private text without executing a project script', async (t) => {
  const dir = temp(t);
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'check', scripts: { test: 'touch unwanted' } }),
  );
  const note = async (goal) => sessionNote(await assess({ goal, roots: [dir] }));
  const read = await note('只读调查筛选后翻页丢失原条件的原因，请勿修改代码。');
  assert.match(read.text, /仅作只读调查/);
  assert.match(read.text, /第三条/);
  assert.doesNotMatch(read.text, /交付|授权修改/);
  assert.equal(read.saved, false);
  assert.throws(() => sessionNote({ brief: {} }), { code: 'SESSION_BRIEF' });
  assert.match((await note('允许同事预约会议室')).text, /规则尚未选定/);
  assert.doesNotMatch((await note('只读调查 token=private-sample')).text, /private-sample/);
  assert(!existsSync(join(dir, 'unwanted')));
});

test(
  'start in the same session, keep edits, and check a returned build before a single explicit write',
  { skip: executablePath ? false : 'Chromium required' },
  async (t) => {
    const { database: db, api } = await personal(t);
    const dir = temp(t);
    const file = join(dir, 'index.html');
    const pageHtml = (title) =>
      '<meta charset="utf-8"><h1>' + title + '</h1><footer>服务中心</footer>';
    writeFileSync(file, pageHtml('路线'));
    writeFileSync(join(dir, 'settings.json'), '{}');
    const server = await serve({ db, project: 'local', team: false, roots: [dir] });
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 860 } });
    const writes = [],
      errors = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      if (r.method() === 'POST' && !r.url().endsWith('/assess')) writes.push(r.postDataJSON());
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const open = () => page.getByText('编辑目标、检查和验证条件').click();
    const checkWidth = async () =>
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goto(server.url);
    await page.getByLabel('你希望用户能做什么？').fill(goal);
    await click('查看建议');
    await button('在当前会话继续').waitFor();
    assert(await page.getByLabel('执行什么操作').first().isHidden());
    await checkWidth();
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
    await click('在当前会话继续');
    const note = page.getByRole('dialog').getByLabel('交接说明全文');
    await note.waitFor();
    const initial = await note.inputValue();
    assert(
      initial.includes('index.html') && initial.includes('班次') && initial.includes('服务中心'),
    );
    await click('复制说明');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), initial);
    assert.equal((await api.list()).items.length, 0);
    await click('返回修改原话');
    assert.equal(await page.getByLabel('你希望用户能做什么？').inputValue(), goal);
    await click('查看建议');
    await open();
    const changed = '首页最上方应准确显示「班次」';
    await page.getByLabel('应该出现什么结果').first().fill(changed);
    await open();
    await page.getByText(changed, { exact: true }).waitFor();
    assert.equal(await button('在当前会话继续').count(), 0);
    assert.deepEqual(writes, []);
    await click('保存工作');
    await click('开发交接说明');
    await note.waitFor();
    const key = /--return-to ([a-f0-9]{64})/.exec(await note.inputValue())?.[1];
    await click('取消');
    const id = writes[0].work;
    const { work } = await api.result(id);
    assert.equal(work.goal.checks[0].expect, changed);
    assert.equal(key, returnKey(work));
    // Simulate a producer with a real file. Check the user entry independently before capture.
    writeFileSync(file, pageHtml('班次'));
    const site = await browser.newPage();
    await site.goto(new URL('file://' + file).href);
    assert.equal(await site.locator('h1').innerText(), '班次');
    assert.equal(await site.locator('footer').innerText(), '服务中心');
    const content = await captureBuild(dir, {
      label: '班次页面',
      summary: '更改标题并保留页脚',
      configuration: 'settings.json',
      components: [
        { id: 'web', source: ['index.html'], recipe: 'settings.json', artifact: 'index.html' },
      ],
    });
    const packet = packageReturn(key, content);
    await click('交付成果');
    const set = (data) =>
      page
        .locator('dialog input[type=file]')
        .setInputFiles({
          name: 'result.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(data)),
        });
    await set(packageReturn('1'.repeat(64), content));
    await page.getByText(/文件属于其他工作/).waitFor();
    assert(await button('交付本版').isDisabled());
    await set({ ...packet, content: { ...content, label: 'altered' } });
    await page.getByText(/成果摘要不一致/).waitFor();
    assert(await button('交付本版').isDisabled());
    await set(packet);
    await page.getByText(/与当前打开的工作一致/).waitFor();
    await checkWidth();
    assert.equal(writes.length, 1);
    await click('交付本版');
    await button('复验交接说明').waitFor();
    assert.deepEqual(
      writes.map((c) => c.type),
      ['open', 'deliver'],
    );
    assert.deepEqual(writes[1].returnRef, { key, digest: packet.digest });
    const live = await api.result(id);
    assert.equal(live.accepted, false);
    assert.equal(live.passing, 0);
    assert.equal(live.content.label, content.label);
    assert.deepEqual(errors, []);
  },
);
