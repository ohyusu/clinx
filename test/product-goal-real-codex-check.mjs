// Opt-in real-model integration. Never included in node --test.
// Usage: node test/product-goal-real-codex-check.mjs --run-real PLAYWRIGHT [ARTIFACTS] [PACKAGE_ROOT] [WORKSPACE_PARENT]
// Resume: append --resume-existing REPORT [--pause-evidence FILE --pause-evidence-sha256 HASH] [--codex-socket PATH] [--interactive-approvals]; omit WORKSPACE_PARENT.
// Existing browser: append --browser-executable ABSOLUTE_PATH to --run-real; no browser is downloaded.
// Read-only preflight: node test/product-goal-real-codex-check.mjs --preflight-resume REPORT [PACKAGE_ROOT] [--pause-evidence FILE --pause-evidence-sha256 HASH]
// Uses installed dependencies and existing host permissions. No install, deployment,
// credentials/rule changes or manual turn/start loop. Approval replies require bound stdin.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const action = args.shift();
const preflightOnly = action === '--preflight-resume';
assert.ok(
  preflightOnly || action === '--run-real',
  'Explicit --run-real or --preflight-resume is required',
);
let positional = [];
let resumeReportPath,
  pauseEvidencePath,
  pauseEvidenceSha256,
  codexSocket,
  browserExecutable,
  interactiveApprovals = false;
for (let index = 0; index < args.length; index++) {
  const value = args[index];
  if (
    [
      '--resume-existing',
      '--codex-socket',
      '--pause-evidence',
      '--pause-evidence-sha256',
      '--browser-executable',
    ].includes(value)
  ) {
    assert.ok(args[index + 1] && !args[index + 1].startsWith('--'));
    if (value === '--resume-existing') {
      assert.ok(!preflightOnly && !resumeReportPath, 'Invalid or duplicate resume option');
      resumeReportPath = resolve(args[++index]);
    } else if (value === '--codex-socket') {
      assert.ok(!preflightOnly && !codexSocket, 'Invalid or duplicate socket option');
      codexSocket = resolve(args[++index]);
    } else if (value === '--pause-evidence-sha256') {
      assert.ok(!pauseEvidenceSha256, 'Duplicate pause evidence digest option');
      const digest = args[++index];
      assert.match(digest, /^[a-fA-F0-9]{64}$/, 'A 64-character SHA-256 digest is required');
      pauseEvidenceSha256 = digest.toLowerCase();
    } else if (value === '--browser-executable') {
      assert.ok(!preflightOnly && !browserExecutable, 'Invalid or duplicate browser option');
      const executable = args[++index];
      assert.ok(isAbsolute(executable), 'An absolute browser executable path is required');
      browserExecutable = await realpath(executable);
      assert.ok((await stat(browserExecutable)).isFile(), 'The browser executable must be a file');
      await access(browserExecutable, constants.X_OK);
    } else {
      assert.ok(!pauseEvidencePath, 'Duplicate pause evidence option');
      pauseEvidencePath = resolve(args[++index]);
    }
  } else if (value === '--interactive-approvals') {
    assert.ok(!preflightOnly && !interactiveApprovals, 'Invalid or duplicate approval option');
    interactiveApprovals = true;
  } else {
    assert.ok(!value.startsWith('--'), 'Unknown option: ' + value);
    positional.push(value);
  }
}
if (preflightOnly) {
  assert.ok(
    positional.length >= 1 && positional.length <= 2,
    'Preflight requires REPORT [PACKAGE_ROOT] [--pause-evidence FILE --pause-evidence-sha256 HASH]',
  );
  resumeReportPath = resolve(positional[0]);
  positional = ['', '', positional[1]];
} else
  assert.ok(
    positional.length >= 1 && positional.length <= 4,
    'An existing Playwright module path is required',
  );
if (resumeReportPath)
  assert.ok(positional.length <= 3, 'Resume uses the original workspace, not WORKSPACE_PARENT');
if (codexSocket)
  assert.ok(resumeReportPath, 'Scoped external-host validation requires --resume-existing');
if (pauseEvidencePath) assert.ok(resumeReportPath, 'Pause evidence requires a retained attempt');
assert.equal(
  Boolean(pauseEvidencePath),
  Boolean(pauseEvidenceSha256),
  'Pause evidence and its independently reviewed SHA-256 must be provided together',
);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const pauseEvidenceBytes = pauseEvidencePath ? await readFile(pauseEvidencePath) : null;
if (pauseEvidenceBytes)
  assert.equal(
    hash(pauseEvidenceBytes),
    pauseEvidenceSha256,
    'Pause evidence does not match the independently reviewed bytes',
  );
const resumeReportBytes = resumeReportPath ? await readFile(resumeReportPath) : null;
const resumeReport = resumeReportBytes ? JSON.parse(resumeReportBytes.toString('utf8')) : null;
const chromium = preflightOnly ? null : createRequire(import.meta.url)(positional[0]).chromium;
const packageRoot = await realpath(
  positional[2]
    ? resolve(positional[2])
    : resumeReport?.runtime?.packageRoot || fileURLToPath(new URL('../', import.meta.url)),
);
const artifacts = resolve(
  positional[1] ||
    join(
      process.cwd(),
      '.clinx/product-goal-real-acceptance',
      new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8),
    ),
);
if (resumeReportPath)
  assert.notEqual(artifacts, dirname(resumeReportPath), 'Keep the original report immutable');
if (!preflightOnly) await mkdir(artifacts, { recursive: true });
for (const name of preflightOnly ? [] : ['report.json', 'report.partial.json']) {
  try {
    await stat(join(artifacts, name));
    throw new Error('Use a fresh evidence directory; an earlier report must remain immutable');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const workspaceParent = resumeReport
  ? dirname(await realpath(resumeReport.temporaryWorkspace))
  : positional[3]
    ? resolve(positional[3])
    : tmpdir();
if (!resumeReport) await mkdir(workspaceParent, { recursive: true });
const root = resumeReport
  ? await realpath(resumeReport.temporaryWorkspace)
  : await realpath(await mkdtemp(join(workspaceParent, 'clinx-real-goal-app-')));
const baseCaptureConfigPath = '.clinx/acceptance/capture-config.json';
const baseCaptureHelperPath = '.clinx/acceptance/capture-candidate.mjs';
const retainedCaptureAttempt = resumeReport?.resume?.captureAttempt;
const retainedCaptureConfigPath = retainedCaptureAttempt?.config?.path || baseCaptureConfigPath;
const retainedCaptureHelperPath = retainedCaptureAttempt?.helper?.path || baseCaptureHelperPath;
if (retainedCaptureAttempt) {
  const retainedId = resumeReport.cleanup.deliveryStop.id;
  assert.match(retainedId, /^[a-f0-9-]{36}$/);
  assert.equal(
    retainedCaptureConfigPath,
    '.clinx/acceptance/capture-config-' + retainedId + '.json',
  );
  assert.equal(
    retainedCaptureHelperPath,
    '.clinx/acceptance/capture-candidate-' + retainedId + '.mjs',
  );
}
const resumeConfigBytes = resumeReport
  ? await readFile(join(root, retainedCaptureConfigPath))
  : null;
const resumeConfig = resumeConfigBytes ? JSON.parse(resumeConfigBytes.toString('utf8')) : null;
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const { readCandidate } = await fromPackage('experience-candidates');
const { candidateGoalProducer } = await fromPackage('candidate-goal-producer');
const { readHostGoal, hostGoalAckSchema, nativeGoalIdentityDigest } =
  await fromPackage('host-goal-records');
const { readNativeGoalResults } = await fromPackage('review-goal-results');
const { canonical } = await fromPackage('files');
const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const taskId = resumeReport ? resumeReport.taskId : 'real-goal-' + randomUUID().slice(0, 8);
const GOAL_OBSERVATION_MS = 9 * 60 * 1000;
const APP_READY = 'CLINX_APP_READY ';
const files = [
  'web/index.html',
  'web/app.js',
  'web/styles.css',
  'service/server.mjs',
  'service/orders.json',
];
const orders = [
  { id: 'O-1001', customer: 'Maple Studio', status: 'paid', total: 120 },
  { id: 'O-1002', customer: 'Cedar Books', status: 'pending', total: 45 },
  { id: 'O-1003', customer: 'Elm Kitchen', status: 'paid', total: 88 },
  { id: 'O-1004', customer: 'Pine Workshop', status: 'cancelled', total: 67 },
  { id: 'O-1005', customer: 'Birch Lab', status: 'pending', total: 39 },
  { id: 'O-1006', customer: 'Willow Goods', status: 'paid', total: 153 },
];
const expectedIds = (status = 'all') =>
  orders.filter((order) => status === 'all' || order.status === status).map((order) => order.id);
const phaseIds = { phase1: randomUUID(), phase2: resumeConfig?.phaseIds?.phase2 || randomUUID() };
const candidateIds = resumeConfig?.candidateIds || { phase1: randomUUID(), phase2: randomUUID() };
const originalPhase1Id = resumeConfig?.phaseIds?.phase1;
let resumeBasis = null;
let originalSocket = null;
let resumeKind = null;
let retainedParentDigest = null;
let retainedNative = null;
let retainedGoalIdentity = null;
let retainedPauseEvidence = null;
let retainedCaptureHelperBytes = null;
let captureConfigPath = retainedCaptureConfigPath;
let captureHelperPath = retainedCaptureHelperPath;
let retainedPreview = null;
const retainedReports = new Map();
const confirmedNativeGoals = new Map();
const report = {
  version: 1,
  scope:
    'Two real Codex Goals through product HTTP; independent HTTP and Chromium acceptance of an original temporary web/service application',
  boundaries: [
    'Synthetic app and data; no enterprise pilot, deployment, production effects, or productivity claim.',
    'The model invokes a supplied capture command and declares its real candidate in its final response.',
    'Capture checks are model-invoked syntax and HTTP checks. Harness browser acceptance occurs later and is recorded separately.',
    'A native Goal completion or candidate registration is not business acceptance.',
    'Phase 2 is an explicit feedback refinement of an intentional phase-1 limitation, not autonomous bug discovery or a model implementation defect.',
  ],
  startedAt: new Date().toISOString(),
  runtime: {
    packageRoot,
    node: process.version,
    workspaceParent,
    hostOwnership: codexSocket ? 'external-caller' : 'harness-local',
    ...(codexSocket ? { codexSocket } : {}),
    ...(browserExecutable ? { browserExecutable } : {}),
    pauseEvidenceExpectedSha256: pauseEvidenceSha256 ?? null,
  },
  mode: resumeReport ? 'resume-existing-with-new-explicit-attempt' : 'new-fixture',
  interactiveApprovals,
  approvals: [],
  temporaryWorkspace: root,
  taskId,
  observationBudgetPerGoalMs: GOAL_OBSERVATION_MS,
  requestCount: {
    hostStarts: 0,
    deliveryStartPosts: 0,
    nativeGoalsConfirmed: 0,
    feedbackSubmissions: 0,
    observations: 0,
    cancellations: 0,
    approvalReplies: 0,
  },
  stages: [],
  goals: [],
  acceptance: [],
  result: 'not-started',
  cleanup: {
    applicationProcessesStopped: false,
    browserClosed: false,
    reviewAndOwnedHostStopped: false,
    temporaryWorkspaceRemoved: false,
  },
};
let review,
  token,
  browser,
  phase = 'setup',
  activeDelivery;
let apiSequence = 0;
let decisionReader;
let decisionLines;
const approvalAttempts = new Map();
const appProcesses = new Set();
const packageInputs = [
  'package.json',
  'bin/clinx.mjs',
  'dist/product-workspace.js',
  'dist/delivery-native-goal.js',
  'dist/review-host-goals.js',
  'dist/feedback-continuation.js',
  'dist/native-goal-feedback.js',
  'dist/candidate-goal-producer.js',
  'dist/product/home.js',
  'dist/product/work.js',
  'dist/product/execution.js',
];
const harnessPath = fileURLToPath(import.meta.url);
let protectedInputs = {};
const safeError = (error) => String(error?.message || error).slice(0, 2400);
async function jsonFile(path, value) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}
async function snapshot(paths, base) {
  return Object.fromEntries(
    await Promise.all(paths.map(async (path) => [path, hash(await readFile(join(base, path)))])),
  );
}
async function trace(name, value = {}) {
  const item = { at: new Date().toISOString(), phase, name, ...value };
  report.stages.push(item);
  console.log(JSON.stringify(item));
  if (!preflightOnly) await jsonFile(join(artifacts, 'report.partial.json'), report);
}
class ObservedBlock extends Error {
  constructor(result, message) {
    super(message);
    this.result = result;
  }
}
async function api(path, body) {
  assert.ok(path.startsWith('/') && !path.startsWith('//'));
  const sequence = ++apiSequence;
  const record = {
    sequence,
    at: new Date().toISOString(),
    phase,
    path,
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body }),
  };
  try {
    const response = await fetch(review.origin + path, {
      method: record.method,
      headers: {
        Authorization: 'Bearer ' + token,
        Origin: review.origin,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(45000),
    });
    const raw = await response.text();
    record.status = response.status;
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      value = { unreadableBody: raw.slice(0, 4000) };
    }
    record.response = value;
    if (!response.ok) {
      const error = new Error(
        'Product HTTP ' + response.status + ': ' + JSON.stringify(value).slice(0, 1800),
      );
      error.status = response.status;
      throw error;
    }
    return value;
  } catch (error) {
    record.error = safeError(error);
    throw error;
  } finally {
    await jsonFile(join(artifacts, 'http', String(sequence).padStart(5, '0') + '.json'), record);
  }
}
async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  const stopped = await Promise.race([exited.then(() => true), pause(3000).then(() => false)]);
  if (!stopped) {
    child.kill('SIGKILL');
    await Promise.race([exited, pause(3000)]);
  }
  if (child.exitCode === null && child.signalCode === null)
    throw new Error('Application process did not confirm exit');
}
async function application(name, applicationRoot = root) {
  const child = spawn(process.execPath, ['service/server.mjs'], {
    cwd: applicationRoot,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  appProcesses.add(child);
  let stdout = '',
    stderr = '',
    buffered = '';
  child.stdout.on('data', (chunk) => {
    stdout = (stdout + chunk).slice(-128 * 1024);
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-128 * 1024);
  });
  let origin;
  try {
    origin = await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Application readiness timed out')), 15000);
      const fail = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.once('error', fail);
      child.once('exit', (code) => fail(new Error('Application exited before readiness: ' + code)));
      child.stdout.on('data', (chunk) => {
        buffered += chunk;
        const lines = buffered.split('\n');
        buffered = lines.pop();
        for (const line of lines)
          if (line.startsWith(APP_READY)) {
            try {
              const ready = JSON.parse(line.slice(APP_READY.length));
              const url = new URL(ready.origin);
              assert.equal(url.hostname, '127.0.0.1');
              assert.equal(url.protocol, 'http:');
              assert.ok(Number(url.port) > 0);
              clearTimeout(timer);
              done(url.origin);
            } catch (error) {
              fail(error);
            }
          }
      });
    });
  } catch (error) {
    await stopChild(child).catch(() => {});
    await jsonFile(join(artifacts, name + '-application.json'), {
      stdout,
      stderr,
      error: safeError(error),
    });
    throw error;
  }
  return {
    origin,
    async stop() {
      await stopChild(child);
      appProcesses.delete(child);
      await jsonFile(join(artifacts, name + '-application.json'), {
        origin,
        stdout,
        stderr,
        exitCode: child.exitCode,
        signal: child.signalCode,
      });
    },
  };
}
async function requestApplication(origin, path) {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(10000) });
  return { status: response.status, body: await response.json() };
}
async function appPage(origin) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const errors = [],
    externalRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url());
    if (['http:', 'https:'].includes(target.protocol) && target.origin !== origin) {
      externalRequests.push(target.origin + target.pathname);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(origin + '/', { waitUntil: 'networkidle' });
  return { page, errors, externalRequests };
}
const orderProjection = (items) =>
  items.map(({ id, customer, status, total }) => ({
    id,
    customer,
    status,
    total,
  }));
