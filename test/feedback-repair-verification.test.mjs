import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fsPromises, { readFile, readdir, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put, xml } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { feedbackRepairs } from '../dist/feedback-repair.js';
import { readFeedback } from '../dist/feedback-store.js';
import { updateFeedback } from '../dist/feedback.js';
import { saveCandidate } from '../dist/experience-candidates.js';

const marker = 'repair-verification-count.txt';
async function waitBarrier(barrier) {
  let timer;
  try {
    await Promise.race([
      barrier,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Publication barrier was not reached')), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function checkedConfig(output = xml, tail = '') {
  return (config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      `require('node:fs').appendFileSync(${JSON.stringify(marker)}, '1');process.stdout.write(${JSON.stringify(output)});${tail}`,
    ];
  };
}
async function selected(f) {
  const input = await f.input();
  const available = await f.repairs.availability('change', input.input);
  assert.equal(available.available, true);
  assert.equal(available.verification.available, true, JSON.stringify(available));
  input.verification = available.verification.selection;
  return input;
}
const finished = (f, id) =>
  until(async () => {
    const view = await f.repairs.inspect('change', id);
    return ['finished', 'not-started', 'unknown'].includes(view.verification.state) ? view : null;
  });
const count = (f) => readFile(join(f.root, marker), 'utf8');

// Only the native protocol is simulated. These assertions execute the registered
// Node command through the real runner and inspect its real archived receipt.
test('candidate feedback can repair but cannot authorize unbound automatic successor checks', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const bytes = await readFile(join(f.root, 'src/input.txt'));
  await put(join(f.root, 'artifacts/result.txt'), 'original candidate');
  const saved = await saveCandidate(f.root, 'change', {
    version: 1,
    id: randomUUID(),
    title: 'Original candidate',
    producer: {
      kind: 'work',
      id: f.original.request.input.id,
      requestDigest: sha256(canonical(f.original.request)),
    },
    components: [
      {
        id: 'web',
        title: 'Web',
        build: {
          identity: 'first-build',
          inputs: [
            {
              source: 'main',
              scope: 'source',
              files: [{ path: 'src/input.txt', sha256: sha256(bytes) }],
            },
          ],
          configuration: [],
          records: ['result'],
        },
        artifacts: ['web'],
        dependsOn: [],
      },
    ],
    originals: [
      { id: 'result', path: 'artifacts/result.txt', description: 'Original candidate bytes' },
    ],
    artifacts: [{ id: 'web', kind: 'local', original: 'result' }],
    entries: [],
    limitations: [],
  });
  const scenarioInput = await f.input();
  const scenarioAvailability = await f.repairs.availability('change', scenarioInput.input);
  assert.equal(scenarioAvailability.verification.available, true);
  const input = await f.input({
    origin: { kind: 'candidate', id: saved.id, digest: saved.digest, component: 'web' },
  });
  const available = await f.repairs.availability('change', input.input);
  assert.equal(available.available, true, JSON.stringify(available));
  assert.equal(available.verification.available, false);
  assert.match(available.verification.reason, /explicitly selected successor/);
  assert.equal(available.repairPolicy.available, false);
  const forced = { ...input, verification: scenarioAvailability.verification.selection };
  await assert.rejects(f.repairs.start('change', forced), /explicitly selected successor/);
  assert.equal(f.state.starts, 1, 'no native work dispatched for invalid automatic-check request');
  await assert.rejects(count(f), { code: 'ENOENT' });
  await f.repairs.start('change', input);
  const done = await f.settled(input.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.verification.state, 'not-selected');
  assert.equal(f.state.starts, 2, 'ordinary feedback repair is still available');
  await assert.rejects(count(f), { code: 'ENOENT' });
  assert.equal((await readFeedback(f.root, 'change', input.input.id)).recordedState, 'open');
});

test('one selected repair actually checks once, links exact work and restores without replay', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  assert.equal(input.verification.executionBoundary, 'local-process');
  await f.repairs.start('change', input);
  const done = await finished(f, input.id);
  assert.equal(done.state, 'completed');
  assert.equal(done.verification.state, 'finished', JSON.stringify(done.verification));
  assert.equal(done.verification.delivery.receipt.verdict.decision, 'supported');
  assert.equal(done.verification.result.checks[0].observation, 'pass');
  assert.equal(done.verification.work.id, input.id);
  assert.equal(done.verification.work.digest, sha256(canonical(done.operation.request)));
  assert.notEqual(done.verification.work.digest, done.operation.continuationBasis.digest);
  assert.equal(await count(f), '1');
  assert.equal((await readFeedback(f.root, 'change', input.input.id)).recordedState, 'open');
  const rows = await f.repairs.list('change');
  assert.equal(rows.records.length, 1);
  assert.equal(rows.records[0].activeFeedback, true);
  assert.equal(rows.records[0].feedbackId, input.input.id);
  assert.equal(rows.records[0].verification.delivery.receipt.verdict.decision, 'supported');
  const restarted = feedbackRepairs(
    f.root,
    { enabled: () => false, turns: () => f.bridge },
    {
      enabled: () => false,
      executions: () => f.executions,
    },
  );
  t.after(() => restarted.stop());
  await restarted.start('change', input);
  await restarted.inspect('change', input.id);
  assert.equal(await count(f), '1');
  assert.equal(f.state.starts, 2);
});

