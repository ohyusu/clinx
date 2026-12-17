import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, readdir, access, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Script, createContext, runInContext } from 'node:vm';
import { fixture, contract, json, put } from './helpers.mjs';
import { openWorkspace } from '../dist/workspace.js';
import { previewBoundChecks, verify } from '../dist/verify.js';
import { reviewExecutions } from '../dist/review-execution.js';
import { executionHtml, executionPolicy } from '../dist/review-execution-ui.js';
import { startReview } from '../dist/review.js';
const make = (edit) =>
  fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "require('fs').appendFileSync('effects.txt','run\\n');process.stdout.write('<testsuite tests=\"1\"><testcase classname=\"C\" name=\"works\"/></testsuite>')",
    ];
    edit?.(c);
  });
async function request(root) {
  const preview = await previewBoundChecks(await openWorkspace(root), 'change');
  return {
    id: randomUUID(),
    claim: preview.plan.claim,
    expectedDigest: preview.digest,
    allowExternal: false,
  };
}
async function waitFor(action, predicate, limit = 200) {
  for (let i = 0; i < limit; i++) {
    const value = await action();
    if (predicate(value)) return value;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Expected operation state not reached');
}
const terminal = (manager) => (id) =>
  waitFor(
    () => manager.inspect('change', id),
    (s) => !['starting', 'running', 'finishing', 'cancelling'].includes(s.state),
  );
const long = (c) => {
  c.checks[0].command = [
    process.execPath,
    '-e',
    "require('fs').writeFileSync('started.txt','yes');setInterval(()=>{},1000)",
  ];
  c.checks[0].timeoutMs = 10000;
};

test('execution shells compile under their declared CSP', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = executionHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      executionPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
  }
});
test('bound preview is read-only and direct execution rejects changed inputs before starting', async () => {
  const root = await make(),
    p = await openWorkspace(root),
    preview = await previewBoundChecks(p, 'change');
  assert.equal((await readdir(root)).includes('.clinx'), false);
  assert.equal(preview.directories[0].cwd, await realpath(root));
  assert.equal(preview.plan.checks[0].sideEffects, 'local');
  await put(join(root, 'src/input.txt'), 'changed');
  await assert.rejects(
    verify(p, 'change', 'local', false, { expectedDigest: preview.digest }),
    /changed since inspection/,
  );
  await assert.rejects(access(join(root, 'effects.txt')));
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
});
test('operation identity survives retries and another server; plan comparison also rejects pre-start drift', async (t) => {
  const root = await make(),
    manager = reviewExecutions(root),
    input = await request(root);
  t.after(() => manager.stop());
  await manager.start('change', input);
  const result = await terminal(manager)(input.id);
  assert.equal(result.state, 'finished');
  assert.equal(result.checks[0].observation, 'pass');
  assert.equal(result.receiptAvailable, true);
  await manager.start('change', input);
  const other = reviewExecutions(root);
  await other.start('change', input);
  await other.stop();
  assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
  await assert.rejects(
    manager.start('change', { ...input, allowExternal: true }),
    /already exists/,
  );
  await assert.rejects(manager.inspect('other', input.id));
  const next = await request(root);
  await put(join(root, 'src/input.txt'), 'changed');
  await assert.rejects(manager.start('change', next), /changed since inspection/);
  assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
});
test('an unowned pending operation is unknown and never automatically replayed', async () => {
  const root = await make(),
    input = await request(root),
    manager = reviewExecutions(root),
    directory = join(root, '.clinx/review-operations/change', input.id);
  const preview = await previewBoundChecks(await openWorkspace(root), 'change');
  await json(join(directory, 'request.json'), {
    taskDigest: preview.taskDigest,
    definition: { sources: preview.plan.sources, checks: preview.plan.checks },
    directories: preview.directories,
    version: 1,
    taskId: 'change',
    input,
    runId: randomUUID(),
    createdAt: new Date().toISOString(),
  });
  const result = await manager.start('change', input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.cancellable, false);
  assert.equal(result.receiptAvailable, false);
  await assert.rejects(access(join(root, 'effects.txt')));
  assert.equal((await manager.cancel('change', input.id)).state, 'unknown');
  await manager.stop();
});
test('cancellation records interruption and a second check is not executed', async (t) => {
  const root = await make((c) => {
    long(c);
    c.checks.push({
      ...c.checks[0],
      id: 'second',
      command: [process.execPath, '-e', "require('fs').writeFileSync('second.txt','unexpected')"],
      result: { format: 'exit-code' },
    });
  });
  const task = contract();
  task.obligations[0].checks.push('second');
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const manager = reviewExecutions(root),
    input = await request(root);
  t.after(() => manager.stop());
  await manager.start('change', input);
  await waitFor(
    () =>
      access(join(root, 'started.txt')).then(
        () => true,
        () => false,
      ),
    (v) => v,
  );
  const unknown = await reviewExecutions(root).inspect('change', input.id);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.cancellable, false);
  await assert.rejects(
    manager.start('change', { ...input, id: randomUUID() }),
    /Another operation/,
  );
  await manager.cancel('change', input.id);
  const result = await terminal(manager)(input.id);
  assert.equal(result.state, 'finished');
  assert.deepEqual(
    result.checks.map((c) => c.execution),
    ['interrupted', 'interrupted'],
  );
  await assert.rejects(access(join(root, 'second.txt')));
});
test('same request submitted from two managers executes once', async () => {
  const root = await make(),
    input = await request(root),
    one = reviewExecutions(root),
    two = reviewExecutions(root);
  try {
    const values = await Promise.all([one.start('change', input), two.start('change', input)]);
    assert.equal(values[0].request.runId, values[1].request.runId);
    await waitFor(
      () => one.inspect('change', input.id),
      (s) => s.result !== null,
    );
    assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
  } finally {
    await one.stop();
    await two.stop();
  }
});
test('external checks are independently reviewed and failures are retained without a passing observation', async () => {
  const root = await make((c) => {
    c.checks[0].sideEffects = 'external';
    c.checks[0].command = [process.execPath, '-e', 'process.exit(7)'];
  });
  const manager = reviewExecutions(root),
    input = await request(root);
  try {
    await assert.rejects(manager.start('change', input), /External checks/);
    await manager.start('change', { ...input, allowExternal: true });
    const result = await terminal(manager)(input.id);
    assert.equal(result.state, 'finished');
    assert.equal(result.checks[0].exitCode, 7);
    assert.equal(result.checks[0].observation, 'fail');
  } finally {
    await manager.stop();
  }
});
const call = async (s, path, method = 'GET', body, origin = s.origin) => {
  const r = await fetch(s.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + new URLSearchParams(new URL(s.url).hash.slice(1)).get('token'),
      Origin: origin,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, data: await r.json() };
};
test('HTTP execution is independently opt-in, scoped and cancellable during graceful shutdown', async () => {
  const root = await make(long),
    input = await request(root),
    read = await startReview(root, 'change', { allowFeedback: true, allowTaskWrites: true }),
    write = await startReview(root, 'change', { allowChecks: true });
  try {
    assert.equal((await call(read, '/api/execution-plan')).data.allowChecks, false);
    assert.equal((await call(read, '/api/executions', 'POST', input)).status, 403);
    assert.equal(
      (await call(write, '/api/executions', 'POST', input, 'https://elsewhere.invalid')).status,
      403,
    );
    assert.equal((await fetch(write.origin + '/api/execution-plan')).status, 401);
    assert.equal(
      (await fetch(write.origin + '/execution')).headers.get('content-security-policy'),
      executionPolicy,
    );
    assert.equal((await call(write, '/tasks/other/api/execution-plan')).status, 404);
    assert.equal((await call(write, '/api/feedback', 'POST', {})).status, 403);
    assert.equal((await call(write, '/api/executions', 'POST', input)).status, 202);
    await waitFor(
      () =>
        access(join(root, 'started.txt')).then(
          () => true,
          () => false,
        ),
      (v) => v,
    );
    await write.stop();
    const status = await reviewExecutions(root).inspect('change', input.id);
    assert.equal(status.state, 'finished');
    assert.equal(status.checks[0].execution, 'interrupted');
  } finally {
    await read.stop();
    await write.stop();
  }
});

