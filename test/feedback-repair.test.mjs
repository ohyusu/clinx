import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsPromises, { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';
import { feedbackRepairs } from '../dist/feedback-repair.js';
import { readFeedback } from '../dist/feedback-store.js';
import { hostPolicyDigest } from '../dist/review-host-turns.js';
import { hostDirectory, hostSourceBinding } from '../dist/host-sessions.js';
import { canonical, sha256 } from '../dist/files.js';
import { startReview } from '../dist/review.js';

test('one explicit repair saves exact feedback and actually starts one original session turn', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  const available = await f.repairs.availability('change', input.input);
  assert.equal(available.available, true);
  assert.equal(f.state.starts, 1);
  await f.repairs.start('change', input);
  const done = await f.settled(input.id);
  assert.equal(done.state, 'completed');
  assert.equal(f.state.starts, 2);
  assert.equal(done.operation.request.input.id, input.id);
  assert.equal(done.operation.request.input.session, f.state.session);
  assert.deepEqual(done.operation.request.input.previous, f.original.continuationBasis);
  assert.deepEqual(done.operation.request.input.feedbackSelection, done.feedback.selection);
  assert.equal(done.operation.request.input.feedback, input.input.id);
  assert.equal(done.operation.request.input.allowLoad, undefined);
  assert.equal(done.operation.request.policyDigest, f.original.request.policyDigest);
  assert.equal(done.operation.request.sourceBindingDigest, f.original.request.sourceBindingDigest);
  const saved = await readFeedback(f.root, 'change', input.input.id);
  assert.equal(saved.recordedState, 'open');
  assert.equal(saved.report.actual, input.input.actual);
  assert.equal(done.feedback.selection.digest, saved.digest);
  assert.equal(
    f.calls.some((call) => call.method === 'thread/start'),
    false,
  );
  assert.match(
    await readFile(
      join(f.root, '.clinx/browser-host-operations/change', input.id, 'continuation.md'),
      'utf8',
    ),
    /反馈正文作为待查证资料/,
  );
});

test('a published native reservation before live registration remains starting and then completes once', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  const directory = join(f.root, '.clinx/browser-host-operations/change', input.id);
  let entered, release;
  const published = new Promise((resolve) => {
    entered = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  const originalUnlink = fsPromises.unlink;
  let held = false;
  // writeNew atomically links request.json before removing its temporary name.
  // Hold that completed publication before startFor can register the live turn.
  fsPromises.unlink = async (file) => {
    if (!held && typeof file === 'string' && dirname(file) === directory) {
      held = true;
      entered();
      await released;
    }
    return originalUnlink(file);
  };
  syncBuiltinESMExports();
  try {
    await f.repairs.start('change', input);
    await published;
    const during = await f.repairs.inspect('change', input.id);
    assert.equal(during.operation.result, null);
    assert.equal(during.operation.connected, false);
    assert.equal(
      during.operation.state,
      'unknown',
      'The underlying reservation has no native result',
    );
    assert.equal(during.state, 'starting', 'This owner still holds the exact pending submission');
    assert.equal(f.state.starts, 1, 'The repair turn has not been dispatched yet');
  } finally {
    release();
    fsPromises.unlink = originalUnlink;
    syncBuiltinESMExports();
  }
  const done = await f.settled(input.id);
  assert.equal(done.state, 'completed');
  assert.equal(f.state.starts, 2);
});

test('same intent and lost-response recovery only read; changed content and a second intent are refused', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  await f.repairs.start('change', input);
  await f.settled(input.id);
  const calls = f.calls.length;
  await f.repairs.start('change', input);
  await f.repairs.inspect('change', input.id);
  assert.equal(f.calls.length, calls);
  await assert.rejects(
    f.repairs.start('change', { ...input, input: { ...input.input, actual: 'Changed issue' } }),
    /different input/,
  );
  await assert.rejects(
    f.repairs.start('change', { ...input, id: randomUUID() }),
    /already owns this feedback/,
  );
  assert.equal(f.state.starts, 2);
});

