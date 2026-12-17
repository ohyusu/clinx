import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { TeamClient } from '../dist/remote.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { goal, open, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const diff =
  '--- a/src/city.js\n+++ b/src/city.js\n@@ -1 +1 @@\n-next(page);\n+next(page, city);\n' +
  '--- a/src/filter.js\n+++ b/src/filter.js\n@@ -1 +1 @@\n-pick();\n+pick(city);\n';
const first = 'next(page);\n// PRIVATE_BUILDER\n';
const second = 'pick();\n';
const drift = 'next(page);\n// PRIVATE_READER\n';
const file = (value) => ({
  name: 'PRIVATE_FILE.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from(value),
});
const click = (node, name) => node.getByRole('button', { name, exact: true }).click();
const paths = ['src/city.js', 'src/filter.js'];
const select = (panel, i, contents) => panel.getByLabel(paths[i]).setInputFiles(file(contents));
const width = async (page) =>
  assert(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('dialog[open],.brief-panel')].every(
          (el) => el.scrollWidth <= el.clientWidth,
        ),
    ),
  );
const shot = async (locator, name) => {
  if (process.env.CLINX_SCREENSHOTS)
    await locator.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, 'patch-' + name + '.png'),
    });
};

test(
  'team patch fingerprints are opt-in, tracked per file and compared locally against the live reply',
  { skip: executablePath ? false : 'Chromium required', timeout: 60000 },
  async (t) => {
    const db = new LocalDatabase(temp(t));
    t.after(() => db.close());
    const project = 'catalog';
    const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
    const server = await serve({ db, project, team: true });
    t.after(() => server.close());
    const { token } = await setMember(db, project, admin, 'builder', ['contributor'], 0);
    await setMember(db, project, admin, 'qa', ['reviewer'], 0);
    const api = new TeamClient(server.origin, project, token);
    await open(api, {
      ...goal,
      title: '翻页时保留城市选择',
      detail: '只交回补丁，不改动文件。',
      finish: 'change',
      result: 'patch',
      executor: 'builder',
      reviewer: 'qa',
      independent: true,
      restrictions: [],
    });
    const guest = await setMember(db, project, admin, 'visitor', ['reader'], 0, {
      work: 'w',
      expiresAt: Date.now() + 120000,
    });
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const errors = [],
      requests = [],
      commands = [];
    async function visit(key) {
      const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
      page.setDefaultTimeout(6000);
      // Keep test output off the host clipboard.
      await page.addInitScript(() => {
        window.copied = [];
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (text) => window.copied.push(text) },
        });
      });
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (r) => {
        requests.push(r.url(), r.postData());
        if (r.method() !== 'GET') commands.push(r.postDataJSON());
      });
      await page.goto(server.url + '#key=' + key + '&work=w');
      return page;
    }
    const page = await visit(token);
    const dialog = page.getByRole('dialog');
    await click(page, '交回补丁');
    for (const [label, value] of Object.entries({
      补丁说明: '把当前城市传入翻页和筛选逻辑',
      补丁基线: '上一版查询页',
      统一差异文本: diff,
      需要保留的行为: '保留页码',
      未验证项: '未运行代码',
    }))
      await dialog.getByLabel(label).fill(value);
    await dialog.getByText('附上原文件指纹（可选）').click();
    const bind = () => click(dialog, '核对并附上指纹');
    await select(dialog, 0, first);
    await bind();
    await dialog.getByText(/仍缺少文件/).waitFor();
    await click(dialog, '核对答复');
    await dialog.getByText(/请先核对全部原文件/).waitFor();
    await select(dialog, 1, 'wrong\n');
    await bind();
    await dialog.getByText('原文片段不符 · 第 1 行').waitFor();
    await select(dialog, 1, second);
    await bind();
    await dialog.getByText(hash(first)).waitFor();
    await dialog.getByLabel('补丁基线').fill('查询页的两个脚本');
    assert.equal(await dialog.getByText(hash(first)).count(), 0);
    // Replacing a patch while a File read is pending must invalidate that whole comparison.
    await select(dialog, 0, first);
    await select(dialog, 1, second);
    await dialog.getByLabel(paths[0]).evaluate((input) => {
      const source = input.files[0];
      const read = source.arrayBuffer.bind(source);
      source.arrayBuffer = () =>
        new Promise((resolve) => {
          window.finishRead = () => resolve(read());
        });
    });
    await bind();
    await page.waitForFunction(() => !!window.finishRead);
    const editor = dialog.getByLabel('统一差异文本');
    await editor.fill(diff.replaceAll('city.js', 'search.js'));
    await page.evaluate(() => window.finishRead());
    await dialog.locator('button:enabled').filter({ hasText: '核对并附上指纹' }).waitFor();
    await dialog.getByLabel('src/search.js').waitFor();
    assert.equal(await dialog.getByText(hash(first)).count(), 0);
    await editor.fill(diff);
    const attach = async () => {
      await select(dialog, 0, first);
      await select(dialog, 1, second);
      await bind();
      await dialog.getByText(hash(first)).waitFor();
      await click(dialog, '核对答复');
      await dialog.getByText(/整文件指纹将随答复共享/).waitFor();
      await dialog.getByText(hash(second)).waitFor();
      assert.equal(await dialog.getByLabel('只读差异文本').textContent(), diff);
      await width(page);
    };
    await attach();
    await click(dialog, '返回编辑');
    await click(dialog, '核对答复');
    assert.equal(await dialog.getByText(hash(first)).count(), 0);
    await click(dialog, '返回编辑');
    await attach();
    await shot(dialog, 'preview-375');
    await dialog.getByRole('button', { name: '确认交回' }).scrollIntoViewIfNeeded();
    await shot(dialog, 'fingerprints-375');
    assert.equal(commands.length, 0);
    await click(dialog, '确认交回');
    await click(page, '更新答复');
    await dialog.getByText(/上次的原文件指纹不会沿用/).waitFor();
    await dialog.getByText('附上原文件指纹（可选）').click();
    await select(dialog, 0, first);
    await click(dialog, '取消');
    await page.locator('dialog input[type=file]').first().waitFor({ state: 'detached' });
    await click(page, '更新答复');
    await click(dialog, '核对答复');
    assert.equal(await dialog.getByText(hash(first)).count(), 0);
    const current = await api.result('w');
    assert.equal(current.accepted, false);
    assert.deepEqual(current.answer.bases, [
      { path: paths[0], sha256: hash(first) },
      { path: paths[1], sha256: hash(second) },
    ]);
    assert.equal(commands.length, 1);
    const reader = await visit(guest.token);
    const summary = reader.getByText('在本机核对补丁基线', { exact: true });
    await reader.getByText(/原文件指纹 · SHA-256/).click();
    await reader.getByText(hash(first)).waitFor();
    await summary.click();
    const review = reader.locator('details').filter({ has: summary }).last();
    const check = () => click(review, '核对本机文件');
    const copy = () => click(review, '复制返修说明');
    await select(review, 0, Buffer.alloc(2 * 1024 ** 2 + 1));
    await check();
    await review.getByText(/文件过大，未读取/).waitFor();
    await select(review, 0, Buffer.from([0xff]));
    await select(review, 1, second);
    await check();
    await review.getByText(/无法完成核对/).waitFor();
    await select(review, 0, first);
    await check();
    await review.getByText(/所选文件均匹配.*原需求和保护项/).waitFor();
    await click(review, '清除选择');
    assert.equal(await review.getByText(/所选文件均匹配/).count(), 0);
    await select(review, 0, drift);
    await check();
    await review.getByText(/仍缺少文件/).waitFor();
    assert.equal(await review.getByText('复制返修说明').count(), 0);
    await select(review, 1, second);
    await check();
    await review.getByText(/片段外变化是否影响补丁/).waitFor();
    await copy();
    await review.getByText(/已复制返修说明/).waitFor();
    const notes = () => reader.evaluate(() => window.copied);
    const [change] = await notes();
    assert.match(change, /仅在有影响时更新差异/);
    assert.doesNotMatch(change, /修订差异/);
    await select(review, 1, 'wrong\n');
    assert.equal(await review.getByText('复制返修说明').count(), 0);
    await check();
    await review.getByText(/原文片段相符，整文件指纹不同/).waitFor();
    await review.getByText(/原文片段不符/).waitFor();
    await width(reader);
    await shot(review, 'compare-375');
    await reader.setViewportSize({ width: 1200, height: 870 });
    await width(reader);
    await shot(review, 'compare-1200');
    await copy();
    await review.getByText(/已复制返修说明/).waitFor();
    const [, message] = await notes();
    assert.match(message, /复核对应行/);
    assert.match(message, /项目 catalog · 工作 w · 目标 r1 · 答复 #2/);
    assert.ok(message.includes(current.work.reply.digest));
    for (const forbidden of [
      'PRIVATE',
      ...paths,
      'next(page)',
      hash(drift),
      hash(first),
      hash(second),
    ])
      assert.ok(!message.includes(forbidden));
    assert.equal(commands.length, 1);
    assert.equal((await api.result('w')).work.seq, current.work.seq);

    // Even a legitimate new answer on the same goal makes that comparison stale.
    await click(dialog, '确认交回');
    await page.getByRole('button', { name: '更新答复' }).waitFor();
    assert.equal((await api.result('w')).answer.bases, undefined);
    await copy();
    await review.getByText(/答复未声明原文件指纹/).waitFor({ state: 'attached' });
    assert.deepEqual(await notes(), [change, message]);
    await summary.click();
    await select(review, 0, first);
    await select(review, 1, second);
    await check();
    await review.getByText(/无法确认整文件是否一致/).waitFor();
    await copy();
    await review.getByText(/已复制返修说明/).waitFor();
    const [, , unbound] = await notes();
    assert.match(unbound, /确认生成补丁的基线/);
    assert.doesNotMatch(unbound, /更新差异|修订差异/);
    await setMember(db, project, admin, 'visitor', [], 1);
    await copy();
    await reader.getByRole('heading', { name: '连接工作区' }).waitFor();
    assert.deepEqual(await notes(), [change, message, unbound]);
    assert.equal(await reader.getByLabel('只读差异文本').count(), 0);
    assert.equal(commands.length, 2);
    const storage = await Promise.all(
      [page, reader].map((p) =>
        p.evaluate(() => [localStorage, sessionStorage].map((s) => JSON.stringify(s))),
      ),
    );
    const trace = JSON.stringify([requests, storage]);
    assert.ok(!trace.includes('PRIVATE'));
    assert.ok(!trace.includes(hash(drift)));
    assert.deepEqual(errors, []);
  },
);
