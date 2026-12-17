// Explicit, disposable team workload. No host, connection string or project is accepted.
import assert from 'node:assert/strict';
import { httpBursts } from './team-http-load.mjs';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs';
import { cpus, loadavg, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { TeamDatabase } from '../dist/storage/database.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { bytesHash, digest, newId } from '../dist/identity.js';

const [mode, ...extra] = process.argv.slice(2);
assert.ok(
  ['--smoke', '--medium', '--million'].includes(mode) && !extra.length,
  'Choose --smoke, --medium or --million',
);
const large = mode === '--million';
const units = large ? 4000 : mode === '--medium' ? 400 : 100,
  rounds = mode === '--smoke' ? 2 : 6;
const project = 'team',
  other = 'separate';
const start = performance.now();
const round = (n) => Math.round(n * 1000) / 1000;
function stats(data) {
  const sorted = [...data].sort((a, b) => a - b);
  const q = (p) => round(sorted[Math.ceil(p * sorted.length) - 1]);
  return { samples: data.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}
function build() {
  const modules = ['task', 'verify', 'schema', 'identity', 'storage/access', 'storage/database'];
  return digest(
    modules.map((id) => [
      id,
      bytesHash(readFileSync(new URL('../dist/' + id + '.js', import.meta.url))),
    ]),
  );
}
function serviceBuild() {
  return digest(
    ['../dist/server.js', '../dist/artifacts.js', './team-load.mjs', './team-http-load.mjs'].map(
      (p) => [p, bytesHash(readFileSync(new URL(p, import.meta.url)))],
    ),
  );
}
const before = build(),
  serviceBefore = serviceBuild();
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
  });
function guard(where, minimumGiB) {
  const { bavail, bsize } = statfsSync(where);
  assert.ok(!stopping, 'Team workload interrupted');
  assert.ok(performance.now() - start < 240000, 'Four minute time budget exhausted');
  assert.ok(
    bavail * bsize > minimumGiB * 2 ** 30,
    'Insufficient free space for the bounded workload',
  );
  assert.ok(loadavg()[0] < Math.max(8, cpus().length * 1.6), 'High host load. Retry later.');
}

const writer = (i) => 'operator-' + i;
const name = (i) => 'item-' + i;
const content = {
  label: 'preview',
  summary: 'Filtered group',
  configuration: digest('config'),
  components: [
    { id: 'app', source: digest('source'), recipe: digest('recipe'), artifact: digest('output') },
  ],
};
const goal = (executor) => ({
  title: 'Verify grouping',
  detail: 'Preserve the selection on page two',
  finish: 'preview',
  restrictions: [],
  executor,
  reviewer: null,
  freshnessSeconds: 3600,
  independent: true,
  checks: [
    {
      id: 'rows',
      when: 'Page two',
      expect: 'Selected group',
      subject: 'web',
      method: 'automated',
      category: 'required',
    },
  ],
  combinations: [
    {
      id: 'preview',
      environment: 'isolated',
      consumer: 'browser',
      data: 'local',
      checks: ['rows'],
    },
  ],
});
const target = (r) => ({
  work: r.work,
  rev: r.rev,
  expected: r.seq,
  candidate: r.candidate,
  window: r.window,
  requestId: newId(),
});
const note = (r) => ({
  ...target(r),
  type: 'feedback',
  issue: { check: 'rows', combination: 'preview', description: 'Check the last item' },
});
async function open(api, work, actor) {
  const r = await api.apply({
    type: 'open',
    work,
    expected: 0,
    goal: goal(actor),
    requestId: newId(),
  });
  return api.apply({
    type: 'deliver',
    work,
    expected: r.seq,
    rev: r.rev,
    content,
    requestId: newId(),
  });
}

