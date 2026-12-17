import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { bytesHash, digest } from '../dist/identity.js';
import { personal, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 90000,
  skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE for linked reproduction',
};
const goal = '按地区筛选后点下一页混进了其他地区的班次，修复后只显示选中地区。';
const appHtml = `<!doctype html><meta charset="UTF-8"><button id="next">下一页</button><output></output>
<script>document.getElementById('next').onclick=async()=>{
const response=await fetch('/records');
const {rows}=await response.json();
const out=document.querySelector('output');
out.textContent=rows.join(',');
out.dataset.done='yes';
};</script>`;
const query = '/records?district=north';
const original = JSON.stringify({ rows: ['south', 'north'] });
const filtered = JSON.stringify({ rows: ['north'] });
const fixedHtml = appHtml.replace("'/records'", "'" + query + "'");
const editor = `import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
let input=''; for await(const chunk of process.stdin)input+=chunk;
const {writable,links,reproduction}=JSON.parse(input);
if(!['source.html,@api/records.json','@api/records.json'].includes(writable.join(','))||reproduction?.action!=='trace-both')throw Error('Invalid reproduction plan');
const file='source.html';
if(writable.includes(file))writeFileSync(file,readFileSync(file,'utf8').replace("'/records'","'/records?district=north'"));
writeFileSync(join(links[0].root,'records.json'),JSON.stringify({rows:['north']}));`;
async function setup(t, { clean = false, width = 390, stale = false, extraAsset = false } = {}) {
  const { database, dir, api } = await personal(t);
  const root = realpathSync(temp(t)),
    linked = realpathSync(temp(t));
  const path = join(realpathSync(temp(t)), 'profile.json');
  const put = (base, file, data) => writeFileSync(join(base, file), data);
  const read = (base, file) => readFileSync(join(base, file), 'utf8');
  const html =
    (clean ? fixedHtml : appHtml) + (extraAsset ? '<script src="/sidebar.js"></script>' : '');
  for (const name of ['source.html', 'index.html']) put(root, name, html);
  if (extraAsset)
    for (const path of ['sidebar.js', 'sidebar-source.js'])
      put(root, path, 'document.title="Timetable";');
  for (const name of ['records.json', 'data.json']) put(linked, name, clean ? filtered : original);
  put(root, 'notes.txt', 'stable');
  put(root, 'config.json', '{}');
  put(root, 'editor.mjs', editor);
  put(
    root,
    'build.mjs',
    `import {copyFileSync} from 'node:fs';
import {join} from 'node:path';
const linked=` +
      JSON.stringify(linked) +
      `;
copyFileSync('source.html','index.html');
copyFileSync(join(linked,'records.json'),join(linked,'data.json'));`,
  );
  const hits = [];
  const server = createServer((req, res) => {
    if (req.url === '/')
      return res.writeHead(200, { 'content-type': 'text/html' }).end(read(root, 'index.html'));
    if (extraAsset && req.url === '/sidebar.js')
      return res
        .writeHead(200, { 'content-type': 'text/javascript' })
        .end(read(root, 'sidebar.js'));
    if (req.url === '/records' || req.url === query) {
      hits.push(req.url);
      const data = read(linked, 'data.json');
      return res
        .writeHead(200, {
          'content-type': 'application/json',
          'X-Build': bytesHash(stale ? 'other revision' : data),
          'X-Instance': 'sample',
        })
        .end(data);
    }
    return res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const assertions = [
    { field: ['rows'], length: 1 },
    { field: ['rows', 0], is: 'north' },
  ];
  const tool = (file) => ({
    executable: process.execPath,
    args: [file],
    inputs: [file],
    timeoutMs: 10000,
  });
  const profile = {
    title: '按地区翻页',
    checks: [
      {
        id: 'screen',
        category: 'required',
        subject: 'web',
        method: 'automated',
        when: '点击下一页',
        expect: '仅显示 north',
      },
      {
        id: 'records',
        category: 'required',
        subject: 'api',
        method: 'automated',
        when: '按地区读取',
        expect: '只返回 north',
      },
    ],
    combinations: [
      {
        id: 'station',
        environment: '本机',
        consumer: '浏览器',
        data: '样例',
        checks: ['screen', 'records'],
      },
    ],
    plan: {
      root,
      links: [{ id: 'api', root: linked }],
      browser: executablePath,
      host: { host: 'command', ...tool('editor.mjs') },
      buildCommand: tool('build.mjs'),
      writable: ['source.html', 'notes.txt', '@api/records.json', 'index.html', '@api/data.json'],
      build: {
        label: '班次',
        summary: '地区选择',
        configuration: 'config.json',
        components: [
          {
            id: 'client',
            source: ['source.html', 'notes.txt'],
            artifact: 'index.html',
            recipe: 'build.mjs',
          },
          {
            id: 'server',
            source: ['@api/records.json'],
            artifact: '@api/data.json',
            recipe: 'build.mjs',
          },
        ],
      },
      probes: [
        {
          base: 'http://127.0.0.1:' + server.address().port,
          combination: 'station',
          bindings: [
            { kind: 'asset', id: 'client', path: '/' },
            {
              kind: 'service',
              id: 'server',
              path: '/records',
              header: 'X-Build',
              instance: 'X-Instance',
            },
          ],
          tests: [
            { kind: 'http', check: 'records', path: query, status: 200, assertions },
            {
              kind: 'browser',
              check: 'screen',
              path: '/',
              expectedRequest: query,
              responseAssertions: assertions,
              steps: [
                { action: 'click', selector: '#next' },
                { action: 'wait', selector: 'output[data-done]' },
              ],
              assertions: [{ selector: 'output', values: ['north'] }],
            },
          ],
        },
      ],
    },
  };
  if (extraAsset) {
    profile.plan.build.components.push({
      id: 'sidebar',
      source: ['sidebar-source.js'],
      artifact: 'sidebar.js',
      recipe: 'build.mjs',
    });
    profile.plan.probes[0].bindings.push({ kind: 'asset', id: 'sidebar', path: '/sidebar.js' });
  }
  writeFileSync(path, JSON.stringify(profile), { mode: 0o600 });
  const work = await serve({
    db: database,
    project: 'local',
    team: false,
    roots: [root, linked],
    personal: { state: dir },
    delivery: { profile: path, scope: dir },
  });
  t.after(() => work.close());
  const browser = await chromium.launch({ executablePath });
  const errors = [],
    posts = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const page = await browser.newPage({ viewport: { width, height: 870 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.method() === 'POST')
      posts.push([new URL(r.url()).pathname.split('/').pop(), r.postDataJSON()]);
  });
  await page.goto(work.url);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const input = page.getByLabel('你希望用户能做什么？');
  await input.fill(goal);
  const preview = async () => {
    await button('先复现再改').click();
    await button('只复现，不修改').waitFor();
  };
  const unchanged = async () => {
    assert.equal((await api.list({})).items.length, 0);
    assert.equal(read(root, 'source.html'), html);
    assert.equal(read(linked, 'records.json'), clean ? filtered : original);
    assert.equal(read(root, 'notes.txt'), 'stable');
    assert(!posts.some(([name]) => ['begin', 'run'].includes(name)));
  };
  const shot = async (name) => {
    assert(
      await page
        .getByRole('dialog')
        .evaluate(
          (d) =>
            d.scrollWidth <= d.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
    );
    if (process.env.CLINX_SCREENSHOTS)
      await page.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'reproduce-' + name + '.png'),
      });
  };
  return { page, button, api, root, linked, input, preview, unchanged, shot, posts, read, hits };
}

