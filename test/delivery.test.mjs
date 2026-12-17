import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, chmodSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { SkillLibrary } from '../dist/skills/service.js';
import { bytesHash, digest } from '../dist/identity.js';
import { captureBuild } from '../dist/evidence.js';
import { deliveryCommand } from '../dist/delivery/commands.js';
import { previewDelivery } from '../dist/delivery/plan.js';
import { runDelivery } from '../dist/delivery/run.js';
import { deliveryStatus } from '../dist/delivery/journal.js';
import { temp, personal, open, goal, request, deliver, target } from './helpers.mjs';

const brief = {
  ...goal,
  title: 'Preserve a filtered result',
  detail: 'Show exactly two items for the selected filter and retain the saved choice.',
  checks: [
    {
      id: 'rows',
      subject: 'api',
      method: 'automated',
      category: 'required',
      when: 'read the page',
      expect: 'two matching records',
    },
    {
      id: 'kept',
      subject: 'regression',
      method: 'automated',
      category: 'protect',
      when: 'reload the page',
      expect: 'saved choice remains',
    },
  ],
  combinations: [
    {
      id: 'local',
      environment: 'test',
      consumer: 'client',
      data: 'saved',
      checks: ['rows', 'kept'],
    },
  ],
};
const writer = `import {writeFileSync} from 'node:fs';
let text='';for await(const part of process.stdin)text+=part;
const {round,diagnosis,context,goal,writable}=JSON.parse(text);
if(!goal.detail||!context.snapshot||writable.join(',')!=='data.json')throw Error('missing instructions');
if(round>0&&(!diagnosis.failed.length||!diagnosis.action||text.includes('PRIVATE_RESPONSE')))throw Error('invalid feedback');
function write(rows,kept){writeFileSync('data.json',JSON.stringify({rows,kept,round}))}
`;
async function fixture(t, code = 'write(round?2:0,true)', g = brief) {
  const { api, dir } = await personal(t);
  await open(api, g);
  const root = temp(t);
  const put = (name, text) => writeFileSync(join(root, name), text);
  const read = (name) => readFileSync(join(root, name), 'utf8');
  put('host.mjs', writer + code);
  put('build.mjs', "import {copyFileSync} from 'node:fs';copyFileSync('data.json','result.json');");
  put('settings.json', '{}');
  const http = { type: 'application/json', calls: 0, replace: null, service: false, mutate: null };
  const server = createServer((req, res) => {
    http.calls++;
    const payload = read('result.json');
    if (http.service) {
      res.setHeader('x-version', bytesHash(payload));
      res.setHeader('x-instance', 'primary');
    }
    http.mutate?.();
    res.writeHead(200, { 'content-type': http.type });
    res.end(http.replace ?? payload);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const program = (file) => ({
    executable: process.execPath,
    args: [file],
    inputs: [file],
    timeoutMs: 5000,
  });
  const check = (field, is) => ({
    kind: 'http',
    check: field,
    path: '/value',
    status: 200,
    assertions: [{ field: [field], is }],
  });
  const plan = {
    work: 'w',
    root,
    writable: ['data.json', 'result.json'],
    host: { ...program('host.mjs'), host: 'command' },
    buildCommand: program('build.mjs'),
    expiresAt: Date.now() + 120000,
    maxRepairs: 2,
    build: {
      summary: 'Filter handling',
      label: 'client preview',
      configuration: 'settings.json',
      components: [
        { id: 'app', source: ['data.json'], artifact: 'result.json', recipe: 'build.mjs' },
      ],
    },
    probes: [
      {
        base: 'http://127.0.0.1:' + server.address().port,
        combination: 'local',
        timeoutMs: 1500,
        bindings: [{ kind: 'asset', id: 'app', path: '/value' }],
        tests: [check('rows', 2), check('kept', true)],
      },
    ],
  };
  const preview = () => previewDelivery(api, dir, plan);
  const run = async (opts = {}) =>
    runDelivery(
      api,
      dir,
      plan,
      opts.request ?? 'run1',
      opts.approval ?? (await preview()).digest,
      opts.signal,
    );
  const cli = (...args) => deliveryCommand(args, api, dir);
  return { dir, api, plan, http, put, read, preview, run, cli };
}

test('CLI review, execute, independently check, repair, inspect and replay without accepting', async (t) => {
  const { dir, api, plan, http, cli } = await fixture(t);
  const file = join(dir, 'plan.json');
  writeFileSync(file, JSON.stringify(plan));
  const { digest, prompt } = await cli('preview', '--file', file);
  assert.equal(prompt.goal.title, brief.title);
  assert.equal(http.calls, 0);
  assert(!existsSync(join(plan.root, 'data.json')));
  const args = ['run', '--file', file, '--approve', digest, '--request', 'cli1'];
  const result = await cli(...args);
  assert.equal(result.state, 'ready-for-review', JSON.stringify(result));
  assert.equal(result.stillCurrent, true);
  assert.equal(result.current.ready, true);
  assert.equal(result.current.accepted, false);
  assert.equal(result.acceptedByDelivery, false);
  assert.deepEqual(
    result.rounds.map((r) => r.checks.map((c) => c.state)),
    [
      ['fail', 'pass'],
      ['pass', 'pass'],
    ],
  );
  assert.equal(result.observations.length, 8);
  assert.equal(result.observations.filter((o) => o.receipt).length, 4);
  assert.equal(http.calls, 12);
  assert.deepEqual(await cli(...args), result);
  assert.deepEqual(await cli('status', 'cli1'), result);
  assert.equal(http.calls, 12);
  const history = await api.history('w');
  assert(
    history.items.every((item) =>
      ['open', 'deliver', 'reserve', 'record'].includes(item.receipt.type),
    ),
  );
  await api.apply(
    request('archive', { expected: history.watermark, reason: 'Finished elsewhere' }),
  );
  assert.equal((await cli('status', 'cli1')).stillCurrent, false);
  writeFileSync(file, JSON.stringify({ ...plan, maxRepairs: 1 }));
  await assert.rejects(cli(...args), { code: 'REQUEST_REUSED' });
});
test('reject missing, stale, incomplete and changed plans before any execution', async (t) => {
  const { plan, http, run, put, preview, cli } = await fixture(t);
  const a = await preview();
  await assert.rejects(cli('run', '--file', 'missing', '--request', 'x'));
  await assert.rejects(run({ approval: '0'.repeat(64) }), { code: 'STALE' });
  plan.maxRepairs = 1;
  await assert.rejects(run({ approval: a.digest }), { code: 'STALE' });
  plan.maxRepairs = 2;
  const check = plan.probes[0].tests.pop();
  await assert.rejects(preview(), { code: 'INCOMPLETE' });
  plan.probes[0].tests.push(check);
  plan.writable.push('settings.json');
  await assert.rejects(preview(), { code: 'PROTECTED' });
  plan.writable.pop();
  put('extra.json', '{}');
  await assert.rejects(run({ approval: a.digest }), { code: 'STALE' });
  plan.probes[0].base = 'https://example.invalid';
  await assert.rejects(preview(), { code: 'ORIGIN' });
  assert(!existsSync(join(plan.root, 'data.json')));
  assert.equal(http.calls, 0);
});
test('strictly shrinking confirmed failures permit two repairs and clean service identification', async (t) => {
  const { plan, http, run } = await fixture(t, 'write(round===2?2:"PRIVATE_RESPONSE",round>0)');
  http.service = true;
  plan.probes[0].bindings = [
    { kind: 'service', id: 'app', path: '/value', header: 'x-version', instance: 'x-instance' },
  ];
  const result = await run();
  assert.equal(result.state, 'ready-for-review', JSON.stringify(result));
  assert.deepEqual(
    result.rounds.map((r) => r.checks.map((c) => c.state)),
    [
      ['fail', 'fail'],
      ['fail', 'pass'],
      ['pass', 'pass'],
    ],
  );
  assert.equal(JSON.stringify(result).includes('PRIVATE_RESPONSE'), false);
});
for (const [name, code, reason, n] of [
  ['does not converge', 'write(0,true)', 'NO_PROGRESS', 2],
  ['regression', 'write(round?2:0,!round)', 'REGRESSION', 2],
  ['identical bytes', "writeFileSync('data.json','{}')", 'NO_PROGRESS', 1],
  [
    'changes protected input',
    "writeFileSync('settings.json','changed');write(2,true)",
    'PROTECTED',
    0,
  ],
  ['command failed', 'process.exitCode=3', 'EXECUTION', 0],
])
  test(name + ' stops with no uncontrolled retry', async (t) => {
    const { run, http } = await fixture(t, code);
    const result = await run();
    assert.equal(result.reason, reason, JSON.stringify(result));
    assert.equal(result.rounds.length, n);
    assert.equal(http.calls, n * 6);
    assert(!result.current.accepted);
  });
test('no repair without an explicit budget', async (t) => {
  const { plan, run } = await fixture(t);
  delete plan.maxRepairs;
  const result = await run();
  assert.equal(result.reason, 'LIMIT');
  assert.equal(result.rounds.length, 1);
});
test('even a successful response for a different build does not authorize a repair', async (t) => {
  const { http, run } = await fixture(t);
  http.replace = '{"rows":2,"kept":true}';
  const result = await run();
  assert.equal(result.reason, 'UNCONFIRMED');
  assert.equal(result.current.action, 'check-components');
  assert.equal(result.rounds.length, 1);
});
test('delivery requires review when a manual criterion remains', async (t) => {
  const extra = structuredClone(brief);
  extra.checks.push({
    id: 'design',
    when: 'Read results',
    expect: 'Readable at a glance',
    category: 'required',
    method: 'review',
    subject: 'experience',
  });
  extra.combinations[0].checks.push('design');
  const { run } = await fixture(t, 'write(2,true)', extra);
  const result = await run();
  assert.equal(result.state, 'blocked');
  assert.equal(result.reason, 'REVIEW');
  assert(!result.current.ready);
});
test('a lost commit response is reconciled by original receipt, never by automatic resubmission', async (t) => {
  const { api, dir, plan, run, preview, cli, http } = await fixture(t);
  const apply = api.apply.bind(api);
  api.apply = async (input) => {
    await apply(input);
    throw Error('response lost');
  };
  const approved = await preview();
  const original = await run({ approval: approved.digest });
  assert.equal(original.state, 'unknown');
  assert.equal(original.observations.at(-1).receipt.type, 'deliver');
  assert.equal(http.calls, 0);
  assert.deepEqual(await run({ approval: approved.digest }), original);
  await assert.rejects(run({ request: 'new-run' }), { code: 'ACTIVE' });
  await assert.rejects(
    cli('release', 'run1', '--approve', '1'.repeat(64), '--review', 'inspected'),
    { code: 'WRONG_REQUEST' },
  );
  assert.equal(
    (
      await cli(
        'release',
        'run1',
        '--approve',
        approved.digest,
        '--review',
        'inspected original work, files and receipt',
      )
    ).state,
    'released',
  );
  assert.equal(
    (await deliveryStatus(api, dir, 'run1')).current.candidate,
    (await api.result(plan.work)).work.candidate,
  );
});
test('a work change before authorization invalidates the preview', async (t) => {
  const { api, preview, run, http } = await fixture(t);
  const { digest } = await preview();
  await api.apply(
    request('revise', { goal: { ...brief, title: 'Changed' }, expected: 1, reason: 'New goal' }),
  );
  await assert.rejects(run({ approval: digest }), { code: 'STALE' });
  assert.equal(http.calls, 0);
});
test('pre-cancelled authorization never runs or transfers to a new request', async (t) => {
  const { preview, run } = await fixture(t);
  const { digest } = await preview();
  const result = await run({ approval: digest, signal: AbortSignal.abort() });
  assert.equal(result.reason, 'STOPPED');
  assert.equal(result.actions.length, 0);
  await assert.rejects(run({ approval: digest, request: 'different' }), { code: 'USED_APPROVAL' });
});
test('explicit pinned guidance reaches the reviewed host without implying adoption', async (t) => {
  const { dir, api, plan, preview, run } = await fixture(
    t,
    "if(!JSON.parse(text).skills.entries[0].text.includes('clinx-delivery'))process.exit(2);write(2,true)",
  );
  const lib = new SkillLibrary(join(dir, 'skills'));
  t.after(() => lib.close());
  const item = lib.list().items.find((i) => i.name === 'clinx-delivery');
  const task = 'work-' + digest([api.project, plan.work, 1]);
  const input = { task, project: api.project, refs: [item.ref] };
  lib.lock(input, lib.preview(input).previewDigest);
  assert.equal((await preview()).prompt.skills, null);
  plan.skillTask = 'work-' + digest([api.project, plan.work, 2]);
  await assert.rejects(preview(), { code: 'SKILL_SCOPE' });
  plan.skillTask = task;
  const approved = await preview();
  assert.equal(approved.prompt.skills.entries[0].digest, item.digest);
  assert.equal(approved.prompt.skills.adoption, 'unknown');
  assert.equal((await run({ approval: approved.digest })).state, 'ready-for-review');
  assert.equal(lib.inspect(task).selected[0].hostObservation, 'unknown');
});
test('withdrawal between the initial dispatch and repair stops the next host call', async (t) => {
  const { dir, plan, http, run } = await fixture(t);
  const lib = new SkillLibrary(join(dir, 'skills'));
  t.after(() => lib.close());
  const ref = lib.list().items[0].ref;
  const input = { task: 'chosen', refs: [ref] };
  lib.lock(input, lib.preview(input).previewDigest);
  plan.skillTask = 'chosen';
  http.mutate = () => {
    lib.setPreference(ref, 'withdraw', 'Replaced');
    http.mutate = null;
  };
  const result = await run();
  assert.equal(result.reason, 'SKILL_SCOPE');
  assert.equal(result.actions.filter((a) => a.kind === 'host').length, 1);
  assert.equal(result.rounds.length, 1);
});
test('a local protocol fixture supplies the native host turn and thread identities', async (t) => {
  const { put, run, plan } = await fixture(t);
  const path = join(plan.root, 'native.cjs');
  put(
    'native.cjs',
    `#!/usr/bin/env node
 const send=value=>console.log(JSON.stringify(value));
 const cwd=process.cwd(),threadId='testThread';
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const req=JSON.parse(line);
  if(req.method==='initialize')send({id:req.id,result:{}});
  if(req.method==='thread/start')send({id:req.id,result:{thread:{id:threadId,cwd},cwd,approvalPolicy:'untrusted',approvalsReviewer:'user',sandbox:{type:'workspaceWrite'}}});
  if(req.method==='turn/start'){
    const prompt=JSON.parse(req.params.input[0].text);
    if(prompt.goal.checks[1].category!=='protect'||!prompt.context.snapshot)process.exit(3);
    const turn={id:'testTurn'};
    send({id:req.id,result:{turn}});
    require('node:fs').writeFileSync('data.json',JSON.stringify({rows:2,kept:true}));
    send({method:'turn/completed',params:{threadId,turn:{...turn,status:'completed'}}});
  }
 });`,
  );
  chmodSync(path, 0o700);
  plan.host = { host: 'codex', executable: path, timeoutMs: 5000 };
  const result = await run();
  assert.equal(result.state, 'ready-for-review', JSON.stringify(result));
  assert.equal(result.observations[0].execution.session, 'testThread');
  assert.equal(result.observations[0].execution.turn, 'testTurn');
});
test('probe failure after a reservation requires reconciliation before releasing the request', async (t) => {
  const { api, run, cli, http } = await fixture(t, 'write(2,true)');
  api.observe = async () => {
    throw Error('lost recording path');
  };
  const job = await run();
  assert.equal(job.state, 'unknown');
  assert.equal(job.current.pending.id, job.actions.at(-1).id);
  await assert.rejects(
    cli('release', job.request, '--approve', job.approval, '--review', 'checked'),
    { code: 'PENDING' },
  );
  const calls = http.calls;
  assert.equal((await run({ approval: job.approval })).state, 'unknown');
  assert.equal(http.calls, calls);
});
test('drift in another file during verification blocks completion', async (t) => {
  const { run, put, http } = await fixture(t, 'write(2,true)');
  http.mutate = () => put('diagnostic.txt', 'changed');
  const result = await run();
  assert.equal(result.reason, 'DRIFT');
  assert.equal(result.state, 'blocked');
  assert.equal(result.current.accepted, false);
});

test('a separate process outside the checkout uses the same local receipts', async (t) => {
  const { dir, plan, http } = await fixture(t, 'write(2,true)');
  const path = join(dir, 'request.json');
  writeFileSync(path, JSON.stringify(plan));
  const run = async (...argv) => {
    const env = { ...process.env, CLINX_HOME: dir };
    delete env.CLINX_DATABASE_URL;
    delete env.CLINX_TOKEN;
    const cli = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cli, 'deliver', ...argv, '--json'],
      { env, cwd: dir },
    );
    return JSON.parse(stdout);
  };
  const preview = await run('preview', '--file', path);
  const result = await run(
    'run',
    '--request',
    'local',
    '--approve',
    preview.digest,
    '--file',
    path,
  );
  assert.equal(result.state, 'ready-for-review');
  assert.deepEqual(await run('status', 'local'), result);
  assert.equal(http.calls, 6);
});