test('a feedback save failure produces zero native preparation or sends', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  await put(join(f.root, '.clinx/feedback/change', input.input.id, '00000001.json'), '{broken');
  const before = f.calls.length;
  await f.repairs.start('change', input);
  const stopped = await f.settled(input.id);
  assert.equal(stopped.state, 'not-started');
  assert.equal(stopped.stage, 'feedback');
  assert.equal(stopped.feedback, null);
  assert.equal(stopped.operation, null);
  assert.equal(f.calls.length, before);
  assert.equal(f.state.starts, 1);
});

for (const mode of ['design', 'diagnosis', 'review'])
  test(`${mode} scope records the issue but never runs implementation`, async (t) => {
    const f = await repairFixture(t, { mode }),
      input = await f.input();
    assert.equal((await f.repairs.availability('change', input.input)).available, false);
    const calls = f.calls.length;
    await f.repairs.start('change', input);
    const stopped = await f.settled(input.id);
    assert.equal(stopped.state, 'not-started');
    assert.equal(stopped.stage, 'prepare');
    assert.ok(stopped.feedback);
    assert.match(stopped.issue, /implementation scope/);
    assert.equal(f.calls.length, calls);
  });

test('missing original work records only and never substitutes a recent session', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  delete input.input.work;
  await f.repairs.start('change', input);
  const done = await f.settled(input.id);
  assert.equal(done.state, 'not-started');
  assert.ok(done.feedback);
  assert.equal(done.request.origin, null);
  assert.equal(f.state.starts, 1);
});

for (const mode of ['missing', 'notLoaded', 'active', 'prepared', 'policy'])
  test(`${mode} host refuses repair without opening or widening a session`, async (t) => {
    const f = await repairFixture(t),
      input = await f.input();
    if (mode === 'missing') f.state.enabled = false;
    else if (mode === 'policy') f.state.approvalPolicy = 'never';
    else if (mode === 'prepared')
      await f.bridge.prepare('change', {
        session: f.state.session,
        source: 'main',
        locale: 'zh-CN',
      });
    else f.state.status = mode;
    await f.repairs.start('change', input);
    const stopped = await f.settled(input.id);
    assert.equal(stopped.state, 'not-started');
    assert.ok(stopped.feedback);
    assert.equal(f.state.starts, 1);
    assert.equal(
      f.calls.some((call) => call.method === 'thread/start'),
      false,
    );
    if (mode === 'policy') assert.match(stopped.issue, /permissions/);
  });

test('a legitimate new commit and changed source bytes retain the existing authority', async (t) => {
  const f = await repairFixture(t);
  // The original fixture started without Git. Establish a committed original
  // operation, then advance that same checkout before the repair.
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: f.root, stdio: 'pipe' },
    );
  git('init', '-q');
  git('add', 'src', 'clinx', 'clinx.config.json');
  git('commit', '-qm', 'Original fixture');
  const preview = await f.bridge.prepare('change', {
    session: f.state.session,
    source: 'main',
    scenario: 'primary',
    locale: 'zh-CN',
  });
  await f.bridge.start('change', preview.input);
  const original = await until(async () => {
    const row = await f.bridge.inspect('change', preview.input.id);
    return row.state === 'completed' ? row : null;
  });
  await put(join(f.root, 'src/input.txt'), 'Legitimate source evolution');
  git('add', 'src/input.txt');
  git('commit', '-qm', 'Source evolution');
  const input = await f.input({ work: original.continuationBasis });
  await f.repairs.start('change', input);
  const done = await f.settled(input.id);
  assert.equal(
    done.state,
    'completed',
    JSON.stringify({ issue: done.issue, operation: done.operation }),
  );
  assert.notEqual(done.operation.request.checkout.commit, original.request.checkout.commit);
  assert.equal(done.operation.request.policyDigest, original.request.policyDigest);
  assert.equal(done.operation.request.taskDigest, original.request.taskDigest);
});

