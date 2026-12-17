import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { bytesHash } from '../dist/identity.js';
import { personal, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 120000,
  skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE for flow setup',
};
const goal = '按 north 筛选班次后点下一页出现了其他地区的数据，请修好并保留未筛选的结果。';
const request = '/departures?region=north&page=2';
const correct = { page: 2, rows: ['北桥', '北站'] },
  all = { page: 2, rows: ['北桥', '南湾'] };
const siteHtml = `<!doctype html><html><head><meta charset="UTF-8"><title>班次</title></head><body>
<label>地区 <select id="region"><option value="">全部</option><option value="north">north</option></select></label>
<output id="regionLabel"></output><ul id="stations"></ul><output id="page"></output><button id="next" type="button">下一页</button>
<script>
const region=document.querySelector('#region'),next=document.querySelector('#next');
async function load(page){
  next.disabled=true; region.disabled=true;
  const query=new URLSearchParams();
  if(region.value && page===1)query.set('region',region.value);
  query.set('page',page);
  const res=await fetch('/departures?'+query,{headers:{'X-View':'list'}});
  const data=await res.json();
  document.querySelector('#stations').replaceChildren(...data.rows.map(value=>{
   const item=document.createElement('li'),name=document.createElement('b');
   const badge=document.createElement('small');badge.textContent='可预订';
   name.textContent=value;item.append(name,badge);return item;
  }));
  document.querySelector('#page').textContent='第 '+data.page+' 页';
  document.querySelector('#regionLabel').textContent=(region.value||'全部')+' · 站点';
  next.disabled=page===2;
  region.disabled=false;
}
region.onchange=()=>load(1);next.onclick=()=>load(2);load(1);
</script></body></html>`;
const fixed = siteHtml.replace(' && page===1', '');
const version = 'export const filter=false;',
  corrected = 'export const filter=true;';
const editor = `import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
let input='';for await (const chunk of process.stdin)input+=chunk;
const {writable,links,reproduction}=JSON.parse(input);
if(!reproduction||reproduction.action!=='trace-both'||!writable.includes('index.html')||!writable.includes('@api/server.mjs')||writable.length!==2)throw Error('unexpected grant');
writeFileSync('index.html',readFileSync('index.html','utf8').replace(' && page===1',''));
writeFileSync(join(links[0].root,'server.mjs'),'export const filter=true;');`;