const browser = process.env.CLINX_TEST_DELIVERY_BROWSER;
test(
  'browser interaction changes the tested DOM while retaining the protected choice',
  { skip: browser ? false : 'Set CLINX_TEST_DELIVERY_BROWSER to a trusted Chromium executable' },
  async (t) => {
    const g = structuredClone(brief);
    g.checks[0].subject = 'web';
    const code = `writeFileSync('data.json', '<!doctype html><button onclick="document.querySelector(\\'output\\').textContent=2">Filter</button><output>0</output><p>Saved</p>')`;
    const { plan, http, run } = await fixture(t, code, g);
    http.type = 'text/html';
    plan.browser = browser;
    const trial = (check, selector, value) => ({
      kind: 'browser',
      check,
      path: '/value',
      steps: [{ action: 'click', selector: 'button' }],
      assertions: [{ selector, values: [value] }],
    });
    plan.probes[0].tests = [trial('rows', 'output', '2'), trial('kept', 'p', 'Saved')];
    plan.probes[0].timeoutMs = 5000;
    const result = await run();
    assert.equal(result.state, 'ready-for-review', JSON.stringify(result));
    assert.equal(result.current.accepted, false);
  },
);

test('a fresh failure must remain applicable at the next dispatch', async (t) => {
  const { api, run } = await fixture(t);
  const result = api.result.bind(api);
  let calls = 0;
  api.result = async (work) => {
    const view = await result(work);
    if (view.action === 'trace-service' && ++calls > 3) view.evidence = digest('expired');
    return view;
  };
  const job = await run();
  assert.equal(job.state, 'blocked');
  assert.equal(job.reason, 'STALE');
  assert.equal(job.actions.filter((a) => a.kind === 'host').length, 1);
});
test('mismatched service headers and duplicate approvals cannot launch the editor', async (t) => {
  const { plan, preview, cli } = await fixture(t);
  plan.probes[0].bindings = [
    { kind: 'service', id: 'app', path: '/value', header: 'x-version', instance: 'X-version' },
  ];
  await assert.rejects(preview(), { code: 'COMPONENT' });
  await assert.rejects(
    cli('run', '--file', 'missing', '--request', 'r', '--approve', 'x', '--approve', 'y'),
    { code: 'INPUT' },
  );
});

