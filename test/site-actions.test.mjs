import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { bytesHash, Fault } from '../dist/identity.js';
import { observeSite, replaySite } from '../dist/delivery/site-observe.js';
import {
  validResultText,
  validResultSelector,
  validButtonName,
  clickSiteButton,
  siteButtons,
} from '../dist/delivery/site-actions.js';
import { temp } from './helpers.mjs';

const browser = process.env.CLINX_TEST_DELIVERY_BROWSER || process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 60000,
  skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE for site button checks',
};
const timeout = () => AbortSignal.timeout(26000);
const heading = '<!doctype html><meta charset=utf-8><h1>Stations</h1><footer>Routes</footer>';
const controls = '<button>早班</button><button>晚班</button><button hidden>明天</button>';
const board =
  '<h3>Current</h3><h3 id="region">West</h3><div id="lines"><div><b>East</b></div><div><b>West</b></div></div>';
const code = `const [early,late,tomorrow]=document.querySelectorAll('button');
const title=document.querySelector('#region');
const lines=document.querySelectorAll('#lines b');
early.onclick=()=>{title.textContent='Morning';};
late.onclick=()=>{if(title.textContent!=='West')throw Error('Repeated');
title.innerHTML='Evening<br>West'; lines[0].textContent='West';lines[1].textContent='East';tomorrow.hidden=false};
tomorrow.onclick=()=>{title.textContent='Tomorrow';lines[0].textContent='North'};`;

async function fixture(t, body = controls + board, script = code) {
  const root = realpathSync(temp(t));
  const html = heading + body + '<script src="/work.js"></script>';
  const map = new Map([
    ['/', html],
    ['/work.js', script],
  ]);
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (!map.has(req.url)) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type':
        req.url === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
    });
    res.end(map.get(req.url));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const site = 'http://127.0.0.1:' + server.address().port + '/';
  const files = Array.from(map, ([path, value]) => {
    const file = path === '/' ? 'index.html' : path.slice(1);
    writeFileSync(join(root, file), value);
    return { path, file, hash: bytesHash(value) };
  });
  const observe = (steps, reviewed, authorize) =>
    observeSite({ site, browser, roots: [root], steps, reviewed, authorize }, timeout());
  return { hits, files, site, observe, map, root };
}
async function launch(t) {
  const instance = await chromium.launch({ executablePath: browser, headless: true });
  t.after(() => instance.close());
  return () => instance.newPage({ offline: true, serviceWorkers: 'block' });
}
const view = (obs, query) => obs.results.find((r) => r.selector === query)?.values;
const idle = () => {};

test('only short literal button labels and narrow structural selectors are valid', () => {
  for (const s of ['上一步', 'See later', 'Show list']) assert.equal(validButtonName(s), true);
  for (const s of [
    '',
    'Delete list',
    '确认支付',
    '删除',
    'Save',
    '保存更改',
    '1234',
    'Open\nmenu',
    ' Open',
    'Run',
    'a'.repeat(81),
    null,
  ])
    assert.equal(validButtonName(s), false, String(s));
  for (const s of ['section#near h2', 'h3#plan', 'div#lines b', 'footer', 'button#pick'])
    assert.equal(validResultSelector(s), true, s);
  for (const s of [
    'div b',
    'p:nth-of-type(2)',
    'body',
    '#rows',
    'section#secret b',
    'div#r  b',
    'div#r b,textarea',
    'script',
    'input',
    'button:visible',
    'div#1 b',
    null,
  ])
    assert.equal(validResultSelector(s), false, String(s));
  assert(validResultText('Short\nLabel'));
  for (const s of [
    '',
    'Evening\tWest',
    '联系方式 13812345678',
    'Pass\nword',
    'x@example.test',
    '1\n2\n3\n4',
  ])
    assert(!validResultText(s));
});