test('replacing only the HTTP interface preserves the exact running check and its successful receipt', async (t) => {
  const root = await make((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "const fs=require('fs');fs.appendFileSync('effects.txt','run\\n');fs.writeFileSync('started.txt','yes');const timer=setInterval(()=>{if(fs.existsSync('release.txt')){clearInterval(timer);process.stdout.write('<testsuite tests=\"1\"><testcase classname=\"C\" name=\"works\"/></testsuite>');}},20)",
    ];
    c.checks[0].timeoutMs = 15000;
  });
  const options = { allowChecks: true },
    first = await startReview(root, 'change', options),
    input = await request(root);
  t.after(() => first.stop());
  assert.equal((await call(first, '/api/executions', 'POST', input)).status, 202);
  await waitFor(
    () =>
      access(join(root, 'started.txt')).then(
        () => true,
        () => false,
      ),
    Boolean,
  );
  const running = (await call(first, '/api/executions/' + input.id)).data;
  await first.closeInterface();
  await first.closed;
  assert.equal(first.owner.state, 'running');
  const second = await startReview(root, 'change', options, first.owner);
  const retained = (await call(second, '/api/executions/' + input.id)).data;
  assert.equal(retained.request.runId, running.request.runId);
  assert.equal(retained.requestDigest, running.requestDigest);
  assert.equal(retained.cancellable, true);
  assert.equal(retained.result, null);
  const duplicate = await call(second, '/api/executions', 'POST', input);
  assert.equal(duplicate.data.request.runId, running.request.runId);
  assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
  await put(join(root, 'release.txt'), 'finish the original check');
  const finished = await waitFor(
    async () => (await call(second, '/api/executions/' + input.id)).data,
    (value) => value.result !== null,
  );
  assert.equal(finished.state, 'finished');
  assert.equal(finished.checks[0].observation, 'pass');
  assert.equal(finished.checks[0].execution, 'completed');
  assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
});