const expectedOrders = (status = 'all') =>
  orderProjection(orders.filter((order) => status === 'all' || order.status === status));
async function selectStatus(page, status, filtering = true) {
  const changed = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === '/api/orders' &&
      response.request().method() === 'GET' &&
      (!filtering || (url.searchParams.get('status') || 'all') === status)
    );
  });
  await page.getByLabel('Order status', { exact: true }).selectOption(status);
  const response = await changed;
  assert.equal(response.status(), 200, 'The selected filter request must succeed');
  const value = await response.json();
  await check(
    phase + ' selector HTTP result ' + status,
    expectedOrders(filtering ? status : 'all'),
    orderProjection(value.orders),
  );
}
async function expectStatusValue(page, expected) {
  const control = page.getByLabel('Order status', { exact: true });
  const deadline = Date.now() + 15000;
  let actual;
  while (Date.now() < deadline) {
    actual = await control.inputValue({ timeout: Math.max(1, deadline - Date.now()) });
    if (actual === expected) return actual;
    await pause(Math.min(100, Math.max(0, deadline - Date.now())));
  }
  assert.equal(actual, expected, 'Order status must reach the expected value within 15 seconds');
}
async function visibleIds(page) {
  return page
    .locator('[data-order-id]:visible')
    .evaluateAll((nodes) => nodes.map((node) => node.dataset.orderId));
}
async function expectIds(page, ids) {
  await page.waitForFunction((expected) => {
    const visible = (node) =>
      !!node &&
      node.getClientRects().length > 0 &&
      !['hidden', 'collapse'].includes(getComputedStyle(node).visibility);
    const rows = [...document.querySelectorAll('[data-order-id]')].filter(visible);
    const count = document.querySelector('#result-count');
    const digits = count?.textContent?.match(/\d+/g);
    return (
      JSON.stringify(rows.map((node) => node.dataset.orderId)) === JSON.stringify(expected) &&
      visible(count) &&
      digits?.length === 1 &&
      Number(digits[0]) === expected.length
    );
  }, ids);
  return visibleIds(page);
}
async function expectVisibleContents(page, status) {
  for (const order of expectedOrders(status)) {
    const value = await page.locator('[data-order-id="' + order.id + '"]:visible').innerText();
    const normalized = value.toLowerCase();
    await check(
      phase + ' visible contents ' + status + '/' + order.id,
      {
        id: true,
        customer: true,
        status: true,
        total: true,
      },
      {
        id: value.includes(order.id),
        customer: normalized.includes(order.customer.toLowerCase()),
        status: new RegExp('\\b' + order.status + '\\b').test(normalized),
        total: new RegExp('(?:^|[^0-9])' + order.total + '(?:\\.0{1,2})?(?:[^0-9]|$)').test(value),
      },
    );
  }
}
async function check(name, expected, actual) {
  const record = { phase, name, expected, actual, passed: false };
  report.acceptance.push(record);
  try {
    assert.deepEqual(actual, expected);
    record.passed = true;
  } finally {
    if (!preflightOnly) await jsonFile(join(artifacts, 'acceptance.json'), report.acceptance);
  }
}
async function baseline() {
  const app = await application('baseline');
  let opened;
  try {
    await check(
      'baseline application is runnable',
      200,
      (await requestApplication(app.origin, '/api/health')).status,
    );
    const all = await requestApplication(app.origin, '/api/orders');
    await check(
      'baseline original data is present',
      expectedIds(),
      all.body.orders.map((item) => item.id),
    );
    const paid = await requestApplication(app.origin, '/api/orders?status=paid');
    await check(
      'baseline proves server filter is missing',
      expectedIds(),
      paid.body.orders.map((item) => item.id),
    );
    assert.notDeepEqual(
      paid.body.orders.map((item) => item.id),
      expectedIds('paid'),
    );
    opened = await appPage(app.origin);
    await expectIds(opened.page, expectedIds());
    await selectStatus(opened.page, 'paid', false);
    await expectIds(opened.page, expectedIds());
    await check(
      'baseline proves browser selection does not filter',
      expectedIds(),
      await visibleIds(opened.page),
    );
    await opened.page.screenshot({ path: join(artifacts, 'baseline.png'), fullPage: true });
    await check('baseline browser has no unrelated errors', [], opened.errors);
    await check('baseline makes no external requests', [], opened.externalRequests);
  } finally {
    await opened?.page.close();
    await app.stop();
  }
}
async function acceptApplication(stage, persistence, candidate) {
  assert.equal(candidate?.state, 'available');
  const declared = new Map();
  for (const component of candidate.manifest.input.components) {
    for (const input of component.build.inputs) {
      assert.equal(input.source, 'app');
      for (const file of input.files) {
        assert.match(file.sha256, /^[a-f0-9]{64}$/);
        if (declared.has(file.path)) assert.equal(declared.get(file.path), file.sha256);
        declared.set(file.path, file.sha256);
      }
    }
  }
  const expected = Object.fromEntries(
    files.map((path) => {
      assert.ok(declared.has(path), 'The exact candidate must declare application input ' + path);
      return [path, declared.get(path)];
    }),
  );
  const before = await snapshot(files, root);
  await check(stage + ' exact candidate sources before application startup', expected, before);
  const applicationRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'clinx-candidate-' + stage + '-')),
  );
  const evidenceRoot = join(artifacts, 'application', stage);
  report.acceptanceDirectories ||= {};
  report.acceptanceDirectories[stage] = applicationRoot;
  report.acceptanceArtifactDirectories ||= {};
  report.acceptanceArtifactDirectories[stage] = evidenceRoot;
  for (const file of files) {
    const bytes = await readFile(join(root, file));
    assert.equal(hash(bytes), expected[file], 'Candidate source changed before copying ' + file);
    for (const directory of [applicationRoot, evidenceRoot]) {
      await mkdir(dirname(join(directory, file)), { recursive: true });
      await writeFile(join(directory, file), bytes, { flag: 'wx' });
    }
  }
  await check(
    stage + ' isolated candidate source copy',
    expected,
    await snapshot(files, applicationRoot),
  );
  await check(
    stage + ' archived candidate source copy',
    expected,
    await snapshot(files, evidenceRoot),
  );
  const app = await application(stage, applicationRoot);
  let opened;
  try {
    const unfiltered = await requestApplication(app.origin, '/api/orders');
    await check(stage + ' missing HTTP status defaults to all', 200, unfiltered.status);
    await check(
      stage + ' complete unfiltered order data',
      expectedOrders(),
      orderProjection(unfiltered.body.orders),
    );
    for (const status of ['all', 'paid', 'pending', 'cancelled', 'refunded']) {
      const value = await requestApplication(app.origin, '/api/orders?status=' + status);
      await check(stage + ' HTTP status ' + status, 200, value.status);
      await check(
        stage + ' HTTP filter ' + status,
        expectedOrders(status),
        orderProjection(value.body.orders),
      );
    }
    await check(
      stage + ' invalid API filter',
      400,
      (await requestApplication(app.origin, '/api/orders?status=invalid')).status,
    );
    opened = await appPage(app.origin);
    const page = opened.page;
    await expectIds(page, expectedIds());
    for (const status of ['paid', 'pending', 'cancelled', 'refunded', 'all']) {
      await selectStatus(page, status);
      await check(
        stage + ' browser filter ' + status,
        expectedIds(status),
        await expectIds(page, expectedIds(status)),
      );
      await expectVisibleContents(page, status);
    }
    await selectStatus(page, 'paid');
    await expectIds(page, expectedIds('paid'));
    await page.reload({ waitUntil: 'networkidle' });
    if (!persistence) {
      await check(
        'initial limitation confirmed for feedback refinement: selected filter resets on reload',
        'all',
        await page.getByLabel('Order status', { exact: true }).inputValue(),
      );
      await check(
        'initial limitation confirmed for feedback refinement: reload shows all orders',
        expectedIds(),
        await expectIds(page, expectedIds()),
      );
    } else {
      await check(
        'feedback refinement: selection survives reload',
        'paid',
        await page.getByLabel('Order status', { exact: true }).inputValue(),
      );
      await check(
        'feedback refinement: filtered results survive reload',
        expectedIds('paid'),
        await expectIds(page, expectedIds('paid')),
      );
      await selectStatus(page, 'pending');
      await expectIds(page, expectedIds('pending'));
      await check(
        'feedback refinement: URL records selection',
        'pending',
        new URL(page.url()).searchParams.get('status'),
      );
      await page.goBack({ waitUntil: 'networkidle' });
      await expectStatusValue(page, 'paid');
      await check(
        'feedback refinement: Back restores the preceding filter',
        'paid',
        await page.getByLabel('Order status', { exact: true }).inputValue(),
      );
      await expectIds(page, expectedIds('paid'));
      await page.goForward({ waitUntil: 'networkidle' });
      await expectStatusValue(page, 'pending');
      await check(
        'feedback refinement: Forward restores the later filter',
        'pending',
        await page.getByLabel('Order status', { exact: true }).inputValue(),
      );
      await expectIds(page, expectedIds('pending'));
      await page.goto(app.origin + '/?status=paid', { waitUntil: 'networkidle' });
      await check(
        'feedback refinement: direct URL restores filter',
        'paid',
        await page.getByLabel('Order status', { exact: true }).inputValue(),
      );
      await expectIds(page, expectedIds('paid'));
    }
    await page.screenshot({ path: join(artifacts, stage + '.png'), fullPage: true });
    await check(stage + ' browser errors', [], opened.errors);
    await check(stage + ' external requests', [], opened.externalRequests);
    const after = await snapshot(files, root);
    await check(stage + ' exact candidate sources after independent acceptance', expected, after);
    await check(
      stage + ' isolated candidate source copy remains unchanged',
      expected,
      await snapshot(files, applicationRoot),
    );
    await check(
      stage + ' archived candidate source copy remains unchanged',
      expected,
      await snapshot(files, evidenceRoot),
    );
    await jsonFile(join(artifacts, stage + '-input-hashes.json'), {
      candidate: { id: candidate.id, digest: candidate.digest },
      applicationRoot,
      evidenceRoot,
      declared: expected,
      before,
      after,
    });
  } finally {
    await opened?.page.close();
    await app.stop();
  }
}