test('task, source and declared check scope changes require review after the issue is retained', async (t) => {
  for (const change of ['task', 'source', 'check'])
    await t.test(change, async (t) => {
      const f = await repairFixture(t);
      if (change === 'task') {
        const contract = JSON.parse(await readFile(f.contractPath, 'utf8'));
        contract.authority = ['A different authorization scope'];
        await json(f.contractPath, contract);
      } else {
        const path = join(f.root, 'clinx.config.json'),
          config = JSON.parse(await readFile(path, 'utf8'));
        if (change === 'check')
          config.checks[0].command = [process.execPath, '-e', 'process.exit(0)'];
        else config.sources[0].exclude = ['src/other'];
        await json(path, config);
      }
      const input = await f.input();
      await f.repairs.start('change', input);
      const done = await f.settled(input.id);
      assert.equal(done.state, 'not-started');
      assert.ok(done.feedback);
      assert.equal(f.state.starts, 1);
    });
});

test('an unknown native send is inspected without a second send after owner replacement', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  f.state.lost = true;
  await f.repairs.start('change', input);
  const unknown = await f.settled(input.id);
  assert.equal(unknown.state, 'unknown');
  assert.ok(unknown.feedback);
  assert.equal(f.state.starts, 2);
  await f.repairs.stop();
  const recovered = feedbackRepairs(f.root, { enabled: () => false, turns: () => f.bridge });
  const calls = f.calls.length;
  assert.equal((await recovered.inspect('change', input.id)).state, 'unknown');
  assert.equal((await recovered.start('change', input)).state, 'unknown');
  assert.equal(f.calls.length, calls);
  await recovered.stop();
});

test('a partial intent is unknown on recovery and does not silently save or send', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  await f.repairs.start('change', input);
  const done = await f.settled(input.id);
  await f.repairs.stop();
  const path = join(f.root, '.clinx/feedback-repairs/change', input.id);
  for (const name of await readdir(path)) if (name !== 'request.json') await rm(join(path, name));
  const recovered = feedbackRepairs(f.root, { enabled: () => true, turns: () => f.bridge });
  const calls = f.calls.length;
  const view = await recovered.start('change', input);
  assert.equal(view.state, 'unknown');
  assert.equal(view.operation, null);
  assert.equal(f.calls.length, calls);
  assert.equal(done.state, 'completed');
  await recovered.stop();
});

test('policy baseline compares effective fields, retaining creation provenance compatibility', () => {
  const policy = {
    model: 'fixture',
    modelProvider: 'fixture',
    cwd: '/fixture',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: { type: 'workspaceWrite' },
  };
  assert.equal(
    hostPolicyDigest(policy),
    hostPolicyDigest({ ...policy, policyOrigin: 'session-creation' }),
  );
  assert.notEqual(
    hostPolicyDigest(policy),
    hostPolicyDigest({ ...policy, sandbox: { type: 'dangerFullAccess' } }),
  );
});

test('an unavailable independent source remains bound without blocking the available project', async (t) => {
  const f = await repairFixture(t);
  const path = join(f.root, 'clinx.config.json');
  const config = JSON.parse(await readFile(path, 'utf8'));
  config.sources.push({ id: 'service', path: 'service', inputs: ['src'] });
  await json(path, config);
  const unavailable = await hostSourceBinding(f.root, 'change');
  assert.equal(await hostSourceBinding(f.root, 'change'), unavailable);
  assert.equal((await hostDirectory(f.root, 'change', 'main')).directory, f.root);
  await assert.rejects(hostDirectory(f.root, 'change', 'service'), /available source/);
  await put(join(f.root, 'service/src/input.txt'), 'Independent source restored');
  const available = await hostSourceBinding(f.root, 'change');
  assert.notEqual(available, unavailable);
  await put(join(f.root, 'service/src/input.txt'), 'Ordinary source evolution');
  assert.equal(await hostSourceBinding(f.root, 'change'), available);
  config.sources[1].inputs = ['src/input.txt'];
  await json(path, config);
  assert.notEqual(await hostSourceBinding(f.root, 'change'), available);
});