async function createData(db, root, writerKeys, verifier) {
  const writers = writerKeys.map((key) => new Workspace(db, project, key));
  const judge = new Workspace(db, project, verifier);
  const receipts = [],
    recordTimes = [];
  let observations = 0;
  const started = performance.now();
  for (let i = 0; i < units; i++) {
    if (i % 16 === 0) {
      guard(root, large ? 3 : 1);
      await sleep(80);
    }
    const index = i % 20,
      work = name(i);
    const r = await open(writers[index], work, writer(index));
    const observedAt = Date.now();
    const items = Array.from({ length: 250 }, (_, k) => ({
      check: 'rows',
      combination: 'preview',
      outcome: 'pass',
      actual: 'Matched',
      route: work,
      reference: digest([work, k]),
      observedAt,
      loaded: [{ id: 'app', artifact: content.components[0].artifact }],
    }));
    const beforeRecord = performance.now();
    receipts.push(await judge.observe({ type: 'record', ...target(r), items }, 'adapter'));
    recordTimes.push(performance.now() - beforeRecord);
    observations += items.length;
  }
  const seedMs = round(performance.now() - started);
  assert.equal(recordTimes.length, units);
  assert.equal(observations, units * 250);
  const seed = {
    observations,
    recordCommands: recordTimes.length,
    recordTotalMs: round(recordTimes.reduce((sum, ms) => sum + ms, 0)),
    recordMs: stats(recordTimes),
  };
  // Audit every key in one read-only repeatable snapshot. The disposable
  // cluster uses --no-locale and the fixture IDs are ASCII. Leave both
  // exterior ranges open so even stray IDs outside the expected set fail.
  const auditStart = performance.now();
  const keys = Array.from({ length: units }, (_, i) => name(i)).sort();
  const bytes = await db.transact(project, false, async (tx) => {
    const size = 64;
    let total = 0;
    for (let i = 0; i < units; i += size) {
      guard(root, 1);
      const params = [project];
      let sql = 'SELECT work, COUNT(*) AS n FROM cx_observations WHERE project=$1';
      if (i) sql += ' AND work >= $' + params.push(keys[i]);
      if (i + size < units) sql += ' AND work < $' + params.push(keys[i + size]);
      const rows = await tx.rows(sql + ' GROUP BY work ORDER BY work', ...params);
      assert.deepEqual(
        rows.map((row) => row.work),
        keys.slice(i, i + size),
      );
      for (const row of rows) {
        assert.equal(+row.n, 250, row.work);
        total += +row.n;
      }
    }
    assert.equal(total, units * 250);
    const [meta] = await tx.rows('SELECT pg_database_size(current_database()) AS bytes');
    return +meta.bytes;
  });
  return { receipts, seed, seedMs, auditMs: round(performance.now() - auditStart), bytes };
}

// Give each transaction its own observer. Never replace methods on a shared pool
// or leased client. The ordinary TeamDatabase still runs every query and lock.
// Durations seen here include scheduling and pg response decoding.
function measureTransaction(db, fresh, samples, project, write, fn, scope) {
  const began = performance.now();
  const sample = { lockMs: 0, lockQueries: 0, callbackSqlMs: 0, callbackQueries: 0 };
  let entered, committing, releasing, queryStart;
  let pending = 0;
  const observed = Object.create(db);
  observed.pool = {
    async connect() {
      const requested = performance.now();
      const client = await db.pool.connect();
      sample.acquireMs = performance.now() - requested;
      sample.newConnection = fresh.delete(client);
      return {
        async query(sql, ...params) {
          const start = performance.now();
          if (sql === 'COMMIT') {
            committing = start;
            sample.callbackMs = start - entered;
            return client.query(sql, ...params);
          }
          if (entered === undefined) {
            const reply = await client.query(sql, ...params);
            const elapsed = performance.now() - start;
            if (sql.startsWith('BEGIN')) sample.beginMs = elapsed;
            else if (sql.includes('pg_advisory_xact_lock')) {
              sample.lockMs += elapsed;
              sample.lockQueries++;
            }
            return reply;
          }
          // Count overlapping SQL waits once. Do not infer CPU time by subtraction.
          sample.callbackQueries++;
          if (pending++ === 0) queryStart = start;
          try {
            return await client.query(sql, ...params);
          } finally {
            if (--pending === 0) sample.callbackSqlMs += performance.now() - queryStart;
          }
        },
        release(destroy) {
          releasing = performance.now();
          client.release(destroy);
        },
      };
    },
  };
  return observed
    .transact(
      project,
      write,
      (tx) => {
        entered = performance.now();
        sample.entryMs = entered - began;
        return fn(tx);
      },
      scope,
    )
    .then((result) => {
      const end = performance.now();
      sample.commitMs = releasing - committing;
      sample.releaseMs = end - releasing;
      sample.totalMs = end - began;
      sample.callbackOtherMs = sample.callbackMs - sample.callbackSqlMs;
      assert.ok(sample.callbackQueries > 0 && !pending);
      assert.ok(Number.isFinite(sample.beginMs));
      assert.equal(sample.lockQueries, write ? 2 : 0);
      samples.push(sample);
      return result;
    });
}