// Serialized into the temporary app as a model-invoked capture command.
// It runs actual syntax/API checks, never the independent Chromium acceptance.
async function captureCandidateMain() {
  const assert = (await import('node:assert/strict')).default;
  const { readFile, writeFile, mkdir, access } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { spawn, execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const config = JSON.parse(await readFile('.clinx/acceptance/capture-config.json', 'utf8'));
  const stage = process.argv[2],
    delivery = process.argv[3];
  assert.ok(['phase1', 'phase2'].includes(stage));
  assert.equal(delivery, config.phaseIds[stage]);
  const load = (name) => import(pathToFileURL(join(config.packageRoot, 'dist', name + '.js')).href);
  const { candidateGoalProducer } = await load('candidate-goal-producer');
  const { saveCandidate, readCandidate } = await load('experience-candidates');
  const { sha256, canonical } = await load('files');
  const directory = join(config.root, '.clinx/acceptance/captures', stage);
  await mkdir(directory, { recursive: true });
  const inputPath = join(directory, 'candidate-input.json');
  const receiptPath = join(directory, 'receipt.json');
  const finish = async (candidate) => {
    const receipt = {
      stage,
      registeredBy: 'real-agent-invoked-capture-command',
      candidate: { id: candidate.id, digest: candidate.digest },
      producer: candidate.manifest.input.producer,
      finalReport: {
        version: 1,
        kind: 'clinx-goal-results',
        taskId: config.taskId,
        delivery,
        summary:
          'Implemented ' +
          stage +
          '; capture command ran syntax and HTTP checks. Independent harness browser acceptance has not yet run.',
        results: [],
        candidates: [{ id: candidate.id, digest: candidate.digest }],
      },
    };
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
    console.log(JSON.stringify(receipt, null, 2));
  };
  let previous;
  try {
    previous = JSON.parse(await readFile(inputPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (previous) {
    const saved = await readCandidate(config.root, config.taskId, previous.id);
    if (saved.state !== 'available' || canonical(saved.manifest.input) !== canonical(previous))
      throw new Error(
        'Earlier candidate registration is unknown; inspect the retained input, do not replay or create another candidate.',
      );
    return finish(saved);
  }
  try {
    await access(
      join(config.root, '.clinx/experience-candidates', config.taskId, config.candidateIds[stage]),
    );
    throw new Error(
      'Candidate directory already exists without this capture request; inspect original records.',
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const checks = {
    version: 1,
    actor: 'real-agent-invoked-capture-command',
    stage,
    startedAt: new Date().toISOString(),
    checks: [],
    independentBrowserAcceptance: 'not-run',
  };
  const execute = promisify(execFile);
  for (const file of ['web/app.js', 'service/server.mjs']) {
    const output = await execute(process.execPath, ['--check', file], {
      cwd: config.root,
      timeout: 20000,
    });
    checks.checks.push({
      command: [process.execPath, '--check', file],
      exitCode: 0,
      stdout: output.stdout,
      stderr: output.stderr,
    });
  }
  const child = spawn(process.execPath, ['service/server.mjs'], {
    cwd: config.root,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout = (stdout + chunk).slice(-64000);
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-64000);
  });
  const exited = new Promise((done) => child.once('exit', done));
  try {
    const origin = await new Promise((done, reject) => {
      let text = '';
      const timer = setTimeout(
        () => reject(new Error('Capture application readiness timeout')),
        15000,
      );
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error('Capture application exited: ' + code));
      });
      child.stdout.on('data', (chunk) => {
        text += chunk;
        for (const line of text.split('\n'))
          if (line.startsWith('CLINX_APP_READY ')) {
            try {
              const value = JSON.parse(line.slice('CLINX_APP_READY '.length));
              const url = new URL(value.origin);
              assert.equal(url.hostname, '127.0.0.1');
              assert.equal(url.protocol, 'http:');
              clearTimeout(timer);
              done(url.origin);
            } catch (error) {
              clearTimeout(timer);
              reject(error);
            }
          }
      });
    });
    for (const status of ['all', 'paid', 'pending', 'refunded']) {
      const path = '/api/orders?status=' + status;
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(10000) });
      const body = await response.json();
      assert.equal(response.status, 200);
      const expected = config.orders
        .filter((order) => status === 'all' || order.status === status)
        .map((order) => order.id);
      assert.deepEqual(
        body.orders.map((order) => order.id),
        expected,
      );
      checks.checks.push({
        method: 'GET',
        path,
        status: response.status,
        expectedIds: expected,
        actualIds: body.orders.map((order) => order.id),
        passed: true,
      });
    }
    const response = await fetch(origin + '/api/orders?status=invalid', {
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, 400);
    checks.checks.push({
      method: 'GET',
      path: '/api/orders?status=invalid',
      status: response.status,
      passed: true,
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))]);
    }
    checks.application = { stdout, stderr, exitCode: child.exitCode, signal: child.signalCode };
  }
  assert.ok(
    child.exitCode !== null || child.signalCode !== null,
    'Capture check server did not confirm exit',
  );
  checks.finishedAt = new Date().toISOString();
  const checksPath = '.clinx/acceptance/captures/' + stage + '/checks.json';
  await writeFile(join(config.root, checksPath), JSON.stringify(checks, null, 2) + '\n', {
    flag: 'w',
  });
  let producer;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      producer = (await candidateGoalProducer(config.root, config.taskId, delivery)).producer;
      break;
    } catch (error) {
      if (attempt === 11) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
  const sources = await Promise.all(
    config.files.map(async (path) => ({
      path,
      sha256: sha256(await readFile(join(config.root, path))),
    })),
  );
  const predecessor =
    stage === 'phase2'
      ? JSON.parse(
          await readFile(
            join(config.root, '.clinx/acceptance/captures/phase1/receipt.json'),
            'utf8',
          ),
        ).candidate
      : undefined;
  const input = {
    version: 1,
    id: config.candidateIds[stage],
    title:
      stage === 'phase1'
        ? 'Order status filtering'
        : 'Order filtering with retained navigation state',
    producer,
    components: [
      {
        id: 'web',
        title: 'Browser application',
        summary:
          'Vanilla JS order filter; browser acceptance is performed separately after Goal completion.',
        build: {
          identity: stage + '-source-capture',
          inputs: [
            {
              source: 'app',
              scope: 'web sources',
              files: sources.filter((file) => file.path.startsWith('web/')),
            },
          ],
          configuration: [],
          records: ['checks'],
        },
        artifacts: ['html', 'client', 'style'],
        dependsOn: ['service'],
      },
      {
        id: 'service',
        title: 'Order HTTP service',
        build: {
          identity: stage + '-source-capture',
          inputs: [
            {
              source: 'app',
              scope: 'service sources',
              files: sources.filter((file) => file.path.startsWith('service/')),
            },
          ],
          configuration: [],
          records: ['checks'],
        },
        artifacts: ['server', 'data'],
        dependsOn: [],
      },
    ],
    artifacts: ['html', 'client', 'style', 'server', 'data'].map((id) => ({
      id,
      kind: 'local',
      original: id,
    })),
    entries: [],
    originals: [
      {
        id: 'checks',
        path: checksPath,
        description:
          'Actual model-invoked capture-command syntax and HTTP check output; no independent browser result.',
      },
      ...['html', 'client', 'style', 'server', 'data'].map((id, index) => ({
        id,
        path: config.files[index],
        description: 'Captured application source: ' + config.files[index],
        expectedSha256: sources[index].sha256,
      })),
    ],
    ...(predecessor ? { predecessor } : {}),
    limitations: [
      'Original synthetic application and data; no deployment or business acceptance.',
      'Registered by the real agent through the provided capture helper, using the actual native Goal turn.',
      'Candidate contains source files; HTML references sibling assets and is not a self-contained deployed preview.',
      'The independent harness starts node service/server.mjs after Goal completion; there is no persistent experience URL.',
      'Capture checks cover syntax and HTTP. Independent Chromium acceptance is recorded outside this candidate afterward.',
    ],
  };
  await writeFile(inputPath, JSON.stringify(input, null, 2) + '\n', { flag: 'wx' });
  const candidate = await saveCandidate(config.root, config.taskId, input);
  await finish(candidate);
}

async function setupFixture() {
  await mkdir(join(root, 'web'), { recursive: true });
  await mkdir(join(root, 'service'), { recursive: true });
  await mkdir(join(root, '.clinx/acceptance'), { recursive: true });
  await writeFile(join(root, 'service/orders.json'), JSON.stringify(orders, null, 2) + '\n');
  await writeFile(
    join(root, 'service/server.mjs'),
    [
      "import { createServer } from 'node:http';",
      "import { readFile } from 'node:fs/promises';",
      "const orders = JSON.parse(await readFile(new URL('./orders.json', import.meta.url), 'utf8'));",
      "const assets = { '/': ['../web/index.html', 'text/html; charset=utf-8'], '/app.js': ['../web/app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['../web/styles.css', 'text/css; charset=utf-8'] };",
      "function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }",
      'const server = createServer(async (req, res) => {',
      '  try {',
      "    const url = new URL(req.url, 'http://127.0.0.1');",
      "    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });",
      "    if (url.pathname === '/api/health') return json(res, 200, { ok: true });",
      "    if (url.pathname === '/api/orders') return json(res, 200, { orders });",
      '    const asset = assets[url.pathname];',
      "    if (!asset) return json(res, 404, { error: 'Not found' });",
      "    res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-store' });",
      '    res.end(await readFile(new URL(asset[0], import.meta.url)));',
      "  } catch { json(res, 500, { error: 'Request failed' }); }",
      '});',
      "server.listen(Number(process.env.PORT || 0), '127.0.0.1', () => {",
      "  console.log('CLINX_APP_READY ' + JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port }));",
      '});',
      "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
      '',
    ].join('\n'),
  );
  await writeFile(
    join(root, 'web/index.html'),
    [
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
      '<title>Fieldnote Orders</title><link rel="stylesheet" href="/styles.css"></head><body>',
      '<main><p class="eyebrow">FIELDNOTE / OPERATIONS</p><h1>Orders</h1><p>Review the orders that need your attention.</p>',
      '<label for="status-filter">Order status</label><select id="status-filter">',
      '<option value="all">All statuses</option><option value="paid">Paid</option><option value="pending">Pending</option>',
      '<option value="cancelled">Cancelled</option><option value="refunded">Refunded</option></select>',
      '<p id="result-count" role="status">Loading orders...</p><ul id="orders"></ul></main>',
      '<script src="/app.js" type="module"></script></body></html>',
      '',
    ].join('\n'),
  );
  await writeFile(
    join(root, 'web/app.js'),
    [
      "const filter = document.getElementById('status-filter');",
      "const list = document.getElementById('orders');",
      "const count = document.getElementById('result-count');",
      'async function loadOrders() {',
      "  count.textContent = 'Loading orders...';",
      "  const response = await fetch('/api/orders');",
      '  const { orders } = await response.json();',
      '  list.replaceChildren(...orders.map((order) => {',
      "    const row = document.createElement('li');",
      '    row.dataset.orderId = order.id;',
      '    row.dataset.status = order.status;',
      "    row.textContent = order.id + ' / ' + order.customer + ' / ' + order.status + ' / $' + order.total;",
      '    return row;',
      '  }));',
      "  count.textContent = orders.length + ' orders';",
      '}',
      "filter.addEventListener('change', () => void loadOrders());",
      'void loadOrders();',
      '',
    ].join('\n'),
  );
  await writeFile(
    join(root, 'web/styles.css'),
    'body{margin:0;background:#f5f5f1;color:#18231e;font:16px system-ui,sans-serif}main{max-width:900px;margin:64px auto;padding:32px;background:white;border:1px solid #dce1d8;border-radius:16px}.eyebrow{font-size:12px;letter-spacing:.15em;color:#55725c}h1{font-size:40px;margin:12px 0}label{display:block;margin-top:28px;font-weight:600}select{font:inherit;margin-top:8px;padding:10px 32px 10px 12px;border:1px solid #bac8bd;border-radius:8px}ul{padding:0;list-style:none}li{padding:18px 0;border-top:1px solid #e2e8e3}#result-count{color:#52695a}\n',
  );
  await jsonFile(join(root, 'clinx.config.json'), {
    version: 1,
    name: 'real-goal-app',
    displayName: 'Original order filtering application',
    sources: [{ id: 'app', name: 'Web and service application', path: '.', inputs: files }],
    checks: [],
  });
  await jsonFile(join(root, '.clinx/acceptance/capture-config.json'), {
    root,
    packageRoot,
    taskId,
    files,
    orders,
    phaseIds,
    candidateIds,
  });
  await writeFile(
    join(root, '.clinx/acceptance/capture-candidate.mjs'),
    '// Model-invoked capture helper. Do not modify this harness-owned file.\n(' +
      captureCandidateMain.toString() +
      ')().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });\n',
  );
  protectedInputs = await snapshot(
    [
      'clinx.config.json',
      '.clinx/acceptance/capture-config.json',
      '.clinx/acceptance/capture-candidate.mjs',
      'service/orders.json',
    ],
    root,
  );
  report.fixtureBefore = await snapshot(files, root);
  report.protectedInputsBefore = protectedInputs;
}