// The request, response and list are correct on both sites. Only opening
// the first record distinguishes the displayed station from its identity.
const fixIdentity = `import {readFileSync,writeFileSync} from 'node:fs';
let input='';for await(const chunk of process.stdin)input+=chunk;
const {writable,reproduction}=JSON.parse(input);
if(writable.length!==1||writable[0]!=='index.html'||reproduction?.differences?.[0]?.focus!=='outcome')throw Error('Expected a page-only result correction');
writeFileSync('index.html',readFileSync('index.html','utf8').replace('region.value&&false','region.value&&true'));`;
function withOutcomes(trusted) {
  return fixed
    .replace('<script>', '<output id="ticket">—</output><output id="zone">—</output><script>')
    .replace('data.rows.map(value=>', 'data.rows.map((value,index)=>')
    .replace(
      'return item;',
      `
   if(page===2){
     const show=document.createElement('button');
     show.id='view'+index;show.type='button';show.textContent='查看'+value;
     show.onclick=()=>{
       document.querySelector('#ticket').textContent=index===0?(region.value&&TRUSTED?'N07':'S07'):'S12';
       document.querySelector('#zone').textContent=value;
     };
     item.append(show);
     if(index===0){
       const extra=document.createElement('button');
       extra.id='extra';extra.type='button';extra.textContent=TRUSTED?'参考信息':'附加信息';
       item.append(extra);
     }
   }
   return item;`.replaceAll('TRUSTED', String(trusted)),
    );
}
async function setup(t, reference, width, clean = false, detail = goal, outcomes = false) {
  const documentText = outcomes ? withOutcomes(false) : clean ? fixed : siteHtml;
  const { database, dir, api } = await personal(t);
  const root = realpathSync(temp(t)),
    service = realpathSync(temp(t)),
    profile = join(realpathSync(temp(t)), 'profile.json');
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'edit.mjs'), outcomes ? fixIdentity : editor);
  writeFileSync(join(root, 'index.html'), documentText);
  writeFileSync(join(service, 'server.mjs'), clean ? corrected : version);
  const html = () => readFileSync(join(root, 'index.html'), 'utf8');
  const program = () => readFileSync(join(service, 'server.mjs'), 'utf8');
  const calls = [];
  const address = async (trusted) => {
    const server = createServer((req, res) => {
      calls.push([trusted, req.url]);
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/')
        return res
          .writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
          .end(trusted ? (outcomes ? withOutcomes(true) : fixed) : html());
      if (url.pathname !== '/departures') return res.writeHead(404).end();
      const second = url.searchParams.get('page') === '2';
      const serverText = trusted ? corrected : program();
      const filtered = url.searchParams.get('region') === 'north';
      const body = second
        ? filtered && serverText === corrected
          ? correct
          : all
        : { page: 1, rows: filtered ? ['北岭', '北湖'] : ['北岭', '西街'] };
      return res
        .writeHead(200, {
          'content-type': 'application/json',
          'X-Build': bytesHash(serverText),
          'X-Instance': trusted ? 'reference' : 'observed',
        })
        .end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return 'http://127.0.0.1:' + server.address().port + '/';
  };
  const site = await address(false);
  const options = {
    site,
    apiPath: '/departures',
    browser: executablePath,
    host: 'command',
    executable: process.execPath,
    editor: 'edit.mjs',
    ...(reference ? { reference: await address(true), save: profile } : {}),
  };
  const scope = {
    db: database,
    project: 'local',
    team: false,
    roots: [root, service],
    personal: { state: dir },
  };
  let work = await serve({ ...scope, site: options });
  t.after(() => work.close());
  const browser = await chromium.launch({ executablePath });
  const errors = [],
    posts = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const page = await browser.newPage({ viewport: { width, height: 870 } });
  page.setDefaultTimeout(18000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.method() === 'POST')
      posts.push([new URL(r.url()).pathname.split('/').pop(), r.postDataJSON()]);
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const input = page.getByLabel('你希望用户能做什么？');
  const sample = (name) => page.locator('[data-flow-sample="' + name + '"]');
  const check = page.getByRole('checkbox', { name: /我已核对筛选和未筛选/ });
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
        path: join(process.env.CLINX_SCREENSHOTS, 'flow-' + name + '-' + width + '.png'),
      });
  };
  const untouched = async () => {
    assert.equal(html(), documentText);
    assert.equal(program(), clean ? corrected : version);
    assert.equal((await api.list({})).items.length, 0);
    assert(!posts.some(([name]) => ['begin', 'run', 'reproduce'].includes(name)));
  };
  await page.goto(work.url);
  await input.fill(detail);
  await button('核对页面与接口').waitFor();
  assert(!(await button('先复现再改').isVisible()));
  assert(!(await button('核对本机交付').isVisible()));
  assert.deepEqual(calls, []);
  assert.deepEqual(posts, []);
  await untouched();
  const visit = async () => {
    await button('核对页面与接口').click();
    await button('试用两种操作').waitFor();
    await shot('select');
    const option = page.getByRole('combobox', { name: '筛选选项', exact: true });
    assert.match(await option.locator('option:checked').innerText(), /north/);
  };
  const trial = async () => {
    await visit();
    await button('试用两种操作').click();
    await sample('filtered').waitFor();
    await untouched();
    await shot('target');
    for (const name of ['filtered', 'control']) {
      assert(
        await sample(name)
          .locator('[data-flow-selector="#page"]')
          .getByRole('checkbox')
          .isChecked(),
      );
      assert(
        !(await sample(name)
          .locator('[data-flow-selector="#stations small"]')
          .getByRole('checkbox')
          .isChecked()),
      );
    }
    assert(!existsSync(profile));
    assert(await button('确认接入').isDisabled());
    assert.equal(await page.locator('[data-flow-file]').count(), 2);
    assert.equal(
      await sample('control').getByLabel('预期请求', { exact: true }).inputValue(),
      '/departures?page=2',
    );
  };
  return {
    page,
    button,
    input,
    sample,
    check,
    shot,
    untouched,
    visit,
    trial,
    posts,
    calls,
    html,
    program,
    profile,
    invalidate: () =>
      writeFileSync(join(root, 'index.html'), documentText + '<!-- another build -->'),
    reopen: async () => {
      await work.close();
      work = await serve({ ...scope, delivery: { profile, scope: dir } });
      await page.goto(work.url);
      await input.fill(detail);
      await button('先复现再改').waitFor();
    },
  };
}

