import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import fsPromises, { readFile, readdir, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';
import { feedbackRepairs } from '../dist/feedback-repair.js';
import { selectedVerificationContext } from '../dist/verification-context.js';
import { readFeedback } from '../dist/feedback-store.js';
import { updateFeedback } from '../dist/feedback.js';
import { sha256, canonical } from '../dist/files.js';

const marker = '.clinx/cycle-check-count';
const failXml =
  '<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure>selection missing</failure></testcase></testsuite>';
function tracked(config) {
  config.checks[0].command = [
    process.execPath,
    '-e',
    `const fs=require('node:fs');fs.appendFileSync('${marker}','1');const fixed=fs.readFileSync('src/input.txt','utf8')==='repaired';process.stdout.write(fixed?'<testsuite tests="1"><testcase classname="C" name="works"/></testsuite>':${JSON.stringify(failXml)});process.exitCode=fixed?0:1;`,
  ];
}
async function input(f, policy = {}) {
  const value = await f.input();
  const offered = await f.repairs.availability('change', value.input);
  assert.equal(offered.repairPolicy.available, true, JSON.stringify(offered));
  return {
    ...value,
    verification: offered.verification.selection,
    repairPolicy: { ...offered.repairPolicy.selection, maxDurationMs: 15000, ...policy },
  };
}
async function boundedUntil(fn, timeoutMs = 15000) {
  const expiresAt = Date.now() + timeoutMs;
  while (Date.now() < expiresAt) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Repair cycle observation exceeded ${timeoutMs} ms`);
}
const terminal = (f, id, timeoutMs) =>
  boundedUntil(async () => {
    const value = await f.repairs.inspect('change', id);
    return ['finished', 'stopped', 'unknown'].includes(value.cycle?.state) ? value : null;
  }, timeoutMs);
const count = (f) => readFile(join(f.root, marker), 'utf8');

async function within(promise, timeoutMs = 10000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('The expected publication window was not reached')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function gitStarts(f, submitted, expected, observationExpiresAt) {
  let view;
  try {
    while (Date.now() < observationExpiresAt) {
      if (f.state.starts === expected) return;
      view = await f.repairs.inspect('change', submitted.id);
      if (f.state.starts === expected) return;
      if (['finished', 'stopped', 'unknown'].includes(view.cycle?.state))
        throw new Error('Repair cycle ended before the expected native start');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(
      'Repair start observation exceeded the original run deadline and publication margin',
    );
  } catch (error) {
    view ??= await f.repairs.inspect('change', submitted.id);
    throw new Error(
      `${error.message}; expectedStarts=${expected}; starts=${f.state.starts}; cycle=${JSON.stringify(view.cycle)}`,
    );
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function gitBaseline(f) {
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: f.root, stdio: 'pipe' },
    );
  git('init', '-q', '-b', 'original');
  git('add', 'src', 'clinx', 'clinx.config.json');
  git('commit', '-qm', 'Original fixture');
  const expectedCheckout = {
    state: 'observed',
    root: f.root,
    gitDirectory: join(f.root, '.git'),
    branch: 'original',
    commit: git('rev-parse', '--verify', 'HEAD').toString('utf8').trim(),
  };
  const preview = await f.bridge.prepare('change', {
    session: f.state.session,
    source: 'main',
    scenario: 'primary',
    locale: 'zh-CN',
  });
  assert.deepEqual(
    preview.checkout,
    expectedCheckout,
    'Git fixture preparation must observe the original checkout',
  );
  await f.bridge.start('change', preview.input);
  const baseline = await until(async () => {
    const value = await f.bridge.inspect('change', preview.input.id);
    return value.state === 'completed' ? value : null;
  });
  assert.deepEqual(
    baseline.request.checkout,
    expectedCheckout,
    'The retained fixture baseline must bind the observed original checkout',
  );
  const value = await f.input({ work: baseline.continuationBasis });
  const offered = await f.repairs.availability('change', value.input);
  assert.equal(offered.repairPolicy.available, true, JSON.stringify(offered));
  return {
    git,
    submitted: {
      ...value,
      verification: offered.verification.selection,
      repairPolicy: { ...offered.repairPolicy.selection, maxDurationMs: 60000 },
    },
  };
}

test('a failed real check continues the same feedback in the same native session then returns current support', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const submitted = await input(f);
  f.state.hold = true;
  await f.repairs.start('change', submitted);
  await until(() => f.state.starts === 2);
  f.complete();
  await until(() => f.state.starts === 3);
  const second = await f.repairs.inspect('change', submitted.id);
  assert.equal(second.cycle.round, 2);
  assert.equal(second.cycle.state, 'repairing');
  assert.notEqual(second.cycle.current.operationId, submitted.id);
  assert.equal(second.cycle.current.operation.request.input.feedback, submitted.input.id);
  assert.equal(second.cycle.current.operation.request.input.session, f.state.session);
  assert.deepEqual(
    second.cycle.current.operation.request.input.previous,
    second.operation.continuationBasis,
  );
  assert.equal(
    second.cycle.current.operation.request.input.verification.receipt,
    second.verification.result.receipt,
  );
  assert.equal(
    second.cycle.current.operation.request.input.verification.digest,
    second.verification.result.receiptDigest,
  );
  await put(join(f.root, 'src/input.txt'), 'repaired');
  f.complete();
  const done = await terminal(f, submitted.id);
  assert.equal(done.cycle.state, 'finished', JSON.stringify(done.cycle.stop));
  assert.equal(done.cycle.stop.code, 'checks-supported');
  assert.equal(done.cycle.current.verification.delivery.receipt.verdict.decision, 'supported');
  assert.equal(
    done.cycle.current.work.digest,
    sha256(canonical(done.cycle.current.operation.request)),
  );
  assert.deepEqual(done.cycle.current.verification.work, done.cycle.current.work);
  assert.equal(done.cycle.rounds.length, 2);
  assert.equal(await count(f), '11');
  assert.equal((await readFeedback(f.root, 'change', submitted.input.id)).recordedState, 'open');
  assert.equal((await readdir(join(f.root, '.clinx/feedback/change'))).length, 1);
  const restored = feedbackRepairs(
    f.root,
    { enabled: () => false, turns: () => f.bridge },
    {
      enabled: () => false,
      executions: () => f.executions,
    },
  );
  try {
    const recovered = await restored.start('change', submitted);
    assert.equal(recovered.cycle.current.operationId, done.cycle.current.operationId);
    assert.equal(recovered.cycle.state, 'finished');
    await restored.list('change');
    assert.equal(f.state.starts, 3);
    assert.equal(await count(f), '11');
  } finally {
    await restored.stop();
  }
});

test('a real HTTP runtime check drives an exact feedback repair without claiming current runtime acceptance', async (t) => {
  let healthy = false;
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(healthy ? 200 : 503);
    response.end(healthy ? 'ready' : 'not ready');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/ready`;
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig(config) {
      config.checks[0].reuse = 'run-only';
      config.checks[0].command = [
        process.execPath,
        '--input-type=module',
        '-e',
        `const r=await fetch(${JSON.stringify(url)});const healthy=r.ok && await r.text()==='ready';process.stdout.write(healthy?'<testsuite tests="1"><testcase classname="C" name="works"/></testsuite>':${JSON.stringify(failXml)});process.exitCode=healthy?0:1;`,
      ];
    },
  });
  const submitted = await input(f, { maxDurationMs: 60000 });
  f.state.hold = true;
  await f.repairs.start('change', submitted);
  await boundedUntil(() => f.state.starts === 2, 30000);
  f.complete();
  await boundedUntil(() => f.state.starts === 3, 30000);
  const second = await f.repairs.inspect('change', submitted.id);
  assert.equal(requests, 1);
  assert.equal(second.cycle.round, 2);
  assert.equal(
    second.cycle.current.operation.request.input.verification.receipt,
    second.verification.result.receipt,
  );
  assert.equal(
    second.cycle.current.operation.request.input.verification.digest,
    second.verification.result.receiptDigest,
  );
  const prior = await selectedVerificationContext(
    f.root,
    'change',
    second.cycle.current.operation.request.input.verification,
  );
  assert.equal(prior.verdict.runtimeEvidence.observedDecision, 'failed');
  assert.equal(prior.verdict.applicability, 'unknown');
  healthy = true;
  f.complete();
  const done = await terminal(f, submitted.id, 75000);
  assert.equal(done.cycle.state, 'finished', JSON.stringify(done.cycle.stop));
  assert.equal(done.cycle.stop.code, 'checks-observed');
  assert.equal(done.cycle.round, 2);
  assert.equal(requests, 2);
  const verdict = done.cycle.current.verification.delivery.receipt.verdict;
  assert.equal(verdict.applicability, 'unknown');
  assert.equal(verdict.decision, 'unresolved');
  assert.equal(verdict.runtimeEvidence.inputApplicability, 'current');
  assert.equal(verdict.runtimeEvidence.observedDecision, 'supported');
  assert.equal((await readFeedback(f.root, 'change', submitted.input.id)).recordedState, 'open');
  healthy = false;
  await f.repairs.inspect('change', submitted.id);
  await f.repairs.start('change', submitted);
  assert.equal(requests, 2, 'reading/reopening must not execute another runtime check');
  assert.equal(f.state.starts, 3, 'reading/reopening must not start another repair');
  await put(join(f.root, 'src/input.txt'), 'changed after check');
  const changed = await f.repairs.inspect('change', submitted.id);
  assert.equal(
    changed.cycle.current.verification.delivery.receipt.verdict.runtimeEvidence.inputApplicability,
    'stale',
  );
  assert.equal(
    changed.cycle.current.verification.delivery.receipt.verdict.runtimeEvidence.observedDecision,
    'unresolved',
  );
});