test('old repair input never acquires new automatic check authority', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await f.input();
  await f.repairs.start('change', input);
  const done = await f.settled(input.id);
  assert.equal(done.verification.state, 'not-selected');
  await assert.rejects(count(f), { code: 'ENOENT' });
  const available = await f.repairs.availability('change', input.input);
  await assert.rejects(
    f.repairs.start('change', { ...input, verification: available.verification.selection }),
    /different input/,
  );
});

for (const [name, output, observation] of [
  [
    'failure',
    '<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure>real failure</failure></testcase></testsuite>',
    'fail',
  ],
  ['zero tests', '<testsuite tests="0"/>', 'inconclusive'],
  ['malformed report', 'not XML', 'inconclusive'],
])
  test(`real ${name} is preserved and never becomes successful delivery`, async (t) => {
    const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig(output) });
    const input = await selected(f);
    await f.repairs.start('change', input);
    const done = await finished(f, input.id);
    assert.equal(done.verification.state, 'finished');
    assert.equal(done.verification.result.checks[0].observation, observation);
    assert.notEqual(done.verification.delivery.receipt.verdict.decision, 'supported');
    assert.equal((await readFeedback(f.root, 'change', input.input.id)).recordedState, 'open');
    assert.equal(await count(f), '1');
  });

test('source edits during repair remain checkable and later edits make that receipt stale', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  f.state.hold = true;
  await f.repairs.start('change', input);
  await until(() => f.state.starts === 2);
  await put(join(f.root, 'src/input.txt'), 'Actual repaired source');
  f.complete();
  const done = await finished(f, input.id);
  assert.equal(done.verification.delivery.receipt.verdict.applicability, 'current');
  assert.equal(done.verification.delivery.receipt.verdict.decision, 'supported');
  await put(join(f.root, 'src/input.txt'), 'New source after this check');
  const after = await f.repairs.inspect('change', input.id);
  assert.equal(after.verification.result.checks[0].observation, 'pass');
  assert.equal(after.verification.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(after.verification.delivery.receipt.verdict.decision, 'supported');
});

for (const changed of ['task', 'check', 'feedback', 'enabled'])
  test(`${changed} change while repairing stops verification without running project commands`, async (t) => {
    const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
    const input = await selected(f);
    f.state.hold = true;
    await f.repairs.start('change', input);
    await until(() => f.state.starts === 2);
    if (changed === 'task') {
      const contract = JSON.parse(await readFile(f.contractPath, 'utf8'));
      contract.outcome += ' Changed requirement';
      await json(f.contractPath, contract);
    } else if (changed === 'check') {
      const path = join(f.root, 'clinx.config.json');
      const config = JSON.parse(await readFile(path, 'utf8'));
      config.checks[0].timeoutMs = 12345;
      await json(path, config);
    } else if (changed === 'feedback') {
      await updateFeedback(f.root, 'change', input.input.id, {
        expectedSequence: 1,
        state: 'investigating',
        actor: 'fixture',
        summary: 'A newer observation needs review',
        next: 'Review this newer report',
        references: [],
      });
    } else f.state.checksEnabled = false;
    f.complete();
    const done = await finished(f, input.id);
    assert.equal(done.verification.state, 'not-started', JSON.stringify(done.verification));
    await assert.rejects(count(f), { code: 'ENOENT' });
  });