function profile(samples) {
  const metrics = {};
  for (const key of Object.keys(samples[0])) {
    if (key === 'newConnection') continue;
    const values = samples.map((s) => s[key]);
    assert.ok(
      values.every((v) => Number.isFinite(v) && v >= 0),
      key,
    );
    metrics[key] = stats(values);
  }
  // Percentiles of different phases are not additive. Preserve one real tail
  // transaction so a high pool wait can be distinguished from a slow query.
  const slowest = samples.reduce((a, b) => (a.totalMs > b.totalMs ? a : b));
  const acquire = (fresh) => {
    const values = samples.filter((s) => s.newConnection === fresh).map((s) => s.acquireMs);
    return values.length ? stats(values) : null;
  };
  return {
    ...metrics,
    newConnectionAcquireMs: acquire(true),
    reusedConnectionAcquireMs: acquire(false),
    slowest: Object.fromEntries(
      Object.entries(slowest).map(([key, value]) => [
        key,
        typeof value === 'number' ? round(value) : value,
      ]),
    ),
  };
}

async function burst(db, ...args) {
  const fresh = new WeakSet();
  const connected = (client) => fresh.add(client);
  db.pool.on('connect', connected);
  try {
    return await measureBursts(db, fresh, ...args);
  } finally {
    db.pool.off('connect', connected);
  }
}

