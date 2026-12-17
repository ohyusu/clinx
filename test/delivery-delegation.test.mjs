import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { cli, fixture, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import {
  previewDeliveryAuthorization,
  saveDeliveryAuthorization,
  readDeliveryAuthorization,
} from '../dist/delivery-authorization.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { deriveHomeState } from '../dist/review-home-state.js';
import { openWorkspace } from '../dist/workspace.js';
import { startReview } from '../dist/review.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));

function phaseDiagnostic(t, label) {
  const started = performance.now(),
    events = [];
  let omitted = 0,
    lastView,
    lastBeforeCleanup;
  const trace = (phase, details = {}) => {
    if (phase === 'cleanup:start' && !lastBeforeCleanup) lastBeforeCleanup = events.at(-1);
    if (phase === 'delivery:state') lastView = details;
    events.push({ elapsedMs: Math.round(performance.now() - started), phase, ...details });
    if (events.length > 64) {
      events.splice(16, 1);
      omitted++;
    }
  };
  t.after(() =>
    t.diagnostic(
      'DELIVERY_PHASE ' +
        JSON.stringify({
          label,
          elapsedMs: Math.round(performance.now() - started),
          aborted: t.signal.aborted,
          lastView,
          lastBeforeCleanup,
          omitted,
          events,
        }),
    ),
  );
  return trace;
}
function owner(f) {
  return deliveryDelegations(f.root, {
    turns: () => f.bridge,
    enabled: () => f.state.enabled,
    taskWrites: () => true,
  });
}
async function prepare(f, manager) {
  return manager.prepare('change', { session: f.state.session, source: 'main', locale: 'zh-CN' });
}
async function terminal(manager, id, trace) {
  return until(async () => {
    const view = await manager.inspect('change', id);
    trace?.('delivery:state', {
      state: view.state,
      nativeState: view.nativeState,
      ownerPresent: view.ownerPresent,
      advancing: view.advancing,
      rounds: view.rounds?.length,
      issue: view.issue,
    });
    return ['awaiting-review', 'failed', 'unknown', 'stopped'].includes(view.state) ? view : null;
  });
}

test('explicit consent changes mode with an exact recoverable revision and preserves original material, constraints and review state', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'clinx/tasks/change/contract.json'),
    raw = await parse(file);
  Object.assign(raw, {
    mode: 'design',
    intake: { text: 'Original requirement\nKeep the data.', state: 'needs-review' },
    authority: ['Do not deploy'],
    nonGoals: ['No schema migration'],
    decisions: [{ question: 'Keep?', choice: 'yes', basis: 'Original user answer' }],
  });
  await json(file, raw);
  const config = (await openWorkspace(root)).config,
    preview = await previewDeliveryAuthorization(root, 'change', {
      deliveryId: randomUUID(),
      intent: 'local-delivery',
      locale: 'en',
      expectedConfigDigest: sha256(canonical(config)),
      expectedContractDigest: sha256(canonical(raw)),
    });
  assert.deepEqual(await parse(file), raw, 'preview performs no write');
  const saved = await saveDeliveryAuthorization(root, 'change', preview.saveInput);
  assert.equal(saved.state, 'saved');
  const after = await parse(file);
  assert.equal(after.mode, 'implementation');
  for (const key of ['intake', 'authority', 'nonGoals', 'decisions', 'scope'])
    assert.deepEqual(after[key], raw[key]);
  const before = await readFile(file);
  assert.equal((await saveDeliveryAuthorization(root, 'change', preview.saveInput)).state, 'saved');
  assert.ok((await readFile(file)).equals(before));
  const handoff = await taskHandoff(root, 'change', { focus: 'build', locale: 'en' });
  assert.doesNotMatch(handoff.markdown, /explicitly delegated local engineering delivery/);
  assert.match(handoff.markdown, /Review the proposal with the user before recording/);
  await assert.rejects(
    saveDeliveryAuthorization(root, 'change', { ...preview.saveInput, intent: 'deploy' }),
  );
  await json(file, { ...after, outcome: 'Changed by another writer' });
  assert.equal(
    (await saveDeliveryAuthorization(root, 'change', preview.saveInput)).state,
    'changed',
  );
  assert.equal((await parse(file)).outcome, 'Changed by another writer');
  await rm(join(root, 'clinx/tasks/change/revisions', preview.saveInput.submission + '.json'));
  assert.equal(
    (await readDeliveryAuthorization(root, 'change', preview.saveInput.submission)).state,
    'unknown',
  );
});

