import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { deliveryCommand } from '../dist/delivery/commands.js';
import { digest } from '../dist/identity.js';
import { serve } from '../dist/server.js';
import { personal, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const original = '<h1>场次</h1><p>须知</p>';
const goal = '把日历页标题改为场次表，保留页脚。';
const diff =
  '--- a/index.html\n+++ b/index.html\n@@ -1 +1 @@\n-' +
  original +
  '\n+<h1>场次表</h1><p>须知</p>\n';
const both = { outcome: 'patch', edit: 'proposal', run: 'none', explain: true };

test(
  'a written result survives changed suggestions, receipt recovery, revision and rereading',
  { skip: executablePath ? false : 'Chromium required', timeout: 60000 },
  async (t) => {
    const { database, dir, api } = await personal(t);
    const root = realpathSync(temp(t));
    const profile = join(temp(t), 'settings.json');
    writeFileSync(join(root, 'index.html'), original);
    writeFileSync(join(root, 'site.json'), '{}');
    writeFileSync(
      join(root, 'edit.mjs'),
      "import {writeFileSync} from 'node:fs'; writeFileSync('unexpected', 'editor ran')",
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
        '场次表',
        '--protect',
        'p',
        '--keep',
        '须知',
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
    const page = await browser.newPage({ viewport: { width: 360, height: 844 } });
    page.setDefaultTimeout(10000);
    const errors = [],
      assessments = [],
      commands = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      if (r.method() !== 'POST') return;
      if (r.url().endsWith('/assess')) assessments.push(r.postDataJSON());
      else commands.push([new URL(r.url()).pathname, r.postDataJSON().type]);
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const input = page.getByLabel('你希望用户能做什么？');
    const result = page.getByLabel('本次书面成果');
    const limit = page.getByLabel('本次范围上限');
    const summary = page.locator('.goal-outline [data-current-scope]');
    const dialog = page.getByRole('dialog');
    const width = async () =>
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const shot = async (target, name) => {
      if (process.env.CLINX_SCREENSHOTS)
        await target.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, name + '.png') });
    };

    await page.goto(server.url);
    await input.fill('解释原因并贴补丁，别改文件。');
    await click('查看建议');
    await summary.waitFor();
    assert.match(await summary.innerText(), /交回原因、依据与反证/);
    assert(!('result' in assessments.at(-1)));
    assert.equal(await button('核对本机交付').count(), 0);
    await click('返回修改原话');
    await input.fill(goal);
    await click('查看建议');
    await summary.waitFor();
    assert(!('result' in assessments.at(-1)));
    await click('返回修改原话');
    await page.getByText('本次范围 · 按原话判断', { exact: true }).click();
    for (const [choice, match] of [
      ['explanation', /只读调查/],
      ['patch', /只交补丁文本/],
    ]) {
      await result.selectOption(choice);
      assert.equal(await button('核对本机交付').count(), 0);
      await click('查看建议');
      assert.match(await summary.innerText(), match);
      assert.equal(assessments.at(-1).result, choice);
      assert(!(await button('加入项目验证项').isVisible()));
      await click('返回修改原话');
      assert.equal(await result.inputValue(), choice);
      assert.equal(await input.inputValue(), goal);
    }
    await result.selectOption('explanation');
    await limit.selectOption('tests');
    await click('查看建议');
    await summary.waitFor();
    assert.equal(assessments.at(-1).limit, 'tests');
    assert.equal(assessments.at(-1).result, 'explanation');
    await click('返回修改原话');
    assert.equal(await limit.inputValue(), 'tests');
    // Never silently replace an explicit result with an explanation.
    const count = assessments.length;
    await result.selectOption('both');
    for (const ceiling of ['read', 'tests']) {
      await limit.selectOption(ceiling);
      await click('查看建议');
      await page.getByText(/当前范围只允许调查/).waitFor();
      assert.equal(await result.inputValue(), 'both');
    }
    await limit.selectOption('patch');
    await input.fill('不需要补丁，解释一下原因。');
    await click('查看建议');
    await page.getByText(/请求限制了补丁交付/).waitFor();
    assert.equal(assessments.length, count);
    await input.fill('');
    assert.equal(await result.inputValue(), '');
    assert.equal(await limit.inputValue(), '');
    await input.fill(goal);
    await page.getByText('本次范围 · 按原话判断', { exact: true }).click();
    await result.selectOption('both');
    await limit.selectOption('patch');
    await width();
    await shot(input.locator('xpath=ancestor::form'), 'requested-result-360');
    const held = Promise.withResolvers(),
      ready = Promise.withResolvers();
    t.after(() => held.resolve());
    await page.route(
      '**/api/assess',
      async (route) => {
        const response = await route.fetch();
        ready.resolve();
        await held.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await click('查看建议');
    await ready.promise;
    await result.selectOption('patch');
    held.resolve();
    await page.getByText(/需求在分析期间有修改/).waitFor();
    assert.equal(await button('保存工作').count(), 0);
    await result.selectOption('both');
    await page.route(
      '**/api/assess',
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.assessment.intent.scope.edit = 'workspace';
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    await click('查看建议');
    await page.getByText(/本次限制与返回的建议不一致/).waitFor();
    assert.equal(await button('保存工作').count(), 0);
    await click('查看建议');
    assert.match(await summary.innerText(), /原因.*补丁文本/);
    assert.equal(assessments.at(-1).result, 'both');
    assert.equal(assessments.at(-1).limit, 'patch');
    assert.deepEqual(commands, []);
    await click('在当前会话继续');
    assert.match(await dialog.getByLabel('交接说明全文').inputValue(), /原因[\s\S]*补丁/);
    await click('取消');

    // The original write succeeds, but the first response loses a deliverable.
    await page.route(
      '**/api/commands',
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        delete json.agreement.scope.explain;
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    await click('保存工作');
    await button('查询原操作').waitFor();
    assert.equal((await api.list()).items.length, 1);
    // A valid seal for another goal must not resolve this operation either.
    await page.route(
      '**/api/operations/*',
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        const { seal, ...agreement } = json.agreement;
        agreement.source = digest('another goal');
        json.agreement = {
          ...agreement,
          seal: digest({ project: 'local', work: json.work, ...agreement }),
        };
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    await click('查询原操作');
    await page.getByText(/回执与原操作不符/).waitFor();
    assert.equal(await button('交回解释和补丁').count(), 0);
    await click('查询原操作');
    await button('交回解释和补丁').waitFor();
    const id = new URL(page.url()).hash.split('/').at(-1);
    const saved = await api.result(id);
    assert.equal(saved.work.goal.result, 'both');
    assert.deepEqual(saved.work.agreement.scope, both);
    assert.deepEqual(saved.scope, both);
    assert.equal(saved.action, 'prepare-patch');
    assert.equal(saved.work.seq, 1);
    await page.reload();
    await click('交回解释和补丁');
    const entry = {
      调查结论: '标题仍然使用旧名称',
      定位依据: '检查 index.html 的标题元素',
      反证条件: '如果读取了另一个文件，需要重新判断',
      仍未确认: '页面的实际构建版本',
      复查路径: '对照文件版本和标题文本',
      补丁说明: '更新日历页标题',
      补丁基线: '原始 index.html',
      统一差异文本: diff,
      需要保留的行为: '须知不变',
      未验证项: '未执行任何命令',
    };
    for (const [name, value] of Object.entries(entry)) {
      if (name !== '反证条件') await dialog.getByLabel(name).fill(value);
    }
    await click('核对答复');
    assert.equal(await dialog.getByLabel('只读差异文本').count(), 0);
    assert(await dialog.getByLabel('反证条件').evaluate((el) => el === document.activeElement));
    await dialog.getByLabel('反证条件').fill(entry.反证条件);
    await click('核对答复');
    assert.equal(await dialog.getByLabel('只读差异文本').textContent(), diff);
    await dialog.getByText(entry.调查结论, { exact: true }).waitFor();
    await width();
    await click('返回编辑');
    assert.equal(await dialog.getByLabel('调查结论').inputValue(), entry.调查结论);
    assert.equal(await dialog.getByLabel('补丁说明').inputValue(), entry.补丁说明);
    await click('核对答复');
    await click('确认交回');
    const current = page.locator('main [data-answer=patch]');
    await current.waitFor();
    await page.reload();
    await current.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await width();
    await shot(current, 'requested-answer-390');
    assert.equal(await current.getByLabel('只读差异文本').textContent(), diff);
    const reply = await api.result(id);
    assert.equal(reply.action, 'read-answer');
    assert.equal(reply.answer.kind, 'patch');
    assert.equal(reply.answer.summary, entry.补丁说明);
    assert.equal(reply.answer.explanation.kind, 'explanation');
    assert.equal(reply.answer.explanation.summary, entry.调查结论);
    assert.equal(reply.answer.explanation.counterevidence, entry.反证条件);
    assert.equal(reply.accepted, false);
    assert.equal(reply.work.candidate, null);
    await click('更新答复');
    for (const [name, value] of Object.entries(entry))
      assert.equal(await dialog.getByLabel(name).inputValue(), value);
    await click('取消');
    assert(
      !(await page.evaluate((s) => JSON.stringify(sessionStorage).includes(s), entry.调查结论)),
    );
    await page.route(
      '**/api/works/*/result',
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        delete json.scope.explain;
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    await page.reload();
    await page.getByText(/答复范围与当前目标记录不一致/).waitFor();
    assert.equal(await current.count(), 0);
    assert.equal(await button('更新答复').count(), 0);
    await page.reload();
    await current.waitFor();
    await page.getByText('工作信息与更多操作', { exact: true }).click();
    // New excerpts preserve both deliverables and the ceiling. They never
    // grant execution, even when a selected instruction asks to run tests.
    await click('依据文档修订');
    await page.getByLabel('粘贴需求原文').fill('运行检查，保留页脚的须知。');
    await click('解析粘贴内容');
    await page.getByLabel('选用第 1 行').check();
    await page.getByLabel('第 1 行的用途').selectOption('requirement');
    await click('查看修订影响');
    await page.getByLabel('变更原因').fill('补全页脚要求');
    assert.equal(assessments.at(-1).result, 'both');
    assert.equal(assessments.at(-1).limit, 'patch');
    assert.equal(await result.count(), 0);
    assert.equal(await button('核对本机交付').count(), 0);
    await click('保存新修订');
    await button('交回解释和补丁').waitFor();
    const amended = await api.result(id);
    assert.deepEqual(amended.scope, both);
    assert.equal(amended.work.goal.result, 'both');
    assert.equal(amended.work.goal.limit, 'patch');
    assert.equal(amended.work.goal.brief.items.length, 1);
    await page.getByText('工作信息与更多操作', { exact: true }).click();
    await click('修改目标');
    await page.getByLabel('变更原因').fill('已拿到补丁，下一步核对原因');
    const limits = page.getByLabel('必须遵守的边界');
    const restriction = '不需要补丁，仅解释原因。';
    await limits.fill(restriction);
    await page.getByText(/请求限制了补丁交付/).waitFor();
    await result.selectOption('explanation');
    assert.equal(await limits.inputValue(), restriction);
    await click('保存新修订');
    await button('调查交接说明').waitFor();
    const revised = await api.result(id);
    assert.equal(revised.work.rev, 3);
    assert.equal(revised.work.goal.result, 'explanation');
    assert.equal(revised.work.goal.limit, 'patch');
    assert.equal(revised.action, 'explain');
    assert.equal(revised.answer, undefined);
    await click('读取变更记录');
    await page.getByText(/答复 · 目标 r1/).click();
    await current.getByText(entry.调查结论, { exact: true }).waitFor();
    assert.equal(await current.getByLabel('只读差异文本').textContent(), diff);
    await page.getByRole('link', { name: '← 返回工作区' }).click();
    await button('核对本机交付').waitFor();
    assert.equal(await result.inputValue(), '');
    assert.equal(await limit.inputValue(), '');
    assert.deepEqual(commands, [
      ['/api/commands', 'open'],
      ['/api/commands', 'reply'],
      ['/api/commands', 'revise'],
      ['/api/commands', 'revise'],
    ]);
    assert.deepEqual(errors, []);
    assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), original);
    assert(!existsSync(join(root, 'unexpected')));
  },
);
