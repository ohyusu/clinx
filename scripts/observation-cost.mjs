// node scripts/observation-cost.mjs --smoke | --full
// The only treatment is a voluntary Skill report. Keep all delivery receipts in every arm.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDatabase } from '../dist/storage/database.js';
import { initPersonal } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { bytesHash, digest } from '../dist/identity.js';
import { skillsCommand } from '../dist/skills/commands.js';
import { previewDelivery } from '../dist/delivery/plan.js';
import { runDelivery } from '../dist/delivery/run.js';
import { deliveryStatus } from '../dist/delivery/journal.js';

const name = 'clinx-delivery',
  project = 'local',
  work = 'filter',
  task = 'work-' + digest([project, work, 1]);
const goal = {
  title: 'Keep the saved filter',
  detail: 'Show both matching rows without losing the saved choice.',
  finish: 'preview',
  restrictions: ['Local preview only'],
  executor: 'self',
  reviewer: 'self',
  freshnessSeconds: 3600,
  independent: false,
  checks: [
    {
      id: 'rows',
      subject: 'api',
      method: 'automated',
      category: 'required',
      when: 'Read the result',
      expect: 'Two rows',
    },
    {
      id: 'kept',
      subject: 'regression',
      method: 'automated',
      category: 'protect',
      when: 'Reload',
      expect: 'Keep the choice',
    },
  ],
  combinations: [
    {
      id: 'local',
      environment: 'test',
      consumer: 'client',
      data: 'saved',
      checks: ['rows', 'kept'],
    },
  ],
};
const files = {
  'edit.mjs': `import {writeFileSync} from 'node:fs';
let input='';for await(const chunk of process.stdin)input+=chunk;
const {skills,round,diagnosis,writable}=JSON.parse(input);
if(!skills.entries[0].text.includes('clinx-delivery')||writable.join(',')!=='data.json')throw Error('Selection');
if(round&&(!diagnosis.failed.length||!diagnosis.action))throw Error('Missing diagnosis');
writeFileSync('data.json',JSON.stringify({rows:round?2:0,kept:true}));`,
  'build.mjs': "import {copyFileSync} from 'node:fs';copyFileSync('data.json','result.json');",
  'settings.json': '{}',
};
function planFor(root, port) {
  const program = (file) => ({
    executable: process.execPath,
    args: [file],
    inputs: [file],
    timeoutMs: 5000,
  });
  const test = (check, is) => ({
    kind: 'http',
    check,
    path: '/value',
    status: 200,
    assertions: [{ field: [check], is }],
  });
  return {
    work,
    root,
    skillTask: task,
    writable: ['data.json', 'result.json'],
    host: { ...program('edit.mjs'), host: 'command' },
    buildCommand: program('build.mjs'),
    expiresAt: Date.now() + 120000,
    maxRepairs: 1,
    build: {
      summary: 'Filtered rows',
      label: 'Local preview',
      configuration: 'settings.json',
      components: [
        { id: 'app', source: ['data.json'], artifact: 'result.json', recipe: 'build.mjs' },
      ],
    },
    probes: [
      {
        base: 'http://127.0.0.1:' + port,
        combination: 'local',
        timeoutMs: 3000,
        bindings: [{ kind: 'asset', id: 'app', path: '/value' }],
        tests: [test('rows', 2), test('kept', true)],
      },
    ],
  };
}