test('unknown native dispatch never starts verification or replays either operation', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  f.state.lost = true;
  await f.repairs.start('change', input);
  const done = await finished(f, input.id);
  assert.equal(done.state, 'unknown');
  assert.equal(done.verification.state, 'not-started');
  await f.repairs.start('change', input);
  assert.equal(f.state.starts, 2);
  await assert.rejects(count(f), { code: 'ENOENT' });
});

test('stopping a live local check cancels that operation and settles the repair owner', async (t) => {
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig: checkedConfig(xml, 'setInterval(()=>{},1000)'),
  });
  const input = await selected(f);
  await f.repairs.start('change', input);
  await until(async () => {
    try {
      return await count(f);
    } catch {
      return false;
    }
  });
  await f.repairs.stop();
  const done = await f.repairs.inspect('change', input.id);
  assert.equal(done.verification.state, 'finished');
  assert.equal(done.verification.result.checks[0].execution, 'interrupted');
  assert.notEqual(done.verification.delivery.receipt.verdict.decision, 'supported');
  assert.equal(await count(f), '1');
});

test('stop during execution publication cannot lose cancellation before active registration', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  let entered, release;
  const barrier = new Promise((resolve) => {
    entered = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  const unlink = fsPromises.unlink;
  let held = false;
  fsPromises.unlink = async (file) => {
    if (
      !held &&
      typeof file === 'string' &&
      file.startsWith(join(f.root, '.clinx/review-operations/change') + '/')
    ) {
      held = true;
      entered();
      await released;
    }
    return unlink(file);
  };
  syncBuiltinESMExports();
  try {
    await f.repairs.start('change', input);
    await waitBarrier(barrier);
    const stopping = f.repairs.stop();
    release();
    await stopping;
  } finally {
    release();
    fsPromises.unlink = unlink;
    syncBuiltinESMExports();
  }
  await assert.rejects(count(f), { code: 'ENOENT' });
  const done = await f.repairs.inspect('change', input.id);
  assert.equal(done.verification.state, 'not-started');
});

test('saved intent with missing execution archive becomes unknown and is never replayed', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  await f.repairs.start('change', input);
  const done = await finished(f, input.id);
  await rm(join(f.root, '.clinx/review-operations/change', done.verification.execution), {
    recursive: true,
  });
  const after = await f.repairs.start('change', input);
  assert.equal(after.verification.state, 'unknown');
  assert.equal(await count(f), '1');
  assert.equal(
    (await readdir(join(f.root, '.clinx/feedback-repairs/change', input.id))).includes(
      'verification.json',
    ),
    true,
  );
});

test('a mismatched receipt definition does not retain a supported delivery projection', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  await f.repairs.start('change', input);
  const done = await finished(f, input.id);
  const path = join(f.root, done.verification.result.receipt);
  const receipt = JSON.parse(await readFile(path, 'utf8'));
  receipt.definition.checks[0].timeoutMs += 1;
  await json(path, receipt);
  const after = await f.repairs.inspect('change', input.id);
  assert.equal(after.verification.result.receiptAvailable, false);
  assert.match(after.verification.issue, /identity mismatch/);
  assert.equal(after.verification.delivery, null);
});