test('malformed run-only results cannot authorize another repair round', async (t) => {
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig(config) {
      config.checks[0].reuse = 'run-only';
      config.checks[0].command = [
        process.execPath,
        '-e',
        'process.stdout.write("not XML");process.exitCode=1',
      ];
    },
  });
  const submitted = await input(f, { maxDurationMs: 60000 });
  await f.repairs.start('change', submitted);
  const done = await terminal(f, submitted.id, 75000);
  assert.equal(done.cycle.state, 'stopped');
  assert.equal(done.cycle.stop.code, 'verification-unconfirmed');
  assert.equal(f.state.starts, 2);
});

test('three authorized rounds mean three actual repairs and checks, not three extra retries', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  // This case verifies the round limit; allow real checks and durable writes
  // their own budget, then leave the observer time for terminal publication.
  const durationMs = 60000;
  const submitted = await input(f, { maxDurationMs: durationMs });
  await f.repairs.start('change', submitted);
  const done = await terminal(f, submitted.id, durationMs + 15000);
  assert.equal(done.cycle.state, 'stopped', JSON.stringify(done.cycle.stop));
  assert.equal(done.cycle.stop.code, 'round-limit');
  assert.equal(done.cycle.round, 3);
  assert.equal(f.state.starts, 4);
  assert.equal(await count(f), '111');
  const ops = done.cycle.rounds.map((round) => round.operationId);
  assert.equal(new Set(ops).size, 3);
  await f.repairs.start('change', submitted);
  assert.equal(f.state.starts, 4);
  assert.equal(await count(f), '111');
});

