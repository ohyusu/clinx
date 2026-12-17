import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { Journal } from '../dist/delivery/journal.js';
import { previewDelivery } from '../dist/delivery/plan.js';
import { runDelivery } from '../dist/delivery/run.js';
import { execute, executionStatus, previewExecution } from '../dist/execution/index.js';
import { Lease } from '../dist/execution/ledger.js';
import { Fault, digest } from '../dist/identity.js';
import { goal, open, personal, temp } from './helpers.mjs';

function latest(dir, work = 'w', project = 'local', actor = 'self') {
  const journal = new Journal(dir, project, actor);
  try {
    return journal.latest(work);
  } finally {
    journal.close();
  }
}

const denied = () => {
  throw new Fault('REVOKED', 'Profile was withdrawn', 409);
};
async function fixture(t, options = {}) {
  const { dir, api } = await personal(t);
  const root = temp(t);
  const file = join(root, 'response');
  writeFileSync(join(root, 'settings.json'), '{}');
  const browser = options.browser;
  const reply = browser
    ? `<button onclick="fetch('/value')">Search</button>`
    : JSON.stringify({ city: options.wrong ? 'east' : 'west' });
  writeFileSync(
    join(root, 'edit.mjs'),
    `import {writeFileSync} from 'node:fs';process.stdin.resume();writeFileSync('response',${JSON.stringify(reply)});${options.wait ? 'setInterval(()=>{},1000);' : ''}`,
  );
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    res.writeHead(200, { 'content-type': browser ? 'text/html' : 'application/json' });
    res.end(readFileSync(options.build ? join(root, 'bundle') : file));
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const criterion = browser ? goal.checks[0] : goal.checks[1];
  await open(api, {
    ...goal,
    checks: [criterion],
    combinations: [{ ...goal.combinations[0], checks: [criterion.id] }],
  });
  const trial = browser
    ? {
        kind: 'browser',
        steps: [{ action: 'click', selector: 'button' }],
        assertions: [{ selector: 'button', values: ['Search'] }],
      }
    : { kind: 'http', status: 200, assertions: [{ field: ['city'], is: 'west' }] };
  const plan = {
    work: 'w',
    root,
    writable: ['response'],
    host: {
      host: 'command',
      executable: process.execPath,
      args: ['edit.mjs'],
      inputs: ['edit.mjs'],
      timeoutMs: 12000,
    },
    build: {
      label: 'Search',
      summary: 'Respects the current city',
      configuration: 'settings.json',
      components: [
        { id: 'client', source: ['response'], recipe: 'edit.mjs', artifact: 'response' },
      ],
    },
    probes: [
      {
        combination: 'local',
        base: 'http://127.0.0.1:' + server.address().port,
        bindings: [{ id: 'client', kind: 'asset', path: '/value' }],
        tests: [{ check: criterion.id, path: '/value', ...trial }],
      },
    ],
    maxRepairs: 1,
    expiresAt: Date.now() + 120000,
    ...(browser ? { browser } : {}),
  };
  if (options.build) {
    writeFileSync(
      join(root, 'build.mjs'),
      "import {copyFileSync} from 'node:fs';copyFileSync('response', 'bundle');",
    );
    plan.writable.push('bundle');
    plan.build.components[0].recipe = 'build.mjs';
    plan.build.components[0].artifact = 'bundle';
    plan.buildCommand = {
      executable: process.execPath,
      args: ['build.mjs'],
      inputs: ['build.mjs'],
    };
  }
  const approval = (await previewDelivery(api, dir, plan)).digest;
  const run = (hooks, signal) => runDelivery(api, dir, plan, 'first', approval, signal, hooks);
  return { api, dir, plan, approval, run, file, calls: () => calls };
}

test('authority withdrawn during preview rolls back the reservation without notifying the caller', async (t) => {
  const { api, dir, file, run } = await fixture(t);
  const result = api.result.bind(api);
  let revoked = false,
    notified = false;
  api.result = async (work) => {
    const r = await result(work);
    revoked = true;
    return r;
  };
  await assert.rejects(
    run({
      authorize() {
        if (revoked) denied();
      },
      reserved() {
        notified = true;
      },
    }),
    { code: 'REVOKED' },
  );
  assert.equal(notified, false);
  assert.equal(latest(dir), null);
  assert.equal(existsSync(file), false);
});

