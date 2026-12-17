import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { serve } from '../dist/server.js';
import { TeamClient } from '../dist/remote.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { personal, open, deliver, goal, content, request, target, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
test(
  'the local share sheet previews and exports one new independent review without personal text, approval or team access',
  { skip: executablePath ? false : 'Chromium required', timeout: 50000 },
  async (t) => {
    const { database: db, api, dir } = await personal(t);
    const teamDb = await personal(t);
    const project = 'transit';
    const admin = { mode: 'team', token: await initTeam(teamDb.database, project, 'lead') };
    const { token } = await setMember(teamDb.database, project, admin, 'maker', ['contributor'], 0);
    const { token: qa } = await setMember(
      teamDb.database,
      project,
      admin,
      'second',
      ['reviewer'],
      0,
    );
    const team = await serve({ db: teamDb.database, team: true, project });
    const local = await serve({ db, project: 'local', team: false });
    t.after(() => Promise.all([team.close(), local.close()]));
    const client = new TeamClient(team.origin, project, qa);
    const source = await deliver(api, await open(api, { ...goal, detail: 'PRIVATE_GOAL' }), {
      ...content('PRIVATE_LABEL'),
      summary: 'PRIVATE_SUMMARY',
      preview: 'http://127.0.0.1/PRIVATE_PREVIEW',
    });
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    page.setDefaultTimeout(6000);
    const urls = [];
    page.on('request', (r) => urls.push(new URL(r.url()).origin));
    await page.goto(local.url + '&work=w');
    await page.getByText(/仅限本机服务开启期间/).waitFor();
    await click(page, '交给团队复验');
    const dialog = page.getByRole('dialog');
    for (const [label, text] of [
      ['团队服务地址', team.origin],
      ['目标项目编号', project],
      ['新工作编号', 'qa-check'],
      ['提交者账号', 'maker'],
      ['审阅账号', 'maker'],
      ['团队工作名称', '翻页保持选择'],
      ['团队可见的复验目标', '在测试目录里筛选后翻到第二页。'],
      ['运行环境', '测试'],
      ['使用端', '浏览器'],
      ['数据范围', '公开样例'],
      ['操作', '翻页'],
      ['预期现象', '保留选择'],
    ])
      await dialog.getByLabel(label).fill(text);
    await click(dialog, '预览发送内容');
    await dialog.getByText(/请由另一位/).waitFor();
    await dialog.getByLabel('审阅账号').fill('second');
    await click(dialog, '再加一项');
    await dialog.getByLabel('操作').last().fill('返回第一页');
    await dialog.getByLabel('预期现象').last().fill('次序不变');
    await dialog.getByLabel('用途').last().selectOption('protect');
    const preview = async () => {
      const pending = page.waitForResponse((r) => r.url().endsWith('/api/share/preview'));
      await click(dialog, '预览发送内容');
      const response = await pending;
      return response.json();
    };
    const first = await preview();
    assert(first.digest, JSON.stringify(first));
    await dialog.getByText('待复核 · 尚未发送').waitFor();
    await dialog.getByLabel('运行环境').fill('测试 B');
    assert.equal(await dialog.getByText('待复核 · 尚未发送').count(), 0);
    const reviewed = await preview();
    assert.notEqual(first.digest, reviewed.digest);
    assert.equal(reviewed.openLocalFeedback, 0);
    assert.equal(reviewed.source.candidate, source.candidate);
    assert(!JSON.stringify(reviewed).includes('PRIVATE_'));
    assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
    if (process.env.CLINX_SCREENSHOTS)
      await dialog.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'share-375.png') });
    const download = page.waitForEvent('download');
    await click(dialog, '下载本机分享文件');
    const selected = await download;
    const cwd = temp(t);
    const filename = selected.suggestedFilename();
    assert.match(filename, /^clinx-share-[a-f0-9-]+\.json$/);
    const file = join(cwd, filename);
    await selected.saveAs(file);
    const bytes = readFileSync(file, 'utf8');
    assert(!bytes.includes('PRIVATE_') && !bytes.includes(token));
    assert(urls.every((url) => url === local.origin));
    const plan = JSON.parse(bytes);
    assert.equal(plan.goal.independent, true);
    assert.equal(plan.goal.checks[1].category, 'protect');
    const run = async (...args) =>
      JSON.parse(
        (
          await promisify(execFile)(
            process.execPath,
            [
              resolve('bin/clinx.mjs'),
              'share',
              '--project',
              'local',
              '--file',
              filename,
              '--json',
              ...args,
            ],
            {
              cwd,
              env: {
                PATH: process.env.PATH,
                CLINX_HOME: dir,
                ...(args.length ? { CLINX_TOKEN: token } : {}),
              },
            },
          )
        ).stdout,
      );
    assert.deepEqual(await run(), reviewed);
    await assert.rejects(run('--approve', first.digest));
    assert.equal((await client.list({ filter: 'all', after: '' })).items.length, 0);
    const receipt = await run('--approve', reviewed.digest);
    assert.deepEqual(await run('--approve', reviewed.digest), receipt);
    const teamWork = await client.result('qa-check');
    assert.equal(teamWork.work.candidate, source.candidate);
    assert.equal(teamWork.accepted, false);
    assert.equal(teamWork.passing, 0);
    assert(!JSON.stringify(teamWork).includes('PRIVATE_'));
    await api.apply(
      request('feedback', {
        ...target(source),
        issue: { combination: 'local', check: 'page', description: 'private' },
      }),
    );
    await assert.rejects(run('--approve', reviewed.digest));
    const invalid = await preview();
    assert.equal(invalid.code, 'STALE');
    assert.equal(await dialog.getByText('下载本机分享文件').count(), 0);
  },
);

import { scopeFor } from '../dist/context/scope.js';
test('a test location does not request a test run and cannot relax a restriction', () => {
  for (const location of ['测试环境', '测试目录', '测试站点', '测试设备']) {
    assert.equal(
      scopeFor({ detail: '在' + location + '里筛选后翻到第二页。' }).outcome,
      'delivery',
    );
    assert.equal(scopeFor({ detail: '在' + location + '里运行现有测试。' }).run, 'local-tests');
    assert.deepEqual(scopeFor({ detail: '在' + location + '里筛选后翻到第二页。不要运行命令。' }), {
      outcome: 'explanation',
      edit: 'none',
      run: 'none',
    });
  }
});