test('preview refuses source checks over HTTP before the editor can write', async (t) => {
  const g = structuredClone(brief);
  g.checks[0].subject = 'source';
  const { plan, preview, http } = await fixture(t, undefined, g);
  await assert.rejects(preview(), { code: 'CONSUMER' });
  assert.equal(http.calls, 0);
  assert(!existsSync(join(plan.root, 'data.json')));
});

test('browser navigation, positive assertions and expected requests are bound at review time', async (t) => {
  const { plan, preview, http } = await fixture(t);
  const probe = plan.probes[0];
  plan.browser = process.execPath;
  const trial = {
    kind: 'browser',
    check: 'rows',
    path: '/unbound',
    steps: [],
    assertions: [{ selector: 'p', values: ['Saved'] }],
  };
  probe.tests[0] = trial;
  await assert.rejects(preview(), { code: 'ROUTE' });
  trial.path = '/ignore/../value';
  await assert.rejects(preview(), { code: 'BAD_URL' });
  trial.path = '/value';
  trial.assertions[0].values = [];
  await assert.rejects(preview(), { code: 'ASSERTION' });
  trial.assertions[0].values = ['Saved'];
  trial.expectedRequest = '/value';
  await assert.rejects(preview(), { code: 'ROUTE' });
  trial.expectedRequest = '/query?filter=1';
  const api = {
    kind: 'service',
    id: 'search',
    path: '/query',
    header: 'x-app',
    instance: 'x-instance',
  };
  probe.bindings.push(api);
  plan.build.components.push({ ...plan.build.components[0], id: 'search' });
  probe.tests[1].path = '/query';
  assert.equal((await preview()).plan.probes[0].bindings.length, 2);
  api.path = '/value';
  probe.tests[1].path = '/value';
  await assert.rejects(preview(), { code: 'ROUTE' });
  assert.equal(http.calls, 0);
  assert(!existsSync(join(plan.root, 'data.json')));
});