for (const [name, output] of [
  ['malformed', 'not XML'],
  ['zero tests', '<testsuite tests="0"/>'],
])
  test(`a nonzero process with ${name} cannot authorize another repair round`, async (t) => {
    const f = await repairFixture(t, {
      checksEnabled: true,
      editConfig(config) {
        tracked(config);
        config.checks[0].command = [
          process.execPath,
          '-e',
          `require('node:fs').appendFileSync('${marker}','1');process.stdout.write(${JSON.stringify(output)});process.exitCode=1;`,
        ];
      },
    });
    const submitted = await input(f);
    await f.repairs.start('change', submitted);
    const done = await terminal(f, submitted.id);
    assert.equal(done.cycle.state, 'stopped');
    assert.equal(done.cycle.stop.code, 'verification-unconfirmed');
    assert.equal(done.cycle.round, 1);
    assert.equal(f.state.starts, 2);
    assert.equal(await count(f), '1');
  });

test('a known failed check mixed with an inconclusive check never starts a follow-up', async (t) => {
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig(config) {
      tracked(config);
      config.checks.push({
        ...config.checks[0],
        id: 'uncertain',
        command: [process.execPath, '-e', 'process.stdout.write(\'<testsuite tests="0"/>\')'],
      });
    },
  });
  const contract = JSON.parse(await readFile(f.contractPath, 'utf8'));
  contract.obligations[0].checks.push('uncertain');
  await json(f.contractPath, contract);
  // A new exact baseline is needed for the revised declared check plan.
  const preview = await f.bridge.prepare('change', {
    session: f.state.session,
    source: 'main',
    scenario: 'primary',
    locale: 'zh-CN',
  });
  await f.bridge.start('change', preview.input);
  const base = await until(async () => {
    const row = await f.bridge.inspect('change', preview.input.id);
    return row.state === 'completed' ? row : null;
  });
  const value = await f.input({ work: base.continuationBasis });
  const offered = await f.repairs.availability('change', value.input);
  const submitted = {
    ...value,
    verification: offered.verification.selection,
    repairPolicy: offered.repairPolicy.selection,
  };
  await f.repairs.start('change', submitted);
  const done = await terminal(f, submitted.id);
  assert.equal(done.cycle.stop.code, 'verification-unconfirmed');
  assert.equal(done.cycle.round, 1);
  assert.equal(f.state.starts, 3);
});

