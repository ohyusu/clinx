import test from 'node:test';
import assert from 'node:assert/strict';
import { realpath, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createReviewOwner, isReviewOwner } from '../dist/review-owner.js';
import { fixture } from './helpers.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup(t, id, options = {}) {
  const root = await fixture();
  const owner = await createReviewOwner(root, id, options);
  const leases = [];
  const admissions = [];
  const beforeStop = [];
  t.after(async () => {
    for (const finish of beforeStop) finish();
    for (const release of admissions) release();
    for (const lease of leases) lease.release();
    await owner.stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    owner,
    beforeStop(finish) {
      beforeStop.push(finish);
    },
    async attach(nextOptions = options, nextRoot = root, nextId = id) {
      const lease = await owner.attach(nextRoot, nextId, nextOptions);
      leases.push(lease);
      return lease;
    },
    admit(lease, saved = false) {
      const release = lease.admit(saved);
      if (release) admissions.push(release);
      return release;
    },
  };
}

test('one owner shares both admission lanes across interfaces and releases each request only once', async (t) => {
  const env = await setup(t);
  const first = await env.attach();
  const second = await env.attach();
  const ordinaryA = env.admit(first);
  const ordinaryB = env.admit(second);
  const saved = env.admit(second, true);
  assert.equal(typeof ordinaryA, 'function');
  assert.equal(typeof ordinaryB, 'function');
  assert.equal(typeof saved, 'function');
  assert.equal(env.admit(first), null);
  assert.equal(env.admit(second), null);
  assert.equal(env.admit(first, true), null);

  ordinaryA();
  ordinaryA();
  const ordinaryC = env.admit(second);
  assert.equal(typeof ordinaryC, 'function');
  assert.equal(env.admit(first), null, 'double release must not create a third ordinary slot');
  assert.equal(env.admit(first, true), null, 'ordinary release must not free the saved lane');
  saved();
  saved();
  const savedAgain = env.admit(first, true);
  assert.equal(typeof savedAgain, 'function');
  assert.equal(env.admit(second, true), null);

  first.release();
  first.release();
  assert.equal(first.admit(false), null);
  assert.equal(first.admit(true), null);
  assert.equal(env.admit(second, true), null, 'interface release must not free an in-flight read');
  savedAgain();
  assert.equal(typeof env.admit(second, true), 'function');
});

test('owner shutdown waits for a startup lease to register and for its close callback to finish', async (t) => {
  const env = await setup(t);
  const lease = await env.attach();
  const closeGate = deferred();
  env.beforeStop(closeGate.resolve);
  const events = [];
  let settled = false;
  const stopping = env.owner.stop();
  void stopping.then(() => {
    settled = true;
  });
  assert.equal(env.owner.state, 'stopping');
  assert.equal(env.owner.stopping, true);
  assert.equal(env.owner.stop(), stopping);
  assert.equal(lease.admit(false), null);
  await assert.rejects(env.owner.attach(env.root), /stopping or stopped/);
  await tick();
  assert.equal(settled, false);
  assert.deepEqual(events, []);

  lease.registerClose(async () => {
    events.push('close started');
    await closeGate.promise;
    events.push('close finished');
    lease.release();
  });
  assert.throws(() => lease.registerClose(async () => {}), /already registered/);
  await tick();
  assert.deepEqual(events, ['close started']);
  assert.equal(settled, false);
  closeGate.resolve();
  await Promise.all([stopping, env.owner.closed]);
  assert.deepEqual(events, ['close started', 'close finished']);
  assert.equal(env.owner.state, 'stopped');
  assert.equal(lease.admit(true), null);
  await assert.rejects(env.owner.attach(env.root), /stopping or stopped/);
});

test('failed listener startup releases its reserved lease without blocking final shutdown', async (t) => {
  const env = await setup(t);
  const lease = await env.attach();
  const stopping = env.owner.stop();
  let settled = false;
  void stopping.then(() => {
    settled = true;
  });
  await tick();
  assert.equal(settled, false);
  lease.release();
  lease.release();
  assert.throws(() => lease.registerClose(async () => {}), /already been released/);
  await stopping;
  assert.equal(env.owner.state, 'stopped');
});

