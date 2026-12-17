import test from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { renameSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { bindProject } from '../dist/projects.js';
import { personal, temp, request, open, deliver, goal, target } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE to run browser journeys',
};
const input = (page) => page.getByLabel('你希望用户能做什么？');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const click = (page, name) => button(page, name).click();
const wait = (page, name) => page.getByText(name, { exact: true }).waitFor();
const more = (page) => page.getByText('工作信息与更多操作', { exact: true }).click();

async function setup(t) {
  const { database, api, dir } = await personal(t);
  const browser = await chromium.launch({ executablePath });
  const root = temp(t);
  const errors = [];
  const servers = [];
  t.after(async () => {
    await browser.close();
    await Promise.all(servers.map((server) => server.close()));
    assert.deepEqual(errors, []);
  });
  async function start({ roots = [root], work, notes = true } = {}) {
    const server = await serve({
      db: database,
      project: 'local',
      team: false,
      roots,
      ...(notes ? { personal: { state: dir, work } } : {}),
    });
    servers.push(server);
    return server;
  }
  async function tab(width = 360) {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    page.setDefaultTimeout(8000);
    page.on('pageerror', (err) => errors.push(err.message));
    const writes = [];
    page.on('request', (r) => {
      if (r.method() === 'POST') writes.push([new URL(r.url()).pathname, r.postDataJSON()]);
    });
    return { page, writes };
  }
  async function stop(server) {
    await server.close();
    servers.splice(servers.indexOf(server), 1);
  }
  return { start, stop, tab, api, root, dir };
}

async function checkLayout(page, label) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.CLINX_SCREENSHOTS)
    await page.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, label + '-' + page.viewportSize().width + '.png'),
      fullPage: true,
    });
}

test(
  'personal drafts require intent, span local sessions and preserve conflicting input',
  live,
  async (t) => {
    const { start, tab, api, root } = await setup(t);
    const server = await start();
    const { page: a, writes } = await tab();
    const { page: b, writes: other } = await tab(1180);
    const title = '  按城市筛选班次\n切到第二页后仍显示同一座城市  ';
    const local = '查看下一班车的停靠站点';
    await Promise.all([a.goto(server.url), b.goto(server.url)]);
    await a.getByText('本次工程 · ' + basename(root), { exact: true }).click();
    await a.getByText(/ · src-/).waitFor();
    await input(a).fill(title);
    await input(b).fill(local);
    await button(b, '保存草稿').waitFor();
    assert.deepEqual(writes, []);
    assert.deepEqual(other, []);
    await click(a, '保存草稿');
    await a.getByText(/已存为本机草稿/).waitFor();
    assert.deepEqual(writes, [
      ['/api/notes/draft', { expected: writes[0][1].expected, text: title }],
    ]);
    assert.equal(await a.evaluate(() => JSON.stringify(sessionStorage).includes('城市')), false);
    await click(b, '保存草稿');
    await b.getByText(/记录已变化/).waitFor();
    assert.equal(await input(b).inputValue(), local);
    assert.equal(other.length, 1);
    await click(b, '更新草稿');
    const dialog = b.getByRole('dialog');
    assert.equal(await dialog.locator('pre').textContent(), title);
    await click(b, '取消');
    await click(b, '继续草稿');
    await click(b, '取消');
    assert.equal(await input(b).inputValue(), local);
    await click(b, '刷新');
    await button(b, '更新草稿').waitFor();
    assert.equal(await input(b).inputValue(), local);
    assert.equal(other.length, 1);
    const anotherSession = await start();
    await b.goto(anotherSession.url);
    await button(b, '继续草稿').waitFor();
    assert.equal(await input(b).inputValue(), '');
    await click(b, '继续草稿');
    assert.equal(await input(b).inputValue(), title);
    await input(b).fill(local);
    await click(b, '更新草稿');
    await b.getByText(/已存为本机草稿/).waitFor();
    assert.equal(other.length, 2);
    await click(a, '清除草稿');
    await click(a, '确认清除');
    await a.getByText(/记录已变化/).waitFor();
    assert.equal(await input(a).inputValue(), title);
    await click(a, '继续草稿');
    await click(a, '使用这份草稿');
    assert.equal(await input(a).inputValue(), local);
    await click(a, '清除草稿');
    await click(a, '确认清除');
    await wait(a, '本机草稿已清除。');
    assert.equal(await input(a).inputValue(), local);
    assert.equal(writes.length, 3);
    assert.equal(writes.at(-1)[1].text, null);
    await a.reload();
    await input(a).fill('新想法');
    await button(a, '保存草稿').waitFor();
    assert.equal(await button(a, '继续草稿').count(), 0);
    assert.deepEqual((await api.list()).items, []);
  },
);