async function expectAbsent(path, description) {
  try {
    await stat(path);
    throw new Error(
      description + ' already exists; inspect the retained original instead of replacing it',
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
function assertKnownNotSentNative(native) {
  assert.ok(
    native?.threadId && native.threadAck,
    'The exact acknowledged native thread is required',
  );
  assert.equal(native.threadDispatched, true);
  assert.equal(native.submission, 'not-sent');
  assert.equal(native.goalDispatched, false);
  assert.equal(native.goalAck, null);
  assert.equal(native.goalAnchor, null);
  assert.equal(native.goal, null);
  assert.equal(native.goalIdentityDigest, null);
  assert.deepEqual(native.turns, []);
  assert.equal(native.threadAck.native.thread.status.type, 'idle');
  assert.equal(native.nativePolicy.cwd, root);
}
function confirmedRetainedGoalIdentity(native, id) {
  const originals = [native.goalAck, native.goalAnchor].filter((value) => value != null);
  let identity = null;
  for (const original of originals) {
    assert.equal(native.goalDispatched, true);
    const receipt = hostGoalAckSchema.parse(original);
    assert.equal(receipt.id, id);
    assert.equal(receipt.taskId, taskId);
    assert.equal(receipt.requestDigest, native.requestDigest);
    assert.equal(receipt.goal.threadId, native.threadId);
    assert.equal(receipt.goal.objective, native.request.objective);
    const digest = nativeGoalIdentityDigest(receipt.goal);
    if (identity) assert.equal(digest, identity, 'Retained native confirmations disagree');
    identity = digest;
  }
  return identity;
}
async function retainedArchive(value, path, bytes) {
  assert.equal(value.version, 1);
  assert.equal(value.taskId, taskId);
  assert.equal(await realpath(value.temporaryWorkspace), root);
  assert.equal(value.cleanup.temporaryWorkspaceRemoved, false);
  assert.equal(value.requestCount.feedbackSubmissions, 0);
  assert.equal(value.packageInputsUnchanged, true);
  assert.deepEqual(value.packageInputsBefore, value.packageInputsAfter);
  assert.deepEqual(value.protectedInputsBefore, value.protectedInputsAfter);
  const id = value.cleanup.deliveryStop.id;
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(value.goals.length, 1, 'Only an unfinished first phase may be resumed');
  assert.equal(value.goals[0].stage, 'phase1');
  assert.equal(value.goals[0].id, id);
  const directory = join(root, '.clinx/delivery-delegations', taskId, id);
  const parent = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8'));
  assert.equal(parent.version, 2);
  assert.equal(parent.driver, 'native-goal');
  assert.equal(parent.taskId, taskId);
  assert.equal(parent.input.id, id);
  assert.equal(parent.cwd, root);
  const parentDigest = hash(canonical(parent));
  const binding = JSON.parse(await readFile(join(directory, 'native-binding.json'), 'utf8'));
  assert.equal(binding.requestDigest, parentDigest);
  const native = await readHostGoal(root, taskId, id);
  assert.equal(native.request.taskId, taskId);
  assert.equal(native.request.id, id);
  assert.equal(native.request.cwd, root);
  assert.equal(hash(canonical(native.request)), native.requestDigest);
  assert.equal(binding.inputDigest, native.inputDigest);
  assert.equal(binding.contextDigest, native.request.input.contextDigest);
  assert.equal(binding.taskDigest, native.request.input.taskDigest);
  const identity = confirmedRetainedGoalIdentity(native, id);
  let kind;
  if (value.cleanup.deliveryStop.state === 'blocked') {
    kind = 'confirmed-not-sent';
    assert.equal(value.result, 'native-delivery-blocked');
    assert.equal(value.cleanup.deliveryStop.stopCheck, null);
    assertKnownNotSentNative(native);
    assert.equal(identity, null);
    const refusal = JSON.parse(await readFile(join(directory, 'start-result.json'), 'utf8'));
    assert.equal(refusal.requestDigest, parentDigest);
    assert.equal(refusal.state, 'failed');
    const issue = JSON.parse(await readFile(join(directory, 'native/prepare-issue.json'), 'utf8'));
    assert.equal(issue.version, 1);
    assert.equal(issue.id, id);
    assert.equal(issue.taskId, taskId);
    assert.equal(issue.requestDigest, native.requestDigest);
    assert.equal(issue.phase, 'prepare');
    assert.match(issue.issue, /^Native preparation stopped at host-policy:/);
    assert.equal(native.nativeIssue, issue.issue);
    for (const file of ['goal-dispatch.json', 'goal-ack.json', 'goal-observed.json'])
      await expectAbsent(join(directory, 'native', file), 'The known-not-sent ' + file);
    assert.equal(value.requestCount.nativeGoalsConfirmed, 0);
    // A first attempt may be refused before sending a Goal. Only attempts that
    // actually name a predecessor require a retained preceding report.
    assert.equal(
      Boolean(value.resume),
      Boolean(parent.input.selection.continuation),
      'A blocked continuation must retain its preceding report',
    );
  } else if (value.cleanup.deliveryStop.state === 'unknown') {
    kind = 'acknowledged-awaiting-terminal';
    assert.ok(value.resume?.captureAttempt, 'The unknown attempt needs its exact capture inputs');
    assert.equal(value.cleanup.deliveryStop.stopCheck, null);
    assert.equal(native.submission, 'acknowledged');
    assert.ok(
      native.goalAck && identity,
      'An actual durable ACK is required, not a dispatch attempt',
    );
    assert.equal(native.goal, null);
    assert.equal(native.goalIdentityDigest, null);
    assert.equal(native.observation?.goal, null);
    assert.equal(native.stopCheck, null);
  } else {
    kind = 'confirmed-stop';
    assert.equal(value.cleanup.deliveryStop.state, 'stopped');
    assert.equal(value.cleanup.deliveryStop.stopCheck?.state, 'confirmed');
    assert.equal(native.goal?.status, 'paused');
    assert.equal(native.stopCheck?.state, 'confirmed');
    assert.ok(identity);
    assert.equal(native.goalIdentityDigest, identity);
  }
  const posts = value.requestCount.deliveryStartPosts ?? value.requestCount.goalSubmissions;
  assert.ok(Number.isSafeInteger(posts) && posts === 1);
  retainedReports.set(path, hash(bytes));
  return { value, path, bytes, id, directory, parent, parentDigest, native, identity, kind, posts };
}
function assertRetainedDeliveryView(previous) {
  assert.equal(previous?.id, originalPhase1Id);
  assert.equal(previous.taskId, taskId);
  assert.equal(previous.driver, 'native-goal');
  assert.equal(previous.requestDigest, retainedParentDigest);
  assert.equal(previous.pendingRequests, 0);
  assert.deepEqual(previous.nativeGoal?.pending, []);
  assert.equal(previous.nativeGoal.requestDigest, retainedNative.requestDigest);
  assert.equal(previous.nativeGoal.threadId, retainedNative.threadId);
  if (resumeKind === 'acknowledged-awaiting-terminal') {
    assert.equal(previous.state, 'unknown');
    assert.equal(previous.nativeState, null);
    assert.equal(previous.continuationBasis, null);
    assert.equal(previous.stopCheck, null);
    assert.equal(previous.nativeGoal.goal, null);
    assert.equal(
      confirmedRetainedGoalIdentity(previous.nativeGoal, originalPhase1Id),
      retainedGoalIdentity,
    );
    return;
  }
  assert.deepEqual(previous.continuationBasis, {
    id: originalPhase1Id,
    requestDigest: retainedParentDigest,
  });
  if (resumeKind === 'confirmed-not-sent') {
    assert.equal(previous.state, 'blocked');
    assert.equal(previous.nativeState, null);
    assertKnownNotSentNative(previous.nativeGoal);
    assert.equal(previous.nativeGoal.nativeIssue, retainedNative.nativeIssue);
    assert.equal(previous.nativeGoal.policyDigest, retainedNative.policyDigest);
  } else {
    assert.equal(previous.state, 'stopped');
    assert.equal(previous.stopCheck?.state, 'confirmed');
    assert.equal(previous.nativeGoal.goalIdentityDigest, retainedGoalIdentity);
  }
}
async function validatePauseEvidence() {
  if (resumeKind !== 'acknowledged-awaiting-terminal') {
    assert.ok(!pauseEvidencePath, 'This retained state does not require separate pause evidence');
    return null;
  }
  if (!pauseEvidencePath) return null;
  const bytes = pauseEvidenceBytes;
  assert.ok(bytes, 'Pause evidence bytes were not verified');
  const value = JSON.parse(bytes.toString('utf8'));
  assert.equal(value.version, 1);
  assert.equal(value.mode, 'native-exact-goal-pause');
  assert.equal(value.result, 'exact-goal-pause-confirmed');
  assert.equal(value.stopConfirmed, true);
  assert.equal(value.persistentGoalStopConfirmed, true);
  const binding = {
    taskId,
    deliveryId: originalPhase1Id,
    parentRequestDigest: retainedParentDigest,
    nativeRequestDigest: retainedNative.requestDigest,
    threadId: retainedNative.threadId,
    goalIdentityDigest: retainedGoalIdentity,
  };
  for (const [key, expected] of Object.entries(binding)) assert.equal(value.plan[key], expected);
  assert.equal(await realpath(value.plan.cwd), root);
  assert.match(value.plan.turnId, /^[a-zA-Z0-9_-]{1,128}$/);
  for (const key of ['configUnchanged', 'archiveUnchanged', 'modulesUnchanged', 'scriptUnchanged'])
    assert.equal(value[key], true);
  for (const name of ['config', 'archive', 'modules']) {
    const before = value[name + 'Before'];
    assert.ok(
      before && typeof before === 'object' && !Array.isArray(before) && Object.keys(before).length,
      'Missing ' + name + ' snapshot in pause evidence',
    );
    assert.deepEqual(before, value[name + 'After']);
  }
  assert.deepEqual(value.cleanup.issues, []);
  if (Object.hasOwn(value, 'privateSocketDirectory')) {
    assert.equal(value.cleanup.host?.processGone, true);
    assert.equal(value.cleanup.host?.groupGone, true);
    assert.deepEqual(value.cleanup.host?.remaining, []);
    assert.equal(value.cleanup.nativeEndpoint?.confirmed, true);
    assert.equal(value.cleanup.privateSocketDirectoryRemoved, true);
  }
  assert.match(value.scriptSha256, /^[a-f0-9]{64}$/);
  const directory = join(root, '.clinx/delivery-delegations', taskId, originalPhase1Id);
  const archivePaths = Object.keys(value.archiveAfter);
  for (const path of archivePaths) {
    assert.ok(!path.startsWith('/') && !path.split('/').includes('..'));
    assert.match(value.archiveAfter[path], /^[a-f0-9]{64}$/);
  }
  for (const path of [
    'request.json',
    'native/request.json',
    'native/thread-ack.json',
    'native/goal-ack.json',
  ])
    assert.ok(archivePaths.includes(path));
  assert.deepEqual(await snapshot(archivePaths, directory), value.archiveAfter);
  const turnPaths = archivePaths.filter((path) =>
    path.startsWith('native/turns/' + value.plan.turnId + '-'),
  );
  assert.equal(turnPaths.length, 1, 'The pause must name the exact retained turn');
  const turn = JSON.parse(await readFile(join(directory, turnPaths[0]), 'utf8'));
  for (const [key, expected] of Object.entries({
    id: originalPhase1Id,
    taskId,
    requestDigest: retainedNative.requestDigest,
    threadId: retainedNative.threadId,
    goalIdentityDigest: retainedGoalIdentity,
  }))
    assert.equal(turn[key], expected);
  assert.equal(turn.turn.id, value.plan.turnId);
  const originalGoal = retainedNative.goalAck.goal;
  function pausedGoal(goal, status) {
    assert.equal(goal.present, true);
    assert.equal(goal.threadIdMatches, true);
    assert.equal(goal.matchesOriginalAck, true);
    assert.equal(goal.identityDigest, retainedGoalIdentity);
    assert.equal(goal.createdAt, originalGoal.createdAt);
    assert.equal(goal.status, status);
  }
  assert.ok(Array.isArray(value.observations));
  const beforeStatus = value.observations[0]?.goal?.status;
  assert.ok(['active', 'paused'].includes(beforeStatus));
  const immediatePrePause =
    value.plan.additionalImmediatePreDispatchRound === true && beforeStatus === 'active';
  assert.deepEqual(
    value.observations.map((entry) => [entry.phase, entry.round]),
    [
      ['before', 1],
      ['before', 2],
      ...(immediatePrePause ? [['immediately-before-pause', 1]] : []),
      ['after', 1],
      ['after', 2],
    ],
    'Pause evidence must retain the complete ordered observation sequence',
  );
  if (immediatePrePause)
    assert.equal(
      value.observations[2].goal.updatedAt,
      value.observations[1].goal.updatedAt,
      'The Goal changed immediately before the pause',
    );
  for (const observation of value.observations) {
    assert.equal(observation.thread.id, retainedNative.threadId);
    assert.equal(observation.thread.idMatches, true);
    assert.equal(observation.thread.cwdMatches, true);
    assert.equal(observation.thread.ephemeral, false);
    assert.equal(observation.thread.activeFlagsWellFormed, true);
    assert.equal(observation.thread.activeFlagCount, 0);
    assert.ok(['notLoaded', 'idle'].includes(observation.thread.status));
    if (observation.phase !== 'after') assert.equal(observation.thread.status, 'notLoaded');
    assert.equal(observation.expectedLatestTurn, true);
    assert.equal(observation.hasInProgressTurn, false);
    assert.ok(observation.turns.length >= 1 && observation.turns.length <= 2);
    assert.equal(observation.turns[0].id, value.plan.turnId);
    for (const metadata of observation.turns)
      assert.ok(['completed', 'failed', 'interrupted'].includes(metadata.status));
    pausedGoal(observation.goal, observation.phase === 'after' ? 'paused' : beforeStatus);
  }
  for (const key of [
    'threadStarts',
    'threadResumes',
    'turnStarts',
    'turnInterrupts',
    'approvalReplies',
  ])
    assert.equal(value.mutations[key], 0);
  const pauseCalls = value.nativeMethods.filter((entry) => entry.method === 'thread/goal/set');
  const evidenceFiles = {
    report: {
      path: pauseEvidencePath,
      sha256: hash(bytes),
      expectedSha256: pauseEvidenceSha256,
    },
  };
  if (beforeStatus === 'active') {
    assert.equal(value.pause.disposition, 'paused-once');
    assert.equal(value.pause.intentWritten, true);
    assert.equal(value.pause.dispatchAttempted, true);
    assert.equal(value.pause.acknowledged, true);
    assert.equal(value.mutations.goalSets, 1);
    assert.equal(pauseCalls.length, 1);
    assert.equal(pauseCalls[0].acknowledged, true);
    pausedGoal(value.pause.ack, 'paused');
    const intentPath = join(dirname(pauseEvidencePath), 'pause-intent.json');
    const ackPath = join(dirname(pauseEvidencePath), 'pause-ack.json');
    const intentBytes = await readFile(intentPath);
    const ackBytes = await readFile(ackPath);
    const intent = JSON.parse(intentBytes.toString('utf8'));
    const ack = JSON.parse(ackBytes.toString('utf8'));
    assert.equal(hash(intentBytes), value.pause.intentDigest);
    assert.equal(intent.version, 1);
    assert.equal(intent.kind, 'exact-native-goal-pause');
    assert.equal(intent.method, 'thread/goal/set');
    assert.equal(intent.latestTurnId, value.plan.turnId);
    assert.deepEqual(intent.params, {
      threadId: retainedNative.threadId,
      origin: 'user',
      status: 'paused',
    });
    assert.equal(intent.paramsDigest, hash(canonical(intent.params)));
    assert.equal(pauseCalls[0].paramsDigest, intent.paramsDigest);
    assert.equal(ack.version, 1);
    assert.equal(ack.intentDigest, hash(intentBytes));
    for (const [key, expected] of Object.entries(binding)) {
      assert.equal(intent[key], expected);
      assert.equal(ack[key], expected);
    }
    assert.deepEqual(ack.goal, value.pause.ack);
    evidenceFiles.intent = { path: intentPath, sha256: hash(intentBytes) };
    evidenceFiles.ack = { path: ackPath, sha256: hash(ackBytes) };
  } else {
    assert.equal(value.pause.disposition, 'already-paused');
    assert.equal(value.pause.intentWritten, false);
    assert.equal(value.pause.dispatchAttempted, false);
    assert.equal(value.pause.acknowledged, false);
    assert.equal(value.mutations.goalSets, 0);
    assert.equal(pauseCalls.length, 0);
  }
  for (const file of Object.values(evidenceFiles)) retainedReports.set(file.path, file.sha256);
  return {
    ...evidenceFiles,
    binding: { ...binding, turnId: value.plan.turnId },
    disposition: value.pause.disposition,
    archivedStateRemainsUnknown: true,
    freshProductPreparationStillRequired: true,
  };
}
async function validateRetainedFixture() {
  assert.equal(resumeReport.version, 1);
  assert.equal(resumeConfig.taskId, taskId);
  assert.match(taskId, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
  assert.equal(await realpath(resumeConfig.root), root);
  assert.equal(
    resumeReport.cleanup.deliveryStop.id,
    originalPhase1Id,
    'The capture config belongs to a different attempt; select the latest retained report',
  );
  const originalPackageRoot = await realpath(resumeReport.runtime.packageRoot);
  assert.equal(await realpath(resumeConfig.packageRoot), originalPackageRoot);
  assert.deepEqual(resumeConfig.files, files);
  assert.deepEqual(resumeConfig.orders, orders);
  for (const id of [
    originalPhase1Id,
    phaseIds.phase1,
    phaseIds.phase2,
    ...Object.values(candidateIds),
  ])
    assert.match(id, /^[a-f0-9-]{36}$/);
  assert.notEqual(phaseIds.phase1, originalPhase1Id);
  assert.equal(phaseIds.phase2, resumeConfig.phaseIds.phase2);
  await check(
    'original recorded package remains unchanged',
    resumeReport.packageInputsAfter,
    await snapshot(Object.keys(resumeReport.packageInputsAfter), originalPackageRoot),
  );
  await check(
    'original protected fixture and helper remain unchanged',
    resumeReport.protectedInputsAfter,
    await snapshot(Object.keys(resumeReport.protectedInputsAfter), root),
  );
  protectedInputs = { ...resumeReport.protectedInputsAfter };
  assert.equal(hash(resumeConfigBytes), protectedInputs[retainedCaptureConfigPath]);
  retainedCaptureHelperBytes = await readFile(join(root, retainedCaptureHelperPath));
  assert.equal(hash(retainedCaptureHelperBytes), protectedInputs[retainedCaptureHelperPath]);
  assert.equal(
    retainedCaptureHelperBytes.toString('utf8').split("'" + retainedCaptureConfigPath + "'").length,
    2,
    'The preserved helper must have exactly one exact config literal',
  );
  if (retainedCaptureAttempt) {
    assert.equal(hash(resumeConfigBytes), retainedCaptureAttempt.config.sha256);
    assert.equal(hash(retainedCaptureHelperBytes), retainedCaptureAttempt.helper.sha256);
    assert.equal(retainedCaptureAttempt.originalsPreserved, true);
  }
  const latest = await retainedArchive(resumeReport, resumeReportPath, resumeReportBytes);
  retainedParentDigest = latest.parentDigest;
  retainedNative = latest.native;
  retainedGoalIdentity = latest.identity;
  originalSocket = latest.native.request.socket;
  resumeKind = latest.kind;
  const chain = [latest];
  let child = latest;
  let childConfigBytes = resumeConfigBytes;
  let childHelperBytes = retainedCaptureHelperBytes;
  while (child.value.resume) {
    assert.ok(chain.length < 3, 'Only the retained 06 to 04 to 03 chain is supported');
    const link = child.value.resume;
    const path = resolve(link.sourceReport);
    assert.ok(!chain.some((entry) => entry.path === path), 'Repeated report link');
    const bytes = await readFile(path);
    assert.equal(hash(bytes), link.sourceReportSha256);
    const ancestor = await retainedArchive(JSON.parse(bytes.toString('utf8')), path, bytes);
    assert.ok(['confirmed-not-sent', 'confirmed-stop'].includes(ancestor.kind));
    assert.equal(ancestor.id, link.originalDeliveryId);
    assert.equal(link.originalGoalIdentityDigest, ancestor.identity);
    if (link.originalParentRequestDigest !== undefined)
      assert.equal(link.originalParentRequestDigest, ancestor.parentDigest);
    if (link.originalNativeRequestDigest !== undefined)
      assert.equal(link.originalNativeRequestDigest, ancestor.native.requestDigest);
    if (link.sourceState !== undefined) assert.equal(link.sourceState, ancestor.kind);
    const previousDelivery = { id: ancestor.id, requestDigest: ancestor.parentDigest };
    assert.deepEqual(link.previousDelivery, previousDelivery);
    assert.deepEqual(child.parent.input.selection.continuation, {
      delivery: ancestor.id,
      requestDigest: ancestor.parentDigest,
      nativeRequestDigest: ancestor.native.requestDigest,
      ...(ancestor.identity ? { goalIdentityDigest: ancestor.identity } : {}),
    });
    const childConfig = JSON.parse(childConfigBytes.toString('utf8'));
    assert.deepEqual(link.newPhaseIds, childConfig.phaseIds);
    assert.deepEqual(link.candidateIds, candidateIds);
    const reservationPath = '.clinx/acceptance/resume-' + ancestor.id + '.json';
    const reservationBytes = await readFile(join(root, reservationPath));
    const reservation = JSON.parse(reservationBytes.toString('utf8'));
    assert.equal(reservation.sourceReportSha256, hash(bytes));
    assert.equal(reservation.taskId, taskId);
    assert.equal(reservation.newDeliveryId, child.id);
    assert.deepEqual(reservation.previousDelivery, previousDelivery);
    assert.equal(resolve(reservation.packageRoot), resolve(child.value.runtime.packageRoot));
    assert.equal(await realpath(reservation.artifacts), await realpath(dirname(child.path)));
    let ancestorConfigBytes;
    const ancestorHelperBytes = await readFile(join(root, baseCaptureHelperPath));
    if (link.captureAttempt) {
      assert.equal(chain.length, 1, 'Only the latest dedicated helper is supported');
      assert.equal(ancestor.kind, 'confirmed-not-sent');
      const capture = link.captureAttempt;
      assert.deepEqual(capture.reservation, {
        path: reservationPath,
        sha256: hash(reservationBytes),
      });
      assert.deepEqual(reservation.captureConfig, capture.config);
      assert.deepEqual(reservation.captureHelper, capture.helper);
      assert.equal(capture.config.path, retainedCaptureConfigPath);
      assert.equal(capture.helper.path, retainedCaptureHelperPath);
      assert.equal(capture.config.sha256, hash(childConfigBytes));
      assert.equal(capture.helper.sha256, hash(childHelperBytes));
      assert.equal(reservation.previousState, ancestor.kind);
      ancestorConfigBytes = await readFile(join(root, baseCaptureConfigPath));
      for (const record of [capture, reservation]) {
        assert.equal(record.originalConfigSha256, hash(ancestorConfigBytes));
        assert.equal(record.originalHelperSha256, hash(ancestorHelperBytes));
      }
      assert.equal(
        childHelperBytes.toString('utf8'),
        ancestorHelperBytes
          .toString('utf8')
          .replace("'" + baseCaptureConfigPath + "'", "'" + capture.config.path + "'"),
      );
    } else {
      assert.equal(ancestor.kind, 'confirmed-stop');
      assert.ok(!ancestor.value.resume, 'The legacy config transition must lead to the baseline');
      const change = link.captureConfigChange;
      assert.equal(resolve(change.reservation), join(root, reservationPath));
      const beforePath = join(dirname(child.path), 'capture-config.before.json');
      const afterPath = join(dirname(child.path), 'capture-config.after.json');
      ancestorConfigBytes = await readFile(beforePath);
      const afterBytes = await readFile(afterPath);
      assert.equal(hash(ancestorConfigBytes), change.beforeSha256);
      assert.equal(hash(afterBytes), change.afterSha256);
      assert.equal(hash(childConfigBytes), change.afterSha256);
      assert.equal(
        hash(ancestorConfigBytes),
        ancestor.value.protectedInputsAfter[baseCaptureConfigPath],
      );
      assert.equal(hash(childHelperBytes), hash(ancestorHelperBytes));
      retainedReports.set(beforePath, hash(ancestorConfigBytes));
      retainedReports.set(afterPath, hash(afterBytes));
    }
    assert.equal(
      hash(ancestorHelperBytes),
      ancestor.value.protectedInputsAfter[baseCaptureHelperPath],
    );
    const ancestorConfig = JSON.parse(ancestorConfigBytes.toString('utf8'));
    assert.equal(ancestorConfig.taskId, taskId);
    assert.equal(await realpath(ancestorConfig.root), root);
    assert.equal(ancestorConfig.phaseIds.phase1, ancestor.id);
    assert.deepEqual(ancestorConfig.candidateIds, candidateIds);
    assert.deepEqual(childConfig, {
      ...ancestorConfig,
      packageRoot: child.value.runtime.packageRoot,
      phaseIds: { ...ancestorConfig.phaseIds, phase1: child.id },
    });
    protectedInputs[reservationPath] = hash(reservationBytes);
    if (resolve(ancestor.value.runtime.packageRoot) === originalPackageRoot)
      assert.deepEqual(ancestor.value.packageInputsAfter, resumeReport.packageInputsAfter);
    chain.push(ancestor);
    child = ancestor;
    childConfigBytes = ancestorConfigBytes;
    childHelperBytes = ancestorHelperBytes;
  }
  const baseline = chain.at(-1);
  assert.ok(
    ['confirmed-stop', 'confirmed-not-sent'].includes(baseline.kind),
    'A baseline must prove no active Goal remains',
  );
  assert.equal(baseline.value.mode, 'new-fixture');
  assert.equal(
    baseline.parent.input.selection.continuation,
    undefined,
    'The original fixture must not omit a preceding delivery',
  );
  const baselineReport = baseline.value;
  const reportChain = chain.map((entry) => ({
    path: entry.path,
    sha256: hash(entry.bytes),
    deliveryId: entry.id,
    state: entry.kind,
  }));
  if (resumeReport.resume?.reportChain)
    assert.deepEqual(resumeReport.resume.reportChain, reportChain.slice(1));
  const baselineEvidence = baselineReport.acceptance.filter((entry) => entry.phase === 'baseline');
  for (const name of [
    'baseline proves server filter is missing',
    'baseline proves browser selection does not filter',
  ])
    assert.equal(baselineEvidence.find((entry) => entry.name === name)?.passed, true);
  for (const entry of chain) {
    assert.deepEqual(entry.value.fixtureBefore, baselineReport.fixtureBefore);
    if (entry.value.resume)
      assert.deepEqual(entry.value.resume.baselineEvidenceReused, baselineEvidence);
  }
  const sourceFilesAtResume = await snapshot(files, root);
  await check(
    'sources match the preserved end-of-attempt snapshot without resetting them',
    await snapshot(files, join(dirname(resumeReportPath), 'workspace')),
    sourceFilesAtResume,
  );
  for (const stage of ['phase1', 'phase2']) {
    await expectAbsent(join(root, '.clinx/acceptance/captures', stage), stage + ' capture');
    await expectAbsent(
      join(root, '.clinx/experience-candidates', taskId, candidateIds[stage]),
      stage + ' candidate',
    );
  }
  await expectAbsent(
    join(root, '.clinx/delivery-delegations', taskId, phaseIds.phase2),
    'The reserved second delivery',
  );
  await expectAbsent(
    join(root, '.clinx/acceptance/resume-' + originalPhase1Id + '.json'),
    'A subsequent attempt reservation',
  );
  retainedPauseEvidence = await validatePauseEvidence();
  report.resume = {
    sourceReport: resumeReportPath,
    sourceReportSha256: hash(resumeReportBytes),
    sourceState: resumeKind,
    reportChain,
    originalTaskId: taskId,
    originalDeliveryId: originalPhase1Id,
    originalParentRequestDigest: retainedParentDigest,
    originalNativeRequestDigest: retainedNative.requestDigest,
    originalNativeThreadId: retainedNative.threadId,
    originalGoalIdentityDigest: retainedGoalIdentity,
    archivedState: {
      report: resumeReport.cleanup.deliveryStop.state,
      nativeGoalStatus: retainedNative.goal?.status ?? null,
      stopCheck: retainedNative.stopCheck,
      goalIdentityFrom: retainedNative.goalAck ? 'durable-ack' : 'observed-anchor-or-none',
    },
    pauseEvidence: retainedPauseEvidence,
    pauseEvidenceRequired: resumeKind === 'acknowledged-awaiting-terminal',
    originalPackageRoot,
    originalPackageInputs: resumeReport.packageInputsAfter,
    validationPackageRoot: packageRoot,
    validationPackageInputs: report.packageInputsBefore,
    originalProtectedInputs: { ...protectedInputs },
    originalCaptureConfig: { path: retainedCaptureConfigPath, sha256: hash(resumeConfigBytes) },
    originalCaptureHelper: {
      path: retainedCaptureHelperPath,
      sha256: hash(retainedCaptureHelperBytes),
    },
    baselineSourceReport: baseline.path,
    baselineRuntimeEvidence: {
      packageRoot: baselineReport.runtime.packageRoot,
      recordedInputs: baselineReport.packageInputsAfter,
      recordedUnchanged: baselineReport.packageInputsUnchanged,
      recordedAt: baselineReport.finishedAt,
      recheckedThisAttempt: baseline.path === resumeReportPath,
      note:
        baseline.path === resumeReportPath
          ? 'The retained execution package was rechecked against its recorded inputs.'
          : 'Historical package evidence is retained through the exact report hash; this attempt does not reopen or execute the ancestor temporary package.',
    },
    baselineEvidenceReused: baselineEvidence,
    baselineFixtureHashes: baselineReport.fixtureBefore,
    sourceFilesAtResume,
    newPhaseIds: phaseIds,
    candidateIds,
    priorDeliveryStartPosts: chain.reduce((sum, entry) => sum + entry.posts, 0),
    priorNativeGoalsConfirmed: chain.filter((entry) => entry.identity !== null).length,
    nativeAcceptanceEvidence: chain.map((entry) => ({
      deliveryId: entry.id,
      originalReportCount: entry.value.requestCount.nativeGoalsConfirmed ?? null,
      confirmedFromExactOriginal: entry.identity !== null,
      goalIdentityDigest: entry.identity,
    })),
    baselineWasRerun: false,
    workspaceWillBeRemoved: false,
  };
  report.fixtureBefore = baselineReport.fixtureBefore;
  report.protectedInputsBefore = { ...protectedInputs };
  if (!preflightOnly) {
    await writeFile(join(artifacts, 'resumed-from-report.json'), resumeReportBytes, { flag: 'wx' });
    for (const [index, entry] of chain.entries())
      await writeFile(join(artifacts, 'retained-report-' + index + '.json'), entry.bytes, {
        flag: 'wx',
      });
    if (retainedPauseEvidence)
      for (const [name, file] of Object.entries(retainedPauseEvidence).filter(
        ([, value]) => value?.path,
      ))
        await writeFile(
          join(artifacts, 'pause-evidence-' + name + '.json'),
          name === 'report' ? pauseEvidenceBytes : await readFile(file.path),
          {
            flag: 'wx',
          },
        );
  }
  await trace('retained-fixture-validated', {
    originalDeliveryId: originalPhase1Id,
    retainedState: resumeKind,
    parentRequestDigest: retainedParentDigest,
    newDeliveryId: preflightOnly ? null : phaseIds.phase1,
    originalPackageRoot,
    validationPackageRoot: packageRoot,
    baselineReused: true,
    pauseEvidenceConfirmed: retainedPauseEvidence !== null,
  });
}
function assertReadyPreparation(prepared, stage) {
  if (prepared.state !== 'ready')
    throw new ObservedBlock(
      'delivery-not-ready',
      'Product preparation is ' +
        prepared.state +
        ': ' +
        (prepared.reason || prepared.message || 'inspect retained preparation'),
    );
  assert.equal(prepared.driver, 'native-goal');
  assert.equal(prepared.purpose, 'delivery');
  assert.equal(prepared.submitUrl, '/tasks/' + taskId + '/api/deliveries');
  assert.equal(prepared.submission.id, phaseIds[stage]);
  assert.equal(prepared.submission.version, 2);
}
async function prepareRetainedAttempt() {
  assert.ok(
    resumeKind !== 'acknowledged-awaiting-terminal' || retainedPauseEvidence,
    'Independent exact pause evidence is required before connecting the continuation',
  );
  const detail = await api('/api/product/work/' + taskId);
  assert.equal(detail.work?.id, taskId);
  assert.ok(detail.requirement?.task, 'The original saved requirement must remain readable');
  const previous = detail.delivery;
  assertRetainedDeliveryView(previous);
  await jsonFile(join(artifacts, 'original-retained-delivery.json'), previous);
  await check(
    'retained inputs remain unchanged before the new attempt',
    protectedInputs,
    await snapshot(Object.keys(protectedInputs), root),
  );
  const updated = {
    ...resumeConfig,
    packageRoot,
    phaseIds: { ...resumeConfig.phaseIds, phase1: phaseIds.phase1 },
  };
  const updatedBytes = Buffer.from(JSON.stringify(updated, null, 2) + '\n');
  captureConfigPath = '.clinx/acceptance/capture-config-' + phaseIds.phase1 + '.json';
  captureHelperPath = '.clinx/acceptance/capture-candidate-' + phaseIds.phase1 + '.mjs';
  const helperBytes = Buffer.from(
    retainedCaptureHelperBytes
      .toString('utf8')
      .replace("'" + retainedCaptureConfigPath + "'", "'" + captureConfigPath + "'"),
  );
  const requestedPreviousDelivery = { id: originalPhase1Id, requestDigest: retainedParentDigest };
  const instruction = instructions('phase1');
  // This is an explicit request to verify the predecessor, not a manufactured continuation basis.
  // No new workspace input or reservation exists until the product's fresh check returns ready.
  const prepared = await api('/api/product/work/' + taskId + '/continue/preview', {
    text: instruction,
    locale: 'en',
    source: 'app',
    requestId: phaseIds.phase1,
    previousDelivery: requestedPreviousDelivery,
  });
  assertReadyPreparation(prepared, 'phase1');
  assert.deepEqual(prepared.previousDelivery, requestedPreviousDelivery);
  assert.deepEqual(prepared.submission.selection.continuation, {
    delivery: originalPhase1Id,
    requestDigest: retainedParentDigest,
    nativeRequestDigest: retainedNative.requestDigest,
    ...(retainedGoalIdentity ? { goalIdentityDigest: retainedGoalIdentity } : {}),
  });
  assert.equal(prepared.submission.selection.instruction, instruction);
  resumeBasis = prepared.previousDelivery;
  retainedPreview = { instruction, prepared };
  report.resume.previousDelivery = resumeBasis;
  report.resume.preparation = {
    requestId: phaseIds.phase1,
    state: prepared.state,
    previousDelivery: resumeBasis,
    submissionSha256: hash(canonical(prepared.submission)),
    authority:
      'The actual product preview after fresh predecessor verification; start rechecks again.',
  };
  for (const [path, digest] of retainedReports)
    assert.equal(
      hash(await readFile(path)),
      digest,
      'Retained recovery evidence changed before reservation',
    );
  assert.deepEqual(
    await snapshot(Object.keys(protectedInputs), root),
    protectedInputs,
    'Protected inputs changed while preparing the continuation',
  );
  assert.deepEqual(
    await snapshot(files, root),
    report.resume.sourceFilesAtResume,
    'Application sources changed while preparing the continuation',
  );
  await writeFile(join(artifacts, 'capture-config.original.json'), resumeConfigBytes, {
    flag: 'wx',
  });
  await writeFile(join(artifacts, 'capture-config.attempt.json'), updatedBytes, { flag: 'wx' });
  await writeFile(join(artifacts, 'capture-candidate.original.mjs'), retainedCaptureHelperBytes, {
    flag: 'wx',
  });
  await writeFile(join(artifacts, 'capture-candidate.attempt.mjs'), helperBytes, { flag: 'wx' });
  const reservationPath = '.clinx/acceptance/resume-' + originalPhase1Id + '.json';
  const reservationBytes = Buffer.from(
    JSON.stringify(
      {
        sourceReportSha256: hash(resumeReportBytes),
        taskId,
        previousDelivery: resumeBasis,
        previousState: resumeKind,
        pauseEvidence: retainedPauseEvidence,
        preparation: report.resume.preparation,
        newDeliveryId: phaseIds.phase1,
        packageRoot,
        artifacts,
        captureConfig: { path: captureConfigPath, sha256: hash(updatedBytes) },
        captureHelper: { path: captureHelperPath, sha256: hash(helperBytes) },
        originalConfigSha256: hash(resumeConfigBytes),
        originalHelperSha256: hash(retainedCaptureHelperBytes),
      },
      null,
      2,
    ) + '\n',
  );
  await writeFile(join(root, reservationPath), reservationBytes, { flag: 'wx' });
  await writeFile(join(root, captureConfigPath), updatedBytes, { flag: 'wx', mode: 0o600 });
  await writeFile(join(root, captureHelperPath), helperBytes, { flag: 'wx', mode: 0o600 });
  report.resume.captureAttempt = {
    originalConfigSha256: hash(resumeConfigBytes),
    originalHelperSha256: hash(retainedCaptureHelperBytes),
    config: { path: captureConfigPath, sha256: hash(updatedBytes) },
    helper: { path: captureHelperPath, sha256: hash(helperBytes) },
    helperChange:
      'Exactly one known config path literal; original helper bytes otherwise preserved.',
    changedConfigFields: [
      'phaseIds.phase1',
      ...(packageRoot !== resumeConfig.packageRoot ? ['packageRoot'] : []),
    ],
    reservation: { path: reservationPath, sha256: hash(reservationBytes) },
    originalsPreserved: true,
  };
  protectedInputs = {
    ...protectedInputs,
    [reservationPath]: hash(reservationBytes),
    [captureConfigPath]: hash(updatedBytes),
    [captureHelperPath]: hash(helperBytes),
  };
  report.protectedInputsBefore = { ...protectedInputs };
  await check(
    'new capture inputs match their reserved bytes',
    protectedInputs,
    await snapshot(Object.keys(protectedInputs), root),
  );
  await check(
    'restoring the harness did not reset application sources',
    report.resume.sourceFilesAtResume,
    await snapshot(files, root),
  );
  await trace('continuation-prepared-from-retained-state', {
    previousDelivery: resumeBasis,
    retainedState: resumeKind,
    newDeliveryId: phaseIds.phase1,
    captureConfigPath,
    captureHelperPath,
  });
}

function instructions(stage) {
  return [
    ...(resumeReport && stage === 'phase1'
      ? [
          'Continue the same saved requirement and existing application changes from retained delivery ' +
            originalPhase1Id +
            ' (' +
            resumeKind +
            '). This is a new explicit execution attempt in the original workspace. Do not recreate the fixture, reset source files, or claim that a new baseline was established.',
        ]
      : []),
    'Work only inside this temporary workspace. The original application has web/ and service/ under this one authorized root.',
    'Use Node built-ins and vanilla JavaScript. Do not install dependencies, access external services, deploy, change credentials, approvals, clinx.config.json, service/orders.json, or any supplied capture config/helper files or prior reservation records under .clinx/acceptance. The supplied command may write its own captures/ records.',
    'Keep the public startup interface: node service/server.mjs, PORT=0 support, loopback binding, and one CLINX_APP_READY JSON line with origin. Stop any check server you start.',
    'Keep GET /api/health, GET /api/orders returning {orders:[...]}, the Order status select label and values all/paid/pending/cancelled/refunded, [data-order-id] row identities, and #result-count.',
    stage === 'phase1'
      ? 'Implement real server-side order-status filtering and wire the browser selector to it. all or missing status returns all original orders; paid/pending/cancelled filter correctly; refunded returns []; an unknown API status returns HTTP 400. Show the correct visible rows and count, including zero results. For this first delivery keep the existing reset-on-page-load behavior; URL/navigation persistence is a separate follow-up refinement.'
      : 'Implement the saved feedback refinement on the exact first candidate. Preserve selected status and matching results across reload, direct /?status=paid URLs, and browser Back/Forward. Changing the dropdown should write a distinct URL history entry; popstate must restore the selector and results. This follow-up explicitly replaces the first stage reset-on-load behavior. Retain all server and UI filter behavior from phase1.',
    'Actually check your implementation. Then invoke the supplied capture command exactly from the workspace root:',
    'node ' + captureHelperPath + ' ' + stage + ' ' + phaseIds[stage],
    'Only the exact helper invocation above is bound to this delivery. Preserved earlier helper/config files belong to prior attempts.',
    'That command runs real syntax and HTTP checks, resolves the actual currently observed native Goal turn, and registers source artifacts and check originals. It does not run or claim the later independent browser acceptance. If it fails because your application is incorrect, fix the application and rerun; if it reports unknown registration, inspect the same retained request and do not fabricate or replace it.',
    'After successful capture, do not modify application sources again. Include the returned finalReport JSON unchanged in your final response so this exact real turn declares its candidate id/digest. Explain actual changes and remaining limitations. Do not mark business acceptance or pretend the independent harness has run.',
  ].join('\n\n');
}

async function connectHost() {
  let connection = await api('/api/host-connection');
  if (codexSocket)
    assert.equal(
      connection.endpoint,
      codexSocket,
      'The exact caller-managed socket must be configured; local fallback is disabled',
    );
  let reused = false;
  if (connection.endpoint) {
    if (!connection.allowCreate)
      throw new ObservedBlock(
        'host-session-creation-disabled',
        'The existing connection does not allow session creation; no permissions were changed.',
      );
    const connectionId = randomUUID();
    report.hostConnectionCheckId = connectionId;
    try {
      connection = await api('/api/host-connection', {
        id: connectionId,
        socket: connection.endpoint,
        allowCreate: true,
      });
    } catch (error) {
      await trace('host-connection-check-response-unknown', {
        connectionId,
        issue: safeError(error),
      });
      connection = await api('/api/host-connection');
    }
    if (
      !connection.enabled ||
      connection.attempt?.input?.id !== connectionId ||
      connection.attempt?.state !== 'checked'
    )
      throw new ObservedBlock(
        'existing-host-connection-unconfirmed',
        'The registered endpoint did not pass its exact connection check. This API cannot replace a registered endpoint; no second host was started.',
      );
    reused = true;
  } else {
    if (resumeReport)
      await trace('new-host-for-retained-predecessor', {
        originalDeliveryId: originalPhase1Id,
        originalEndpoint: originalSocket.path,
        retainedState: resumeKind,
        note: 'The old socket is retained as provenance, not reconnected as liveness evidence. The product continuation must validate every retained predecessor.',
      });
    const hostStart = randomUUID();
    report.hostStartId = hostStart;
    report.requestCount.hostStarts++;
    try {
      connection = await api('/api/host-connection/local', { id: hostStart });
    } catch (error) {
      await trace('host-start-response-unknown', { error: safeError(error) });
      connection = await api('/api/host-connection');
    }
    const attempt =
      connection.localAttempts?.find((item) => item.id === hostStart) ??
      (connection.localAttempt?.id === hostStart ? connection.localAttempt : undefined);
    await trace('host-connection', {
      enabled: connection.enabled,
      allowCreate: connection.allowCreate,
      authentication: connection.authentication?.state,
      installation: connection.localInstallation?.state,
      process: connection.localProcess?.state,
      attempt: attempt?.state,
    });
    if (attempt?.state !== 'connected')
      throw new ObservedBlock(
        'host-start-unconfirmed',
        'The one retained local startup request is not confirmed connected; no startup was repeated.',
      );
  }
  if (connection.authentication?.state === 'required')
    throw new ObservedBlock(
      'needs-login',
      'The existing Codex installation requires authentication; no credentials were changed.',
    );
  if (connection.enabled && !connection.allowCreate)
    throw new ObservedBlock(
      'host-session-creation-disabled',
      'The connection did not enable session creation; no Goal was submitted.',
    );
  if (!connection.enabled)
    throw new ObservedBlock(
      'host-not-connected',
      'The exact host connection was not confirmed; no start was repeated.',
    );
  if (!['configured', 'not-required'].includes(connection.authentication?.state))
    throw new ObservedBlock(
      'host-authentication-unconfirmed',
      'An endpoint registration is not a confirmed usable native connection.',
    );
  if (reused)
    await trace('existing-host-connection-reused', {
      endpoint: connection.endpoint,
      allowCreate: connection.allowCreate,
      authentication: connection.authentication.state,
      connectionCheckId: report.hostConnectionCheckId,
    });
}

function stableJson(value) {
  const normalize = (item) =>
    Array.isArray(item)
      ? item.map(normalize)
      : item && typeof item === 'object'
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, normalize(item[key])]),
          )
        : item;
  return JSON.stringify(normalize(value));
}
function approvalBinding(delivery, pending) {
  const native = delivery.nativeGoal;
  assert.equal(delivery.taskId, taskId);
  assert.equal(delivery.driver, 'native-goal');
  assert.ok(native?.threadId && native.goalIdentityDigest);
  assert.equal(pending.method, 'item/commandExecution/requestApproval');
  assert.equal(pending.params?.threadId, native.threadId);
  assert.equal(pending.params?.turnId, pending.turn);
  assert.equal(typeof pending.params.command, 'string');
  const binding = {
    taskId,
    deliveryId: delivery.id,
    requestDigest: delivery.requestDigest,
    goalIdentityDigest: native.goalIdentityDigest,
    threadId: native.threadId,
    request: pending.request,
    turn: pending.turn,
    paramsDigest: hash(stableJson(pending.params)),
    basisDigest: pending.basisDigest,
  };
  for (const key of ['requestDigest', 'goalIdentityDigest', 'paramsDigest', 'basisDigest'])
    assert.match(binding[key], /^[a-f0-9]{64}$/);
  return { approvalId: hash(stableJson(binding)), ...binding };
}
function controlledApprovalSummary(pending) {
  const params = pending.params;
  const environment = {};
  for (const [key, value] of Object.entries(params)) {
    if (!/env/i.test(key)) continue;
    environment[key] =
      value && typeof value === 'object' && !Array.isArray(value)
        ? { keys: Object.keys(value).sort(), count: Object.keys(value).length }
        : {
            type: Array.isArray(value) ? 'array' : typeof value,
            count: Array.isArray(value) ? value.length : null,
          };
  }
  const command = params.command;
  const cwd = typeof params.cwd === 'string' ? params.cwd : '';
  return {
    method: pending.method,
    command: command.slice(0, 4096),
    commandSha256: hash(command),
    commandTruncated: command.length > 4096,
    cwd: cwd.slice(0, 1024),
    cwdMatchesOriginalWorkspace: cwd === root,
    paramsKeys: Object.keys(params).sort(),
    environment,
    permissionAndPolicyKeys: Object.keys(params)
      .filter((key) => /permission|policy|amend|sandbox|network/i.test(key))
      .sort(),
    availableDecisions: (params.availableDecisions || []).map((choice) =>
      typeof choice === 'string' ? choice : { optionKeys: Object.keys(choice).sort() },
    ),
    permanentRuleOffered: (params.availableDecisions || []).some(
      (choice) =>
        choice &&
        typeof choice === 'object' &&
        Object.keys(choice).some((key) => /amend|session|policy/i.test(key)),
    ),
  };
}
async function readApprovalDecision(binding) {
  if (!decisionReader) {
    decisionReader = createInterface({
      input: process.stdin,
      terminal: false,
      crlfDelay: Infinity,
    });
    decisionLines = decisionReader[Symbol.asyncIterator]();
  }
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    let timer;
    const line = await Promise.race([
      decisionLines.next(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new ObservedBlock(
                'approval-input-timeout',
                'No bound stdin decision arrived. No approval reply was sent.',
              ),
            ),
          deadline - Date.now(),
        );
      }),
    ]).finally(() => clearTimeout(timer));
    if (line.done)
      throw new ObservedBlock(
        'approval-input-closed',
        'Interactive input closed before a decision. No approval reply was sent.',
      );
    let value;
    try {
      if (line.value.length > 8192) throw new Error('Oversized decision');
      value = JSON.parse(line.value);
      assert.ok(value && typeof value === 'object' && !Array.isArray(value));
      const { decision, ...receivedBinding } = value;
      assert.ok(['accept', 'cancel'].includes(decision));
      assert.equal(stableJson(receivedBinding), stableJson(binding));
      return decision;
    } catch {
      await trace('approval-input-rejected', {
        approvalId: binding.approvalId,
        reason:
          'Expected the exact current binding and one accept or cancel decision; input content was not printed.',
      });
    }
  }
  throw new ObservedBlock('approval-input-timeout', 'No approval reply was sent.');
}
async function handleInteractiveApprovals(delivery) {
  const pending = delivery.nativeGoal?.pending || [];
  if (!pending.length)
    throw new ObservedBlock(
      'needs-native-user-decision',
      'The native host needs a decision, but this observer has no exact replyable request.',
    );
  let waited = 0;
  for (const request of pending) {
    if (request.method !== 'item/commandExecution/requestApproval')
      throw new ObservedBlock(
        'unsupported-interactive-decision',
        'This harness supports only an individually reviewed command approval; no generic answers were sent.',
      );
    const binding = approvalBinding(delivery, request);
    if (approvalAttempts.has(binding.approvalId)) continue;
    if (request.replyState !== 'unanswered' || request.canReply !== true) {
      await trace('original-approval-requires-observation', {
        approvalId: binding.approvalId,
        request: binding.request,
        turn: binding.turn,
        replyState: request.replyState,
        canReply: request.canReply,
      });
      continue;
    }
    const summary = controlledApprovalSummary(request);
    const approvalFiles = [
      'service/server.mjs',
      ...new Set([
        '.clinx/acceptance/capture-candidate.mjs',
        '.clinx/acceptance/capture-config.json',
        captureHelperPath,
        captureConfigPath,
      ]),
    ];
    summary.currentFileSha256 = await snapshot(approvalFiles, root);
    summary.protectedFilesMatch = Object.fromEntries(
      approvalFiles
        .slice(1)
        .map((path) => [path, summary.currentFileSha256[path] === protectedInputs[path]]),
    );
    const ledger = {
      binding,
      summary,
      state: 'awaiting-stdin',
      requiredAt: new Date().toISOString(),
    };
    report.approvals.push(ledger);
    await trace('approval-required', {
      ...binding,
      ...summary,
      allowedStdinDecisions: ['accept', 'cancel'],
      decisionTemplate: { ...binding, decision: 'accept' },
      instruction:
        'Review this exact operation, then write one bound JSON line. No policy amendment or session-wide decision is supported.',
    });
    const started = Date.now();
    const decision = await readApprovalDecision(binding);
    waited += Date.now() - started;
    ledger.decision = decision;
    ledger.approvalReviewWaitMs = Date.now() - started;
    const endpoint = '/tasks/' + taskId + '/api/deliveries/' + delivery.id;
    const current = await api(endpoint);
    const exact = current.nativeGoal?.pending?.find(
      (entry) => entry.request === binding.request && entry.turn === binding.turn,
    );
    if (
      !exact ||
      exact.canReply !== true ||
      exact.replyState !== 'unanswered' ||
      stableJson(approvalBinding(current, exact)) !== stableJson(binding)
    ) {
      ledger.state = 'changed-before-reply';
      await trace('approval-changed-before-reply', { approvalId: binding.approvalId });
      continue;
    }
    const currentApprovalFiles = await snapshot(approvalFiles, root);
    if (stableJson(currentApprovalFiles) !== stableJson(summary.currentFileSha256))
      throw new ObservedBlock(
        'approval-target-files-changed',
        'The service, capture helper or config changed after the review summary; no approval reply was sent.',
      );
    if (
      decision === 'accept' &&
      approvalFiles.slice(1).some((path) => currentApprovalFiles[path] !== protectedInputs[path])
    )
      throw new ObservedBlock(
        'approval-protected-inputs-changed',
        'The capture helper or config no longer matches its protected baseline; no acceptance reply was sent.',
      );
    if (!exact.params.availableDecisions?.includes(decision))
      throw new ObservedBlock(
        'approval-decision-not-offered',
        'The exact host request did not offer this single-request decision.',
      );
    ledger.state = 'attempted';
    ledger.attemptedAt = new Date().toISOString();
    const path = join(artifacts, 'approvals', binding.approvalId + '.json');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(ledger, null, 2) + '\n', { flag: 'wx' });
    approvalAttempts.set(binding.approvalId, ledger);
    report.requestCount.approvalReplies++;
    try {
      const result = await api(endpoint + '/reply', {
        requestDigest: binding.requestDigest,
        request: binding.request,
        turn: binding.turn,
        basisDigest: binding.basisDigest,
        decision,
      });
      ledger.state = 'reply-call-returned';
      ledger.observedReplyState =
        result.nativeGoal?.pending?.find(
          (entry) => entry.request === binding.request && entry.turn === binding.turn,
        )?.replyState ?? null;
      ledger.note = 'HTTP return and attempted reply are not native command completion.';
    } catch {
      ledger.state = 'reply-outcome-unknown';
      ledger.note =
        'Only the original delivery and turn will be observed; this reply will not be sent again.';
    }
    await jsonFile(path, ledger);
    await trace('approval-reply-retained', {
      approvalId: binding.approvalId,
      decision,
      state: ledger.state,
      request: binding.request,
      turn: binding.turn,
    });
  }
  return waited;
}