test(
  'one explicit delivery uses the same native host, makes a local change and retains an actual linked check without inferring acceptance',
  { timeout: 15000 },
  async (t) => {
    const trace = phaseDiagnostic(t, 'explicit delivery with actual linked verification');
    trace('fixture:start');
    let checked;
    const f = await repairFixture(t, {
        mode: 'design',
        editConfig: (c) => {
          c.checks[0].command = [
            process.execPath,
            '-e',
            `const fs=require('fs');if(fs.readFileSync('src/input.txt','utf8')!=='delivered')process.exit(3);process.stdout.write('<testsuite tests="1"><testcase classname="C" name="works"/></testsuite>')`,
          ];
        },
        afterAcknowledgement: async ({ root, state }) => {
          trace('native:acknowledged', { starts: state.starts });
          if (state.starts === 1) return;
          await put(join(root, 'src/input.txt'), 'delivered');
          const path = join(root, '.clinx/browser-host-operations/change'),
            ids = await readdir(path),
            current = [];
          for (const id of ids) {
            try {
              await readFile(join(path, id, 'result.json'));
            } catch (e) {
              if (e.code === 'ENOENT') current.push(id);
              else throw e;
            }
          }
          assert.equal(current.length, 1);
          await until(async () => {
            try {
              return await readFile(join(path, current[0], 'ack.json'));
            } catch (error) {
              if (error.code === 'ENOENT') return null;
              throw error;
            }
          });
          trace('verify:start');
          try {
            checked = cli(root, 'verify', 'change', '--run', '--work', current[0]);
            trace('verify:returned', { status: checked.status });
          } catch (error) {
            trace('verify:error', { message: error.message, code: error.code });
            throw error;
          }
        },
      }),
      manager = owner(f);
    trace('fixture:ready', { starts: f.state.starts });
    trace('prepare:start');
    const original = await parse(f.contractPath),
      preview = await prepare(f, manager),
      input = preview.delivery.input;
    trace('prepare:ready');
    assert.equal(f.state.starts, 1, 'preparing has not dispatched delivery');
    assert.equal((await parse(f.contractPath)).mode, 'design');
    trace('delivery:start');
    await manager.start('change', input);
    trace('delivery:started');
    const result = await terminal(manager, input.id, trace);
    assert.equal(result.state, 'awaiting-review', JSON.stringify(result));
    assert.equal(f.state.starts, 2);
    assert.equal(checked.status, 0, JSON.stringify(checked));
    assert.equal(await readFile(join(f.root, 'src/input.txt'), 'utf8'), 'delivered');
    assert.equal((await parse(f.contractPath)).mode, 'implementation');
    assert.deepEqual((await parse(f.contractPath)).scope, original.scope);
    const work = await f.bridge.inspect('change', result.operation);
    assert.match(
      await readFile(
        join(f.root, '.clinx/browser-host-operations/change', result.operation, 'continuation.md'),
        'utf8',
      ),
      /用户已明确委托本需求的本地工程交付/,
    );
    const calls = f.calls.length;
    for (let i = 0; i < 3; i++) assert.equal((await manager.start('change', input)).id, input.id);
    assert.equal(f.calls.length, calls, 'same delivery ID recovery performs no native call');
    const restarted = owner(f);
    assert.equal((await restarted.inspect('change', input.id)).state, 'awaiting-review');
    assert.equal(f.calls.length, calls);
    assert.equal((await manager.summary('change')).id, input.id);
    trace('manager:stop');
    await restarted.stop();
    await manager.stop();
    trace('scenario:complete');
  },
);

test('read-only native policy and changed original sources cannot become a writable delivery', async (t) => {
  for (const change of ['read-only', 'source'])
    await t.test(change, async (t) => {
      const f = await repairFixture(t, { mode: 'design' }),
        manager = owner(f),
        before = await readFile(f.contractPath);
      if (change === 'read-only') {
        f.state.sandbox = { type: 'readOnly' };
        await assert.rejects(prepare(f, manager), /writable policy/);
      } else {
        const preview = await prepare(f, manager);
        await put(join(f.root, 'src/input.txt'), 'concurrent edit');
        await manager.start('change', preview.delivery.input);
        const view = await terminal(manager, preview.delivery.input.id);
        assert.equal(view.state, 'failed');
        assert.match(view.message, /context changed/);
      }
      assert.equal(f.state.starts, 1);
      assert.ok((await readFile(f.contractPath)).equals(before));
      await manager.stop();
    });
});

