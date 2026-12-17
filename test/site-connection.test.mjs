import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  existsSync,
  writeFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import { serve } from '../dist/server.js';
import { personal, temp } from './helpers.mjs';

const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 60000,
  skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE for site connection tests',
};
const goal = '把首页标题改成 Spring，保留页脚 Stable。';
const old =
  '<meta charset="utf-8"><h1>Old</h1><footer>Stable</footer><script src="/ui.js"></script>';
const script = `import {readFileSync,writeFileSync} from 'node:fs';
let input='';for await (const b of process.stdin)input+=b;
const {goal,writable}=JSON.parse(input);
if(writable.join(',')!=='public/view/index.html')throw Error('scope');
const path=writable[0];
const label=goal.checks.find(c=>c.id==='web-result').expect;
if(!['Spring','Summer'].includes(label))throw Error('target');
writeFileSync(path,readFileSync(path,'utf8').replace(/<h1>[^<]*<[/]h1>/,'<h1>'+label+'</h1>')+'<!-- touched -->');`;

async function scenario(t, { save = true } = {}) {
  const { api, dir, database } = await personal(t);
  const file = join(temp(t), 'site.json');
  const roots = ['first', 'second'].map((name) => {
    const root = join(realpathSync(temp(t)), 'app');
    mkdirSync(join(root, 'public/view'), { recursive: true });
    for (const [rel, value] of Object.entries({
      'package.json': '{}',
      'edit.mjs': script,
      'public/view/index.html': old,
      'public/ui.js': 'document.body.dataset.app="' + name + '"',
      'notes.md': 'unchanged',
    }))
      writeFileSync(join(root, rel), value);
    return root;
  });
  const page = (index) => readFileSync(join(roots[index], 'public/view/index.html'), 'utf8');
  const state = { server: 1, hits: 0 };
  const site = createServer(async (req, res) => {
    state.hits++;
    if (state.gate) {
      const gate = state.gate;
      delete state.gate;
      gate.reached.resolve();
      await gate.resume.promise;
    }
    const asset = req.url === '/ui.js';
    if (!asset && req.url !== '/view/') {
      res.writeHead(404).end();
      return;
    }
    const root =
      roots[
        asset &&
        ((state.browserOnly === 'destination' && req.headers['sec-fetch-dest'] === 'script') ||
          (state.browserOnly === 'user-agent' && req.headers['user-agent']?.includes('Chrome/')))
          ? 0
          : state.server
      ];
    res.writeHead(200, { 'content-type': asset ? 'text/javascript' : 'text/html; charset=utf-8' });
    res.end(readFileSync(join(root, asset ? 'public/ui.js' : 'public/view/index.html')));
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => {
    site.closeAllConnections();
    site.close();
  });
  const config = { db: database, project: 'local', team: false, roots, personal: { state: dir } };
  const opts = {
    site: 'http://127.0.0.1:' + site.address().port + '/view/',
    browser: browser || process.execPath,
    executable: process.execPath,
    host: 'command',
    editor: 'edit.mjs',
    ...(save ? { save: file } : {}),
  };
  let app;
  const launch = async (options = { ...config, site: opts }) => {
    await app?.close();
    app = undefined;
    app = await serve(options);
  };
  t.after(() => app?.close());
  async function request(route, body, status = 200) {
    const res = await fetch(app.origin + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + new URL(app.url).hash.slice(5),
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data).slice(0, 240));
    return data;
  }
  const observe = () => request('site/observe', {});
  function choose(o) {
    return {
      ticket: o.ticket,
      result: o.controls.findIndex((c) => c.tag === 'h1'),
      guard: o.controls.findIndex((c) => c.tag === 'footer'),
      expect: 'Spring',
      taskLabel: '首页标题',
      writable: [o.page],
    };
  }
  async function preview(input = goal) {
    const p = await request('delivery/preview-new', { goal: input });
    assert.deepEqual(p.preview.plan.writable, ['public/view/index.html']);
    assert.equal(p.preview.plan.root, roots[1]);
    return {
      work: p.preview.work.work,
      request: p.request,
      openRequest: p.openRequest,
      approval: p.approval,
    };
  }
  return {
    dir,
    api,
    config,
    opts,
    file,
    page,
    roots,
    launch,
    state,
    request,
    observe,
    choose,
    preview,
  };
}
test('site connection is opt-in, local only, and never writes an existing or in-project profile', async (t) => {
  const x = await scenario(t);
  await x.launch(x.config);
  await x.request('site/observe', {}, 404);
  const denied = async (site) => assert.rejects(x.launch({ ...x.config, site }));
  const invalid = [
    { save: join(x.dir, 'outside.json') },
    { save: join(x.roots[0], 'other.json') },
    { site: 'https://127.0.0.1:4000/' },
    { host: 'codex' },
    { config: '../config' },
    { editor: '../edit.mjs' },
    { executable: 'node' },
  ];
  for (const extra of invalid) await denied({ ...x.opts, ...extra });
  await assert.rejects(x.launch({ ...x.config, team: true, site: x.opts }));
  await assert.rejects(
    x.launch({ ...x.config, site: x.opts, delivery: { scope: x.dir, profile: x.file } }),
  );
  await x.launch();
  assert.equal((await x.request('me')).site.host, 'command');
  await x.request('site/observe', { site: x.opts.site }, 400);
  await x.request('delivery/preview-new', { goal }, 404);
  assert(!existsSync(x.file));
  writeFileSync(x.file, 'prior');
  await denied(x.opts);
  assert.equal(readFileSync(x.file, 'utf8'), 'prior');
  assert.equal(x.state.hits, 0);
});
test(
  'a unique browser observation binds control identities, exact paths and no extra writes or host settings',
  live,
  async (t) => {
    const x = await scenario(t);
    await x.launch();
    const prior = await x.observe();
    const o = await x.observe();
    assert.equal(o.root, x.roots[1]);
    assert.equal(o.page, 'public/view/index.html');
    assert.deepEqual(
      o.files.map((f) => [f.file, f.path]),
      [
        ['public/view/index.html', '/view/'],
        ['public/ui.js', '/ui.js'],
      ],
    );
    assert.equal(JSON.stringify(o).includes(x.roots[0]), false);
    const input = x.choose(o);
    await x.request('site/connect', x.choose(prior), 409);
    for (const change of [
      { guard: input.result },
      { result: 33 },
      { host: 'codex' },
      { root: x.roots[0] },
      { site: x.opts.site },
      { keep: 'changed' },
      { selector: 'h1' },
      { writable: ['notes.md'] },
      { writable: ['edit.mjs'] },
      { writable: ['../page.html'] },
      { writable: [o.page, o.page] },
    ]) {
      await x.request('site/connect', { ...input, ...change }, 400);
    }
    assert(!existsSync(x.file));
    const a = await x.request('site/connect', input);
    const hits = x.state.hits;
    assert.deepEqual(await x.request('site/connect', input), a);
    assert.equal(x.state.hits, hits);
    assert.equal(a.delivery.root, x.roots[1]);
    assert(a.saved && a.connected && a.delivery.requireMatchingSite);
    assert.equal(statSync(x.file).mode & 0o777, 0o600);
    const parsed = JSON.parse(readFileSync(x.file));
    assert.equal(parsed.checks[1].expect, 'Stable');
    assert.equal(parsed.plan.host.executable, process.execPath);
    assert.deepEqual(
      parsed.plan.probes[0].bindings.map((b) => b.path),
      ['/view/', '/ui.js'],
    );
    assert(!JSON.stringify(parsed).includes(o.ticket));
    await x.request('site/connect', { ...input, expect: 'Other' }, 409);
    await x.request('site/observe', {}, 409);
    assert.deepEqual((await x.api.list()).items, []);
    assert.equal(x.page(1), old);
  },
);
test(
  'observing does not grant a new script, replacement directory or save over a late user file',
  live,
  async (t) => {
    const x = await scenario(t);
    await x.launch();
    const prior = x.choose(await x.observe());
    writeFileSync(join(x.roots[1], 'edit.mjs'), '// this is a different program');
    assert.equal((await x.request('site/connect', prior, 409)).code, 'SITE_CHANGED');
    assert(!existsSync(x.file));
    const next = x.choose(await x.observe());
    writeFileSync(x.file, 'mine');
    assert.equal((await x.request('site/connect', next, 409)).code, 'SITE_SAVE');
    assert.equal(readFileSync(x.file, 'utf8'), 'mine');
    assert(!(await x.request('me')).delivery);
    renameSync(x.roots[1], x.roots[1] + '-moved');
    mkdirSync(x.roots[1]);
    await x.request('site/connect', next, 409);
    assert.equal(readFileSync(x.file, 'utf8'), 'mine');
  },
);
test(
  'a different origin checkout blocks connection and later dispatch before saving even after profile reload',
  live,
  async (t) => {
    const x = await scenario(t);
    await x.launch();
    const input = x.choose(await x.observe());
    x.state.server = 0;
    await x.request('site/connect', input, 409);
    assert(!existsSync(x.file));
    x.state.server = 1;
    await x.request('site/connect', x.choose(await x.observe()));
    for (const reopened of [false, true]) {
      if (reopened) await x.launch({ ...x.config, delivery: { scope: x.dir, profile: x.file } });
      const hits = x.state.hits;
      const permit = await x.preview();
      assert.equal(x.state.hits, hits);
      x.state.server = 0;
      assert.equal((await x.request('delivery/begin', permit, 409)).code, 'SITE_CHANGED');
      assert.deepEqual((await x.api.list()).items, []);
      assert.equal(x.page(0), old);
      assert.equal(x.page(1), old);
      x.state.server = 1;
      assert.equal((await x.request('delivery/begin', permit, 409)).code, 'REVIEW_REQUIRED');
    }
  },
);
test(
  'a session-only connection can check new target bytes again without reusing a prior permit',
  live,
  async (t) => {
    const x = await scenario(t, { save: false });
    await x.launch();
    const choice = x.choose(await x.observe());
    const connected = await x.request('site/connect', choice);
    assert(!connected.saved);
    for (const [i, title] of ['Spring', 'Summer'].entries()) {
      const p = await x.preview(goal.replace('Spring', title));
      const a = await x.request('delivery/begin', p);
      assert.equal(a.delivery.state, 'registered');
      let job;
      for (let j = 0; j < 180; j++) {
        const s = await x.request('delivery/status?work=' + p.work + '&request=' + p.request);
        job = s.delivery;
        if (!s.live && job.state !== 'running') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(job.reason, 'REVIEW', JSON.stringify(job).slice(0, 300));
      const r = await x.api.result(p.work);
      assert.deepEqual(
        r.cells.filter((c) => c.criterion.method === 'automated').map((c) => c.state),
        ['pass', 'pass'],
      );
      assert(!r.accepted);
      assert.equal(x.page(1), old.replace('Old', title) + '<!-- touched -->'.repeat(i + 1));
      assert.equal(x.page(0), old);
    }
    assert(!existsSync(x.file));
    await x.launch(x.config);
    assert(!(await x.request('me')).delivery);
    assert.equal((await x.api.list()).items.length, 2);
  },
);

for (const variant of ['destination', 'user-agent']) {
  test(
    'a stale browser variant defeats a healthy direct read, without an edit or a hidden retry - ' +
      variant,
    live,
    async (t) => {
      const x = await scenario(t);
      await x.launch();
      const choice = x.choose(await x.observe());
      await x.request('site/connect', choice);
      const permit = await x.preview();
      x.state.browserOnly = variant;
      assert.equal(
        await (await fetch(new URL('/ui.js', x.opts.site))).text(),
        readFileSync(join(x.roots[1], 'public/ui.js'), 'utf8'),
      );
      assert.equal((await x.request('delivery/begin', permit, 409)).code, 'SITE_CHANGED');
      assert.deepEqual((await x.api.list()).items, []);
      assert.equal(x.page(1), old);
      assert.equal(x.page(0), old);
    },
  );
}
test(
  'a changed protected label cannot become the new baseline for the first edit',
  live,
  async (t) => {
    const x = await scenario(t, { save: false });
    await x.launch();
    await x.request('site/connect', x.choose(await x.observe()));
    const changed = old.replace('Stable', 'Broken');
    writeFileSync(join(x.roots[1], 'public/view/index.html'), changed);
    const permit = await x.preview();
    assert.equal((await x.request('delivery/begin', permit, 409)).code, 'SITE_CHANGED');
    assert.deepEqual((await x.api.list()).items, []);
    assert.equal(x.page(1), changed);
  },
);

test(
  'two tabs share one possible connection and confirmation, with no duplicate save while the first reply is pending',
  live,
  async (t) => {
    const x = await scenario(t);
    await x.launch();
    const pause = () => {
      const gate = { reached: Promise.withResolvers(), resume: Promise.withResolvers() };
      x.state.gate = gate;
      return gate;
    };
    const a = pause();
    const observing = x.observe();
    await Promise.race([
      a.reached.promise,
      observing.then(() => {
        throw Error('Expected a site read');
      }),
    ]);
    try {
      assert.equal((await x.request('site/observe', {}, 409)).code, 'SITE_BUSY');
      assert(!existsSync(x.file));
    } finally {
      a.resume.resolve();
    }
    const selection = x.choose(await observing);
    const b = pause();
    const connecting = x.request('site/connect', selection);
    await Promise.race([
      b.reached.promise,
      connecting.then(() => {
        throw Error('Expected recheck');
      }),
    ]);
    try {
      assert.equal((await x.request('site/connect', selection, 409)).code, 'SITE_BUSY');
      await x.request('delivery/preview-new', { goal }, 404);
      assert(!existsSync(x.file));
    } finally {
      b.resume.resolve();
    }
    const receipt = await connecting;
    const stamp = statSync(x.file, { bigint: true }).ctimeNs;
    assert.deepEqual(await x.request('site/connect', selection), receipt);
    assert.equal(statSync(x.file, { bigint: true }).ctimeNs, stamp);
    assert.deepEqual((await x.api.list()).items, []);
  },
);

async function actionScenario(t, variant = '') {
  const x = await scenario(t);
  const html =
    old +
    '<button type="button" onclick="reveal()">Details</button>' +
    '<h3 id="summary">Quiet</h3><div id="values"><b>Origin</b><b>Region</b><b>West</b></div>' +
    '<script>function reveal(){document.getElementById("summary").textContent="Prices";' +
    'document.querySelector("#values b:last-child").textContent="East";}</script>';
  for (const root of x.roots) {
    writeFileSync(join(root, 'public/view/index.html'), html);
    if (variant)
      writeFileSync(
        join(root, 'edit.mjs'),
        script.replace("+'<!-- touched -->'", variant + "+'<!-- touched -->'"),
      );
  }
  await x.launch();
  const visit = await x.observe();
  assert.deepEqual(visit.buttons, ['Details']);
  const step = { ticket: visit.ticket, request: crypto.randomUUID(), button: 0 };
  const pressed = await x.request('site/step', step);
  const indexes = ['h3', 'div#values b'].map((selector) =>
    pressed.results.findIndex((item) => item.selector === selector),
  );
  assert(
    indexes.every((i) => i >= 0),
    JSON.stringify(pressed.results),
  );
  assert.deepEqual(
    indexes.map((i) => pressed.results[i].changed),
    [true, true],
  );
  assert.deepEqual(pressed.results[indexes[1]].values, ['Origin', 'Region', 'East']);
  const choice = { ...x.choose(visit), routes: [{ path: pressed.path, results: indexes }] };
  return { x, visit, choice, pressed, step, html };
}
test(
  'trying a button cannot smuggle in an assertion, replace its route or silently reissue the click',
  live,
  async (t) => {
    const { x, visit, choice, pressed, step, html } = await actionScenario(t);
    const count = x.state.hits;
    assert.deepEqual(await x.request('site/step', step), pressed);
    assert.equal((await x.request('site/step', { ...step, button: 1 }, 409)).code, 'SITE_ATTEMPT');
    await x.request('site/step', { ...step, selector: 'button' }, 400);
    await x.request('site/step', { ...step, request: crypto.randomUUID(), button: 25 }, 400);
    await x.request(
      'site/step',
      { ...step, request: crypto.randomUUID(), path: crypto.randomUUID() },
      409,
    );
    const route = choice.routes[0];
    for (const routes of [
      [{ ...route, expect: 'Other' }],
      [{ ...route, results: [] }],
      [{ ...route, results: [0, 0] }],
      [{ ...route, results: [63] }],
      [route, route],
      [{ ...route, steps: ['Other'] }],
    ]) {
      await x.request('site/connect', { ...choice, routes }, 400);
    }
    assert.equal(x.state.hits, count);
    const next = await x.observe();
    const hits = x.state.hits;
    await x.request('site/connect', { ...choice, ticket: next.ticket }, 409);
    await x.request('site/step', step, 409);
    assert.notEqual(next.ticket, visit.ticket);
    assert.equal(x.state.hits, hits);
    assert(!existsSync(x.file));
    assert.deepEqual((await x.api.list()).items, []);
    assert.equal(x.page(1), html);
  },
);
test(
  'a changed source or an uncertain browser step needs a fresh attempt and cannot write a profile',
  live,
  async (t) => {
    const { x, step, choice } = await actionScenario(t);
    x.state.browserOnly = 'destination';
    const attempt = { ...step, request: crypto.randomUUID() };
    await x.request('site/step', attempt, 409);
    const hits = x.state.hits;
    x.state.browserOnly = null;
    assert.equal((await x.request('site/step', attempt, 409)).code, 'SITE_ATTEMPT');
    assert.equal(x.state.hits, hits);
    writeFileSync(join(x.roots[1], 'notes.md'), 'changed');
    assert.equal(
      (await x.request('site/step', { ...step, request: crypto.randomUUID() }, 409)).code,
      'SITE_CHANGED',
    );
    assert.equal((await x.request('site/connect', choice, 409)).code, 'SITE_CHANGED');
    assert.equal(x.state.hits, hits);
    assert(!existsSync(x.file));
  },
);
test(
  'the chosen button route is immutable on disk and across a new goal, with no replay during preview',
  live,
  async (t) => {
    const { x, choice, pressed, step, html } = await actionScenario(t);
    const { delivery } = await x.request('site/connect', choice);
    assert.deepEqual(delivery.sitePaths[0].steps, ['Details']);
    assert.deepEqual(delivery.sitePaths[0].results[1].values, ['Origin', 'Region', 'East']);
    await x.request('site/step', step, 409);
    const saved = JSON.parse(readFileSync(x.file));
    assert(!JSON.stringify(saved).includes(pressed.path));
    const { parseProfile, forTask } = await import('../dist/delivery/profile.js');
    const parsed = parseProfile(saved);
    const other = forTask(parsed, goal.replace('Spring', 'Winter'));
    assert.equal(other.checks[0].expect, 'Winter');
    assert.deepEqual(other.checks.slice(1), parsed.checks.slice(1));
    assert.deepEqual(other.plan.probes[0].tests.slice(1), parsed.plan.probes[0].tests.slice(1));
    for (const mutate of [
      (p, r) => (r.steps[0].name = 'Other'),
      (p, r) => r.steps.push({ action: 'click', selector: 'button' }),
      (p, r) => r.steps.push({ action: 'button', name: 'Pay' }),
      (p, r) => r.assertions[1].values.reverse(),
      (p, r) => (r.assertions[1].selector = 'div b'),
      (p, r) => (r.assertions[0].attribute = 'name'),
      (p) => (p.checks[2].category = 'required'),
      (p) => (p.checks[2].when = 'Other'),
      (p) => (p.checks[2].expect = 'Other'),
      (p) => p.plan.probes[0].tests.reverse(),
    ]) {
      const candidate = structuredClone(saved);
      mutate(candidate, candidate.plan.probes[0].tests[2]);
      assert.throws(() => parseProfile(candidate));
    }
    await x.launch({ ...x.config, delivery: { scope: x.dir, profile: x.file } });
    const hits = x.state.hits;
    await x.preview(goal.replace('Spring', 'Winter'));
    assert.equal(x.state.hits, hits);
    assert.equal(x.page(1), html);
    writeFileSync(
      join(x.roots[1], 'public/view/index.html'),
      html.replace('>Details<', '>Changed<'),
    );
    const p = await x.preview();
    assert.equal((await x.request('delivery/begin', p, 409)).code, 'SITE_CHANGED');
    assert.deepEqual((await x.api.list()).items, []);
  },
);
for (const [why, variant, state, detail] of [
  ['incomplete group', ".replace('East','')", 'unknown', /完整可见文字/],
  ['ordered result changed', ".replace('East','West')", 'fail', /第 2 项.*第 3 个/],
  [
    'a different button replaced the reviewed one',
    ".replace('>Details<','>New<')",
    'unknown',
    /按钮/,
  ],
  [
    'the click needs another resource',
    `.replace('function reveal(){', 'function reveal(){fetch("/forbidden");')`,
    'unknown',
    /静态|资源|脚本/,
  ],
  [
    'same behavior through another implementation',
    ".replace('function reveal(){','function reveal(){void 0;')",
    'pass',
    /matched/,
  ],
]) {
  test(
    'a restored site path checks the new delivery without promoting it - ' + why,
    live,
    async (t) => {
      const { x, choice, html } = await actionScenario(t, variant);
      await x.request('site/connect', choice);
      await x.launch({ ...x.config, delivery: { scope: x.dir, profile: x.file } });
      const p = await x.preview(goal.replace('Spring', 'Summer'));
      await x.request('delivery/begin', p);
      let job;
      for (let j = 0; j < 200; j++) {
        const s = await x.request('delivery/status?work=' + p.work + '&request=' + p.request);
        job = s.delivery;
        if (!s.live && job.state !== 'running') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const r = await x.api.result(p.work);
      assert.equal(x.page(0), html);
      assert.equal(x.page(1).split('<!-- touched -->').length, 2);
      assert.deepEqual(
        r.cells.filter((c) => c.criterion.method === 'automated').map((c) => c.state),
        ['pass', 'pass', state],
      );
      const check = r.cells.find((c) => c.check === 'web-path-1');
      const records = [...check.facts, ...check.excluded.map((r) => r.fact)];
      assert.match(records[0]?.actual ?? '', detail);
      assert.equal(job.reason, { pass: 'REVIEW', fail: 'LIMIT', unknown: 'UNCONFIRMED' }[state]);
      if (state === 'fail') assert.match(job.detail, /No automatic repair/);
      assert(!r.accepted);
    },
  );
}

function correctionOf(choice) {
  const { ticket, guard, writable, routes } = choice;
  return {
    ticket,
    guard,
    writable,
    routes,
    correction: { path: routes[0].path, result: routes[0].results[1], value: 2, expect: 'West' },
  };
}

test(
  'a correction only changes one observed value and keeps every other choice',
  live,
  async (t) => {
    const { x, choice, pressed, html } = await actionScenario(t);
    const input = correctionOf(choice);
    const c = input.correction;
    const bad = [
      { ...input, expect: 'Spring' },
      { ...input, taskLabel: '首页标题' },
      { ...input, result: choice.result },
      { ...input, routes: [] },
      { ...input, routes: [{ ...choice.routes[0], results: [choice.routes[0].results[0]] }] },
      ...[
        { path: crypto.randomUUID() },
        { result: 63 },
        { value: -1 },
        { value: 3 },
        { expect: 'East' },
        { expect: ' ' },
        { expect: 'password' },
        { expect: 'a\nb\nc\nd' },
        { expect: '越'.repeat(81) },
        { observed: 'Other' },
        { selector: 'h1' },
      ].map((v) => ({ ...input, correction: { ...c, ...v } })),
    ];
    for (const value of bad) await x.request('site/connect', value, 400);
    assert(!existsSync(x.file));
    assert.equal(x.page(1), html);
    const reply = await x.request('site/connect', input);
    assert.deepEqual(await x.request('site/connect', input), reply);
    assert.equal(
      (await x.request('site/connect', { ...input, correction: { ...c, expect: 'Other' } }, 409))
        .code,
      'SITE_CONNECTED',
    );
    assert.equal(reply.delivery.directWebText, undefined);
    assert.deepEqual(reply.delivery.correction, {
      route: 0,
      result: 1,
      value: 2,
      observed: 'East',
    });
    assert.deepEqual(reply.delivery.sitePaths[0].results[1].values, ['Origin', 'Region', 'West']);
    assert.deepEqual(pressed.results[c.result].values, ['Origin', 'Region', 'East']);
    assert.deepEqual(
      reply.delivery.checks.map((r) => [r.id, r.category]),
      [
        ['web-guard', 'protect'],
        ['web-path-1', 'required'],
      ],
    );
    const saved = JSON.parse(readFileSync(x.file));
    const { parseProfile, forTask } = await import('../dist/delivery/profile.js');
    const parsed = parseProfile(saved);
    assert.deepEqual(forTask(parsed, '修复详情页区域显示'), parsed);
    assert.match(parsed.checks[1].when, /East.*West/);
    for (const mutate of [
      (p) => delete p.requireMatchingSite,
      (p) => delete p.correctionSource,
      (p) => delete p.correction,
      (p) => (p.correction.observed = 'West'),
      (p) => (p.correction.observed = 'Other'),
      (p) => (p.correction.route = 1),
      (p) => (p.correction.result = 0),
      (p) => (p.correction.value = 0),
      (p) => (p.taskLabel = '首页标题'),
      (p) => (p.checks[1].category = 'protect'),
      (p) => (p.plan.probes[0].tests[1].assertions[1].values[0] = 'Other'),
    ]) {
      const value = structuredClone(saved);
      mutate(value);
      assert.throws(() => parseProfile(value));
    }
    assert.deepEqual((await x.api.list()).items, []);
  },
);

test('a correction reopened on changed bytes stops before new work or edit', live, async (t) => {
  const { x, choice, html } = await actionScenario(t);
  await x.request('site/connect', correctionOf(choice));
  await x.launch({ ...x.config, delivery: { scope: x.dir, profile: x.file } });
  const replacement = html.replace('East', 'West');
  writeFileSync(join(x.roots[1], 'public/view/index.html'), replacement);
  const p = await x.preview('修复详情页的地区显示，点击 Details 后第三项应为 West。');
  assert.equal((await x.request('delivery/begin', p, 409)).code, 'SITE_CHANGED');
  assert.equal(x.page(1), replacement);
  assert.deepEqual((await x.api.list()).items, []);
});

async function detailScenario(t, patch = '') {
  const x = await scenario(t);
  const original =
    old +
    '<button type="button" id="ride">Ride</button><details><summary>Record</summary><pre id="entry">{"id":9,"route":{"id":4},"row":"West","enabled":true,"note":null}</pre></details><script>document.getElementById("ride").onclick=()=>document.getElementById("entry").textContent=JSON.stringify({id:9,route:{id:7},row:"East",enabled:true,note:null})</script>';
  for (const root of x.roots) {
    writeFileSync(join(root, 'public/view/index.html'), original);
    writeFileSync(
      join(root, 'edit.mjs'),
      script.replace("+'<!-- touched -->'", patch + "+'<!-- touched -->'"),
    );
  }
  await x.launch();
  const start = await x.observe();
  assert.deepEqual(start.disclosures, ['Record']);
  const press = await x.request('site/step', {
    ticket: start.ticket,
    request: crypto.randomUUID(),
    button: start.buttons.indexOf('Ride'),
  });
  assert.deepEqual(press.steps, ['Ride']);
  assert.deepEqual(press.disclosures, ['Record']);
  const expand = {
    ticket: start.ticket,
    request: crypto.randomUUID(),
    path: press.path,
    disclosure: 0,
  };
  const detail = await x.request('site/step', expand);
  assert.deepEqual(detail.disclosures, []);
  assert.deepEqual(detail.buttons, []);
  assert.equal(detail.expanded, 'Record');
  assert.deepEqual(detail.steps, ['Ride']);
  const field = (path) => detail.results.findIndex((r) => r.field.join('.') === path);
  assert.deepEqual(detail.results[field('route.id')].values, ['7']);
  assert.equal(detail.results[field('route.id')].valueType, 'number');
  assert.deepEqual(detail.results[field('id')].values, ['9']);
  const route = { path: detail.path, results: [field('route.id'), field('id'), field('enabled')] };
  const choice = { ...x.choose(start), routes: [route] };
  return { x, original, choice, press, detail, expand, field };
}

test(
  'only the observed disclosure and selected typed fields can become a check',
  live,
  async (t) => {
    const { x, choice, press, detail, expand, field, original } = await detailScenario(t);
    const hits = x.state.hits;
    assert.deepEqual(await x.request('site/step', expand), detail);
    await x.request('site/step', { ...expand, disclosure: 1 }, 409);
    for (const attempt of [
      { button: 0 },
      { expanded: 'Record' },
      { field: ['id'] },
      { selector: 'pre#entry' },
      { disclosure: 1 },
      { path: detail.path },
    ])
      await x.request('site/step', { ...expand, request: crypto.randomUUID(), ...attempt }, 400);
    const { ticket, writable, guard, routes } = choice;
    for (const [result, expect] of [
      ['route.id', '8.5'],
      ['route.id', '08'],
      ['route.id', 'false'],
      ['note', '9'],
      ['enabled', '1'],
      ['row', 'West'],
    ]) {
      await x.request(
        'site/connect',
        {
          ticket,
          writable,
          guard,
          routes,
          correction: { path: detail.path, result: field(result), value: 0, expect },
        },
        400,
      );
    }
    assert.equal(x.state.hits, hits);
    assert(!existsSync(x.file));
    const standalone = await x.request('site/step', {
      ticket,
      request: crypto.randomUUID(),
      disclosure: 0,
    });
    assert.deepEqual(standalone.steps, []);
    const short = standalone.results.findIndex((r) => r.field.join('.') === 'route.id');
    assert.deepEqual(standalone.results[short].values, ['4']);
    const buttonResult = press.results.findIndex((r) => r.selector === 'h1');
    assert(buttonResult >= 0);
    const { delivery } = await x.request('site/connect', {
      ...choice,
      routes: [
        ...routes,
        { path: standalone.path, results: [short] },
        { path: press.path, results: [buttonResult] },
      ],
    });
    assert.equal(delivery.sitePaths.length, 3);
    assert.equal(delivery.sitePaths[1].expanded, 'Record');
    assert.deepEqual(delivery.sitePaths[2].steps, ['Ride']);
    assert(!('expanded' in delivery.sitePaths[2]));
    assert.equal(x.page(1), original);
    assert.deepEqual((await x.api.list()).items, []);
    const { parseProfile } = await import('../dist/delivery/profile.js');
    const saved = JSON.parse(readFileSync(x.file));
    assert(!JSON.stringify(saved).includes('East'));
    const trial = parseProfile(saved).plan.probes[0].tests[2];
    assert.deepEqual(trial.steps, [
      { action: 'button', name: 'Ride' },
      { action: 'expand', name: 'Record' },
    ]);
    assert.deepEqual(trial.assertions[0], {
      selector: 'pre#entry',
      field: ['route', 'id'],
      valueType: 'number',
      values: ['7'],
    });
    for (const mutate of [
      (r) => r.steps.reverse(),
      (r) => (r.steps[1].name = 'Ticket'),
      (r) => r.steps.pop(),
      (r) => (r.steps[1].action = 'click'),
      (r) => r.steps.unshift(...Array(4).fill(r.steps[0])),
      (r) => r.steps.push(r.steps[1]),
      (r) => (r.assertions[0].field = ['id']),
      (r) => (r.assertions[0].valueType = 'string'),
      (r) => (r.assertions[1].values = ['09']),
      (r) => delete r.assertions[0].field,
      (r) => (r.assertions[0].attribute = 'data-id'),
      (r) => (r.assertions[0].selector = 'pre.entry'),
      (r) => (r.assertions[0].field = ['password']),
      (r) => (r.assertions[0].field = ['route.id']),
      (r) => (r.expectedRequest = '/status'),
      (r) => r.assertions.pop(),
    ]) {
      const candidate = structuredClone(saved);
      mutate(candidate.plan.probes[0].tests[2]);
      assert.throws(() => parseProfile(candidate));
    }
  },
);
for (const [why, change, state, whyText] of [
  ['record points at another object', 'route:{id:5}', 'fail', /route\.id.*记录值.*预期 7，实际 5/],
  ['equal text with a different value type', 'route:{id:"7"}', 'fail', /route\.id.*string/],
  ['the selected nested key is missing', 'route:{other:7}', 'unknown', /route\.id.*未读到/],
  ['equivalent JSON field order', 'route:{label:"West",id:7}', 'pass', /matched/],
]) {
  test(
    'a saved detail path checks the exact typed field after delivery - ' + why,
    live,
    async (t) => {
      const { x, choice } = await detailScenario(
        t,
        ".replace('route:{id:7}'," + JSON.stringify(change) + ')',
      );
      await x.request('site/connect', choice);
      await x.launch({ ...x.config, delivery: { scope: x.dir, profile: x.file } });
      const p = await x.preview();
      await x.request('delivery/begin', p);
      let done;
      for (let i = 0; i < 250; i++) {
        const reply = await x.request('delivery/status?work=' + p.work + '&request=' + p.request);
        if (!reply.live && reply.delivery.state !== 'running') {
          done = reply.delivery;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(done?.reason, { pass: 'REVIEW', unknown: 'UNCONFIRMED', fail: 'LIMIT' }[state]);
      const r = await x.api.result(p.work);
      assert(!r.accepted);
      assert.deepEqual(
        r.cells.filter((c) => c.criterion.method === 'automated').map((c) => c.state),
        ['pass', 'pass', state],
      );
      const cell = r.cells.find((c) => c.check === 'web-path-1');
      const facts = [...cell.facts, ...cell.excluded.map((v) => v.fact)];
      assert.match(facts[0].actual, whyText);
    },
  );
}

test(
  'a protected path may replace a landing label but cannot be omitted or forged',
  live,
  async (t) => {
    const { x, press, detail, choice, original, field } = await detailScenario(t);
    const { ticket, writable, routes } = choice;
    const data = {
      ticket,
      writable,
      routes,
      correction: { path: detail.path, result: field('route.id'), value: 0, expect: '8' },
    };
    assert.equal((await x.request('site/connect', data, 400)).code, 'SITE_CONTROL');
    assert.equal(
      (await x.request('site/connect', { ...data, guard: 63 }, 400)).code,
      'SITE_CONTROL',
    );
    const label = press.results.findIndex((r) => r.selector === 'h1');
    assert(label >= 0);
    const keep = { path: press.path, results: [label] };
    await x.request('site/connect', { ...data, routes: [routes[0], routes[0]] }, 400);
    const { delivery } = await x.request('site/connect', { ...data, routes: [keep, ...routes] });
    assert.deepEqual(
      delivery.checks.map((c) => [c.id, c.category]),
      [
        ['web-path-1', 'protect'],
        ['web-path-2', 'required'],
      ],
    );
    assert.deepEqual(delivery.correction, { route: 1, result: 0, value: 0, observed: '7' });
    const saved = JSON.parse(readFileSync(x.file, 'utf8'));
    const { parseProfile } = await import('../dist/delivery/profile.js');
    assert.deepEqual(parseProfile(saved), saved);
    const first = saved.checks.shift();
    saved.combinations[0].checks = saved.combinations[0].checks.filter((s) => s !== first.id);
    saved.plan.probes[0].tests.shift();
    saved.correction.route = 0;
    assert.throws(() => parseProfile(saved));
    await x.launch({ ...x.config, delivery: { scope: x.dir, profile: x.file } });
    await x.preview('点击 Ride 后打开记录详情，恢复对应的编号并保留其他内容。');
    assert.equal(x.page(1), original);
    assert.deepEqual((await x.api.list()).items, []);
  },
);