test(
  'linked reproduction is a separate grant and only the chosen source files reach the real editor',
  live,
  async (t) => {
    const { page, button, api, root, linked, preview, unchanged, shot, posts, read, hits } =
      await setup(t);
    await preview();
    assert.deepEqual(hits, []);
    await shot('preview-390');
    const dialog = page.getByRole('dialog');
    assert((await dialog.innerText()).includes('点击 #next'));
    assert((await dialog.innerText()).includes('本机资源　/、/records'));
    assert((await dialog.innerText()).includes('每项检查前后还会用 GET 核对运行版本'));
    await page.keyboard.press('Enter');
    assert.deepEqual(hits, []);
    await button('取消').click();
    await unchanged();
    await preview();
    await button('只复现，不修改').click();
    await page.locator('[data-reproduce-status="suggested"]').waitFor();
    assert((await dialog.innerText()).includes('页面请求缺少 district'));
    assert((await dialog.innerText()).includes('按预期参数直连仍失败'));
    assert.equal(await page.locator('[data-reproduce-check][data-check-state="fail"]').count(), 2);
    assert(hits.includes(query) && hits.includes('/records'));
    await unchanged();
    await shot('results-390');
    const choice = (file) =>
      page.locator('[data-reproduce-file="' + file + '"]').getByRole('checkbox');
    assert.equal(await page.locator('[data-reproduce-file]').count(), 3);
    for (const path of ['notes.txt', 'source.html', '@api/records.json'])
      await choice(path).uncheck();
    assert(await button('核对本次修改').isDisabled());
    await choice('source.html').check();
    await button('核对本次修改').click();
    const approve = button('保存并授权本次交付');
    await approve.waitFor();
    const calls = hits.length;
    assert.deepEqual(await dialog.locator('.linked-project li code').allTextContents(), [
      'source.html',
      'index.html',
      '@api/data.json',
    ]);
    await button('返回调整范围').click();
    assert(await choice('source.html').isChecked());
    assert(!(await choice('@api/records.json').isChecked()));
    assert(!(await choice('notes.txt').isChecked()));
    await choice('@api/records.json').check();
    await button('核对本次修改').click();
    await approve.waitFor();
    assert.equal(calls, hits.length);
    assert.deepEqual(
      posts.filter(([name]) => name === 'reproduce-plan').map(([, body]) => body.edits),
      [['source.html'], ['source.html', '@api/records.json']],
    );
    const files = await dialog.locator('.linked-project li code').allTextContents();
    assert.deepEqual(files, ['source.html', 'index.html', '@api/records.json', '@api/data.json']);
    await unchanged();
    await shot('authorize-390');
    await approve.click();
    await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
    const comparison = page.locator('.reproduce-comparison');
    await comparison.waitFor();
    assert.equal(await comparison.getAttribute('data-comparison'), 'current');
    const delta = await comparison.innerText();
    assert.match(delta, /修改前 → 本轮检查/);
    assert.match(delta, /页面请求缺少 district/);
    assert.match(delta, /接口直连失败/);
    assert.match(delta, /仍需人工体验和验收/);
    assert.doesNotMatch(delta, /https?:|north|south|\/records\?/);
    assert.equal(await comparison.getByText('本轮通过', { exact: true }).count(), 2);
    assert(await comparison.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    assert.equal(read(root, 'source.html'), fixedHtml);
    assert.equal(read(linked, 'records.json'), filtered);
    assert.equal(read(root, 'notes.txt'), 'stable');
    assert.deepEqual(
      posts.filter(([name]) => ['begin', 'run'].includes(name)).map(([name]) => name),
      ['begin'],
    );
    const result = await api.result(posts.find(([name]) => name === 'begin')[1].work);
    assert.equal(result.accepted, false);
    for (const key of ['screen', 'records'])
      assert.equal(result.cells.find((c) => c.check === key).state, 'pass');

    const corrupt = async (change) => {
      await page.route(
        '**/api/delivery/status?*',
        async (route) => {
          const response = await route.fetch(),
            json = await response.json();
          change(json.delivery);
          await route.fulfill({ response, json });
        },
        { times: 1 },
      );
      await page.reload();
      await comparison.waitFor();
      assert.equal(await comparison.getAttribute('data-comparison'), 'unknown');
      assert.match(await comparison.innerText(), /未能比较/);
      assert.doesNotMatch(await comparison.innerText(), /本轮通过|district/);
    };
    await corrupt((job) => {
      job.stillCurrent = false;
    });
    await corrupt((job) => {
      job.reproduction.differences[0].combination = 'other';
    });
    await corrupt((job) => {
      job.rounds.at(-1).checks.pop();
    });
    await corrupt((job) => {
      job.rounds.at(-1).candidate = job.reproduction.candidate;
    });
    await corrupt((job) => {
      job.observations.pop();
    });
    await corrupt((job) => {
      job.current.evidence = 'a'.repeat(64);
    });
    await corrupt((job) => {
      job.revision += 1;
    });
    await page.reload();
    await page.locator('[data-comparison="current"]').waitFor();
    if (process.env.CLINX_SCREENSHOTS)
      await comparison.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'comparison-390.png'),
      });
  },
);

