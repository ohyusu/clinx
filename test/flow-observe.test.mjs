import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFlow } from '../dist/delivery/flow-observe.js';
import { bytesHash, digest, newId } from '../dist/identity.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { personal, open, deliver, content } from './helpers.mjs';

const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const chromium = { skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE to test local discovery' };
const build = digest('service');
const button = { selector: '#more', label: '下一页' };
const select = { selector: '#region', label: '地区', options: [{ label: '北区', value: 'north' }] };
const choose = { button, select, value: 'north' };
const initial = '/list?page=1';
const markup = `<!doctype html><meta charset="utf-8"><main id="view">
<label>地区 <select id="region"><option value="">不限</option><option value="north">北区</option>
<option value="secret">密码</option><option disabled value="south">南区</option></select></label>
<button id="more">下一页</button><button id="submit">提交</button><button hidden>更多</button>
<form><button>普通选项</button></form><button>查看</button><button hidden>查看</button>
<output id="filter"></output><ul id="orders"></ul><output id="page"></output>
<ul id="hiddenGroup"><li>甲</li><li hidden>乙</li></ul><p id="private">password</p>
<script src="/app.js"></script></main>`;
const script = `
const pick = document.querySelector('#region'), moreBtn = document.querySelector('#more');
async function load(n) {
  pick.disabled=moreBtn.disabled=true;
  const query=new URLSearchParams({page:n}); if(pick.value) query.set('region',pick.value);
  const result=await fetch('/list?'+query,{headers:{'X-View':'list'}}).then(r=>r.json());
  document.querySelector('#page').textContent='第 '+result.page+' 页';
  document.querySelector('#orders').innerHTML=result.rows.map(r=>'<li><b>'+r+'</b><button>打开</button></li>').join('');
  document.querySelector('#filter').textContent=pick.value||'全部';
  pick.disabled=false;moreBtn.disabled=n===2;
}
pick.onchange=()=>load(1); moreBtn.onclick=()=>load(2);load(1);`;
async function fixture(t) {
  const hits = [],
    assets = [];
  const state = { html: markup, script, blocked: false };
  const server = createServer((req, res) => {
    hits.push({ path: req.url, view: req.headers['x-view'] });
    if (req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(state.html);
    if (req.url === '/app.js')
      return res
        .writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        .end(state.script);
    const u = new URL(req.url, 'http://127.0.0.1');
    const page = Number(u.searchParams.get('page'));
    const headers = {
      'Content-Type': 'application/json',
      'X-Build': build,
      'X-Instance': 'node-a',
    };
    if (state.reply) return state.reply(res, headers, page);
    const row = u.searchParams.get('region') === 'north' ? '北城' : '南城';
    setTimeout(
      () => res.writeHead(200, headers).end(JSON.stringify({ page, rows: [row, row] })),
      80,
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const opts = {
    site: base + '/',
    browser,
    apiPath: '/list',
    authorize() {
      if (state.blocked) throw Error('private failure');
    },
    async allowAsset(path, kind) {
      assets.push([path, kind]);
      if (path !== '/app.js' || kind !== 'script') throw Error('unlisted');
    },
  };
  const read = (action) => readFlow(opts, new AbortController().signal, action);
  return { hits, assets, state, opts, base, read };
}

test(
  'fresh filtered and default browser paths yield stable, replayable public observations',
  chromium,
  async (t) => {
    const { read, hits, assets, base } = await fixture(t);
    const first = await read();
    assert.deepEqual(first.selects, [select]);
    assert.deepEqual(first.buttons, [button]);
    assert.equal(first.result, undefined);
    assert.equal(first.build, build);
    assert.equal(first.instance, 'node-a');
    assert.deepEqual(first.assets, [
      { path: '/', hash: bytesHash(markup) },
      { path: '/app.js', hash: bytesHash(script) },
    ]);
    const filtered = await read(choose);
    const control = await read({ button });
    assert.deepEqual(assets, Array(3).fill(['/app.js', 'script']));
    const calls = hits.filter((h) => h.path.startsWith('/list'));
    assert.deepEqual(
      calls.map((c) => c.path),
      [
        initial,
        initial,
        initial + '&region=north',
        '/list?page=2&region=north',
        initial,
        '/list?page=2',
      ],
    );
    assert.ok(calls.every((h) => h.view === 'list'));
    for (const [visit, label, request, filter] of [
      [filtered, '北城', '/list?page=2&region=north', 'north'],
      [control, '南城', '/list?page=2', '全部'],
    ]) {
      assert.deepEqual(visit.assets, first.assets);
      assert.equal(visit.result.request, request);
      assert.deepEqual(visit.result.body, { page: 2, rows: [label, label] });
      assert.deepEqual(visit.result.texts, [
        { selector: '#filter', values: [filter] },
        { selector: '#orders b', values: [label, label] },
        { selector: '#page', values: ['第 2 页'] },
      ]);
    }
    const { api } = await personal(t);
    const c = content();
    c.components[0].artifact = build;
    for (const [i, f] of first.assets.entries())
      c.components.push({
        id: 'asset' + i,
        source: digest(i),
        artifact: f.hash,
        recipe: digest('build'),
      });
    const d = await deliver(api, await open(api), c);
    const { steps, request, texts } = filtered.result;
    const assertions = [
      { field: ['rows'], length: 2 },
      { field: ['rows', 0], is: '北城' },
    ];
    const plan = {
      base,
      combination: 'local',
      work: 'w',
      rev: d.rev,
      window: d.window,
      candidate: d.candidate,
      bindings: [
        ...first.assets.map((f, i) => ({ id: 'asset' + i, kind: 'asset', path: f.path })),
        { kind: 'service', id: 'app', path: '/list', header: 'X-Build', instance: 'X-Instance' },
      ],
      tests: [
        { kind: 'http', check: 'query', path: request, status: 200, assertions },
        {
          kind: 'browser',
          check: 'page',
          path: '/',
          steps,
          expectedRequest: request,
          responseAssertions: assertions,
          assertions: texts,
        },
      ],
    };
    const approved = await previewProbe(api, plan, browser);
    const receipt = await runProbe(api, plan, approved.digest, newId(), browser);
    assert.equal(receipt.applicable, true, JSON.stringify(receipt.items));
  },
);

test(
  'an action must still match the original visible enabled controls before any interaction',
  chromium,
  async (t) => {
    const { read, hits, state } = await fixture(t);
    for (const invalid of [
      { ...choose, value: 'south' },
      { ...choose, button: { ...button, label: '更多' } },
      { ...choose, select: { ...select, label: '其他' } },
    ])
      await assert.rejects(read(invalid), { code: 'FLOW_CONTROL' });
    state.html = markup.replace('下一页', '继续');
    await assert.rejects(read(choose), { code: 'FLOW_CONTROL' });
    assert.ok(hits.every((h) => ['/', '/app.js', initial].includes(h.path)));
  },
);

test(
  'unapproved routes, credentials, duplicate queries and redirects are stopped before another GET',
  chromium,
  async (t) => {
    const { hits, state, read } = await fixture(t);
    for (const invalid of [
      "fetch('/other')",
      "fetch('/list?page=1&page=2')",
      "fetch('/list?token=hidden')",
      "fetch('/list',{method:'POST'})",
      "fetch('/list',{headers:{Authorization:'private'}})",
      "fetch('//127.0.0.1:1/list')",
    ]) {
      hits.length = 0;
      state.script = invalid;
      await assert.rejects(read());
      assert.deepEqual(
        hits.map((h) => h.path),
        ['/', '/app.js'],
      );
    }
    state.script = script;
    state.reply = (res) => res.writeHead(302, { location: '/other' }).end();
    await assert.rejects(read());
    assert.ok(!hits.some((h) => h.path === '/other'));
    hits.length = 0;
    state.html = markup.replace('app.js', 'unapproved.js');
    await assert.rejects(read());
    assert.deepEqual(
      hits.map((h) => h.path),
      ['/'],
    );
  },
);

test(
  'duplicate API calls, instance drift, ambiguous JSON and oversized responses fail closed',
  chromium,
  async (t) => {
    const { hits, state, read } = await fixture(t);
    state.script = script.replace('()=>load(2)', '()=>{load(2);load(3)}');
    await assert.rejects(read({ button }));
    assert.ok(hits.filter((h) => h.path.startsWith('/list') && h.path !== initial).length <= 1);
    state.script = script;
    state.reply = (res, headers, page) =>
      res
        .writeHead(200, { ...headers, 'X-Instance': page === 2 ? 'node-b' : 'node-a' })
        .end(JSON.stringify({ page, rows: ['A'] }));
    await assert.rejects(read({ button }));
    for (const data of [
      '{"a":1,"a":2}',
      '{"id":10000000000000001}',
      Buffer.from([123, 255, 125]),
      'x'.repeat(32769),
    ]) {
      state.reply = (res, headers) => res.writeHead(200, headers).end(data);
      await assert.rejects(read());
    }
    state.reply = (res, headers) =>
      res.writeHead(200, { ...headers, 'X-Build': 'unknown' }).end('{}');
    await assert.rejects(read());
  },
);

test('invalid origins, API paths and stale authority never start a visit', async (t) => {
  const { opts, hits, state, read } = await fixture(t);
  for (const apiPath of [
    '/',
    '//example.com',
    '/rows#next',
    '/rows?filter=1',
    '/../rows',
    '/assets.js',
  ])
    await assert.rejects(readFlow({ ...opts, apiPath }, new AbortController().signal));
  await assert.rejects(
    readFlow({ ...opts, site: 'http://localhost:8123/' }, new AbortController().signal),
  );
  await assert.rejects(readFlow(opts, AbortSignal.abort()), { code: 'FLOW_STOPPED' });
  state.blocked = true;
  await assert.rejects(read(), (e) => !e.message.includes('private failure'));
  assert.deepEqual(hits, []);
});

test(
  'a changed document, script, service build or instance is rejected before selecting anything',
  chromium,
  async (t) => {
    const { hits, state, opts, read } = await fixture(t);
    const expected = await read();
    for (const changed of [
      { html: markup + ' ' },
      { script: script + ' ' },
      {
        reply: (res, h) =>
          res.writeHead(200, { ...h, 'X-Build': digest('new') }).end('{"rows":[]}'),
      },
      { reply: (res, h) => res.writeHead(200, { ...h, 'X-Instance': 'new' }).end('{"rows":[]}') },
    ]) {
      Object.assign(state, { html: markup, script, reply: undefined }, changed);
      hits.length = 0;
      await assert.rejects(readFlow({ ...opts, expected }, new AbortController().signal, choose), {
        code: 'FLOW_CHANGED',
      });
      assert.ok(hits.every((h) => ['/', '/app.js', initial].includes(h.path)));
      if (changed.html || changed.script) assert.ok(!hits.some((h) => h.path === initial));
    }
  },
);

test(
  'lost native events, relabeling and pointer activity cannot trigger an unreviewed API read',
  chromium,
  async (t) => {
    const { hits, state, read } = await fixture(t);
    for (const [code, action] of [
      ["window.addEventListener('input', e=>e.stopImmediatePropagation(),true)", choose],
      ["window.addEventListener('click', e=>e.stopImmediatePropagation(),true)", { button }],
      ["moreBtn.onpointerdown=()=>moreBtn.textContent='取消'", { button }],
      ["moreBtn.onpointerover=()=>fetch('/list?page=8')", { button }],
    ]) {
      state.script = script + '\n' + code;
      hits.length = 0;
      await assert.rejects(read(action));
      assert.deepEqual(
        hits.filter((h) => h.path.startsWith('/list')).map((h) => h.path),
        [initial],
      );
    }
  },
);

const detail = { selector: '#record', label: '查看编号' };
async function withDetail(t, operation, path = choose, hook = '') {
  const { state, read, opts, hits } = await fixture(t);
  state.html = markup.replace(
    '<script src=',
    '<span id="statusLine">尚未查看</span><strong id="current">—</strong><span id="hidden" hidden></span><span id="note"></span><script src=',
  );
  state.script = script.replace(
    'moreBtn.disabled=n===2;',
    `
    moreBtn.disabled=false;
    if(n!==2)return;
    const named=document.createElement('button');
    named.id='record';
    named.textContent='查看编号';
    const display=document.querySelector('#current');
    named.onclick=()=>{if(display.textContent!=='—')throw Error('clicked twice');ACTION};
    document.querySelector('#orders li').append(named);
    const repeated=document.createElement('button');
    repeated.id='second';
    repeated.textContent='打开';
    document.querySelector('#orders').append(repeated);
    HOOK
  `
      .replace('ACTION', operation)
      .replace('HOOK', hook),
  );
  const original = await read(path);
  assert.deepEqual(original.result.buttons, [detail]);
  const again = (overrides = {}) =>
    readFlow(
      {
        ...opts,
        expected: original,
        outcome: { button: detail, prior: original.result },
        ...overrides,
      },
      new AbortController().signal,
      path,
    );
  return { state, original, again, hits };
}

test(
  'a disclosure cannot take credit for a change during hover or pointer down',
  chromium,
  async (t) => {
    for (const event of ['pointerover', 'pointerdown']) {
      const { again } = await withDetail(
        t,
        '',
        { button },
        'named.on' + event + "=()=>display.textContent='N8';",
      );
      await assert.rejects(again());
    }
  },
);

test(
  'a fresh local disclosure keeps the reviewed result and returns only stable public changes',
  chromium,
  async (t) => {
    const { original, again, hits } = await withDetail(
      t,
      `
    document.querySelector('#hidden').textContent='hidden value';
    document.querySelector('#note').textContent='password';
    setTimeout(()=>{
      document.querySelector('#statusLine').textContent='已查看';
      display.textContent='N7';
    },420)
  `,
    );
    assert.equal(original.result.outcome, undefined);
    const first = await again();
    const { outcome, ...base } = first.result;
    assert.deepEqual(base, original.result);
    assert.deepEqual(outcome, {
      button: detail,
      texts: [
        { selector: '#statusLine', values: ['已查看'] },
        { selector: '#current', values: ['N7'] },
      ],
    });
    const second = await again({ outcome: { button: detail, prior: first.result } });
    assert.deepEqual(first.result, second.result);
    assert.equal(hits.filter((h) => h.path.startsWith('/list')).length, 9);
  },
);

test(
  'a disclosure is bound to the default path and the exact approved controls, response and screen',
  chromium,
  async (t) => {
    const { state, original, again } = await withDetail(t, "display.textContent='N8'", { button });
    assert.deepEqual((await again()).result.outcome.texts, [
      { selector: '#current', values: ['N8'] },
    ]);
    const prior = original.result;
    for (const options of [
      { expected: { ...original, buttons: [] } },
      { outcome: { button, prior } },
      {
        outcome: {
          button: detail,
          prior: {
            ...prior,
            steps: [
              ...prior.steps,
              { action: 'select', selector: select.selector, value: choose.value },
            ],
          },
        },
      },
      { outcome: { button: detail, prior: { ...prior, texts: prior.texts.slice(1) } } },
      { outcome: { button: detail, prior: { ...prior, request: '/list?page=3' } } },
      { outcome: { button: detail, prior: { ...prior, buttons: [detail, button] } } },
    ])
      await assert.rejects(again(options), { code: 'FLOW_CHANGED' });
    // Same build, caption and rows, different underlying object.
    state.reply = (res, h, page) =>
      res.writeHead(200, h).end(JSON.stringify({ page, rows: ['南城', '南城'], current: 'N9' }));
    await assert.rejects(again(), { code: 'FLOW_CHANGED' });
  },
);

test(
  'a disclosure cannot fetch additional data, re-use old text or expose a sensitive value',
  chromium,
  async (t) => {
    for (const [operation, code] of [
      ["display.textContent='N7';fetch('/list?page=3')", 'FLOW_RESOURCE'],
      ["display.textContent='N7';setTimeout(()=>fetch('/other'),200)", 'FLOW_RESOURCE'],
      [
        "display.textContent='secret';document.querySelector('#hidden').textContent='N7'",
        'FLOW_OUTCOME',
      ],
      ["display.textContent='—'", 'FLOW_OUTCOME'],
    ]) {
      const { hits, again } = await withDetail(t, operation, { button });
      await assert.rejects(again(), { code });
      assert.ok(hits.every((h) => ['/', '/app.js', initial, '/list?page=2'].includes(h.path)));
    }
  },
);