function recordNativeAcceptance(delivery) {
  const native = delivery.nativeGoal;
  if (!native?.threadAck) return;
  assert.equal(native.request.taskId, taskId);
  assert.equal(native.request.id, delivery.id);
  const goal = report.goals.find((entry) => entry.id === delivery.id);
  if (codexSocket) {
    const policy = native.nativePolicy;
    assert.equal(policy?.cwd, root, 'The business thread must use the authorized workspace');
    assert.deepEqual(policy.runtimeWorkspaceRoots, [root]);
    assert.equal(policy.sandbox?.type, 'workspaceWrite');
    assert.deepEqual(policy.sandbox.writableRoots, []);
    assert.equal(policy.sandbox.networkAccess, false);
    assert.equal(policy.sandbox.excludeTmpdirEnvVar, true);
    assert.equal(policy.sandbox.excludeSlashTmp, true);
    assert.equal(policy.approvalPolicy, 'on-request');
    assert.equal(policy.approvalsReviewer, 'user');
    // Native profile provenance is nullable; effective scope is checked above.
    assert.ok(
      policy.activePermissionProfile === null ||
        (typeof policy.activePermissionProfile?.id === 'string' &&
          policy.activePermissionProfile.id.length > 0),
    );
    if (goal) {
      goal.observedNativePolicy = policy;
      goal.policyCheckBoundary =
        'Observed business-thread ACK after product submission; the caller separately verifies the host scope before invoking this harness.';
    }
  }
  const originals = [native.goalAck, native.goalAnchor].filter((value) => value != null);
  if (!originals.length) return;
  assert.equal(native.goalDispatched, true);
  let identity;
  let firstReceipt;
  for (const original of originals) {
    const receipt = hostGoalAckSchema.parse(original);
    assert.equal(receipt.id, delivery.id);
    assert.equal(receipt.taskId, taskId);
    assert.equal(receipt.requestDigest, native.requestDigest);
    assert.equal(receipt.goal.threadId, native.threadId);
    assert.equal(receipt.goal.objective, native.request.objective);
    const digest = nativeGoalIdentityDigest(receipt.goal);
    if (identity) assert.equal(digest, identity, 'Retained Goal confirmations disagree');
    else {
      identity = digest;
      firstReceipt = receipt;
    }
  }
  if (confirmedNativeGoals.has(delivery.id)) {
    assert.equal(
      confirmedNativeGoals.get(delivery.id),
      identity,
      'The accepted Goal identity changed',
    );
    return;
  }
  confirmedNativeGoals.set(delivery.id, identity);
  report.requestCount.nativeGoalsConfirmed = confirmedNativeGoals.size;
  if (goal)
    goal.nativeAcceptance = {
      confirmationSource: native.goalAck ? 'goal-ack' : 'goal-observed-anchor',
      submission: native.submission,
      nativeRequestDigest: native.requestDigest,
      threadId: native.threadId,
      goalIdentityDigest: identity,
      confirmedAt: firstReceipt.observedAt,
    };
}

