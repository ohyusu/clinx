import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { bytesHash, digest, newId } from '../dist/identity.js';
import { previewProbe, runProbe } from '../dist/probe.js';
import { render } from '../dist/output.js';
import { inspectionNote } from '../dist/handoff.js';
import { commandFailed } from '../dist/cli.js';
import { content, deliver, goal, open, personal } from './helpers.mjs';

const live = {
  skip: process.env.CLINX_BROWSER_EXECUTABLE ? false : 'Set CLINX_BROWSER_EXECUTABLE for Chromium',
};
const path = '/rows?city=north&page=2';
const assertions = [
  { field: ['rows', 0, 'city'], is: 'North' },
  { field: ['total'], is: 2 },
  { field: ['more'], is: false },
  { field: ['next'], is: null },
];
const correct = '{"rows":[{"city":"North"}],"total":2,"more":false,"next":null}';
const wrong = correct.replace('North', 'unexpected-private-sample');

// A static result deliberately hides failures in the browser's service call.
const html = `<!doctype html><input><button>Next</button><output>North</output>
<script>
const input = document.querySelector('input');
const out = document.querySelector('output');
const read = (name, url = '${path}') =>
  fetch(url, {headers: {'X-Scenario': name}}).then(r => r.text());
input.oninput = async () => {
  if (input.value === 'preload') {
    await read('early');
    input.dataset.ready = 'yes';
  }
};
document.querySelector('button').onclick = async () => {
  const name = input.value;
  try {
    if (name === 'xhr') {
      const req = new XMLHttpRequest();
      req.open('GET', '${path}');
      req.setRequestHeader('X-Scenario', name);
      await new Promise(resolve => { req.onloadend = resolve; req.send() });
    } else if (name === 'mixed') {
      await read(name);
      await read(name, '/rows?page=2');
    } else if (name === 'swapped') {
      await read(name, '/rows?page=2&city=north');
    } else if (name === 'extra') {
      await read(name, '/rows?page=2&city=north&city=secret-sample&internal-key=one');
    } else if (name === 'query') {
      await read(name, '/rows?page=2');
    } else {
      await read(name);
      if (name === 'conflict') await read('again');
      if (name === 'repeat' || name === 'errors') await read(name);
    }
    if (name === 'dom') out.innerText = 'South';
  } catch {} finally {
    out.dataset.done = 'yes';
  }
};
</script>`;

