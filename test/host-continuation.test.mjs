import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, readdir, readFile, rm, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fixture, config, put, json, cli, root as checkout } from './helpers.mjs';
import {
  prepareHostContinuation,
  continueInHost,
  inspectHostContinuation,
} from '../dist/host-continuation.js';
import { startReview } from '../dist/review.js';
import { addFeedback, listFeedback, updateFeedback } from '../dist/feedback.js';
const session = '12345678-1234-4234-8234-123456789abc';
const options = (host = 'codex') => ({ host, session });

test('terminal preparation carries selected feedback through installed-style argv and refuses changed history before native launch', async () => {
  const root = await fixture();
  await nativeFixture(root, 'codex');
  await addFeedback(root, 'change', {
    id: 'selected-problem',
    title: 'Original mismatch',
    reportedAt: '2026-01-01T00:00:00Z',
    reporter: 'Fixture',
    target: { identity: 'Local consumer', revision: 'one' },
    expected: 'Expected behavior',
    actual: 'Observed mismatch',
    steps: ['Observe local result'],
    references: [],
  });
  const plan = await prepareHostContinuation(root, 'change', {
    ...options(),
    feedback: 'selected-problem',
  });
  assert.equal(plan.input.feedback, 'selected-problem');
  assert.equal(plan.argv[plan.argv.indexOf('--feedback') + 1], 'selected-problem');
  assert.equal(
    cli(
      root,
      'task',
      'continue',
      'change',
      '--host',
      'codex',
      '--session',
      session,
      '--feedback',
      'selected-problem',
    ).out.input.feedback,
    'selected-problem',
  );
  await updateFeedback(root, 'change', 'selected-problem', {
    expectedSequence: 1,
    state: 'investigating',
    actor: 'Fixture',
    summary: 'Additional information',
    next: 'Inspect changed facts',
    references: [],
  });
  const stale = run(root, plan.input);
  assert.equal(stale.status, 9);
  assert.match(stale.stderr, /changed since inspection/);
  assert.ok(!(await readdir(root)).includes('native-calls.jsonl'));
  const fresh = await prepareHostContinuation(root, 'change', {
    ...options(),
    feedback: 'selected-problem',
  });
  const resumed = run(root, fresh.input);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(
    await readFile(
      join(root, '.clinx/host-operations/change', fresh.input.id, 'continuation.md'),
      'utf8',
    ),
    /Additional information/,
  );
});
async function nativeFixture(root, host, code = 0) {
  const file = join(root, 'native-bin', host);
  await put(
    file,
    `#!${process.execPath}\nimport('node:fs').then(fs=>{fs.appendFileSync(${JSON.stringify(join(root, 'native-calls.jsonl'))}, JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),tty:!!process.stdin.isTTY})+'\\n');process.exit(${code})});\n`,
  );
  await chmod(file, 0o700);
}
function run(root, input, { path = join(root, 'native-bin'), tty = true } = {}) {
  const source = `import {continueInHost} from ${JSON.stringify(new URL('../dist/host-continuation.js', import.meta.url).href)};
    ${tty ? "Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});" : ''}
    try {console.log(JSON.stringify(await continueInHost(${JSON.stringify(root)},'change',${JSON.stringify(input)})))} catch(e){console.error(e.message);process.exitCode=9}`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PATH: path },
  });
}
test('native continuation previews exact selectors and quoted commands without state or host execution', async () => {
  const root = await fixture();
  for (const host of ['codex', 'claude']) {
    const plan = await prepareHostContinuation(root, 'change', options(host));
    assert.equal(plan.cwd, await realpath(root));
    assert.deepEqual(plan.native.args.slice(0, 2), [
      host === 'codex' ? 'resume' : '--resume',
      session,
    ]);
    assert.ok(
      !plan.native.args.some((arg) => /bypass|permission|model|--last|--continue/.test(arg)),
    );
    assert.equal(plan.argv.at(-1), '--run');
    assert.equal(plan.argv[0], process.execPath);
    assert.equal(plan.argv[1], join(checkout, 'bin/clinx.mjs'));
    assert.match(plan.shell, /'--digest' '[a-f0-9]{64}'/);
    assert.match(plan.native.args.at(-1), /continuation.md/);
    assert.ok(!plan.native.args.at(-1).includes('Observe expected behavior'));
  }
  assert.ok(!(await readdir(root)).includes('.clinx'));
  for (const value of [
    { host: 'shell', session },
    { host: 'codex', session: '--last' },
    { ...options(), id: '../escape' },
  ])
    await assert.rejects(prepareHostContinuation(root, 'change', value));
  const preview = cli(root, 'task', 'continue', 'change', '--host', 'claude', '--session', session);
  assert.equal(preview.status, 0);
  assert.equal(preview.out.input.host, 'claude');
});
test('native continuation rejects input drift and noninteractive launch before reservation', async () => {
  const root = await fixture(),
    plan = await prepareHostContinuation(root, 'change', options());
  let attempt = run(root, plan.input, { tty: false });
  assert.equal(attempt.status, 9);
  assert.match(attempt.stderr, /interactive terminal/);
  await put(join(root, 'src/input.txt'), 'changed');
  attempt = run(root, plan.input);
  assert.equal(attempt.status, 9);
  assert.match(attempt.stderr, /changed since inspection/);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  assert.equal(
    cli(root, 'task', 'continue', 'change', '--host', 'codex', '--session', session, '--run')
      .status,
    3,
  );
});
test('both native adapters retain original cwd, nonzero exit and exact-once local operation identity', async () => {
  for (const host of ['codex', 'claude']) {
    const root = await fixture();
    await nativeFixture(root, host, host === 'codex' ? 0 : 7);
    const plan = await prepareHostContinuation(root, 'change', options(host));
    const launched = run(root, plan.input);
    assert.equal(launched.status, 0, launched.stderr);
    const result = JSON.parse(launched.stdout);
    assert.equal(result.state, 'exited');
    assert.equal(result.result.exitCode, host === 'codex' ? 0 : 7);
    assert.equal(result.continuationIssue, null);
    const call = JSON.parse((await readFile(join(root, 'native-calls.jsonl'), 'utf8')).trim());
    assert.equal(call.cwd, await realpath(root));
    assert.deepEqual(call.args, plan.native.args);
    await put(join(root, 'src/input.txt'), 'changed after execution');
    const retry = await continueInHost(root, 'change', plan.input);
    assert.equal(retry.alreadyRecorded, true);
    assert.equal(
      (await readFile(join(root, 'native-calls.jsonl'), 'utf8')).trim().split('\n').length,
      1,
    );
    await assert.rejects(
      continueInHost(root, 'change', { ...plan.input, session: randomUUID() }),
      /different input/,
    );
    await rm(join(root, 'clinx.config.json'));
    assert.equal((await inspectHostContinuation(root, 'change', plan.input.id)).state, 'exited');
    assert.equal(
      cli(root, 'task', 'host-operation', 'change', '--record', plan.input.id).status,
      0,
    );
  }
});
test('missing executable, interrupted reservation, changed archives and foreign results are never replayed', async () => {
  const root = await fixture(),
    plan = await prepareHostContinuation(root, 'change', options());
  const launched = run(root, plan.input, { path: '/nonexistent-clinx-test-bin' });
  assert.equal(launched.status, 0, launched.stderr);
  const result = JSON.parse(launched.stdout);
  assert.equal(result.state, 'not-started');
  assert.match(result.result.error, /ENOENT/);
  const directory = join(root, '.clinx/host-operations/change', plan.input.id);
  await rm(join(directory, 'result.json'));
  assert.equal((await continueInHost(root, 'change', plan.input)).state, 'unknown');
  await put(join(directory, 'continuation.md'), 'changed');
  assert.match(
    (await inspectHostContinuation(root, 'change', plan.input.id)).continuationIssue,
    /changed/,
  );
  await json(join(directory, 'result.json'), { ...result.result, requestDigest: '0'.repeat(64) });
  await assert.rejects(continueInHost(root, 'change', plan.input), /digest mismatch/);
  await rm(join(directory, 'result.json'));
  await symlink(join(root, 'src/input.txt'), join(directory, 'result.json'));
  await assert.rejects(inspectHostContinuation(root, 'change', plan.input.id), /Symlink/);
});
test('host continuation API is authenticated and read-only, preserving task scope and stale rejection', async () => {
  const root = await fixture(),
    server = await startReview(root, 'change');
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  try {
    const path = '/api/host-continuation?host=codex&session=' + session;
    assert.equal((await fetch(server.origin + path)).status, 401);
    const response = await fetch(server.origin + path, { headers });
    assert.equal(response.status, 200);
    const plan = await response.json();
    assert.equal(plan.input.session, session);
    assert.equal((await fetch(server.origin + path + '&host=claude', { headers })).status, 400);
    assert.equal((await fetch(server.origin + '/tasks/other' + path, { headers })).status, 404);
    assert.equal(
      (
        await fetch(server.origin + path, {
          method: 'POST',
          headers: { ...headers, Origin: server.origin },
        })
      ).status,
      403,
    );
    await put(join(root, 'src/input.txt'), 'changed');
    assert.equal(
      (await fetch(server.origin + path + '&digest=' + plan.input.expectedDigest, { headers }))
        .status,
      409,
    );
    assert.ok(!(await readdir(root)).includes('.clinx'));
  } finally {
    await server.stop();
  }
});

