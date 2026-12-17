import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { writeFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { exactJson } from '../dist/exact-json.js';
import { parseFlowJson, assertionsOf, sampleRequest } from '../dist/delivery/flow-json.js';
import { siteOptions } from '../dist/delivery/site-options.js';
import { serve } from '../dist/server.js';
import { newId, bytesHash } from '../dist/identity.js';
import { personal, temp } from './helpers.mjs';

test('flow samples preserve order, exact decimal semantics, nested array lengths and field types', () => {
  const body = parseFlowJson('{"a":[{"n":1.230e1},{"n":"12.3"},null],"b":[]}');
  assert.deepEqual(assertionsOf(body), [
    { field: ['a'], length: 3 },
    { field: ['a', 0, 'n'], is: 12.3 },
    { field: ['a', 1, 'n'], is: '12.3' },
    { field: ['a', 2], is: null },
    { field: ['b'], length: 0 },
  ]);
  for (const raw of [
    '{"x":1,"x":2}',
    '[{"x":0,"\\u0078":1}]',
    '[1.000000000000000001]',
    '[9007199254740993]',
    '[1e-999]',
    '[1e999]',
  ]) {
    assert.throws(() => exactJson(raw));
    assert.throws(() => parseFlowJson(raw), { code: 'FLOW_JSON' });
  }
  assert.deepEqual(exactJson('[{"x":1},{"x":2},"\\"x\\":1",0.000001,1e-7]'), [
    { x: 1 },
    { x: 2 },
    '"x":1',
    0.000001,
    1e-7,
  ]);
  for (const s of [
    '{"a":{}}',
    '{}',
    'null',
    '{"__proto__":"text"}',
    '{"api_key":"hidden"}',
    '{"a":"\\u202E"}',
    '{"t":"not@public.test"}',
    JSON.stringify(Array(50).fill('A')),
  ])
    assert.throws(() => parseFlowJson(s), { code: 'FLOW_SAMPLE' });
  for (const path of [
    '/api?q=1#bad',
    '//remote/a',
    '/api?to%6ben=1',
    '/api?f=a&%66=b',
    '/api?x=%ff',
    '/api?/bad=0',
    '/api?x=%0a',
    '/api?a=1 2',
    '/other?page=2',
  ]) {
    assert.throws(() => sampleRequest(path, '/api'), { code: 'FLOW_REQUEST' });
  }
  assert.equal(
    sampleRequest('/api?region=%E5%8C%97&page=2', '/api'),
    '/api?region=%E5%8C%97&page=2',
  );
});

test('an API observation needs independent roots and an explicitly selected local route', (t) => {
  const a = temp(t),
    b = temp(t),
    state = temp(t);
  const args = {
    site: 'http://127.0.0.1:36291/',
    apiPath: '/data',
    host: 'command',
    browser: process.execPath,
    executable: process.execPath,
  };
  assert.throws(() => siteOptions(args, [a], state));
  for (const apiPath of [
    '/',
    '../row',
    '/row?q=1',
    '//row',
    'https://other',
    '/a/b#c',
    '/a/',
    '/a/./b',
    '/a%2fb',
  ])
    assert.throws(() => siteOptions({ ...args, apiPath }, [a, b], state));
  for (const reference of [args.site, 'https://example.org/', 'http://127.0.0.1:36292/index.html'])
    assert.throws(() => siteOptions({ ...args, reference }, [a, b], state));
  const { apiPath, ...plain } = args;
  assert.throws(() =>
    siteOptions({ ...plain, reference: 'http://127.0.0.1:36292/' }, [a, b], state),
  );
  assert.equal(siteOptions(args, [a, b], state).settings.apiPath, apiPath);
});

const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 90000,
  skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE for local flow tests',
};
const goal = '按地区筛选公交线路后，翻页仍应保持地区。';
const view = `<!doctype html><meta charset="utf-8"><label>地区<select id="area"><option value="">所有</option><option value="west">西区</option></select></label><button id="next">下一页</button><output id="region"></output>
<script>const choose=document.querySelector('#area'),more=document.querySelector('#next');
async function load(p){choose.disabled=more.disabled=true;
 const data=await(await fetch('/lines?page='+p+(choose.value?'&area='+choose.value:''),{headers:{'X-View':'list'}})).json();
 document.querySelector('#region').textContent=data.label;choose.disabled=more.disabled=false;}
choose.onchange=()=>load(1);more.onclick=()=>load(2);load(1)</script>`;
async function local(t, document = view) {
  const { dir, database } = await personal(t);
  const [client, service, files] = [temp(t), temp(t), temp(t)].map((f) => realpathSync(f));
  const page = join(client, 'index.html'),
    source = join(service, 'lines.mjs'),
    save = join(files, 'flow.json');
  writeFileSync(page, document);
  writeFileSync(source, 'export const route = "west";');
  writeFileSync(join(client, 'package.json'), '{}');
  const hits = [];
  const site = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    hits.push({ url: req.url, browser: req.headers['x-view'] === 'list' });
    if (req.url === '/')
      return res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(readFileSync(page));
    if (u.pathname !== '/lines') return res.writeHead(404).end();
    const label = u.searchParams.has('area') ? '西区' : '所有';
    res
      .writeHead(200, {
        'content-type': 'application/json',
        'X-Build': bytesHash(readFileSync(source)),
        'X-Instance': 'local-run',
      })
      .end(JSON.stringify({ label, page: Number(u.searchParams.get('page')) || 1 }));
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  const app = await serve({
    db: database,
    personal: { state: dir },
    project: 'local',
    team: false,
    roots: [service, client],
    site: {
      browser,
      host: 'command',
      executable: process.execPath,
      apiPath: '/lines',
      site: 'http://127.0.0.1:' + site.address().port + '/',
      save,
    },
  });
  t.after(() => app.close());
  const post = async (path, body, status = 200) => {
    const response = await fetch(app.origin + '/api/' + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + new URL(app.url).hash.slice(5),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result).slice(0, 150));
    return result;
  };
  assert.equal(hits.length, 0);
  await post('site/observe', {}, 404);
  const token = { request: newId() };
  const first = await post('flow/observe', token);
  assert.deepEqual(first.files, ['index.html', '@api/lines.mjs']);
  const visits = hits.length;
  assert.deepEqual(await post('flow/observe', token), first);
  assert.equal(hits.length, visits);
  const { ticket } = first;
  const action = { ticket, request: newId(), select: 0, option: 0, button: 0 };
  await post('flow/try', { ...action, button: 50, request: newId() }, 400);
  assert.equal(hits.length, visits);
  const seen = await post('flow/try', action);
  const n = hits.length;
  assert.deepEqual(await post('flow/try', action), seen);
  await post('flow/try', { ...action, button: 1 }, 409);
  assert.equal(hits.length, n);
  const prepare = ({ request, body, texts }) => ({
    request,
    bodyText: JSON.stringify(body),
    texts: texts.map((t, index) => ({ index, values: t.values })),
  });
  const input = {
    ticket,
    trial: seen.trial,
    writable: first.files,
    confirmed: true,
    acceptCurrent: true,
    filtered: prepare(seen.target.filtered),
    control: prepare(seen.target.control),
  };
  return { input, post, hits, page, client, service, source, save, n, seen };
}
test(
  'the first live flow binds real controls, rejects arbitrary fields, and never clicks a replacement button',
  live,
  async (t) => {
    const { input, post, hits, page, client, source, service, save, n } = await local(t);
    const connect = (obj, status) => post('flow/connect', obj, status);
    assert.equal((await connect({ ...input, acceptCurrent: false }, 400)).code, 'FLOW_UNCHANGED');
    for (const filtered of [
      { ...input.filtered, request: '/different?value=1' },
      { ...input.filtered, request: input.control.request },
      { ...input.filtered, bodyText: '{"k":2,"k":1}' },
      { ...input.filtered, texts: [{ values: ['unexpected'], index: 555 }] },
      { ...input.filtered, texts: [...input.filtered.texts, ...input.filtered.texts] },
    ])
      await connect({ ...input, filtered }, 400);
    await connect({ ...input, writable: ['@api/other.mjs'] }, 400);
    await connect({ ...input, trial: newId() }, 409);
    assert.equal(existsSync(save), false);
    assert.equal(hits.length, n);
    const prior = await connect(input);
    assert.deepEqual(prior, await connect(input));
    assert.equal(prior.delivery.root, client);
    assert.equal(prior.delivery.links[0].root, service);
    assert.equal(hits.length, n);
    const profile = JSON.parse(readFileSync(save));
    const test = profile.plan.probes[0].tests[1];
    assert.equal(test.steps.find((s) => s.action === 'click').reviewed.label, '下一页');
    assert.deepEqual(test.responseAssertions, profile.plan.probes[0].tests[0].assertions);
    const run = async () => {
      const { approval, dossier } = await post('delivery/reproduce-preview', { goal });
      const before = hits.length;
      assert.equal(dossier.rule.topic, 'filters');
      assert.match(dossier.rule.custom.when, /west/);
      await post('delivery/reproduce', { request: dossier.request, approval }, 409);
      assert.equal(hits.length, before);
      const out = await post('delivery/reproduce', {
        request: dossier.request,
        approval,
        acceptRule: true,
      });
      return out.report;
    };
    assert.equal((await run()).recommendation.status, 'clear');
    const before = hits.length;
    assert(hits.some((h) => h.browser && h.url.includes('page=2')));
    writeFileSync(page, view.replace('下一页', '查看全部'));
    const report = await run();
    assert.equal(report.recommendation.status, 'uncertain');
    assert.deepEqual(report.recommendation.edits, []);
    const after = hits.slice(before).filter((h) => h.url.includes('page=2'));
    assert.deepEqual(
      after,
      [{ url: '/lines?page=2&area=west', browser: false }],
      'stop after the first direct check when the old button no longer exists',
    );
    assert.equal(readFileSync(source, 'utf8'), 'export const route = "west";');
  },
);
test(
  'a live flow cannot save over a user file or after either project changes',
  live,
  async (t) => {
    const { input, post, source, page, save, n, hits } = await local(t);
    for (const file of [source, page]) {
      const bytes = readFileSync(file);
      writeFileSync(file, 'changed');
      assert.equal((await post('flow/connect', input, 409)).code, 'FLOW_CHANGED');
      writeFileSync(file, bytes);
    }
    writeFileSync(save, 'user file');
    assert.equal((await post('flow/connect', input, 409)).code, 'SITE_SAVE');
    assert.equal(readFileSync(save, 'utf8'), 'user file');
    assert.equal(hits.length, n);
  },
);