test('reservation callback observes the committed request and can stop it before dispatch', async (t) => {
  const { dir, run, file, approval } = await fixture(t);
  const abort = new AbortController();
  let receipt;
  const blocked = await run(
    {
      reserved() {
        receipt = latest(dir);
        abort.abort();
      },
    },
    abort.signal,
  );
  assert.equal(receipt.state, 'running');
  assert.equal(receipt.approval, approval);
  assert.equal(blocked.reason, 'STOPPED');
  assert.deepEqual(blocked.actions, []);
  assert.equal(existsSync(file), false);
  let notified = false;
  const replay = await run({
    authorize: denied,
    reserved() {
      notified = true;
    },
  });
  assert.equal(notified, true);
  assert.deepEqual(replay, blocked);
});

test('a concurrent replay shares the original request, and a changed input never receives a callback', async (t) => {
  const { api, dir, plan, approval, run, calls } = await fixture(t);
  let count = 0;
  const hooks = {
    reserved() {
      count++;
    },
  };
  const both = await Promise.all([run(hooks), run(hooks)]);
  assert.equal(count, 2);
  assert(both.some((x) => x.state === 'ready-for-review'));
  assert.equal(calls(), 3);
  await assert.rejects(
    runDelivery(api, dir, { ...plan, maxRepairs: 0 }, 'first', approval, undefined, hooks),
    { code: 'REQUEST_REUSED' },
  );
  assert.equal(count, 2);
  const job = latest(dir);
  assert.equal(job.actions.length, 3);
  assert.equal(job.rounds.length, 1);
});

test('an overlapping retry can read the original reservation after the project changes', async (t) => {
  const { api, run, calls } = await fixture(t);
  const read = api.result.bind(api);
  const waiting = Promise.withResolvers();
  const resume = Promise.withResolvers();
  api.result = async () => {
    api.result = read;
    waiting.resolve();
    await resume.promise;
    throw Error('Project changed during the second preview');
  };
  let seen = false;
  const delayed = run({
    reserved() {
      seen = true;
    },
  });
  await waiting.promise;
  let original;
  try {
    original = await run({});
  } finally {
    resume.resolve();
  }
  assert.deepEqual(await delayed, original);
  assert(seen);
  assert.equal(calls(), 3);
});

test('a failed reservation notification never starts the host or leaves a running operation', async (t) => {
  const { dir, run, file } = await fixture(t);
  const result = await run({
    reserved() {
      throw Error('Unable to notify');
    },
  });
  assert.equal(result.state, 'blocked');
  assert.equal(latest(dir).state, 'blocked');
  assert.deepEqual(result.actions, []);
  assert.equal(existsSync(file), false);
});

for (const stage of ['host', 'build', 'repair']) {
  test(`a lease conflict before ${stage} dispatch blocks only this request`, async (t) => {
    const repair = stage === 'repair';
    const { api, dir, plan, approval, run, file, calls } = await fixture(t, {
      build: true,
      wrong: repair,
    });
    const artifact = join(plan.root, 'bundle');
    const input = {
      id: 'holder',
      host: 'command',
      cwd: temp(t),
      executable: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      timeoutMs: 12000,
    };
    const grant = previewExecution(dir, 'other', input).digest;
    const stop = new AbortController();
    // Observe the actual reservation result without replacing the lease implementation.
    const reserve = t.mock.method(Lease.prototype, 'reserve');
    let holder;
    function occupy() {
      holder = execute(dir, 'other', input, grant, { signal: stop.signal });
    }
    if (repair) {
      const observe = api.observe.bind(api);
      api.observe = async (...args) => {
        const receipt = await observe(...args);
        api.observe = observe;
        occupy();
        return receipt;
      };
    }
    let blocked;
    try {
      blocked = await run({
        reserved() {
          if (stage === 'host') occupy();
        },
        authorize() {
          // Take the lease only after the editor's own lease has been released.
          if (stage !== 'build' || holder || !existsSync(file)) return;
          const host = latest(dir).actions[0];
          if (executionStatus(dir, 'w', host.id)?.state === 'completed') occupy();
        },
      });
      assert.equal(executionStatus(dir, 'other', input.id)?.holdsResources, true);
      const action = blocked.actions.at(-1);
      assert.equal(action.kind, repair ? 'host' : stage);
      assert.equal(action.round, repair ? 1 : 0);
      const conflict = reserve.mock.calls.find((c) => c.result?.id === action.id)?.result;
      assert.equal(conflict?.state, 'conflict');
      assert.equal(conflict.progress, 'not-started');
      assert.equal(conflict.holdsResources, false);
      assert.equal(conflict.digest, action.approval);
      assert.equal(blocked.state, 'blocked');
      assert.equal(blocked.reason, 'RESOURCE_CONFLICT');
      assert.equal(blocked.reconcile, false);
      if (repair) {
        assert.equal(blocked.current.candidate, blocked.rounds[0].candidate);
        assert.equal(blocked.rounds[0].checks[0].state, 'fail');
        assert.equal(blocked.observations.at(-2).receipt.type, 'record');
        assert.equal(readFileSync(artifact, 'utf8'), '{"city":"east"}');
      } else assert.equal(blocked.current.candidate, null);
      assert.equal(executionStatus(dir, 'w', action.id), null);
      assert.equal(blocked.observations.at(-1).execution, null);
      assert.equal(existsSync(artifact), repair);
      assert.equal(existsSync(file), stage !== 'host');
      if (stage === 'build') {
        assert.equal(blocked.observations[0].execution.state, 'completed');
        assert.equal(readFileSync(file, 'utf8'), '{"city":"west"}');
      }
    } finally {
      stop.abort();
      if (holder) await holder;
    }
    assert.equal(executionStatus(dir, 'other', input.id).holdsResources, false);
    const reservations = reserve.mock.callCount();
    assert.deepEqual(await run({ authorize: denied }), blocked);
    assert.equal(reserve.mock.callCount(), reservations);
    assert.equal(calls(), repair ? 3 : 0);
    await assert.rejects(runDelivery(api, dir, plan, 'stale', approval), {
      code: 'USED_APPROVAL',
    });
    if (repair) {
      const editor = join(plan.root, 'edit.mjs');
      writeFileSync(editor, readFileSync(editor, 'utf8').replace('east', 'west'));
    }
    const fresh = { ...plan, expiresAt: plan.expiresAt + 1000 };
    const reviewed = await previewDelivery(api, dir, fresh);
    const resumed = await runDelivery(api, dir, fresh, 'second', reviewed.digest);
    assert.equal(resumed.state, 'ready-for-review');
    assert.equal(readFileSync(artifact, 'utf8'), '{"city":"west"}');
    assert.equal(calls(), repair ? 6 : 3);
  });
}

