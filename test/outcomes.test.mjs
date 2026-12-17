import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  linkSync,
  statSync,
  truncateSync,
} from 'node:fs';
import { outcomesCommand, checkReservations } from '../dist/outcomes/commands.js';
import { Exercise, exportReservationExample } from '../dist/outcomes/runtime.js';
import { Unconfirmed, execution, diagnose } from '../dist/outcomes/diagnostics.js';

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), 'clinx-room-project-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'original');
}

function context(report) {
  const { verdict, failure, npmSteps, timing } = report;
  return JSON.stringify({ verdict, failure, npmSteps, timing });
}

test('the clean offline package handles contention, restart and independent credit deliveries', async (t) => {
  const target = project(t);
  const result = await outcomesCommand(['example', target]);
  await assert.rejects(outcomesCommand(['example', target]), /new destination/);
  const before = statSync(target).mtimeMs;
  const report = await outcomesCommand(['check', '--project', target]);
  assert.equal(report.failure, null, context(report));
  assert.equal(statSync(target).mtimeMs, before);
  assert.deepEqual(
    report.npmSteps.map((s) => [s.operation, s.budgetMs, s.state, s.exitCode]),
    [
      ['npm pack', 20000, 'completed', 0],
      ['npm install', 20000, 'completed', 0],
    ],
  );
  assert.equal(report.verdict, 'partial');
  assert.equal(report.browser, 'unobserved');
  assert.equal(report.acceptance, 'unassessed');
  assert.equal(report.effect, 'unassessed');
  assert.equal(report.installation.source, result.digest);
  assert.match(report.installation.installed, /^[0-9a-f]{64}$/);
  assert.notEqual(report.instances[0], report.instances[1]);
  assert.equal(report.checks.length, 14);
  assert.ok(
    report.checks.some(
      (item) => item.name === 'message loss with two independent cancellation sources',
    ),
  );
  assert.equal(report.verification, 'public-adapter');
  assert.equal(new Set(report.instances).size, 5);
  assert.equal(report.timing[0].outcome, 'within-window');
  assert(report.observations.every((o) => o.persistedDigest === null));
});

test('project preflight rejects unusable inputs before npm or application startup', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const manifest = join(target, 'package.json');
  const original = JSON.parse(readFileSync(manifest, 'utf8'));
  async function rejected(code, options = {}) {
    const files = readdirSync(target);
    const report = await checkReservations({ project: target, ...options });
    assert.equal(report.verdict, 'failed', context(report));
    assert.equal(report.failure.code, code, context(report));
    assert.equal(report.failure.phase, 'fresh installation');
    assert.deepEqual(report.npmSteps, []);
    assert.equal(report.serviceProcesses, 0);
    assert.deepEqual(report.checks, []);
    assert.deepEqual(readdirSync(target), files);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|clinx-room-project-/);
  }
  await rejected('NOT_READY', { browser: target });
  writeFileSync(manifest, '{PRIVATE');
  await rejected('MANIFEST');
  writeFileSync(manifest, JSON.stringify({ ...original, dependencies: { PRIVATE: 'file:..' } }));
  await rejected('DEPENDENCIES');
  writeFileSync(manifest, JSON.stringify(original));
  const linked = join(target, 'PRIVATE');
  symlinkSync(manifest, linked);
  await rejected('PROJECT_ENTRY');
  rmSync(linked);
  linkSync(manifest, linked);
  await rejected('PROJECT_ENTRY');
  rmSync(linked);
  writeFileSync(linked, '');
  truncateSync(linked, 8 * 1024 * 1024 + 1);
  await rejected('PROJECT_LIMIT');
  rmSync(linked);
  rmSync(join(target, 'worker.mjs'));
  await rejected('ENTRYPOINT');
});