async function measureBursts(db, fresh, root, writerKeys, readerKeys, receipts) {
  const read = [],
    write = [],
    readCall = [],
    writeCall = [],
    wall = [],
    byRound = [];
  let inflight = 0,
    peak = 0;
  const measured = {
    transact: (p, w, fn, scope) => {
      peak = Math.max(++inflight, peak);
      return measureTransaction(db, fresh, w ? write : read, p, w, fn, scope).finally(() => {
        inflight--;
      });
    },
  };
  const readers = readerKeys.map((key) => new Workspace(measured, project, key));
  const writers = writerKeys.map((key) => new Workspace(measured, project, key));
  for (let n = 0; n < rounds; n++) {
    guard(root, 1);
    await sleep(125);
    const load = loadavg().map(round);
    const began = performance.now();
    const calls = [];
    for (let j = 0; j < 20; j++) {
      const i = (j + n) % 20;
      for (let k = 0; k < 5; k++) {
        const actor = i * 5 + k;
        const id = name((actor * 37 + n * 101) % units);
        const startRead = performance.now();
        calls.push(
          readers[actor].result(id).then((v) => {
            readCall.push(performance.now() - startRead);
            assert.equal(v.work.work, id);
            assert.equal(v.cells[0].facts.length, 250);
            assert.ok(v.ready && !v.accepted && v.complete);
            assert.ok(v.cells[0].facts.every((f) => f.route === id));
          }),
        );
      }
      const command = note(receipts[i]);
      const startWrite = performance.now();
      calls.push(
        writers[i].apply(command).then((r) => {
          writeCall.push(performance.now() - startWrite);
          assert.equal(r.seq, receipts[i].seq + 1);
          assert.equal(r.actor, writer(i));
          receipts[i] = r;
        }),
      );
    }
    await Promise.all(calls);
    const duration = performance.now() - began;
    wall.push(duration);
    byRound.push({
      index: n,
      load,
      duration,
      reads: read.slice(n * 100),
      writes: write.slice(n * 20),
      readCalls: readCall.slice(n * 100),
      writeCalls: writeCall.slice(n * 20),
    });
  }
  assert.equal(peak, 120);
  assert.equal(write.length, rounds * 20);
  assert.equal(read.length, rounds * 100);
  const perRound = byRound.map(
    ({ index, load, duration, reads, writes, readCalls, writeCalls }) => {
      assert.equal(reads.length, 100);
      assert.equal(writes.length, 20);
      assert.equal(readCalls.length, 100);
      assert.equal(writeCalls.length, 20);
      return {
        round: index + 1,
        phase: index === 0 ? 'first-burst-after-seeding' : 'subsequent-burst',
        load,
        wallMs: round(duration),
        read: profile(reads),
        write: profile(writes),
        readCallMs: stats(readCalls),
        writeCallMs: stats(writeCalls),
      };
    },
  );
  const readProfile = profile(read),
    writeProfile = profile(write);
  // Use the unrounded nearest-rank percentile. Include the initial pool ramp-up.
  const limit = 800;
  const within = (values) =>
    values.filter((v) => v <= limit).length >= Math.ceil(values.length * 0.95);
  return {
    peakSubmitted: peak,
    rounds,
    readMs: readProfile.totalMs,
    writeMs: writeProfile.totalMs,
    readEntryMs: readProfile.entryMs,
    writeEntryMs: writeProfile.entryMs,
    burstMs: stats(wall),
    readCallMs: stats(readCall),
    writeCallMs: stats(writeCall),
    read: readProfile,
    write: writeProfile,
    byRound: perRound,
    subsequentCalls: {
      readMs: stats(readCall.slice(100)),
      writeMs: stats(writeCall.slice(20)),
    },
    localBudget: {
      scope:
        'In-process workspace calls and transactions over a local socket, all rounds. No production network or field verdict.',
      p95LimitMs: limit,
      readCallWithinLimit: within(readCall),
      writeCallWithinLimit: within(writeCall),
      readTransactionWithinLimit: within(read.map((s) => s.totalMs)),
      writeTransactionWithinLimit: within(write.map((s) => s.totalMs)),
    },
  };
}

async function controls(db, admin, writers, readers, judge, receipts) {
  const writerApi = new Workspace(db, project, writers[0]);
  const duplicate = note(receipts[0]);
  const retried = await Promise.all(Array.from({ length: 20 }, () => writerApi.apply(duplicate)));
  assert.ok(
    retried.every((r) => r.seq === receipts[0].seq + 1 && r.requestId === duplicate.requestId),
  );
  const race = await Promise.allSettled(
    Array.from({ length: 20 }, () => writerApi.apply(note(retried[0]))),
  );
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(race.filter((r) => r.status === 'rejected' && r.reason.code === 'STALE').length, 19);
  assert.equal((await writerApi.history(name(0), receipts[0].seq)).items.length, 2);
  const viewer = new Workspace(db, project, readers[0]);
  const foreignAdmin = { mode: 'team', token: await initTeam(db, other, 'admin') };
  const foreignMember = await setMember(db, other, foreignAdmin, writer(0), ['contributor'], 0);
  const foreign = new Workspace(db, other, { mode: 'team', token: foreignMember.token });
  await open(foreign, name(0), writer(0));
  assert.equal((await foreign.result(name(0))).passing, 0);
  assert.equal((await viewer.result(name(0))).passing, 1);
  await assert.rejects(
    new Workspace(db, other, readers[0]).result(name(0)),
    (e) => e.code === 'UNAVAILABLE',
  );
  await assert.rejects(foreign.receipt(duplicate.requestId), (e) => e.code === 'NOT_FOUND');
  await setMember(db, project, admin, 'reader-0', [], 1);
  await assert.rejects(viewer.list(), (e) => e.code === 'UNAVAILABLE');
  await setMember(db, project, admin, 'judge', [], 1);
  await assert.rejects(
    new Workspace(db, project, judge).result(name(0)),
    (e) => e.code === 'UNAVAILABLE',
  );
  assert.equal((await writerApi.result(name(0))).passing, 0);
  await setMember(db, project, admin, 'judge', ['verifier'], 2);
  assert.equal((await writerApi.result(name(0))).passing, 0);
  return {
    equalRetries: 20,
    retryEffects: 1,
    raceWins: 1,
    rejectedStale: 19,
    projectsIsolated: true,
    revocationEnforced: true,
    oldEvidenceRevived: false,
  };
}