for (const [reason, change] of Object.entries({
  'different action': { id: 'other' },
  'different work': { workId: 'other' },
  'different approval': { digest: digest('other') },
  'different revision': { revision: 'other' },
  'different host': { host: 'codex' },
  'missing expiry': { expiresAt: null },
  'dispatch reported': { progress: 'started' },
  'resources still held': { holdsResources: true },
  'unknown resource ownership': { holdsResources: undefined },
  'unknown outcome': { state: 'unknown' },
  'unrelated completion': { state: 'completed', digest: digest('other') },
  'contradictory reservation in the ledger': null,
})) {
  test(`ambiguous execution remains quarantined with ${reason}`, async (t) => {
    const { api, dir, plan, run, file } = await fixture(t);
    const reserve = Lease.prototype.reserve;
    t.mock.method(Lease.prototype, 'reserve', function (...args) {
      if (!change) assert.equal(reserve.apply(this, args), null);
      return {
        id: this.input.id,
        workId: this.workId,
        digest: this.digest,
        host: this.input.host,
        revision: this.input.targetRevision,
        expiresAt: this.input.expiresAt,
        state: 'conflict',
        progress: 'not-started',
        holdsResources: false,
        ...change,
      };
    });
    const unresolved = await run({});
    assert.equal(unresolved.state, 'unknown');
    assert.equal(unresolved.reason, 'EXECUTION');
    assert.equal(unresolved.reconcile, true);
    if (!change) assert.equal(unresolved.observations[0].execution.holdsResources, true);
    assert.equal(existsSync(file), false);
    assert.deepEqual(await run({ authorize: denied }), unresolved);
    const next = { ...plan, expiresAt: plan.expiresAt + 1000 };
    const reviewed = await previewDelivery(api, dir, next);
    await assert.rejects(runDelivery(api, dir, next, 'second', reviewed.digest), {
      code: 'ACTIVE',
    });
  });
}

test('one lost grant while a host is running stops the child and quarantines the request', async (t) => {
  const { api, dir, run, file, calls } = await fixture(t, { wait: true });
  let revoked = false;
  const stopped = await run({
    authorize() {
      if (existsSync(file) && !revoked) {
        revoked = true;
        denied();
      }
    },
  });
  assert(revoked);
  assert.equal(stopped.state, 'unknown');
  assert.equal(stopped.reason, 'REVOKED');
  assert.equal(stopped.observations[0].execution.state, 'cancelled');
  assert.equal(stopped.actions.length, 1);
  assert.equal(stopped.current.candidate, null);
  assert.equal(calls(), 0);
  assert.equal(latest(dir).state, 'unknown');
  assert.equal((await api.history('w', 0)).items.length, 1);
  assert.deepEqual(await run({ authorize: denied }), stopped);
});