test('ordinary exit-code compilation failures can continue without requiring a JUnit report', async (t) => {
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig(config) {
      tracked(config);
      config.checks[0].result = { format: 'exit-code' };
    },
  });
  const submitted = await input(f);
  f.state.hold = true;
  await f.repairs.start('change', submitted);
  await until(() => f.state.starts === 2);
  f.complete();
  await until(() => f.state.starts === 3);
  await put(join(f.root, 'src/input.txt'), 'repaired');
  f.complete();
  const done = await terminal(f, submitted.id);
  assert.equal(done.cycle.state, 'finished');
  assert.equal(done.cycle.round, 2);
});

test('a changed feedback version during follow-up preparation stops before another native send', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const submitted = await input(f);
  let updated = false;
  const published = deferred();
  f.state.beforeRead = async () => {
    if (f.state.starts !== 2 || updated) return;
    updated = true;
    await updateFeedback(f.root, 'change', submitted.input.id, {
      expectedSequence: 1,
      state: 'investigating',
      actor: 'fixture',
      summary: 'New observation changes the problem',
      next: 'Read this version',
      references: [],
    });
    published.resolve();
  };
  await f.repairs.start('change', submitted);
  // This case observes the completed new feedback version. Do not race its
  // intentional temporary publication file with unrelated archive navigation.
  await within(published.promise);
  const done = await terminal(f, submitted.id);
  assert.equal(updated, true);
  assert.equal(done.cycle.stop.code, 'feedback-changed');
  assert.equal(done.cycle.state, 'stopped');
  assert.equal(f.state.starts, 2);
  assert.equal(await count(f), '1');
});