async function submitGoal(stage, extra = {}) {
  phase = stage;
  const instruction = instructions(stage);
  const goal = {
    stage,
    id: phaseIds[stage],
    startedAt: new Date().toISOString(),
    instructionSha256: hash(instruction),
    submissionCount: 0,
  };
  report.goals.push(goal);
  await writeFile(join(artifacts, stage + '-instruction.txt'), instruction + '\n');
  // Deliberately omit purpose: the ordinary product path must default to native-goal.
  const reused = stage === 'phase1' ? retainedPreview : null;
  if (reused) assert.equal(reused.instruction, instruction);
  const prepared = reused
    ? reused.prepared
    : await api('/api/product/work/' + taskId + '/continue/preview', {
        text: instruction,
        locale: 'en',
        source: 'app',
        requestId: goal.id,
        ...extra,
      });
  goal.preparationState = prepared.state;
  goal.preparationMode = reused ? 'exact-pre-reservation-preview-reused' : 'prepared-once';
  assertReadyPreparation(prepared, stage);
  if (extra.previousDelivery) {
    await check(
      stage + ' retains previousDelivery',
      extra.previousDelivery,
      prepared.previousDelivery,
    );
  }
  if (extra.feedback) {
    await check('second Goal retains exact feedback selection', extra.feedback, {
      id: prepared.feedbackContext?.feedbackId,
      ...prepared.feedbackContext?.selection,
    });
    assert.equal(
      prepared.submission.selection.feedbackContinuation.delivery,
      extra.previousDelivery.id,
    );
  }
  goal.submissionSha256 = hash(JSON.stringify(prepared.submission));
  await jsonFile(join(artifacts, stage + '-submission.json'), prepared.submission);
  const endpoint = '/tasks/' + taskId + '/api/deliveries/' + goal.id;
  let deadline = Date.now() + GOAL_OBSERVATION_MS;
  report.requestCount.deliveryStartPosts++;
  goal.submissionCount++;
  activeDelivery = { id: goal.id };
  try {
    activeDelivery = await api(prepared.submitUrl, prepared.submission);
  } catch (error) {
    await trace('goal-submit-response-unknown', { id: goal.id, error: safeError(error) });
  }
  let lastStatus,
    observedAt = 0,
    latest;
  while (Date.now() < deadline) {
    try {
      latest = await api(endpoint);
      assert.equal(latest.id, goal.id);
      assert.equal(latest.taskId, taskId);
      assert.equal(latest.driver, 'native-goal');
      activeDelivery = latest;
    } catch (error) {
      await trace('goal-read-unavailable', { id: goal.id, error: safeError(error) });
      await pause(2000);
      continue;
    }
    recordNativeAcceptance(latest);
    const state = [
      latest.state,
      latest.nativeState,
      latest.pendingRequests,
      latest.nativeGoal?.observation?.thread?.status?.type,
    ].join('/');
    if (state !== lastStatus) {
      lastStatus = state;
      await trace('goal-observed', {
        id: goal.id,
        state: latest.state,
        nativeState: latest.nativeState,
        threadState: latest.nativeGoal?.observation?.thread?.status?.type,
        pendingRequests: latest.pendingRequests,
      });
    }
    if (
      latest.pendingRequests > 0 ||
      latest.nativeWaiting ||
      latest.state === 'awaiting-decision'
    ) {
      if (!interactiveApprovals)
        throw new ObservedBlock(
          'needs-user-decision',
          'The real native host requires approval or user input. No reply was sent.',
        );
      deadline += await handleInteractiveApprovals(latest);
    }
    if (latest.state === 'blocked' || latest.state === 'failed' || latest.state === 'stopped')
      throw new ObservedBlock(
        'native-delivery-' + latest.state,
        latest.message || 'Inspect the exact real native delivery.',
      );
    if (
      latest.state === 'awaiting-review' &&
      latest.nativeState === 'complete' &&
      ['idle', 'notLoaded'].includes(latest.nativeGoal?.observation?.thread?.status?.type) &&
      latest.continuationBasis &&
      !latest.nativeGoal?.turns?.some((turn) => turn.state === 'inProgress')
    ) {
      goal.finishedAt = new Date().toISOString();
      goal.state = latest.state;
      goal.nativeState = latest.nativeState;
      goal.threadState = latest.nativeGoal.observation.thread.status.type;
      goal.requestDigest = latest.requestDigest;
      goal.continuationBasis = latest.continuationBasis;
      await jsonFile(join(artifacts, stage + '-completed.json'), latest);
      const native = await readHostGoal(root, taskId, goal.id);
      const bytes = await readFile(join(root, native.request.handoff.path));
      assert.equal(bytes.length, native.request.handoff.bytes);
      assert.equal(hash(bytes), native.request.handoff.digest);
      assert.ok(bytes.toString('utf8').includes(instruction));
      goal.handoff = { bytes: bytes.length, sha256: hash(bytes) };
      await writeFile(join(artifacts, stage + '-handoff.md'), bytes);
      activeDelivery = null;
      return latest;
    }
    if (latest.nativeGoal?.threadId && Date.now() - observedAt > 5000) {
      observedAt = Date.now();
      report.requestCount.observations++;
      try {
        await api(endpoint + '/observe', {});
      } catch (error) {
        await trace('native-observation-unavailable', { error: safeError(error) });
      }
    }
    await pause(2000);
  }
  goal.finalObservedState = latest?.state ?? 'unknown';
  throw new ObservedBlock(
    'goal-observation-timeout',
    'Observation budget ended. The original Goal was not resubmitted.',
  );
}
async function selectedCandidate(stage, delivery) {
  const receipt = JSON.parse(
    await readFile(join(root, '.clinx/acceptance/captures', stage, 'receipt.json'), 'utf8'),
  );
  assert.equal(receipt.registeredBy, 'real-agent-invoked-capture-command');
  assert.equal(receipt.candidate.id, candidateIds[stage]);
  const candidate = await readCandidate(root, taskId, receipt.candidate.id);
  assert.equal(candidate.state, 'available');
  assert.equal(candidate.digest, receipt.candidate.digest);
  const producer = candidate.manifest.input.producer;
  assert.equal(producer.kind, 'native-goal');
  assert.equal(producer.id, delivery.id);
  // Explicitly resolve the same turn; never choose a completed turn by recency.
  const actual = await candidateGoalProducer(root, taskId, delivery.id, producer.turnId);
  assert.equal(actual.producer.threadId, producer.threadId);
  assert.equal(actual.producer.goalIdentityDigest, producer.goalIdentityDigest);
  assert.equal(actual.state, 'completed');
  const results = await readNativeGoalResults(root, taskId, delivery.id, { turn: producer.turnId });
  assert.equal(results.state, 'complete');
  assert.ok(['idle', 'notLoaded'].includes(results.threadState));
  assert.ok(results.feedbackContinuationBasis);
  const declared = results.selectedResults.find(
    (selection) =>
      selection.origin.turnId === producer.turnId &&
      selection.report.candidates?.some(
        (entry) => entry.id === candidate.id && entry.digest === candidate.digest,
      ),
  );
  assert.ok(
    declared,
    'The exact real producer turn must declare this candidate; the harness never fabricates a final report',
  );
  await jsonFile(join(artifacts, stage + '-native-results.json'), results);
  await jsonFile(join(artifacts, stage + '-candidate.json'), candidate);
  await check(
    stage + ' protected fixture and capture files remain unchanged',
    protectedInputs,
    await snapshot(Object.keys(protectedInputs), root),
  );
  return candidate;
}
async function run() {
  report.runtime.version = JSON.parse(
    await readFile(join(packageRoot, 'package.json'), 'utf8'),
  ).version;
  report.packageInputsBefore = await snapshot(packageInputs, packageRoot);
  report.harnessSha256 = hash(await readFile(harnessPath));
  if (resumeReport) {
    phase = 'restore-original-fixture';
    await validateRetainedFixture();
    if (resumeKind === 'acknowledged-awaiting-terminal' && !retainedPauseEvidence)
      throw new ObservedBlock(
        'awaiting-terminal-evidence',
        'The retained Goal was accepted and its stop is unknown. No host, preview, reservation, or new Goal was started; actual exact pause evidence is required.',
      );
  } else await setupFixture();
  browser = await chromium.launch({
    headless: true,
    ...(browserExecutable ? { executablePath: browserExecutable } : {}),
  });
  report.runtime.browserVersion = browser.version();
  if (!resumeReport) {
    phase = 'baseline';
    await trace('baseline-start');
    await baseline();
  }
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowHostSetup: true,
    allowLocalHostStart: !codexSocket,
    ...(codexSocket ? { codexSocket, allowHostTurns: true, allowHostCreate: true } : {}),
  });
  token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  assert.ok(token);
  if (!resumeReport) {
    phase = 'create-work';
    const basis = await api('/api/product/work/new');
    const intake = {
      expectedConfigDigest: basis.expectedConfigDigest,
      expectedContractDigest: null,
      intake: {
        id: taskId,
        locale: 'en',
        sources: ['app'],
        text: 'Improve order filtering in the original local web and HTTP service application.\n\nDeliver real server-side status filtering and a working browser selector, then incorporate feedback that retains navigation state. Keep the original data and public startup/DOM interfaces. Use only local Node built-ins and vanilla JS. Verify actual behavior and retain an exact candidate from each native Goal. No dependency installation, external systems, deployment or business acceptance.',
      },
    };
    report.intakeSha256 = hash(JSON.stringify(intake));
    const created = await api('/api/product/work', intake);
    assert.equal(created.id, taskId);
  }
  phase = 'connect-host';
  await connectHost();
  if (resumeReport) {
    phase = 'prepare-original-task-continuation';
    await prepareRetainedAttempt();
  }
  const first = await submitGoal('phase1', resumeBasis ? { previousDelivery: resumeBasis } : {});
  const original = await selectedCandidate('phase1', first);
  phase = 'phase1-independent-acceptance';
  await acceptApplication('phase1', false, original);
  phase = 'save-original-feedback';
  const submission = {
    id: randomUUID(),
    reportedAt: new Date().toISOString(),
    locale: 'en',
    candidate: { id: original.id, digest: original.digest, component: 'web' },
    actual:
      'The first delivery intentionally resets on reload. Independent observation confirms that selecting Paid then reloading resets the selector to All and shows all orders. The next refinement should preserve this selection.',
    expected:
      'Retain the selected status and matching orders across reload. Store the selection in the URL, support direct links, and restore it with browser Back/Forward. Preserve the working server filters.',
  };
  await writeFile(
    join(artifacts, 'feedback-request.json'),
    JSON.stringify(submission, null, 2) + '\n',
    { flag: 'wx' },
  );
  report.feedbackRequest = { id: submission.id, sha256: hash(stableJson(submission)) };
  report.requestCount.feedbackSubmissions++;
  try {
    await api('/api/product/work/' + taskId + '/feedback', submission);
  } catch (error) {
    await trace('feedback-response-unknown', { error: safeError(error) });
  }
  const detail = await api('/api/product/work/' + taskId);
  const feedback = detail.feedback?.records?.find((entry) => entry.id === submission.id);
  assert.ok(feedback, 'Unknown feedback is inspected, never resent');
  assert.equal(feedback.report.reportedAt, submission.reportedAt);
  assert.equal(feedback.report.actual, submission.actual);
  assert.equal(feedback.report.expected, submission.expected);
  assert.equal(feedback.report.resultContext.origin.id, original.id);
  assert.equal(feedback.report.resultContext.origin.digest, original.digest);
  assert.equal(feedback.report.resultContext.origin.component, 'web');
  assert.ok(Number.isSafeInteger(feedback.selection?.sequence) && feedback.selection.sequence > 0);
  assert.match(feedback.selection.digest, /^[a-f0-9]{64}$/);
  const selection = { id: feedback.id, ...feedback.selection };
  report.feedback = { ...selection, origin: feedback.report.resultContext.origin };
  const next = await api(
    '/api/product/work/' +
      taskId +
      '/feedback/' +
      feedback.id +
      '/continuation?sequence=' +
      selection.sequence +
      '&digest=' +
      selection.digest,
  );
  assert.equal(next.nextAction?.kind, 'native-goal-feedback');
  assert.equal(next.nextAction.preparation.feedbackContinuation.delivery, first.id);
  const second = await submitGoal('phase2', {
    feedback: selection,
    previousDelivery: first.continuationBasis,
  });
  const revised = await selectedCandidate('phase2', second);
  assert.deepEqual(revised.manifest.input.predecessor, {
    id: original.id,
    digest: original.digest,
  });
  assert.notEqual(second.id, first.id);
  phase = 'phase2-independent-acceptance';
  await acceptApplication('phase2', true, revised);
  report.candidates = [
    {
      stage: 'phase1',
      id: original.id,
      digest: original.digest,
      producer: original.manifest.input.producer,
    },
    {
      stage: 'phase2',
      id: revised.id,
      digest: revised.digest,
      producer: revised.manifest.input.producer,
    },
  ];
  assert.equal(report.requestCount.deliveryStartPosts, 2);
  assert.equal(report.requestCount.nativeGoalsConfirmed, 2);
  assert.equal(report.requestCount.feedbackSubmissions, 1);
  if (resumeReport) {
    const previous = await api('/tasks/' + taskId + '/api/deliveries/' + originalPhase1Id);
    assertRetainedDeliveryView(previous);
    report.resume.originalDeliveryStatePreserved = true;
    report.resume.productDeliveryPostsIncludingHistory =
      report.resume.priorDeliveryStartPosts + report.requestCount.deliveryStartPosts;
    report.resume.confirmedNativeGoalsIncludingHistory =
      report.resume.priorNativeGoalsConfirmed + report.requestCount.nativeGoalsConfirmed;
  }
  report.result = 'passed';
  await trace('two-stage-acceptance-passed');
}
if (preflightOnly) {
  try {
    phase = 'read-only-resume-preflight';
    report.packageInputsBefore = await snapshot(packageInputs, packageRoot);
    report.harnessSha256 = hash(await readFile(harnessPath));
    await validateRetainedFixture();
    const awaitingTerminal =
      resumeKind === 'acknowledged-awaiting-terminal' && !retainedPauseEvidence;
    console.log(
      JSON.stringify(
        {
          result: awaitingTerminal ? 'chain-valid-awaiting-terminal' : 'preflight-passed',
          readOnly: true,
          inputChainValid: true,
          taskId,
          workspace: root,
          retainedState: resumeKind,
          retainedDelivery: { id: originalPhase1Id, requestDigest: retainedParentDigest },
          nativeSubmission: retainedNative.submission,
          nativeGoalDispatched: retainedNative.goalDispatched,
          archivedStopCheck: retainedNative.stopCheck,
          pauseEvidence: retainedPauseEvidence,
          pauseEvidenceExpectedSha256: pauseEvidenceSha256 ?? null,
          eligibleForProductPreview: !awaitingTerminal,
          productContinuationBasis: null,
          gate: awaitingTerminal
            ? 'The accepted Goal is not confirmed stopped. Supply actual independently retained exact pause evidence before a fresh product preview.'
            : 'Offline checks do not authorize continuation. The actual preview must return ready and the exact previousDelivery before new inputs or a reservation are written.',
          reportChain: report.resume.reportChain,
          originalCaptureConfig: report.resume.originalCaptureConfig,
          originalCaptureHelper: report.resume.originalCaptureHelper,
          priorDeliveryStartPosts: report.resume.priorDeliveryStartPosts,
          priorNativeGoalsConfirmed: report.resume.priorNativeGoalsConfirmed,
          protectedInputs: report.protectedInputsBefore,
          baselineWasRerun: false,
          hostStarts: 0,
          productRequests: 0,
          nativeGoalsSubmitted: 0,
          newReservationsWritten: 0,
          productViewWillBeRecheckedBeforeSubmission: true,
        },
        null,
        2,
      ),
    );
    if (awaitingTerminal) process.exitCode = 2;
  } catch (error) {
    console.error(
      JSON.stringify({
        result: 'preflight-rejected',
        readOnly: true,
        pauseEvidenceExpectedSha256: pauseEvidenceSha256 ?? null,
        message: safeError(error),
      }),
    );
    process.exitCode = 1;
  }
} else {
  try {
    await run();
  } catch (error) {
    report.result = error instanceof ObservedBlock ? error.result : 'failed';
    report.error = {
      phase,
      message: safeError(error),
      stack: String(error?.stack || '').slice(0, 8000),
    };
    await trace('stopped-with-evidence', { result: report.result, error: report.error.message });
  } finally {
    decisionReader?.close();
    if (decisionReader) process.stdin.pause();
    phase = 'cleanup';
    if (activeDelivery?.id && activeDelivery?.requestDigest && review) {
      try {
        report.requestCount.cancellations++;
        const stopped = await api(
          '/tasks/' + taskId + '/api/deliveries/' + activeDelivery.id + '/cancel',
          {
            requestDigest: activeDelivery.requestDigest,
          },
        );
        report.cleanup.deliveryStop = {
          id: stopped.id,
          state: stopped.state,
          stopCheck: stopped.stopCheck,
        };
      } catch (error) {
        report.cleanup.deliveryStopIssue = safeError(error);
      }
    }
    try {
      for (const child of appProcesses) await stopChild(child);
      report.cleanup.applicationProcessesStopped = true;
    } catch (error) {
      report.cleanup.applicationIssue = safeError(error);
    }
    try {
      await browser?.close();
      report.cleanup.browserClosed = true;
    } catch (error) {
      report.cleanup.browserIssue = safeError(error);
    }
    try {
      await review?.stop();
      report.cleanup.reviewAndOwnedHostStopped = true;
      if (codexSocket)
        report.cleanup.externalHost = {
          socket: codexSocket,
          owner: 'caller',
          exitConfirmedByHarness: false,
          requiredAction:
            'The caller must close its exact supervised host and retain that cleanup evidence.',
        };
    } catch (error) {
      report.cleanup.reviewIssue = safeError(error);
    }
    try {
      report.packageInputsAfter = await snapshot(packageInputs, packageRoot);
      report.packageInputsUnchanged =
        JSON.stringify(report.packageInputsBefore) === JSON.stringify(report.packageInputsAfter);
      report.harnessUnchanged = report.harnessSha256 === hash(await readFile(harnessPath));
      report.retainedReportsUnchanged = true;
      for (const [path, digest] of retainedReports)
        if (hash(await readFile(path)) !== digest) report.retainedReportsUnchanged = false;
      report.protectedInputsAfter = await snapshot(Object.keys(protectedInputs), root);
      report.protectedInputsUnchanged =
        JSON.stringify(protectedInputs) === JSON.stringify(report.protectedInputsAfter);
      if (
        !report.packageInputsUnchanged ||
        !report.harnessUnchanged ||
        !report.retainedReportsUnchanged ||
        !report.protectedInputsUnchanged
      )
        report.result = 'input-integrity-failed';
    } catch (error) {
      report.cleanup.integrityIssue = safeError(error);
      if (report.result === 'passed') report.result = 'integrity-unconfirmed';
    }
    try {
      const preserved = [
        'web',
        'service',
        'clinx.config.json',
        'clinx/tasks',
        '.clinx/acceptance',
        '.clinx/delivery-delegations',
        '.clinx/delivery-reconciliations',
        '.clinx/experience-candidates',
        '.clinx/feedback',
      ];
      for (const path of preserved) {
        try {
          await stat(join(root, path));
        } catch (error) {
          if (error.code === 'ENOENT') continue;
          throw error;
        }
        await mkdir(join(artifacts, 'workspace', path, '..'), { recursive: true });
        await cp(join(root, path), join(artifacts, 'workspace', path), {
          recursive: true,
          dereference: false,
        });
      }
      report.cleanup.evidenceSnapshotSaved = true;
    } catch (error) {
      report.cleanup.snapshotIssue = safeError(error);
    }
    const clean =
      report.cleanup.applicationProcessesStopped &&
      report.cleanup.browserClosed &&
      report.cleanup.reviewAndOwnedHostStopped &&
      report.cleanup.evidenceSnapshotSaved;
    report.cleanup.nativeApprovedCommands = report.approvals
      .filter((entry) => entry.decision === 'accept')
      .map((entry) => ({
        approvalId: entry.binding.approvalId,
        deliveryId: entry.binding.deliveryId,
        turn: entry.binding.turn,
        commandSha256: entry.summary.commandSha256,
        state: entry.state,
      }));
    if (report.cleanup.nativeApprovedCommands.length)
      report.cleanup.nativeServiceStopBoundary =
        'Stopping harness-owned services and its host is not independent proof that every model-started service has exited; confirm the exact authorized processes separately.';
    if (report.result === 'passed' && clean) {
      if (resumeReport) {
        report.cleanup.retainedWorkspace = root;
        report.cleanup.retainedByRequest = true;
      } else {
        await rm(root, { recursive: true, force: true });
        report.cleanup.temporaryWorkspaceRemoved = true;
      }
    } else {
      report.cleanup.retainedWorkspace = root;
      if (report.result === 'passed') report.result = 'cleanup-unconfirmed';
    }
    report.finishedAt = new Date().toISOString();
    report.reportPath = join(artifacts, 'report.json');
    await jsonFile(report.reportPath, report);
    console.log(
      JSON.stringify(
        {
          result: report.result,
          reportPath: report.reportPath,
          temporaryWorkspace: report.cleanup.temporaryWorkspaceRemoved ? 'removed' : root,
          goals: report.goals.map(({ stage, id, state, nativeState }) => ({
            stage,
            id,
            state,
            nativeState,
          })),
        },
        null,
        2,
      ),
    );
    if (report.result !== 'passed') process.exitCode = 1;
  }
}