test('shutdown owns an attachment still resolving its root and does not return a usable late lease', async (t) => {
  const env = await setup(t);
  const attaching = env.owner.attach(env.root);
  const stopping = env.owner.stop();
  await assert.rejects(attaching, /stopping or stopped/);
  await Promise.all([stopping, env.owner.closed]);
  assert.equal(env.owner.state, 'stopped');
});

test('owner binding freezes root, task, selection and capabilities while allowing display changes', async (t) => {
  const options = { allowFeedback: true, claim: 'local', locale: 'en', port: 0 };
  const env = await setup(t, 'change', options);
  assert.equal(env.owner.root, await realpath(env.root));
  assert.equal(env.owner.id, 'change');
  assert.equal(Object.isFrozen(env.owner), true);
  assert.equal(Object.isFrozen(env.owner.options), true);
  options.allowFeedback = false;
  options.claim = 'changed';
  assert.equal(env.owner.options.allowFeedback, true);
  assert.equal(env.owner.options.claim, 'local');
  assert.throws(() => {
    env.owner.options.allowFeedback = false;
  }, TypeError);
  assert.throws(() => {
    env.owner.root = '/another-workspace';
  }, TypeError);

  const original = { allowFeedback: true, claim: 'local' };
  const alias = join(env.root, 'workspace-alias');
  await symlink(env.root, alias, 'dir');
  const valid = await env.attach(
    { ...original, allowChecks: false, locale: 'zh-CN', port: 49152 },
    alias,
  );
  assert.equal(typeof env.admit(valid), 'function');
  await assert.rejects(env.owner.attach(env.root, 'change', options), /configuration differ/);
  await assert.rejects(env.owner.attach(env.root, undefined, { allowFeedback: true }), /differ/);
  await assert.rejects(env.owner.attach(env.root, 'another-task', original), /differ/);
  await assert.rejects(
    env.owner.attach(env.root, 'change', { ...original, claim: 'different' }),
    /differ/,
  );
  await assert.rejects(
    env.owner.attach(env.root, 'change', {
      ...original,
      receipt: '.clinx/runs/another/receipt.json',
    }),
    /differ/,
  );
  const other = await fixture();
  try {
    await assert.rejects(env.owner.attach(other, 'change', original), /another workspace root/);
  } finally {
    await rm(other, { recursive: true, force: true });
  }
  assert.equal(env.owner.state, 'running');
});

test('every capability and native initialization setting is bound across HTTP attachments', async (t) => {
  const env = await setup(t);
  for (const capability of [
    'allowFeedback',
    'allowAttachments',
    'allowHostSetup',
    'allowLocalHostStart',
    'allowHostRead',
    'allowHostTurns',
    'allowHostCreate',
    'withCodex',
    'allowTaskWrites',
    'allowChecks',
    'allowWorkspaceSetup',
    'allowSourceRegistration',
    'allowSourceRelocation',
    'allowCheckWrites',
  ]) {
    await assert.rejects(
      env.owner.attach(env.root, undefined, { [capability]: true }),
      /differ|Use --allow-host-turns|requires --allow-host-turns/,
      capability,
    );
  }
  await assert.rejects(
    env.owner.attach(env.root, undefined, {
      allowHostTurns: true,
      codexSocket: '/unopened-synthetic-endpoint.sock',
    }),
    /configuration differ/,
  );
  await assert.rejects(
    env.owner.attach(env.root, undefined, { allowHostTurns: true, withCodex: true }),
    /configuration differ/,
  );
  await assert.rejects(env.owner.attach(env.root, undefined, { port: -1 }), /Port/);
  await assert.rejects(env.owner.attach(env.root, 'change'), /differ/);
  assert.equal(env.owner.ownsCodexHost, false);
  assert.equal(env.owner.hostConnection.enabled, false);
  assert.equal(env.owner.hostConnection.turns.endpoint, null);
  const unchanged = await env.attach({ allowFeedback: false, withCodex: false });
  unchanged.release();
});