test('a temporary directory alias into the source tree is refused without writing there', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const before = statSync(target).mtimeMs;
  const alias = target + '-alias';
  symlinkSync(target, alias, 'dir');
  const prior = process.env.TMPDIR;
  try {
    process.env.TMPDIR = alias;
    const result = await checkReservations({ project: target });
    assert.equal(result.failure?.kind, 'unknown', context(result));
    assert.match(result.failure.detail, /outside the project/);
    assert.deepEqual(result.npmSteps, []);
    assert.equal(statSync(target).mtimeMs, before);
  } finally {
    if (prior === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prior;
  }
});

test('an interrupted installation retains only bounded runner facts and cannot prove message loss', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const output = 'PRIVATE'.repeat(10000);
  t.mock.method(Exercise.prototype, 'install', async function () {
    const step = execution('npm install', 20000, performance.now() - 20000, {
      state: 'timed-out',
      exitCode: null,
      signal: 'SIGTERM',
      bytes: output.length,
      reason: output,
      stdout: output,
      stderr: output,
    });
    this.npmSteps.push(step);
    throw new Unconfirmed(step);
  });
  const result = await checkReservations({ project: target });
  assert.equal(result.verdict, 'failed');
  assert.equal(result.failure.kind, 'unknown');
  assert.equal(result.failure.phase, 'fresh installation');
  assert.equal(result.failure.execution.operation, 'npm install');
  assert.equal(result.failure.execution.state, 'timed-out');
  assert.equal(result.failure.execution.budgetMs, 20000);
  assert(result.failure.execution.elapsedMs >= 20000);
  assert.equal(result.failure.execution.outputBytes, output.length);
  assert.equal(result.failure.execution.signal, 'SIGTERM');
  assert.deepEqual(result.npmSteps, [result.failure.execution]);
  assert.deepEqual(result.timing, []);
  assert.deepEqual(result.observations, []);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|clinx-room-project-/);
  assert(context(result).length < 1024);
});

test('a timed-out state request and a malformed reply carry different evidence', async (t) => {
  const run = new Exercise(project(t));
  run.instance = 'unit-test';
  const timeout = t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 5000);
    return AbortSignal.abort();
  });
  const request = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('PRIVATE');
  });
  await assert.rejects(run.request(0, 'state'), (error) => {
    const failure = diagnose(error, 'observing state', 5000);
    assert.equal(failure.kind, 'unknown');
    assert.equal(failure.execution.operation, 'GET /api/state');
    assert.equal(failure.execution.state, 'timed-out');
    assert.equal(failure.execution.budgetMs, 5000);
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE/);
    return true;
  });
  timeout.mock.restore();
  request.mock.mockImplementation(
    async () => new Response('{PRIVATE', { headers: { 'x-room-instance': run.instance } }),
  );
  await assert.rejects(run.request(0, 'state'), (error) => {
    const failure = diagnose(error, 'observing state', 50);
    assert.equal(failure.kind, 'mismatch');
    assert.match(failure.detail, /GET .*state.*invalid JSON.*HTTP 200/);
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE/);
    return true;
  });
});

test('a changed source no longer supports the installed result', (t) => {
  const target = project(t);
  const { digest } = exportReservationExample(target);
  const exercise = new Exercise(target);
  exercise.verifySource(target, digest);
  writeFileSync(join(target, 'worker.mjs'), 'changed');
  assert.throws(() => exercise.verifySource(target, digest), { code: 'SOURCE_CHANGED' });
});