test('native permission changes after consent and lost native acknowledgement never replay a delivery', async (t) => {
  for (const change of ['policy', 'lost'])
    await t.test(change, async (t) => {
      const f = await repairFixture(t, { mode: 'design' }),
        manager = owner(f),
        preview = await prepare(f, manager);
      if (change === 'policy') f.state.sandbox = { type: 'readOnly' };
      else f.state.lost = true;
      await manager.start('change', preview.delivery.input);
      const view = await terminal(manager, preview.delivery.input.id);
      assert.equal(view.state, change === 'policy' ? 'failed' : 'unknown', JSON.stringify(view));
      const starts = f.state.starts;
      await manager.start('change', preview.delivery.input);
      assert.equal(f.state.starts, starts);
      const restarted = owner(f);
      await restarted.inspect('change', view.id);
      assert.equal(f.state.starts, starts);
      await restarted.stop();
      await manager.stop();
    });
});

test('cancel binds the exact root and does not report an unconfirmed native interruption as stopped', async (t) => {
  const f = await repairFixture(t),
    manager = owner(f),
    preview = await prepare(f, manager);
  f.state.hold = true;
  await manager.start('change', preview.delivery.input);
  const running = await until(async () => {
    const v = await manager.inspect('change', preview.delivery.input.id);
    return v.state === 'running' ? v : null;
  });
  await assert.rejects(
    manager.cancel('change', running.id, { requestDigest: '0'.repeat(64) }),
    /exact delivery/,
  );
  await manager.cancel('change', running.id, { requestDigest: running.requestDigest });
  await manager.cancel('change', running.id, { requestDigest: running.requestDigest });
  const view = await terminal(manager, running.id);
  assert.equal(view.state, 'unknown');
  assert.match(view.message, /completion is unconfirmed/);
  assert.equal(f.calls.filter((x) => x.method === 'turn/interrupt').length, 1);
  f.complete();
  await manager.stop();
});

test('an exact delivery supersedes a completed inquiry on the home page while retaining work and acceptance distinctions', () => {
  const delivery = {
    id: randomUUID(),
    requestDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    state: 'running',
    ownerPresent: true,
    advancing: true,
    pendingRequests: 0,
  };
  const view = { changes: [], feedback: { recordedActive: 0 } },
    activity = { records: [], deliveryDelegation: delivery };
  assert.equal(deriveHomeState('implementation', view, activity).primary.kind, 'delivery');
  assert.equal(deriveHomeState('implementation', view, activity).state, 'working');
  delivery.pendingRequests = 1;
  assert.equal(deriveHomeState('implementation', view, activity).state, 'needs-input');
  delivery.state = 'awaiting-review';
  delivery.advancing = false;
  delivery.ownerPresent = false;
  assert.equal(deriveHomeState('implementation', view, activity).state, 'review');
  delivery.state = 'unknown';
  assert.equal(deriveHomeState('implementation', view, activity).state, 'reconcile');
});

test(
  'HTTP delivery requires task writes and same Origin; successful creation and reads use one exact root',
  { timeout: 15000 },
  async (t) => {
    const f = await repairFixture(t, { mode: 'design' });
    const review = await startReview(f.root, 'change', {
      allowHostTurns: true,
      codexSocket: f.socket,
      allowTaskWrites: true,
    });
    t.after(() => review.stop());
    const url = new URL(review.url),
      token = new URLSearchParams(url.hash.slice(1)).get('token');
    // Task-scoped review servers may expose APIs at the root or task prefix.
    const apiBase = url.pathname.startsWith('/tasks/') ? url.origin + '/tasks/change' : url.origin;
    async function call(suffix, value, origin = true) {
      const response = await fetch(apiBase + '/api/deliveries' + suffix, {
        method: value === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          ...(value === undefined
            ? {}
            : { 'Content-Type': 'application/json', ...(origin ? { Origin: url.origin } : {}) }),
        },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      });
      return { status: response.status, data: await response.json() };
    }
    assert.equal(
      (await call('/preview', { session: f.state.session, locale: 'en' }, false)).status,
      403,
    );
    const prepared = await call('/preview', {
      session: f.state.session,
      source: 'main',
      locale: 'en',
    });
    assert.equal(prepared.status, 200, JSON.stringify(prepared.data));
    const started = await call('', prepared.data.delivery.input);
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const final = await until(async () => {
      const read = await call('/' + started.data.id);
      return read.data.state === 'awaiting-review' ? read : null;
    });
    assert.equal(final.status, 200);
    assert.equal(final.data.id, started.data.id);
    const before = f.state.starts;
    assert.equal((await call('', prepared.data.delivery.input)).status, 202);
    assert.equal(f.state.starts, before);
    const current = await call('/current');
    assert.equal(current.data.delivery.id, started.data.id);
  },
);