function pg(command, args) {
  return execFileSync(command, args, {
    timeout: 45000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, LC_ALL: 'C' },
  });
}
async function main() {
  guard(tmpdir(), large ? 6 : 1);
  // The disposable cluster supplies its own connection parameters.
  for (const key of Object.keys(process.env)) if (key.startsWith('PG')) delete process.env[key];
  const startLoad = loadavg().map(round);
  const root = mkdtempSync(join(tmpdir(), '.team-'));
  const data = join(root, 'cluster');
  let db;
  try {
    assert.ok(
      Buffer.byteLength(root) < 85 && !/[\r\n'\\]/.test(root),
      'Use a short local temporary directory',
    );
    const version = pg('initdb', ['--version']).trim();
    pg('initdb', [
      '-D',
      data,
      '-U',
      'clinx',
      '--no-locale',
      '-c',
      'shared_buffers=32MB',
      '-c',
      'max_connections=20',
      '-E',
      'UTF8',
      '--auth-local=trust',
      '--auth-host=reject',
    ]);
    appendFileSync(
      join(data, 'postgresql.conf'),
      [
        '',
        "listen_addresses = ''",
        "unix_socket_directories = '" + root + "'",
        'max_connections = 20',
        "shared_buffers = '32MB'",
        "work_mem = '2MB'",
        'max_parallel_workers_per_gather = 0',
        'synchronous_commit = on',
        'fsync = on',
        "max_wal_size = '512MB'",
        '',
      ].join('\n'),
    );
    pg('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-w', 'start']);
    db = await TeamDatabase.open(
      'postgresql://clinx@localhost/postgres?host=' + encodeURIComponent(root),
      true,
    );
    const admin = { mode: 'team', token: await initTeam(db, project, 'admin') };
    async function create(actor, role) {
      const { token } = await setMember(db, project, admin, actor, [role], 0);
      return { mode: 'team', token };
    }
    const writers = [],
      readers = [];
    for (let i = 0; i < 20; i++) writers.push(await create(writer(i), 'contributor'));
    for (let i = 0; i < 100; i++) readers.push(await create('reader-' + i, 'reader'));
    const judge = await create('judge', 'verifier');
    const { receipts, seed, seedMs, auditMs, bytes } = await createData(db, root, writers, judge);
    const timing = await burst(db, root, writers, readers, receipts);
    const http = await httpBursts({
      db,
      project,
      writers,
      readers,
      receipts,
      rounds,
      units,
      guard: () => guard(root, 1),
    });
    const checks = await controls(db, admin, writers, readers, judge, receipts);
    const end = build();
    const unchanged = before === end && serviceBefore === serviceBuild();
    return {
      version,
      node: process.version,
      code: before,
      service: serviceBefore,
      unchanged,
      script: bytesHash(readFileSync(new URL(import.meta.url))),
      cpu: cpus()[0]?.model,
      memoryGiB: round(totalmem() / 2 ** 30),
      startLoad,
      endLoad: loadavg().map(round),
      works: units,
      observations: units * 250,
      bytes,
      seed,
      seedMs,
      auditMs,
      timing,
      http,
      checks,
      unexpectedErrors: 0,
      peakParentMiB: round(process.resourceUsage().maxRSS / 1024),
      elapsedMs: round(performance.now() - start),
    };
  } finally {
    await db?.close();
    if (existsSync(join(data, 'postmaster.pid')))
      pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    if (!existsSync(join(data, 'postmaster.pid'))) rmSync(root, { recursive: true, force: true });
  }
}
const report = await main();
console.log(JSON.stringify(report, null, 2));
if (!report.unchanged) process.exitCode = 1;