test('a non-executable browser file is refused during preview', async (t) => {
  const { plan, preview } = await fixture(t);
  plan.browser = join(plan.root, 'settings.json');
  plan.probes[0].tests[0] = {
    kind: 'browser',
    check: 'rows',
    path: '/value',
    steps: [],
    assertions: [{ selector: 'p', values: ['Saved'] }],
  };
  await assert.rejects(preview(), /executable/i);
});

test('a host receives the reviewed checks without the source selection or its background material', async (t) => {
  const { analyzeDocument, Brief, bindingFor } = await import('../dist/index.js');
  const doc = await analyzeDocument(
    Buffer.from('背景：PRIVATE_NOTE 不属于执行范围\n当用户查看列表时，显示 2 条记录。'),
  );
  const chosen = Brief.parse({ ...doc, items: doc.items.map(({ when, expect, ...row }) => row) });
  const g = {
    ...brief,
    brief: chosen,
    checks: [{ ...brief.checks[0], origin: bindingFor(chosen, chosen.items[1]) }, brief.checks[1]],
  };
  const {
    preview,
    run,
    plan: definition,
  } = await fixture(
    t,
    "if(text.includes('PRIVATE_NOTE')||goal.brief||!goal.checks[0].origin)throw Error('invalid excerpt scope');write(2,true);",
    g,
  );
  const plan = await preview();
  const { profileForWork, matchesProfile, parseProfile } = await import(
    '../dist/delivery/profile.js'
  );
  const profile = profileForWork(definition, g, 'Shared checks', 600);
  assert(matchesProfile(g, profile));
  assert(!profile.checks.some((c) => c.origin));
  assert.throws(() => parseProfile({ ...profile, checks: g.checks }));
  assert.equal(plan.prompt.goal.brief, undefined);
  assert(!JSON.stringify(plan.prompt).includes('PRIVATE_NOTE'));
  assert.equal(plan.prompt.goal.checks[0].expect, g.checks[0].expect);
  const result = await run({ approval: plan.digest });
  assert.equal(result.state, 'ready-for-review', result.detail);
  assert.equal(result.current.accepted, false);
});