test('concurrent submissions reserve once and signal exits remain process observations', async () => {
  const root = await fixture(),
    plan = await prepareHostContinuation(root, 'change', options());
  const executable = join(root, 'native-bin/codex');
  await put(
    executable,
    `#!${process.execPath}\nimport('node:fs').then(fs=>{fs.appendFileSync(${JSON.stringify(join(root, 'calls'))},'called\\n');setTimeout(()=>process.kill(process.pid,'SIGTERM'),150)});\n`,
  );
  await chmod(executable, 0o700);
  const source = `import {continueInHost} from ${JSON.stringify(new URL('../dist/host-continuation.js', import.meta.url).href)};
    Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});
    console.log(JSON.stringify(await continueInHost(${JSON.stringify(root)},'change',${JSON.stringify(plan.input)})));`;
  const attempt = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
        env: { ...process.env, PATH: join(root, 'native-bin') },
      });
      let stdout = '',
        stderr = '';
      child.stdout.on('data', (x) => (stdout += x));
      child.stderr.on('data', (x) => (stderr += x));
      child.on('error', reject);
      child.on('close', (code) => {
        try {
          assert.equal(code, 0, stderr);
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(e);
        }
      });
    });
  const results = await Promise.all([attempt(), attempt()]);
  assert.equal(results.filter((x) => !x.alreadyRecorded).length, 1);
  assert.equal(await readFile(join(root, 'calls'), 'utf8'), 'called\n');
  const saved = await inspectHostContinuation(root, 'change', plan.input.id);
  assert.equal(saved.state, 'exited');
  assert.equal(saved.result.exitCode, null);
  assert.equal(saved.result.signal, 'SIGTERM');
  assert.equal((await continueInHost(root, 'change', plan.input)).alreadyRecorded, true);
});

