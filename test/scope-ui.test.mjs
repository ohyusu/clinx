import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { deliveryCommand } from '../dist/delivery/commands.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { goal, personal, request, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
test(
  'the original request governs a configured editor across preview, save, revision and return',
  { skip: executablePath ? false : 'Chromium required', timeout: 60000 },
  async (t) => {
    const { database, dir, api } = await personal(t);
    const root = realpathSync(temp(t));
    const profile = join(temp(t), 'settings.json');
    const original = '<h1>日程表</h1><p>昨天</p>';
    writeFileSync(join(root, 'index.html'), original);
    writeFileSync(join(root, 'site.json'), '{}');
    writeFileSync(
      join(root, 'edit.mjs'),
      "import {writeFileSync} from 'node:fs'; writeFileSync('unexpected', 'editor ran')",
    );
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'node edit.mjs' } }),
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
        'http://127.0.0.1:32110',
        '--browser',
        executablePath,
        '--config',
        'site.json',
        '--selector',
        'h1',
        '--expect',
        '时间表',
        '--protect',
        'p',
        '--keep',
        '昨天',
      ],
      api,
      dir,
    );
    writeFileSync(profile, JSON.stringify(data), { mode: 0o600 });
    const server = await serve({
      db: database,
      project: 'local',
      team: false,
      roots: [root],
      personal: { state: dir },
      delivery: { profile, scope: dir },
    });
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 864 } });
    const errors = [],
      commands = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (r) => {
      if (r.method() === 'POST' && !r.url().endsWith('/assess'))
        commands.push([new URL(r.url()).pathname, r.postDataJSON().type]);
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const originalInput = page.getByLabel('你希望用户能做什么？');
    const editControl = page.getByLabel('完成到哪一步');
    const note = page.getByRole('dialog').getByLabel('交接说明全文');
    const width = async () =>
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const patch = '修复标题不刷新的问题。只交补丁文本，不要改文件，也不要运行任何命令。';
    await page.goto(server.url);
    for (const [request, expected] of [
      ['只读调查为什么这个标题没有更新，不要运行任何命令。', /仅作只读调查/],
      ['请调查原因，允许跑本地测试，不要修改文件。', /仅建议已有本机测试/],
      ['Patch the date handling in this view. Do not run any tests.', /交回可审阅的补丁/],
      [patch, /只交补丁文本/],
    ]) {
      await originalInput.fill(request);
      await click('核对本机交付');
      const line = page.locator('.goal-outline [data-current-scope]');
      assert.match(await line.innerText(), expected);
      assert(!(await button('加入项目验证项').isVisible()));
      assert(!(await button('保存并授权本次交付').isVisible()));
      await width();
      await click('在当前会话继续');
      assert.match(await note.inputValue(), expected);
      await click('取消');
      if (request !== patch) await click('返回修改原话');
    }
    assert.deepEqual(commands, []);
    assert.equal((await api.list()).items.length, 0);
    await click('保存工作');
    await button('补丁交接说明').waitFor();
    const id = (await api.list()).items[0].work;
    assert.equal((await api.result(id)).action, 'prepare-patch');
    await page.reload();
    await click('补丁交接说明');
    assert.match(await note.inputValue(), /补丁/);
    assert.doesNotMatch(await note.inputValue(), /--return-to/);
    await click('取消');
    const draft = page.getByRole('dialog');
    await click('交回补丁');
    const diff =
      '--- a/index.html\n+++ b/index.html\n@@ -1 +1 @@\n-' +
      original +
      '\n+<h1>时间表</h1><p>昨天</p>\n';
    await draft.getByLabel('补丁说明').fill('将标题改为时间表');
    await draft.getByLabel('补丁基线').fill('index.html 的本地未修改版本');
    await draft.getByLabel('统一差异文本').fill('missing header');
    await draft.getByLabel('需要保留的行为').fill('页脚仍显示昨天');
    await draft.getByLabel('未验证项').fill('未执行页面检查');
    await click('核对答复');
    await draft.getByRole('alert').filter({ hasText: '差异文本' }).waitFor();
    await draft.getByLabel('统一差异文本').fill(diff);
    await click('核对答复');
    assert.equal(await draft.getByLabel('只读差异文本').textContent(), diff);
    await click('返回编辑');
    assert.equal(await draft.getByLabel('统一差异文本').inputValue(), diff);
    await draft.getByLabel('补丁基线').fill('预约页 v2 · index.html');
    await click('核对答复');
    assert.equal(commands.length, 1);
    await click('确认交回');
    const current = page.locator('main [data-answer=patch]');
    await current.waitFor();
    assert.equal(await current.getByLabel('只读差异文本').textContent(), diff);
    assert.equal(await current.locator('h1').count(), 0);
    const returned = await api.result(id);
    assert.equal(returned.action, 'read-answer');
    assert.equal(returned.answer.baseline, '预约页 v2 · index.html');
    assert.equal(returned.work.candidate, null);
    assert.equal(returned.accepted, false);
    await width();
    await page.reload();
    await current.waitFor();
    if (process.env.CLINX_SCREENSHOTS)
      await current.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'answer-patch-390.png'),
      });
    await page.getByText('工作信息与更多操作', { exact: true }).click();
    for (const name of ['交付成果', '交付并分享文件', '核对本机交付', '重新验证', '逐项审阅'])
      assert.equal(await button(name).count(), 0, name);
    await click('修改目标');
    await page.getByLabel('变更原因').fill('先确认原因');
    await editControl.selectOption('preview');
    await click('保存新修订');
    await page
      .getByRole('alert')
      .getByText(/只交回补丁/)
      .waitFor();
    assert.equal(commands.length, 2);
    await editControl.selectOption('diagnosis');
    assert.match(await page.locator('[data-current-scope]').innerText(), /只读调查/);
    await click('保存新修订');
    await button('调查交接说明').waitFor();
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.reload();
    await button('调查交接说明').waitFor();
    await width();
    const revised = await api.result(id);
    assert.equal(revised.action, 'explain');
    assert.equal(revised.work.rev, 2);
    assert.equal(revised.work.goal.detail, patch);
    assert.equal(revised.work.candidate, null);
    assert.equal(revised.answer, undefined);
    assert.equal(await current.count(), 0);
    await click('读取变更记录');
    await page.getByText(/答复 · 目标 r1/).click();
    assert.equal(await current.getByLabel('只读差异文本').textContent(), diff);
    assert.equal(revised.accepted, false);
    assert.deepEqual(commands, [
      ['/api/commands', 'open'],
      ['/api/commands', 'reply'],
      ['/api/commands', 'revise'],
    ]);
    await page.getByRole('link', { name: '← 返回工作区' }).click();
    await originalInput.fill('把首页标题改为时间表，保留页脚。');
    await click('查看建议');
    await button('加入项目验证项').waitFor();
    const scope = page.locator('.goal-outline [data-current-scope]');
    assert.match(await scope.innerText(), /交回实际改动和验证结果/);
    const editor = page.getByText('编辑目标、检查和验证条件', { exact: true });
    await editor.click();
    await page.getByLabel('必须遵守的边界').fill('只读调查，不要运行命令。');
    assert(!(await button('加入项目验证项').isVisible()));
    await editControl.selectOption('diagnosis');
    await editor.click();
    await scope.waitFor();
    assert.match(await scope.innerText(), /只读调查/);
    assert.equal(await button('在当前会话继续').count(), 0);
    assert.equal(commands.length, 3);
    await click('返回修改原话');
    await page.setViewportSize({ width: 390, height: 864 });
    const cap = page.getByLabel('本次范围上限');
    await page.getByText('本次范围 · 按原话判断', { exact: true }).click();
    const seen = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/assess')) seen.push(r.postDataJSON());
    });
    for (const [limit, bound] of [
      ['read', /仅作只读调查/],
      ['tests', /仅建议已有本机测试/],
      ['patch-text', /只交补丁文本/],
      ['patch', /交回可审阅的补丁/],
    ]) {
      await cap.selectOption(limit);
      assert.equal(await button('核对本机交付').count(), 0);
      assert.equal(await button('先复现再改').count(), 0);
      await width();
      if (process.env.CLINX_SCREENSHOTS && limit === 'patch-text')
        await page
          .locator('main form')
          .screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'scope-choice-390.png') });
      await click('查看建议');
      await scope.waitFor();
      assert.match(await scope.innerText(), bound);
      assert.equal(seen.at(-1).limit, limit);
      assert(!(await button('加入项目验证项').isVisible()));
      await click('返回修改原话');
      assert.equal(await cap.inputValue(), limit);
    }
    await cap.selectOption('');
    await button('核对本机交付').waitFor();
    const held = Promise.withResolvers(),
      responseReady = Promise.withResolvers();
    t.after(() => held.resolve());
    await page.route(
      '**/api/assess',
      async (route) => {
        const response = await route.fetch();
        responseReady.resolve();
        await held.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await cap.selectOption('patch');
    await click('查看建议');
    await responseReady.promise;
    await cap.selectOption('tests');
    held.resolve();
    await page.getByText(/需求在分析期间有修改/).waitFor();
    assert.equal(await button('保存工作').count(), 0);
    await originalInput.fill('只读调查，不要运行命令。');
    await click('查看建议');
    await scope.waitFor();
    assert.match(await scope.innerText(), /只读调查/);
    await click('返回修改原话');
    await originalInput.fill('');
    assert.equal(await cap.inputValue(), '');
    await page.getByText('本次范围 · 按原话判断', { exact: true }).click();
    await cap.selectOption('read');
    await page.getByText('从文档选择需求', { exact: true }).click();
    await page.getByLabel('选择 Markdown 或 TXT 文件').setInputFiles({
      name: 'goal.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 标题\n修改列表页，并运行所有测试。'),
    });
    await page.getByLabel('选用第 2 行', { exact: true }).check();
    await page.getByLabel('第 2 行的用途').selectOption('requirement');
    await click('查看建议');
    await button('保存工作').waitFor();
    assert.equal(seen.at(-1).limit, 'read');
    assert.equal(seen.at(-1).goalSource, 'selection');
    assert.match(await page.locator('[data-current-scope]').innerText(), /只读调查/);
    await click('保存工作');
    await button('调查交接说明').waitFor();
    const workId = new URL(page.url()).hash.split('/').at(-1);
    assert.equal((await api.result(workId)).work.goal.limit, 'read');
    await page.getByRole('link', { name: '← 返回工作区' }).click();
    await button('核对本机交付').waitFor();
    assert.equal(await cap.inputValue(), '');
    assert.equal(commands.length, 4);
    assert.deepEqual(errors, []);
    assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), original);
    assert(!existsSync(join(root, 'unexpected')));
  },
);