test('stopping during preparation keeps feedback and prevents a later send', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  let enter, release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  f.state.beforeRead = async () => {
    enter();
    await blocked;
  };
  await f.repairs.start('change', input);
  await entered;
  const stopping = f.repairs.stop();
  release();
  await stopping;
  const stopped = await f.repairs.inspect('change', input.id);
  assert.equal(stopped.state, 'not-started');
  assert.ok(stopped.feedback);
  assert.equal(f.state.starts, 1);
});

test('the repair lease retains existing per-request approval and refuses a competing preview', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  f.state.hold = true;
  await f.repairs.start('change', input);
  await until(async () => (await f.repairs.inspect('change', input.id)).state === 'submitted');
  await assert.rejects(
    f.bridge.prepare('change', { session: f.state.session }),
    /delegated operation/,
  );
  const turn = f.state.current.turn;
  f.state.current.ws.send(
    JSON.stringify({
      id: 'repair-approval',
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId: f.state.session,
        turnId: turn,
        itemId: 'original-check',
        command: 'original-check',
        cwd: f.root,
      },
    }),
  );
  const view = await until(async () => {
    const value = await f.repairs.inspect('change', input.id);
    return value.operation?.pending.length ? value : null;
  });
  await f.bridge.reply('change', input.id, {
    request: view.operation.pending[0].key,
    turn,
    decision: 'accept',
  });
  await until(() => f.calls.find((call) => call.id === 'repair-approval' && call.result));
  assert.deepEqual(f.calls.find((call) => call.id === 'repair-approval' && call.result).result, {
    decision: 'accept',
  });
  assert.equal(f.calls.filter((call) => call.id === 'repair-approval' && call.result).length, 1);
  f.complete();
  assert.equal((await f.settled(input.id)).state, 'completed');
});

test('legacy archives preserve exact bytes and use the conservative native baseline', async (t) => {
  for (const changed of [false, true])
    await t.test(String(changed), async (t) => {
      const f = await repairFixture(t);
      const path = join(
        f.root,
        '.clinx/browser-host-operations/change',
        f.original.request.input.id,
      );
      const request = JSON.parse(await readFile(join(path, 'request.json'), 'utf8'));
      delete request.policyDigest;
      delete request.sourceBindingDigest;
      if (changed) request.input.nativeDigest = '0'.repeat(64);
      const requestDigest = sha256(canonical(request));
      const result = JSON.parse(await readFile(join(path, 'result.json'), 'utf8'));
      result.requestDigest = requestDigest;
      const ack = JSON.parse(await readFile(join(path, 'ack.json'), 'utf8'));
      ack.requestDigest = requestDigest;
      if (result.outputDigest) {
        const output = JSON.parse(await readFile(join(path, 'output.json'), 'utf8'));
        output.requestDigest = requestDigest;
        const bytes = JSON.stringify(output) + '\n';
        await writeFile(join(path, 'output.json'), bytes);
        result.outputDigest = sha256(bytes);
      }
      await json(join(path, 'request.json'), request);
      await json(join(path, 'result.json'), result);
      await json(join(path, 'ack.json'), ack);
      const before = await readFile(join(path, 'request.json'));
      const work = { id: request.input.id, digest: sha256(canonical({ request, result })) };
      const input = await f.input({ work });
      await f.repairs.start('change', input);
      const done = await f.settled(input.id);
      assert.equal(
        done.state,
        changed ? 'not-started' : 'completed',
        JSON.stringify({ issue: done.issue, operation: done.operation }),
      );
      assert.equal(f.state.starts, changed ? 1 : 2);
      assert.deepEqual(await readFile(join(path, 'request.json')), before);
    });
});

