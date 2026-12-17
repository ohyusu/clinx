import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fixture, contract, json } from './helpers.mjs';
import {
  reviewPlan,
  previewReviewPlan,
  saveRecordedReviewPlan,
  readReviewPlanSave,
  sealReviewPlanSave,
} from '../dist/review-plan.js';
import { startReview } from '../dist/review.js';

async function setup(t) {
  const root = await fs.realpath(await fixture());
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
async function request(root, description = 'Reviewed coupon refund completion standard') {
  const current = await reviewPlan(root, 'change');
  const input = {
    expectedConfigDigest: current.configDigest,
    expectedContractDigest: current.contractDigest,
    reason: 'Clarify the business observation without running checks',
    plan: {
      defaultClaim: 'local',
      claims: ['local', 'consumer'],
      obligations: [
        { id: 'behavior', description, claims: ['local', 'consumer'], checks: ['unit'] },
      ],
    },
  };
  const preview = await previewReviewPlan(root, 'change', input),
    identity = randomUUID();
  return {
    ...input,
    expectedPreviewDigest: preview.digest,
    requestId: identity,
    submission: new Date().toISOString().replace(/[:.]/g, '-') + '-' + identity,
  };
}
const taskFile = (root) => join(root, 'clinx/tasks/change/contract.json');
const task = async (root) => JSON.parse(await fs.readFile(taskFile(root), 'utf8'));
const revisions = async (root) => {
  try {
    return (await fs.readdir(join(root, 'clinx/tasks/change/revisions'))).filter((name) =>
      name.endsWith('.json'),
    );
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};
async function noExecution(root) {
  const names = await fs.readdir(join(root, '.clinx'));
  for (const name of ['runs', 'host-turns', 'host-goals'])
    assert.ok(!names.includes(name), 'Completion-standard writes must not start ' + name);
}
async function call(server, path, method = 'GET', value, withOrigin = true) {
  const credential = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
  const response = await fetch(server.origin + path, {
    method,
    signal: AbortSignal.timeout(5000),
    headers: {
      Authorization: 'Bearer ' + credential,
      'Content-Type': 'application/json',
      ...(withOrigin ? { Origin: server.origin } : {}),
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
}
const api = '/tasks/change/api/plan/saves';
async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out while ' + label)), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Executed only in a child against this test's temporary workspace. The chosen
// crash points are after lock cleanup or before the next lock is published;
// no generic stale-lock removal or mutation of another process is performed.
async function crashWorker() {
  const fs = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { join } = await import('node:path');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const { root, input, boundary } = JSON.parse(raw);
  const { saveRecordedReviewPlan } = await import(process.argv[1]);
  const link = fs.link,
    unlink = fs.unlink;
  const lock = join(root, '.clinx/write.lock');
  const pending = join(root, 'clinx/tasks/change/plan-saves', input.requestId + '.pending.json');
  let reserved = false;
  fs.link = async (from, to) => {
    if (boundary === 'committed' && String(to) === lock) {
      const current = JSON.parse(
        await fs.readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'),
      );
      if (current.completionPlanSave?.revision === input.submission) {
        process.stdout.write('COMMITTED_CRASH\n');
        process.exit(73);
      }
    }
    const result = await link(from, to);
    if (String(to) === pending) reserved = true;
    return result;
  };
  fs.unlink = async (path) => {
    const result = await unlink(path);
    if (boundary === 'reserved' && reserved && String(path) === lock) {
      process.stdout.write('RESERVED_CRASH\n');
      process.exit(73);
    }
    return result;
  };
  syncBuiltinESMExports();
  await saveRecordedReviewPlan(root, 'change', input);
  process.exit(99);
}
function crashAt(root, input, boundary) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      '(' + crashWorker.toString() + ')()',
      new URL('../dist/review-plan.js', import.meta.url).href,
    ],
    { input: JSON.stringify({ root, input, boundary }), encoding: 'utf8', timeout: 15000, env },
  );
  assert.ifError(run.error);
  assert.equal(run.status, 73, 'Controlled crash did not reach its boundary: ' + run.stderr);
  assert.equal(run.stdout.trim(), boundary === 'reserved' ? 'RESERVED_CRASH' : 'COMMITTED_CRASH');
}

test('recorded plan saves retain exact original identity and one revision across a repeated request', async (t) => {
  const root = await setup(t),
    input = await request(root);
  assert.deepEqual(await readReviewPlanSave(root, 'change', input.requestId), {
    state: 'absent',
    record: null,
    canSeal: false,
    executed: false,
  });
  const first = await saveRecordedReviewPlan(root, 'change', input);
  assert.equal(first.state, 'saved');
  assert.deepEqual(first.record.input, input);
  assert.equal(first.record.revision, input.submission);
  assert.equal(first.record.taskId, 'change');
  assert.equal(first.executed, false);
  assert.deepEqual((await task(root)).obligations, input.plan.obligations);
  assert.equal((await task(root)).completionPlanSave.revision, input.submission);
  assert.deepEqual(await saveRecordedReviewPlan(root, 'change', input), first);
  assert.deepEqual(await readReviewPlanSave(root, 'change', input.requestId), first);
  assert.deepEqual(await revisions(root), [input.submission + '.json']);
  await noExecution(root);
});

test('an existing request ID cannot be reused with a different input or transaction identity', async (t) => {
  const root = await setup(t),
    input = await request(root);
  const first = await saveRecordedReviewPlan(root, 'change', input),
    before = await fs.readFile(taskFile(root));
  for (const changed of [
    { ...input, reason: 'Another request' },
    { ...input, submission: new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() },
    {
      ...input,
      plan: {
        ...input.plan,
        obligations: [{ ...input.plan.obligations[0], description: 'Other work' }],
      },
    },
  ])
    await assert.rejects(saveRecordedReviewPlan(root, 'change', changed), /different input/);
  assert.deepEqual(await fs.readFile(taskFile(root)), before);
  assert.deepEqual(await readReviewPlanSave(root, 'change', input.requestId), first);
  assert.equal((await revisions(root)).length, 1);
});

test('a definitive stale-plan rejection is recorded and cannot silently become a new save', async (t) => {
  const root = await setup(t),
    input = await request(root);
  const changed = { ...contract(), title: 'Another editor changed the requirement' };
  await json(taskFile(root), changed);
  const first = await saveRecordedReviewPlan(root, 'change', input);
  assert.equal(first.state, 'rejected');
  assert.match(first.record.issue, /changed since inspection/);
  assert.deepEqual(await saveRecordedReviewPlan(root, 'change', input), first);
  assert.deepEqual(await task(root), changed);
  assert.deepEqual(await revisions(root), []);
  await noExecution(root);
});

test('a scenario-linked standard cannot be deleted through a recorded save', async (t) => {
  const root = await setup(t);
  const original = {
    ...contract(),
    scenarios: [
      {
        id: 'refund-flow',
        title: 'Refund observation',
        surfaces: ['web'],
        entry: 'Synthetic refund page',
        preconditions: [],
        steps: ['Request refund'],
        expected: ['Coupon state matches the refund'],
        recovery: 'Review the saved observation',
        obligations: ['behavior'],
      },
    ],
  };
  await json(taskFile(root), original);
  const input = await request(root);
  input.plan.obligations[0].id = 'replacement';
  const response = await saveRecordedReviewPlan(root, 'change', input);
  assert.equal(response.state, 'rejected');
  assert.match(response.record.issue, /unknown scenario obligation/);
  assert.deepEqual(await task(root), original);
  assert.deepEqual(await revisions(root), []);
});

for (const when of ['before', 'after']) {
  test(
    'an uncertain replacement ' + when + ' rename uses exact commit proof and never replays',
    async (t) => {
      const root = await setup(t),
        input = await request(root),
        before = await fs.readFile(taskFile(root));
      const rename = fs.rename;
      let attempts = 0;
      fs.rename = async (from, to) => {
        if (String(to) === taskFile(root)) {
          attempts++;
          if (when === 'after') await rename(from, to);
          throw Object.assign(new Error('Synthetic uncertain plan replacement'), { code: 'EIO' });
        }
        return rename(from, to);
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(
          saveRecordedReviewPlan(root, 'change', input),
          /uncertain|cleanup incomplete/,
        );
      } finally {
        fs.rename = rename;
        syncBuiltinESMExports();
      }
      assert.equal(attempts, 1);
      const inspected = await readReviewPlanSave(root, 'change', input.requestId);
      assert.equal(inspected.state, when === 'after' ? 'saved' : 'pending');
      assert.equal(inspected.canSeal, when === 'before');
      assert.deepEqual(inspected.record.input, input);
      if (when === 'before') {
        assert.deepEqual(await fs.readFile(taskFile(root)), before);
        // Matching plan text from another writer is not the selected transaction.
        await json(taskFile(root), { ...contract(), ...input.plan });
        assert.equal((await readReviewPlanSave(root, 'change', input.requestId)).state, 'pending');
        await assert.rejects(sealReviewPlanSave(root, 'change', input), /unconfirmed/);
      } else assert.deepEqual((await task(root)).obligations, input.plan.obligations);
      const retained = await fs.readFile(taskFile(root)),
        histories = await revisions(root);
      assert.equal(
        (await saveRecordedReviewPlan(root, 'change', input)).state,
        when === 'after' ? 'saved' : 'pending',
      );
      assert.deepEqual(await fs.readFile(taskFile(root)), retained);
      assert.deepEqual(await revisions(root), histories);
      await noExecution(root);
    },
  );
}

test('an archived but uncommitted save can be explicitly closed after a handled interruption and service restart', async (t) => {
  const root = await setup(t),
    input = await request(root),
    before = await fs.readFile(taskFile(root));
  const archivePath = join(root, 'clinx/tasks/change/revisions', input.submission + '.json');
  const pendingPath = join(
    root,
    'clinx/tasks/change/plan-saves',
    input.requestId + '.pending.json',
  );
  const rename = fs.rename;
  let first,
    restarted,
    attempts = 0;
  try {
    first = await startReview(root, undefined, { allowTaskWrites: true });
    fs.rename = async (from, to) => {
      if (String(to) === taskFile(root)) {
        attempts++;
        assert.equal((await fs.stat(archivePath)).isFile(), true);
        throw Object.assign(
          new Error('Synthetic interruption after archive publication before contract rename'),
          { code: 'EIO' },
        );
      }
      return rename(from, to);
    };
    syncBuiltinESMExports();
    try {
      const failed = await call(first, api, 'POST', input);
      assert.equal(failed.status, 400);
    } finally {
      fs.rename = rename;
      syncBuiltinESMExports();
    }
    assert.equal(attempts, 1);
    assert.deepEqual(await fs.readFile(taskFile(root)), before);
    const archive = await fs.readFile(archivePath),
      pending = await fs.readFile(pendingPath);
    await first.stop();
    first = undefined;
    await assert.rejects(fs.lstat(join(root, '.clinx/write.lock')), { code: 'ENOENT' });
    restarted = await startReview(root, undefined, { allowTaskWrites: true });
    const inspected = await call(restarted, api + '/' + input.requestId);
    assert.equal(inspected.status, 200);
    assert.equal(inspected.data.state, 'pending');
    assert.equal(inspected.data.canSeal, true);
    assert.deepEqual(inspected.data.record.input, input);
    assert.deepEqual(await fs.readFile(taskFile(root)), before);
    const sealed = await call(restarted, api + '/seal', 'POST', input);
    assert.equal(sealed.status, 200);
    assert.equal(sealed.data.state, 'rejected');
    assert.deepEqual(sealed.data.record.input, input);
    assert.equal((await call(restarted, api, 'POST', input)).data.state, 'rejected');
    assert.deepEqual(await fs.readFile(taskFile(root)), before);
    assert.deepEqual(await fs.readFile(archivePath), archive);
    assert.deepEqual(await fs.readFile(pendingPath), pending);
    const newer = await request(
      root,
      input.plan.obligations[0].description + ' after explicit review',
    );
    assert.notEqual(newer.requestId, input.requestId);
    assert.equal((await call(restarted, api, 'POST', newer)).data.state, 'saved');
    assert.equal((await task(root)).completionPlanSave.revision, newer.submission);
    assert.equal(
      (await task(root)).obligations[0].description,
      newer.plan.obligations[0].description,
    );
    assert.equal(
      (await revisions(root)).length,
      2,
      'Retain both the uncommitted archive and the new committed revision',
    );
    assert.deepEqual(await fs.readFile(archivePath), archive);
    assert.equal((await call(restarted, api + '/' + input.requestId)).data.state, 'rejected');
    await noExecution(root);
  } finally {
    fs.rename = rename;
    syncBuiltinESMExports();
    await Promise.all([first?.stop(), restarted?.stop()]);
  }
});

test('a missing final receipt is recovered through exact later revision provenance without overwriting newer content', async (t) => {
  const root = await setup(t),
    input = await request(root),
    link = fs.link;
  let fault = false;
  fs.link = async (from, to) => {
    if (String(to) === join(root, 'clinx/tasks/change/plan-saves', input.requestId + '.json')) {
      fault = true;
      throw Object.assign(new Error('Synthetic receipt publication failure'), { code: 'EIO' });
    }
    return link(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      saveRecordedReviewPlan(root, 'change', input),
      /receipt publication failure/,
    );
  } finally {
    fs.link = link;
    syncBuiltinESMExports();
  }
  assert.equal(fault, true);
  assert.equal((await readReviewPlanSave(root, 'change', input.requestId)).state, 'saved');
  const newer = await request(root, 'A different editor saved a newer business condition');
  assert.equal((await saveRecordedReviewPlan(root, 'change', newer)).state, 'saved');
  const before = await fs.readFile(taskFile(root));
  const recovered = await readReviewPlanSave(root, 'change', input.requestId);
  assert.equal(recovered.state, 'saved');
  assert.deepEqual(recovered.record.input, input);
  assert.equal(recovered.record.revision, input.submission);
  assert.equal((await saveRecordedReviewPlan(root, 'change', input)).state, 'saved');
  assert.deepEqual(await fs.readFile(taskFile(root)), before);
  assert.equal(
    (await task(root)).obligations[0].description,
    newer.plan.obligations[0].description,
  );
  assert.equal((await revisions(root)).length, 2);
});

test('after a reserved-request process crash, a restarted HTTP service can seal it and save the retained intent as a new request', async (t) => {
  const root = await setup(t),
    input = await request(root);
  crashAt(root, input, 'reserved');
  await assert.rejects(fs.lstat(join(root, '.clinx/write.lock')), { code: 'ENOENT' });
  assert.equal((await revisions(root)).length, 0);
  const server = await startReview(root, undefined, { allowTaskWrites: true });
  try {
    const inspected = await call(server, api + '/' + input.requestId);
    assert.equal(inspected.status, 200);
    assert.equal(inspected.data.state, 'pending');
    assert.equal(inspected.data.canSeal, true);
    const sealed = await call(server, api + '/seal', 'POST', input);
    assert.equal(sealed.status, 200);
    assert.equal(sealed.data.state, 'rejected');
    assert.equal((await call(server, api, 'POST', input)).data.state, 'rejected');
    const newer = await request(root, 'Retained business intent, edited after restart');
    assert.notEqual(newer.requestId, input.requestId);
    assert.equal((await call(server, api, 'POST', newer)).data.state, 'saved');
    assert.equal((await revisions(root)).length, 1);
    assert.equal((await call(server, api + '/' + input.requestId)).data.state, 'rejected');
    assert.equal(
      (await task(root)).obligations[0].description,
      newer.plan.obligations[0].description,
    );
  } finally {
    await server.stop();
  }
  await noExecution(root);
});

test('closing an uncommitted request under the shared lock blocks its actual late original writer', async (t) => {
  const root = await setup(t),
    input = await request(root),
    open = fs.open;
  const pendingPath = join(
    root,
    'clinx/tasks/change/plan-saves',
    input.requestId + '.pending.json',
  );
  let release,
    arrive,
    fired = false;
  const held = new Promise((done) => {
    release = done;
  });
  const arrived = new Promise((done) => {
    arrive = done;
  });
  fs.open = async (path, ...args) => {
    if (!fired && String(path) === join(root, 'clinx.config.json')) {
      const reserved = await fs.stat(pendingPath).then(
        () => true,
        () => false,
      );
      const unlocked = await fs.stat(join(root, '.clinx/write.lock')).then(
        () => false,
        (error) => error.code === 'ENOENT',
      );
      if (reserved && unlocked) {
        fired = true;
        arrive();
        await held;
      }
    }
    return open(path, ...args);
  };
  syncBuiltinESMExports();
  const original = saveRecordedReviewPlan(root, 'change', input);
  try {
    await bounded(arrived, 'holding the reserved original before preparation');
    assert.equal((await readReviewPlanSave(root, 'change', input.requestId)).canSeal, true);
    assert.equal((await sealReviewPlanSave(root, 'change', input)).state, 'rejected');
    release();
    assert.equal((await original).state, 'rejected');
  } finally {
    release();
    fs.open = open;
    syncBuiltinESMExports();
    await original.catch(() => {});
  }
  assert.equal(fired, true);
  assert.deepEqual(await revisions(root), []);
  const next = await request(root, 'Explicit new save after the old request was closed');
  assert.equal((await saveRecordedReviewPlan(root, 'change', next)).state, 'saved');
  assert.equal((await revisions(root)).length, 1);
});

test('after a process crash following contract commit, restarted read-only HTTP proves the exact saved revision without replay', async (t) => {
  const root = await setup(t),
    input = await request(root);
  crashAt(root, input, 'committed');
  await assert.rejects(fs.lstat(join(root, '.clinx/write.lock')), { code: 'ENOENT' });
  await assert.rejects(
    fs.lstat(join(root, 'clinx/tasks/change/plan-saves', input.requestId + '.json')),
    { code: 'ENOENT' },
  );
  const before = await fs.readFile(taskFile(root)),
    server = await startReview(root, undefined, {});
  try {
    const inspected = await call(server, api + '/' + input.requestId);
    assert.equal(inspected.status, 200);
    assert.equal(inspected.data.state, 'saved');
    assert.equal(inspected.data.record.revision, input.submission);
    assert.deepEqual(inspected.data.record.input, input);
    assert.equal((await call(server, api + '/seal', 'POST', input)).status, 403);
  } finally {
    await server.stop();
  }
  assert.deepEqual(await fs.readFile(taskFile(root)), before);
  assert.equal((await revisions(root)).length, 1);
  await noExecution(root);
});

test('recorded HTTP saves and sealing require task-write authority and origin while exact receipt reads stay read-only', async (t) => {
  const root = await setup(t),
    input = await request(root);
  let read, write;
  try {
    read = await startReview(root, undefined, {});
    write = await startReview(root, undefined, { allowTaskWrites: true });
    assert.equal((await call(read, api, 'POST', input)).status, 403);
    assert.equal((await call(write, api, 'POST', input, false)).status, 403);
    assert.equal((await call(read, api + '/seal', 'POST', input)).status, 403);
    assert.equal((await call(write, api + '/seal', 'POST', input, false)).status, 403);
    assert.deepEqual(await revisions(root), []);
    const saved = await call(write, api, 'POST', input);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.state, 'saved');
    const inspected = await call(read, api + '/' + input.requestId);
    assert.equal(inspected.status, 200);
    assert.deepEqual(inspected.data, saved.data);
    const noAuth = await fetch(read.origin + api + '/' + input.requestId, {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(noAuth.status, 401);
    assert.equal((await revisions(root)).length, 1);
    await noExecution(root);
  } finally {
    await Promise.all([read?.stop(), write?.stop()]);
  }
});