test('only owners created by the module pass identity validation, including after shutdown', async (t) => {
  const { owner } = await setup(t);
  assert.equal(isReviewOwner(owner), true);
  for (const fake of [
    null,
    undefined,
    false,
    'owner',
    {},
    { ...owner },
    Object.create(owner),
    new Proxy(owner, {}),
  ])
    assert.equal(isReviewOwner(fake), false);
  await owner.stop();
  assert.equal(isReviewOwner(owner), true, 'identity does not imply the owner is still running');
  await assert.rejects(owner.attach(owner.root), /stopping or stopped/);
});

test('closing every interface does not clean up managers until all admitted requests return', async (t) => {
  const env = await setup(t);
  const first = await env.attach();
  const second = await env.attach();
  const releaseOrdinary = env.admit(first);
  const releaseSaved = env.admit(second, true);
  const events = [];
  const connectionStop = env.owner.hostConnection.stop;
  const executionStop = env.owner.executions.stop;
  env.owner.hostConnection.stop = async () => {
    events.push('connection stopped');
    await connectionStop();
  };
  env.owner.executions.stop = async () => {
    events.push('executions stopped');
    await executionStop();
  };
  t.after(() => {
    env.owner.hostConnection.stop = connectionStop;
    env.owner.executions.stop = executionStop;
  });
  first.registerClose(async () => {
    events.push('first closed');
    first.release();
  });
  second.registerClose(async () => {
    events.push('second closed');
    second.release();
  });
  const stopping = env.owner.stop();
  await tick();
  assert.deepEqual(events, ['first closed', 'second closed']);
  releaseOrdinary();
  await tick();
  assert.deepEqual(events, ['first closed', 'second closed']);
  releaseSaved();
  await Promise.all([stopping, env.owner.closed]);
  assert.deepEqual(events, [
    'first closed',
    'second closed',
    'connection stopped',
    'executions stopped',
  ]);
});

test('shutdown attempts every interface and manager, retains all failures and is observable twice', async (t) => {
  const root = await fixture();
  const owner = await createReviewOwner(root);
  const first = await owner.attach(root);
  const second = await owner.attach(root);
  const releaseRequest = first.admit(false);
  const closeGate = deferred();
  const connectionStop = owner.hostConnection.stop;
  const executionStop = owner.executions.stop;
  const closeFailure = new Error('Synthetic interface close failure');
  const connectionFailure = new Error('Synthetic connection cleanup failure');
  const executionFailure = new Error('Synthetic execution cleanup failure');
  const events = [];
  owner.hostConnection.stop = async () => {
    events.push('connection cleanup');
    await connectionStop();
    throw connectionFailure;
  };
  owner.executions.stop = async () => {
    events.push('execution cleanup');
    await executionStop();
    throw executionFailure;
  };
  t.after(async () => {
    closeGate.resolve();
    releaseRequest();
    first.release();
    second.release();
    await owner.stop().catch(() => {});
    owner.hostConnection.stop = connectionStop;
    owner.executions.stop = executionStop;
    await connectionStop();
    await executionStop();
    await rm(root, { recursive: true, force: true });
  });
  first.registerClose(async () => {
    events.push('first close');
    throw closeFailure;
  });
  second.registerClose(async () => {
    events.push('second close');
    await closeGate.promise;
    second.release();
  });
  const stopping = owner.stop();
  const stopped = assert.rejects(stopping, (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [closeFailure, connectionFailure, executionFailure]);
    return true;
  });
  await tick();
  assert.deepEqual(events, ['first close', 'second close']);
  closeGate.resolve();
  await tick();
  assert.deepEqual(events, ['first close', 'second close']);
  releaseRequest();
  await stopped;
  assert.deepEqual(events, [
    'first close',
    'second close',
    'connection cleanup',
    'execution cleanup',
  ]);
  assert.equal(owner.state, 'stopped');
  assert.equal(owner.stop(), stopping);
  let failure;
  try {
    await stopping;
  } catch (error) {
    failure = error;
  }
  await assert.rejects(owner.closed, (error) => error === failure);
  await assert.rejects(owner.stop(), (error) => error === failure);
  assert.equal(first.admit(false), null);
  await assert.rejects(owner.attach(root), /stopping or stopped/);
});
