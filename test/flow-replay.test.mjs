import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFlow } from '../dist/delivery/flow-observe.js';
import { flowProfile } from '../dist/delivery/flow-profile.js';
import { captureBuild } from '../dist/evidence.js';
import { bytesHash, newId } from '../dist/identity.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { deliver, goal, open, personal, temp } from './helpers.mjs';

const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const initial = '/board?page=1';
const selected = initial + '&area=east';
const pageTwo = '/board?page=2';
const filtered = pageTwo + '&area=east';
const documentText = `<!doctype html><meta charset="utf-8">
<label>地区 <select id="area"><option value="">全部</option><option value="east">东部</option></select></label>
<button id="more">下一页</button><output id="caption"></output>
<button id="view" hidden>查看编号</button><output id="number">—</output>
<script src="/board.js"></script>`;

// Only the script changes between builds. The reset case keeps the same
// response, caption and detail so that only the native selection can catch it.
function script(mode) {
  return (
    `
const mode=` +
    JSON.stringify(mode) +
    `;
const pick=document.querySelector('#area'),more=document.querySelector('#more'),view=document.querySelector('#view');
const get=path=>fetch(path,{headers:{'X-View':'list'}}).then(r=>r.json());
async function show(n){
 pick.disabled=more.disabled=true;
 const filtered=pick.value==='east',selecting=filtered&&n===1;
 const lost=n===2&&mode==='lost';
 const path='/board?page='+n+(filtered&&!lost?'&area=east':'');
 try{
  const result=await get(selecting&&mode==='swap'?'/board?page=1&area=west':path);
  if(selecting&&mode==='duplicate')await get(path);
  if(n===2&&mode==='extra')await get('/board?page=3');
  document.querySelector('#caption').textContent=result.caption;
  if(n===2){
    view.hidden=false;
    view.onclick=()=>{
      document.querySelector('#number').textContent=result.id;
      if(mode==='detail-reset')pick.value='';
      if(mode==='detail-missing')pick.remove();
    };
    if(mode==='reset')pick.value='';
  }
 }catch{}finally{
  pick.disabled=false;
  more.disabled=n===2;
 }
}
pick.onchange=()=>show(1);more.onclick=()=>show(2);show(1);`
  );
}