test('native continuation launches from the selected declared source while retaining the workspace archive', async () => {
  for (const host of ['codex', 'claude']) {
    const root = await fixture(),
      cfg = config();
    cfg.sources.push({ id: 'service', path: 'service', inputs: ['src'] });
    await put(join(root, 'service/src/input.txt'), 'service');
    await json(join(root, 'clinx.config.json'), cfg);
    await nativeFixture(root, host);
    const plan = await prepareHostContinuation(root, 'change', {
      ...options(host),
      source: 'service',
    });
    const launched = run(root, plan.input);
    assert.equal(launched.status, 0, launched.stderr);
    const saved = JSON.parse(launched.stdout),
      call = JSON.parse((await readFile(join(root, 'native-calls.jsonl'), 'utf8')).trim());
    assert.equal(call.cwd, join(await realpath(root), 'service'));
    assert.equal(saved.request.cwd, call.cwd);
    assert.equal(saved.request.input.source, 'service');
    assert.ok(
      call.args.at(-1).includes(join(await realpath(root), '.clinx/host-operations/change')),
    );
    assert.equal(saved.continuationIssue, null);
  }
});

test('terminal scenario selection survives preview, CLI argv and archive; changed steps prevent a launch', async () => {
  const root = await fixture(),
    task = JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'));
  task.scenarios = [
    {
      id: 'consumer-path',
      title: 'Original consumer path',
      surfaces: ['web'],
      entry: 'Original entry',
      preconditions: [],
      steps: ['Original step'],
      expected: ['Original expected result'],
      recovery: 'Stop owned session',
      obligations: ['behavior'],
    },
  ];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await nativeFixture(root, 'codex');
  let plan = await prepareHostContinuation(root, 'change', {
    ...options(),
    scenario: 'consumer-path',
  });
  assert.equal(plan.input.scenario, 'consumer-path');
  assert.ok(plan.argv.includes('--scenario'));
  assert.ok(plan.argv.includes('consumer-path'));
  const cliPlan = cli(
    root,
    'task',
    'continue',
    'change',
    '--host',
    'codex',
    '--session',
    session,
    '--scenario',
    'consumer-path',
  );
  assert.equal(cliPlan.status, 0);
  assert.equal(cliPlan.out.input.scenario, 'consumer-path');
  task.scenarios[0].steps = ['Revised step'];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const stale = run(root, plan.input);
  assert.equal(stale.status, 9);
  assert.match(stale.stderr, /changed since inspection/);
  assert.ok(!(await readdir(root)).includes('native-calls.jsonl'));
  plan = await prepareHostContinuation(root, 'change', { ...options(), scenario: 'consumer-path' });
  const result = run(root, plan.input);
  assert.equal(result.status, 0, result.stderr);
  const recorded = await inspectHostContinuation(root, 'change', plan.input.id);
  assert.equal(recorded.request.input.scenario, 'consumer-path');
  const archived = await readFile(
    join(root, '.clinx/host-operations/change', plan.input.id, 'continuation.md'),
    'utf8',
  );
  assert.match(archived, /Revised step/);
  assert.match(archived, /selectedScenario/);
});

