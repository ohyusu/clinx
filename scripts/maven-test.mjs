import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import { captureBuild } from '../dist/evidence.js';
import { newId } from '../dist/identity.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { personal, open, deliver, request, target, goal } from '../test/helpers.mjs';

const root = mkdtempSync(join(tmpdir(), 'clinx-routes-'));
const children = [],
  cleanups = [];
const server = createServer();
const dep = 'schedule/target/schedule-1.0.jar';
const service = 'departures/target/departures-1.0.jar';
const code = 'schedule/src/main/java/routes/Schedule.java';
const ui = 'web/routes.js';
const html = 'web/index.html';
function mutate(dir, file, before, after) {
  const source = readFileSync(join(dir, file), 'utf8');
  assert.equal(source.split(before).length, 2, 'Expected a unique mutation site in ' + file);
  writeFileSync(join(dir, file), source.replace(before, after));
}
function webVariant(clean, name, before, after) {
  const dir = join(root, name);
  cpSync(join(clean, 'web'), join(dir, 'web'), { recursive: true });
  mutate(dir, ui, before, after);
  return dir;
}
function build(dir, broken) {
  cpSync('examples/routes', dir, {
    recursive: true,
    filter: (file) => !file.split('/').includes('target'),
  });
  if (broken) {
    mutate(dir, code, 'district == null || district.equals(stop.district())', 'true');
    mutate(dir, ui, 'if (district)', 'if (false)');
  }
  execFileSync('mvn', ['-q', ...(process.env.CLINX_MAVEN_OFFLINE ? ['-o'] : []), 'package'], {
    cwd: dir,
    stdio: 'inherit',
    timeout: 180000,
  });
}
async function start(dir, scheduleDir) {
  const classpath = [service, join(scheduleDir, dep)].join(delimiter);
  const child = spawn('java', ['-cp', classpath, 'routes.Departures'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(child);
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(20000) });
    assert.match(line, /^\d+$/);
    return 'http://127.0.0.1:' + line;
  } finally {
    lines.close();
  }
}
const artifact = (id, path, src, recipe) => ({ id, source: [src], artifact: path, recipe });
const north = '/departures?page=2&district=north';
const all = '/departures?page=2';
const response = (stop, total) => [
  { field: ['stop'], is: stop },
  { field: ['total'], is: total },
];
const baseGoal = {
  ...goal,
  title: 'Search departures by district',
  detail: 'Show only the selected district across pages',
  checks: [
    {
      ...goal.checks[0],
      when: 'Choose North, then Next',
      expect: 'The response contains Cliffs and numeric total 2. The page shows Cliffs · 2.',
    },
    { ...goal.checks[1], when: 'Filter North page 2', expect: 'Stop Cliffs, total 2' },
    {
      ...goal.checks[0],
      id: 'all-page',
      category: 'protect',
      when: 'Choose Next without a filter',
      expect: 'The response contains Ferry and numeric total 3. The page shows Ferry · 3.',
    },
    {
      ...goal.checks[1],
      id: 'all-query',
      category: 'protect',
      when: 'Request page 2 without a filter',
      expect: 'Stop Ferry, total 3',
    },
  ],
  combinations: [
    {
      ...goal.combinations[0],
      data: 'departures',
      checks: ['page', 'query', 'all-page', 'all-query'],
    },
  ],
};
try {
  const a = join(root, 'a'),
    b = join(root, 'b');
  build(a, true);
  build(b, false);
  const pages = {
    clean: b,
    unfiltered: a,
    dropped: webVariant(
      b,
      'dropped',
      'show(viewed.page+1,viewed.district)',
      "show(viewed.page+1,'')",
    ),
    changed: webVariant(
      b,
      'changed',
      'show(viewed.page+1,viewed.district)',
      "show(viewed.page+1,viewed.district && 'west')",
    ),
    render: webVariant(
      b,
      'render',
      "data.stop||'No matches'",
      "district && page === 2 ? 'Ferry' : data.stop||'No matches'",
    ),
  };
  // Keep the service JAR fixed. Only the schedule JAR changes on the Java classpath.
  const services = { broken: await start(b, a), clean: await start(b, b) };
  let active = services.clean,
    stringifyTotal = false,
    pageDir = a;
  const browserRequests = [];
  server.on('request', async (req, res) => {
    try {
      if (req.url.startsWith('/departures')) {
        const viaPage = req.headers.referer === base + '/';
        if (viaPage) browserRequests.push(req.url);
        const r = await fetch(active + req.url);
        let body = Buffer.from(await r.arrayBuffer());
        // A browser-only serialization error leaves the visible text and direct API check intact.
        if (stringifyTotal && req.url === north && viaPage) {
          const data = JSON.parse(body.toString('utf8'));
          body = Buffer.from(JSON.stringify({ ...data, total: String(data.total) }));
        }
        res
          .writeHead(
            r.status,
            Object.fromEntries(
              [...r.headers].filter(([k]) => k.startsWith('x-') || k === 'content-type'),
            ),
          )
          .end(body);
      } else if (req.url === '/' || req.url === '/routes.js') {
        const script = req.url !== '/';
        res
          .writeHead(200, {
            'content-type': script ? 'text/javascript' : 'text/html',
            'cache-control': 'no-store',
          })
          .end(readFileSync(join(pageDir, script ? ui : html)));
      } else res.writeHead(404).end();
    } catch {
      res.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const { api } = await personal({ after: (fn) => cleanups.unshift(fn) });
  let r = await open(api, baseGoal);
  const plan = {
    base,
    combination: 'local',
    work: 'w',
    bindings: [
      { id: 'page', kind: 'asset', path: '/' },
      { id: 'js', kind: 'asset', path: '/routes.js' },
      ...['service', 'schedule'].map((id) => ({
        kind: 'service',
        id,
        path: '/departures',
        header: 'x-' + id,
        instance: 'x-process',
      })),
    ],
    tests: [
      {
        kind: 'http',
        check: 'query',
        path: north,
        status: 200,
        assertions: response('Cliffs', 2),
      },
      {
        kind: 'browser',
        check: 'page',
        path: '/',
        steps: [
          { action: 'wait', selector: '[data-loaded="1-"]' },
          { action: 'select', selector: 'select', value: 'north' },
          { action: 'click', selector: 'form button' },
          { action: 'wait', selector: '[data-loaded="1-north"]' },
          { action: 'click', selector: '#next' },
          // Wait for a completed second page even when Next lost or changed the filter.
          { action: 'wait', selector: '[data-loaded^="2-"]' },
        ],
        expectedRequest: north,
        responseAssertions: response('Cliffs', 2),
        assertions: [{ selector: '[role=status]', values: ['Cliffs · 2'] }],
      },
      {
        kind: 'http',
        check: 'all-query',
        path: all,
        status: 200,
        assertions: response('Ferry', 3),
      },
      {
        kind: 'browser',
        check: 'all-page',
        path: '/',
        steps: [
          { action: 'wait', selector: '[data-loaded="1-"]' },
          { action: 'click', selector: '#next' },
          { action: 'wait', selector: '[data-loaded="2-"]' },
        ],
        expectedRequest: all,
        responseAssertions: response('Ferry', 3),
        assertions: [{ selector: '[role=status]', values: ['Ferry · 3'] }],
      },
    ],
  };
  const assembled = join(root, 'release');
  cpSync(b, assembled, { recursive: true });
  for (const {
    name,
    page = 'clean',
    served = page,
    schedule = 'clean',
    loaded = schedule,
    action,
    focus: expectedFocus,
    restart,
    wrongType,
  } of [
    {
      name: 'Both client and service omit the filter',
      page: 'unfiltered',
      schedule: 'broken',
      action: 'trace-both',
      focus: 'request',
    },
    {
      name: 'Client omits every filter',
      page: 'unfiltered',
      action: 'trace-client',
      focus: 'request',
    },
    { name: 'Next drops the filter', page: 'dropped', action: 'trace-client', focus: 'request' },
    {
      name: 'Next sends another district',
      page: 'changed',
      action: 'trace-client',
      focus: 'request',
    },
    {
      name: 'Wrong rendering after a correct response',
      page: 'render',
      action: 'trace-render',
      focus: 'render',
    },
    {
      name: 'Service ignores the filter',
      schedule: 'broken',
      action: 'trace-service',
      focus: 'response',
    },
    {
      name: 'Wrong schedule JAR on the classpath',
      loaded: 'broken',
      action: 'check-components',
      focus: 'components',
    },
    {
      name: 'Correct classpath but old script loaded',
      served: 'dropped',
      restart: true,
      action: 'check-components',
      focus: 'components',
    },
    {
      name: 'Correct script but total serialized as a string for the browser',
      restart: true,
      wrongType: true,
      action: 'trace-response',
      focus: 'response',
    },
    {
      name: 'Restore numeric totals on the browser route',
      restart: true,
      action: 'review',
      focus: 'matched',
    },
  ]) {
    pageDir = pages[served];
    browserRequests.length = 0;
    active = services[loaded];
    stringifyTotal = Boolean(wrongType);
    if (!restart) {
      cpSync(join(schedule === 'broken' ? a : b, 'schedule'), join(assembled, 'schedule'), {
        recursive: true,
      });
      cpSync(join(pages[page], 'web'), join(assembled, 'web'), { recursive: true });
      const content = await captureBuild(assembled, {
        label: 'Search page build ' + (r.seq + 1),
        summary: 'Verification input',
        configuration: 'pom.xml',
        preview: base,
        components: [
          artifact('page', html, html, 'pom.xml'),
          artifact('js', ui, ui, 'pom.xml'),
          artifact('schedule', dep, code, 'schedule/pom.xml'),
          artifact(
            'service',
            service,
            'departures/src/main/java/routes/Departures.java',
            'departures/pom.xml',
          ),
        ],
      });
      r = await deliver(api, r, content);
    } else {
      const previous = r;
      r = await api.apply(
        request('restart', {
          ...target(r),
          reason: 'Recheck the local preview after a route change',
        }),
      );
      assert.equal(r.candidate, previous.candidate);
      assert.ok(r.window > previous.window);
    }
    const input = { ...plan, rev: r.rev, candidate: r.candidate, window: r.window };
    const preview = await previewProbe(api, input);
    const res = await runProbe(
      api,
      input,
      preview.digest,
      newId(),
      process.env.CLINX_BROWSER_EXECUTABLE,
    );
    r = res.receipt;
    // Verify the actual loopback requests independently of the inspection.
    const initial = '/departures?page=1';
    const missing = served === 'dropped' || served === 'unfiltered';
    const changed = served === 'changed';
    assert.deepEqual(
      browserRequests,
      [
        initial,
        served === 'unfiltered' ? initial : initial + '&district=north',
        missing ? all : changed ? all + '&district=west' : north,
        initial,
        all,
      ],
      name,
    );
    const checks = Object.fromEntries(res.items.map((item) => [item.check, item]));
    const wrongBuild = action === 'check-components';
    const inspection = res.result.cells.find((c) => c.check === 'page').inspection;
    assert.ok(inspection, name);
    const { trace, focus, components, direct } = inspection;
    console.log(
      JSON.stringify({
        name,
        event: inspection.event,
        action: res.result.action,
        focus,
        selection: trace.selection,
        request: trace.request,
        missing: trace.missing,
        changed: trace.changed,
        direct: direct?.outcome ?? null,
        status: trace.status,
        response: trace.response,
        firstDifference: trace.responseIssue ?? null,
        render: trace.render,
        different: components.filter((c) => c.state !== 'matched').map((c) => c.id),
        checks: Object.fromEntries(res.items.map((item) => [item.check, item.outcome])),
      }),
    );
    assert.equal(res.result.action, action, name);
    if (action === 'trace-both') {
      assert.deepEqual(direct, { check: 'query', event: r.seq, outcome: 'fail' });
      assert.equal(checks.page.outcome, 'fail');
      assert.equal(checks.query.outcome, 'fail');
      assert.equal(trace.response, 'unknown');
    }
    assert.equal(res.result.accepted, false);
    assert.equal(res.result.ready, action === 'review');
    // The observations may name a planned field, but must omit received values and URLs.
    assert.doesNotMatch(
      JSON.stringify(res.items),
      /Cliffs|Pines|Ferry|No matches|north|west|\/departures/,
    );
    assert.deepEqual(trace, checks.page.consumer);
    assert.equal(inspection.event, r.seq);
    assert.equal(trace.selection, 'retained');
    assert.equal(trace.request, missing || changed ? 'different' : 'matched');
    assert.deepEqual(trace.missing, missing ? ['district'] : []);
    assert.deepEqual(trace.changed, changed ? ['district'] : []);
    assert.equal(trace.extra, 0);
    assert.equal(trace.status, 200);
    assert.equal(trace.direct, 'query');
    const responseMismatch = loaded === 'broken' || wrongType;
    assert.equal(
      trace.response,
      missing || changed ? 'unknown' : responseMismatch ? 'different' : 'matched',
    );
    const badDisplay = missing || changed || loaded === 'broken' || served === 'render';
    assert.equal(trace.render, badDisplay ? 'different' : 'matched');
    assert.equal(focus, expectedFocus, name);
    const mismatch = served !== page ? 'js' : loaded !== schedule ? 'schedule' : null;
    assert.deepEqual(components.map((c) => c.id).sort(), ['js', 'page', 'schedule', 'service']);
    for (const component of components)
      assert.equal(component.state, component.id === mismatch ? 'different' : 'matched');
    if (wrongBuild) {
      assert.equal(direct, undefined);
      const expected = new Map(res.result.content.components.map((c) => [c.id, c.artifact]));
      for (const item of res.items) {
        assert.equal(item.outcome, 'unknown');
        assert.equal(item.loaded.length, expected.size);
        const different = item.loaded.filter((c) => c.artifact !== expected.get(c.id));
        assert.deepEqual(
          different.map((c) => c.id),
          [mismatch],
        );
      }
    } else {
      assert.equal(direct.check, 'query');
      assert.equal(direct.event, r.seq);
      assert.equal(direct.outcome, checks.query.outcome);
      const protection = res.result.cells.find((c) => c.check === 'all-page').inspection;
      assert.equal(protection.focus, 'matched');
      assert.equal(protection.trace.selection, 'unchecked');
      assert.equal(protection.direct.check, 'all-query');
      assert.equal(checks['all-query'].outcome, 'pass');
      assert.equal(checks['all-page'].outcome, 'pass');
      assert.equal(checks.query.outcome, schedule === 'broken' ? 'fail' : 'pass');
      assert.equal(checks.page.outcome, action === 'review' ? 'pass' : 'fail');
      if (missing || changed) {
        assert.match(checks.page.actual, /Expected successful request/);
        assert.match(checks.page.actual, /Visible DOM/);
      } else if (served === 'render') {
        assert.doesNotMatch(checks.page.actual, /Browser JSON/);
        assert.match(checks.page.actual, /Visible DOM/);
      } else if (schedule === 'broken') {
        assert.match(checks.page.actual, /Browser JSON #1 stop/);
        assert.match(checks.page.actual, /Visible DOM/);
      } else if (wrongType) {
        assert.deepEqual(trace.responseIssue, {
          index: 2,
          field: 'total',
          expected: 'number',
          received: 'string',
        });
        assert.match(checks.page.actual, /Browser JSON #2 total/);
        assert.doesNotMatch(checks.page.actual, /Visible DOM/);
        assert.equal(res.result.passing, 3);
      }
      if (action === 'review') assert.equal(res.result.passing, 4);
    }
  }
} finally {
  for (const f of cleanups) await f();
  server.closeAllConnections();
  server.close();
  for (const p of children)
    if (p.exitCode === null) {
      p.kill();
      await once(p, 'exit').catch(() => {});
    }
  rmSync(root, { recursive: true, force: true });
}