const repro = {
  before: 'Two rows before navigation',
  steps: ['Go to the next page', 'Retry'],
  after: 'A record outside the filter appears',
};
const reportedSource = JSON.stringify({ rows: 3, kept: true, round: -1 });
async function reportChange(api, plan, check = 'rows') {
  const { work } = await api.result('w');
  let delivered = work;
  if (!work.candidate) {
    for (const name of ['data.json', 'result.json'])
      writeFileSync(join(plan.root, name), reportedSource, { flag: 'wx' });
    delivered = await deliver(api, work, await captureBuild(plan.root, plan.build));
  }
  await api.apply(
    request('feedback', {
      ...target(delivered),
      issue: {
        check,
        combination: 'local',
        description: 'PRIVATE_DETAIL',
        reproduction: { ...repro, before: 'PRIVATE_BEFORE' },
      },
    }),
  );
  const item = (await api.result('w')).issues.at(-1);
  return { issueId: item.id, ...repro };
}

test('delegated feedback is explicitly scoped, per-work only, and bound to the approved redactions before dispatch', async (t) => {
  const { api, plan, preview, run, read, http } = await fixture(t);
  const report = await reportChange(api, plan);
  await assert.rejects(preview(), { code: 'FEEDBACK' });
  plan.followUp = [{ ...report, issueId: 'not-from-this-work' }];
  await assert.rejects(preview(), { code: 'FEEDBACK' });
  plan.followUp = [report, report];
  await assert.rejects(preview());
  const sibling = await reportChange(api, plan, 'kept');
  plan.followUp = [report];
  const approved = await preview();
  assert(!JSON.stringify(approved.prompt).includes('PRIVATE_'));
  assert(!JSON.stringify(approved.prompt).includes(sibling.issueId));
  assert.equal(approved.prompt.followUp[0].original.candidate, approved.work.candidate);
  const { profileForWork, parseProfile } = await import('../dist/delivery/profile.js');
  const profile = profileForWork(plan, brief, 'Local', 600);
  assert(!('followUp' in profile.plan));
  assert(!JSON.stringify(profile).includes(report.issueId));
  assert.throws(() => parseProfile({ ...profile, plan: { ...profile.plan, followUp: [report] } }));
  plan.followUp = [{ ...report, after: 'Edited after approval' }];
  await assert.rejects(run({ approval: approved.digest }), { code: 'STALE' });
  plan.followUp = [report];
  const form = await api.result('w');
  await api.apply(
    request('withdraw', {
      ...target(form.work),
      evidence: form.evidence,
      issueId: report.issueId,
      reason: 'The original issue no longer applies',
    }),
  );
  await assert.rejects(run({ approval: approved.digest }), { code: 'FEEDBACK' });
  assert.equal(read('data.json'), reportedSource);
  assert.equal(read('result.json'), reportedSource);
  assert.equal(http.calls, 0);
});