test(
  'team answers are bound to the executor and revision even when the original response is delayed',
  { skip: executablePath ? false : 'Chromium required', timeout: 60000 },
  async (t) => {
    const { database: db } = await personal(t);
    const project = 'calendar';
    const owner = { mode: 'team', token: await initTeam(db, project, 'owner') };
    const { token } = await setMember(db, project, owner, 'assigned', ['contributor'], 0);
    const { token: peer } = await setMember(db, project, owner, 'peer', ['contributor'], 0);
    const api = new Workspace(db, project, { mode: 'team', token });
    for (const work of ['morning', 'evening']) {
      await api.apply(
        request(
          'open',
          {
            expected: 0,
            goal: {
              ...goal,
              detail: '仅调查原因，不要运行程序。',
              title: '只读核对日程 ' + work,
              finish: 'diagnosis',
              executor: 'assigned',
              reviewer: null,
              independent: true,
            },
          },
          work,
        ),
      );
    }
    const server = await serve({ db, project, team: true });
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const errors = [];
    const open = async (key) => {
      const page = await browser.newPage({ viewport: { width: 360, height: 848 } });
      page.setDefaultTimeout(12000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(server.url + '#key=' + key + '&work=morning');
      await page.getByRole('heading', { name: /日程 morning/ }).waitFor();
      return page;
    };
    const author = await open(token);
    const click = (name) => author.getByRole('button', { name, exact: true }).click();
    const answerLabel = '时区换算遗漏了偏移量';
    const sample = {
      调查结论: answerLabel,
      定位依据: '日期格式化代码使用了 UTC',
      反证条件: '若源记录的日期已经错误，需先核对输入',
      仍未确认: '未取得当时的时区配置',
      复查路径: '对照原始记录与已有的界面时间截图',
    };
    const form = author.getByRole('dialog');
    async function fill(summary) {
      for (const [label, value] of Object.entries({ ...sample, 调查结论: summary }))
        await form.getByLabel(label, { exact: true }).fill(value);
      await click('核对答复');
    }
    await click('交回调查结果');
    await fill(answerLabel);
    const gate = Promise.withResolvers();
    t.after(() => gate.resolve());
    const sent = Promise.withResolvers();
    await author.route(
      '**/api/commands',
      async (route) => {
        const response = await route.fetch();
        sent.resolve(response.status());
        await gate.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await click('确认交回');
    await author.getByRole('button', { name: '查询原操作' }).waitFor();
    assert.equal(await sent.promise, 200);
    assert(
      !(await author.evaluate((s) => JSON.stringify(sessionStorage).includes(s), answerLabel)),
    );
    await click('查询原操作');
    await author.locator('main [data-answer=explanation]').getByText(answerLabel).waitFor();
    gate.resolve();
    assert.equal(
      (await api.history('morning')).items.filter((i) => i.command.type === 'reply').length,
      1,
    );
    const other = await open(peer);
    await other.getByText(answerLabel, { exact: true }).waitFor();
    assert.equal(await other.getByRole('button', { name: /更新答复|交回调查结果/ }).count(), 0);
    await click('更新答复');
    assert.equal(await form.getByLabel('调查结论').inputValue(), answerLabel);
    await form.getByLabel('调查结论').fill('未提交的另一份草稿');
    await author.goto(server.url + '#work/evening');
    await author.getByRole('heading', { name: /日程 evening/ }).waitFor();
    await click('交回调查结果');
    assert.equal(await form.getByLabel('调查结论').inputValue(), '');
    await click('取消');
    await author.goto(server.url + '#work/morning');
    await click('更新答复');
    const update = '已找到原记录，仍需核对时区';
    assert.equal(await form.getByLabel('调查结论').inputValue(), answerLabel);
    await fill(update);
    await click('确认交回');
    await author.locator('main [data-answer=explanation]').getByText(update).waitFor();
    assert.equal((await api.result('morning')).work.reply.event, 3);
    assert.equal((await api.result('evening')).answer, undefined);
    await other.route(
      '**/api/works/morning/result',
      async (route) => {
        const response = await route.fetch();
        const result = await response.json();
        result.answer.summary = 'Mismatched';
        await route.fulfill({ response, json: result });
      },
      { times: 1 },
    );
    await other.reload();
    await other.getByText(/答复与当前工作记录不一致/).waitFor();
    assert.equal(await other.locator('main [data-answer]').count(), 0);
    assert(!(await other.locator('main').innerText()).includes('Mismatched'));
    await other.reload();
    await other.getByText(update, { exact: true }).waitFor();
    if (process.env.CLINX_SCREENSHOTS)
      await other
        .locator('main [data-answer=explanation]')
        .screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'answer-investigation-360.png') });
    await other.getByRole('button', { name: '读取变更记录' }).click();
    await other.getByText(/2 · 答复 · 目标 r1/).click();
    await other.getByText(answerLabel, { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  },
);
