// Fixed resource -> first requirement -> explicit adoption -> first delivery.
// Uses real isolated product storage and a Unix WebSocket protocol fixture only.
// Usage: node test/product-material-creation-browser-check.mjs PLAYWRIGHT ARTIFACTS [PACKAGE_ROOT]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config, json, put } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn } from './host-goal-fixture.mjs';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
if (!process.argv[3]) throw new Error('Pass a dedicated artifacts directory');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const packageRoot = await realpath(
  process.argv[4] ? resolve(process.argv[4]) : fileURLToPath(new URL('../', import.meta.url)),
);
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const { createProductResource, updateProductResource } = await fromPackage('product-catalog');
const { readMaterialResourceCatalog } = await fromPackage('product-resource-adapters');
const { readProductMaterial, materialReferencePath, readMaterialDecision } =
  await fromPackage('product-materials');
const { reviewMaterials } = await fromPackage('review-materials');
const { taskHandoff } = await fromPackage('task-handoff');
const { readHostGoal } = await fromPackage('host-goal-records');
const { initTeamStore, addTeamMember } = await fromPackage('team-store');
const { startTeamServer } = await fromPackage('team-server');
const { previewTeamConnection, saveTeamConnection } = await fromPackage('team-client');
const artifacts = resolve(process.argv[3]);
await mkdir(artifacts, { recursive: true });
const packageInputs = [
  'dist/product/work.js',
  'dist/product/business-source.js',
  'dist/product/resource-adoption.js',
  'dist/product/execution.js',
  'dist/product/ui.js',
  'dist/product-materials.js',
  'dist/product-resource-adapters.js',
  'dist/product-workspace.js',
  'dist/review-materials.js',
  'dist/task-handoff.js',
];
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inputHashes = async () =>
  Object.fromEntries(
    await Promise.all(
      packageInputs.map(async (path) => [path, digest(await readFile(join(packageRoot, path)))]),
    ),
  );
const beforeInputs = await inputHashes();
const fixturePaths = {};
const steps = [],
  cleanupResults = [],
  cleanupFailures = [];
const requests = [],
  previews = [],
  deliveryResponses = [],
  deliveryResponseReads = [],
  nativeCallStates = [],
  completionEvidence = [],
  contextEvidence = [],
  pageErrors = [],
  unexpectedRequests = [];
const routeFailures = [],
  ordinaryTurns = [],
  originalThreads = new Map(),
  preparationHolds = new Map();
let root, review, native, teamServer, browser, page, browserContext, closeNative;
let activeCase = '',
  journeyFailure;
const startedAt = new Date().toISOString();
const recordPaths = () =>
  writeFile(join(artifacts, 'fixture-paths.json'), JSON.stringify(fixturePaths, null, 2) + '\n', {
    mode: 0o600,
  });
async function cleanup(name, action, acceptsClosed = false) {
  try {
    await action();
    cleanupResults.push({ name, passed: true });
    return true;
  } catch (error) {
    if (acceptsClosed && error?.code === 'ERR_SERVER_NOT_RUNNING') {
      cleanupResults.push({ name, passed: true, alreadyClosed: true });
      return true;
    }
    cleanupFailures.push(error);
    cleanupResults.push({ name, passed: false, error: String(error?.message || error) });
    return false;
  }
}
async function until(read, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (routeFailures.length) throw new Error(JSON.stringify(routeFailures));
    const value = await read();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('The isolated material-creation journey did not reach the expected state');
}
const posts = (path) => requests.filter((entry) => entry.method === 'POST' && entry.path === path);
const creations = () => posts('/api/product/work');
const decisions = (taskId) =>
  requests.filter(
    (entry) =>
      entry.method === 'POST' &&
      /^\/api\/product\/materials\/[a-f0-9-]{36}\/decisions$/.test(entry.path) &&
      (!taskId || entry.body?.taskId === taskId),
  );
const submissions = () =>
  requests.filter(
    (entry) => entry.method === 'POST' && /^\/tasks\/[^/]+\/api\/deliveries$/.test(entry.path),
  );
const goalStarts = () =>
  (native?.calls || []).filter(
    (call) => call.method === 'thread/goal/set' && typeof call.params?.objective === 'string',
  );