async function sample(out, base) {
  const root = join(base, 'project'),
    state = join(base, 'state');
  mkdirSync(root, { mode: 0o700 });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  const calls = [];
  const server = createServer((req, res) => {
    try {
      const data = readFileSync(join(root, 'result.json'));
      calls.push([req.url, JSON.parse(data).rows]);
      res.writeHead(200, { 'content-type': 'application/json' }).end(data);
    } catch {
      res.writeHead(500).end();
    }
  });
  const database = () => new LocalDatabase(state);
  let db = database();
  const workspace = () => new Workspace(db, project, { mode: 'personal' });
  const cmd = (...args) => skillsCommand([...args, '--state', join(state, 'skills')]);
  const api = workspace();
  const expected = Number(['B', 'C'].includes(out.arm));
  const selection = [task, 'builtin/' + name, '--project', project];
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await initPersonal(db, project);
    const plan = planFor(root, server.address().port);
    const request = 'dispatch';
    const signal = AbortSignal.timeout(30000);
    out.stage = 'open';
    const start = performance.now();
    await api.apply({ work, type: 'open', requestId: 'open-filter', expected: 0, goal });
    out.stage = 'select';
    const begin = performance.now();
    const preview = await cmd('preview', ...selection);
    const lock = await cmd('lock', ...selection, '--confirm', preview.previewDigest);
    const read = await cmd('read', task, name);
    const report = ['observe', task, name, read.digest, 'local-runner', 'read', 'read-filter'];
    out.stage = 'inspect';
    const readAt = performance.now();
    let receipt, inspection;
    if (out.arm === 'B') ({ receipt, inspection } = await cmd(...report, '--inspect'));
    else {
      if (expected) receipt = await cmd(...report);
      inspection = await cmd('inspect', task);
    }
    const dispatched = performance.now();
    out.inspectMs = dispatched - readAt;
    out.skillMs = dispatched - begin;
    out.stage = 'preview';
    const approved = await previewDelivery(api, state, plan);
    assert.equal(calls.length, 0);
    out.stage = 'run';
    const run = () => runDelivery(workspace(), state, plan, request, approved.digest, signal);
    const result = await run();
    out.state = result.state;
    out.reason = result.reason;
    out.stage = 'status';
    const status = await deliveryStatus(api, state, request);
    const end = performance.now();
    out.deliveryMs = end - dispatched;
    out.totalMs = end - start;
    signal.throwIfAborted();
    out.stage = 'verify';
    out.skill = read.digest;
    out.selection = lock.previewDigest;
    assert.equal(lock.selected.length, 1);
    assert.equal(read.use, 'unknown');
    assert.equal(read.digest, lock.selected[0].digest);
    assert.equal(
      bytesHash(read.text),
      lock.selected[0].files.find((f) => f.path === 'SKILL.md').hash,
    );
    assert.equal(approved.prompt.skills.adoption, 'unknown');
    assert.deepEqual(approved.prompt.skills.entries, [read]);
    // Compare the public JSON shape. Optional undefined fields disappear on disk.
    if (expected) receipt = JSON.parse(JSON.stringify(receipt));
    inspection = JSON.parse(JSON.stringify(inspection));
    assert.ok(inspection.available && inspection.collecting);
    assert.equal(inspection.selected[0].effect, 'unassessed');
    assert.equal(inspection.selected[0].hostObservation, 'unknown');
    assert.deepEqual(inspection.selected[0].observations, expected ? [receipt] : []);
    assert.equal(status.state, 'ready-for-review');
    assert.deepEqual(status, result);
    assert.ok(status.stillCurrent && status.current.ready);
    assert.equal(status.current.accepted, false);
    assert.equal(status.acceptedByDelivery, false);
    out.checks = result.rounds.map((r) => r.checks.map((c) => c.state));
    assert.deepEqual(out.checks, [
      ['fail', 'pass'],
      ['pass', 'pass'],
    ]);
    out.receipts = result.observations.filter((o) => o.receipt).length;
    assert.equal(result.observations.length, 8);
    assert.equal(out.receipts, 4);
    out.artifact = bytesHash(readFileSync(join(root, 'result.json')));
    assert.equal(out.artifact, bytesHash(JSON.stringify({ rows: 2, kept: true })));
    out.stage = 'reopen';
    const history = await api.history(work);
    await db.close();
    db = database();
    const replay = await run();
    assert.deepEqual(replay, result);
    assert.deepEqual(await workspace().history(work), history);
    out.http = calls.length;
    assert.equal(out.http, 12);
    assert.deepEqual(
      calls.map(([path, n]) => (path === '/value' ? n : null)),
      [0, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2],
    );
    const exported = await cmd('export-observations', task);
    out.retained = exported.counts.retained;
    assert.deepEqual(exported.counts, {
      selected: 1,
      withRecords: expected,
      withoutRecords: 1 - expected,
      retained: expected,
      removed: 0,
    });
    assert.equal(exported.items.length, expected);
    assert.equal(exported.effect, 'unassessed');
    if (expected) {
      const { id, ...item } = exported.items[0];
      assert.ok(id);
      assert.deepEqual({ ...item, task }, receipt);
      assert.deepEqual(item, {
        name,
        digest: read.digest,
        host: 'local-runner',
        kind: 'read',
        evidence: 'read-filter',
        origin: 'reported',
        at: receipt.at,
      });
    }
    assert.deepEqual(await cmd('inspect', task), inspection);
    out.stage = 'verified';
  } finally {
    server.close();
    server.closeAllConnections();
    await db.close();
  }
}