for (const mutation of ['append', 'raw-format'])
  test(`terminal feedback ${mutation} changes after preparation refuse native launch`, async (t) => {
    const root = await fixture();
    t.after(() => rm(root, { recursive: true, force: true }));
    await nativeFixture(root, 'codex');
    const saved = await addFeedback(root, 'change', {
      id: 'versioned-problem',
      title: 'Restored filter differs',
      reportedAt: '2026-01-01T00:00:00Z',
      reporter: 'Original fixture reviewer',
      target: { identity: 'Local result', revision: 'one' },
      expected: 'Saved filter is restored',
      actual: 'Default filter is used',
      steps: ['Save', 'Reopen'],
      references: [],
    });
    const history = await listFeedback(root, 'change', 'versioned-problem');
    const selection = { sequence: 1, digest: history.latestEventSha256 };
    const plan = await prepareHostContinuation(root, 'change', {
      ...options(),
      feedback: 'versioned-problem',
      feedbackSelection: selection,
    });
    if (mutation === 'append')
      await updateFeedback(root, 'change', 'versioned-problem', {
        expectedSequence: 1,
        state: 'investigating',
        actor: 'Original fixture maintainer',
        summary: 'Additional observation changes the next action',
        next: 'Inspect reload',
        references: [],
      });
    else {
      const path = join(root, saved.path);
      await put(path, JSON.stringify(JSON.parse(await readFile(path, 'utf8'))) + '\n');
    }
    const refused = run(root, plan.input);
    assert.equal(refused.status, 9);
    assert.match(refused.stderr, /feedback changed since inspection/);
    assert.ok(!(await readdir(root)).includes('native-calls.jsonl'));
    const current = await listFeedback(root, 'change', 'versioned-problem');
    const freshSelection = { sequence: current.latest.sequence, digest: current.latestEventSha256 };
    const fresh = await prepareHostContinuation(root, 'change', {
      ...options(),
      feedback: 'versioned-problem',
      feedbackSelection: freshSelection,
    });
    const launched = run(root, fresh.input);
    assert.equal(launched.status, 0, launched.stderr);
    const requestPath = join(root, '.clinx/host-operations/change', fresh.input.id, 'request.json');
    const requestBytes = await readFile(requestPath);
    const record = await inspectHostContinuation(root, 'change', fresh.input.id);
    assert.deepEqual(record.request.input.feedbackSelection, freshSelection);
    assert.equal(run(root, fresh.input).status, 0);
    assert.equal(
      (await readFile(join(root, 'native-calls.jsonl'), 'utf8')).trim().split('\n').length,
      1,
    );
    assert.deepEqual(await readFile(requestPath), requestBytes);
  });