test(
  'lost reproduction response is read by its original request and a passing site cannot offer edits',
  live,
  async (t) => {
    const { page, button, preview, unchanged, shot, posts, hits } = await setup(t, {
      clean: true,
      width: 1280,
    });
    await page.route('**/api/delivery/reproduce', async (route) => {
      const response = await route.fetch();
      assert(response.ok());
      await route.abort('connectionreset');
    });
    await preview();
    await button('只复现，不修改').click();
    await button('查询原复现结果').waitFor();
    const calls = hits.length;
    assert(calls >= 2);
    await button('查询原复现结果').click();
    await page.locator('[data-reproduce-status="clear"]').waitFor();
    assert.equal(await button('核对本次修改').count(), 0);
    await shot('clear-1280');
    assert.equal(hits.length, calls);
    assert.deepEqual(
      posts.map(([name]) => name),
      ['reproduce-preview', 'reproduce', 'reproduce-result'],
    );
    assert.deepEqual(posts[1][1], posts[2][1]);
    await button('关闭').click();
    await unchanged();
  },
);

test(
  'expired, changed, or mismatched reproduction receipts never reach an editor',
  live,
  async (t) => {
    const { page, button, preview, input, posts, hits, unchanged } = await setup(t);
    const fault = async (operation, change) =>
      page.route(
        '**/api/delivery/' + operation,
        async (route) => {
          const response = await route.fetch(),
            json = await response.json();
          change(json);
          await route.fulfill({ response, json });
        },
        { times: 1 },
      );
    await fault('reproduce-preview', (json) => {
      json.dossier.expiresAt = Date.now() - 100;
      json.approval = digest(json.dossier);
    });
    await button('先复现再改').click();
    await page.getByText(/本次复现已过期/).waitFor();
    assert.equal(await button('只复现，不修改').count(), 0);
    assert.deepEqual(hits, []);
    await preview();
    await input.evaluate((node) => {
      node.value += ' 变化';
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await button('只复现，不修改').click();
    await page
      .getByRole('dialog')
      .getByText(/输入或工程已变化/)
      .waitFor();
    assert.deepEqual(hits, []);
    await button('取消').click();
    await input.fill(goal);
    await fault('reproduce', (json) => {
      json.report.recommendation.edits.push('editor.mjs');
      json.digest = digest(json.report);
    });
    await preview();
    await button('只复现，不修改').click();
    await page
      .getByRole('dialog')
      .getByText(/复现回执与目标/)
      .waitFor();
    assert.equal(await button('只复现，不修改').count(), 0);
    assert.equal(await button('核对本次修改').count(), 0);
    assert.equal(posts.filter(([name]) => name === 'reproduce').length, 1);
    assert(!posts.some(([name]) => name === 'reproduce-plan'));
    await unchanged();
  },
);

test('stopping a pending reproduction invalidates even undelivered requests', live, async (t) => {
  const { page, button, preview, unchanged, hits, posts } = await setup(t);
  const { promise, resolve } = Promise.withResolvers();
  await page.route('**/api/delivery/reproduce', async (route) => {
    await promise;
    await route.continue();
  });
  await preview();
  await button('只复现，不修改').click();
  try {
    await page.keyboard.press('Escape');
    await button('停止复现').click();
    await page
      .getByRole('dialog')
      .getByText(/已请求停止/)
      .waitFor();
    assert(await button('取消').isDisabled());
  } finally {
    resolve();
  }
  await page
    .getByRole('dialog')
    .getByText(/本次复现已停止/)
    .waitFor();
  assert.equal(await button('核对本次修改').count(), 0);
  assert.deepEqual(
    posts.map(([name]) => name),
    ['reproduce-preview', 'reproduce', 'reproduce-stop'],
  );
  assert.deepEqual(posts[1][1], posts[2][1]);
  assert.deepEqual(hits, []);
  await button('取消').click();
  await unchanged();
});

test('an unverified running version reports the gap without a path to editing', live, async (t) => {
  const { page, button, preview, unchanged } = await setup(t, { stale: true });
  await preview();
  await button('只复现，不修改').click();
  const panel = page.locator('[data-reproduce-status="uncertain"]');
  await panel.waitFor();
  assert((await panel.locator('[data-check-state="unknown"]').count()) > 0);
  assert.match(await panel.locator('h3').innerText(), /运行版本尚未核实/);
  assert.equal(await button('核对本次修改').count(), 0);
  assert.equal(await button('保存并授权本次交付').count(), 0);
  await button('关闭').click();
  await unchanged();
});

test('a valid plan for a broader choice cannot grant the omitted file', live, async (t) => {
  const { page, button, preview, unchanged } = await setup(t);
  await preview();
  await button('只复现，不修改').click();
  await page.locator('[data-reproduce-file="notes.txt"]').getByRole('checkbox').uncheck();
  await page.route('**/api/delivery/reproduce-plan', async (route) => {
    const selection = route.request().postDataJSON();
    const response = await route.fetch({
      postData: { ...selection, edits: [...selection.edits, 'notes.txt'] },
    });
    assert(response.ok());
    await route.fulfill({ response });
  });
  await button('核对本次修改').click();
  await page
    .getByRole('dialog')
    .getByText(/复现回执与目标/)
    .waitFor();
  assert.equal(await button('保存并授权本次交付').count(), 0);
  assert(await button('核对本次修改').isDisabled());
  await button('取消').click();
  await unchanged();
});

test(
  'changing only the service leaves the uncorrected page visible alongside a passing direct check',
  live,
  async (t) => {
    const { page, button, root, linked, preview, read } = await setup(t, { width: 1280 });
    await preview();
    await button('只复现，不修改').click();
    for (const path of ['source.html', 'notes.txt'])
      await page
        .locator('[data-reproduce-file="' + path + '"]')
        .getByRole('checkbox')
        .uncheck();
    await button('核对本次修改').click();
    await button('保存并授权本次交付').click();
    const rows = page.locator('[data-comparison="current"] .line');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    assert.match(await rows.filter({ hasText: '页面请求缺少 district' }).innerText(), /本轮未通过/);
    assert.match(await rows.filter({ hasText: '接口直连失败' }).innerText(), /本轮通过/);
    assert.equal(read(root, 'source.html'), appHtml);
    assert.equal(read(linked, 'records.json'), filtered);
  },
);

test(
  'a failed request without a unique external script is distinguished from a version gap',
  live,
  async (t) => {
    const { page, button, preview, unchanged } = await setup(t, { extraAsset: true });
    await preview();
    await button('只复现，不修改').click();
    const panel = page.locator('[data-reproduce-status="uncertain"]');
    await panel.waitFor();
    assert.match(await panel.locator('h3').innerText(), /已复现请求错误，尚未确定发起请求的脚本/);
    assert.equal(await panel.locator('[data-check-state="fail"]').count(), 2);
    assert.equal(await button('核对本次修改').count(), 0);
    await unchanged();
  },
);