test('feedback repair checks the delivered source, artifact, configuration and recipe before preview and dispatch', async (t) => {
  const { api, plan, put, read, preview, run, http } = await fixture(t);
  plan.followUp = [await reportChange(api, plan)];
  const approved = await preview();
  for (const file of ['data.json', 'result.json', 'settings.json', 'build.mjs']) {
    const original = read(file);
    put(file, original + ' ');
    await assert.rejects(preview(), { code: 'FEEDBACK_BASE' });
    await assert.rejects(run({ approval: approved.digest }), { code: 'FEEDBACK_BASE' });
    assert.equal(read(file), original + ' ');
    put(file, original);
  }
  put('new-file.txt', 'outside this repair');
  await assert.rejects(run({ approval: approved.digest }), { code: 'STALE' });
  assert.equal(read('data.json'), reportedSource);
  unlinkSync(join(plan.root, 'result.json'));
  await assert.rejects(preview(), { code: 'FEEDBACK_BASE' });
  assert(!existsSync(join(plan.root, 'result.json')));
  assert.equal((await api.result('w')).work.seq, approved.work.seq);
  assert.equal(http.calls, 0);
});

test('feedback repair prefers the current delivery and requires one matching origin after revision', async (t) => {
  const { api, plan, put, preview, http } = await fixture(t);
  const first = await reportChange(api, plan);
  const a = (await api.result('w')).work;
  const newer = JSON.stringify({ rows: 4, kept: false, round: -1 });
  put('data.json', newer);
  put('result.json', newer);
  const b = await deliver(api, a, await captureBuild(plan.root, plan.build));
  assert.notEqual(a.candidate, b.candidate);
  const second = await reportChange(api, plan, 'kept');
  plan.followUp = [first, second];
  const current = await preview();
  assert.equal(current.work.candidate, b.candidate);
  assert.deepEqual(
    current.prompt.followUp.map((f) => f.original.candidate),
    [a.candidate, b.candidate],
  );
  await api.apply(
    request('revise', {
      expected: current.work.seq,
      goal: { ...brief, title: 'Keep the same filter and client' },
      reason: 'Clarify title without changing either disputed check',
    }),
  );
  await assert.rejects(preview(), { code: 'FEEDBACK_BASE' });
  plan.followUp = [first];
  await assert.rejects(preview(), { code: 'FEEDBACK_BASE' });
  plan.followUp = [second];
  const proposed = await preview();
  assert.equal(proposed.work.candidate, null);
  assert.equal(proposed.prompt.followUp[0].original.candidate, b.candidate);
  assert.equal(http.calls, 0);
});

