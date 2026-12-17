import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { bytesHash, digest, newId } from '../dist/identity.js';
import { DeliveryPlan } from '../dist/delivery/plan.js';
import { recommend } from '../dist/delivery/recommend.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { content, deliver, open, personal } from './helpers.mjs';

const executable = process.env.CLINX_BROWSER_EXECUTABLE;
const browser = {
  skip: executable ? false : 'Set CLINX_BROWSER_EXECUTABLE to check request initiators',
};
const planned = '/rows?city=west&page=2';
const other = '/rows?page=2&test=hidden-value';
const send = `fetch('${other}').then(done)`;
async function trial(
  t,
  { source = 'first', optIn = true, correct = false, stale = false, broken = false } = {},
) {
  const hits = [];
  const files = new Map();
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (files.has(req.url)) {
      const mime = req.url === '/' ? 'text/html' : 'text/javascript';
      res.writeHead(200, { 'content-type': mime + '; charset=utf-8' }).end(files.get(req.url));
      return;
    }
    if (req.url === '/rows' || req.url === planned || req.url === other) {
      res.writeHead(200, {
        'content-type': 'application/json',
        build: digest('first'),
        instance: 'one',
      });
      res.end(JSON.stringify({ rows: broken && req.url === planned ? [] : ['a'] }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const definitions = `const target=document.querySelector("button");function done(){document.querySelector("output").textContent="ready"}`;
  const handler = `target.onclick=()=>{fetch('${correct ? planned : other}').then(done)};`;
  const xhr = `function later(){const xhr=new XMLHttpRequest();xhr.open('GET','${other}');xhr.onload=done;xhr.send()}`;
  const assignments = {
    first: [handler, '', ''],
    second: ['target.onclick=()=>later();', xhr, ''],
    inline: ['', '', handler],
    anonymous: [`target.onclick=()=>setTimeout("${send}",1);`, '', ''],
    alias: ['', '', handler + '\n//# sourceURL=' + base + '/alpha.js'],
    duplicate: [`target.onclick=()=>{${send};${send}};`, '', ''],
    earlier: [handler, `fetch('${other}');`, ''],
    changed: ['target.onclick=()=>later();', xhr + '\n//# sourceURL=' + base + '/alpha.js', ''],
  };
  const [a, b, inline] = assignments[source];
  files.set(
    '/',
    `<button>Next</button><output></output><script src="/alpha.js"></script><script src="/beta.js"></script><script>` +
      inline +
      `</script>`,
  );
  files.set('/alpha.js', definitions + a);
  files.set('/beta.js', '/*独立资源*/' + b);
  const assets = [
    { kind: 'asset', id: 'document', path: '/' },
    { kind: 'asset', id: 'one', path: '/alpha.js' },
    { kind: 'asset', id: 'two', path: '/beta.js' },
  ];
  const candidate = content();
  for (const { id, path } of assets) {
    candidate.components.push({
      id,
      source: digest(id),
      recipe: digest('recipe'),
      artifact: stale && id === 'one' ? digest('old') : bytesHash(files.get(path)),
    });
  }
  const p = ['handler', '@view/index.html', '@view/alpha.js', '@view/beta.js'];
  const assertions = [{ field: ['rows'], length: 1 }];
  const plan = DeliveryPlan.parse({
    work: 'w',
    root: '/project',
    links: [{ id: 'view', root: '/view' }],
    writable: p,
    host: { host: 'command', executable: '/tool' },
    browser: executable,
    expiresAt: Date.now() + 60000,
    build: {
      label: 'task',
      summary: 'verify',
      configuration: 'config',
      components: candidate.components.map(({ id }, i) => ({
        id,
        source: [p[i]],
        artifact: p[i],
        recipe: 'recipe',
      })),
    },
    probes: [
      {
        base,
        combination: 'local',
        bindings: [
          ...assets,
          { id: 'app', kind: 'service', path: '/rows', header: 'build', instance: 'instance' },
        ],
        tests: [
          {
            kind: 'browser',
            check: 'page',
            path: '/',
            steps: [
              { action: 'click', selector: 'button' },
              { action: 'wait', selector: 'output:not(:empty)' },
            ],
            expectedRequest: planned,
            responseAssertions: assertions,
            assertions: [{ selector: 'output', values: ['ready'] }],
          },
          { kind: 'http', check: 'query', path: planned, status: 200, assertions },
        ],
      },
    ],
  });
  const { api } = await personal(t);
  const d = await deliver(api, await open(api), candidate);
  const spec = {
    ...plan.probes[0],
    work: plan.work,
    window: d.window,
    candidate: d.candidate,
    rev: d.rev,
  };
  const { digest: approval } = await previewProbe(api, spec, executable);
  const calls = [];
  const record = await runProbe(
    api,
    spec,
    approval,
    newId(),
    executable,
    optIn ? { onInitiator: (...args) => calls.push(args) } : {},
  );
  const hints = new Map(calls.map(([id, component]) => ['local/' + id, component]));
  const saved = await api.result('w');
  assert.doesNotMatch(
    JSON.stringify([record, saved]),
    /hidden-value|initiator|alpha\.js|beta\.js|target\.onclick|127\.0\.0\.1/i,
  );
  const advice = recommend(plan, record.result, hints);
  return { hits, plan, result: record.result, trace: record.items[0].consumer, calls, advice };
}

test(
  'the top external frame identifies the caller, not the HTML, the first script, or its invoking listener',
  browser,
  async (t) => {
    for (const [source, caller, edit] of [
      ['first', 'one', '@view/alpha.js'],
      ['second', 'two', '@view/beta.js'],
    ]) {
      const { plan, hits, result, calls, advice } = await trial(t, { source });
      assert.deepEqual(calls, [['page', caller]]);
      assert.deepEqual(advice.edits, [edit]);
      assert.equal(recommend(plan, result).status, 'uncertain');
      for (const hint of [
        ['local/page', 'document'],
        ['local/page', 'app'],
        ['other/page', caller],
        ['local/query', caller],
      ]) {
        assert.deepEqual(recommend(plan, result, new Map([hint])).edits, []);
      }
      assert.deepEqual(
        hits.sort(),
        [
          '/',
          '/',
          '/',
          '/alpha.js',
          '/alpha.js',
          '/alpha.js',
          '/beta.js',
          '/beta.js',
          '/beta.js',
          '/rows',
          '/rows',
          '/rows',
          '/rows',
          planned,
          other,
        ].sort(),
      );
    }
  },
);

test(
  'inline code, sourceURL aliases, ambiguous and repeated requests never nominate a script',
  browser,
  async (t) => {
    for (const source of ['inline', 'anonymous', 'alias', 'changed', 'duplicate', 'earlier']) {
      const { calls, trace, advice } = await trial(t, { source });
      assert.equal(trace.request, source === 'duplicate' ? 'ambiguous' : 'different', source);
      assert.deepEqual(calls, [], source);
      assert.equal(advice.status, 'uncertain', source);
    }
  },
);

test(
  'request attribution requires opt-in, an actual mismatch and fresh hashes; a direct failure still needs the service',
  browser,
  async (t) => {
    for (const options of [{ optIn: false }, { correct: true }, { stale: true }]) {
      const { calls, advice } = await trial(t, options);
      assert.deepEqual(calls, []);
      assert.equal(advice.status, options.correct ? 'clear' : 'uncertain');
    }
    const { advice } = await trial(t, { source: 'second', broken: true });
    assert.deepEqual(advice.edits, ['handler', '@view/beta.js']);
  },
);