const executionMark = () => ({
  submissions: submissions().length,
  goals: goalStarts().length,
  threads: (native?.calls || []).filter((call) => call.method === 'thread/start').length,
});
function noExecution(mark) {
  assert.deepEqual(executionMark(), mark, 'this stage must not create a delivery or native thread');
  assert.deepEqual(ordinaryTurns, [], 'the resource journey never starts an ordinary model turn');
}
async function local(path) {
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  const response = await fetch(review.origin + path, {
    headers: { Authorization: 'Bearer ' + token },
  });
  const value = await response.json();
  assert.equal(response.ok, true, JSON.stringify(value));
  return value;
}
async function failedDeliveryDiagnostic(name) {
  const submission = submissions()
    .filter((entry) => entry.case === name)
    .at(-1);
  if (!submission || !/^[a-f0-9-]{36}$/.test(submission.body?.id || '')) return null;
  const path = submission.path + '/' + submission.body.id;
  try {
    const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
    const response = await fetch(review.origin + path, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(5000),
    });
    return { method: 'GET', path, status: response.status, body: await response.json() };
  } catch (error) {
    return { method: 'GET', path, error: String(error?.message || error) };
  }
}
const go = (path) => page.goto(review.origin + path, { waitUntil: 'networkidle' });
const dialog = () => page.locator('.create-work-dialog');
async function stored(suffix) {
  return page.evaluate((suffix) => {
    const key = Object.keys(localStorage).find(
      (key) => key.startsWith('clinx-product:') && key.endsWith(':' + suffix),
    );
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, suffix);
}
const creationDraft = (id) => stored('create-work:' + id);
async function waitCreation(id, predicate) {
  return until(async () => {
    const value = await creationDraft(id);
    return predicate(value) ? value : null;
  });
}
async function blockWrites(rules) {
  await page.evaluate((rules) => {
    const original = Storage.prototype.setItem;
    window.restoreMaterialCreationStorage = () => {
      Storage.prototype.setItem = original;
      delete window.restoreMaterialCreationStorage;
    };
    Storage.prototype.setItem = function (key, value) {
      const blocked = rules.some((rule) => {
        if (!key.startsWith('clinx-product:') || !key.includes(rule.includes)) return false;
        if (!rule.field) return true;
        try {
          return Object.prototype.hasOwnProperty.call(JSON.parse(value), rule.field);
        } catch {
          return false;
        }
      });
      if (blocked) throw new DOMException('Synthetic storage refusal', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  }, rules);
  return () => page.evaluate(() => window.restoreMaterialCreationStorage?.());
}
async function attachPage() {
  page.setDefaultTimeout(20000);
  page.on('pageerror', (error) => pageErrors.push({ case: activeCase, error: error.message }));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== review.origin || !url.pathname.includes('/api/')) return;
    requests.push({
      case: activeCase,
      method: request.method(),
      path: url.pathname,
      body: ['POST', 'PATCH'].includes(request.method()) ? request.postDataJSON() : null,
    });
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.origin !== review.origin ||
      !/^\/tasks\/[^/]+\/api\/deliveries(?:\/[a-f0-9-]{36})?$/.test(url.pathname)
    )
      return;
    const entry = {
      case: activeCase,
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
    };
    deliveryResponses.push(entry);
    deliveryResponseReads.push(
      response
        .json()
        .then((body) => {
          entry.body = body;
        })
        .catch((error) => {
          entry.error = String(error?.message || error);
        }),
    );
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) ||
      (request.method() === 'POST' &&
        ['/api/host-connection', '/api/host-connection/local'].includes(url.pathname))
    ) {
      unexpectedRequests.push({ case: activeCase, path: url.origin + url.pathname });
      return route.abort('blockedbyclient');
    }
    if (
      request.method() === 'POST' &&
      /^\/api\/product\/work\/[^/]+\/continue\/preview$/.test(url.pathname)
    ) {
      try {
        const taskId = url.pathname.split('/')[4];
        const held = preparationHolds.get(taskId);
        if (held) {
          held.seen++;
          await held.wait;
          if (held.cancelled) return route.abort('failed');
        }
        const response = await route.fetch();
        const value = await response.json();
        previews.push({
          case: activeCase,
          taskId,
          requestId: request.postDataJSON().requestId,
          state: value.state,
          originalProof: value.submission?.authorization,
          altered: false,
        });
        return route.fulfill({
          response,
          body: JSON.stringify(value),
          contentType: 'application/json',
        });
      } catch (error) {
        routeFailures.push({ case: activeCase, error: String(error?.message || error) });
        return route.abort('failed');
      }
    }
    return route.continue();
  });
}
async function settleSyntheticJourney(name) {
  const starts = submissions().filter((entry) => entry.case === name);
  assert.equal(starts.length, 1, 'each successful journey owns exactly one delivery');
  const submission = starts[0];
  const taskId = submission.path.split('/')[2];
  const deliveryId = submission.body.id;
  const path = submission.path + '/' + deliveryId;
  const retained = await readHostGoal(root, taskId, deliveryId);
  assert.equal(native.state.threadId, retained.threadId);
  assert.equal(native.state.goal?.threadId, retained.threadId);
  assert.equal(native.state.goal?.objective, retained.request.objective);
  assert.equal(native.state.goal?.status, 'active');
  assert.ok(native.state.turns.length > 0);
  const mark = executionMark();
  const entry = {
    case: name,
    taskId,
    deliveryId,
    threadId: retained.threadId,
    turnIds: native.state.turns.map((turn) => turn.id),
    releaseReads: [],
  };
  completionEvidence.push(entry);
  native.complete(
    native.state.turns.map((turn) => ({
      ...structuredClone(turn),
      status: 'completed',
      completedAt: turn.completedAt ?? turn.startedAt + 1,
    })),
  );
  const terminal = await until(async () => {
    const value = await local(path);
    assert.equal(value.id, deliveryId);
    assert.equal(value.taskId, taskId);
    return value.state === 'awaiting-review' ? value : null;
  });
  assert.equal(terminal.nativeGoal.threadId, entry.threadId);
  assert.deepEqual(terminal.continuationBasis, {
    id: deliveryId,
    requestDigest: terminal.requestDigest,
  });
  entry.terminal = { state: terminal.state, requestDigest: terminal.requestDigest };
  const sessionsPath = '/tasks/' + taskId + '/api/host-turns/sessions';
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  await until(async () => {
    const response = await fetch(review.origin + sessionsPath, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Origin: review.origin,
      },
      body: JSON.stringify({ host: 'codex' }),
      signal: AbortSignal.timeout(5000),
    });
    const value = await response.json();
    entry.releaseReads.push({ path: sessionsPath, status: response.status, body: value });
    if (
      response.status === 400 &&
      value.error ===
        'A delegated operation owns the native connection; inspect it before continuing'
    )
      return false;
    assert.equal(response.ok, true, JSON.stringify(value));
    assert.equal(value.directory, root);
    assert.equal(value.endpoint, native.socket);
    assert.deepEqual(value.sessions, []);
    return true;
  });
  assert.equal(native.state.threadId, entry.threadId);
  assert.deepEqual(
    native.state.turns.map((turn) => turn.id),
    entry.turnIds,
  );
  assert.deepEqual(executionMark(), mark, 'journey teardown never starts another native operation');
}
async function journey(name, action) {
  activeCase = name;
  const started = Date.now();
  browserContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
  });
  page = await browserContext.newPage();
  await attachPage();
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });
  try {
    await action();
    await settleSyntheticJourney(name);
    assert.deepEqual(routeFailures, []);
    steps.push({ name, passed: true, milliseconds: Date.now() - started });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({
      name,
      passed: false,
      milliseconds: Date.now() - started,
      error: String(error?.message || error),
      deliveryDiagnostic: await failedDeliveryDiagnostic(name),
      hiddenReasonText: await page
        .locator('details')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.querySelector('summary')?.textContent?.trim() === '查看原因')
            .map((node) => (node.textContent || '').slice(0, 16000)),
        )
        .catch(() => []),
      visibleText: await page
        .locator('body')
        .innerText()
        .then((text) => text.slice(0, 14000))
        .catch(() => ''),
    });
    await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await cleanup('context:' + name, () => browserContext.close());
    browserContext = null;
    page = null;
  }
}
async function newResource(label, content = 'Fixed source for ' + label) {
  await createProductResource(root, {
    requestId: randomUUID(),
    resource: { type: 'knowledge', name: label, content },
  });
  const record = (await readMaterialResourceCatalog(root, null)).resources.find(
    (item) => item.name === label,
  );
  assert.ok(record);
  return record;
}
async function openResource(resource) {
  await go('/app/resources/' + resource.id);
  await page.getByRole('button', { name: '带入工作', exact: true }).click();
  await page.getByRole('button', { name: '用这份资料新建需求', exact: true }).waitFor();
}
async function newDraftFromOpenResource() {
  await page.getByRole('button', { name: '用这份资料新建需求', exact: true }).click();
  await dialog().waitFor();
  const id = await dialog().getAttribute('data-draft-id');
  assert.match(id, /^[a-f0-9-]{36}$/);
  const draft = await waitCreation(id, (value) => Boolean(value?.material?.id));
  return { draftId: id, snapshot: await readProductMaterial(root, draft.material.id) };
}
async function newMaterialDraft(resource) {
  await openResource(resource);
  return newDraftFromOpenResource();
}
async function fillCreation(record, title) {
  await dialog().getByLabel('需求名称', { exact: true }).fill(title);
  await dialog()
    .getByLabel('目标与材料', { exact: true })
    .fill(
      title + '\nOnly use the explicitly selected fixed material for this synthetic requirement.',
    );
  await waitCreation(
    record.draftId,
    (value) => value?.title === title && value.detail.includes('explicitly selected'),
  );
}
async function createForAdoption(record, title) {
  await fillCreation(record, title);
  await dialog().getByRole('button', { name: '创建需求并确认资料', exact: true }).click();
  const draft = await waitCreation(record.draftId, (value) => Boolean(value?.createdId));
  record.taskId = draft.createdId;
  assert.equal(record.taskId, draft.pending.intake.id);
  await dialog().getByRole('button', { name: '预览带入工作', exact: true }).waitFor();
  return record;
}
async function previewMaterial() {
  await dialog().getByRole('button', { name: '预览带入工作', exact: true }).click();
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll('.create-work-dialog button')].find(
      (node) => node.textContent === '确认带入并开始处理',
    );
    return button && !button.disabled;
  });
}
async function acceptMaterial() {
  await dialog().getByRole('button', { name: '确认带入并开始处理', exact: true }).click();
}
async function reopenCreation(record) {
  await go('/app?draft=' + record.draftId);
  await dialog().waitFor();
}
async function contractFor(taskId) {
  return JSON.parse(await readFile(join(root, 'clinx/tasks', taskId, 'contract.json'), 'utf8'));
}
async function assertContext(record, delivery) {
  const path = materialReferencePath(record.snapshot);
  const contract = await contractFor(record.taskId);
  assert.ok(
    contract.context.some((ref) => !ref.source && ref.path === path && ref.use === 'include'),
  );
  const material = await readProductMaterial(root, record.snapshot.id);
  assert.equal(material.contentDigest, record.snapshot.contentDigest);
  const inspection = await reviewMaterials(root, record.taskId);
  assert.ok(
    inspection.inspection.documents.some(
      (item) => item.locator.path === path && !item.locator.source && item.state === 'local-bytes',
    ),
  );
  const handoff = await taskHandoff(root, record.taskId);
  assert.ok(handoff.snapshot?.task.context.some((ref) => !ref.source && ref.path === path));
  let dispatchedHandoff;
  if (delivery) {
    const retained = await readHostGoal(root, record.taskId, delivery.id);
    const bytes = await readFile(join(root, retained.request.handoff.path));
    assert.equal(bytes.length, retained.request.handoff.bytes);
    assert.equal(digest(bytes), retained.request.handoff.digest);
    assert.ok(
      bytes.toString('utf8').includes(path),
      'the first dispatched handoff cites this exact snapshot',
    );
    const dispatch = goalStarts().find((call) => call.params.threadId === retained.threadId);
    assert.equal(dispatch?.params.objective, retained.request.objective);
    dispatchedHandoff = { path: retained.request.handoff.path, digest: digest(bytes) };
  }
  contextEvidence.push({
    case: activeCase,
    taskId: record.taskId,
    snapshotId: material.id,
    contentDigest: material.contentDigest,
    materialPath: path,
    sourceRevision: material.origin.revision,
    teamId: material.origin.teamId,
    dispatchedHandoff,
  });
}
async function started(record, baseline) {
  await page.waitForURL((url) => url.pathname === '/app/work/' + record.taskId);
  const value = await until(async () => {
    const detail = await local('/api/product/work/' + record.taskId);
    return detail.delivery?.state === 'running' ? detail.delivery : null;
  });
  await page.waitForFunction(
    ({ id }) => {
      const panel = document.querySelector('[aria-label="需求进展"]');
      return panel?.dataset.deliveryId === id && panel.dataset.deliveryState === 'running';
    },
    { id: value.id },
  );
  const intent = await stored('start-delivery:' + record.taskId);
  assert.equal(intent.id, value.id);
  assert.equal(intent.creationDraftId, record.draftId);
  assert.equal(intent.state, 'claimed');
  assert.match(intent.expectedConfigDigest, /^[a-f0-9]{64}$/);
  assert.match(intent.expectedContractDigest, /^[a-f0-9]{64}$/);
  const prepared = previews.find((item) => item.requestId === value.id && !item.altered);
  assert.ok(prepared);
  assert.equal(prepared.originalProof.expectedConfigDigest, intent.expectedConfigDigest);
  assert.equal(prepared.originalProof.expectedContractDigest, intent.expectedContractDigest);
  await until(async () => (await creationDraft(record.draftId)) === null);
  assert.equal(submissions().length, baseline.submissions + 1);
  assert.equal(goalStarts().length, baseline.goals + 1);
  assert.equal(
    submissions().filter((entry) => entry.path === '/tasks/' + record.taskId + '/api/deliveries')
      .length,
    1,
  );
  assert.equal(
    creations().filter((entry) => entry.body.intake.id === record.taskId).length,
    1,
    'recovery never creates a second requirement',
  );
  await assertContext(record, value);
  return value;
}
function oldThread(state) {
  return {
    thread: {
      id: state.threadId,
      cwd: state.cwd,
      status: state.active ? { type: 'active', activeFlags: state.activeFlags } : { type: 'idle' },
      canAcceptDirectInput: true,
    },
    goal: structuredClone(state.goal),
    turns: structuredClone(state.turns),
  };
}