test('terminal launch consent binds host, session, operation and declared source, not just handoff digest', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await nativeFixture(root, 'claude');
  await nativeFixture(root, 'codex');
  const plan = await prepareHostContinuation(root, 'change', options('claude'));
  assert.match(plan.input.launchDigest, /^[a-f0-9]{64}$/);
  assert.equal(plan.argv[plan.argv.indexOf('--launch-digest') + 1], plan.input.launchDigest);
  for (const changed of [
    { host: 'codex' },
    { session: randomUUID() },
    { id: randomUUID() },
    { launchDigest: undefined },
  ]) {
    const refused = run(root, { ...plan.input, ...changed });
    assert.equal(refused.status, 9, refused.stderr);
    assert.match(refused.stderr, /launch selection or resource context changed/);
  }
  assert.ok(!(await readdir(root)).includes('native-calls.jsonl'));
  const launched = run(root, plan.input);
  assert.equal(launched.status, 0, launched.stderr);
  assert.equal(JSON.parse(launched.stdout).state, 'exited');
});

test('terminal Claude handoff retains adopted exact method and refuses new launch after withdrawal', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createProductResource, readProductResourceDetail, updateProductResource } =
    await import('../dist/product-catalog.js');
  const { captureProductResource } = await import('../dist/product-resource-adapters.js');
  const { previewMaterialAdoption, decideProductMaterial } =
    await import('../dist/product-materials.js');
  const resource = (
    await createProductResource(root, {
      requestId: randomUUID(),
      resource: {
        type: 'skill',
        name: 'Boundary method',
        description: 'Review exact boundary.',
        skillName: 'boundary-method',
        content: 'Original method.',
        defaultUse: 'method',
      },
    })
  ).resource;
  const detail = await readProductResourceDetail(root, resource.id);
  const saved = await captureProductResource(root, {
    id: randomUUID(),
    taskId: 'change',
    resourceId: resource.id,
    expectedRevision: 1,
    expectedDigest: detail.digest,
  });
  const adoption = await previewMaterialAdoption(root, 'change', saved.id, { useAs: 'method' });
  await decideProductMaterial(root, {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: saved.id,
    decision: 'adopt',
    useAs: 'method',
    reason: 'Use reviewed original method.',
    expectedPreviewDigest: adoption.previewDigest,
  });
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'Current version must not replace v1.' },
  });
  await nativeFixture(root, 'claude');
  const plan = await prepareHostContinuation(root, 'change', options('claude'));
  assert.equal(plan.resources.members.length, 1);
  assert.equal(plan.resources.members[0].revision, 1);
  assert.equal(plan.resources.members[0].contentDigest, saved.contentDigest);
  const launched = run(root, plan.input);
  assert.equal(launched.status, 0, launched.stderr);
  const markdown = await readFile(
    join(root, '.clinx/host-operations/change', plan.input.id, 'continuation.md'),
    'utf8',
  );
  assert.match(markdown, /Methods are text, not native Skill invocations/);
  assert.ok(markdown.includes(saved.contentDigest));
  assert.ok(!markdown.includes('Current version must not replace v1.'));
  const next = await prepareHostContinuation(root, 'change', options('claude'));
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { status: 'archived' },
  });
  await assert.rejects(prepareHostContinuation(root, 'change', options('claude')), /archived/);
  const refused = run(root, next.input);
  assert.equal(refused.status, 9);
  assert.match(refused.stderr, /archived|changed/);
  assert.equal(
    (await readFile(join(root, 'native-calls.jsonl'), 'utf8')).trim().split('\n').length,
    1,
  );
});