async function fixture(t, names, respond = () => false, directBody = correct, document = html) {
  const hits = [];
  const server = createServer((req, res) => {
    const scenario = req.headers['x-scenario'];
    hits.push([req.url, scenario]);
    if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(document);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-Build', digest('first'));
    res.setHeader('X-Instance', 'fixture');
    if (!scenario) return res.end(directBody);
    if (!respond(scenario, res)) res.end(correct);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { api } = await personal(t);
  const checks = [...names, 'direct'];
  const work = await open(api, {
    ...goal,
    checks: checks.map((id) => ({ ...goal.checks[id === 'direct' ? 1 : 0], id })),
    combinations: [{ ...goal.combinations[0], checks }],
  });
  const candidate = content();
  candidate.components.push({
    id: 'page',
    source: digest('page'),
    recipe: digest('build'),
    artifact: bytesHash(document),
  });
  const delivered = await deliver(api, work, candidate);
  const plan = {
    work: 'w',
    rev: delivered.rev,
    candidate: delivered.candidate,
    window: delivered.window,
    combination: 'local',
    base: 'http://127.0.0.1:' + server.address().port,
    timeoutMs: 4000,
    bindings: [
      { kind: 'asset', id: 'page', path: '/' },
      { kind: 'service', id: 'app', path: '/rows', header: 'X-Build', instance: 'X-Instance' },
    ],
    tests: [
      { kind: 'http', path, check: 'direct', status: 200, assertions },
      ...names.map((check) => ({
        kind: 'browser',
        path: '/',
        check,
        steps: [
          { action: 'fill', selector: 'input', value: check },
          ...(check === 'preload' ? [{ action: 'wait', selector: '[data-ready]' }] : []),
          { action: 'click', selector: 'button' },
          { action: 'wait', selector: '[data-done]' },
        ],
        expectedRequest: path,
        responseAssertions: assertions,
        assertions: [{ selector: 'output', values: ['North'] }],
      })),
    ],
  };
  const run = async () => {
    const approval = await previewProbe(api, plan);
    const sample = await runProbe(api, plan, approval.digest, newId());
    return { ...sample, byCheck: Object.fromEntries(sample.items.map((i) => [i.check, i])) };
  };
  return { api, plan, hits, run };
}

test('browser JSON needs a bound request and reviewed nonempty assertions', async (t) => {
  const { api, plan, hits } = await fixture(t, ['fetch']);
  const preview = () => previewProbe(api, plan, process.execPath);
  const original = plan.tests[1];
  const first = await preview();
  const { expectedRequest, ...withoutRequest } = original;
  for (const invalid of [
    withoutRequest,
    { ...original, expectedRequest: '/' },
    { ...original, responseAssertions: [] },
    { ...original, responseAssertions: [{ field: ['rows'], is: {} }] },
    { ...original, responseAssertions: Array(51).fill(assertions[0]) },
    { ...original, assertions: [{ selector: 'output', values: [] }] },
  ]) {
    plan.tests[1] = invalid;
    await assert.rejects(preview());
  }
  plan.tests[1] = { ...original, responseAssertions: [{ field: ['total'], is: 1 }] };
  await assert.rejects(runProbe(api, plan, first.digest, newId(), process.execPath), {
    code: 'STALE',
  });
  assert.deepEqual(hits, []);
});

test(
  'Chromium checks fetch and XHR bytes even when HTTP and the visible row match',
  live,
  async (t) => {
    const { run, hits } = await fixture(
      t,
      ['fetch', 'xhr', 'wrong', 'query', 'preload', 'dom'],
      (name, res) => {
        if (['wrong', 'preload'].includes(name)) return res.end(wrong);
      },
    );
    const sample = await run();
    const { byCheck } = sample;
    const inspection = Object.fromEntries(sample.result.cells.map((c) => [c.check, c.inspection]));
    assert.equal(sample.applicable, false);
    assert.equal(inspection.fetch.focus, 'matched');
    assert.equal(inspection.wrong.focus, 'response');
    assert.equal(inspection.preload.focus, 'response');
    assert.equal(inspection.query.focus, 'request');
    assert.equal(inspection.dom.focus, 'render');
    assert.deepEqual(inspection.query.trace.missing, ['city']);
    assert.equal(inspection.query.trace.response, 'unknown');
    assert.deepEqual(inspection.wrong.direct, {
      event: sample.receipt.seq,
      check: 'direct',
      outcome: 'pass',
    });
    const text = render(sample, false);
    assert.match(text, /request different  ·  missing city/);
    assert.match(text, /JSON matched  ·  visible DOM different/);
    assert.doesNotMatch(text, /South|unexpected-private-sample/);
    const excerpt = inspectionNote(sample.result, 'local', 'query');
    assert.match(excerpt.text, /缺少 city/);
    assert.doesNotMatch(excerpt.text, /South|unexpected-private-sample|city=north|\/rows/);
    assert.throws(() => inspectionNote(sample.result, 'local', 'fetch'), { code: 'UNAVAILABLE' });
    for (const check of ['direct', 'fetch', 'xhr'])
      assert.equal(byCheck[check].outcome, 'pass', byCheck[check].actual);
    for (const check of ['wrong', 'preload']) {
      assert.equal(byCheck[check].outcome, 'fail', byCheck[check].actual);
      assert.match(byCheck[check].actual, /Browser JSON #1 rows.0.city/);
      assert.doesNotMatch(byCheck[check].actual, /Visible DOM/);
    }
    assert.equal(byCheck.query.outcome, 'fail');
    assert.match(byCheck.query.actual, /after the last action/);
    assert.equal(byCheck.dom.outcome, 'fail');
    assert.match(byCheck.dom.actual, /Visible DOM/);
    assert.equal(sample.result.ready, false);
    assert.doesNotMatch(JSON.stringify(sample), /unexpected-private-sample/);
    assert.equal(hits.filter(([url, scenario]) => url === path && !scenario).length, 1);
  },
);

test(
  'Chromium requires valid JSON, exact scalar types, unambiguous responses and stable identity',
  live,
  async (t) => {
    const replies = {
      mixed: correct,
      conflict: wrong,
      repeat: correct,
      errors: correct,
      malformed: '{"rows":',
      invalid: Buffer.from([0xff]),
      array: correct.replace('[{"city":"North"}]', '{"0":{"city":"North"}}'),
      count: correct.replace('2', '"2"'),
      missing: correct.replace(',"next":null', ''),
      service: correct,
      switched: correct,
    };
    const { run } = await fixture(t, Object.keys(replies), (name, res) => {
      if (name === 'service' || name === 'errors') res.statusCode = 503;
      if (name === 'switched') res.setHeader('X-Instance', 'another');
      if (name in replies) return res.end(replies[name]);
    });
    const { byCheck } = await run();
    for (const name of ['mixed', 'conflict', 'repeat', 'errors', 'switched'])
      assert.equal(byCheck[name].outcome, 'unknown', byCheck[name].actual);
    assert.match(byCheck.conflict.actual, /Multiple browser responses/);
    assert.equal(byCheck.mixed.consumer.request, 'ambiguous');
    assert.equal(byCheck.mixed.consumer.response, 'unknown');
    assert.deepEqual(byCheck.mixed.consumer.missing, []);
    assert.match(byCheck.switched.actual, /instance/);
    for (const name of ['malformed', 'invalid', 'array', 'count', 'missing', 'service'])
      assert.equal(byCheck[name].outcome, 'fail', byCheck[name].actual);
    assert.match(byCheck.count.actual, /Browser JSON #2 total/);
    assert.match(byCheck.missing.actual, /Browser JSON #4 next missing/);
    assert.match(byCheck.service.actual, /503/);
  },
);

test('partial, oversized and unfinished browser responses cannot qualify', live, async (t) => {
  const { run, hits } = await fixture(t, ['partial', 'oversize', 'timeout'], (name, res) => {
    if (name === 'partial') return res.writeHead(206).end(correct);
    if (name === 'oversize') return res.end(correct + ' '.repeat(4 * 1024 * 1024));
    res.write(correct);
    return true;
  });

  const { byCheck, result } = await run();
  for (const name of ['partial', 'oversize', 'timeout']) {
    assert(hits.some(([, scenario]) => scenario === name));
    assert.equal(byCheck[name].outcome, 'unknown', byCheck[name].actual);
  }
  assert.match(byCheck.partial.actual, /complete browser response/);
  assert.match(byCheck.oversize.actual, /budget/);
  assert.equal(result.ready, false);
});

test(
  'the diagnostic compares only approved parameters, redacts values and rejects near matches',
  live,
  async (t) => {
    const { run, plan } = await fixture(t, ['swapped', 'extra', 'fetch'], undefined, wrong);
    plan.tests[0].assertions = assertions.slice(0, 1);
    const result = await run();
    const { byCheck } = result;
    assert.equal(byCheck.direct.outcome, 'fail');
    assert.equal(byCheck.swapped.consumer.request, 'different');
    assert.equal(byCheck.swapped.outcome, 'fail');
    assert.deepEqual(byCheck.swapped.consumer.missing, []);
    assert.deepEqual(byCheck.swapped.consumer.changed, []);
    assert.equal(byCheck.extra.consumer.extra, 1);
    assert.deepEqual(byCheck.extra.consumer.changed, ['city']);
    assert.equal(byCheck.fetch.consumer.direct, undefined);
    assert.equal(result.result.cells.find((c) => c.check === 'fetch').inspection.direct, undefined);
    assert.doesNotMatch(
      JSON.stringify(result),
      /secret-sample|internal-key|unexpected-private-sample|city=north/,
    );
  },
);

test(
  'a conflicting rerun never reuses a browser hint and independent events are not paired',
  live,
  async (t) => {
    let issue = false;
    const { run, api, plan } = await fixture(t, ['fetch'], (name, res) => {
      if (issue && name === 'fetch') return res.end(wrong);
    });
    const first = await run();
    assert.equal(first.applicable, true);
    assert.equal(commandFailed(['probe', '--approve'], first), false);
    assert.equal(first.result.cells[0].inspection.direct.event, first.receipt.seq);
    plan.tests.shift();
    const second = await run();
    assert.equal(second.result.cells[0].inspection.direct, undefined);
    assert.equal(second.result.cells[0].inspection.event, second.receipt.seq);
    issue = true;
    const third = await run();
    assert.equal(third.result.action, 'investigate-conflict');
    assert.equal(third.result.cells[0].inspection, undefined);
    assert.equal(third.applicable, false);
    assert.throws(() => inspectionNote(third.result, 'local', 'fetch'), { code: 'UNAVAILABLE' });
    assert.deepEqual((await api.result('w')).cells, third.result.cells);
  },
);

function compareRows(plan, length) {
  const checks = [
    { field: ['total'], is: 2 },
    { field: ['rows'], length },
  ];
  plan.tests[0].assertions = checks;
  plan.tests[1].responseAssertions = checks;
}

test('both JSON consumers require a single reviewed, nonnegative integral array length', async (t) => {
  const { api, plan, hits } = await fixture(t, ['fetch']);
  const preview = () => previewProbe(api, plan, process.execPath);
  compareRows(plan, 2);
  const approval = await preview();
  for (const [index, key] of [
    [0, 'assertions'],
    [1, 'responseAssertions'],
  ]) {
    const test = plan.tests[index];
    const original = test[key];
    for (const invalid of [
      { field: ['rows'] },
      { length: 2 },
      { field: ['rows'], length: 2, is: null },
      { field: ['rows'], length: 2, extra: true },
      ...[-1, 0.25, '2', true, null, Number.MAX_SAFE_INTEGER + 1].map((length) => ({
        field: ['rows'],
        length,
      })),
    ]) {
      test[key] = [invalid];
      await assert.rejects(preview());
    }
    test[key] = original;
  }
  compareRows(plan, 0);
  await assert.rejects(runProbe(api, plan, approval.digest, newId(), process.execPath), {
    code: 'STALE',
  });
  assert.deepEqual(hits, []);
});

test(
  'HTTP and the actual browser response agree on exact array sizes, regardless of visible text',
  live,
  async (t) => {
    const row = { city: 'withheld-row-value' };
    for (const [label, rows, length, issue] of [
      ['exact', [row, row], 2],
      ['empty', [], 0],
      ['extra row', [row, row, row], 2, { received: 'array', length: 'longer' }],
      ['missing row', [row], 2, { received: 'array', length: 'shorter' }],
      ['empty instead of two', [], 2, { received: 'array', length: 'shorter' }],
      ['missing field', undefined, 2, { received: 'missing' }],
      ['object with a length property', { 0: row, 1: row, length: 2 }, 2, { received: 'object' }],
      ['string with the same length', 'xx', 2, { received: 'string' }],
    ]) {
      await t.test(label, async (child) => {
        const body = JSON.stringify({ rows, total: 2, detail: 'withheld-unselected-value' });
        const { plan, run } = await fixture(child, ['fetch'], (_name, res) => res.end(body), body);
        compareRows(plan, length);
        const sample = await run();
        const { direct, fetch } = sample.byCheck;
        const outcome = issue ? 'fail' : 'pass';
        assert.equal(direct.outcome, outcome);
        assert.equal(fetch.outcome, outcome);
        assert.equal(fetch.consumer.direct, 'direct');
        assert.equal(fetch.consumer.render, 'matched');
        assert.equal(fetch.consumer.response, issue ? 'different' : 'matched');
        assert.deepEqual(
          fetch.consumer.responseIssue,
          issue ? { index: 2, field: 'rows', expected: 'array', ...issue } : undefined,
        );
        assert.doesNotMatch(JSON.stringify(sample), /withheld-row-value|withheld-unselected-value/);
      });
    }
  },
);

test(
  'a valid direct array cannot excuse extra browser rows or pair with a different reviewed size',
  live,
  async (t) => {
    const body = JSON.stringify({ total: 2, rows: [1, 2] });
    const { plan, run } = await fixture(
      t,
      ['xhr'],
      (_name, res) => res.end(JSON.stringify({ total: 2, rows: [1, 2, 'withheld-extra-row'] })),
      body,
    );
    compareRows(plan, 2);
    const first = await run();
    assert.equal(first.byCheck.direct.outcome, 'pass');
    assert.equal(first.byCheck.xhr.outcome, 'fail');
    const cell = first.result.cells.find((c) => c.check === 'xhr');
    assert.deepEqual(cell.inspection.direct, {
      event: first.receipt.seq,
      check: 'direct',
      outcome: 'pass',
    });
    assert.deepEqual(cell.inspection.trace.responseIssue, {
      index: 2,
      field: 'rows',
      expected: 'array',
      received: 'array',
      length: 'longer',
    });
    assert.match(render(first, false), /rows array longer than expected/);
    const note = inspectionNote(first.result, 'local', 'xhr');
    assert.match(note.text, /rows 数组元素多于预期/);
    assert.doesNotMatch(note.text, /withheld-extra-row/);
    assert.doesNotMatch(JSON.stringify(first), /withheld-extra-row/);
    plan.tests[1].responseAssertions = [
      { field: ['total'], is: 2 },
      { field: ['rows'], length: 3 },
    ];
    const second = await run();
    assert.equal(second.byCheck.xhr.outcome, 'pass');
    assert.equal(second.byCheck.xhr.consumer.direct, undefined);
  },
);

test(
  'a wrong browser request and a comparable failed direct check need both paths retested',
  live,
  async (t) => {
    const { run, plan } = await fixture(t, ['query'], undefined, wrong);
    const paired = (await run()).result;
    const row = paired.cells.find((c) => c.check === 'query');
    assert.equal(row.inspection.focus, 'request');
    assert.equal(row.inspection.direct.outcome, 'fail');
    assert.equal(row.inspection.trace.response, 'unknown');
    assert.deepEqual(row.inspection.trace.missing, ['city']);
    assert.equal(paired.action, 'trace-both');
    assert.equal(paired.accepted, false);
    assert.equal(paired.ready, false);
    const note = inspectionNote(paired, 'local', 'query');
    assert.match(JSON.stringify(note), /直连也失败/);
    // An older direct failure is still a blocker but no longer a same-run comparison.
    plan.tests.shift();
    const unpaired = (await run()).result;
    assert.equal(unpaired.cells.find((c) => c.check === 'query').inspection.direct, undefined);
    assert.equal(unpaired.action, 'trace-service');
  },
);
test(
  'a failed HTTP check with different assertions cannot create a two-path diagnosis',
  live,
  async (t) => {
    const { run, plan } = await fixture(t, ['query'], undefined, wrong);
    plan.tests[0].assertions = assertions.slice(0, 1);
    const { result } = await run();
    assert.equal(result.action, 'trace-service');
    assert.equal(result.cells.find((c) => c.check === 'query').inspection.direct, undefined);
  },
);

const selectionDocument = `<!doctype html><meta charset="utf-8">
<button id="next">Next</button><output id="region">Start</output>
<button id="right">View North</button><button id="wrong">View South</button>
<button id="network">View East</button><button id="dead">View Hill</button>
<button id="swap">View Valley</button><output id="current">Existing</output>
<script>
const by = id=>document.getElementById(id);
by('next').onclick=async()=>{
 const data=await (await fetch('/rows?city=north&page=2')).json();
 by('region').textContent=data.rows[0].city;
 by('region').dataset.ready='yes';
};
by('right').onclick=()=>setTimeout(()=>by('current').textContent='N07',280);
by('wrong').onclick=()=>by('current').textContent='non-public-wrong-record';
by('network').onclick=()=>{by('current').textContent='N07';setTimeout(()=>fetch('/rows?unapproved=1'),100)};
by('dead').onclick=()=>by('region').textContent='Other';
by('swap').onclick=()=>by('current').textContent='N07';
</script>`;
const followButton = (name, label) => {
  const next = { selector: '#next', label: 'Next' };
  return {
    steps: [
      {
        action: 'click',
        selector: next.selector,
        reviewed: { label: next.label, identity: digest(next) },
      },
      { action: 'wait', selector: '#region[data-ready]' },
    ],
    assertions: [{ selector: '#region', values: ['North'] }],
    outcome: { button: { selector: '#' + name, label }, selector: '#current', values: ['N07'] },
  };
};

test(
  'the selected result is attributable only to the same reviewed browser visit',
  live,
  async (t) => {
    const checks = {
      right: 'View North',
      wrong: 'View South',
      network: 'View East',
      dead: 'View Hill',
      swap: 'Earlier label',
    };
    const { api, plan, hits, run } = await fixture(
      t,
      Object.keys(checks),
      undefined,
      correct,
      selectionDocument,
    );
    for (const trial of plan.tests.slice(1))
      Object.assign(trial, followButton(trial.check, checks[trial.check]));
    plan.tests.find((t) => t.check === 'dead').outcome.values = ['Existing'];
    const original = plan.tests[1];
    const first = await previewProbe(api, plan);
    for (const patch of [
      { expectedRequest: undefined },
      { responseAssertions: undefined },
      { steps: original.steps.map(({ reviewed, ...x }) => x) },
      { outcome: { ...original.outcome, button: { selector: '#next', label: 'Next' } } },
      { outcome: { ...original.outcome, button: { selector: '#right', label: 'Submit' } } },
      { outcome: { ...original.outcome, selector: 'body :nth-child(2)' } },
      { outcome: { ...original.outcome, values: ['private key'] } },
    ]) {
      plan.tests[1] = { ...original, ...patch };
      await assert.rejects(previewProbe(api, plan));
    }
    plan.tests[1] = { ...original, outcome: { ...original.outcome, values: ['Other'] } };
    await assert.rejects(runProbe(api, plan, first.digest, newId()), { code: 'STALE' });
    assert.deepEqual(hits, []);
    plan.tests[1] = original;
    const sample = await run();
    assert.equal(hits.filter(([url]) => url === '/').length, 15);
    assert(!hits.some(([url]) => url.includes('unapproved')));
    const row = (id) => sample.result.cells.find((c) => c.check === id);
    const outcome = (id) => sample.byCheck[id].consumer.outcome;
    assert.equal(row('right').state, 'pass');
    assert.equal(outcome('right'), 'matched');
    assert.equal(row('wrong').state, 'fail');
    assert.equal(outcome('wrong'), 'different');
    assert.equal(row('wrong').inspection.focus, 'outcome');
    assert.equal(row('wrong').inspection.trace.request, 'matched');
    assert.equal(row('wrong').inspection.trace.response, 'matched');
    assert.equal(row('wrong').inspection.trace.render, 'matched');
    assert.equal(row('wrong').inspection.direct.outcome, 'pass');
    assert.equal(sample.result.action, 'trace-outcome');
    for (const id of ['network', 'dead', 'swap']) {
      assert.equal(row(id).state, 'unknown');
      assert.equal(outcome(id), 'unknown');
    }
    assert.equal(sample.result.accepted, false);
    const handoff = inspectionNote(sample.result, 'local', 'wrong').text;
    assert.match(handoff, /点开后的结果 不符/);
    assert.match(render(sample, false), /opened result different/);
    for (const value of [render(sample, false), handoff, JSON.stringify(await api.result('w'))])
      assert.doesNotMatch(value, /non-public-wrong-record|unapproved=1/);
  },
);

test(
  'a failed response or displayed list precludes the subsequent detail action',
  live,
  async (t) => {
    const { plan, run } = await fixture(
      t,
      ['primary', 'render'],
      undefined,
      correct,
      selectionDocument,
    );
    for (const t of plan.tests.slice(1)) Object.assign(t, followButton('network', 'View East'));
    plan.tests[1].responseAssertions = [{ field: ['total'], is: 0 }];
    plan.tests[2].assertions = [{ selector: '#region', values: ['South'] }];
    const { byCheck } = await run();
    for (const id of ['primary', 'render']) {
      assert.equal(byCheck[id].outcome, 'fail', byCheck[id].actual);
      assert.equal(byCheck[id].consumer.outcome, 'skipped');
    }
  },
);