try {
  root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-material-creation-')));
  fixturePaths.workspace = root;
  await recordPaths();
  const configuration = config();
  configuration.sources[0].inputs = ['src'];
  configuration.context = [];
  await json(join(root, 'clinx.config.json'), configuration);
  await mkdir(join(root, 'clinx/tasks'), { recursive: true });
  await put(
    join(root, 'src/input.txt'),
    'Isolated material-creation input; no project command is executed.',
  );
  native = await nativeGoalFixture(
    {
      after: (close) => {
        closeNative = close;
      },
    },
    {
      root,
      beforeCall: async ({ message, state, send, error }) => {
        nativeCallStates.push({
          case: activeCase,
          method: message.method,
          requestThreadId: message.params?.threadId ?? null,
          currentThreadId: state.threadId,
          currentGoalThreadId: state.goal?.threadId ?? null,
          currentGoalStatus: state.goal?.status ?? null,
          active: state.active,
          created: state.created,
          knownOriginalThread: originalThreads.has(message.params?.threadId),
        });
        if (message.method === 'account/read') {
          send({
            account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'fixture' },
            requiresOpenaiAuth: false,
          });
          return true;
        }
        if (message.method === 'thread/list') {
          send({ data: [], nextCursor: null });
          return true;
        }
        const prior = originalThreads.get(message.params?.threadId);
        if (prior) {
          if (message.method === 'thread/read') send({ thread: prior.thread });
          else if (message.method === 'thread/goal/get') send({ goal: prior.goal });
          else if (message.method === 'thread/turns/list')
            send({ data: prior.turns, nextCursor: null, backwardsCursor: null });
          else if (message.method === 'thread/resume')
            send({ ...state.nativePolicy, cwd: state.cwd, thread: prior.thread });
          else error();
          return true;
        }
        if (message.method === 'thread/start') {
          if (state.created) {
            originalThreads.set(state.threadId, oldThread(state));
            state.threadId = randomUUID();
            state.goal = null;
            state.turns = [];
            state.active = false;
            state.activeFlags = [];
          }
          state.initialTurns = [
            nativeTurn(
              'material-' + randomUUID(),
              'inProgress',
              'Synthetic protocol acknowledgement only.',
            ),
          ];
        } else if (message.method === 'thread/resume') {
          send({ ...state.nativePolicy, cwd: state.cwd, thread: oldThread(state).thread });
          return true;
        } else if (message.method === 'turn/start') {
          ordinaryTurns.push({ method: message.method, case: activeCase });
          error();
          return true;
        }
        return false;
      },
    },
  );
  fixturePaths.nativeDirectory = dirname(native.socket);
  fixturePaths.nativeSocket = native.socket;
  await recordPaths();
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowHostTurns: true,
    allowHostCreate: true,
    allowLocalHostStart: false,
    allowChecks: false,
    codexSocket: native.socket,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });

  await journey(
    'empty work starts one requirement only after the selected material is adopted',
    async () => {
      assert.deepEqual((await local('/api/product/work?limit=50')).items, []);
      const mark = executionMark();
      const resource = await newResource(
        '首项需求资料',
        'The original fixed resource must reach the first handoff.',
      );
      const record = await newMaterialDraft(resource);
      assert.equal(creations().length, 0);
      noExecution(mark);
      await fillCreation(record, '从已选资料创建首项需求');
      await page.screenshot({ path: join(artifacts, 'material-create-form.png'), fullPage: true });
      await createForAdoption(record, '从已选资料创建首项需求');
      const previewAction = dialog()
        .getByRole('region', { name: '需求资料确认', exact: true })
        .getByRole('button', { name: '预览带入工作', exact: true });
      await until(() =>
        previewAction.evaluate((button) => {
          const body = button.closest('.dialog-body');
          if (!(body instanceof HTMLElement) || document.activeElement !== button) return false;
          const bounds = button.getBoundingClientRect();
          const container = body.getBoundingClientRect();
          const left = Math.max(0, container.left + body.clientLeft);
          const top = Math.max(0, container.top + body.clientTop);
          const right = Math.min(innerWidth, container.left + body.clientLeft + body.clientWidth);
          const bottom = Math.min(innerHeight, container.top + body.clientTop + body.clientHeight);
          return (
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.left >= left &&
            bounds.top >= top &&
            bounds.right <= right &&
            bounds.bottom <= bottom
          );
        }),
      );
      await page.screenshot({
        path: join(artifacts, 'material-awaiting-adoption.png'),
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await dialog()
        .getByRole('button', { name: '预览带入工作', exact: true })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(artifacts, 'material-awaiting-adoption-mobile.png'),
        fullPage: true,
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      assert.equal((await contractFor(record.taskId)).context.length, 0);
      noExecution(mark);
      await previewMaterial();
      noExecution(mark);
      await acceptMaterial();
      await started(record, mark);
      await page.screenshot({
        path: join(artifacts, 'material-first-requirement.png'),
        fullPage: true,
      });
    },
  );

  await journey(
    'material-only draft survives closing and refresh while the source advances to a newer version',
    async () => {
      const mark = executionMark();
      const oldText = 'Pinned version one; never replace it with the later source.';
      const resource = await newResource('跨刷新固定资料', oldText);
      const record = await newMaterialDraft(resource);
      await dialog().getByRole('button', { name: '取消', exact: true }).click();
      await page.locator('[data-creation-draft="' + record.draftId + '"]').waitFor();
      await updateProductResource(root, resource.id, {
        requestId: randomUUID(),
        expectedRevision: resource.revision,
        changes: { content: 'Version two is explicitly not the selected material.' },
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page
        .locator('[data-creation-draft="' + record.draftId + '"]')
        .getByRole('button', { name: '继续编辑', exact: true })
        .click();
      await dialog().waitFor();
      assert.equal((await creationDraft(record.draftId)).material.id, record.snapshot.id);
      assert.equal((await creationDraft(record.draftId)).material.origin.revision, 1);
      assert.equal(await dialog().getByLabel('需求名称', { exact: true }).inputValue(), '');
      const selectedSummary = dialog()
        .locator('summary')
        .filter({ hasText: /^已选资料：跨刷新固定资料 · 第 1 版$/ });
      await selectedSummary.click();
      const originalContent = selectedSummary
        .locator('xpath=parent::details')
        .locator('.reader-prose');
      await originalContent.waitFor({ state: 'visible' });
      assert.equal(await originalContent.innerText(), oldText);
      noExecution(mark);
      await createForAdoption(record, '保留明确选中的旧资料');
      await previewMaterial();
      await acceptMaterial();
      await started(record, mark);
      assert.equal((await readProductMaterial(root, record.snapshot.id)).content, oldText);
    },
  );

  await journey(
    'lost creation response recovers the original requirement before material adoption',
    async () => {
      const mark = executionMark();
      const record = await newMaterialDraft(await newResource('创建回执恢复资料'));
      await fillCreation(record, '创建结果待核对的同一需求');
      let captured;
      const lose = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        assert.equal(response.status(), 201);
        captured = route.request().postDataJSON();
        await route.abort('failed');
      };
      await page.route('**/api/product/work', lose);
      try {
        await dialog().getByRole('button', { name: '创建需求并确认资料', exact: true }).click();
        await dialog().getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
        await until(() => captured);
      } finally {
        await page.unroute('**/api/product/work', lose);
      }
      record.taskId = captured.intake.id;
      assert.equal((await contractFor(record.taskId)).id, record.taskId);
      noExecution(mark);
      await page.reload({ waitUntil: 'networkidle' });
      await dialog().getByRole('button', { name: '核对上次保存', exact: true }).click();
      await dialog().getByRole('button', { name: '预览带入工作', exact: true }).waitFor();
      assert.equal((await creationDraft(record.draftId)).createdId, record.taskId);
      assert.equal(creations().filter((entry) => entry.body.intake.id === record.taskId).length, 1);
      await previewMaterial();
      await acceptMaterial();
      await started(record, mark);
    },
  );

  await journey(
    'lost adoption response is confirmed by the same decision ID without a second write',
    async () => {
      const mark = executionMark();
      const record = await createForAdoption(
        await newMaterialDraft(await newResource('采纳回执恢复资料')),
        '核对原资料决策',
      );
      await previewMaterial();
      const pattern = '**/api/product/materials/' + record.snapshot.id + '/decisions';
      let input;
      const lose = async (route) => {
        input = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.ok(), true);
        await route.abort('failed');
      };
      await page.route(pattern, lose);
      try {
        await acceptMaterial();
        await dialog().getByRole('button', { name: '核对上次决策', exact: true }).waitFor();
      } finally {
        await page.unroute(pattern, lose);
      }
      assert.equal((await readMaterialDecision(root, input.id)).state, 'saved');
      noExecution(mark);
      await reopenCreation(record);
      await dialog().getByRole('button', { name: '继续确认资料', exact: true }).click();
      await dialog().getByRole('button', { name: '核对上次决策', exact: true }).click();
      await started(record, mark);
      assert.deepEqual(
        decisions(record.taskId).map((entry) => entry.body.id),
        [input.id],
      );
    },
  );

  await journey(
    'stale pages preserve one material decision; rejection, repreview and incorrect receipts never start work',
    async () => {
      const mark = executionMark();
      const record = await createForAdoption(
        await newMaterialDraft(await newResource('资料决策边界')),
        '明确区分资料决策',
      );
      await dialog().getByRole('button', { name: '暂不采纳这一版', exact: true }).click();
      await dialog().getByText('已记录暂不采纳；当前工作资料保持原状。', { exact: true }).waitFor();
      assert.equal((await contractFor(record.taskId)).context.length, 0);
      noExecution(mark);
      await previewMaterial();
      const pattern = '**/api/product/materials/' + record.snapshot.id + '/decisions';
      const firstPage = page;
      const secondPage = await browserContext.newPage();
      page = secondPage;
      await attachPage();
      await page.goto(review.origin + '/app?draft=' + record.draftId + new URL(review.url).hash, {
        waitUntil: 'networkidle',
      });
      await dialog().getByRole('button', { name: '继续确认资料', exact: true }).click();
      await previewMaterial();
      const decisionNotice = (target) =>
        target
          .locator('.create-work-dialog section')
          .filter({ has: target.getByRole('heading', { name: '用于这项工作', exact: true }) })
          .last()
          .locator('p[role="status"]')
          .first();
      const initialNotices = await Promise.all(
        [firstPage, secondPage].map((target) => decisionNotice(target).textContent()),
      );
      const pendingBefore = decisions(record.taskId).length;
      const heldInputs = [];
      let releaseDecision;
      const waiting = new Promise((done) => {
        releaseDecision = done;
      });
      const unavailable = async (route) => {
        heldInputs.push(route.request().postDataJSON());
        await waiting;
        return route.fulfill({
          status: 503,
          json: { error: 'Synthetic unknown response before storage' },
        });
      };
      await firstPage.route(pattern, unavailable);
      await secondPage.route(pattern, unavailable);
      try {
        await Promise.all(
          [firstPage, secondPage].map((target) =>
            target
              .locator('.create-work-dialog')
              .getByRole('button', { name: '确认带入并开始处理', exact: true })
              .click(),
          ),
        );
        await until(() => heldInputs.length > 0);
        // A completed refusal on one stale form proves both click handlers reached
        // their reservation outcome; no fixed sleep is used to infer serialization.
        await until(async () => {
          const current = await Promise.all(
            [firstPage, secondPage].map((target) => decisionNotice(target).textContent()),
          );
          return current.some(
            (value, index) =>
              value && value !== initialNotices[index] && value !== '正在保存资料决策…',
          );
        });
        assert.equal(heldInputs.length, 1);
        assert.equal(decisions(record.taskId).length, pendingBefore + 1);
        const originalPending = await stored('material-decision:' + record.taskId);
        assert.deepEqual(originalPending.body, heldInputs[0]);
        assert.equal(originalPending.id, heldInputs[0].id);
        noExecution(mark);
      } finally {
        releaseDecision();
        await firstPage.unroute(pattern, unavailable);
        await secondPage.unroute(pattern, unavailable);
      }
      page = firstPage;
      await reopenCreation(record);
      await dialog().getByRole('button', { name: '继续确认资料', exact: true }).click();
      await dialog().getByRole('button', { name: '核对上次决策', exact: true }).click();
      await dialog().getByRole('button', { name: '保留原记录，重新预览', exact: true }).click();
      await cleanup('material-decision-observer-page', () => secondPage.close());
      await dialog()
        .getByText('请重新预览所选资料。原需求仍已保留，尚未开始处理。', { exact: true })
        .waitFor();
      assert.equal(await stored('material-decision:' + record.taskId), null);
      noExecution(mark);
      await previewMaterial();
      let adoptedId;
      const wrongPost = async (route) => {
        adoptedId = route.request().postDataJSON().id;
        const response = await route.fetch();
        const value = await response.json();
        value.input.snapshotId = randomUUID();
        return route.fulfill({ response, json: value });
      };
      await page.route(pattern, wrongPost);
      try {
        await acceptMaterial();
        await dialog()
          .getByText('资料回执与原提交不一致，已保留原记录，请继续核对。', { exact: true })
          .waitFor();
      } finally {
        await page.unroute(pattern, wrongPost);
      }
      assert.equal((await stored('material-decision:' + record.taskId)).id, adoptedId);
      noExecution(mark);
      const receiptPattern = '**/api/product/materials/decisions/' + adoptedId;
      let wrongGetObserved = false;
      const wrongGet = async (route) => {
        const response = await route.fetch();
        const value = await response.json();
        value.receipt.input.taskId = 'wrong-work';
        await route.fulfill({ response, json: value });
        wrongGetObserved = true;
      };
      await page.route(receiptPattern, wrongGet);
      try {
        await dialog().getByRole('button', { name: '核对上次决策', exact: true }).click();
        await until(() => wrongGetObserved);
        await until(async () => {
          const current = await stored('material-decision:' + record.taskId);
          return (
            current?.id === adoptedId &&
            (await dialog().innerText()).includes('资料回执与原提交不一致')
          );
        });
      } finally {
        await page.unroute(receiptPattern, wrongGet);
      }
      noExecution(mark);
      await dialog().getByRole('button', { name: '核对上次决策', exact: true }).click();
      await started(record, mark);
    },
  );

  await journey(
    'an adopted version removed by another page cannot start from its old success receipt',
    async () => {
      const mark = executionMark();
      const record = await createForAdoption(
        await newMaterialDraft(await newResource('采纳后被移除资料')),
        '检测已变化的当前资料',
      );
      await previewMaterial();
      const pattern = '**/api/product/materials/' + record.snapshot.id + '/decisions';
      const removeAfterSave = async (route) => {
        const response = await route.fetch();
        assert.equal(response.ok(), true);
        const task = await contractFor(record.taskId);
        task.context = task.context.filter(
          (ref) => ref.path !== materialReferencePath(record.snapshot),
        );
        await json(join(root, 'clinx/tasks', record.taskId, 'contract.json'), task);
        return route.fulfill({ response });
      };
      await page.route(pattern, removeAfterSave);
      try {
        await acceptMaterial();
        await dialog()
          .getByText('所选版本已不在这项需求的当前资料中，尚未开始处理。请重新预览并明确采纳。', {
            exact: true,
          })
          .first()
          .waitFor();
      } finally {
        await page.unroute(pattern, removeAfterSave);
      }
      assert.equal(await stored('start-delivery:' + record.taskId), null);
      assert.ok((await creationDraft(record.draftId)).materialDecision);
      noExecution(mark);
      await previewMaterial();
      await acceptMaterial();
      await started(record, mark);
    },
  );

  await journey(
    'a shared context exclusion blocks the first start without changing the exclusion',
    async () => {
      const mark = executionMark();
      const record = await createForAdoption(
        await newMaterialDraft(await newResource('上下文排除资料')),
        '尊重当前上下文排除',
      );
      await previewMaterial();
      const configPath = join(root, 'clinx.config.json');
      const original = await readFile(configPath);
      const excluded = JSON.parse(original);
      excluded.context = [
        {
          path: materialReferencePath(record.snapshot),
          description: 'Synthetic existing exclusion',
          when: ['always'],
          role: 'reference',
          use: 'exclude',
        },
      ];
      await json(configPath, excluded);
      // Re-preview the current configuration before adopting; the include must not override its exclusion.
      await previewMaterial();
      await acceptMaterial();
      await dialog()
        .getByText(
          '这份资料当前未能读取，或已被上下文规则排除，尚未开始处理。请核对需求资料与排除设置。',
          { exact: true },
        )
        .first()
        .waitFor();
      assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')).context, excluded.context);
      assert.equal(await stored('start-delivery:' + record.taskId), null);
      noExecution(mark);
      await writeFile(configPath, original);
      await dialog().getByRole('button', { name: '核对资料并开始处理', exact: true }).click();
      await started(record, mark);
    },
  );

  await journey(
    'storage refusals stop capture, creation, adoption and start at their own boundary while retaining input',
    async () => {
      const mark = executionMark();
      const resource = await newResource('存储恢复资料');
      await go('/app/resources/' + resource.id);
      const beforeReads = posts('/api/product/materials/resources/reads').length;
      let restore = await blockWrites([{ includes: ':resource-read:' }]);
      await page.getByRole('button', { name: '带入工作', exact: true }).click();
      await page.getByRole('button', { name: '重试读取所选版本', exact: true }).waitFor();
      assert.equal(posts('/api/product/materials/resources/reads').length, beforeReads);
      await restore();
      await page.getByRole('button', { name: '重试读取所选版本', exact: true }).click();
      await page.getByRole('button', { name: '用这份资料新建需求', exact: true }).waitFor();
      const record = await newDraftFromOpenResource();
      await fillCreation(record, '存储恢复后继续同一需求');
      const beforeCreate = creations().length;
      restore = await blockWrites([{ includes: ':create-work:', field: 'pending' }]);
      await dialog().getByRole('button', { name: '创建需求并确认资料', exact: true }).click();
      await dialog()
        .getByText('无法保留本次提交记录，尚未发送。请允许浏览器保存数据后重试。', { exact: true })
        .waitFor();
      assert.equal(creations().length, beforeCreate);
      assert.equal(
        await dialog().getByLabel('需求名称', { exact: true }).inputValue(),
        '存储恢复后继续同一需求',
      );
      assert.equal((await creationDraft(record.draftId)).pending, undefined);
      await restore();
      await dialog().getByRole('button', { name: '创建需求并确认资料', exact: true }).click();
      record.taskId = (
        await waitCreation(record.draftId, (value) => Boolean(value?.createdId))
      ).createdId;
      await previewMaterial();
      const beforeDecision = decisions(record.taskId).length;
      restore = await blockWrites([{ includes: ':material-decision:' }]);
      await acceptMaterial();
      await dialog()
        .getByText('浏览器无法保留本次操作编号，尚未发送。请启用本地存储后再试。', { exact: true })
        .waitFor();
      assert.equal(decisions(record.taskId).length, beforeDecision);
      noExecution(mark);
      await restore();
      restore = await blockWrites([{ includes: ':start-delivery:' }]);
      await acceptMaterial();
      await dialog()
        .getByText('浏览器未能保存开始交付的要求，尚未启动执行。', { exact: true })
        .first()
        .waitFor();
      assert.equal(await stored('start-delivery:' + record.taskId), null);
      assert.ok((await creationDraft(record.draftId)).materialDecision);
      noExecution(mark);
      await restore();
      await dialog().getByRole('button', { name: '核对资料并开始处理', exact: true }).click();
      await started(record, mark);
      assert.equal(decisions(record.taskId).length, beforeDecision + 1);
    },
  );

  await journey(
    'an in-flight proof cannot be replaced by another page and blocked proof recovery requires explicit reinspection',
    async () => {
      const mark = executionMark();
      const record = await createForAdoption(
        await newMaterialDraft(await newResource('首次开始摘要核对')),
        '开始前重新核对资料摘要',
      );
      let release;
      const held = {
        seen: 0,
        cancelled: false,
        wait: new Promise((done) => {
          release = done;
        }),
        release: () => release(),
      };
      preparationHolds.set(record.taskId, held);
      await previewMaterial();
      await acceptMaterial();
      await page.waitForURL((url) => url.pathname === '/app/work/' + record.taskId);
      await until(() => held.seen === 1);
      const firstPage = page;
      const first = await stored('start-delivery:' + record.taskId);
      assert.equal(first.creationDraftId, record.draftId);
      assert.equal(first.state, 'claimed');
      assert.equal((await creationDraft(record.draftId)).startIntentId, first.id);
      const preparingPath = '/api/product/work/' + record.taskId + '/continue/preview';
      assert.equal(posts(preparingPath).length, 1);
      noExecution(mark);

      const secondPage = await browserContext.newPage();
      page = secondPage;
      await attachPage();
      await page.goto(review.origin + '/app?draft=' + record.draftId + new URL(review.url).hash, {
        waitUntil: 'networkidle',
      });
      await dialog().getByRole('button', { name: '核对开始状态', exact: true }).click();
      await page.waitForURL((url) => url.pathname === '/app/work/' + record.taskId);
      await page.waitForLoadState('networkidle');
      assert.deepEqual(await stored('start-delivery:' + record.taskId), first);
      assert.equal(
        posts(preparingPath).length,
        1,
        'same proof reinspection cannot start a second preparation',
      );
      noExecution(mark);

      const changed = await contractFor(record.taskId);
      changed.scope.push('A second page made a later explicit scope edit.');
      await json(join(root, 'clinx/tasks', record.taskId, 'contract.json'), changed);
      await reopenCreation(record);
      await dialog().getByRole('button', { name: '核对开始状态', exact: true }).click();
      await dialog()
        .getByText('原开始请求仍在准备或核对，请先查看原工作，当前没有再次开始。', { exact: true })
        .waitFor();
      assert.deepEqual(await stored('start-delivery:' + record.taskId), first);
      assert.equal(
        posts(preparingPath).length,
        1,
        'a changed proof cannot replace a still in-flight start',
      );
      noExecution(mark);

      page = firstPage;
      preparationHolds.delete(record.taskId);
      held.release();
      await page.getByRole('link', { name: '重新核对创建资料', exact: true }).waitFor();
      const blocked = await stored('start-delivery:' + record.taskId);
      assert.equal(blocked.id, first.id);
      assert.equal(blocked.state, 'blocked');
      assert.equal(blocked.expectedContractDigest, first.expectedContractDigest);
      assert.equal(blocked.creationDraftId, record.draftId);
      const obsolete = previews.find((item) => item.requestId === first.id);
      assert.equal(obsolete.state, 'ready');
      assert.notEqual(obsolete.originalProof.expectedContractDigest, first.expectedContractDigest);
      assert.equal((await creationDraft(record.draftId)).startIntentId, first.id);
      noExecution(mark);
      await cleanup('proof-observer-page', () => secondPage.close());

      const firstPreviews = previews.filter((item) => item.taskId === record.taskId).length;
      await page.reload({ waitUntil: 'networkidle' });
      assert.deepEqual(await stored('start-delivery:' + record.taskId), blocked);
      assert.equal(previews.filter((item) => item.taskId === record.taskId).length, firstPreviews);
      noExecution(mark);
      await page
        .locator('[data-creation-draft="' + record.draftId + '"]')
        .getByRole('button', { name: '核对开始状态', exact: true })
        .click();
      await dialog().getByRole('button', { name: '核对开始状态', exact: true }).click();
      const delivery = await started(record, mark);
      assert.notEqual(
        delivery.id,
        first.id,
        'only explicit blocked-proof recovery may replace the obsolete prepared envelope',
      );
      assert.equal(decisions(record.taskId).length, 1);
      assert.equal(posts(preparingPath).length, 2);
    },
  );
  await journey(
    'an explicitly connected team resource creates local work with its pinned team identity',
    async () => {
      const mark = executionMark();
      fixturePaths.team = await realpath(
        await mkdtemp(join(tmpdir(), 'clinx-material-creation-team-')),
      );
      fixturePaths.credentials = await realpath(
        await mkdtemp(join(tmpdir(), 'clinx-material-creation-credentials-')),
      );
      await recordPaths();
      const team = await initTeamStore(fixturePaths.team, { name: '合成资料团队' });
      const member = await addTeamMember(fixturePaths.team, {
        id: 'material-author',
        name: '资料维护者',
        role: 'maintainer',
      });
      await createProductResource(
        fixturePaths.team,
        {
          requestId: randomUUID(),
          resource: {
            type: 'knowledge',
            name: '团队固定资料',
            content: 'Explicit team resource, copied as one local fixed version.',
          },
        },
        { mode: 'team', credential: member.credential, space: team.id },
      );
      teamServer = await startTeamServer(fixturePaths.team, { port: 0 });
      const credentialFile = join(fixturePaths.credentials, 'member.json');
      await json(credentialFile, member);
      await chmod(credentialFile, 0o600);
      const input = {
        id: randomUUID(),
        name: '本次合成团队连接',
        origin: teamServer.origin,
        credentialFile,
        allowLoopback: true,
      };
      const preview = await previewTeamConnection(root, input);
      const connection = (await saveTeamConnection(root, input, preview.digest)).record;
      await go('/app/resources');
      await page.getByRole('button', { name: '从已连接团队选择资源', exact: true }).click();
      const teamDialog = page.getByRole('dialog');
      await teamDialog.getByLabel('团队连接', { exact: true }).selectOption(connection.id);
      await teamDialog.getByRole('button', { name: '读取所选团队资源', exact: true }).click();
      await teamDialog.getByRole('button', { name: '查看资源', exact: true }).click();
      await page
        .getByRole('dialog')
        .last()
        .getByRole('button', { name: '带入工作', exact: true })
        .click();
      const record = await newDraftFromOpenResource();
      assert.equal(record.snapshot.origin.connectionId, connection.id);
      assert.equal(record.snapshot.origin.teamId, team.id);
      assert.equal(record.snapshot.origin.memberId, member.member.id);
      assert.equal(JSON.stringify(record.snapshot).includes(member.credential), false);
      await createForAdoption(record, '从明确选择的团队资料创建本机需求');
      await previewMaterial();
      await acceptMaterial();
      await started(record, mark);
      assert.equal(
        requests.filter(
          (entry) => entry.path === '/api/team/requirements' && entry.method === 'POST',
        ).length,
        0,
      );
      assert.equal((await contractFor(record.taskId)).id, record.taskId);
    },
  );

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpectedRequests, []);
  assert.deepEqual(routeFailures, []);
  assert.deepEqual(ordinaryTurns, []);
  assert.deepEqual(
    await inputHashes(),
    beforeInputs,
    'the tested installed package must remain byte-identical',
  );
} catch (error) {
  journeyFailure = error;
} finally {
  for (const held of preparationHolds.values()) {
    held.cancelled = true;
    held.release();
  }
  preparationHolds.clear();
  if (browserContext) await cleanup('remaining-context', () => browserContext.close());
  await cleanup('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  await Promise.all(deliveryResponseReads);
  const reviewClosed = await cleanup('review-server', () => review?.stop(), true);
  await cleanup('synthetic-native-server', () => closeNative?.(), true);
  const teamClosed = await cleanup('team-server', () => teamServer?.close(), true);
  if (reviewClosed && root)
    await cleanup('workspace-directory', () => rm(root, { recursive: true, force: true }));
  if (teamClosed && fixturePaths.team)
    await cleanup('team-directory', () => rm(fixturePaths.team, { recursive: true, force: true }));
  if (teamClosed && fixturePaths.credentials)
    await cleanup('synthetic-credentials-directory', () =>
      rm(fixturePaths.credentials, { recursive: true, force: true }),
    );
  await cleanup('report', () =>
    writeFile(
      join(artifacts, 'report.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          scope:
            'Real isolated product storage and browser; synthetic native protocol only; no real model or business acceptance',
          packageRoot,
          packageInputs: beforeInputs,
          startedAt,
          finishedAt: new Date().toISOString(),
          passed:
            !journeyFailure &&
            !cleanupFailures.length &&
            steps.length === 10 &&
            steps.every((step) => step.passed),
          journeyFailure: journeyFailure ? String(journeyFailure.message || journeyFailure) : null,
          fixturePaths,
          cleanup: cleanupResults,
          steps,
          requests,
          previews,
          deliveryResponses,
          nativeCalls: native?.calls || [],
          nativeCallStates,
          completionEvidence,
          contextEvidence,
          pageErrors,
          unexpectedRequests,
          routeFailures,
          syntheticGoalStarts: goalStarts().length,
          ordinaryTurns,
        },
        null,
        2,
      ) + '\n',
    ),
  );
}
if (journeyFailure || cleanupFailures.length)
  throw new AggregateError(
    [...(journeyFailure ? [journeyFailure] : []), ...cleanupFailures],
    'Material creation journey or owned-resource cleanup failed; inspect the retained report.',
  );
