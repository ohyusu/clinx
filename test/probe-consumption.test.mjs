import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesHash, digest, newId } from '../dist/identity.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { commandFailed } from '../dist/cli.js';
import { observe, record } from './helpers.mjs';
import { content, deliver, goal, open, personal, request, target, temp } from './helpers.mjs';

const apiPath = '/rows?page=2';
const service = {
  kind: 'service',
  id: 'app',
  path: '/rows',
  header: 'X-Build',
  instance: 'X-Instance',
};
const query = {
  kind: 'http',
  check: 'query',
  path: apiPath,
  status: 200,
  assertions: [{ field: ['rows', 0], is: 'North' }],
};
async function fixture(t, { web = false, script, html, controls = {} } = {}) {
  const candidate = content();
  if (html)
    candidate.components.unshift({
      id: 'page',
      source: digest('page'),
      artifact: bytesHash(html),
      recipe: digest('build-page'),
    });
  if (script)
    candidate.components.push({
      id: 'script',
      source: digest('script'),
      artifact: bytesHash(script),
      recipe: digest('build-script'),
    });
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (controls.intercept?.(req, res, hits)) return;
    if (req.url === '/' && html) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
      return;
    }
    if (req.url === '/app.js' && script) {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(script);
      return;
    }
    if (!req.url.startsWith('/rows')) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'X-Build': controls.build ?? digest('first'),
      'X-Instance': controls.instance?.(req, hits) ?? 'node-a',
    });
    res.end(controls.body ?? '{"rows":["North"]}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { api } = await personal(t);
  const initial = await open(
    api,
    web
      ? goal
      : {
          ...goal,
          checks: [goal.checks[1]],
          combinations: [{ ...goal.combinations[0], checks: ['query'] }],
        },
  );
  const delivered = await deliver(api, initial, candidate);
  const plan = {
    base: 'http://127.0.0.1:' + server.address().port,
    combination: 'local',
    work: 'w',
    candidate: delivered.candidate,
    rev: delivered.rev,
    window: delivered.window,
    bindings: [service],
    tests: [query],
    timeoutMs: 5000,
  };
  if (web) {
    plan.bindings.push({ kind: 'asset', id: 'page', path: '/' });
    if (script) plan.bindings.push({ kind: 'asset', id: 'script', path: '/app.js' });
    plan.tests.push({
      kind: 'browser',
      path: '/',
      check: 'page',
      steps: [
        { action: 'wait', selector: '[data-ready]' },
        { action: 'click', selector: 'button' },
        { action: 'wait', selector: '[data-done]' },
      ],
      expectedRequest: apiPath,
      assertions: [{ selector: 'output', values: ['North'] }],
    });
  }
  const preview = () => previewProbe(api, plan);
  const run = async (options = {}) =>
    runProbe(api, plan, (await preview()).digest, newId(), undefined, options);
  return { api, plan, preview, run, hits, controls };
}