test(
  'slow note reads and material suggestions never overwrite or persist an unsaved goal',
  live,
  async (t) => {
    const { start, tab } = await setup(t);
    const { page, writes } = await tab();
    const { url } = await start({ roots: [] });
    const gate = Promise.withResolvers();
    await page.route('**/api/notes', async (r) => {
      await gate.promise;
      await r.continue();
    });
    await page.goto(url);
    await input(page).fill('先描述目标');
    gate.resolve();
    await button(page, '保存草稿').waitFor();
    assert.equal(await input(page).inputValue(), '先描述目标');
    assert(await input(page).evaluate((e) => document.activeElement === e));
    await input(page).fill('');
    await page.locator('summary').filter({ hasText: '从文档选择需求' }).click();
    const requirement = '当用户翻到下一页时，只显示所选区域的班次。';
    await page.getByLabel('粘贴需求原文').fill(requirement);
    await click(page, '解析粘贴内容');
    await page.getByLabel('选用第 1 行').check();
    assert.equal(await input(page).inputValue(), requirement);
    assert.equal(await button(page, '保存草稿').count(), 0);
    await input(page).fill(requirement + '重要');
    await click(page, '移除材料');
    assert.equal(await button(page, '保存草稿').count(), 0);
    assert.deepEqual(writes, []);
    await input(page).fill('');
    await input(page).fill('手动写下新的目标');
    await click(page, '保存草稿');
    await page.getByText(/已存为本机草稿/).waitFor();
    assert.equal(writes.length, 1);
    assert.equal(writes[0][1].text, '手动写下新的目标');
    assert(!JSON.stringify(writes).includes(requirement));
  },
);

test(
  'private link opens only the requested work; a pinned result can be resumed or cleared without applying changes',
  live,
  async (t) => {
    const { start, tab, api } = await setup(t);
    const first = await open(api, { ...goal, title: '翻页时保留出发城市' });
    const { url, origin } = await start({ work: 'w' });
    const { page, writes } = await tab();
    const { page: second, writes: other } = await tab(1180);
    await page.goto(url + '&ignore=unused');
    await more(page);
    await button(page, '固定到首页').waitFor();
    await page.getByText('下次直接打开这项工作', { exact: true }).click();
    await page.getByText(/clinx project help/).waitFor();
    assert.equal(await page.getByLabel('重开命令', { exact: true }).count(), 0);
    assert.equal(page.url(), origin + '/#work/w');
    await second.goto(url);
    await more(second);
    await button(second, '固定到首页').waitFor();
    assert.deepEqual(writes, []);
    await click(page, '固定到首页');
    await button(page, '取消固定').waitFor();
    const pin = writes[0][1];
    assert.deepEqual(writes, [
      ['/api/notes/pin', { expected: pin.expected, work: 'w', seq: first.seq }],
    ]);
    await click(second, '固定到首页');
    await second.getByText(/工作或固定记录已变化/).waitFor();
    assert.equal(other.length, 1);
    const current = await deliver(api, first);
    const resumed = await start();
    await page.goto(resumed.url);
    await wait(page, '固定后有更新');
    await wait(page, '我负责审阅');
    await input(page).fill('按到达城市筛选，再校验翻页后的条件。');
    await click(page, '保存草稿');
    await page.getByText(/已存为本机草稿/).waitFor();
    assert.equal(await page.locator('a[href="#work/w"]').count(), 1);
    assert.equal((await api.current('w')).seq, current.seq);
    await second.goto(resumed.url);
    for (const p of [page, second]) {
      await p.reload();
      await wait(p, '固定后有更新');
      await wait(p, '我负责审阅');
      await button(p, '继续草稿').waitFor();
      await checkLayout(p, 'continuity');
      assert.equal(await input(p).inputValue(), '');
    }
    const separate = await start({ roots: [temp(t)] });
    await second.goto(separate.url + '&work=bad%2Fname&ignore=unused');
    await input(second).fill('另一个工程的目标');
    await button(second, '保存草稿').waitFor();
    assert.equal(second.url(), separate.origin + '/');
    assert.equal(await button(second, '取消固定').count(), 0);
    assert.equal(await button(second, '继续草稿').count(), 0);
    await second.goto(separate.url + '&work=w&work=x');
    await second.waitForURL(separate.origin + '/');
    assert.equal(second.url(), separate.origin + '/');
    await page.locator('a[href="#work/w"]').click();
    await more(page);
    await button(page, '取消固定').waitFor();
    await api.apply(
      request('archive', { expected: current.seq, reason: '验证归档后仍能取消固定' }),
    );
    await page.goto(resumed.url);
    await page.getByText(/已固定的工作当前不可用/).waitFor();
    assert.equal(await page.locator('a[href="#work/w"]').count(), 0);
    await click(page, '取消固定');
    await wait(page, '已取消首页固定。');
    assert.equal(writes.length, 3);
    assert.equal(writes.at(-1)[1].work, null);
    assert.equal(writes.at(-1)[1].seq, null);
    assert.equal((await api.current('w')).archived, true);
  },
);