test('unpublished operation intent starts nothing; missing completion remains unknown and cannot replay', async (t) => {
  const fs = await import('node:fs/promises'),
    { syncBuiltinESMExports } = await import('node:module');
  const root = await make(),
    manager = reviewExecutions(root),
    input = await request(root),
    link = fs.default.link;
  let fail = 'request.json';
  const mocked = t.mock.method(fs.default, 'link', async (...args) => {
    if (args[1].endsWith('/' + fail)) throw new Error('Injected record publication failure');
    return link(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(manager.start('change', input), /publication failure/);
    await assert.rejects(access(join(root, 'effects.txt')));
    fail = 'result.json';
    await manager.start('change', input);
    const result = await terminal(manager)(input.id);
    assert.equal(result.state, 'unknown');
    assert.equal(result.receiptAvailable, true);
    await manager.start('change', input);
    assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
  } finally {
    await manager.stop();
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

const consumer = (id = 'consumer') => ({
  id,
  title: 'Original consumer path',
  surfaces: ['web', 'service', 'dynamic-client', 'ios', 'android'],
  entry: 'Original test entry',
  preconditions: ['Fixture data'],
  steps: ['Read output'],
  expected: ['Expected output'],
  recovery: 'Stop owned process',
  obligations: ['behavior'],
});
async function scenarioFixture() {
  const root = await make((c) => {
    c.checks.push({
      ...c.checks[0],
      id: 'other',
      command: [process.execPath, '-e', 'process.exit(0)'],
      result: { format: 'exit-code' },
    });
  });
  const task = contract();
  task.claims.push('remote');
  task.obligations.push(
    { id: 'extra', description: 'Other claim condition', claims: ['local'], checks: ['other'] },
    {
      id: 'device',
      description: 'Actual device observation',
      claims: ['remote'],
      external: 'Existing device workflow',
    },
  );
  task.scenarios = [
    consumer(),
    { ...consumer('second'), obligations: ['behavior', 'device'] },
    { ...consumer('external'), obligations: ['device'] },
  ];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  return { root, task };
}

test('scenario execution previews retain the whole claim and disclose partial mapping without creating effects', async () => {
  const { root } = await scenarioFixture(),
    p = await openWorkspace(root);
  const plain = await previewBoundChecks(p, 'change', 'local');
  const first = await previewBoundChecks(p, 'change', 'local', 'consumer');
  const second = await previewBoundChecks(p, 'change', 'local', 'second');
  assert.deepEqual(
    first.plan.checks.map((c) => c.id),
    ['unit', 'other'],
  );
  assert.deepEqual(first.plan.selectedScenario.checkIds, ['unit']);
  assert.deepEqual(first.plan.selectedScenario.additionalCheckIds, ['other']);
  assert.deepEqual(second.plan.selectedScenario.outsideClaimObligationIds, ['device']);
  assert.notEqual(first.digest, second.digest);
  assert.notEqual(first.digest, plain.digest);
  for (const id of ['missing', '../escape', ''])
    await assert.rejects(previewBoundChecks(p, 'change', 'local', id));
  await assert.rejects(
    previewBoundChecks(p, 'change', 'remote', 'consumer'),
    /no conditions mapped/,
  );
  const external = await previewBoundChecks(p, 'change', 'remote', 'external');
  assert.equal(external.plan.checks.length, 0);
  assert.deepEqual(external.plan.selectedScenario.checkIds, []);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('scenario binding rejects selector changes and task drift before commands, archives original declaration and never replays', async (t) => {
  const { root, task } = await scenarioFixture(),
    p = await openWorkspace(root),
    manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const preview = await previewBoundChecks(p, 'change', 'local', 'consumer');
  const input = {
    id: randomUUID(),
    claim: 'local',
    scenario: 'consumer',
    expectedDigest: preview.digest,
    allowExternal: false,
  };
  await assert.rejects(
    manager.start('change', { ...input, scenario: 'second' }),
    /changed since inspection/,
  );
  await assert.rejects(
    verify(p, 'change', 'local', false, { scenario: 'second', expectedDigest: preview.digest }),
    /changed since inspection/,
  );
  task.scenarios[0].expected.push('Changed expectation');
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await assert.rejects(manager.start('change', input), /changed since inspection/);
  await assert.rejects(access(join(root, 'effects.txt')));
  const fresh = await previewBoundChecks(p, 'change', 'local', 'consumer');
  input.expectedDigest = fresh.digest;
  await manager.start('change', input);
  const result = await terminal(manager)(input.id);
  assert.equal(result.state, 'finished');
  assert.equal(result.checks.length, 2);
  assert.deepEqual(result.request.scenario.expected, task.scenarios[0].expected);
  assert.equal(result.request.input.scenario, 'consumer');
  const receipt = JSON.parse(await readFile(join(root, result.receipt), 'utf8'));
  assert.equal(receipt.claim, 'local');
  assert.equal(receipt.scenario, undefined);
  task.scenarios = [];
  delete task.scenarios;
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  assert.equal((await manager.start('change', input)).request.scenario.id, 'consumer');
  const afterRestart = reviewExecutions(root);
  await afterRestart.start('change', input);
  await afterRestart.stop();
  assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
  await assert.rejects(manager.start('change', { ...input, scenario: 'second' }), /already exists/);
});

test('scenario execution API is opt-in and rejects duplicate, empty, unrelated and unknown selectors', async (t) => {
  const { root } = await scenarioFixture(),
    server = await startReview(root, 'change');
  t.after(() => server.stop());
  const result = await call(server, '/api/execution-plan?claim=local&scenario=consumer');
  assert.equal(result.status, 200);
  assert.equal(result.data.allowChecks, false);
  assert.equal(result.data.preview.plan.selectedScenario.declaration.id, 'consumer');
  for (const query of [
    'claim=local&scenario=consumer&scenario=second',
    'scenario=',
    'scenario=missing',
    'claim=remote&scenario=consumer',
    'claim=local&anything=x',
  ])
    assert.equal((await call(server, '/api/execution-plan?' + query)).status, 400);
  const input = {
    id: randomUUID(),
    claim: 'local',
    scenario: 'consumer',
    expectedDigest: result.data.preview.digest,
    allowExternal: false,
  };
  assert.equal((await call(server, '/api/executions', 'POST', input)).status, 403);
  await assert.rejects(access(join(root, 'effects.txt')));
});

test('scenario selection cannot bypass external effects and malformed archived associations are rejected', async (t) => {
  const { root } = await scenarioFixture();
  const config = JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
  config.checks[1].sideEffects = 'external';
  await json(join(root, 'clinx.config.json'), config);
  const preview = await previewBoundChecks(
    await openWorkspace(root),
    'change',
    'local',
    'consumer',
  );
  const input = {
    id: randomUUID(),
    claim: 'local',
    scenario: 'consumer',
    expectedDigest: preview.digest,
    allowExternal: false,
  };
  const manager = reviewExecutions(root);
  t.after(() => manager.stop());
  await assert.rejects(manager.start('change', input), /External checks/);
  await assert.rejects(access(join(root, 'effects.txt')));
  const directory = join(root, '.clinx/review-operations/change', input.id);
  await json(join(directory, 'request.json'), {
    version: 1,
    taskId: 'change',
    input,
    runId: randomUUID(),
    createdAt: new Date().toISOString(),
    taskDigest: preview.taskDigest,
    definition: { sources: preview.plan.sources, checks: preview.plan.checks },
    directories: preview.directories,
    scenario: consumer('second'),
  });
  await assert.rejects(manager.inspect('change', input.id), /scenario identity mismatch/);
  await assert.rejects(manager.start('change', input), /scenario identity mismatch/);
});

test('scenario edits invalidate prepared commands and late previews cannot restore the old scope', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const nodes = new Map(),
    requests = [];
  const node = () => ({
    value: '',
    textContent: '',
    checked: false,
    disabled: false,
    hidden: false,
    children: [],
    classList: { toggle() {} },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
  });
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  const context = createContext({
    document: {
      getElementById: get,
      documentElement: { lang: 'en' },
      createElement: node,
      createTextNode: (t) => ({ textContent: t }),
    },
    URLSearchParams,
    location: { pathname: '/tasks/change/execution', hash: '' },
    history: { replaceState() {} },
    sessionStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
    crypto: { randomUUID },
    setTimeout,
    clearTimeout,
    fetch(url) {
      return new Promise((resolve) => requests.push({ url, resolve }));
    },
  });
  runInContext(executionHtml('en').match(/<script>([\s\S]*)<\/script>/)[1], context);
  context.inputTask = {
    ...contract(),
    claims: ['local', 'other'],
    obligations: [
      ...contract().obligations,
      { id: 'unrelated', description: 'Unrelated', claims: ['other'], checks: ['unit'] },
    ],
    scenarios: [consumer(), { ...consumer('unmapped'), obligations: [] }],
  };
  runInContext('task=inputTask;allowChecks=true;', context);
  get('scenario').value = 'consumer';
  get('claim').value = 'local';
  runInContext('chooseClaims("local")', context);
  assert.deepEqual(
    get('claim').children.map((n) => n.value),
    ['local'],
  );
  const loading = runInContext('loadPlan()', context);
  assert.match(requests[0].url, /scenario=consumer/);
  get('scenario').value = 'unmapped';
  get('scenario').onchange();
  assert.equal(get('run').disabled, true);
  assert.equal(get('confirm').checked, false);
  assert.equal(get('claim').children.length, 0);
  assert.match(get('scenario-note').textContent, /No claim is mapped/);
  requests[0].resolve({
    ok: true,
    json: async () => ({ preview: { digest: 'stale' }, allowChecks: true }),
  });
  await loading;
  assert.equal(runInContext('preview', context), undefined);
  assert.equal(get('plan').textContent, '');
  assert.equal(get('run').disabled, true);
});

function executionUiHarness(locale = 'zh-CN', { hash = '', storage = new Map() } = {}) {
  const nodes = new Map(),
    stored = storage;
  const node = (tag) => ({
    tag,
    value: '',
    textContent: '',
    children: [],
    get options() {
      return this.children;
    },
    hidden: false,
    checked: false,
    focus() {
      this.focusCount = (this.focusCount || 0) + 1;
    },
    scrollIntoView() {
      this.scrollCount = (this.scrollCount || 0) + 1;
    },
    classList: { toggle() {} },
    append(...c) {
      this.children.push(...c);
    },
    replaceChildren(...c) {
      this.children = c;
    },
  });
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, node('div'));
    return nodes.get(id);
  };
  const context = createContext({
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: node,
      createTextNode: (textContent) => ({ textContent, children: [] }),
    },
    location: { pathname: '/tasks/change/execution', hash, origin: 'http://fixture' },
    history: { replaceState() {} },
    URLSearchParams,
    sessionStorage: {
      getItem(key) {
        return stored.get(key) ?? null;
      },
      setItem(k, v) {
        stored.set(k, v);
      },
    },
    crypto: { randomUUID },
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
  });
  runInContext(executionHtml(locale).match(/<script>([\s\S]*)<\/script>/)[1], context);
  const text = (n) => [n.textContent, ...(n.children || []).map(text)].join(' ');
  return { context, get, text, stored };
}
test('tasks without claims offer a read-only verification handoff and keep operation history accessible', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const ui = executionUiHarness(locale),
      requests = [];
    const task = { ...contract(), claims: [], obligations: [], defaultClaim: undefined };
    ui.context.fetch = async (path, options = {}) => {
      requests.push({ path, method: options.method || 'GET' });
      return {
        ok: true,
        json: async () =>
          path.endsWith('/api/agreement')
            ? { task }
            : { records: [], issues: [], inspected: 0, truncated: false },
      };
    };
    await runInContext('load()', ui.context);
    assert.equal(ui.get('plan-empty').hidden, false);
    assert.equal(ui.get('claim-field').hidden, true);
    assert.equal(ui.get('plan-controls').hidden, true);
    assert.equal(ui.get('scope-options').hidden, true);
    assert.equal(ui.get('prepare-plan').href, '/tasks/change/work#focus=verify');
    assert.equal(ui.get('operation-panel').hidden, false);
    assert.equal(ui.get('history-panel').hidden, false);
    assert.equal(ui.get('run').disabled, true);
    assert.match(
      ui.get('plan-empty-title').textContent,
      locale === 'en' ? /needs a verification plan/ : /尚无验证计划/,
    );
    await ui.get('preview').onclick();
    await ui.get('history-load').onclick();
    assert.deepEqual(
      requests.map((r) => r.path),
      ['/tasks/change/api/agreement', '/tasks/change/api/executions'],
    );
    assert.ok(requests.every((r) => r.method === 'GET'));
  }
});

test('initial task read failure exposes an explicit retry without changing operation state', async () => {
  const ui = executionUiHarness('en'),
    requests = [];
  ui.context.fetch = async (path) => {
    requests.push(path);
    if (requests.length === 1) {
      return { ok: false, statusText: 'Unavailable', json: async () => ({ error: 'offline' }) };
    }
    return {
      ok: true,
      json: async () => ({
        task: { ...contract(), claims: [], obligations: [], defaultClaim: undefined },
      }),
    };
  };
  await runInContext('load()', ui.context);
  assert.equal(ui.get('retry-load').hidden, false);
  assert.match(ui.get('message').textContent, /offline/);
  await ui.get('retry-load').onclick();
  assert.equal(ui.get('retry-load').hidden, true);
  assert.deepEqual(requests, ['/tasks/change/api/agreement', '/tasks/change/api/agreement']);
});

test('an unmapped scenario offers its own handoff and selecting a mapped scenario restores check controls', async () => {
  const root = await make(),
    ui = executionUiHarness('en', { hash: '#scenario=unmapped' });
  const task = {
    ...contract(),
    scenarios: [consumer(), { ...consumer('unmapped'), obligations: [] }],
  };
  const preview = await previewBoundChecks(await openWorkspace(root), 'change');
  const requests = [];
  ui.context.fetch = async (path, options = {}) => {
    requests.push({ path, method: options.method || 'GET' });
    return {
      ok: true,
      json: async () =>
        path.endsWith('/api/agreement') ? { task } : { preview, allowChecks: true },
    };
  };
  await runInContext('load()', ui.context);
  assert.equal(ui.get('plan-empty').hidden, false);
  assert.equal(ui.get('scope-options').hidden, false);
  assert.equal(ui.get('scope-options').open, true);
  assert.equal(ui.get('claim-field').hidden, true);
  assert.equal(ui.get('plan-controls').hidden, true);
  assert.equal(ui.get('prepare-plan').href, '/tasks/change/work#focus=verify&scenario=unmapped');
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/tasks/change/api/agreement'],
  );
  ui.get('scenario').value = 'consumer';
  await ui.get('scenario').onchange();
  assert.equal(ui.get('plan-empty').hidden, true);
  assert.equal(ui.get('claim-field').hidden, false);
  assert.equal(ui.get('plan-controls').hidden, false);
  assert.equal(ui.get('claim').value, 'local');
  assert.equal(ui.get('run').disabled, true);
  assert.match(requests.at(-1).path, /execution-plan\?claim=local&scenario=consumer/);
  assert.ok(requests.every((r) => r.method === 'GET'));
});