test(
  'each authorized step starts from the same reviewed page and leaves the next choice to the user',
  live,
  async (t) => {
    const { observe, site, files } = await fixture(t);
    const before = await observe();
    assert.deepEqual(before.buttons, ['早班', '晚班']);
    assert.deepEqual(view(before, 'h3#region'), ['West']);
    assert.deepEqual(view(before, 'div#lines b'), ['East', 'West']);
    assert(before.controls.every((c) => view(before, c.selector)?.[0] === c.text));
    const one = await observe(['晚班'], before);
    assert.deepEqual(one.buttons, ['早班', '晚班', '明天']);
    assert.deepEqual(view(one, 'h3#region'), ['Evening\nWest']);
    assert.deepEqual(view(one, 'div#lines b'), ['West', 'East']);
    const two = await observe(['晚班', '明天'], before);
    assert.deepEqual(view(two, 'h3#region'), ['Tomorrow']);
    assert.deepEqual(view(two, 'div#lines b'), ['North', 'East']);
    const next = await launch(t);
    const page = await next();
    const replay = await replaySite(page, site, files, ['晚班', '明天'], idle, timeout());
    assert.deepEqual(replay.results, two.results);
    assert.deepEqual(
      replay.verified,
      files.map(({ path, hash }) => ({ path, hash })),
    );
    await assert.rejects(observe(['明天'], before), { code: 'SITE_BUTTON' });
    await assert.rejects(observe(['晚班']), { code: 'SITE_STEPS' });
    await assert.rejects(observe(Array(6).fill('早班'), before), { code: 'SITE_STEPS' });
  },
);

test(
  'no form, link, duplicate, aria impersonation or disabled control is offered or clicked',
  live,
  async (t) => {
    const next = await launch(t);
    const page = await next();
    await page.setContent(
      heading +
        `
 <button>Now</button>
 <form id="f"><button type="button">Within</button></form>
 <button form="f">Outside</button>
 <a href="#x"><button>Link</button></a>
 <button>Same</button><button>Same</button>
 <button>Ghost</button><button hidden>Ghost</button>
 <button>Shadow</button><span role="button">Shadow</span>
 <span role="button">Fake</span>
 <button aria-label="North">South</button>
 <button aria-label="South">North</button>
 <button disabled>Busy</button><button aria-disabled="true">Wait</button>
 <button type="submit">Chosen</button>
 <button>Delete</button><button style="opacity:0">Invisible</button>
 <button style="display:none">Hidden</button>
 <script>window.called=0;document.addEventListener('click',()=>window.called++);</script>`,
    );
    assert.deepEqual(await siteButtons(page), ['Now']);
    for (const name of [
      'Within',
      'Outside',
      'Link',
      'Same',
      'Ghost',
      'Shadow',
      'Fake',
      'South',
      'North',
      'Busy',
      'Wait',
      'Chosen',
      'Delete',
      'Invisible',
      'Hidden',
    ]) {
      await assert.rejects(clickSiteButton(page, name, idle), { code: 'SITE_BUTTON' });
    }
    let allowed = 0;
    await assert.rejects(
      clickSiteButton(page, 'Now', () => {
        if (++allowed === 3) throw new Fault('STOPPED', 'Stopped', 409);
      }),
      { code: 'STOPPED' },
    );
    assert.equal(await page.evaluate(() => window.called), 0);
    await clickSiteButton(page, 'Now', idle);
    assert.equal(await page.evaluate(() => window.called), 1);
  },
);
test(
  'unreadable, mixed, duplicate, sensitive or oversized groups are omitted as a whole',
  live,
  async (t) => {
    const { observe } = await fixture(
      t,
      `<div id="available"><b>Yes</b><b>No</b></div>
 <div id="missing"><b>Yes</b><b hidden>No</b></div>
 <div id="large">` +
        '<b>Stop</b>'.repeat(13) +
        `</div>
 <div id="same"><b>Yes</b></div><div id="same"><b>No</b></div>
 <div id="hidden"><b>Yes</b><b aria-hidden="true">Other</b></div>
 <div id="number"><b>Yes</b><b>5551234</b></div>
 <div id="creds"><b>Yes</b><b>Secret</b></div>
 <div id="form"><b>Yes</b><b><input value="Private"></b></div>
 <div id="ready"><strong>Short<br>Line</strong></div>`,
      '',
    );
    const obs = await observe();
    assert.deepEqual(
      obs.results.filter((r) => r.selector.startsWith('div#')),
      [
        { selector: 'div#available b', values: ['Yes', 'No'] },
        { selector: 'div#ready strong', values: ['Short\nLine'] },
      ],
    );
  },
);
test(
  'after first load, even a same-origin static URL cannot be requested by a step',
  live,
  async (t) => {
    const script = `const buttons=document.querySelectorAll('button');
 buttons[0].onclick=()=>{const x=document.createElement('script');x.src='/late.js';document.body.append(x);};
 buttons[1].onclick=()=>{fetch('/service').catch(()=>{});};
 buttons[2].onclick=()=>{location.href='/';};
 buttons[3].onclick=()=>{location.hash='other';};
 buttons[4].onclick=()=>{document.body.innerHTML='';};`;
    const x = await fixture(
      t,
      '<button>Script</button><button>Read</button><button>Restart</button><button>Jump</button><button>Blank</button>',
      script,
    );
    writeFileSync(join(x.root, 'late.js'), '/* available locally */');
    x.map.set('/late.js', '/* available locally */');
    const obs = await x.observe();
    const next = await launch(t);
    for (const name of ['Script', 'Read', 'Restart', 'Jump']) {
      x.hits.length = 0;
      const page = await next();
      await assert.rejects(replaySite(page, x.site, x.files, [name], idle, timeout()));
      assert.deepEqual(x.hits, ['/', '/work.js']);
      await page.close();
    }
    await assert.rejects(x.observe(['Script'], obs));
    assert(!x.hits.includes('/late.js'));
    const noLabels = await replaySite(await next(), x.site, x.files, ['Blank'], idle, timeout());
    assert.deepEqual(noLabels.results, []);
  },
);