test('withdrawal after the first asset response stops the consumer request within the same trial', async (t) => {
  const { run, calls } = await fixture(t);
  const stopped = await run({
    authorize() {
      if (calls()) denied();
    },
  });
  assert.equal(calls(), 1);
  assert.equal(stopped.state, 'unknown');
  assert.equal(stopped.reason, 'REVOKED');
  assert.equal(stopped.current.pending.id, stopped.actions.at(-1).id);
  assert.equal(stopped.observations.at(-1).receipt, null);
  assert.equal(stopped.current.ready, false);
  assert.equal((await run({})).state, 'unknown');
  assert.equal(calls(), 1);
});

test('withdrawal after a recorded failure preserves the receipt and prevents repair', async (t) => {
  const { api, run, calls } = await fixture(t, { wrong: true });
  const observe = api.observe.bind(api);
  let revoked = false;
  api.observe = async (...args) => {
    const receipt = await observe(...args);
    revoked = true;
    return receipt;
  };
  const stopped = await run({
    authorize() {
      if (revoked) denied();
    },
  });
  assert.equal(stopped.state, 'blocked');
  assert.equal(stopped.reason, 'REVOKED');
  assert.equal(stopped.current.pending, null);
  assert.equal(stopped.observations.at(-1).receipt.type, 'record');
  assert.deepEqual(
    stopped.actions.map((a) => a.kind),
    ['host', 'deliver', 'probe'],
  );
  assert.equal((await api.result('w')).cells[0].state, 'fail');
  assert.equal(calls(), 3);
});

const browser = process.env.CLINX_TEST_DELIVERY_BROWSER;
if (browser)
  test('a withdrawn browser grant blocks the next page action and all further network reads', async (t) => {
    const { run, calls } = await fixture(t, { browser });
    const stopped = await run({
      authorize() {
        if (calls() >= 2) denied();
      },
    });
    assert.equal(calls(), 2);
    assert.equal(stopped.state, 'unknown');
    assert.equal(stopped.reason, 'REVOKED');
    assert.equal(stopped.current.pending.id, stopped.actions.at(-1).id);
    assert.equal(stopped.current.accepted, false);
  });

test('latest delivery follows insertion order and the current actor, work and project across reopen', (t) => {
  const dir = temp(t);
  function insert(request, work, project, actor, startedAt, active = false) {
    const journal = new Journal(dir, project, actor);
    try {
      const record = {
        request,
        work,
        project,
        actor,
        startedAt,
        state: 'running',
        root: join(dir, request),
        approval: digest(request),
        input: digest([request]),
        actions: [],
        rounds: [],
      };
      assert.equal(journal.reserve(record), true);
      assert.equal(journal.reserve(record, denied), false);
      if (!active) journal.save({ ...record, state: 'blocked' });
    } finally {
      journal.close();
    }
  }
  insert('original', 'w', 'local', 'self', 500);
  insert('replacement', 'w', 'local', 'self', 200);
  insert('another', 'other', 'local', 'self', 900);
  insert('other-project', 'w', 'external', 'self', 950);
  insert('other-actor', 'w', 'local', 'reviewer', 950);
  assert.equal(latest(dir).request, 'replacement');
  assert.equal(latest(dir, 'other').request, 'another');
  assert.equal(latest(dir, 'w', 'external').request, 'other-project');
  assert.equal(latest(dir, 'w', 'local', 'reviewer').request, 'other-actor');
  assert.equal(latest(dir, 'absent'), null);
  insert('in-flight', 'w', 'local', 'self', 50, true);
  assert.equal(latest(dir).request, 'in-flight');
  assert.equal(latest(dir).state, 'running');
});

test('a newer stopped delivery supersedes an older continuation even at the same work sequence', async (t) => {
  const { api, dir, run } = await fixture(t, { wrong: true });
  await run();
  const prior = latest(dir);
  assert.equal(prior.state, 'blocked');
  const before = await api.result('w');
  const journal = new Journal(dir, 'local', 'self');
  try {
    const next = (request) => ({
      ...prior,
      request,
      approval: digest([request]),
      actions: [],
      rounds: [],
      state: 'running',
    });
    const resume = {
      ...next('resume'),
      resumes: {
        request: prior.request,
        action: prior.actions.filter((a) => a.kind === 'host').at(-1).id,
        sourceDigest: digest(prior),
      },
    };
    const other = next('intervening');
    assert(journal.reserve(other));
    journal.save({ ...other, state: 'blocked', reason: 'RESOURCE_CONFLICT' });
    assert.deepEqual(await api.result('w'), before);
    assert.throws(() => journal.reserve(resume), { code: 'STALE' });
    assert.equal(journal.get('resume'), null);
    assert.equal(journal.latest('w').request, 'intervening');
  } finally {
    journal.close();
  }
});