test('missing current plans never obscure unknown original operations or their recovery controls', async () => {
  const id = '12345678-1234-4234-8234-123456789abc';
  const ui = executionUiHarness('en', { hash: '#operation=' + id }),
    requests = [];
  const task = { ...contract(), claims: [], obligations: [], defaultClaim: undefined };
  const operation = displayedOperation('unknown', null);
  operation.request.input.scenario = 'removed';
  ui.context.fetch = async (path, options = {}) => {
    requests.push({ path, method: options.method || 'GET' });
    return { ok: true, json: async () => (path.endsWith('/api/agreement') ? { task } : operation) };
  };
  await runInContext('load()', ui.context);
  assert.equal(ui.get('operation-panel').hidden, false);
  assert.equal(ui.get('history-panel').hidden, false);
  assert.match(ui.get('operation-state').textContent, /unknown/);
  assert.equal(ui.get('operation-id').value, id);
  assert.equal(ui.get('inspect').disabled, undefined);
  assert.equal(ui.get('prepare-plan').href, '/tasks/change/work#focus=verify');
  assert.match(ui.get('plan-empty-title').textContent, /scenario is no longer available/);
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/tasks/change/api/agreement', '/tasks/change/api/executions/' + id],
  );
  ui.context.fetch = async () => ({ ok: false, json: async () => ({ error: 'offline' }) });
  await ui.get('inspect').onclick();
  assert.equal(ui.get('plan-empty').hidden, false);
  assert.equal(ui.get('plan-controls').hidden, true);
  assert.equal(
    ui.get('claim').value,
    '',
    'A removed historical claim is not offered as a current plan',
  );
  assert.match(ui.get('operation-state').textContent, /unconfirmed/);
  assert.equal(ui.get('operation-id').value, id);
  assert.ok(requests.every((r) => r.method === 'GET'));
});
test('operation follow-up view clears failed and late reads, pins request identity and preserves literal observations', async () => {
  const ui = executionUiHarness();
  ui.context.data = {
    request: { input: { id: '12345678-1234-4234-8234-123456789abc' } },
    requestDigest: 'a'.repeat(64),
  };
  const index = {
    operation: { reference: { requestDigest: 'a'.repeat(64) } },
    linked: [
      {
        id: 'observation-id',
        observation: {
          summary: '<script>inert</script>',
          outcome: 'inconclusive',
          observedAt: '2026-01-01',
          target: { identity: 'Target', revision: 'r1' },
        },
      },
    ],
    changedRequest: [],
    issues: [],
    unlinkedCount: 3,
    truncated: true,
  };
  ui.context.response = index;
  runInContext('api=async()=>response;selectExecutionObservations(data)', ui.context);
  await runInContext('loadExecutionObservations()', ui.context);
  assert.match(ui.text(ui.get('execution-observations-result')), /<script>inert/);
  assert.match(ui.get('execution-observations-status').textContent, /索引不完整/);
  assert.match(ui.get('execution-observations-add').href, /attachment#operation=/);
  runInContext('api=async()=>{throw Error("offline")}', ui.context);
  await runInContext('loadExecutionObservations()', ui.context);
  assert.equal(ui.get('execution-observations-result').children.length, 0);
  assert.match(ui.get('execution-observations-status').textContent, /offline/);
  let release;
  ui.context.waiting = new Promise((r) => {
    release = r;
  });
  runInContext('api=()=>waiting', ui.context);
  const pending = runInContext('loadExecutionObservations()', ui.context);
  runInContext('clearExecutionObservations()', ui.context);
  release(index);
  await pending;
  assert.equal(ui.get('execution-observations-result').children.length, 0);
  assert.equal(ui.get('execution-observations-add').hidden, true);
  ui.context.response = { ...index, operation: { reference: { requestDigest: 'b'.repeat(64) } } };
  runInContext('api=async()=>response;selectExecutionObservations(data)', ui.context);
  await runInContext('loadExecutionObservations()', ui.context);
  assert.equal(ui.get('execution-observations-result').children.length, 0);
  assert.match(ui.get('execution-observations-status').textContent, /请求已变化/);
});
const displayedOperation = (state = 'finished', checks = []) => ({
  state,
  request: {
    input: { id: '12345678-1234-4234-8234-123456789abc', claim: 'local' },
    scenario: consumer(),
  },
  result: null,
  progress: null,
  checks,
  receiptAvailable: checks !== null,
  receipt: '.clinx/runs/fixture/receipt.json',
  cancellable: false,
});

test('historical log UI clears prior content and ignores late metadata when operation selection changes', async () => {
  const ui = executionUiHarness('en'),
    requests = [];
  ui.context.fetch = (url) => new Promise((resolve) => requests.push({ url, resolve }));
  const selected = (id) => ({
    ...displayedOperation(),
    receiptDigest: 'a'.repeat(64),
    request: { input: { id }, taskDigest: 'b'.repeat(64) },
  });
  ui.context.first = selected('first');
  ui.context.second = selected('second');
  runInContext('selectOperationLogs(first)', ui.context);
  const reading = runInContext('loadOperationLogs()', ui.context);
  assert.match(requests[0].url, /operation=first/);
  ui.get('operation-log-preview').hidden = false;
  ui.get('operation-log-text').textContent = 'old output';
  runInContext('selectOperationLogs(second)', ui.context);
  assert.equal(ui.get('operation-log-preview').hidden, true);
  assert.equal(ui.get('operation-log-text').textContent, '');
  requests[0].resolve({
    ok: true,
    json: async () => ({
      receiptDigest: 'a'.repeat(64),
      taskDigest: 'b'.repeat(64),
      basis: { operation: 'first' },
      checks: [],
    }),
  });
  await reading;
  assert.equal(ui.get('operation-log-list').children.length, 0);
  const next = runInContext('loadOperationLogs()', ui.context);
  requests[1].resolve({
    ok: false,
    statusText: 'bad',
    json: async () => ({ error: 'Original record unavailable' }),
  });
  await next;
  assert.match(ui.get('operation-log-status').textContent, /Original record unavailable/);
  assert.equal(ui.get('operation-log-text').textContent, '');
});

test('historical log preview keeps markup inert, communicates bounds and rejects late file responses', async () => {
  const ui = executionUiHarness('en'),
    requests = [];
  ui.context.fetch = (url) => new Promise((resolve) => requests.push({ url, resolve }));
  ui.context.TextDecoder = TextDecoder;
  ui.context.data = {
    path: 'receipt',
    receiptDigest: 'a'.repeat(64),
    runId: 'run',
    checks: [{ id: 'unit' }],
    basis: { operation: 'original', operationDigest: 'b'.repeat(64) },
  };
  const read = () =>
    runInContext(
      'readOperationLog(data,0,0,{path:"stdout"},true,{},operationLogVersion)',
      ui.context,
    );
  let reading = read();
  const bytes = new TextEncoder().encode(
    '<script>unsafe()</script>\nsrc/a.ts(1,1): error TS1005: token\npartial',
  );
  const response = {
    ok: true,
    headers: new Headers({
      'x-clinx-artifact-bytes': String(bytes.length + 20),
      'x-clinx-preview-truncated': 'true',
    }),
    arrayBuffer: async () => bytes.buffer,
  };
  requests[0].resolve(response);
  await reading;
  assert.match(requests[0].url, /operationDigest=/);
  assert.match(ui.get('operation-log-text').textContent, /<script>unsafe/);
  assert.match(ui.get('operation-log-diagnostics').textContent, /preview: 1/);
  assert.match(ui.get('operation-log-status').textContent, /Partial preview/);
  assert.match(ui.get('operation-log-status').textContent, /does not establish current acceptance/);
  reading = read();
  runInContext('clearOperationLogs()', ui.context);
  requests[1].resolve(response);
  await reading;
  assert.equal(ui.get('operation-log-preview').hidden, true);
  assert.equal(ui.get('operation-log-text').textContent, '');
  reading = read();
  requests[2].resolve({ ok: false, json: async () => ({ error: 'Operation changed' }) });
  await reading;
  assert.match(ui.get('operation-log-status').textContent, /Operation changed/);
  assert.equal(ui.get('operation-log-diagnostics').textContent, '');
});

test('execution result UI separates recorded counts from execution and foregrounds failures without hiding literal reasons', () => {
  const ui = executionUiHarness();
  const checks = [
    {
      id: 'passing',
      execution: 'completed',
      observation: 'pass',
      reason: 'Recorded assertion',
      exitCode: 0,
      signal: null,
    },
    {
      id: 'failed',
      execution: 'completed',
      observation: 'fail',
      reason: 'Literal <script>alert(1)</script>',
      summary: { total: 2, passed: 1, failed: 1, skipped: 0 },
      exitCode: 7,
      signal: null,
    },
    {
      id: 'stopped',
      execution: 'interrupted',
      observation: 'inconclusive',
      reason: 'Process interrupted',
      exitCode: null,
      signal: 'SIGTERM',
    },
  ];
  ui.context.data = displayedOperation('finished', checks);
  runInContext('show(data)', ui.context);
  assert.match(
    ui.get('result-counts').textContent,
    /记录为通过 1.*记录为失败 1.*记录不确定 1.*执行未完成：1/,
  );
  const cards = ui.get('check-results').children.filter((n) => n.tag === 'article');
  assert.match(ui.text(cards[0]), /failed/);
  assert.match(ui.text(cards[1]), /执行被中断/);
  assert.match(
    ui.text(cards[0]),
    /记录中的测试（不等于当前验收）.*总计 2.*通过 1.*失败 1.*跳过 0/s,
  );
  assert.match(ui.text(cards[1]), /没有完整解析计数/);
  assert.match(ui.text(cards[0]), /Literal <script>alert\(1\)<\/script>/);
  assert.equal(cards[0].children.find((n) => n.tag === 'details').open, true);
  assert.equal(cards[1].children.find((n) => n.tag === 'details').open, true);
  assert.equal(cards[2].children.find((n) => n.tag === 'details').open, false);
  assert.equal(ui.get('review-receipt').hidden, false);
  for (const [state, checks, pattern] of [
    ['unknown', null, /状态未知.*尚无可读检查记录/],
    ['not-started', [], /未启动.*检查记录为 0/],
  ]) {
    ui.context.data = displayedOperation(state, checks);
    runInContext('show(data)', ui.context);
    assert.match(ui.get('result-counts').textContent, pattern);
  }
});

test('failed operation inspection clears prior results and receipt actions while preserving the original retry ID', async () => {
  const ui = executionUiHarness('en');
  ui.context.data = displayedOperation('finished', [
    {
      id: 'passing',
      execution: 'completed',
      observation: 'pass',
      reason: 'old',
      exitCode: 0,
      signal: null,
    },
  ]);
  runInContext('show(data)', ui.context);
  const id = ui.get('operation-id').value;
  ui.context.fetch = async () => ({
    ok: false,
    statusText: 'Unavailable',
    json: async () => ({ error: 'Disconnected' }),
  });
  await runInContext('inspectOperation()', ui.context);
  assert.equal(ui.get('operation-id').value, id);
  assert.equal(ui.get('check-results').children.length, 0);
  assert.equal(ui.get('review-receipt').hidden, true);
  assert.equal(ui.get('operation').textContent, '');
  assert.match(ui.get('result-counts').textContent, /unconfirmed/);
  assert.doesNotMatch(ui.get('result-counts').textContent, /Recorded pass/);
  assert.match(ui.get('message').textContent, /Disconnected.*same ID/);
});

async function savedExecution(root, id = randomUUID()) {
  const preview = await previewBoundChecks(await openWorkspace(root), 'change');
  const request = {
    version: 1,
    taskId: 'change',
    input: { id, claim: preview.plan.claim, expectedDigest: preview.digest, allowExternal: false },
    runId: randomUUID(),
    createdAt: new Date().toISOString(),
    taskDigest: preview.taskDigest,
    definition: { sources: preview.plan.sources, checks: preview.plan.checks },
    directories: preview.directories,
  };
  await json(join(root, '.clinx/review-operations/change', id, 'request.json'), request);
  return request;
}

test('execution history discovers completed and unknown records across restart without reading receipts or replaying', async (t) => {
  const root = await make(),
    manager = reviewExecutions(root);
  t.after(() => manager.stop());
  assert.equal((await manager.list('change')).records.length, 0);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const input = await request(root);
  await manager.start('change', input);
  const finished = await terminal(manager)(input.id);
  const unknown = await savedExecution(root);
  await put(join(root, finished.receipt), 'BROKEN RECEIPT MUST NOT BE READ BY INDEX');
  const reopened = reviewExecutions(root);
  t.after(() => reopened.stop());
  const index = await reopened.list('change');
  assert.equal(index.records.length, 2);
  assert.equal(index.records.find((r) => r.id === input.id).state, 'finished');
  assert.equal(index.records.find((r) => r.id === unknown.input.id).state, 'unknown');
  assert.ok(index.records.every((r) => r.observation === 'recorded'));
  assert.equal(index.receiptIntegrity, 'not-checked');
  assert.equal(index.applicability, 'not-checked');
  assert.equal(index.issues.length, 0);
  assert.equal((await reopened.list('other')).records.length, 0);
  await assert.rejects(reopened.list('../escape'));
  assert.equal(await readFile(join(root, 'effects.txt'), 'utf8'), 'run\n');
});

test('execution history reports malformed, foreign, symlinked and oversized entries within bounded discovery', async (t) => {
  const { symlink } = await import('node:fs/promises');
  const root = await make(),
    manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const good = await savedExecution(root),
    foreign = await savedExecution(root),
    bad = randomUUID(),
    huge = randomUUID(),
    link = randomUUID();
  foreign.taskId = 'other';
  await json(
    join(root, '.clinx/review-operations/change', foreign.input.id, 'request.json'),
    foreign,
  );
  await put(
    join(root, '.clinx/review-operations/change', bad, 'request.json'),
    '{PRIVATE_UNPARSEABLE_INPUT',
  );
  await put(
    join(root, '.clinx/review-operations/change', huge, 'request.json'),
    'x'.repeat(256 * 1024 + 1),
  );
  await symlink(
    join(root, '.clinx/review-operations/change', good.input.id),
    join(root, '.clinx/review-operations/change', link),
  );
  const index = await manager.list('change');
  assert.equal(index.records.length, 1);
  assert.equal(index.issues.length, 4);
  assert.doesNotMatch(JSON.stringify(index), /PRIVATE_UNPARSEABLE_INPUT/);
  for (let n = 0; n < 65; n++) {
    const id = randomUUID();
    await json(join(root, '.clinx/review-operations/change', id, 'request.json'), {
      ...good,
      input: { ...good.input, id },
    });
  }
  const limited = await manager.list('change');
  assert.equal(limited.inspected, 64);
  assert.equal(limited.truncated, true);
  await assert.rejects(access(join(root, 'effects.txt')));
});

test('execution history byte budget bounds valid large records without inferring missing operations', async (t) => {
  const root = await make(),
    manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const original = await savedExecution(root);
  for (let n = 0; n < 30; n++) {
    const id = randomUUID(),
      body = JSON.stringify({ ...original, input: { ...original.input, id } });
    await put(
      join(root, '.clinx/review-operations/change', id, 'request.json'),
      body + ' '.repeat(220 * 1024 - body.length),
    );
  }
  const index = await manager.list('change');
  assert.equal(index.truncated, true);
  assert.ok(index.inspected < 64);
  assert.ok(index.records.length > 0);
  assert.equal(index.issues.length, 0);
  await assert.rejects(access(join(root, 'effects.txt')));
});

test('execution history only reports live ownership for matching request metadata', async (t) => {
  const root = await make(long),
    manager = reviewExecutions(root),
    other = reviewExecutions(root);
  t.after(() => manager.stop());
  t.after(() => other.stop());
  const input = await request(root);
  await manager.start('change', input);
  assert.equal((await manager.list('change')).records[0].observation, 'live');
  assert.equal((await other.list('change')).records[0].state, 'unknown');
  const path = join(root, '.clinx/review-operations/change', input.id, 'request.json'),
    bytes = await readFile(path),
    changed = JSON.parse(bytes);
  changed.input.claim = 'different';
  await json(path, changed);
  assert.equal((await manager.list('change')).records[0].observation, 'recorded');
  assert.equal((await manager.list('change')).records[0].state, 'unknown');
  await put(path, bytes);
  await manager.cancel('change', input.id);
  await terminal(manager)(input.id);
});

test('execution history GET works without execution authority and is scoped/authenticated', async (t) => {
  const root = await make();
  const saved = await savedExecution(root);
  const server = await startReview(root, 'change');
  t.after(() => server.stop());
  assert.equal((await fetch(server.origin + '/api/executions')).status, 401);
  const result = await call(server, '/api/executions');
  assert.equal(result.status, 200);
  assert.equal(result.data.records[0].id, saved.input.id);
  assert.equal((await call(server, '/api/executions', 'POST', saved.input)).status, 403);
  await assert.rejects(access(join(root, 'effects.txt')));
});

test('history UI ignores late reads and hides old entries after a failed refresh', async () => {
  const ui = executionUiHarness(),
    requests = [];
  ui.context.fetch = (path, options) =>
    new Promise((resolve) => requests.push({ path, options, resolve }));
  const old = runInContext('loadHistory()', ui.context),
    latest = runInContext('loadHistory()', ui.context);
  const data = {
    records: [
      {
        id: '12345678-1234-4234-8234-123456789abc',
        createdAt: '2026-01-01',
        claim: 'local',
        state: 'unknown',
        observation: 'recorded',
        runId: 'run',
        scenario: null,
      },
    ],
    issues: [],
    inspected: 1,
    truncated: false,
  };
  requests[1].resolve({ ok: true, json: async () => data });
  await latest;
  assert.equal(ui.get('history-list').children.length, 1);
  assert.match(ui.text(ui.get('history-list')), /未知/);
  requests[0].resolve({ ok: true, json: async () => ({ ...data, records: [] }) });
  await old;
  assert.equal(ui.get('history-list').children.length, 1);
  const failure = runInContext('loadHistory()', ui.context);
  assert.equal(ui.get('history-list').children.length, 0);
  requests[2].resolve({ ok: false, json: async () => ({ error: 'Unavailable' }) });
  await failure;
  assert.equal(ui.get('history-list').children.length, 0);
  assert.match(ui.get('history-status').textContent, /旧列表/);
  assert.ok(requests.every((r) => !r.options.method));
});

test('same-page operation links inspect the selected ID and reject ambiguity without replacing existing intent', async () => {
  const ui = executionUiHarness('en'),
    requested = [];
  ui.context.fetch = async (path) => {
    requested.push(path);
    return { ok: true, json: async () => displayedOperation('unknown', null) };
  };
  const id = '12345678-1234-4234-8234-123456789abc';
  await runInContext(`followOperationLink(new URLSearchParams('operation=${id}'))`, ui.context);
  assert.deepEqual(requested, ['/tasks/change/api/executions/' + id]);
  assert.equal(ui.get('operation-id').value, id);
  assert.equal(runInContext('pending.id', ui.context), id);
  await runInContext(
    `followOperationLink(new URLSearchParams('operation=${id}&operation=other'))`,
    ui.context,
  );
  assert.equal(requested.length, 1);
  assert.equal(runInContext('pending.id', ui.context), id);
  assert.match(ui.get('message').textContent, /Invalid operation link/);
  runInContext('live=true', ui.context);
  await runInContext(`followOperationLink(new URLSearchParams('operation=${id}'))`, ui.context);
  assert.equal(requested.length, 1);
});

test('operation inspection carries failed-run diagnostic counts through restart without promoting passing reports', async (t) => {
  const root = await make((c) => {
      c.checks[0].command = [
        process.execPath,
        '-e',
        `process.stdout.write('<testsuite tests="1"><testcase name="looks passed"/></testsuite>');process.exit(7)`,
      ];
    }),
    manager = reviewExecutions(root),
    input = await request(root);
  t.after(() => manager.stop());
  await manager.start('change', input);
  const finished = await terminal(manager)(input.id);
  assert.equal(finished.checks[0].observation, 'fail');
  assert.deepEqual(finished.checks[0].summary, { total: 1, passed: 1, failed: 0, skipped: 0 });
  await manager.stop();
  const other = reviewExecutions(root);
  t.after(() => other.stop());
  const saved = await other.inspect('change', input.id);
  assert.equal(saved.checks[0].exitCode, 7);
  assert.equal(saved.checks[0].observation, 'fail');
  assert.deepEqual(saved.checks[0].summary, finished.checks[0].summary);
  assert.equal(saved.cancellable, false);
  assert.equal(saved.verdict, undefined);
  assert.equal((await readdir(join(root, '.clinx/runs'))).length, 1);
});

test('historical JUnit view preserves literal reasons and discards late results after operation change', async () => {
  const ui = executionUiHarness('en'),
    requests = [];
  ui.context.fetch = (url) => new Promise((resolve) => requests.push({ url, resolve }));
  ui.context.data = {
    path: 'receipt',
    receiptDigest: 'a'.repeat(64),
    checks: [{ id: 'unit' }],
    basis: { operation: 'original', operationDigest: 'b'.repeat(64) },
  };
  const read = () =>
    runInContext(
      'readOperationLog(data,0,0,{path:"stdout"},"junit",{},operationLogVersion)',
      ui.context,
    );
  const report = {
    summary: { total: 1, passed: 0, failed: 1, skipped: 0 },
    cases: [{ id: 'case', status: 'fail', detail: '<script>literal()</script>', truncated: false }],
    omittedFailed: 0,
    omittedSkipped: 0,
  };
  let reading = read();
  assert.match(requests[0].url, /junit=1/);
  assert.doesNotMatch(requests[0].url, /preview=/);
  requests[0].resolve({ ok: true, json: async () => report });
  await reading;
  assert.match(ui.get('operation-log-text').textContent, /<script>literal/);
  assert.match(ui.get('operation-log-status').textContent, /does not establish current acceptance/);
  reading = read();
  runInContext('clearOperationLogs()', ui.context);
  requests[1].resolve({ ok: true, json: async () => report });
  await reading;
  assert.equal(ui.get('operation-log-preview').hidden, true);
  assert.equal(ui.get('operation-log-text').textContent, '');
});

test('explicit history selection reveals its status while superseded reads cannot move focus', async () => {
  const ui = executionUiHarness(),
    requests = [];
  ui.context.fetch = (path) => new Promise((resolve) => requests.push({ path, resolve }));
  ui.get('history-panel').open = true;
  const old = runInContext("openHistory('old')", ui.context);
  const latest = runInContext("openHistory('latest')", ui.context);
  requests[1].resolve({ ok: false, json: async () => ({ error: 'Unavailable latest' }) });
  await latest;
  assert.equal(ui.get('history-panel').open, false);
  assert.equal(ui.get('operation-state').focusCount, 1);
  assert.equal(ui.get('operation-state').scrollCount, 1);
  assert.match(ui.get('operation-state').textContent, /状态未确认/);
  ui.get('history-panel').open = true;
  requests[0].resolve({ ok: false, json: async () => ({ error: 'Unavailable old' }) });
  await old;
  assert.equal(ui.get('history-panel').open, true);
  assert.equal(ui.get('operation-state').focusCount, 1);
  assert.equal(ui.get('operation-id').value, 'latest');
  assert.match(ui.get('message').textContent, /Unavailable latest/);
});

test('first check visit and explicit repeat prepare current plans without granting or performing execution', async () => {
  const root = await make(),
    ui = executionUiHarness('en');
  const preview = await previewBoundChecks(await openWorkspace(root), 'change');
  const requests = [];
  ui.context.fetch = async (path, options = {}) => {
    requests.push({ path, method: options.method || 'GET' });
    return {
      ok: true,
      json: async () =>
        path.endsWith('/api/agreement') ? { task: contract() } : { preview, allowChecks: true },
    };
  };
  await runInContext('load()', ui.context);
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/tasks/change/api/agreement', '/tasks/change/api/execution-plan?claim=local'],
  );
  assert.equal(ui.get('confirm').checked, false);
  assert.equal(ui.get('run').disabled, true);
  const original = ui.get('operation-id').value;
  await ui.get('new-operation').onclick();
  assert.notEqual(ui.get('operation-id').value, original);
  assert.equal(ui.get('run').disabled, true);
  assert.ok(requests.every((r) => r.method === 'GET'));
  await assert.rejects(access(join(root, 'effects.txt')));
});