async function fixture(t) {
  const root = realpathSync(temp(t)),
    service = realpathSync(temp(t));
  const backend = 'export const version = 1;';
  const build = bytesHash(backend);
  writeFileSync(join(service, 'board.mjs'), backend);
  writeFileSync(join(root, 'config.json'), '{}');
  writeFileSync(join(root, 'index.html'), documentText);
  const visits = [];
  let mode = 'normal',
    staleLoads = 0;
  const server = createServer((req, res) => {
    if (req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }).end(documentText);
    if (req.url === '/board.js') {
      // The direct download is correct, but the browser receives stale bytes.
      const stale = mode === 'stale-script' && req.headers['user-agent']?.includes('Mozilla');
      if (stale) staleLoads++;
      return res
        .writeHead(200, { 'Content-Type': 'text/javascript;charset=utf-8' })
        .end(script(mode) + (stale ? '\n' : ''));
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/board') return res.writeHead(404).end();
    const actual = req.headers['x-view'] === 'list';
    if (actual) visits.push(req.url);
    const replaced =
      actual &&
      ((mode === 'initial-instance' && req.url === initial) ||
        (mode === 'selected-instance' && req.url === selected));
    const east = url.searchParams.get('area') === 'east';
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'X-Build': build,
      'X-Instance': replaced ? 'new' : 'original',
    });
    res.end(JSON.stringify({ caption: east ? '东区' : '全部', id: east ? 'E2' : 'A2' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const site = 'http://127.0.0.1:' + server.address().port + '/';
  const opts = {
    site,
    browser,
    apiPath: '/board',
    authorize() {},
    async allowAsset(path, kind) {
      assert.deepEqual([path, kind], ['/board.js', 'script']);
    },
  };
  const call = (action, extra = {}) =>
    readFlow({ ...opts, ...extra }, new AbortController().signal, action);
  const first = await call();
  const button = first.buttons[0],
    select = first.selects[0];
  const pair = {},
    data = { acceptCurrent: true, writable: ['board.js'], outcome: {} };
  for (const [name, action] of [
    ['filtered', { button, select, value: 'east' }],
    ['control', { button }],
  ]) {
    const visit = await call(action, { expected: first });
    const prior = visit.result;
    const { result } = await call(action, {
      expected: visit,
      outcome: { prior, button: prior.buttons[0] },
    });
    pair[name] = result;
    data[name] = {
      request: result.request,
      bodyText: JSON.stringify(result.body),
      texts: result.texts.map(({ values }, index) => ({ index, values })),
    };
    data.outcome[name] = { index: 0, values: result.outcome.texts[0].values };
  }
  const profile = flowProfile(
    { ...opts, host: 'command', executable: process.execPath, config: 'config.json' },
    {
      root,
      service,
      file: '@api/board.mjs',
      assets: [
        { file: 'index.html', path: '/' },
        { file: 'board.js', path: '/board.js' },
      ],
      files: ['index.html', 'board.js', '@api/board.mjs'],
      controls: first,
    },
    pair,
    data,
  );
  async function replay(t, variant, generic = false) {
    mode = variant;
    visits.length = 0;
    staleLoads = 0;
    writeFileSync(join(root, 'board.js'), script(mode));
    const { plan, checks, combinations } = profile;
    const { api } = await personal(t);
    const candidate = await captureBuild(root, plan.build, plan.links);
    const d = await deliver(api, await open(api, { ...goal, checks, combinations }), candidate);
    const spec = {
      ...structuredClone(plan.probes[0]),
      work: 'w',
      rev: d.rev,
      window: d.window,
      candidate: d.candidate,
    };
    if (generic)
      for (const check of spec.tests)
        if (check.kind === 'browser') {
          delete check.visit;
          delete check.outcome;
        }
    const { digest } = await previewProbe(api, spec, browser);
    const receipt = await runProbe(api, spec, digest, newId(), browser, { stopOnUnknown: true });
    const page = receipt.items.find((item) => item.check === 'filtered-page');
    const control = receipt.items.find((item) => item.check === 'control-page');
    return { page, control, ready: receipt.result.ready, visits: [...visits], staleLoads };
  }
  return { profile, replay };
}

test(
  'generated browser profiles preserve the reviewed visit across real builds',
  { skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE to check generated visits' },
  async (t) => {
    const { profile, replay } = await fixture(t);
    await t.test(
      'both paths preserve their own requests and the correct build passes',
      async (t) => {
        const tests = profile.plan.probes[0].tests.filter((c) => c.kind === 'browser');
        assert.deepEqual(
          tests.map((c) => c.visit),
          [
            { initial, selection: selected },
            { initial, selection: null },
          ],
        );
        const r = await replay(t, 'normal');
        assert.deepEqual(r.visits, [initial, selected, filtered, initial, pageTwo]);
        assert.equal(r.page.consumer.selection, 'retained');
        assert.equal(r.page.consumer.outcome, 'matched');
        assert.equal(r.control.consumer.outcome, 'matched');
        assert.equal(r.ready, true);
      },
    );
    for (const [mode, allowed] of [
      ['stale-script', null],
      ['initial-instance', [initial]],
      ['selected-instance', [initial, selected]],
      ['duplicate', [initial, selected]],
      ['swap', [initial]],
      ['extra', [initial, selected, filtered]],
    ]) {
      await t.test(mode + ' stops before the next action and never qualifies', async (t) => {
        const r = await replay(t, mode);
        assert.equal(r.ready, false);
        assert.equal(r.page.outcome, 'unknown', r.page.actual);
        if (!allowed) {
          assert.equal(r.staleLoads, 1);
          assert.ok(r.visits.length <= 1 && r.visits.every((path) => path === initial));
        } else {
          assert.deepEqual(r.visits, allowed);
        }
      });
    }
    await t.test('a single missing filter on the final request stays diagnosable', async (t) => {
      const r = await replay(t, 'lost');
      assert.deepEqual(r.visits, [initial, selected, pageTwo, initial, pageTwo]);
      assert.equal(r.page.outcome, 'fail', r.page.actual);
      assert.equal(r.page.consumer.request, 'different');
      assert.equal(r.page.consumer.selection, 'retained');
      assert.equal(r.page.consumer.outcome, 'skipped');
      assert.equal(r.control.outcome, 'pass');
      assert.equal(r.ready, false);
    });
    await t.test(
      'resetting the visible select fails despite matching text and never opens the detail',
      async (t) => {
        const r = await replay(t, 'reset');
        assert.equal(r.page.outcome, 'fail', r.page.actual);
        assert.equal(r.page.consumer.request, 'matched');
        assert.equal(r.page.consumer.response, 'matched');
        assert.equal(r.page.consumer.selection, 'changed');
        assert.equal(r.page.consumer.outcome, 'skipped');
        assert.equal(r.control.outcome, 'pass');
        assert.equal(r.ready, false);
      },
    );
    for (const [mode, state, verdict] of [
      ['detail-reset', 'changed', 'fail'],
      ['detail-missing', 'unavailable', 'unknown'],
    ]) {
      await t.test(mode + ' cannot pass even with the expected detail', async (t) => {
        const r = await replay(t, mode);
        assert.equal(r.page.outcome, verdict, r.page.actual);
        assert.equal(r.page.consumer.selection, state);
        assert.equal(r.page.consumer.outcome, 'matched');
        assert.equal(r.ready, false);
      });
    }
    await t.test(
      'a generic check without visit retains its explicitly declared assertions',
      async (t) => {
        const r = await replay(t, 'reset', true);
        assert.equal(r.page.consumer.selection, 'changed');
        assert.equal(r.page.outcome, 'pass', r.page.actual);
        assert.equal(r.ready, true);
      },
    );
  },
);