test('an unselected existing failure is checked but never authorizes another host edit', async (t) => {
  const { api, plan, run, preview, read } = await fixture(
    t,
    `
    if (JSON.parse(text).followUp) write(2,round>0);
    else write(0,false);`,
  );
  plan.maxRepairs = 0;
  const first = await run();
  assert.equal(first.reason, 'LIMIT');
  assert.deepEqual(
    first.rounds[0].checks.map((c) => c.state),
    ['fail', 'fail'],
  );
  const selected = await reportChange(api, plan);
  const unselected = await reportChange(api, plan, 'kept');
  plan.followUp = [selected];
  plan.maxRepairs = 2;
  const approved = await preview();
  assert.deepEqual(approved.priorPassing, []);
  assert(!JSON.stringify(approved.prompt).includes(unselected.issueId));
  const next = await run({ approval: approved.digest, request: 'repair-selected' });
  assert.equal(next.state, 'blocked');
  assert.equal(next.reason, 'UNSELECTED_FAILURE', next.detail);
  assert.equal(next.rounds.length, 1);
  assert.deepEqual(
    next.rounds[0].checks.map((c) => c.state),
    ['pass', 'fail'],
  );
  assert.equal(next.actions.filter((a) => a.kind === 'host').length, 1);
  assert.equal(JSON.parse(read('data.json')).kept, false);
  const current = await api.result('w');
  assert(current.issues.every((q) => !q.resolved));
  assert.equal(current.accepted, false);
});