test(
  'two local projects connect without a hand-written profile and require a separate trial and edit grant',
  live,
  async (t) => {
    const {
      page,
      button,
      input,
      sample,
      check,
      shot,
      untouched,
      visit,
      trial,
      posts,
      calls,
      html,
      program,
      profile,
    } = await setup(t, true, 390);
    await visit();
    await page.keyboard.press('Enter');
    assert(!posts.some(([name]) => name === 'try'));
    await button('取消').click();
    await untouched();
    await trial();
    const target = sample('filtered');
    assert.equal(await target.getByLabel('预期请求', { exact: true }).inputValue(), request);
    assert.deepEqual(
      JSON.parse(await target.getByLabel('预期 JSON', { exact: true }).inputValue()),
      correct,
    );
    assert(
      await target
        .locator('[data-flow-selector]')
        .filter({ hasText: '南湾' })
        .getByRole('checkbox')
        .isChecked(),
    );
    assert(calls.some(([reference, url]) => reference && url === request));
    await check.check();
    assert(await button('确认接入').isEnabled());
    const write = page.locator('[data-flow-file="@api/server.mjs"]').getByRole('checkbox');
    await write.uncheck();
    assert(!(await check.isChecked()));
    assert(await button('确认接入').isDisabled());
    await write.check();
    await check.check();
    await shot('connect');
    await button('确认接入').click();
    await button('只复现，不修改').waitFor();
    await untouched();
    const saved = JSON.parse(readFileSync(profile, 'utf8'));
    assert.equal(saved.plan.links[0].id, 'api');
    assert.deepEqual([...saved.plan.writable].sort(), ['@api/server.mjs', 'index.html']);
    const payload = posts.find(([name]) => name === 'connect')[1];
    assert.equal(payload.acceptCurrent, false);
    assert.match(await page.getByRole('dialog').innerText(), /点击 「下一页」/);
    assert.equal(payload.filtered.request, request);
    assert.equal('body' in payload.filtered, false);
    assert.deepEqual(JSON.parse(payload.filtered.bodyText), correct);
    assert(payload.filtered.texts.some((x) => x.values.join(',') === correct.rows.join(',')));
    assert(payload.control.texts.some((x) => x.values.join(',') === all.rows.join(',')));
    assert.notEqual(
      posts.find(([name]) => name === 'try')[1].request,
      posts.find(([name]) => name === 'observe')[1].request,
    );
    await button('取消').click();
    assert.equal(await input.inputValue(), goal);
    await button('先复现再改').click();
    await button('只复现，不修改').click();
    await page.locator('[data-reproduce-status="suggested"]').waitFor();
    await button('核对本次修改').click();
    await button('保存并授权本次交付').waitFor();
    assert.equal(html(), siteHtml);
    assert.equal(program(), version);
    await button('保存并授权本次交付').click();
    await page.locator('[data-comparison="current"]').waitFor();
    assert.equal(html(), fixed);
    assert.equal(program(), corrected);
    assert.equal(posts.filter(([name]) => name === 'begin').length, 1);
  },
);

