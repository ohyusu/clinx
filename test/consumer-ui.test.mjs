import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { inspectionForAction } from '../web/consumer.js';
import { bytesHash, digest, newId } from '../dist/identity.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { serve } from '../dist/server.js';
import { Workspace } from '../dist/task.js';
import { content, deliver, goal, open, personal, request, target } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = { skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE for Chromium' };
const cases = {
  page: '选择区域，再打开第二页',
  wrong: '检查第二页总数的类型',
  longer: '检查第二页是否多出班次',
  shorter: '检查第二页是否缺少班次',
  render: '检查总数的显示',
  repeat: '同次操作请求两遍',
  ok: '保持选择，正常翻页',
  unchecked: '只检查请求和显示',
};
const expectedRequest = '/rows?page=2&district=sample-north';
const html = `<!doctype html><select><option>all</option><option>sample-north</option></select>
${Object.keys(cases)
  .map((id) => `<button id="${id}">${id}</button>`)
  .join('')}
<output></output><script>
const out = document.querySelector('output');
document.onclick = async ({target}) => {
  if (target.tagName !== 'BUTTON') return;
  const mode = target.id;
  const read = () => fetch(mode === 'page' ? '/rows?page=2&private-extra=xyz' : '${expectedRequest}',
    {headers:{'X-Example': mode}}).then(r => r.json());
  const {total} = await read();
  if (mode === 'repeat') await read();
  if (mode === 'render') document.querySelector('select').selectedIndex = 0;
  out.textContent = mode === 'render' ? 'incorrect-sample' : total;
  out.dataset.done = 'yes';
};
</script>`;

async function fixture(t, both = false) {
  const { database: db, api } = await personal(t);
  const server = await serve({ db, project: 'local', team: false });
  t.after(() => server.close());
  let page = html;
  const app = createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    res.writeHead(200, { 'X-Build': digest('first'), 'X-Instance': 'sample' });
    const mode = req.headers['x-example'];
    const rows = Array(mode === 'longer' ? 4 : mode === 'shorter' ? 1 : 2).fill('undisclosed-row');
    res.end(JSON.stringify({ total: mode === 'wrong' || (both && !mode) ? '2' : 2, rows }));
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => {
    app.closeAllConnections();
    app.close();
  });
  const criteria = [
    ...Object.entries(cases).map(([id, when]) => ({
      ...goal.checks[0],
      id,
      when,
      expect: id === 'longer' || id === 'shorter' ? '本页班次数与预期一致' : '显示区域内的班次总数',
    })),
    goal.checks[1],
  ];
  const work = await open(api, {
    ...goal,
    title: '翻页后保留所选区域',
    detail: '切换区域后，列表和总数应始终对应所选区域。',
    restrictions: ['仅在本机预览'],
    checks: criteria,
    combinations: [{ ...goal.combinations[0], checks: criteria.map((c) => c.id) }],
  });
  const build = content();
  build.components.push({ ...build.components[0], id: 'document', artifact: bytesHash(html) });
  let receipt = await deliver(api, work, build);
  const assertions = [
    { field: ['total'], is: 2 },
    { field: ['rows'], length: 2 },
  ];
  const run = async (checks) => {
    const plan = {
      work: 'w',
      rev: receipt.rev,
      candidate: receipt.candidate,
      window: receipt.window,
      combination: 'local',
      base: 'http://127.0.0.1:' + app.address().port,
      bindings: [
        { kind: 'asset', id: 'document', path: '/' },
        { kind: 'service', id: 'app', path: '/rows', header: 'X-Build', instance: 'X-Instance' },
      ],
      tests: [
        { kind: 'http', check: 'query', path: expectedRequest, status: 200, assertions },
        ...checks.map((check) => ({
          kind: 'browser',
          check,
          path: '/',
          expectedRequest,
          ...(check === 'unchecked' ? {} : { responseAssertions: assertions }),
          steps: [
            { action: 'select', selector: 'select', value: 'sample-north' },
            { action: 'click', selector: '#' + check },
            { action: 'wait', selector: 'output[data-done]' },
          ],
          assertions: [{ selector: 'output', values: ['2'] }],
        })),
      ],
    };
    const preview = await previewProbe(api, plan);
    const result = await runProbe(api, plan, preview.digest, newId());
    receipt = result.receipt;
  };
  await run(both ? ['page'] : Object.keys(cases));
  return {
    url: server.url,
    result: () => api.result('w'),
    expected: receipt,
    async afterExpiry() {
      const later = Date.now() + goal.freshnessSeconds * 1000 + 1;
      return new Workspace(db, 'local', { mode: 'personal' }, () => later).result('w');
    },
    async changePage() {
      page += '\n';
      receipt = await api.apply(
        request('restart', { ...target(receipt), reason: 'Check another build' }),
      );
      await run(['ok']);
    },
  };
}