test('changes to configuration or original material after consent cannot be absorbed by the child preview', async (t) => {
  for (const change of ['configuration', 'material'])
    await t.test(change, async (t) => {
      const f = await repairFixture(t, { mode: 'design' }),
        manager = owner(f);
      if (change === 'material') {
        await put(join(f.root, 'requirement.txt'), 'Original business requirement');
        const task = await parse(f.contractPath);
        task.context = [
          ...(task.context ?? []),
          { path: 'requirement.txt', why: 'Original request' },
        ];
        await json(f.contractPath, task);
      }
      const acquire = f.bridge.acquirePreparedDelegation;
      f.bridge.acquirePreparedDelegation = (...args) => {
        const adopted = acquire(...args);
        return {
          ...adopted,
          lease: {
            ...adopted.lease,
            prepare: async (...selected) => {
              if (change === 'configuration') {
                const path = join(f.root, 'clinx.config.json'),
                  config = await parse(path);
                config.name = 'changed-after-consent';
                await json(path, config);
              } else await put(join(f.root, 'requirement.txt'), 'Different business requirement');
              return adopted.lease.prepare(...selected);
            },
          },
        };
      };
      const preview = await prepare(f, manager);
      await manager.start('change', preview.delivery.input);
      const view = await terminal(manager, preview.delivery.input.id);
      assert.equal(view.state, 'failed', JSON.stringify(view));
      assert.equal(f.state.starts, 1, 'no delegated turn is sent');
      await manager.stop();
    });
});

test('corrupt prepared work, missing children and changed continuations cannot present a reviewable delivery or be replayed', async (t) => {
  const f = await repairFixture(t),
    manager = owner(f),
    preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const completed = await terminal(manager, preview.delivery.input.id);
  assert.equal(completed.state, 'awaiting-review');
  const preparedPath = join(
      f.root,
      '.clinx/delivery-delegations/change',
      completed.id,
      'prepared.json',
    ),
    childPath = join(f.root, '.clinx/browser-host-operations/change', completed.operation),
    preparedBytes = await readFile(preparedPath),
    continuation = await readFile(join(childPath, 'continuation.md')),
    calls = f.calls.length;
  await json(preparedPath, { broken: 'unrelated' });
  let view = await manager.inspect('change', completed.id);
  assert.equal(view.state, 'unknown');
  assert.equal(view.operationReady, false);
  assert.equal((await manager.start('change', preview.delivery.input)).state, 'unknown');
  await put(preparedPath, preparedBytes);
  await put(join(childPath, 'continuation.md'), 'changed continuation');
  assert.equal((await manager.inspect('change', completed.id)).state, 'unknown');
  await put(join(childPath, 'continuation.md'), continuation);
  await rm(childPath, { recursive: true });
  view = await manager.inspect('change', completed.id);
  assert.equal(view.state, 'unknown');
  assert.equal(view.operationReady, false);
  assert.equal(f.calls.length, calls, 'all archive inspection and recovery remained read only');
  await manager.stop();
});

test('capability withdrawal stops observation as unconfirmed without another native dispatch', async (t) => {
  const f = await repairFixture(t),
    manager = owner(f),
    preview = await prepare(f, manager);
  f.state.hold = true;
  await manager.start('change', preview.delivery.input);
  await until(
    async () => (await manager.inspect('change', preview.delivery.input.id)).state === 'running',
  );
  f.state.enabled = false;
  const view = await terminal(manager, preview.delivery.input.id);
  assert.equal(view.state, 'unknown');
  assert.equal(view.advancing, false);
  assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 1);
  assert.equal(f.state.starts, 2);
  await manager.stop();
});

