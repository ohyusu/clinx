// Synthetic, local only. All writes go to a fresh throwaway workspace.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { cpus, loadavg, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { bytesHash, digest, newId } from '../dist/identity.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { initPersonal } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';

const project = 'benchmark';
const name = (i) => 'case-' + String(i).padStart(4, '0');
const workspace = (db) => new Workspace(db, project, { mode: 'personal' });
const goal = {
  title: 'Filter by group',
  detail: 'The second page retains the chosen group',
  finish: 'preview',
  restrictions: [],
  executor: 'self',
  reviewer: 'self',
  freshnessSeconds: 3600,
  independent: false,
  checks: ['request', 'rows'].map((id, i) => ({
    id,
    when: 'Page two',
    expect: 'Current group',
    subject: i ? 'web' : 'api',
    method: 'automated',
    category: 'required',
  })),
  combinations: [
    {
      id: 'preview',
      environment: 'isolated',
      consumer: 'browser',
      data: 'local',
      checks: ['request', 'rows'],
    },
  ],
};
const content = {
  label: 'fixture',
  summary: 'small local filter',
  configuration: digest('config'),
  components: [
    {
      id: 'app',
      source: digest('source'),
      recipe: digest('build'),
      artifact: digest('build-result'),
    },
  ],
};
const target = (r) => ({
  work: r.work,
  rev: r.rev,
  expected: r.seq,
  candidate: r.candidate,
  window: r.window,
  requestId: newId(),
});
async function create(api, work) {
  const opened = await api.apply({ type: 'open', work, requestId: newId(), expected: 0, goal });
  return api.apply({
    type: 'deliver',
    work,
    requestId: newId(),
    rev: 1,
    expected: opened.seq,
    content,
  });
}
function observation(work, i, fail = false) {
  return {
    check: i % 2 ? 'request' : 'rows',
    combination: 'preview',
    outcome: fail ? 'fail' : 'pass',
    actual: fail ? 'Unexpected row' : 'Selected group',
    route: work,
    reference: digest([work, i]),
    observedAt: Date.now(),
    loaded: [{ id: 'app', artifact: content.components[0].artifact }],
  };
}
const write = (r, items) => ({ type: 'record', ...target(r), items });
async function seed(api) {
  for (let i = 0; i < 400; i++) {
    const r = await create(api, name(i));
    await api.observe(
      write(
        r,
        Array.from({ length: 240 }, (_, k) => observation(r.work, k)),
      ),
      'adapter',
    );
  }
  // Place a failure beyond the display cap, where looking only at the first page would conceal it.
  let last = await create(api, 'overflow');
  for (let offset = 0; offset < 4000; offset += 50) {
    const rows = Array.from({ length: 50 }, (_, i) =>
      observation('overflow', offset + i, offset + i === 3999),
    );
    last = await api.observe(write(last, rows), 'adapter');
  }
  return last;
}