test('feedback changed after verification preparation is checked again inside the runner lock', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  let entered, release;
  const barrier = new Promise((resolve) => {
    entered = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  const unlink = fsPromises.unlink;
  let held = false;
  fsPromises.unlink = async (file) => {
    if (
      !held &&
      typeof file === 'string' &&
      file.startsWith(join(f.root, '.clinx/review-operations/change') + '/')
    ) {
      held = true;
      entered();
      await released;
    }
    return unlink(file);
  };
  syncBuiltinESMExports();
  try {
    await f.repairs.start('change', input);
    await waitBarrier(barrier);
    await updateFeedback(f.root, 'change', input.input.id, {
      expectedSequence: 1,
      state: 'investigating',
      actor: 'fixture',
      summary: 'New evidence arrived after automatic verification preparation',
      next: 'Read this version before any new check',
      references: [],
    });
    release();
    const done = await finished(f, input.id);
    assert.equal(done.verification.state, 'not-started');
    assert.match(done.verification.issue, /Feedback version changed/);
  } finally {
    release();
    fsPromises.unlink = unlink;
    syncBuiltinESMExports();
  }
  await assert.rejects(count(f), { code: 'ENOENT' });
});

test('damaged check artifacts keep the recorded pass but withdraw current support', async (t) => {
  const f = await repairFixture(t, { checksEnabled: true, editConfig: checkedConfig() });
  const input = await selected(f);
  await f.repairs.start('change', input);
  const done = await finished(f, input.id);
  const path = join(f.root, done.verification.result.receipt);
  const receipt = JSON.parse(await readFile(path, 'utf8'));
  const artifact = receipt.checks[0].artifacts.find((item) => item.path.endsWith('.stdout'));
  assert.ok(artifact);
  await put(join(dirname(path), artifact.path), 'replaced output');
  const after = await f.repairs.inspect('change', input.id);
  assert.equal(after.verification.result.checks[0].observation, 'pass');
  assert.notEqual(after.verification.delivery.receipt.verdict.decision, 'supported');
});

test('bounded history cannot hide this owner’s completed repair with a running recheck', async (t) => {
  const f = await repairFixture(t, {
    checksEnabled: true,
    editConfig: checkedConfig(xml, 'setInterval(()=>{},1000)'),
  });
  const historyIds = [];
  for (let index = 0; index < 33; index++) {
    const historic = await f.input();
    await f.repairs.start('change', historic);
    assert.equal((await f.settled(historic.id)).state, 'completed');
    // Wait on the real bridge's delegation ownership, without another native
    // call or relying on a delay to infer that the owner's finally has run.
    await until(() => {
      try {
        const probe = f.bridge.acquireDelegation(randomUUID());
        probe.release();
        return true;
      } catch {
        return false;
      }
    });
    historyIds.push(historic.id);
  }
  const input = await selected(f);
  await f.repairs.start('change', input);
  await until(async () => {
    try {
      return await count(f);
    } catch {
      return false;
    }
  });
  const current = await f.repairs.inspect('change', input.id);
  assert.equal(current.state, 'completed');
  assert.equal(current.connected, false);
  assert.equal(current.verification.state, 'running');
  const directory = join(f.root, '.clinx/feedback-repairs/change');
  const opendir = fsPromises.opendir;
  let yielded = 0;
  fsPromises.opendir = async (...args) => {
    const opened = await opendir(...args);
    if (args[0] !== directory) return opened;
    const entries = [];
    for await (const entry of opened) entries.push(entry);
    // Reproduce a valid arbitrary filesystem order: every old record precedes
    // the current repair, which lies beyond the navigation window.
    entries.sort((a, b) =>
      a.name === input.id ? 1 : b.name === input.id ? -1 : a.name.localeCompare(b.name),
    );
    return {
      async *[Symbol.asyncIterator]() {
        for (const entry of entries) {
          yielded++;
          yield entry;
        }
      },
    };
  };
  syncBuiltinESMExports();
  try {
    const rows = await f.repairs.list('change');
    assert.equal(rows.truncated, true);
    assert.equal(rows.inspected, 33, '32 history reads plus one exact owner read');
    assert.equal(rows.records.length, 33);
    assert.equal(yielded, 33, 'history scan stops after detecting the 33rd entry');
    assert.equal(rows.currentOwner.truncated, false);
    assert.deepEqual(rows.currentOwner.records, [
      { id: input.id, requestDigest: current.requestDigest },
    ]);
    assert.ok(Number.isFinite(Date.parse(rows.currentOwner.observedAt)));
    assert.equal(rows.records.filter((row) => row.id === input.id).length, 1);
    assert.equal(rows.records.find((row) => row.id === input.id).verification.state, 'running');
    assert.ok(rows.records.some((row) => historyIds.includes(row.id) && row.state === 'completed'));
    assert.ok(rows.records.length <= 64);
  } finally {
    fsPromises.opendir = opendir;
    syncBuiltinESMExports();
  }
  const calls = f.state.starts;
  await f.repairs.stop();
  const restored = feedbackRepairs(
    f.root,
    { enabled: () => false, turns: () => f.bridge },
    {
      enabled: () => false,
      executions: () => f.executions,
    },
  );
  try {
    assert.deepEqual((await restored.list('change')).currentOwner.records, []);
    assert.equal(
      f.state.starts,
      calls,
      'a new owner never fabricates live ownership from archived files',
    );
  } finally {
    await restored.stop();
  }
});