test(
  'an active delivery observes revoked consent without confusing changed engineering inputs with revoked authority',
  { timeout: 30000 },
  async (t) => {
    const f = await repairFixture(t),
      manager = owner(f);
    try {
      const contract = await parse(f.contractPath);
      contract.context = [
        { source: 'main', path: 'src/input.txt', why: 'Current engineering context' },
      ];
      await json(f.contractPath, contract);
      const preview = await prepare(f, manager);
      f.state.hold = true;
      let observations = 0;
      const inspect = f.bridge.inspect;
      f.bridge.inspect = async (...args) => {
        observations++;
        return inspect(...args);
      };
      await manager.start('change', preview.delivery.input);
      await until(
        async () =>
          (await manager.inspect('change', preview.delivery.input.id)).state === 'running',
      );
      const before = observations;
      await put(
        join(f.root, 'src/input.txt'),
        'Implementation legitimately updated the engineering context',
      );
      await until(() => observations >= before + 3);
      assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 0);
      assert.equal((await manager.inspect('change', preview.delivery.input.id)).advancing, true);
      const current = await parse(f.contractPath);
      delete current.deliveryAuthorization;
      await json(f.contractPath, current);
      await until(() => f.calls.some((call) => call.method === 'turn/interrupt'));
      const view = await terminal(manager, preview.delivery.input.id);
      assert.equal(
        view.state,
        'unknown',
        'an interrupt acknowledgement does not prove that native work stopped',
      );
      assert.equal(view.advancing, false);
      assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 1);
      assert.equal(f.state.starts, 2, 'revocation never dispatches another native turn');
    } finally {
      await manager.stop();
    }
  },
);

test('running delivery interrupts on changed scope or workspace boundaries', async (t) => {
  for (const change of ['scope', 'workspace'])
    await t.test(change, { timeout: 30000 }, async (t) => {
      const f = await repairFixture(t),
        manager = owner(f);
      try {
        const preview = await prepare(f, manager);
        f.state.hold = true;
        await manager.start('change', preview.delivery.input);
        await until(
          async () =>
            (await manager.inspect('change', preview.delivery.input.id)).state === 'running',
        );
        if (change === 'scope') {
          const contract = await parse(f.contractPath);
          contract.scope = ['A newly restricted engineering scope'];
          await json(f.contractPath, contract);
        } else {
          const configPath = join(f.root, 'clinx.config.json'),
            config = await parse(configPath);
          config.sources[0].inputs = ['src/input.txt'];
          await json(configPath, config);
        }
        await until(() => f.calls.some((call) => call.method === 'turn/interrupt'));
        const view = await terminal(manager, preview.delivery.input.id);
        assert.equal(view.state, 'unknown');
        assert.equal(view.advancing, false);
        assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 1);
        assert.equal(f.state.starts, 2);
      } finally {
        await manager.stop();
      }
    });
});

test('a preparing observation cannot splice a later child into an earlier missing prepared record', async (t) => {
  const f = await repairFixture(t),
    manager = owner(f);
  let releasePrepare,
    preparedReached = false;
  const preparedGate = new Promise((resolve) => {
    releasePrepare = resolve;
  });
  const acquire = f.bridge.acquirePreparedDelegation;
  f.bridge.acquirePreparedDelegation = (...args) => {
    const adopted = acquire(...args);
    return {
      ...adopted,
      lease: {
        ...adopted.lease,
        prepare: async (...selected) => {
          const result = await adopted.lease.prepare(...selected);
          preparedReached = true;
          await preparedGate;
          return result;
        },
      },
    };
  };
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  await until(() => preparedReached);
  const path = join(
      f.root,
      '.clinx/delivery-delegations/change',
      preview.delivery.input.id,
      'prepared.json',
    ),
    original = fsPromises.lstat,
    context = new AsyncLocalStorage();
  let releaseRead,
    readHeld = false;
  const readGate = new Promise((resolve) => {
    releaseRead = resolve;
  });
  fsPromises.lstat = async (file, ...args) => {
    try {
      return await original(file, ...args);
    } catch (error) {
      if (file === path && context.getStore() && !readHeld && error.code === 'ENOENT') {
        readHeld = true;
        await readGate;
      }
      throw error;
    }
  };
  syncBuiltinESMExports();
  let reading;
  try {
    reading = context.run(true, () => manager.inspect('change', preview.delivery.input.id));
    await until(() => readHeld);
    releasePrepare();
    assert.equal((await terminal(manager, preview.delivery.input.id)).state, 'awaiting-review');
    releaseRead();
    const observed = await reading;
    assert.equal(observed.state, 'preparing');
    assert.equal(observed.operationReady, false);
    assert.equal(
      (await manager.inspect('change', preview.delivery.input.id)).state,
      'awaiting-review',
    );
  } finally {
    releasePrepare();
    releaseRead();
    fsPromises.lstat = original;
    syncBuiltinESMExports();
    await reading;
    await manager.stop();
  }
});