test('a stale build on the tested route cannot reuse a prior passing sample', async (t) => {
  const { api, controls, run, hits } = await fixture(t);
  const valid = await run();
  assert.equal(valid.result.ready, true);
  assert.equal(hits.length, 3);
  controls.build = digest('different-artifact');
  const drift = await run();
  assert.equal(drift.items[0].outcome, 'unknown');
  assert.equal(drift.items[0].loaded[0].artifact, controls.build);
  assert.equal(drift.result.ready, false);
  assert.equal(drift.result.action, 'check-components');
  assert.equal((await api.result('w')).accepted, false);
});
test('instance replacement, absent headers, malformed JSON and type mismatches cannot pass', async (t) => {
  const { controls, run } = await fixture(t);
  controls.instance = (req) => (req.url === apiPath ? 'switched' : 'original');
  const switched = await run();
  assert.equal(switched.items[0].outcome, 'unknown');
  assert.match(switched.items[0].actual, /instance/);
  controls.intercept = (req, res) => {
    if (req.url !== apiPath) return false;
    res.end('{"rows":["North"]}');
    return true;
  };
  assert.equal((await run()).items[0].outcome, 'unknown');
  delete controls.intercept;
  delete controls.instance;
  for (const body of ['{"rows":', '{"rows":{"0":"North"}}', Buffer.from([0xff])]) {
    controls.body = body;
    assert.equal((await run()).items[0].outcome, 'fail');
  }
});
test('the preview rejects vacuous tests, ambiguous bindings and unreviewed paths without any traffic', async (t) => {
  const { api, plan, hits } = await fixture(t);
  for (const invalid of [
    { ...plan, tests: [{ ...query, assertions: [] }] },
    { ...plan, tests: [query, query] },
    { ...plan, bindings: [{ ...service, instance: 'x-build' }] },
    { ...plan, bindings: [{ kind: 'asset', id: 'app', path: '/download.json' }] },
    { ...plan, tests: [{ ...query, path: '/rows/../rows' }] },
    { ...plan, tests: [{ ...query, path: '//example.invalid/' }] },
  ])
    await assert.rejects(previewProbe(api, invalid));
  assert.equal(hits.length, 0);
});
test('abort after reservation holds the original operation and prevents hidden retries', async (t) => {
  const { api, preview, plan, controls, hits } = await fixture(t);
  const { digest: approval } = await preview();
  const controller = new AbortController();
  controls.intercept = () => {
    controller.abort();
    return true;
  };
  const invoke = () =>
    runProbe(api, plan, approval, 'same-id', undefined, { signal: controller.signal });
  await assert.rejects(invoke(), { code: 'STOPPED' });
  assert.equal((await api.result('w')).work.pending.id, 'same-id');
  await assert.rejects(invoke(), { code: 'PENDING' });
  assert.equal(hits.length, 1);
});
test('open feedback requires a real later execution against the selected check', async (t) => {
  const { api, run } = await fixture(t);
  const before = await run();
  await api.apply(
    request('feedback', {
      ...target(before.receipt),
      issue: { combination: 'local', check: 'query', description: 'Verify the second page again' },
    }),
  );
  const close = async () => {
    const r = await api.result('w');
    return api.apply(
      request('close', {
        ...target(r.work),
        issueId: r.issues[0].id,
        evidence: r.evidence,
        reason: 'Observed the new result',
      }),
    );
  };
  await assert.rejects(close(), { code: 'RETEST' });
  await pause(5);
  const retest = await run();
  assert.notEqual(retest.items[0].reference, before.items[0].reference);
  assert.equal(retest.result.action, 'retest-feedback');
  await close();
  assert.equal((await api.result('w')).action, 'review');
});
test('browser preview binds the exact executable bytes before launch', async (t) => {
  const { api, plan, hits } = await fixture(t, { web: true, html: '<p>demo</p>' });
  const file = join(temp(t), 'browser');
  writeFileSync(file, '#!/bin/sh\nexit 1', { mode: 0o700 });
  const reviewed = await previewProbe(api, plan, file);
  writeFileSync(file, '#!/bin/sh\nexit 2');
  await assert.rejects(runProbe(api, plan, reviewed.digest, 'different', file), { code: 'STALE' });
  assert.equal(hits.length, 0);
  assert.equal((await api.result('w')).work.pending, null);
});

const executable = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  skip: executable
    ? false
    : 'Select a trusted local Chromium executable using CLINX_BROWSER_EXECUTABLE',
};
const html = '<!doctype html><button>Load</button><output></output><script src="/app.js"></script>';
const script = `
const out=document.querySelector('output');
const display=async()=>{const response=await fetch('/rows?page=2');out.innerText=(await response.json()).rows[0];out.dataset.done='true'};
document.querySelector('button').onclick=display;
out.innerText='Ready';out.dataset.ready='true';
`;

test(
  'real Chromium confirms paired resources and service data and rejects an instance switch between consumers',
  live,
  async (t) => {
    const { run, controls } = await fixture(t, { web: true, script, html });
    const first = await run();
    assert.equal(first.result.passing, 2, JSON.stringify(first.items));
    assert.equal(first.result.accepted, false);
    assert.match(first.items[0].actual, /Companion assets/);
    let calls = 0;
    controls.instance = () => (++calls > 3 ? 'different' : 'initial');
    const changed = await run();
    assert(
      changed.items.every((r) => r.outcome === 'unknown'),
      JSON.stringify(changed.items),
    );
    assert(!changed.result.ready);
  },
);
test(
  'a preload request before clicking cannot satisfy the declared interaction',
  live,
  async (t) => {
    const stale = script.replace("document.querySelector('button').onclick=display;", 'display();');
    const { run, plan } = await fixture(t, { web: true, script: stale, html });
    plan.tests[1].steps[0].selector = '[data-done]';
    const sample = await run();
    assert.equal(sample.items[1].outcome, 'fail', JSON.stringify(sample.items));
    assert.match(sample.items[1].actual, /after the last action/);
  },
);
test(
  'download-only scripts, missing resources and invisible matches do not prove a user saw the result',
  live,
  async (t) => {
    const inline = html.replace(
      '<script src="/app.js"></script>',
      '<script>fetch("/app.js");' + script + '</script>',
    );
    const { run } = await fixture(t, { web: true, html: inline, script });
    const inactive = await run();
    assert(
      inactive.items.every((r) => r.outcome === 'unknown'),
      JSON.stringify(inactive.items),
    );
    const invisible = await fixture(t, {
      web: true,
      html: html.replace(
        '<output></output>',
        '<output hidden></output><output style="opacity:0">North</output>',
      ),
      script,
    });
    invisible.plan.tests[1].steps = invisible.plan.tests[1].steps.filter(
      (s) => s.action === 'click',
    );
    const hidden = await invisible.run();
    assert.equal(hidden.items[1].outcome, 'fail', JSON.stringify(hidden.items));
    assert.match(hidden.items[1].actual, /Visible DOM/);
    const missing = await fixture(t, {
      web: true,
      html,
      script,
      controls: {
        intercept(req, res) {
          if (req.url !== '/app.js') return false;
          res.writeHead(404).end();
          return true;
        },
      },
    });
    missing.plan.tests[1].steps = [];
    const unavailable = await missing.run();
    assert(!unavailable.result.ready);
    assert.equal(unavailable.items[1].outcome, 'unknown');
  },
);