test('the cumulative deadline requests interruption and never starts checks or another native round', async (t) => {
  const acknowledged = deferred();
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig: tracked,
    afterAcknowledgement({ state }) {
      if (state.starts === 2) acknowledged.resolve();
    },
  });
  const submitted = await input(f, { maxDurationMs: 60000 });
  f.state.hold = true;
  const started = await f.repairs.start('change', submitted);
  await within(acknowledged.promise);
  const realNow = Date.now;
  try {
    // The budget includes preparation. Advance time only after the actual
    // native acknowledgement, so this case deterministically exercises expiry
    // during owned work instead of racing valid pre-dispatch expiry on slow CI.
    const offset = Date.parse(started.cycle.expiresAt) - realNow() + 1;
    Date.now = () => realNow() + offset;
    const done = await terminal(f, submitted.id);
    assert.equal(done.cycle.expiresAt, started.cycle.expiresAt);
    assert.equal(done.cycle.stop.code, 'deadline');
    assert.ok(['stopped', 'unknown'].includes(done.cycle.state));
    assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 1);
    await assert.rejects(count(f), { code: 'ENOENT' });
  } finally {
    Date.now = realNow;
  }
  await f.repairs.start('change', submitted);
  assert.equal(f.state.starts, 2);
});

test('cancel requires the exact parent digest and aborts its local check without consuming another round', async (t) => {
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig(config) {
      tracked(config);
      config.checks[0].command[2] += 'setInterval(()=>{},1000);';
    },
  });
  const submitted = await input(f);
  await f.repairs.start('change', submitted);
  await until(async () => {
    try {
      return await count(f);
    } catch {
      return false;
    }
  });
  const current = await f.repairs.inspect('change', submitted.id);
  await assert.rejects(f.repairs.cancel('change', submitted.id, '0'.repeat(64)), /does not match/);
  await f.repairs.cancel('change', submitted.id, current.requestDigest);
  const done = await terminal(f, submitted.id);
  assert.equal(done.cycle.stop.code, 'cancelled');
  assert.equal(done.cycle.round, 1);
  assert.equal(done.cycle.current.verification.result.checks[0].execution, 'interrupted');
  assert.equal(f.state.starts, 2);
  assert.equal(await count(f), '1');
});

test('a missing cycle terminal record is unknown on restart and cannot authorize another round', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const submitted = await input(f, { maxRounds: 2 });
  await f.repairs.start('change', submitted);
  const done = await terminal(f, submitted.id);
  assert.equal(done.cycle.round, 2);
  await rm(join(f.root, '.clinx/feedback-repairs/change', submitted.id, 'cycle-result.json'));
  const restored = feedbackRepairs(
    f.root,
    { enabled: () => true, turns: () => f.bridge },
    {
      enabled: () => true,
      executions: () => f.executions,
    },
  );
  try {
    assert.equal((await restored.start('change', submitted)).cycle.state, 'unknown');
    assert.equal(f.state.starts, 3);
    assert.equal(await count(f), '11');
  } finally {
    await restored.stop();
  }
});

test('an inspection begun before terminal publication never splices a later stopped owner into unknown', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const submitted = await input(f);
  await put(join(f.root, 'src/input.txt'), 'repaired');
  f.state.hold = true;
  await f.repairs.start('change', submitted);
  await until(() => f.state.starts === 2);
  const context = new AsyncLocalStorage();
  const seen = deferred(),
    release = deferred();
  const path = join(f.root, '.clinx/feedback-repairs/change', submitted.id, 'cycle-result.json');
  const original = fsPromises.lstat;
  let held = false;
  fsPromises.lstat = async (file, ...args) => {
    try {
      return await original(file, ...args);
    } catch (error) {
      if (file === path && context.getStore() && !held && error.code === 'ENOENT') {
        held = true;
        seen.resolve();
        await release.promise;
      }
      throw error;
    }
  };
  syncBuiltinESMExports();
  let earlier;
  try {
    earlier = context.run(true, () => f.repairs.inspect('change', submitted.id));
    await within(seen.promise);
    f.complete();
    assert.equal((await terminal(f, submitted.id)).cycle.state, 'finished');
    release.resolve();
    const observed = await earlier;
    assert.notEqual(observed.cycle.state, 'unknown');
    assert.equal(observed.cycle.stop, null);
  } finally {
    release.resolve();
    fsPromises.lstat = original;
    syncBuiltinESMExports();
    await earlier;
  }
  assert.equal((await terminal(f, submitted.id)).cycle.state, 'finished');
});

