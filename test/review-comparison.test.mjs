import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { fixture, cli, put, json, contract } from './helpers.mjs';
import { compareReceiptTests, inspectReceiptArtifacts } from '../dist/review-receipts.js';
import { startReview } from '../dist/review.js';
import { reviewExecutions } from '../dist/review-execution.js';
import { previewBoundChecks } from '../dist/verify.js';
import { openWorkspace } from '../dist/workspace.js';
import { sha256 } from '../dist/files.js';
import { comparisonHtml, comparisonPolicy } from '../dist/review-comparison-ui.js';
const xml = (cases) =>
  '<testsuite name="suite">' +
  cases
    .map(
      ([name, status]) =>
        `<testcase name="${name}">${status === 'fail' ? '<failure message="assertion"/>' : status === 'skip' ? '<skipped/>' : ''}</testcase>`,
    )
    .join('') +
  '</testsuite>';
async function setup(t) {
  const root = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      'process.stdout.write(require("fs").readFileSync("src/report.xml"))',
    ];
    c.checks[0].result.expectedTests = [];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function save(root, cases) {
  await put(join(root, 'src/report.xml'), typeof cases === 'string' ? cases : xml(cases));
  const result = cli(root, 'verify', 'change', '--run');
  assert.ok(result.out.receipt);
  return select(root, result.out.receipt);
}
async function select(root, receipt, operation) {
  const index = await inspectReceiptArtifacts(root, 'change', receipt, operation);
  return {
    receipt,
    digest: index.receiptDigest,
    check: 0,
    artifact: 0,
    ...(operation ? { operation, operationDigest: index.basis.operationDigest } : {}),
  };
}