test(
  'manual corrections retain exact JSON and never turn the same unfiltered request into a default expectation',
  live,
  async (t) => {
    const { page, button, sample, check, shot, untouched, trial, posts, profile } = await setup(
      t,
      false,
      1280,
    );
    await trial();
    const target = sample('filtered');
    await check.check();
    assert(await button('确认接入').isDisabled());
    await target.getByLabel('预期请求', { exact: true }).fill(request);
    const expected = target.getByLabel('预期 JSON', { exact: true });
    const raw = '{"page":2,"rows":["北桥","北站"],"key":9007199254740993}';
    await expected.fill(raw);
    const row = target.locator('[data-flow-selector]').filter({ hasText: '南湾' }).first();
    await row.locator('textarea').last().fill('北站');
    await check.check();
    await button('确认接入').click();
    await page.getByRole('alert').filter({ hasText: /JSON/ }).waitFor();
    assert.equal(await expected.inputValue(), raw);
    assert.equal(posts.find(([name]) => name === 'connect')[1].filtered.bodyText, raw);
    await untouched();
    assert(!existsSync(profile));
    await expected.fill(JSON.stringify(correct));
    await check.check();
    await shot('correct');
    await button('确认接入').click();
    await button('只复现，不修改').waitFor();
    await untouched();
    assert(!existsSync(profile));
    await button('取消').click();
    await page.reload();
    await button('先复现再改').waitFor();
  },
);

test('a lost trial response does not repeat the selected operations', live, async (t) => {
  const { page, button, visit, posts, untouched } = await setup(t, false, 390);
  await visit();
  await page.route('**/api/flow/try', async (route) => {
    const response = await route.fetch();
    assert(response.ok());
    await route.abort('connectionreset');
  });
  await button('试用两种操作').click();
  await page
    .getByRole('alert')
    .filter({ hasText: /试用结果未确认/ })
    .waitFor();
  assert(await button('试用两种操作').isDisabled());
  await page.keyboard.press('Enter');
  assert.equal(posts.filter(([name]) => name === 'try').length, 1);
  await button('取消').click();
  await untouched();
});

test(
  'keeping a healthy sample requires explicit consent despite key order, whitespace or edits to unselected text',
  live,
  async (t) => {
    const { page, button, sample, check, trial, posts, untouched } = await setup(
      t,
      false,
      390,
      true,
    );
    await trial();
    const target = sample('filtered');
    const accept = page.getByRole('checkbox', { name: /我确认当前筛选结果已正确/ });
    await accept.waitFor();
    await target
      .getByLabel('预期 JSON', { exact: true })
      .fill(' { "rows" : ["北桥","北站"], "page":2 } ');
    const extra = target.locator('[data-flow-selector="#stations small"]');
    await extra.getByRole('checkbox').check();
    await extra.locator('textarea').first().fill('修改过的提示');
    assert(!(await accept.isVisible()));
    await extra.getByRole('checkbox').uncheck();
    await check.check();
    assert(await accept.isVisible());
    assert(await button('确认接入').isDisabled());
    await accept.check();
    await check.check();
    await button('确认接入').click();
    await button('只复现，不修改').waitFor();
    assert.equal(posts.find(([name]) => name === 'connect')[1].acceptCurrent, true);
    await untouched();
  },
);

test(
  'an ambiguous filter rule is shown as two concrete recorded paths and requires explicit consent',
  live,
  async (t) => {
    const { page, button, check, trial, posts, shot, untouched } = await setup(
      t,
      true,
      390,
      false,
      '按地区筛选班次后翻页，继续只显示选中的地区。',
    );
    await trial();
    await check.check();
    await button('确认接入').click();
    const consent = page.getByRole('checkbox', { name: /本次直接按这两条操作核对/ });
    await consent.waitFor();
    const run = button('只复现，不修改');
    assert(await run.isDisabled());
    await untouched();
    await shot('confirm-rule');
    await consent.check();
    await run.click();
    await button('核对本次修改').waitFor();
    assert.equal(posts.find(([name]) => name === 'reproduce')[1].acceptRule, true);
    assert(!posts.some(([name]) => name === 'begin'));
  },
);