test('cancel and deadline during terminal publication preserve the single finished decision', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const maxDurationMs = 120000;
  const submitted = await input(f, { maxDurationMs });
  await put(join(f.root, 'src/input.txt'), 'repaired');
  const seen = deferred(),
    release = deferred();
  const path = join(f.root, '.clinx/feedback-repairs/change', submitted.id, 'cycle-result.json');
  const original = fsPromises.link;
  fsPromises.link = async (source, destination) => {
    const result = await original(source, destination);
    if (destination === path) {
      seen.resolve();
      await release.promise;
    }
    return result;
  };
  syncBuiltinESMExports();
  const realSetTimeout = globalThis.setTimeout,
    realNow = Date.now;
  const deadlines = [];
  try {
    // Retain the actual deadline callback. Advance that timer only after the
    // successful terminal archive is linked, not while preparing native work.
    globalThis.setTimeout = (callback, delay, ...args) => {
      const timer = realSetTimeout(callback, delay, ...args);
      if (delay > maxDurationMs / 2 && delay <= maxDurationMs)
        deadlines.push({ callback, delay, args, timer });
      return timer;
    };
    let started;
    try {
      started = await f.repairs.start('change', submitted);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert.equal(deadlines.length, 1, 'capture the owner deadline, not a polling timer');
    assert.ok(deadlines[0].delay > 0);
    await within(seen.promise, 60000);
    const published = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(published.state, 'finished');
    assert.equal(published.stop.code, 'checks-supported');
    const cancelled = await f.repairs.cancel('change', submitted.id, started.requestDigest);
    assert.equal(cancelled.cycle.state, 'finished');
    assert.equal(cancelled.cycle.stop.code, 'checks-supported');
    const offset = Date.parse(started.cycle.expiresAt) - realNow() + 1;
    assert.ok(offset > 0, 'publication must precede expiry');
    Date.now = () => realNow() + offset;
    clearTimeout(deadlines[0].timer);
    deadlines[0].callback(...deadlines[0].args);
    const afterDeadline = await f.repairs.inspect('change', submitted.id);
    assert.equal(afterDeadline.cycle.state, 'finished');
    assert.equal(afterDeadline.cycle.stop.code, 'checks-supported');
    assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 0);
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
    release.resolve();
    fsPromises.link = original;
    syncBuiltinESMExports();
  }
  const done = await terminal(f, submitted.id, 30000);
  assert.equal(done.cycle.state, 'finished');
  assert.equal(done.cycle.stop.code, 'checks-supported');
});

test('an unavailable preparation snapshot remains unconfirmed after a later checkout read succeeds', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const { submitted } = await gitBaseline(f);
  const acquire = f.bridge.acquireDelegation;
  let unavailable = false;
  f.bridge.acquireDelegation = (...args) => {
    const lease = acquire(...args);
    return {
      ...lease,
      async prepare(...parameters) {
        const prepared = await lease.prepare(...parameters);
        assert.equal(prepared.checkout.state, 'observed');
        unavailable = true;
        // A bounded preparation read can fail although the next fresh guard
        // succeeds. That later observation cannot repair the earlier snapshot.
        return { ...prepared, checkout: { state: 'unavailable' } };
      },
    };
  };
  await f.repairs.start('change', submitted);
  const done = await terminal(f, submitted.id, 30000);
  assert.equal(unavailable, true);
  assert.equal(done.cycle.state, 'stopped');
  assert.equal(done.cycle.stop.code, 'scope-unconfirmed');
  assert.equal(done.cycle.round, 1);
  assert.equal(f.state.starts, 2, 'an unavailable prepared snapshot cannot dispatch repair');
  await assert.rejects(count(f), { code: 'ENOENT' });
});

