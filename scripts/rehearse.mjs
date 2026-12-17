import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, relative, resolve, isAbsolute } from 'node:path';
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  lstatSync,
  mkdirSync,
  copyFileSync,
  openSync,
  closeSync,
  realpathSync,
} from 'node:fs';
import assert from 'node:assert/strict';

const hash = (buf) => createHash('sha256').update(buf).digest('hex');
const sha = (file) => hash(readFileSync(file));
function inventory(root, dirs) {
  const all = [];
  function walk(file) {
    const st = lstatSync(join(root, file));
    assert.ok(!st.isSymbolicLink(), file);
    if (st.isFile()) return all.push([file, sha(join(root, file))]);
    assert.ok(st.isDirectory(), file);
    for (const child of readdirSync(join(root, file)).sort()) {
      if (!['node-compile-cache', 'node_modules', 'target', '.DS_Store'].includes(child))
        walk(join(file, child));
    }
  }
  dirs.forEach(walk);
  return all;
}
// A zero exit status can also mean that discovery found nothing to run.
// Require exactly one complete node:test summary for each suite.
export function completeTestRun(log) {
  const fields = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
  const rows = log
    .split(/\r?\n/)
    .filter((line) => /^(?:ℹ|#) (?:tests|pass|fail|cancelled|skipped|todo)\b/.test(line));
  if (rows.length !== fields.length) return false;
  const counters = new Map();
  for (const row of rows) {
    const parts = /^(?:ℹ|#) (\w+) (0|[1-9][0-9]*)$/.exec(row);
    if (!parts || counters.has(parts[1]) || !Number.isSafeInteger(Number(parts[2]))) return false;
    counters.set(parts[1], Number(parts[2]));
  }
  return (
    counters.get('tests') > 0 &&
    counters.get('pass') === counters.get('tests') &&
    fields.slice(2).every((k) => counters.get(k) === 0)
  );
}

export function rehearse({ tmp, root, tarball, files, locations }) {
  const [, , mode, output, load, ...extra] = process.argv;
  assert.ok(
    mode === '--campaign' && output && (!load || load === '--million') && !extra.length,
    '--campaign NEW_EXTERNAL_DIR [--million]',
  );
  const base = resolve(output);
  mkdirSync(base, { mode: 0o700 });
  const outside = relative(realpathSync('.'), realpathSync(base));
  assert.ok(
    outside === '..' || outside.startsWith('../') || isAbsolute(outside),
    'Choose a new directory outside the source tree',
  );
  const dest = join(tmp, 'consumer');
  mkdirSync(dest);
  const original = files.sort().map((p) => [p, sha(join(root, p))]);
  const harness = inventory('.', ['scripts', 'test']);
  for (const [p] of [...original, ...harness]) {
    const from = original.some(([key]) => key === p) ? join(root, p) : p;
    const target = join(dest, p);
    mkdirSync(join(target, '..'), { recursive: true });
    copyFileSync(from, target);
  }
  const bundle = join(base, 'clinx.tgz');
  copyFileSync(tarball, bundle);
  const digest = sha(bundle);
  const fingerprint = () =>
    hash(JSON.stringify([...original, ...harness].map(([p]) => [p, sha(join(dest, p))])));
  const pin = hash(JSON.stringify([...original, ...harness]));
  const fixtures = join(base, 'screens');
  mkdirSync(fixtures);
  const {
    CLINX_BROWSER_EXECUTABLE: browser,
    CLINX_TEST_CODEX: codex,
    CLINX_TEST_CLAUDE: claude,
  } = process.env;
  const report = {
    package: digest,
    files: original,
    harness,
    pin,
    tools: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      dependencies: locations,
      chromium: browser ? sha(browser) : null,
      codex: codex ? sha(codex) : null,
      claude: claude ? sha(claude) : null,
    },
    started: new Date().toISOString(),
    results: [],
    scope: 'Engineering observations only. No field, hardware or independent acceptance.',
    releaseAuthorized: false,
  };
  const save = () =>
    writeFileSync(join(base, 'evidence.json'), JSON.stringify(report, null, 2) + '\n', {
      mode: 0o600,
    });
  save();
  const tests = readdirSync(join(dest, 'test'))
    .filter((p) => p.endsWith('.test.mjs'))
    .sort()
    .map((p) => 'test/' + p);
  const suite = [
    // Match the source check concurrency and keep the same wall-clock limit.
    ['tests', ['--test', '--test-concurrency=3', ...tests], 300],
    ['browser', ['scripts/browser-test.mjs'], 120],
    ['maven', ['scripts/maven-test.mjs'], 480],
    ['outcomes', ['scripts/outcomes-acceptance.mjs', '--browser', browser || ''], 180],
    ['postgres', ['scripts/test-postgres.mjs'], 240],
    ['restore', ['scripts/ops-postgres.mjs'], 300],
    ['sqlite', ['scripts/scale.mjs'], 180],
    ...(load ? [['team', ['scripts/team-load.mjs', '--million'], 380]] : []),
  ];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('CLINX_')),
  );
  Object.assign(env, { CLINX_SCREENSHOTS: fixtures, CLINX_HOME: join(tmp, 'test-private') });
  if (browser)
    Object.assign(env, {
      CLINX_BROWSER_EXECUTABLE: browser,
      CLINX_TEST_DELIVERY_BROWSER: browser,
      CLINX_TEST_OUTCOMES_BROWSER: browser,
    });
  if (codex) env.CLINX_TEST_CODEX = codex;
  if (claude) env.CLINX_TEST_CLAUDE = claude;
  if (process.env.CLINX_MAVEN_OFFLINE) env.CLINX_MAVEN_OFFLINE = '1';
  for (const [name, args, seconds] of suite) {
    assert.equal(fingerprint(), pin);
    assert.equal(sha(bundle), digest);
    const start = Date.now(),
      file = join(base, name + '.log');
    const fd = openSync(file, 'wx', 0o600);
    let result;
    try {
      result = spawnSync(process.execPath, args, {
        cwd: dest,
        env,
        stdio: ['ignore', fd, fd],
        timeout: seconds * 1000,
      });
    } finally {
      closeSync(fd);
    }
    const log = readFileSync(file, 'utf8');
    const unchanged = fingerprint() === pin && sha(bundle) === digest;
    const skipped = /\bskipped [1-9]|# SKIP/i.test(log);
    const toolsPresent = name !== 'tests' || Boolean(codex && claude && browser);
    const missingCounts = (name === 'tests' || name === 'postgres') && !completeTestRun(log);
    let state =
      result.status !== 0 || !unchanged
        ? 'failed'
        : skipped || !toolsPresent || missingCounts
          ? 'incomplete'
          : 'checked';
    if (name === 'team' && state === 'checked') {
      // A clean process exit only establishes that the workload ran. Preserve
      // timing misses independently of transport and consistency failures.
      try {
        const data = JSON.parse(log);
        const { timing, http } = data;
        assert.ok(
          data.unchanged &&
            data.observations === 1000000 &&
            data.seed.recordCommands === 4000 &&
            data.unexpectedErrors === 0,
        );
        assert.ok(
          timing.rounds === 6 &&
            http.rounds === 6 &&
            http.verifiedIdentities === 120 &&
            http.verifiedFacts === 150000 &&
            http.unexpectedErrors === 0,
        );
        const results = [
          timing.readCallMs,
          timing.writeCallMs,
          http.readMs,
          http.writeMs,
          http.receiptMs,
        ];
        assert.deepEqual(
          results.map((m) => m.samples),
          [600, 120, 600, 120, 120],
        );
        assert.equal(timing.localBudget.p95LimitMs, 800);
        assert.equal(http.localBudget.p95LimitMs, 800);
        const within = [
          timing.localBudget.readCallWithinLimit,
          timing.localBudget.writeCallWithinLimit,
          http.readMs.p95WithinLimit,
          http.writeMs.p95WithinLimit,
          http.receiptMs.p95WithinLimit,
        ];
        assert.ok(within.every((v) => typeof v === 'boolean'));
        for (const [i, m] of results.entries()) {
          assert.ok(Number.isFinite(m.p95) && m.p95 >= 0);
          // Displays are rounded to milliseconds with three decimals.
          if (m.p95 !== 800) assert.equal(within[i], m.p95 < 800);
        }
        report.teamTiming = {
          scope: 'Local workspace calls and loopback HTTP only',
          p95LimitMs: 800,
          p95Ms: {
            read: results[0].p95,
            write: results[1].p95,
            httpRead: results[2].p95,
            httpWrite: results[3].p95,
            httpReceipt: results[4].p95,
          },
          withinLimit: within.every(Boolean),
        };
        if (!report.teamTiming.withinLimit) state = 'over-budget';
      } catch {
        state = 'incomplete';
      }
    }
    report.results.push({
      name,
      state,
      exit: result.status,
      signal: result.signal,
      limitMs: seconds * 1000,
      ...(name === 'tests'
        ? { concurrency: Number(args[1].split('=')[1]), testFiles: tests.length }
        : {}),
      ms: Date.now() - start,
      log: sha(file),
      skipped,
      toolsPresent,
      missingCounts,
      unchanged,
    });
    console.log(name, state, result.status, Date.now() - start + 'ms');
    save();
    if (state !== 'checked') process.exitCode = 1;
    if (!unchanged) break;
  }
  report.finished = new Date().toISOString();
  report.screens = inventory(base, ['screens']);
  save();
}