async function withButtons(t, reference, width) {
  const env = await setup(t, reference, width, true, goal, true);
  const { page, button, trial, posts, calls, sample } = env;
  await trial();
  const initial = calls.length;
  const original = sample('filtered').getByLabel('预期 JSON', { exact: true });
  const draft = JSON.stringify(correct);
  await original.fill(draft);
  const service = page.locator('[data-flow-file="@api/server.mjs"]').getByRole('checkbox');
  if (!reference) await service.uncheck();
  await page.getByText('继续核对点开后的结果', { exact: true }).click();
  const pick = async (name, label) => {
    const control = page.getByRole('combobox', { name, exact: true });
    if (reference)
      assert.equal(await control.locator('option').filter({ hasText: '附加信息' }).count(), 0);
    const value = await control.locator('option').filter({ hasText: label }).getAttribute('value');
    await control.selectOption(value);
    return Number(value);
  };
  const go = button('试用点开操作');
  assert(await go.isDisabled());
  const filtered = await pick('筛选后点开', '查看北桥');
  assert(await go.isDisabled());
  const control = await pick('未筛选时点开', '查看南湾');
  assert(await go.isEnabled());
  assert.equal(calls.length, initial);
  assert(!posts.some(([k]) => k === 'outcome'));
  assert(await button('确认接入').isDisabled());
  const section = (name) => page.locator('[data-flow-outcome="' + name + '"]');
  const choose = async (name, selector) => {
    const menu = section(name).getByRole('combobox', { name: '核对位置' });
    const value = await menu.locator('option').filter({ hasText: selector }).getAttribute('value');
    await menu.selectOption(value);
  };
  const inspect = async () => {
    await go.click();
    await section('filtered').waitFor();
    assert.equal(await service.isChecked(), reference);
    assert.equal(await original.inputValue(), draft);
    const requests = posts.filter(([k]) => k === 'outcome');
    assert.equal(requests.length, 1);
    assert.equal(requests[0][1].filtered, filtered);
    assert.equal(requests[0][1].control, control);
    await choose('filtered', '#ticket');
    await choose('control', '#ticket');
    assert.equal(await section('control').locator('textarea').inputValue(), 'S12');
  };
  return { ...env, go, choose, inspect, section, original, draft };
}
for (const [reference, width] of [
  [true, 390],
  [false, 1280],
])
  test(
    'opening a filtered record and the default record requires two independent approvals at ' +
      width +
      'px',
    live,
    async (t) => {
      const {
        button,
        check,
        posts,
        inspect,
        section,
        choose,
        page,
        shot,
        untouched,
        profile,
        reopen,
        html,
        program,
      } = await withButtons(t, reference, width);
      await inspect();
      const first = section('filtered'),
        second = section('control');
      const input = first.locator('textarea');
      const kept = second.getByRole('checkbox');
      assert.equal(await input.inputValue(), reference ? 'N07' : 'S07');
      assert.match(await first.innerText(), /S07/);
      assert(!(await first.getByRole('checkbox').isChecked()));
      assert(!(await kept.isChecked()));
      await kept.check();
      await first.getByRole('checkbox').check();
      await input.fill('N08');
      assert(!(await first.getByRole('checkbox').isChecked()));
      assert(await kept.isChecked());
      await choose('filtered', '#zone');
      await choose('filtered', '#ticket');
      assert.equal(await input.inputValue(), 'N08');
      await input.fill('N07');
      assert(!(await page.getByRole('checkbox', { name: /我确认当前筛选结果/ }).isVisible()));
      await check.check();
      assert(await button('确认接入').isDisabled());
      await first.getByRole('checkbox').check();
      assert(!(await check.isChecked()));
      await check.check();
      await first.scrollIntoViewIfNeeded();
      await shot('outcome');
      await button('确认接入').click();
      await button('只复现，不修改').waitFor();
      await untouched();
      const payload = posts.find(([k]) => k === 'connect')[1];
      assert.equal(payload.acceptCurrent, false);
      assert.notEqual(payload.trial, posts.find(([k]) => k === 'outcome')[1].trial);
      assert.deepEqual(payload.outcome.filtered.values, ['N07']);
      assert.deepEqual(payload.outcome.control.values, ['S12']);
      if (!reference) assert.deepEqual(payload.writable, ['index.html']);
      await button('取消').click();
      if (reference) {
        const plan = JSON.parse(readFileSync(profile, 'utf8')).plan;
        const paths = plan.probes[0].tests.filter((t) => t.kind === 'browser');
        assert.equal(paths.length, 2);
        assert.deepEqual(
          paths.map((t) => t.outcome.selector),
          ['#ticket', '#ticket'],
        );
        assert.deepEqual(
          paths.map((t) => t.outcome.button.label),
          ['查看北桥', '查看南湾'],
        );
        await reopen();
      } else {
        await page.reload();
        await page.getByLabel('你希望用户能做什么？').fill(goal);
      }
      await button('先复现再改').click();
      await button('只复现，不修改').click();
      await page
        .locator('[data-reproduce-check="consumer/filtered-page"][data-check-state="fail"]')
        .waitFor();
      assert.equal(
        await page.locator('[data-reproduce-check][data-check-state="pass"]').count(),
        3,
      );
      assert(!posts.some(([k]) => k === 'begin'));
      assert.deepEqual(await page.locator('[data-reproduce-file]').allTextContents(), [
        'index.html',
      ]);
      if (reference) {
        await button('核对本次修改').click();
        await button('保存并授权本次交付').click();
        const result = page.locator('[data-comparison="current"]');
        await result.waitFor({ timeout: 35000 });
        assert.match(await result.innerText(), /点开/);
        assert.equal(await result.getByText('本轮通过', { exact: true }).count(), 1);
        assert.equal(program(), corrected);
        assert.equal(
          html(),
          withOutcomes(false).replace('region.value&&false', 'region.value&&true'),
        );
      }
    },
  );