const withDetails = view
  .replace(
    '<script>',
    `<output id="row">—</output>
<button hidden id="open">查看线路</button><script>
const openLine=document.getElementById('open');
openLine.onclick=()=>{document.getElementById('row').textContent=choose.value?'W01':'S02'};`,
  )
  .replace(
    'choose.disabled=more.disabled=false',
    'openLine.hidden=p!==2;choose.disabled=more.disabled=false',
  );

test(
  'a result trial is single-use and cannot be dropped, rewritten or replayed after a lost response',
  live,
  async (t) => {
    const { post, input, hits, save, seen, n } = await local(t, withDetails);
    const request = {
      ticket: input.ticket,
      trial: input.trial,
      request: newId(),
      filtered: 0,
      control: 0,
    };
    assert.deepEqual(seen.target.filtered.buttons, [{ selector: '#open', label: '查看线路' }]);
    const read = (options, status) => post('flow/outcome', options, status);
    const connect = (body, status) => post('flow/connect', body, status);
    await read({ ...request, request: newId(), control: 6 }, 400);
    await read({ ...request, request: newId(), selector: '#open' }, 400);
    await read({ ...request, request: newId(), trial: newId() }, 409);
    assert.equal(hits.length, n);
    const receipt = await read(request);
    const count = hits.length;
    assert.equal(hits.slice(n).filter((x) => x.browser && x.url.includes('page=2')).length, 2);
    assert.notEqual(receipt.trial, input.trial);
    assert.deepEqual(receipt.target.filtered.texts, [{ selector: '#row', values: ['W01'] }]);
    assert.deepEqual(receipt.target.control.texts, [{ selector: '#row', values: ['S02'] }]);
    assert.deepEqual(await read(request), receipt);
    await read({ ...request, control: 1 }, 409);
    await connect(input, 409);
    const chosen = { ...input, trial: receipt.trial };
    assert.equal((await connect(chosen, 400)).code, 'FLOW_OUTCOME');
    const allowed = {
      ...chosen,
      outcome: { filtered: { index: 0, values: ['W01'] }, control: { index: 0, values: ['S02'] } },
    };
    for (const change of [
      { index: 1 },
      { selector: '#other' },
      { values: ['secret'] },
      { values: [] },
    ]) {
      await connect(
        {
          ...allowed,
          outcome: { ...allowed.outcome, filtered: { ...allowed.outcome.filtered, ...change } },
        },
        400,
      );
    }
    assert.equal((await connect({ ...allowed, acceptCurrent: false }, 400)).code, 'FLOW_UNCHANGED');
    assert(!existsSync(save));
    const accepted = await connect(allowed);
    assert.deepEqual(await connect(allowed), accepted);
    await connect({ ...allowed, outcome: undefined }, 409);
    assert.equal(hits.length, count);
    const original = readFileSync(save);
    const p = JSON.parse(original);
    assert.equal(p.checks.length, 4);
    const tests = p.plan.probes[0].tests;
    assert.deepEqual(tests[1].outcome, {
      button: { selector: '#open', label: '查看线路' },
      selector: '#row',
      values: ['W01'],
    });
    assert.deepEqual(tests[3].outcome.values, ['S02']);
    assert.deepEqual(tests[1].responseAssertions, tests[0].assertions);
    assert.deepEqual(
      tests[1].steps.filter((x) => x.action === 'click').map((x) => x.selector),
      ['#next'],
    );
    const { dossier } = await post('delivery/reproduce-preview', { goal });
    assert.match(dossier.rule.custom.when, /查看线路/);
    assert.match(dossier.rule.custom.protectWhen, /查看线路/);
    assert.deepEqual(readFileSync(save), original);
    assert.equal(hits.length, count);
  },
);