test('comparison matches full case identities and distinguishes all transitions without promoting a verdict', async (t) => {
  const root = await setup(t);
  const left = await save(root, [
    ['repair', 'fail'],
    ['regression', 'pass'],
    ['skip', 'pass'],
    ['resume', 'skip'],
    ['removed', 'fail'],
    ['stable', 'pass'],
  ]);
  const right = await save(root, [
    ['repair', 'pass'],
    ['regression', 'fail'],
    ['skip', 'skip'],
    ['resume', 'fail'],
    ['added', 'pass'],
    ['stable', 'pass'],
  ]);
  const original = await readFile(join(root, left.receipt));
  const before = await readdir(join(root, '.clinx/runs'));
  const result = await compareReceiptTests(root, 'change', left, right);
  assert.deepEqual(result.counts, {
    regressed: 1,
    improved: 1,
    skipped: 1,
    resumed: 1,
    added: 1,
    removed: 1,
    unchanged: 1,
  });
  assert.equal(result.cases[0].id, 'suite#regression');
  assert.equal(result.differences.sources, true);
  assert.equal(result.differences.check, false);
  assert.equal(result.applicability, 'not-checked');
  assert.equal('verdict' in result, false);
  assert.equal(result.left.summary.failed, 2);
  assert.deepEqual(await readFile(join(root, left.receipt)), original);
  assert.deepEqual(await readdir(join(root, '.clinx/runs')), before);
});
test('comparison counts all cases, prioritizes changes, and never matches shortened IDs', async (t) => {
  const root = await setup(t),
    long = 'x'.repeat(1100),
    cases = Array.from({ length: 215 }, (_, i) => ['case' + i, 'pass']);
  const left = await save(root, [...cases, [long + 'a', 'fail'], [long + 'b', 'pass']]);
  const right = await save(root, [...cases, [long + 'a', 'pass'], [long + 'b', 'fail']]);
  const result = await compareReceiptTests(root, 'change', left, right);
  assert.equal(result.cases.length, 200);
  assert.equal(result.omitted, 17);
  assert.equal(result.counts.unchanged, 215);
  assert.equal(result.cases[0].id, result.cases[1].id);
  assert.notEqual(result.cases[0].identityDigest, result.cases[1].identityDigest);
  assert.ok(result.cases[0].shortened);
});
test('comparison rejects incomplete, zero, ambiguous, corrupted and changed selections', async (t) => {
  const root = await setup(t),
    good = await save(root, [['a', 'pass']]);
  for (const report of [
    '<testsuite/>',
    '<testsuite><testcase name="x"/>',
    '<testsuite><testcase name="x"/><testcase name="x"/></testsuite>',
    '<testsuite tests="2"><testcase name="x"/></testsuite>',
    '<testsuite><testcase name="a.js" classname="test" file="a.js"/></testsuite>',
  ]) {
    const bad = await save(root, report);
    await assert.rejects(compareReceiptTests(root, 'change', bad, good));
  }
  const path = join(root, good.receipt),
    original = JSON.parse(await readFile(path, 'utf8'));
  for (const mutate of [
    (r) => (r.checks[0].execution = 'interrupted'),
    (r) => (r.checks[0].outputTruncated = true),
    (r) => (r.definitionDigest = '0'.repeat(64)),
    (r) => (r.checks[0].artifacts[0].path = '../outside'),
  ]) {
    const r = structuredClone(original);
    mutate(r);
    await json(path, r);
    const updated = await select(root, good.receipt);
    await assert.rejects(compareReceiptTests(root, 'change', updated, updated));
  }
  await json(path, original);
  await assert.rejects(
    compareReceiptTests(root, 'change', { ...good, digest: '0'.repeat(64) }, good),
    /changed/,
  );
  const fresh = await select(root, good.receipt);
  await put(join(dirname(path), original.checks[0].artifacts[0].path), 'tampered');
  await assert.rejects(compareReceiptTests(root, 'change', fresh, fresh), /integrity/);
});
test('historical comparison requires the original operation binding after task changes', async (t) => {
  const root = await setup(t);
  await put(join(root, 'src/report.xml'), xml([['old', 'pass']]));
  const manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const id = randomUUID(),
    preview = await previewBoundChecks(await openWorkspace(root), 'change');
  await manager.start('change', {
    id,
    claim: 'local',
    expectedDigest: preview.digest,
    allowExternal: false,
  });
  let result;
  for (let i = 0; i < 200; i++) {
    result = await manager.inspect('change', id);
    if (result.state === 'finished') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(result.state, 'finished');
  const old = await select(root, result.receipt, id);
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    outcome: 'Revised outcome',
  });
  const recent = await save(root, [['old', 'pass']]);
  const comparison = await compareReceiptTests(root, 'change', old, recent);
  assert.equal(comparison.differences.task, true);
  await assert.rejects(
    compareReceiptTests(
      root,
      'change',
      { ...old, operation: undefined, operationDigest: undefined },
      recent,
    ),
    /does not match/,
  );
  const request = join(root, '.clinx/review-operations/change', id, 'request.json');
  await put(request, (await readFile(request, 'utf8')) + '\n');
  await assert.rejects(compareReceiptTests(root, 'change', old, recent), /changed/);
});
test('comparison is authenticated read-only HTTP with a hashed script policy', async (t) => {
  const root = await setup(t),
    left = await save(root, [['a', 'fail']]),
    right = await save(root, [['a', 'pass']]),
    server = await startReview(root);
  t.after(() => server.stop());
  const url =
    '/tasks/change/api/test-comparison?' +
    new URLSearchParams({ left: JSON.stringify(left), right: JSON.stringify(right) });
  assert.equal((await fetch(server.origin + url)).status, 401);
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const response = await fetch(server.origin + url, { headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).counts.improved, 1);
  assert.equal((await fetch(server.origin + url + '&left={}', { headers })).status, 400);
  assert.equal(
    (
      await fetch(server.origin + url, {
        headers: { ...headers, Origin: 'https://example.invalid' },
      })
    ).status,
    403,
  );
  const page = await fetch(server.origin + '/tasks/change/comparison');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-security-policy'), comparisonPolicy);
  for (const locale of ['en', 'zh-CN']) {
    const html = comparisonHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new vm.Script(script);
    assert.ok(comparisonPolicy.includes(Buffer.from(sha256(script), 'hex').toString('base64')));
  }
});
function client(diagnostics = false, { hash = '' } = {}) {
  const elements = new Map(),
    requests = [];
  const element = () => ({
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    children: [],
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren(...items) {
      this.children = items;
    },
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = vm.createContext({
    URLSearchParams,
    location: { pathname: '/tasks/change/comparison', hash },
    history: { replaceState() {} },
    sessionStorage: {
      getItem() {
        return 'token';
      },
      setItem() {},
    },
    document: {
      documentElement: {
        lang: 'en',
        dataset: { comparison: diagnostics ? 'diagnostics' : 'tests' },
      },
      getElementById: get,
      createElement: element,
    },
    fetch: (path) =>
      new Promise((resolve) =>
        requests.push({
          path,
          respond(data, ok = true) {
            resolve({ ok, json: async () => data, statusText: 'error' });
          },
        }),
      ),
  });
  vm.runInContext(comparisonHtml('en').match(/<script>([\s\S]*)<\/script>/)[1], context);
  const index = {
    path: '.clinx/runs/example/receipt.json',
    runId: 'sample',
    claim: 'local',
    receiptDigest: 'digest',
    checks: [{ id: 'unit', artifacts: [{ path: 'unit.stdout' }] }],
  };
  async function load(side) {
    get(side + '-receipt').value = index.path;
    const pending = context.load(side);
    requests.shift().respond(index);
    await pending;
    get(side + '-files').value = '0:0';
    get(side + '-files').onchange();
  }
  return { get, requests, context, load, index };
}
test('comparison UI clears changed selections and failed reloads, ignoring late results', async () => {
  const c = client();
  await c.load('left');
  await c.load('right');
  const response = {
    left: { runId: 'before', summary: {}, exitCode: 1 },
    right: { runId: 'after', summary: {}, exitCode: 0 },
    checkId: 'unit',
    counts: { improved: 1 },
    cases: [
      {
        id: '<script>literal</script>',
        before: 'fail',
        after: 'pass',
        transition: 'improved',
        shortened: false,
      },
    ],
    omitted: 0,
    differences: { unstableSources: [] },
  };
  const stale = c.context.compare();
  c.get('left-receipt').oninput();
  c.requests.shift().respond(response);
  await stale;
  assert.equal(c.get('result').hidden, true);
  assert.equal(c.get('rows').children.length, 0);
  await c.load('left');
  const good = c.context.compare();
  c.requests.shift().respond(response);
  await good;
  assert.equal(c.get('result').hidden, false);
  assert.equal(c.get('rows').children[0].children[0].textContent, '<script>literal</script>');
  const failure = c.context.compare();
  assert.equal(c.get('result').hidden, true);
  c.requests.shift().respond({ error: 'archive unavailable' }, false);
  await failure;
  assert.equal(c.get('rows').children.length, 0);
  assert.equal(c.get('status').textContent, 'archive unavailable');
  const old = c.context.load('left'),
    newer = c.context.load('left');
  const a = c.requests.shift(),
    b = c.requests.shift();
  b.respond(c.index);
  await newer;
  a.respond({ error: 'old error' }, false);
  await old;
  assert.match(c.get('left-note').textContent, /local/);
});

test('compiler comparison UI keeps literal messages, failed check facts and stale-response isolation', async () => {
  const c = client(true);
  await c.load('left');
  await c.load('right');
  const response = {
    parser: 'typescript-text-v1',
    left: { runId: 'before', total: 2, exitCode: 2, observation: 'fail' },
    right: { runId: 'after', total: 1, exitCode: 2, observation: 'fail' },
    checkId: 'compile',
    counts: { added: 0, removed: 1, unchanged: 1 },
    rows: [
      {
        file: '<script>literal</script>',
        code: 'TS2322',
        message: '<img onerror=run()>',
        before: 2,
        after: 1,
        transition: 'decreased',
        identityDigest: 'full-id',
        shortened: false,
        locations: {
          left: [
            { line: 1, column: 2 },
            { line: 3, column: 4 },
          ],
          right: [{ line: 8, column: 9 }],
          omittedLeft: 0,
          omittedRight: 0,
        },
      },
    ],
    omitted: 0,
    differences: { unstableSources: [] },
  };
  const stale = c.context.compare();
  assert.match(c.requests[0].path, /api\/diagnostic-comparison/);
  c.get('right-receipt').oninput();
  c.requests.shift().respond(response);
  await stale;
  assert.equal(c.get('result').hidden, true);
  await c.load('right');
  const good = c.context.compare();
  c.requests.shift().respond(response);
  await good;
  assert.equal(c.get('result').hidden, false);
  assert.match(c.get('rows').children[0].children[0].textContent, /<script>literal<\/script>/);
  assert.equal(c.get('rows').children[0].children[2].textContent, '<img onerror=run()>');
  assert.match(c.get('facts').children[1].textContent, /fail/);
  c.get('search').value = 'TS2322';
  c.get('search').oninput();
  assert.equal(c.get('rows').children.length, 1);
  const failure = c.context.compare();
  c.requests.shift().respond({ error: 'Unsupported compiler text' }, false);
  await failure;
  assert.equal(c.get('rows').children.length, 0);
  assert.equal(c.get('result').hidden, true);
  assert.match(c.get('status').textContent, /Unsupported/);
});

test('recheck comparison links require file choice when a unique configured report is unavailable', async () => {
  const left = {
      receipt: '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
      digest: 'a'.repeat(64),
    },
    right = {
      receipt: '.clinx/runs/22222222-2222-4222-8222-222222222222/receipt.json',
      digest: 'b'.repeat(64),
    };
  const c = client(false, {
    hash:
      '#' +
      new URLSearchParams({
        left: JSON.stringify(left),
        right: JSON.stringify(right),
        check: 'unit',
      }),
  });
  assert.equal(c.requests.length, 2);
  c.requests.shift().respond({ ...c.index, path: left.receipt, receiptDigest: left.digest });
  c.requests.shift().respond({ ...c.index, path: right.receipt, receiptDigest: right.digest });
  await new Promise(setImmediate);
  assert.equal(c.get('left-receipt').value, left.receipt);
  assert.equal(c.get('right-receipt').value, right.receipt);
  assert.equal(c.get('left-files').value, '');
  assert.equal(c.requests.length, 0);
});

test('invalid comparison pairs perform no reads and replaced linked receipts remain unavailable', async () => {
  const source = {
    receipt: '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
    digest: 'a'.repeat(64),
  };
  for (const hash of [
    '#left=invalid',
    '#left=' + encodeURIComponent(JSON.stringify(source)),
    '#left={}&right={}',
    '#left={}&left={}&right={}',
  ]) {
    const c = client(false, { hash });
    assert.equal(c.requests.length, 0);
    assert.match(c.get('status').textContent, /invalid/);
  }
  const c = client(false, {
    hash:
      '#' + new URLSearchParams({ left: JSON.stringify(source), right: JSON.stringify(source) }),
  });
  c.requests.shift().respond({ ...c.index, path: source.receipt, receiptDigest: 'b'.repeat(64) });
  c.requests.shift().respond({ ...c.index, path: source.receipt, receiptDigest: source.digest });
  await new Promise(setImmediate);
  assert.match(c.get('left-note').textContent, /changed/);
  assert.equal(c.get('compare').disabled, true);
});

test('linked rechecks read the uniquely declared reports automatically and keep IDs collapsed', async () => {
  const left = {
    receipt: '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
    digest: 'a'.repeat(64),
  };
  const right = {
    receipt: '.clinx/runs/22222222-2222-4222-8222-222222222222/receipt.json',
    digest: 'b'.repeat(64),
  };
  const c = client(false, {
    hash:
      '#' +
      new URLSearchParams({
        left: JSON.stringify(left),
        right: JSON.stringify(right),
        check: 'unit',
      }),
  });
  for (const source of [left, right])
    c.requests.shift().respond({
      ...c.index,
      path: source.receipt,
      receiptDigest: source.digest,
      checks: [
        {
          id: 'unit',
          artifacts: [{ path: 'unit.stdout' }, { path: 'unit.stderr' }],
          junitReportArtifact: 0,
        },
      ],
    });
  await new Promise(setImmediate);
  assert.equal(c.requests.length, 1);
  const request = c.requests.shift();
  assert.match(request.path, /api\/test-comparison\?/);
  const query = new URL(request.path, 'http://localhost').searchParams;
  assert.deepEqual(JSON.parse(query.get('left')), { ...left, check: 0, artifact: 0 });
  assert.deepEqual(JSON.parse(query.get('right')), { ...right, check: 0, artifact: 0 });
  assert.equal(c.get('left-details').open, false);
  assert.equal(c.get('right-details').open, false);
  assert.match(c.get('back').href, /claim=local/);
  request.respond({ error: 'Report bytes changed' }, false);
  await new Promise(setImmediate);
  assert.equal(c.get('result').hidden, true);
  assert.match(c.get('status').textContent, /changed/);
  assert.equal(c.get('left-details').open, true);
});

test('a deliberate report choice during linked loading is never replaced by the automatic choice', async () => {
  const source = {
    receipt: '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
    digest: 'a'.repeat(64),
  };
  const c = client(false, {
    hash:
      '#' +
      new URLSearchParams({
        left: JSON.stringify(source),
        right: JSON.stringify(source),
        check: 'unit',
      }),
  });
  const index = {
    ...c.index,
    path: source.receipt,
    receiptDigest: source.digest,
    checks: [
      {
        id: 'unit',
        artifacts: [{ path: 'unit.stdout' }, { path: 'unit.stderr' }],
        junitReportArtifact: 0,
      },
    ],
  };
  c.requests.shift().respond(index);
  await new Promise(setImmediate);
  c.get('left-files').value = '0:1';
  c.get('left-files').onchange();
  c.requests.shift().respond(index);
  await new Promise(setImmediate);
  assert.equal(c.get('left-files').value, '0:1');
  assert.equal(c.requests.length, 0);
});

test('receipt indexes suggest only a complete single report declared by the recorded configuration', async (t) => {
  for (const mode of ['stdout', 'one-file', 'many-files', 'exit-code', 'malformed']) {
    const root = await fixture((c) => {
      const report = xml([['a', 'fail']]);
      const check = c.checks[0];
      check.result =
        mode === 'exit-code'
          ? { format: 'exit-code' }
          : mode.includes('file')
            ? {
                format: 'junit',
                from: 'files',
                paths: mode === 'one-file' ? ['report.xml'] : ['report.xml', 'second.xml'],
              }
            : { format: 'junit', from: 'stdout' };
      check.command = [
        process.execPath,
        '-e',
        mode.includes('file')
          ? `require('fs').writeFileSync('report.xml',${JSON.stringify(report)});require('fs').writeFileSync('second.xml',${JSON.stringify(xml([['b', 'pass']]))});process.exitCode=1`
          : `process.stdout.write(${JSON.stringify(mode === 'malformed' ? '<testsuite>' : report)});process.exitCode=1`,
      ];
    });
    t.after(() => rm(root, { recursive: true, force: true }));
    const run = cli(root, 'verify', 'change', '--run');
    assert.ok(run.out.receipt, mode);
    const index = await inspectReceiptArtifacts(root, 'change', run.out.receipt);
    const check = index.checks[0];
    if (mode === 'stdout' || mode === 'one-file') {
      assert.equal(
        check.artifacts[check.junitReportArtifact].path,
        mode === 'stdout' ? 'unit.stdout' : 'unit.0.xml',
      );
      assert.equal(check.observation, 'fail');
      assert.equal(index.integrity, 'not-checked');
      const archive = JSON.parse(await readFile(join(root, run.out.receipt), 'utf8'));
      archive.checks[0].execution = 'interrupted';
      await json(join(root, run.out.receipt), archive);
      assert.equal(
        (await inspectReceiptArtifacts(root, 'change', run.out.receipt)).checks[0]
          .junitReportArtifact,
        undefined,
      );
    } else assert.equal(check.junitReportArtifact, undefined, mode);
  }
});