for (const wrong of [false, true])
  test(
    wrong
      ? 'a receipt for another result button cannot select an expectation'
      : 'losing the outcome receipt blocks both replay and fallback to list-only checks',
    live,
    async (t) => {
      const { page, go, button, posts, check, original, draft, untouched } = await withButtons(
        t,
        false,
        390,
      );
      await page.route('**/api/flow/outcome', async (route) => {
        const response = await route.fetch();
        assert(response.ok());
        if (!wrong) return route.abort('connectionreset');
        const json = await response.json();
        json.target.control.button.label = '另一个按钮';
        return route.fulfill({ response, json });
      });
      await go.click();
      await page
        .getByRole('alert')
        .filter({ hasText: /不会自动重试/ })
        .waitFor();
      assert.equal(await original.inputValue(), draft);
      await check.check();
      assert(await button('确认接入').isDisabled());
      assert.equal(await go.count(), 0);
      await page.keyboard.press('Enter');
      assert.equal(posts.filter(([k]) => k === 'outcome').length, 1);
      assert(!posts.some(([k]) => k === 'connect'));
      assert(
        !(await page
          .locator('[data-flow-file="@api/server.mjs"]')
          .getByRole('checkbox')
          .isChecked()),
      );
      await button('取消').click();
      await untouched();
    },
  );

test(
  'a changed page before opening a result invalidates this trial without another site visit',
  live,
  async (t) => {
    const { go, page, posts, calls, invalidate, button } = await withButtons(t, false, 390);
    const visits = calls.length;
    invalidate();
    await go.click();
    await page
      .getByRole('alert')
      .filter({ hasText: /不会自动重试/ })
      .waitFor();
    assert.equal(calls.length, visits);
    assert.equal(posts.filter(([op]) => op === 'outcome').length, 1);
    assert(await button('确认接入').isDisabled());
    assert.equal(await go.count(), 0);
  },
);