const orders = ['ABDC', 'BCAD', 'CDBA', 'DACB']; // Each arm follows every other arm once.
const arms = ['A', 'B', 'C', 'D'];
const quantiles = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (q) => sorted[Math.ceil(q * sorted.length) - 1];
  return { n: values.length, p50: rank(0.5), p95: rank(0.95), max: sorted.at(-1) };
};
const percent = (a, b) => 100 * (b / a - 1);
function summarize(groups, field) {
  const times = Object.fromEntries(
    arms.map((k) => [k, quantiles(groups.map((g) => g.samples[k][field]))]),
  );
  const comparisons = {};
  for (const k of ['B', 'C', 'D']) {
    const pairs = groups.map(({ samples: s }) => {
      const a = s.A[field],
        b = s[k][field];
      return { deltaMs: b - a, deltaPct: percent(a, b) };
    });
    comparisons[k] = {
      p50ChangePct: percent(times.A.p50, times[k].p50),
      p95ChangePct: percent(times.A.p95, times[k].p95),
      pairedMs: quantiles(pairs.map((p) => p.deltaMs)),
      pairedPct: quantiles(pairs.map((p) => p.deltaPct)),
      pairs,
    };
  }
  return { times, comparisons };
}
const args = process.argv.slice(2);
if (args.length !== 1 || !['--smoke', '--full'].includes(args[0])) {
  console.log(JSON.stringify({ error: 'Specify --smoke or --full' }));
  process.exitCode = 2;
} else {
  process.umask(0o077);
  const full = args[0] === '--full',
    groups = full ? 40 : 4;
  const hash = () => bytesHash(readFileSync(new URL(import.meta.url)));
  const report = {
    scope:
      'Isolated local command editor, two builds, loopback HTTP, SQLite. No model, human review or production inference.',
    variants: {
      A: 'inspect',
      B: 'observe --inspect',
      C: 'observe then inspect',
      D: 'inspect control',
    },
    method:
      'Fresh project and private state per arm. Time from open through delivery status, excluding fixture setup, replay and export checks. Nearest-rank percentiles. Compare arm percentiles to A separately from paired changes in group order.',
    node: process.version,
    sqlite: process.versions.sqlite,
    platform: process.platform,
    arch: process.arch,
    script: hash(),
    fixture: digest({ goal, files }),
    mode: args[0],
    groups,
    orders,
    startLoad: loadavg(),
    started: new Date().toISOString(),
    limitsPct: { median: 3, p95: 5 },
    warmup: null,
    measured: [],
    failures: 0,
    assessment: 'incomplete',
  };
  for (let n = -1; n < groups; n++) {
    const order = orders[(n + orders.length) % orders.length];
    const group = { index: n, order, samples: {} };
    if (n < 0) report.warmup = group;
    else report.measured.push(group);
    for (const arm of order) {
      const out = { arm, stage: 'setup', ok: false };
      group.samples[arm] = out;
      const start = performance.now();
      try {
        const base = realpathSync(mkdtempSync(join(tmpdir(), 'clinx-cost-')));
        try {
          await sample(out, base);
        } finally {
          rmSync(base, { recursive: true, force: true });
        }
        const fingerprint = digest([out.selection, out.skill, out.artifact]);
        report.identity ??= fingerprint;
        assert.equal(fingerprint, report.identity);
        out.ok = true;
      } catch (error) {
        report.failures++;
        out.failure = {
          code: error.code ?? error.name,
          location: error.stack
            ?.split('\n')
            .find((s) => s.includes('observation-cost.mjs:'))
            ?.match(/observation-cost\.mjs:\d+:\d+/)?.[0],
        };
      }
      out.elapsedMs = performance.now() - start;
    }
  }
  report.endLoad = loadavg();
  report.unchanged = hash() === report.script;
  if (report.failures || !report.unchanged) process.exitCode = 1;
  else {
    report.summary = Object.fromEntries(
      ['totalMs', 'skillMs', 'inspectMs', 'deliveryMs'].map((k) => [
        k,
        summarize(report.measured, k),
      ]),
    );
    const { B, D } = report.summary.totalMs.comparisons;
    report.noisy =
      Math.abs(D.p50ChangePct) > 3 ||
      Math.abs(D.p95ChangePct) > 5 ||
      Math.abs(D.pairedPct.p50) > 3 ||
      D.pairedPct.p95 > 5;
    report.assessment = !full
      ? 'smoke-only'
      : report.noisy
        ? 'inconclusive'
        : B.p50ChangePct > 3 || B.p95ChangePct > 5
          ? 'over-budget'
          : 'within-local-budget';
  }
  report.finished = new Date().toISOString();
  console.log(JSON.stringify(report, null, 2));
}