test('unreadable checkout metadata blocks the next repair without falsely declaring a branch change', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const { submitted } = await gitBaseline(f);
  let unreadable = false;
  f.state.beforeRead = async () => {
    if (f.state.starts !== 3 || unreadable) return;
    unreadable = true;
    await rm(join(f.root, '.git/HEAD'));
  };
  await f.repairs.start('change', submitted);
  let done;
  try {
    // The existing fixture authorizes 60s of execution. Observe that budget
    // plus terminal publication, rather than expiring halfway through it.
    done = await terminal(f, submitted.id, submitted.repairPolicy.maxDurationMs + 15000);
  } catch (error) {
    const latest = await f.repairs.inspect('change', submitted.id);
    throw new Error(
      `${error.message}; ${JSON.stringify({
        starts: f.state.starts,
        unreadable,
        state: latest.state,
        issue: latest.issue,
        cycle: { state: latest.cycle.state, round: latest.cycle.round, stop: latest.cycle.stop },
        calls: f.calls.slice(-12).map((call) => call.method),
      })}`,
      { cause: error },
    );
  }
  assert.equal(unreadable, true, JSON.stringify({ starts: f.state.starts, stop: done.cycle.stop }));
  assert.equal(done.cycle.state, 'stopped');
  assert.equal(done.cycle.stop.code, 'scope-unconfirmed');
  assert.equal(done.cycle.round, 2);
  assert.equal(f.state.starts, 3);
  assert.equal(await count(f), '1');
});

test('switching to a different branch with identical bytes during follow-up preparation blocks send', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const { git, submitted } = await gitBaseline(f);
  let switched = false;
  f.state.beforeRead = async () => {
    if (f.state.starts !== 3 || switched) return;
    switched = true;
    git('switch', '-qc', 'different-target');
  };
  await f.repairs.start('change', submitted);
  const done = await terminal(f, submitted.id, 30000);
  assert.equal(
    switched,
    true,
    JSON.stringify({
      starts: f.state.starts,
      state: done.state,
      issue: done.issue,
      cycle: { state: done.cycle.state, round: done.cycle.round, stop: done.cycle.stop },
      verification: done.cycle.current.verification,
      calls: f.calls.slice(-12).map((call) => call.method),
    }),
  );
  assert.equal(done.cycle.state, 'stopped');
  assert.equal(done.cycle.stop.code, 'scope-changed');
  assert.equal(done.cycle.round, 2);
  assert.equal(f.state.starts, 3);
  assert.equal(await count(f), '1');
});

test('new commits on the original branch are allowed during each authorized repair', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: tracked });
  const { git, submitted } = await gitBaseline(f);
  f.state.hold = true;
  const started = await f.repairs.start('change', submitted);
  // All waits share the original run expiry plus terminal publication time;
  // reaching another phase never renews this observation window or execution.
  const observationExpiresAt = Date.parse(started.cycle.expiresAt) + 15000;
  assert.ok(Number.isFinite(observationExpiresAt));
  await gitStarts(f, submitted, 3, observationExpiresAt);
  git('commit', '--allow-empty', '-qm', 'First repair');
  f.complete();
  await gitStarts(f, submitted, 4, observationExpiresAt);
  await put(join(f.root, 'src/input.txt'), 'repaired');
  git('add', 'src/input.txt');
  git('commit', '-qm', 'Second repair');
  f.complete();
  const done = await terminal(f, submitted.id, Math.max(0, observationExpiresAt - Date.now()));
  assert.equal(done.cycle.state, 'finished', JSON.stringify(done.cycle.stop));
  assert.equal(done.cycle.round, 2);
  assert.equal(done.cycle.current.operation.request.checkout.branch, 'original');
  assert.equal(await count(f), '11');
});