test('an explicit scenario prepares its own plan instead of restoring another scene’s stored execution', async () => {
  const { root, task } = await scenarioFixture();
  const original = '12345678-1234-4234-8234-123456789abc';
  const key = 'clinx-review-operation:http://fixture:/tasks/change';
  const storedValue = JSON.stringify({
    id: original,
    pending: { id: original, claim: 'local', scenario: 'consumer' },
  });
  const ui = executionUiHarness('en', {
    hash: '#scenario=second',
    storage: new Map([[key, storedValue]]),
  });
  const preview = await previewBoundChecks(await openWorkspace(root), 'change', 'local', 'second');
  const requests = [];
  ui.context.fetch = async (path, options = {}) => {
    requests.push({ path, method: options.method || 'GET' });
    return {
      ok: true,
      json: async () =>
        path.endsWith('/api/agreement') ? { task } : { preview, allowChecks: true },
    };
  };
  await runInContext('load()', ui.context);
  assert.deepEqual(
    requests.map((request) => request.path),
    ['/tasks/change/api/agreement', '/tasks/change/api/execution-plan?claim=local&scenario=second'],
  );
  assert.equal(ui.get('scenario').value, 'second');
  assert.notEqual(ui.get('operation-id').value, original);
  assert.equal(runInContext('pending', ui.context), undefined);
  assert.equal(ui.get('operation').textContent, '');
  assert.equal(ui.get('run').disabled, true);
  assert.equal(ui.get('confirm').checked, false);
  assert.equal(
    ui.stored.get(key),
    storedValue,
    'Preparing a different scenario preserves the prior recovery record',
  );
  assert.ok(requests.every((request) => request.method === 'GET'));
});