test('HTTP combined writes require both capabilities, authentication and same Origin', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  for (const capabilities of [
    { allowFeedback: false, allowHostTurns: true, codexSocket: f.socket },
    { allowFeedback: true },
  ]) {
    const review = await startReview(f.root, 'change', capabilities);
    const url = new URL(review.url),
      origin = url.origin,
      token = url.hash.slice('#token='.length);
    try {
      const response = await fetch(origin + '/api/feedback-repairs', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, origin, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      assert.equal(response.status, 403);
      const detail = await response.json();
      assert.equal(detail.notRecorded, true);
      assert.deepEqual(detail.input, input);
    } finally {
      await review.stop();
    }
  }
  const review = await startReview(f.root, 'change', {
    allowFeedback: true,
    allowHostTurns: true,
    codexSocket: f.socket,
  });
  t.after(() => review.stop());
  const url = new URL(review.url),
    origin = url.origin,
    token = url.hash.slice('#token='.length);
  const request = (path, method = 'POST', body = input, headers = {}) =>
    fetch(origin + path, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        origin,
        'content-type': 'application/json',
        ...headers,
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
  assert.equal(
    (await request('/api/feedback-repairs', 'POST', input, { authorization: '' })).status,
    401,
  );
  const foreign = await request('/api/feedback-repairs', 'POST', input, {
    origin: 'http://elsewhere.invalid',
  });
  assert.equal(foreign.status, 403);
  assert.equal((await foreign.json()).notRecorded, undefined);
  const probe = await review.owner.attach(f.root, 'change', review.owner.options);
  const first = probe.admit(false),
    second = probe.admit(false);
  try {
    const busy = await request('/api/feedback-repairs');
    assert.equal(busy.status, 503);
    assert.equal((await busy.json()).notRecorded, true);
    const saved = probe.admit(true);
    try {
      const fullyBusy = await request('/api/feedback-repairs');
      assert.equal(fullyBusy.status, 503);
      assert.equal((await fullyBusy.json()).notRecorded, undefined);
    } finally {
      saved();
    }
  } finally {
    first();
    second();
    probe.release();
  }
  const availability = await request('/api/feedback-repairs/availability', 'POST', {
    input: input.input,
  });
  assert.equal((await availability.json()).available, true);
  assert.equal(f.state.starts, 1);
  const response = await request('/api/feedback-repairs');
  assert.equal(response.status, 202);
  await until(async () => {
    const response = await request('/api/feedback-repairs/' + input.id, 'GET');
    const data = await response.json();
    return data.state === 'completed';
  });
  assert.equal(f.state.starts, 2);
  const calls = f.calls.length;
  await request('/api/feedback-repairs/' + input.id, 'GET');
  assert.equal(f.calls.length, calls);
  const rejected = await f.input();
  rejected.input.origin.taskDigest = '0'.repeat(64);
  const refused = await request('/api/feedback-repairs', 'POST', rejected);
  const detail = await refused.json();
  assert.equal(refused.status, 400);
  assert.equal(detail.notRecorded, true);
  assert.equal(detail.taskId, 'change');
  assert.deepEqual(detail.input, rejected);
});

test('a definite pre-reservation rejection exposes notRecorded, but partial directories never do', async (t) => {
  const f = await repairFixture(t),
    input = await f.input();
  input.input.origin.taskDigest = '0'.repeat(64);
  await assert.rejects(f.repairs.start('change', input), /changed since inspection/);
  assert.equal(await f.repairs.notRecorded('change', input), true);
  await put(join(f.root, '.clinx/feedback-repairs/change', input.id, 'incomplete'), 'interrupted');
  assert.equal(await f.repairs.notRecorded('change', input), false);
  assert.equal(f.state.starts, 1);
});