test('shutdown joins an in-flight start reservation before reporting it stopped', async (t) => {
  const f = await repairFixture(t),
    manager = owner(f),
    preview = await prepare(f, manager),
    original = fsPromises.link,
    path = join(
      f.root,
      '.clinx/delivery-delegations/change',
      preview.delivery.input.id,
      'request.json',
    );
  let release,
    held = false,
    stopped = false;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  fsPromises.link = async (from, to) => {
    if (to === path) {
      held = true;
      await gate;
    }
    return original(from, to);
  };
  syncBuiltinESMExports();
  let starting, stopping;
  try {
    starting = manager.start('change', preview.delivery.input);
    await until(() => held);
    stopping = manager.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(stopped, false, 'stop has not completed while its reservation is unpublished');
    release();
    await starting;
    await stopping;
    assert.equal(f.state.starts, 1, 'shutdown never dispatches the delegated turn');
    assert.equal((await manager.inspect('change', preview.delivery.input.id)).advancing, false);
  } finally {
    release();
    fsPromises.link = original;
    syncBuiltinESMExports();
    await starting;
    await stopping;
    await manager.stop();
  }
});

test('an owner finishing during an older active archive read observes the terminal journal once', async (t) => {
  for (const missingTerminal of [false, true]) {
    await t.test(
      missingTerminal
        ? 'missing terminal recovers only confirmed child outcome'
        : 'published terminal is recovered',
      async (t) => {
        const f = await repairFixture(t),
          manager = owner(f);
        f.state.hold = true;
        const preview = await prepare(f, manager);
        await manager.start('change', preview.delivery.input);
        await until(
          async () =>
            (await manager.inspect('change', preview.delivery.input.id)).state === 'running',
        );
        const folder = join(
          f.root,
          '.clinx/delivery-delegations/change',
          preview.delivery.input.id,
        );
        const activeEvent = join(folder, 'events/003.json');
        const requestFile = join(folder, 'request.json');
        assert.equal((await parse(activeEvent)).state, 'running');
        const original = fsPromises.lstat,
          context = new AsyncLocalStorage();
        let releaseRead,
          readHeld = false,
          archiveReads = 0;
        const gate = new Promise((resolve) => {
          releaseRead = resolve;
        });
        fsPromises.lstat = async (file, ...args) => {
          const result = await original(file, ...args);
          if (context.getStore() && file === requestFile) archiveReads++;
          if (context.getStore() && file === activeEvent && !readHeld) {
            readHeld = true;
            await gate;
          }
          return result;
        };
        syncBuiltinESMExports();
        let reading;
        try {
          reading = context.run(true, () => manager.inspect('change', preview.delivery.input.id));
          await until(() => readHeld);
          f.complete();
          assert.equal(
            (await terminal(manager, preview.delivery.input.id)).state,
            'awaiting-review',
          );
          if (missingTerminal) {
            const last = join(folder, 'events/004.json');
            assert.equal((await parse(last)).state, 'awaiting-review');
            await rm(last);
          }
          releaseRead();
          const observed = await reading;
          assert.equal(observed.state, 'awaiting-review');
          assert.equal(
            observed.recovery?.kind,
            missingTerminal ? 'confirmed-child-outcome' : undefined,
          );
          assert.equal(observed.nativeState, 'completed');
          assert.equal(observed.ownerPresent, false);
          assert.equal(observed.advancing, false);
          assert.equal(observed.continuation?.operation, observed.operation);
          assert.equal(
            archiveReads,
            9,
            'one bounded terminal refresh and one final fence shared by recovery and continuation',
          );
          assert.equal(f.state.starts, 2, 'a terminal observation never sends work again');
        } finally {
          releaseRead();
          fsPromises.lstat = original;
          syncBuiltinESMExports();
          await reading;
          await manager.stop();
        }
      },
    );
  }
});