test('an explicit operation displays its recorded scene and links directly to results without transferring a receipt path', async () => {
  const { task } = await scenarioFixture();
  const id = '12345678-1234-4234-8234-123456789abc';
  const ui = executionUiHarness('en', { hash: '#scenario=second&operation=' + id });
  const data = displayedOperation();
  data.request.input.scenario = 'consumer';
  const requests = [];
  ui.context.fetch = async (path, options = {}) => {
    requests.push({ path, method: options.method || 'GET' });
    return { ok: true, json: async () => (path.endsWith('/api/agreement') ? { task } : data) };
  };
  await runInContext('load()', ui.context);
  assert.deepEqual(
    requests.map((request) => request.path),
    ['/tasks/change/api/agreement', '/tasks/change/api/executions/' + id],
  );
  assert.equal(ui.get('scenario').value, 'consumer');
  assert.equal(ui.get('claim').value, 'local');
  assert.equal(ui.get('review-receipt').href, '/tasks/change/results#execution=' + id);
  assert.equal(ui.get('review-receipt').hidden, false);
  assert.equal(
    [...ui.stored.keys()].some((key) => key.startsWith('clinx-review-selection:')),
    false,
  );
  assert.match(executionHtml('en'), /<a id="review-receipt"[^>]*>/);
  assert.equal(ui.get('run').disabled, true);
  assert.ok(requests.every((request) => request.method === 'GET'));
});