test(
  'browser comparison identifies the differing step on phone, desktop and in review',
  live,
  async (t) => {
    const service = await fixture(t);
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(service.url).origin,
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    const reads = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (req) => {
      if (req.method() !== 'GET') errors.push(req.method());
      if (req.url().includes('/inspection/')) reads.push(new URL(req.url()).pathname);
    });
    await page.goto(service.url);
    // This is the only work and it is assigned to the current reviewer.
    // Exercise the real entry after the home page moves it out of recent work.
    await page.getByRole('heading', { name: '手头工作' }).waitFor();
    const entry = page.getByRole('link', { name: /翻页后保留所选区域/ });
    await entry.waitFor();
    assert.equal(await entry.count(), 1);
    await entry.click();
    assert.equal(new URL(page.url()).hash, '#work/w');
    const top = page.locator('.accent .consumer');
    const panel = (key) =>
      page
        .locator('section.entry')
        .filter({ has: page.getByRole('heading', { name: cases[key], exact: true }) })
        .locator('.consumer');
    const fit = async () => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    const capture = async (name) => {
      if (process.env.CLINX_SCREENSHOTS)
        await page
          .locator('.accent')
          .screenshot({ path: join(process.env.CLINX_SCREENSHOTS, name + '.png') });
    };
    await top.getByText('选项保留，请求缺少 district').waitFor();
    await top.locator('summary').focus();
    await page.keyboard.press('Enter');
    await top.locator('dl').waitFor();
    const noteButton = page.getByRole('button', { name: '查看排查说明' });
    assert.equal(await noteButton.count(), 1);
    assert.deepEqual(reads, []);
    const comparison = await top.innerText();
    assert.match(comparison, /缺少 district，多出 1 个参数 · HTTP 200/);
    assert.match(comparison, /请求不符，未核对/);
    assert.match(comparison, /最终选项与最后一次选择一致/);
    assert.match(comparison, /通过 · query #/);
    assert.match(comparison, /2 项与本版一致/);
    assert.doesNotMatch(
      await page.locator('main').textContent(),
      /private-extra|incorrect-sample|sample-north|undisclosed-row/,
    );
    await panel('wrong').getByText('同次直连通过，浏览器收到的响应不符').waitFor();
    await panel('wrong').getByText('total 应为数字，收到字符串').waitFor();
    for (const [key, issue] of [
      ['longer', 'rows 数组过长'],
      ['shorter', 'rows 数组过短'],
    ]) {
      const section = panel(key);
      assert.equal(
        await section.locator('summary strong').innerText(),
        '同次直连通过，浏览器响应中的 ' + issue,
      );
      assert.equal(await section.locator('dd.difference').innerText(), issue);
      await section.getByText(/通过 · query #/).waitFor();
    }
    await panel('render').getByText('浏览器响应符合预期，页面显示不符').waitFor();
    await panel('render').getByText('最终选项与最后一次选择不同').waitFor();
    await panel('repeat')
      .locator('summary')
      .getByText(/无法确定/)
      .waitFor();
    await panel('ok').locator('summary').click();
    await panel('ok')
      .getByText(/通过 · query #/)
      .waitFor();
    await panel('unchecked').locator('summary').click();
    await panel('unchecked').getByText('未设置检查').waitFor();
    await panel('unchecked').getByText('无适用对照').waitFor();
    for (const width of [1180, 360]) {
      await page.setViewportSize({ width, height: 850 });
      await fit();
      await capture('consumer-request-' + width);
      await page.getByRole('button', { name: '逐项审阅' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('选项保留，请求缺少 district').waitFor();
      assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
      assert.equal(await dialog.locator('input:checked').count(), 0);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
    const noteURL = '/api/works/w/inspection/local/page';
    const issued = page.waitForResponse((r) => new URL(r.url()).pathname === noteURL);
    await noteButton.press('Enter');
    const note = await (await issued).json();
    await page.getByRole('heading', { name: '带回原会话排查' }).waitFor();
    const full = page.getByLabel('交接说明全文');
    assert(await full.evaluate((el) => el.readOnly));
    assert.equal(await full.inputValue(), note.text);
    assert.equal(note.candidate, service.expected.candidate);
    assert.equal(note.event, service.expected.seq);
    assert.match(note.text, /只读排查/);
    assert.match(note.text, /缺少 district/);
    assert.match(note.text, /按预期条件直连 query · 通过/);
    assert.doesNotMatch(note.text, /private-extra|sample-north|incorrect-sample|127\.0\.0\.1/);
    assert.deepEqual(reads, [noteURL]);
    await page.getByRole('button', { name: '复制说明' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), note.text);
    // A well-formed excerpt for another event must not enter the copy dialog.
    const { digest: _, ...other } = note;
    other.event += 1;
    await page.route(
      '**' + noteURL,
      (route) => route.fulfill({ json: { ...other, digest: digest(other) } }),
      { times: 1 },
    );
    await noteButton.click();
    await page.getByText(/排查说明与本次记录不符/).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await service.changePage();
    await page.reload();
    await top.getByText('加载的 document 与本版不同').waitFor();
    await top.locator('summary').press('Space');
    await top.getByText('无适用对照').waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /请求缺少 district/);
    await fit();
    await capture('consumer-version-360');
    // Version drift can still block review after the individual observation expires.
    // No applicable observations remain to trigger the ordinary expiration timer.
    const expired = await service.afterExpiry();
    assert.equal(expired.action, 'check-components');
    assert(!expired.cells.some((c) => c.inspection));
    await page.route('**/api/works/w/result', (route) => route.fulfill({ json: expired }));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await top.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: '先核对实际加载的版本' }).waitFor();
    assert.equal(await noteButton.count(), 0);
    assert.deepEqual(errors, []);
  },
);

test('a paired diagnosis requires the selected request and the directly comparable failed check', () => {
  const web = {
    combination: 'local',
    check: 'page',
    state: 'fail',
    criterion: { subject: 'web', category: 'required' },
    inspection: {
      event: 7,
      focus: 'request',
      trace: { direct: 'query', request: 'absent' },
      direct: { check: 'query', event: 7, outcome: 'fail' },
    },
  };
  const service = {
    combination: 'local',
    check: 'query',
    state: 'fail',
    criterion: { subject: 'api', category: 'protect' },
    facts: [{ event: 7, outcome: 'fail', method: 'automated' }],
  };
  const select = (...cells) => inspectionForAction({ action: 'trace-both', cells });
  assert.equal(select(web, service), web);
  for (const peer of [
    { ...service, check: 'another' },
    { ...service, combination: 'another' },
    { ...service, state: 'conflict' },
    { ...service, criterion: { ...service.criterion, category: 'explore' } },
    { ...service, facts: [{ ...service.facts[0], event: 8 }] },
  ])
    assert.equal(select(web, peer), undefined);
  for (const cell of [
    { ...web, state: 'pass' },
    { ...web, criterion: { ...web.criterion, category: 'explore' } },
    { ...web, inspection: { ...web.inspection, event: 6 } },
    { ...web, inspection: { ...web.inspection, focus: 'components' } },
    { ...web, inspection: { ...web.inspection, trace: { direct: 'query', request: 'ambiguous' } } },
    {
      ...web,
      inspection: { ...web.inspection, trace: { direct: 'another', request: 'different' } },
    },
    { ...web, inspection: { ...web.inspection, direct: undefined } },
  ]) {
    assert.equal(select(cell, service), undefined);
    assert.equal(select(cell, web, service), web);
  }
});

test(
  'the first screen shows both failed checks without inferring a cause or exposing values',
  live,
  async (t) => {
    const service = await fixture(t, true);
    const result = await service.result();
    assert.equal(result.action, 'trace-both');
    assert.equal(inspectionForAction(result)?.check, 'page');
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(10000);
    const writes = [];
    page.on('request', (req) => {
      if (req.method() !== 'GET') writes.push(req.method());
    });
    await page.goto(service.url);
    await page.getByRole('link', { name: /翻页后保留所选区域/ }).click();
    const first = page.locator('.accent');
    await first.getByRole('heading', { name: '页面请求与接口直连均未通过' }).waitFor();
    const summary = first.locator('.consumer summary');
    assert.match(await summary.innerText(), /页面请求缺少 district，多出 1 个参数。/);
    assert.match(await summary.innerText(), /按预期参数直连仍失败。/);
    assert.match(await summary.innerText(), /local\/page 与 local\/query/);
    assert.doesNotMatch(
      await first.innerText(),
      /先核对服务|private-extra|sample-north|undisclosed-row/,
    );
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.CLINX_SCREENSHOTS)
      await first.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'consumer-both-390.png'),
      });
    await summary.click();
    await first.getByText(/失败 · query #/).waitFor();
    await first.getByText(/无法判断两者的先后或因果关系/).waitFor();
    assert.deepEqual(writes, []);
  },
);