test('a reviewed report can drive a bounded repair while the original reporter retains control of closure', async (t) => {
  const { api, plan, preview, run, http } = await fixture(
    t,
    `
 const {followUp}=JSON.parse(text);
 if (followUp.length!==1 || followUp[0].steps[1]!=='Retry'||text.includes('PRIVATE_'))throw Error('incorrect disclosure');
 write(round?2:0,true);`,
  );
  const report = await reportChange(api, plan);
  plan.followUp = [report];
  const options = { approval: (await preview()).digest };
  const result = await run(options);
  assert.equal(result.state, 'blocked', result.detail);
  assert.equal(result.reason, 'FEEDBACK', result.detail);
  assert.equal(result.rounds.length, 2);
  assert.deepEqual(
    result.rounds.map((r) => r.checks.map((c) => c.state)),
    [
      ['fail', 'pass'],
      ['pass', 'pass'],
    ],
  );
  assert(!JSON.stringify(result).includes(repro.after));
  assert.equal(result.followUp[0].issueId, report.issueId);
  const calls = http.calls;
  assert.deepEqual(await run(options), result);
  assert.equal(http.calls, calls);
  const view = await api.result('w');
  assert.equal(view.issues[0].retest.state, 'ready');
  assert.equal(view.issues[0].resolved, null);
  assert.equal(view.accepted, false);
  assert.equal(view.issues[0].retest.candidate, result.rounds[1].candidate);
  const { event, finding } = view.issues[0].retest;
  await api.apply(
    request('close', {
      ...target(view.work),
      issueId: report.issueId,
      confirmed: { event, finding },
      evidence: view.evidence,
      reason: 'Followed the same steps manually',
    }),
  );
  assert.equal((await api.result('w')).accepted, false);
  await assert.rejects(preview(), { code: 'FEEDBACK' });
});

test('the first fix for a report cannot trigger a further automatic edit when a previously passing control breaks', async (t) => {
  const { api, plan, preview, run } = await fixture(
    t,
    `
 if (!JSON.parse(text).followUp)write(2,true);
 else write(2,false);`,
  );
  const first = await run();
  assert.equal(first.state, 'ready-for-review');
  plan.followUp = [await reportChange(api, plan)];
  const next = await preview();
  assert.deepEqual(next.priorPassing, ['local/kept']);
  const second = await run({ approval: next.digest, request: 'fix' });
  assert.equal(second.reason, 'REGRESSION', second.detail);
  assert.equal(second.rounds.length, 1);
  assert.equal(second.rounds[0].checks[1].state, 'fail');
  assert.equal(second.actions.filter((a) => a.kind === 'host').length, 1);
  assert.equal((await api.result('w')).accepted, false);
});

test('automatic delivery stops at an open decision and never adds omitted suggestions back to the prompt', async (t) => {
  const { rehearsal } = await import('../dist/context/rehearsal.js');
  const { topic, question } = rehearsal('filters');
  const reviewed = {
    ...brief,
    detail: 'Preserve the selected filter when moving to the next page',
  };
  const pending = await fixture(t, undefined, { ...reviewed, pendingRule: { topic, question } });
  await assert.rejects(pending.preview(), { code: 'RULE_PENDING' });
  assert.equal(pending.http.calls, 0);
  assert(!existsSync(join(pending.plan.root, 'data.json')));
  const dismissed = await fixture(t, undefined, reviewed);
  const { prompt } = await dismissed.preview();
  assert.deepEqual(prompt.goal.checks, reviewed.checks);
  assert.equal(prompt.context.cases, undefined);
  assert(!JSON.stringify(prompt).includes(question));
  const readonly = await fixture(t, undefined, {
    ...brief,
    finish: 'diagnosis',
    detail: '只读查看预约页面，不要修改工程。',
  });
  await assert.rejects(readonly.preview(), { code: 'FINISH' });
  assert(!existsSync(join(readonly.plan.root, 'data.json')));
  const restricted = await fixture(t, undefined, {
    ...brief,
    finish: 'preview',
    restrictions: ['只读检查'],
  });
  await assert.rejects(restricted.preview(), { code: 'FINISH' });
  assert.equal(restricted.http.calls, 0);
});