test(
  'a feedback issue shows once at the top, with each reason and without local notes for an unconfigured host',
  live,
  async (t) => {
    const { start, tab, api } = await setup(t);
    const result = await deliver(api, await open(api));
    await api.apply(
      request('feedback', {
        ...target(result),
        issue: { check: 'page', combination: 'local', description: 'Filter lost on page two' },
      }),
    );
    const { page, writes } = await tab();
    const calls = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/notes')) calls.push(r.url());
    });
    const host = await start({ notes: false });
    await page.goto(host.url);
    const row = page.locator('.desk a.entry');
    await row.getByText('收到未结反馈').waitFor();
    await row.getByText('由我提报').waitFor();
    await row.getByText('我负责审阅').waitFor();
    await page.getByText('本页工作已列在上方。').waitFor({ state: 'attached' });
    assert(await page.getByText('近期工作', { exact: true }).isHidden());
    assert.equal(await page.locator('a.entry').count(), 1);
    await input(page).fill('继续工作');
    assert.equal(await button(page, '保存草稿').count(), 0);
    await checkLayout(page, 'attention');
    await row.click();
    await wait(page, '返回收到的反馈');
    await more(page);
    assert.equal(await button(page, '固定到首页').count(), 0);
    assert.deepEqual(calls, []);
    assert.deepEqual(writes, []);
  },
);

test(
  'empty attention pages keep their cursor; loading more moves recent matches and keeps in-progress text',
  live,
  async (t) => {
    const { start, tab, api } = await setup(t);
    for (const id of ['one', 'two', 'three', 'four'])
      await api.apply(request('open', { expected: 0, goal: { ...goal, title: id } }, id));
    const works = (await api.list()).items;
    const { page, writes } = await tab();
    const calls = [];
    await page.route('**/api/attention*', async (r) => {
      const after = new URL(r.request().url()).searchParams.get('after');
      calls.push(after);
      const json = !after
        ? { items: [], next: 'cursor' }
        : {
            items: works.slice(0, 3).map((work) => ({ work, reasons: ['pending', 'rule'] })),
            next: null,
          };
      await r.fulfill({ json });
    });
    const { url } = await start({ notes: false });
    await page.goto(url);
    await button(page, '继续读取手头工作').waitFor();
    await page.locator('a.entry').nth(3).waitFor();
    await input(page).fill('保留这条输入');
    await click(page, '继续读取手头工作');
    await page.locator('.desk a.entry').nth(2).waitFor();
    assert.deepEqual(calls, [null, 'cursor']);
    assert.equal(await page.locator('a.entry').count(), 4);
    assert.equal(await page.locator('.desk a.entry').count(), 3);
    assert.equal(await button(page, '继续读取手头工作').count(), 0);
    assert.equal(await input(page).inputValue(), '保留这条输入');
    assert.deepEqual(writes, []);
  },
);