test('ambiguous and missing scenario links never restore a prior operation or prepare the whole task as fallback', async () => {
  const original = '12345678-1234-4234-8234-123456789abc';
  const task = { ...contract(), scenarios: [consumer()] };
  for (const hash of ['#scenario=missing', '#scenario=', '#scenario=consumer&scenario=consumer']) {
    const ui = executionUiHarness('en', {
      hash,
      storage: new Map([
        ['clinx-review-operation:http://fixture:/tasks/change', JSON.stringify({ id: original })],
      ]),
    });
    const requests = [];
    ui.context.fetch = async (path) => {
      requests.push(path);
      return { ok: true, json: async () => ({ task }) };
    };
    await runInContext('load()', ui.context);
    assert.deepEqual(requests, ['/tasks/change/api/agreement']);
    assert.notEqual(ui.get('operation-id').value, original);
    assert.equal(ui.get('run').disabled, true);
    assert.equal(ui.get('claim').value, '');
    assert.equal(ui.get('plan-controls').hidden, true);
    assert.equal(ui.get('plan-empty').hidden, false);
    assert.equal(ui.get('prepare-plan').href, '/tasks/change/work#focus=verify');
    assert.match(ui.get('message').textContent, /Invalid or unavailable scenario link/);
  }
});

test('explicit recheck links retain their non-default claim and never restore an unrelated operation', async () => {
  const verification = {
    receipt: '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
    claim: 'local',
    digest: 'a'.repeat(64),
  };
  const ui = executionUiHarness('en', {
    hash: '#verification=' + encodeURIComponent(JSON.stringify(verification)),
    storage: new Map([
      [
        'clinx-review-operation:http://fixture:/tasks/change',
        JSON.stringify({ id: randomUUID(), pending: undefined }),
      ],
    ]),
  });
  const root = await make(),
    task = { ...contract(), defaultClaim: 'other', claims: ['other', 'local'] };
  const preview = await previewBoundChecks(await openWorkspace(root), 'change', 'local'),
    requests = [];
  ui.context.fetch = async (path, options = {}) => {
    requests.push({ path, options });
    return {
      ok: true,
      json: async () =>
        path.endsWith('/api/agreement')
          ? { task }
          : {
              preview: {
                ...preview,
                verification: { selection: verification, recorded: { checks: [] } },
              },
              allowChecks: true,
            },
    };
  };
  await runInContext('load()', ui.context);
  assert.equal(ui.get('claim').value, 'local');
  assert.equal(ui.get('claim').disabled, true);
  assert.equal(ui.get('scope-options').hidden, true);
  assert.equal(requests.length, 2);
  assert.match(requests[1].path, /verification=/);
  assert.match(requests[1].path, /claim=local/);
  assert.equal(ui.get('confirm').checked, false);
  assert.equal(ui.get('run').disabled, true);
  assert.equal(
    requests.every((r) => !r.options.method),
    true,
  );
  ui.get('recheck-detach').onclick();
  assert.equal(ui.get('scope-options').hidden, false);
  assert.equal(ui.get('scope-options').open, true);
  assert.equal(ui.get('claim').disabled, false);
  assert.equal(ui.get('run').disabled, true);
  assert.equal(requests.length, 2, 'detaching does not silently load or run another plan');
});

test('malformed or mixed recheck links cannot prepare a default plan', async () => {
  const selection = JSON.stringify({
    receipt: '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
    claim: 'local',
    digest: 'a'.repeat(64),
  });
  for (const hash of [
    '#verification=invalid',
    '#verification=' + encodeURIComponent(selection) + '&claim=local',
    '#claim=local&claim=other',
    '#verification=' + encodeURIComponent(selection) + '&operation=' + randomUUID(),
  ]) {
    const ui = executionUiHarness('en', { hash }),
      requests = [];
    ui.context.fetch = async (path) => {
      requests.push(path);
      return { ok: true, json: async () => ({ task: contract() }) };
    };
    await runInContext('load()', ui.context);
    assert.deepEqual(requests, ['/tasks/change/api/agreement']);
    assert.equal(ui.get('run').disabled, true);
    assert.match(ui.get('message').textContent, /invalid|Invalid/);
  }
});