const round = (n) => Math.round(n * 1000) / 1000;
const describe = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (n) => round(sorted[Math.ceil((sorted.length * n) / 100) - 1]);
  return {
    n: sorted.length,
    p50: percentile(50),
    p95: percentile(95),
    p99: percentile(99),
    max: percentile(100),
  };
};
async function elapsed(fn) {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}
async function sample(count, run) {
  const values = [];
  for (let i = 0; i < count; i++) values.push(await elapsed(() => run(i)));
  return describe(values);
}
function buildId() {
  const modules = ['task', 'verify', 'schema', 'identity', 'storage/access', 'storage/database'];
  return digest(
    modules.map((id) => [
      id,
      bytesHash(readFileSync(new URL('../dist/' + id + '.js', import.meta.url))),
    ]),
  );
}
async function read(api, work) {
  const result = await api.result(work);
  assert.ok(result.complete && result.ready && !result.accepted);
  assert.equal(result.work.work, work);
  assert.equal(result.passing, 2);
  const rows = result.cells.flatMap((cell) => cell.facts);
  assert.equal(rows.length, 240);
  assert.ok(rows.every((f) => f.route === work));
}
async function pages(api) {
  const found = new Set();
  let after;
  do {
    const page = await api.list({ limit: 100, ...(after ? { after } : {}) });
    for (const w of page.items) {
      assert.ok(!found.has(w.work));
      found.add(w.work);
    }
    after = page.next;
  } while (after);
  assert.equal(found.size, 401);
}
async function truncation(api, last) {
  const result = await api.result(last.work);
  const visible = result.cells.reduce((a, c) => a + c.facts.length, 0);
  assert.equal(result.complete, false);
  assert.equal(result.ready, false);
  assert.equal(result.accepted, false);
  assert.equal(visible, 2048);
  assert.equal(result.passing, 0);
  assert.equal(result.action, 'investigate-conflict');
  assert.equal(result.cells.find((c) => c.check === 'request').state, 'conflict');
  assert.equal(result.cells.find((c) => c.check === 'rows').state, 'unknown');
  assert.equal(result.cells.flatMap((c) => c.facts).filter((f) => f.outcome === 'fail').length, 1);
  await assert.rejects(
    api.apply({
      type: 'review',
      ...target(last),
      evidence: result.evidence,
      opinions: [
        { combination: 'preview', check: 'rows', stance: 'accept', reason: 'Visible rows agree' },
      ],
    }),
    (e) => e.code === 'MISSING_EVIDENCE',
  );
  let after = 0,
    records = 0,
    failures = 0,
    pages = 0;
  do {
    const log = await api.history(last.work, after);
    assert.equal(log.watermark, last.seq);
    pages++;
    for (const { command } of log.items)
      if (command.type === 'record') {
        records += command.items.length;
        failures += command.items.filter((m) => m.outcome === 'fail').length;
      }
    after = log.next;
  } while (after !== null);
  assert.equal(records, 4000);
  assert.equal(failures, 1);
  return {
    visible,
    records,
    pages,
    failures,
    complete: result.complete,
    accepted: result.accepted,
    action: result.action,
  };
}