test(
  'a lost save response rereads once without retry, keeps subsequent edits and restores after a server restart',
  live,
  async (t) => {
    const { start, stop, tab } = await setup(t);
    const { page, writes } = await tab();
    const server = await start();
    const received = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route(
      '**/api/notes/draft',
      async (route) => {
        const response = await route.fetch();
        received.resolve(response.status());
        await release.promise;
        await route.abort('connectionreset');
      },
      { times: 1 },
    );
    await page.goto(server.url);
    const first = '保留旅客选择的目的地';
    const second = '继续编辑时不能被旧回执覆盖';
    await input(page).fill(first);
    await click(page, '保存草稿');
    assert.equal(await received.promise, 200);
    await input(page).fill(second);
    assert(await button(page, '保存草稿').isDisabled());
    release.resolve();
    await page.getByText(/没有确认刚才的操作/).waitFor();
    await page.getByText(/当前输入尚未保存/).waitFor();
    assert.equal(await input(page).inputValue(), second);
    assert.equal(writes.length, 1);
    await stop(server);
    const restarted = await start();
    await page.goto(restarted.url);
    await click(page, '继续草稿');
    assert.equal(await input(page).inputValue(), first);
    assert.equal(writes.length, 1);
  },
);

test(
  'bound work exposes only the verified command and changing the binding leaves local input in place',
  live,
  async (t) => {
    const { start, tab, api, dir, root } = await setup(t);
    const binding = await bindProject(dir, 'local', [root]);
    await open(api);
    const server = await start({ roots: [], work: 'w' });
    const { page, writes } = await tab();
    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
    await page.goto(server.url);
    await more(page);
    const summary = page.getByText('下次直接打开这项工作', { exact: true });
    await summary.click();
    const field = page.getByLabel('重开命令', { exact: true });
    const command = await field.inputValue();
    assert.match(command, /^clinx serve --project local --binding [a-f0-9]{64} --work w$/);
    assert.equal(command, binding.open + ' --work w');
    assert(await field.evaluate((e) => e.readOnly));
    await page.getByText(/--state/).waitFor();
    await click(page, '复制重开命令');
    await wait(page, '已复制重开命令。');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), command);
    await checkLayout(page, 'resume-command');
    await page.getByRole('link', { name: '我的工作', exact: true }).click();
    await input(page).fill('不要丢掉刚刚写下的需求');
    await button(page, '保存草稿').waitFor();
    await bindProject(dir, 'local', [temp(t)], binding.version);
    await click(page, '查看建议');
    await page.getByRole('alert').filter({ hasText: '本机项目关联已变化' }).waitFor();
    assert.equal(await input(page).inputValue(), '不要丢掉刚刚写下的需求');
    assert.equal(await button(page, '重新读取当前版本').count(), 0);
    await click(page, '保存草稿');
    await page
      .locator('.continuity-status')
      .filter({ hasText: '核对项目和工程目录后重新启动' })
      .waitFor();
    assert.equal(await input(page).inputValue(), '不要丢掉刚刚写下的需求');
    assert.equal(await button(page, '重新读取本机记录').count(), 0);
    assert.deepEqual(
      writes.map(([path]) => path),
      ['/api/assess', '/api/notes/draft'],
    );
  },
);

test(
  'a moved local source offers a restart instead of discarding current input',
  live,
  async (t) => {
    const { start, tab, root } = await setup(t);
    const { page } = await tab();
    await page.goto((await start()).url);
    await input(page).fill('保留筛选条件');
    await button(page, '保存草稿').waitFor();
    renameSync(root, join(temp(t), 'moved'));
    await click(page, '查看建议');
    await page.getByRole('alert').filter({ hasText: '所选工程目录已变化' }).waitFor();
    assert.equal(await input(page).inputValue(), '保留筛选条件');
    assert.equal(await button(page, '重新读取当前版本').count(), 0);
  },
);