test('a work brief can be given to a builder without copying the reference implementation', async () => {
  const brief = await outcomesCommand(['brief']);
  assert.equal(brief.id, 'room-booking/v2');
  assert.equal(brief.policy.credits, 2);
  assert.match(brief.briefZh, /空目录/);
  assert(brief.adapter.workerModes.includes('crash'));
});
test('the recurring consumer repairs lost deliveries after restart and matches durable records', async () => {
  const report = await checkReservations();
  assert.equal(report.failure, null, JSON.stringify(report.failure));
  assert.equal(report.verdict, 'partial');
  assert.equal(report.verification, 'public-adapter-and-read-only-sqlite');
  assert.deepEqual(
    report.queueEvidence.map((stage) => stage.deliveryCount),
    [2, 3, 3, 4, 0, 0, 0],
  );
  assert.deepEqual(report.queueEvidence[1].ids, report.queueEvidence[2].ids);
  assert.deepEqual(report.queueEvidence[0].causes, ['expiry', 'member']);
  assert(report.observations.every((o) => o.persistedDigest?.length === 64));
  assert(report.observations.some((o) => o.status === 'cancelling' && o.remaining === 0));
  assert.deepEqual(
    report.timing.map((entry) => entry.outcome),
    ['within-window', 'within-window'],
  );
});
test('an unsupported offset reports the actual HTTP rejection without claiming an overlap was committed', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const file = join(target, 'store.mjs');
  const original = readFileSync(file, 'utf8');
  const mutant = original.replace(
    'function time(value) {',
    "function time(value) { if(String(value).endsWith('+01:00'))return NaN;",
  );
  assert.notEqual(original, mutant);
  writeFileSync(file, mutant);
  const report = await checkReservations({ project: target });
  assert.equal(report.verdict, 'failed');
  assert.match(report.failure.detail, /HTTP 409 busy.*HTTP 400/, context(report));
  assert.doesNotMatch(report.failure.detail, /allowed/i);
});
test('equivalent cancellation intents may coalesce but a crash must still preserve the pending delivery', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const file = join(target, 'store.mjs'),
    original = readFileSync(file, 'utf8');
  const coalesced = original.replace(
    'const event = randomUUID();',
    "if(row.state==='cancelling')return [202,{state:row.state}]; const event = randomUUID();",
  );
  assert.notEqual(original, coalesced);
  writeFileSync(file, coalesced);
  const correct = await checkReservations({ project: target });
  assert.equal(correct.verdict, 'partial', JSON.stringify(correct.failure));
  const broken = coalesced.replace(
    'if (crash) process.exit(57);',
    "if(crash){run('DELETE FROM queue WHERE message=?',row.message);process.exit(57)}",
  );
  assert.notEqual(broken, coalesced);
  writeFileSync(file, broken);
  const failed = await checkReservations({ project: target });
  assert.equal(failed.verdict, 'failed');
  assert.match(failed.failure.detail, /Expected 3 distinct redeliveries/, context(failed));
});
const controls = [
  ['unlimited credits', 'credits(owner) < 1', 'false', /credit exhaustion/, /no-credit.*HTTP 201/],
  [
    'premature release',
    "room=? AND state!='cancelled' AND start<?",
    "room=? AND state='booked' AND start<?",
    /member and scheduler/,
    /Pending room was released early/,
  ],
  [
    'invalid alternative duration',
    'end: iso(next + end - start)',
    'end: iso(next)',
    /concurrent partial overlap/,
    /exactly one success and the next available time/,
  ],
  [
    'crash with premature acknowledgement',
    'if (crash) process.exit(57);',
    "if(crash){run('DELETE FROM queue WHERE message=?',row.message);process.exit(57)}",
    /redelivery/,
    /Expected 4 distinct redeliveries.*Observed 3 deliveries/,
  ],
  // The ledger's uniqueness constraint still prevents a second credit. Observe the reverse
  // worker's nonzero exit without counting a timeout as detection or claiming a second refund.
  [
    'dropped duplicate prevention',
    "WHERE id=? AND state='cancelling'",
    'WHERE id=?',
    /redelivery/,
    /worker reverse returned failed/,
    'unknown',
  ],
  [
    'overlap',
    'const busy = overlap(room, start, end);',
    'const busy = null;',
    /concurrent partial overlap/,
    /exactly one success and the next available time/,
  ],
  [
    'isolated per-process memory',
    "join(folder, 'rooms.sqlite')",
    "':memory:'",
    /concurrent partial overlap/,
    /exactly one success and the next available time/,
  ],
  [
    'restart corruption',
    'const get = (sql,',
    `db.exec("UPDATE bookings SET room='Willow'");const get = (sql,`,
    /restart/,
    /Confirmed reservation differs/,
  ],
  [
    'ownership',
    "cause === 'member' && row.owner !== owner",
    'false',
    /owner boundary/,
    /requires HTTP 403.*HTTP 202/,
  ],
  [
    'lost message',
    'for (const row of lost) publish(row.event);',
    'void lost;',
    /message loss with two independent cancellation sources/,
    /zero republished intents.*Reported 2/,
  ],
];
for (const [name, original, mutant, phase, detail, kind = 'mismatch'] of controls) {
  test('the same black-box judge rejects a broken ' + name + ' implementation', async (t) => {
    const target = project(t);
    exportReservationExample(target);
    const file = join(target, 'store.mjs');
    const src = readFileSync(file, 'utf8');
    assert.ok(src.includes(original), 'negative control is stale');
    writeFileSync(file, src.replace(original, mutant));
    const report = await checkReservations({ project: target });
    const diagnosis =
      name + ' expected ' + phase + ' and ' + detail + '. Observed ' + context(report);
    assert.equal(report.verdict, 'failed', diagnosis);
    assert.match(report.failure.phase, phase, diagnosis);
    assert.equal(report.failure.kind, kind, diagnosis);
    assert.match(report.failure.detail, detail, diagnosis);
    if (kind === 'unknown') assert.equal(report.failure.execution.exitCode, 1, diagnosis);
  });
}
test('missing packaged dependency and unrecognized options do not pass', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const pkg = join(target, 'package.json');
  const manifest = JSON.parse(readFileSync(pkg, 'utf8'));
  manifest.files = manifest.files.filter((name) => name !== 'store.mjs');
  writeFileSync(pkg, JSON.stringify(manifest));
  const result = await checkReservations({ project: target });
  assert.equal(result.verdict, 'failed');
  assert.equal(result.instances.length, 0);
  assert.equal(result.failure.kind, 'unknown', context(result));
  assert.equal(result.failure.execution?.operation, 'server startup', context(result));
  assert.equal(result.failure.execution.state, 'failed', context(result));
  assert.equal(result.failure.execution.exitCode, 1, context(result));
  assert.doesNotMatch(
    JSON.stringify(result),
    /ERR_MODULE_NOT_FOUND|clinx-reservations-|store\.mjs/,
  );
  await assert.rejects(outcomesCommand(['check', '--force']));
});
const browser = process.env.CLINX_TEST_OUTCOMES_BROWSER;
test(
  'a duplicate cancellation with an idempotent server is still a browser failure',
  { skip: browser ? false : 'Set CLINX_TEST_OUTCOMES_BROWSER to a trusted Chromium executable' },
  async (t) => {
    const target = project(t);
    exportReservationExample(target);
    const file = join(target, 'screen.mjs');
    const src = readFileSync(file, 'utf8');
    assert.match(src, /retry\.onclick = /);
    writeFileSync(
      file,
      src.replace(
        /retry\.onclick = \(\) => \{/,
        "retry.onclick = () => { if(pending()?.kind==='cancel')void request('cancel',pending().input);",
      ),
    );
    const report = await checkReservations({ project: target, browser });
    assert.equal(report.verdict, 'failed');
    assert.match(report.failure.detail, /repeated a committed cancellation/, context(report));
  },
);
test('a progress line mixed into worker stdout invalidates an otherwise valid receipt', async (t) => {
  const target = project(t);
  exportReservationExample(target);
  const file = join(target, 'worker.mjs');
  writeFileSync(file, "console.log('progress');\n" + readFileSync(file, 'utf8'));
  const r = await checkReservations({ project: target });
  assert.equal(r.verdict, 'failed');
  assert.match(r.failure.detail, /one JSON worker result/, context(r));
});