test(
  'nothing is clicked when a reviewed byte, the path set or the authorization changes',
  live,
  async (t) => {
    const x = await fixture(t);
    const first = await x.observe();
    const next = await launch(t);
    for (const files of [
      [x.files[0]],
      [...x.files, { path: '/other.js', hash: bytesHash('old') }],
      [x.files[0], { ...x.files[1], hash: bytesHash('changed') }],
      [...x.files, x.files[1]],
    ]) {
      const page = await next();
      let clicks = 0;
      await page.addInitScript(() =>
        document.addEventListener('click', () => console.log('clicked')),
      );
      page.on('console', (e) => {
        if (e.text() === 'clicked') clicks++;
      });
      await assert.rejects(replaySite(page, x.site, files, ['晚班'], idle, timeout()));
      assert.equal(clicks, 0);
      await page.close();
    }
    const count = x.hits.length;
    await assert.rejects(
      x.observe(['晚班'], first, () => {
        throw new Fault('STOPPED', 'Stopped', 409);
      }),
      { code: 'STOPPED' },
    );
    assert.equal(x.hits.length, count);
    x.map.set('/work.js', '/* another build */');
    await assert.rejects(x.observe(['晚班'], first), { code: 'SITE_CHANGED' });
  },
);

test(
  'a control that changes after pointer down never receives an approved click',
  live,
  async (t) => {
    const next = await launch(t);
    const page = await next();
    await page.setContent(
      heading +
        '<button>Choose</button><script>window.count=0;const button=document.querySelector("button");button.onpointerdown=()=>button.textContent="Delete";button.onclick=()=>window.count++;</script>',
    );
    await assert.rejects(clickSiteButton(page, 'Choose', idle), { code: 'SITE_BUTTON' });
    assert.equal(await page.evaluate(() => window.count), 0);
  },
);