test(
  'browser-only script replacement cannot be certified by matching direct downloads',
  live,
  async (t) => {
    let served = 0;
    const { run } = await fixture(t, {
      web: true,
      html,
      script,
      controls: {
        intercept(req, res) {
          if (req.url !== '/app.js' || ++served !== 2) return false;
          res.writeHead(200, { 'Content-Type': 'application/javascript' });
          res.end(script + '\n// other build');
          return true;
        },
      },
    });
    const checked = await run();
    assert.equal(served, 3);
    assert(!checked.result.ready);
    assert.equal(checked.items[1].outcome, 'unknown');
    assert.match(checked.items[1].actual, /Asset bytes changed/);
  },
);

test('a redirected browser resource cannot leave the approved loopback origin', live, async (t) => {
  let redirected = 0;
  const secondary = createServer((_req, res) => {
    redirected++;
    res.end(script);
  });
  secondary.listen(0, '127.0.0.1');
  await once(secondary, 'listening');
  t.after(() => {
    secondary.closeAllConnections();
    secondary.close();
  });
  let served = 0;
  const { run, plan } = await fixture(t, {
    web: true,
    html,
    script,
    controls: {
      intercept(req, res) {
        if (req.url !== '/app.js' || ++served !== 2) return false;
        res.writeHead(302, {
          Location: 'http://127.0.0.1:' + secondary.address().port + '/target',
        });
        res.end();
        return true;
      },
    },
  });
  plan.tests[1].steps = [];
  const checked = await run();
  assert.equal(redirected, 0);
  assert(!checked.result.ready);
  assert.match(checked.items[1].actual, /Redirect/);
});

test('replacement during the reservation cannot launch a different browser', async (t) => {
  const { api, plan, hits } = await fixture(t, { web: true, html: '<p>Demo</p>' });
  const file = join(temp(t), 'browser');
  writeFileSync(file, '#!/bin/sh\nexit 1', { mode: 0o700 });
  const review = await previewProbe(api, plan, file);
  const reserve = api.reserveProbe.bind(api);
  api.reserveProbe = async (input) => {
    const r = await reserve(input);
    writeFileSync(file, '#!/bin/sh\nexit 2');
    return r;
  };
  await assert.rejects(runProbe(api, plan, review.digest, 'swapped', file), { code: 'DRIFT' });
  assert.equal(hits.length, 0);
  assert.equal((await api.result('w')).work.pending.id, 'swapped');
});

test('a newer passing window cannot make an earlier CLI verification succeed', async (t) => {
  const { api, run, plan } = await fixture(t);
  const observeOriginal = api.observe.bind(api);
  api.observe = async (command, mode) => {
    const receipt = await observeOriginal(command, mode);
    const again = await api.apply(
      request('restart', { ...target(receipt), reason: 'Use new conditions' }),
    );
    await observeOriginal(
      request('record', { ...target(again), items: [observe(content(), 'query')] }),
      'adapter',
    );
    return receipt;
  };
  const result = await run();
  assert.equal(result.items[0].outcome, 'pass');
  assert.equal(result.result.ready, true);
  assert.notEqual(plan.window, result.result.work.window);
  assert.equal(result.applicable, false);
  assert.ok(commandFailed(['probe', '--approve'], result));
});

test('browser details require a matching reservation and cannot enter as attachments or human review', async (t) => {
  const { api } = await personal(t);
  const r = await deliver(api, await open(api));
  const item = {
    ...observe(content()),
    consumer: {
      selection: 'retained',
      request: 'matched',
      missing: [],
      changed: [],
      extra: 0,
      status: 200,
      response: 'matched',
      render: 'matched',
    },
  };
  for (const mode of ['manual', 'adapter'])
    await assert.rejects(record(api, r, [item], mode), { code: 'METHOD' });
  await assert.rejects(api.apply(request('record', { ...target(r), items: [item] })), {
    code: 'METHOD',
  });
  assert.equal((await api.result('w')).work.seq, r.seq);
});