// A fresh Node process starts from an already initialized database. It does not flush OS caches.
function child(payload, expected = 0) {
  return new Promise((resolve, reject) => {
    const worker = fork(fileURLToPath(import.meta.url), ['--child'], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      execArgv: [],
    });
    const timer = setTimeout(() => worker.kill('SIGKILL'), 30000);
    worker.once('error', reject);
    worker.once('exit', (code, signal) => {
      clearTimeout(timer);
      if (code === expected) resolve();
      else reject(new Error('Unexpected child exit ' + (signal ?? code)));
    });
    worker.send(payload);
  });
}
async function worker({ root, mode, command }) {
  const db = new LocalDatabase(root);
  if (mode === 'uncommitted') {
    const interrupted = {
      ...db,
      transact: (id, write, run) =>
        db.transact(id, write, async (tx) => {
          await run(tx);
          // No return to the transaction manager, so even the receipt has not committed.
          process.exit(81);
        }),
    };
    await workspace(interrupted).observe(command, 'adapter');
  } else if (mode === 'lost-reply') {
    await workspace(db).observe(command, 'adapter');
    process.exit(82);
  } else {
    assert.equal(mode, 'read');
    await read(workspace(db), name(0));
    await db.close();
    process.disconnect();
  }
}
async function faults(api, root) {
  const targetWork = await create(api, 'recovery');
  const command = write(targetWork, [
    observation(targetWork.work, 0),
    observation(targetWork.work, 1),
  ]);
  await child({ root, mode: 'uncommitted', command }, 81);
  const rolledBack = await api.result(targetWork.work);
  assert.equal(rolledBack.work.seq, targetWork.seq);
  assert.equal(rolledBack.passing, 0);
  await assert.rejects(api.receipt(command.requestId), (e) => e.code === 'NOT_FOUND');
  await child({ root, mode: 'lost-reply', command }, 82);
  const receipt = await api.receipt(command.requestId);
  assert.deepEqual(await api.observe(command, 'adapter'), receipt);
  assert.equal(receipt.seq, targetWork.seq + 1);
  assert.equal((await api.history(targetWork.work, targetWork.seq)).items.length, 1);
  const recovered = await api.result(targetWork.work);
  assert.ok(recovered.ready && !recovered.accepted);
  const restarted = await api.apply({
    type: 'restart',
    ...target(receipt),
    reason: 'Independent new window',
  });
  assert.equal(restarted.window, 2);
  assert.equal((await api.result(targetWork.work)).passing, 0);
  return {
    uncommittedRolledBack: true,
    committedReceiptRecovered: true,
    duplicateCommands: 0,
    newWindowPassing: 0,
  };
}
async function overhead(api) {
  const base = [],
    plus = [],
    writes = [],
    control = [];
  let sink = await create(api, 'overhead');
  for (let i = 0; i < 120; i++) {
    const work = name((i * 37) % 400);
    const task = async (extra) => {
      await read(api, work);
      const history = await api.history(work);
      assert.equal(history.watermark, 3);
      if (extra)
        writes.push(
          await elapsed(async () => {
            sink = await api.apply(write(sink, [observation(work, i)]));
          }),
        );
    };
    const compareControl = async () => {
      const a = await elapsed(() => task(false));
      const b = await elapsed(() => task(false));
      control.push((i % 2 ? a / b - 1 : b / a - 1) * 100);
    };
    if (i % 4 < 2) await compareControl();
    for (const extra of i % 2 ? [true, false] : [false, true]) {
      (extra ? plus : base).push(await elapsed(() => task(extra)));
    }
    if (i % 4 >= 2) await compareControl();
  }
  return {
    repeatedReadPercent: describe(control),
    writeOnlyMs: describe(writes),
    baseMs: describe(base),
    plusOneNoteMs: describe(plus),
    pairedDeltaMs: describe(plus.map((v, i) => v - base[i])),
    pairedDeltaPercent: describe(plus.map((v, i) => (v / base[i] - 1) * 100)),
  };
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'clinx-scale-'));
  let db;
  const started = performance.now();
  try {
    const code = buildId(),
      startLoad = loadavg().map(round);
    db = new LocalDatabase(root);
    await initPersonal(db, project);
    let api = workspace(db);
    const empty = await sample(50, async () => assert.equal((await api.list()).items.length, 0));
    let last;
    const seedMs = round(
      await elapsed(async () => {
        last = await seed(api);
      }),
    );
    const [totals] = await db.transact(project, false, (tx) =>
      tx.rows('SELECT COUNT(*) AS n FROM cx_observations WHERE project=$1', project),
    );
    assert.equal(totals.n, 100000);
    const truncated = await truncation(api, last);
    await db.close();
    const bytes = readdirSync(root).reduce((n, file) => n + statSync(join(root, file)).size, 0);
    const cold = await sample(40, () => child({ root, mode: 'read' }));
    db = new LocalDatabase(root);
    api = workspace(db);
    for (let i = 0; i < 10; i++) await read(api, name(0));
    const hot = await sample(120, () => read(api, name(0)));
    const across = await sample(400, (i) => read(api, name((i * 37) % 400)));
    const list = await sample(120, () => pages(api));
    const overflow = await sample(40, async () => {
      const result = await api.result(last.work);
      assert.ok(!result.ready && !result.accepted && !result.complete);
    });
    const recovery = await faults(api, root);
    const optional = await overhead(api);
    assert.equal(buildId(), code, 'Rebuild detected during measurement');
    return {
      code,
      script: bytesHash(readFileSync(new URL(import.meta.url))),
      startLoad,
      endLoad: loadavg().map(round),
      platform: process.platform,
      arch: process.arch,
      kernel: release(),
      cpu: cpus()[0]?.model,
      logicalCores: cpus().length,
      memoryGiB: round(totalmem() / 2 ** 30),
      node: process.version,
      sqlite: process.versions.sqlite,
      observations: totals.n,
      works: 401,
      bytes,
      seedMs,
      readMs: { emptyList: empty, coldProcess: cold, hot, across, allPages: list, overflow },
      truncated,
      recovery,
      optional,
      unexpectedErrors: 0,
      elapsedMs: round(performance.now() - started),
      peakParentMiB: round(process.resourceUsage().maxRSS / 1024),
    };
  } finally {
    await db?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
if (process.argv[2] === '--child' && process.send) process.once('message', worker);
else {
  assert.equal(process.argv.length, 2, 'Run node scripts/scale.mjs without arguments');
  console.log(JSON.stringify(await main(), null, 2));
}
