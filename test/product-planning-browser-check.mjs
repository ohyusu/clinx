// Real product planning/adoption and selected-work-item delivery in an isolated workspace.
// Usage: node test/product-planning-browser-check.mjs PLAYWRIGHT ARTIFACTS [PACKAGE_ROOT]
// Proposal archives and native protocol outputs are synthetic. No model or business result is claimed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config, contract, json, put } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn } from './host-goal-fixture.mjs';

if (!process.argv[2] || !process.argv[3])
  throw new Error('Pass Playwright and a dedicated artifacts directory');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const packageRoot = await realpath(
  process.argv[4] ? resolve(process.argv[4]) : fileURLToPath(new URL('../', import.meta.url)),
);
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const { taskHandoff } = await fromPackage('task-handoff');
const { readHostGoal } = await fromPackage('host-goal-records');
const { canonical, sha256 } = await fromPackage('files');
const artifacts = resolve(process.argv[3]);
await mkdir(artifacts, { recursive: true });
const packageFiles = [
  'dist/product/delivery-plan.js',
  'dist/product/execution.js',
  'dist/product-workspace.js',
  'dist/product-workspace-routes.js',
  'dist/work-item-proposals.js',
  'dist/work-item-adoptions.js',
  'dist/work-items.js',
  'dist/delivery-native-goal.js',
  'dist/schema.js',
  'dist/task-handoff.js',
];
const inputHashes = async () =>
  Object.fromEntries(
    await Promise.all(
      packageFiles.map(async (path) => [path, sha256(await readFile(join(packageRoot, path)))]),
    ),
  );
const before = await inputHashes();
const plannedSteps = [
  'an inspected AI proposal keeps scenarios and records its exact adoption without starting work',
  'a stale AI basis stays readable but cannot replace the current plan or start delivery',
  'invalid native proposal output explains missing fields and preserves the edited local draft',
  'a lost adoption response freezes its exact inputs and recovers one archive after refresh',
  'unavailable draft storage retains edits and sends zero adoption writes until explicit retry',
  'wrong work-item versions, unhanded dependencies and an unrelated source cannot prepare native work',
  'explicit dependency handoff and selected scope reach one native goal and remain reviewable without acceptance',
  'a declaration changed after browser preparation refuses dispatch and preserves the newer contract',
];
const steps = [],
  cleanup = [],
  cleanupErrors = [],
  requests = [],
  pageErrors = [],
  routeFailures = [],
  unexpectedRequests = [],
  evidence = [];
const fixturePaths = {};
const startedAt = new Date().toISOString();
let root, native, closeNative, review, browser, page, context, failure;
let activeStep = '',
  saveHold,
  deliveryHold;
const originalThreads = new Map();
const ordinaryTurns = [];
const pendingHolds = new Set();
const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
const contractPath = (id) => join(root, 'clinx/tasks', id, 'contract.json');
const recordPaths = () =>
  writeFile(join(artifacts, 'fixture-paths.json'), JSON.stringify(fixturePaths, null, 2) + '\n', {
    mode: 0o600,
  });
const goals = () =>
  (native?.calls ?? []).filter(
    (call) => call.method === 'thread/goal/set' && typeof call.params?.objective === 'string',
  );
const deliveries = () =>
  requests.filter(
    (request) =>
      request.method === 'POST' && /^\/tasks\/[^/]+\/api\/deliveries$/.test(request.path),
  );
const writes = (id, suffix = '/work-items/proposals/save') =>
  requests.filter(
    (request) => request.method === 'POST' && request.path === '/api/product/work/' + id + suffix,
  );
function gate() {
  let release, entered;
  const released = new Promise((resolve) => {
    release = resolve;
  });
  const received = new Promise((resolve) => {
    entered = resolve;
  });
  const value = { release, entered, released, received, cancelled: false };
  pendingHolds.add(value);
  return value;
}
async function until(read, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (routeFailures.length) throw new Error(JSON.stringify(routeFailures));
    const value = await read();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Planning journey did not reach its observed state');
}
async function api(path, options = {}) {
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  const response = await fetch(review.origin + path, {
    ...options,
    headers: {
      Authorization: 'Bearer ' + token,
      Origin: review.origin,
      'Content-Type': 'application/json',
      ...options.headers,
    },
    signal: AbortSignal.timeout(5000),
  });
  const body = await response.json();
  return { status: response.status, body };
}
async function get(path) {
  const result = await api(path);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}
const work = (id) => get('/api/product/work/' + id + '/work-items');
async function ownCleanup(name, action) {
  try {
    await action();
    cleanup.push({ name, passed: true });
    return true;
  } catch (error) {
    cleanup.push({ name, passed: false, error: String(error.message || error) });
    cleanupErrors.push(error);
    return false;
  }
}
async function step(name, action) {
  activeStep = name;
  const began = Date.now();
  try {
    await action();
    steps.push({ name, passed: true, milliseconds: Date.now() - began });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({
      name,
      passed: false,
      milliseconds: Date.now() - began,
      error: String(error.message || error),
      url: page?.url().split('#')[0],
      visibleText: await page
        ?.locator('body')
        .innerText()
        .catch(() => ''),
      diagnosticText: await page
        ?.locator('body')
        .textContent()
        .catch(() => ''),
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
const items = () => [
  {
    id: 'interface',
    title: '订单接口定义',
    outcome: '返回固定订单状态与接口版本',
    sources: ['main'],
    dependsOn: [],
    scenarios: ['checkout'],
  },
  {
    id: 'consumer',
    title: '下游订单页',
    outcome: '展示已核对的接口状态',
    sources: ['client'],
    dependsOn: ['interface'],
    scenarios: ['checkout'],
  },
  {
    id: 'other',
    title: '独立维护说明',
    outcome: '整理独立维护说明',
    sources: ['ops'],
    dependsOn: [],
    scenarios: [],
  },
];
async function task(id, useItems = []) {
  await json(contractPath(id), {
    ...contract(),
    id,
    title: '合成计划 ' + id,
    sources: ['main', 'client', 'ops'],
    scope: ['实现订单接口与订单页；独立维护说明是另一工作项。'],
    obligations: [
      {
        id: 'behavior',
        description: '接口和页面展示一致',
        claims: ['local'],
        external: '由审阅者检查页面与接口原件',
      },
    ],
    scenarios: [
      {
        id: 'checkout',
        title: '核对订单页',
        surfaces: ['web'],
        entry: '打开合成订单页',
        preconditions: [],
        steps: ['读取接口后查看订单状态'],
        expected: ['页面与接口状态一致'],
        recovery: '保留当前输入并显示重试入口',
        obligations: ['behavior'],
      },
    ],
    ...(useItems.length ? { workItems: useItems } : {}),
  });
}
async function proposal(id, proposedItems = items()) {
  const handoff = await taskHandoff(root, id, { purpose: 'work-items', locale: 'en' });
  const suggested = {
    version: 1,
    kind: 'clinx-work-items',
    taskId: id,
    basisDigest: handoff.digest,
    summary: '先核对接口输出，再推进消费该接口的页面；维护说明可独立推进。',
    questions: ['接口返回空状态时，页面需要怎样显示？'],
    workItems: proposedItems,
  };
  const operation = randomUUID(),
    session = randomUUID(),
    turn = 'synthetic-plan-turn';
  const directory = join(root, '.clinx/browser-host-operations', id, operation);
  const request = {
    version: 1,
    taskId: id,
    input: {
      id: operation,
      session,
      locale: 'en',
      focus: 'contract',
      purpose: 'work-items',
      expectedDigest: handoff.digest,
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: new Date().toISOString(),
    cwd: root,
    continuationDigest: sha256(handoff.markdown),
    socket: {
      path: join(root, 'synthetic-unused.sock'),
      dev: 1,
      ino: 1,
      uid: process.getuid?.() ?? 501,
    },
  };
  const rawReply =
    'Synthetic proposal for UI inspection:\n\n' +
    String.fromCharCode(96).repeat(3) +
    'clinx-work-items\n' +
    JSON.stringify(suggested) +
    '\n' +
    String.fromCharCode(96).repeat(3);
  const output = {
    version: 1,
    id: operation,
    taskId: id,
    requestDigest: sha256(canonical(request)),
    threadId: session,
    turnId: turn,
    recordedAt: new Date().toISOString(),
    messages: [
      { id: 'synthetic-proposal-message', text: rawReply, truncated: false, phase: 'final_answer' },
    ],
    fileChanges: [],
    diff: null,
    incomplete: false,
  };
  const outputBytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), handoff.markdown);
  await put(join(directory, 'output.json'), outputBytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: id,
    requestDigest: sha256(canonical(request)),
    state: 'completed',
    finishedAt: new Date().toISOString(),
    turn,
    error: null,
    outputDigest: sha256(outputBytes),
  });
  evidence.push({
    type: 'synthetic-proposal-archive',
    taskId: id,
    operation,
    basisDigest: handoff.digest,
  });
  return { operation, suggested, rawReply };
}
async function attach() {
  page.on('pageerror', (error) => pageErrors.push(String(error.message || error)));
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== review.origin) {
      if (['data:', 'blob:'].includes(url.protocol)) return route.continue();
      unexpectedRequests.push({ origin: url.origin, path: url.pathname });
      return route.abort('blockedbyclient');
    }
    let body;
    try {
      body = request.postDataJSON();
    } catch {
      body = null;
    }
    if (request.method() !== 'GET')
      requests.push({ step: activeStep, method: request.method(), path: url.pathname, body });
    try {
      if (
        saveHold &&
        request.method() === 'POST' &&
        url.pathname.endsWith('/work-items/proposals/save')
      ) {
        const held = saveHold;
        saveHold = null;
        const response = await route.fetch();
        held.status = response.status();
        held.response = await response.json();
        held.entered();
        await held.released;
        pendingHolds.delete(held);
        if (held.cancelled || held.drop) return route.abort('failed');
        return route.fulfill({ response, body: JSON.stringify(held.response) });
      }
      if (deliveryHold && request.method() === 'POST' && url.pathname.endsWith('/deliveries')) {
        const held = deliveryHold;
        deliveryHold = null;
        held.body = body;
        held.entered();
        await held.released;
        pendingHolds.delete(held);
        return held.cancelled ? route.abort('failed') : route.continue();
      }
      return route.continue();
    } catch (error) {
      routeFailures.push(String(error.message || error));
      return route.abort('failed');
    }
  });
}
async function plan(id) {
  await page.goto(
    review.origin + '/app/work/' + id + '?view=requirement' + new URL(review.url).hash,
    { waitUntil: 'networkidle' },
  );
  const panel = page.locator('[aria-label="计划与验收"]');
  await panel.waitFor({ state: 'visible' });
  const disclosure = panel.locator(':scope > details');
  if (!(await disclosure.evaluate((node) => node.open)))
    await disclosure.locator(':scope > summary').click();
  return panel;
}
async function edit(id) {
  const panel = await plan(id);
  await panel.getByRole('button', { name: /^(调整拆分|拆分工作项（可选）)$/ }).click();
  const dialog = page.getByRole('dialog', { name: '拆分工作项', exact: true });
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}
async function loadProposal(dialog) {
  await dialog.getByRole('button', { name: '读取 AI 的拆分', exact: true }).click();
  await dialog
    .getByText('已载入 AI 拆分建议。保存时会核对原建议及其需求和工程依据，并保留实际采纳的清单。', {
      exact: true,
    })
    .waitFor();
}
async function pending(id) {
  return page.evaluate((taskId) => {
    const key = Object.keys(localStorage).find((key) =>
      key.endsWith(':work-items-draft:' + taskId),
    );
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, id);
}
async function sourceHandoff(id, itemId, summary) {
  const path = '/api/product/work/' + id + '/work-items/' + itemId + '/progress';
  const current = await get(path);
  const saved = await api(path, {
    method: 'POST',
    body: JSON.stringify({
      id: randomUUID(),
      expectedHead: current.head,
      expectedBasisDigest: current.basisDigest,
      state: 'handoff',
      actor: '合成审阅者',
      summary,
      next: '下游可读取这份明确交接后开始。',
      blockers: [],
    }),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
}
async function startItem(id, itemId) {
  const panel = await plan(id);
  const current = await work(id);
  const selected = current.items.find((entry) => entry.item.id === itemId);
  const row = panel.getByRole('row').filter({ hasText: selected.item.title });
  await row.getByRole('button', { name: '开始处理', exact: true }).click();
  await page.waitForURL(
    (url) =>
      url.searchParams.get('item') === itemId &&
      url.searchParams.get('itemDigest') === selected.selection.declarationDigest,
  );
  assert.equal(new URL(page.url()).searchParams.get('itemSource'), selected.item.sources[0]);
  await page
    .getByText(
      '本次只处理工作项「' +
        selected.item.title +
        '」，从工程 ' +
        selected.item.sources[0] +
        ' 开始。',
      { exact: false },
    )
    .waitFor();
  const progress = page.getByRole('region', { name: '需求进展', exact: true });
  await progress
    .getByRole('textbox', { name: '本次工作要求', exact: true })
    .fill('仅完成选定工作项，遵循准确的前置交接。');
  await progress.getByRole('button', { name: /^(开始处理|继续处理)$/ }).click();
  return selected;
}
async function running(id) {
  const submitted = await until(() =>
    deliveries().find((entry) => entry.path === '/tasks/' + id + '/api/deliveries'),
  );
  const value = await until(async () => {
    const read = await get(submitted.path + '/' + submitted.body.id);
    return read.state === 'running' ? read : null;
  });
  assert.equal(value.id, submitted.body.id);
  return { submitted, value };
}
async function completeSynthetic(id, delivery) {
  const count = goals().length;
  const retained = await readHostGoal(root, id, delivery.id);
  assert.equal(native.state.threadId, retained.threadId);
  const turnIds = native.state.turns.map((turn) => turn.id);
  native.complete(
    native.state.turns.map((turn) => ({
      ...structuredClone(turn),
      status: 'completed',
      completedAt: 2,
    })),
  );
  await until(
    async () =>
      (await get('/tasks/' + id + '/api/deliveries/' + delivery.id)).state === 'awaiting-review',
  );
  await until(async () => {
    const result = await api('/tasks/' + id + '/api/host-turns/sessions', {
      method: 'POST',
      body: JSON.stringify({ host: 'codex' }),
    });
    if (
      result.status === 400 &&
      result.body.error ===
        'A delegated operation owns the native connection; inspect it before continuing'
    )
      return false;
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.endpoint, native.socket);
    assert.deepEqual(result.body.sessions, []);
    return true;
  });
  assert.equal(goals().length, count);
  assert.deepEqual(
    native.state.turns.map((turn) => turn.id),
    turnIds,
  );
  evidence.push({
    type: 'synthetic-completion-only',
    taskId: id,
    deliveryId: delivery.id,
    state: 'awaiting-review',
    leaseReleasedByReadOnlySessions: true,
    businessAccepted: false,
  });
}

try {
  root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-planning-browser-')));
  fixturePaths.workspace = root;
  await recordPaths();
  await json(join(root, 'clinx.config.json'), {
    ...config(),
    name: 'synthetic-planning-workspace',
    sources: [
      { id: 'main', path: 'server', inputs: ['src'] },
      { id: 'client', path: 'client', inputs: ['src'] },
      { id: 'ops', path: 'ops', inputs: ['src'] },
    ],
    checks: [],
  });
  for (const name of ['server', 'client', 'ops'])
    await put(join(root, name, 'src/input.txt'), 'Synthetic ' + name + ' baseline');
  const allowedDirectories = new Set([
    root,
    join(root, 'server'),
    join(root, 'client'),
    join(root, 'ops'),
  ]);
  native = await nativeGoalFixture(
    {
      after: (action) => {
        let closed;
        closeNative = () => (closed ??= action());
      },
    },
    {
      root,
      beforeCall: async ({ message, state, send, error }) => {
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
        const original = originalThreads.get(message.params?.threadId);
        if (original) {
          if (message.method === 'thread/read') send({ thread: original.thread });
          else if (message.method === 'thread/goal/get') send({ goal: original.goal });
          else if (message.method === 'thread/turns/list')
            send({ data: original.turns, nextCursor: null, backwardsCursor: null });
          else if (message.method === 'thread/resume')
            send({ ...state.nativePolicy, cwd: original.thread.cwd, thread: original.thread });
          else error();
          return true;
        }
        if (message.method === 'thread/start') {
          assert.ok(
            allowedDirectories.has(message.params.cwd),
            'native fixture must stay in this owned workspace',
          );
          if (state.created) {
            originalThreads.set(state.threadId, {
              thread: {
                id: state.threadId,
                cwd: state.cwd,
                status: { type: 'idle' },
                canAcceptDirectInput: true,
              },
              goal: structuredClone(state.goal),
              turns: structuredClone(state.turns),
            });
            state.threadId = randomUUID();
            state.goal = null;
            state.turns = [];
            state.active = false;
            state.activeFlags = [];
          }
          state.cwd = message.params.cwd;
          state.initialTurns = [
            nativeTurn(
              'synthetic-selected-turn-' + (goals().length + 1),
              'inProgress',
              'Synthetic selected work item protocol response.',
            ),
          ];
        }
        if (message.method === 'thread/resume') {
          send({
            ...state.nativePolicy,
            cwd: state.cwd,
            thread: {
              id: state.threadId,
              cwd: state.cwd,
              status: state.active ? { type: 'active', activeFlags: [] } : { type: 'idle' },
              canAcceptDirectInput: true,
            },
          });
          return true;
        }
        if (message.method === 'turn/start') {
          ordinaryTurns.push(message);
          error();
          return true;
        }
        return false;
      },
    },
  );
  fixturePaths.syntheticSocketDirectory = dirname(native.socket);
  await recordPaths();
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowHostTurns: true,
    allowHostCreate: true,
    allowLocalHostStart: false,
    codexSocket: native.socket,
  });
  fixturePaths.origin = review.origin;
  await recordPaths();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  page = await context.newPage();
  await attach();

  await step(plannedSteps[0], async () => {
    const id = 'planning-adoption';
    await task(id);
    const source = await proposal(id);
    const dialog = await edit(id);
    await loadProposal(dialog);
    await dialog.getByText(source.suggested.questions[0], { exact: true }).waitFor();
    assert.equal(
      await dialog
        .locator('section.panel')
        .nth(0)
        .getByRole('checkbox', { name: '核对订单页', exact: true })
        .isChecked(),
      true,
    );
    await dialog
      .getByRole('textbox', { name: '第 1 个工作项名称', exact: true })
      .fill('订单接口定义（已核对）');
    await page.screenshot({ path: join(artifacts, '01-proposal-review.png'), fullPage: true });
    await dialog.getByRole('button', { name: '保存工作项', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const receipt = await get('/api/product/work/' + id + '/work-items/adoption');
    assert.deepEqual(receipt.issues, []);
    assert.equal(receipt.adoption.origin.operation, source.operation);
    assert.equal(receipt.adoption.rawReply, source.rawReply);
    assert.equal(receipt.adoption.adoptedWorkItems[0].title, '订单接口定义（已核对）');
    assert.deepEqual(receipt.adoption.adoptedWorkItems[0].scenarios, ['checkout']);
    assert.deepEqual(receipt.adoption.adoptedWorkItems[1].scenarios, ['checkout']);
    assert.equal(receipt.declarationMatch, 'matches');
    assert.equal(writes(id).length, 1);
    assert.equal(
      writes(id, '/work-items/save').length,
      0,
      'AI adoption must not fall back to manual save',
    );
    assert.equal(goals().length, 0);
    assert.equal(deliveries().length, 0);
    assert.ok(
      (await work(id)).items.every((entry) => entry.head === null),
      'adoption is not a progress handoff',
    );
    evidence.push({
      type: 'adopted-proposal',
      taskId: id,
      reference: receipt.reference,
      proposalDigest: receipt.adoption.proposalDigest,
      previewDigest: receipt.adoption.previewDigest,
    });
  });

  await step(plannedSteps[1], async () => {
    const id = 'planning-stale';
    await task(id, [
      {
        id: 'retained',
        title: '保留当前手填工作项',
        outcome: '保留原输入',
        sources: ['main'],
        dependsOn: [],
      },
    ]);
    await proposal(id);
    const changed = await parse(contractPath(id));
    changed.outcome = 'The requirement changed after the synthetic proposal.';
    await json(contractPath(id), changed);
    const beforeContract = await readFile(contractPath(id));
    const dialog = await edit(id);
    await dialog.getByRole('button', { name: '读取 AI 的拆分', exact: true }).click();
    await dialog
      .getByText(
        '这份建议的需求或工程依据已变化，尚未载入或采纳。请让 AI 基于当前内容重新提议。原输入仍保留。',
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await dialog.getByRole('textbox', { name: '第 1 个工作项名称', exact: true }).inputValue(),
      '保留当前手填工作项',
    );
    assert.deepEqual(await readFile(contractPath(id)), beforeContract);
    assert.equal(writes(id).length, 0);
    assert.equal(goals().length, 0);
  });

  await step(plannedSteps[2], async () => {
    const id = 'planning-invalid-output';
    await task(id, [
      {
        id: 'retained',
        title: '原始工作项',
        outcome: '保留原始产出',
        sources: ['main'],
        dependsOn: [],
      },
    ]);
    const source = await proposal(id, [
      { title: '不完整的提议', summary: '不能替代 outcome', sources: ['main'], dependsOn: [] },
    ]);
    const beforeContract = await readFile(contractPath(id));
    const dialog = await edit(id);
    const name = dialog.getByRole('textbox', { name: '第 1 个工作项名称', exact: true });
    await name.fill('尚未提交的本地编辑');
    await dialog.getByRole('button', { name: '读取 AI 的拆分', exact: true }).click();
    await dialog.getByText('这次 AI 提议的格式不完整', { exact: true }).waitFor();
    await dialog.getByText('查看不符合格式的字段', { exact: true }).click();
    await dialog.getByText('workItems.0.id', { exact: false }).waitFor();
    await dialog.getByText('workItems.0.outcome', { exact: false }).waitFor();
    assert.equal(await name.inputValue(), '尚未提交的本地编辑');
    assert.equal((await pending(id)).items[0].title, '尚未提交的本地编辑');
    assert.deepEqual(await readFile(contractPath(id)), beforeContract);
    assert.equal(writes(id).length, 0);
    assert.equal(goals().length, 0);
    assert.equal(deliveries().length, 0);
    const retained = await readFile(
      join(root, '.clinx/browser-host-operations', id, source.operation, 'output.json'),
      'utf8',
    );
    assert.equal(JSON.parse(retained).messages[0].text, source.rawReply);
    await page.screenshot({
      path: join(artifacts, 'invalid-proposal-retained-draft.png'),
      fullPage: true,
    });
  });

  await step(plannedSteps[3], async () => {
    const id = 'planning-lost';
    await task(id);
    const source = await proposal(id);
    let dialog = await edit(id);
    await loadProposal(dialog);
    const held = gate();
    held.drop = true;
    saveHold = held;
    await dialog.getByRole('button', { name: '保存工作项', exact: true }).click();
    await held.received;
    assert.equal(held.status, 200);
    assert.equal(
      await dialog.getByRole('textbox', { name: '第 1 个工作项名称', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await dialog.getByRole('button', { name: '读取 AI 的拆分', exact: true }).isDisabled(),
      true,
    );
    const reserved = await pending(id);
    assert.equal(reserved.pending.body.source.operation, source.operation);
    held.release();
    await dialog
      .getByText('保存结果需要核对。原请求与输入已保留，不会自动再次保存。', { exact: true })
      .waitFor();
    dialog = await edit(id);
    assert.deepEqual((await pending(id)).pending, reserved.pending);
    await dialog.getByRole('button', { name: '核对工作项保存结果', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(writes(id).length, 1);
    assert.equal(await pending(id), null);
    const receipt = await get('/api/product/work/' + id + '/work-items/adoption');
    assert.equal(receipt.adoption.previewDigest, reserved.pending.body.expectedPreviewDigest);
    assert.equal(receipt.adoption.origin.operation, source.operation);
    assert.equal(goals().length, 0);
  });

  await step(plannedSteps[4], async () => {
    const id = 'planning-storage';
    await task(id);
    await proposal(id);
    const dialog = await edit(id);
    await loadProposal(dialog);
    await page.evaluate((taskId) => {
      window.__planningStorageWrite = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (String(key).endsWith(':work-items-draft:' + taskId))
          throw new DOMException('Synthetic quota refusal', 'QuotaExceededError');
        return window.__planningStorageWrite.call(this, key, value);
      };
    }, id);
    await dialog
      .getByRole('textbox', { name: '第 1 个工作项名称', exact: true })
      .fill('存储恢复后保留这项修改');
    await dialog.getByRole('button', { name: '保存工作项', exact: true }).click();
    await dialog
      .getByText('浏览器无法保留这份工作项草稿，尚未发送保存请求。请恢复本地存储后再试。', {
        exact: true,
      })
      .waitFor();
    assert.equal(writes(id).length, 0);
    assert.equal(
      await dialog.getByRole('textbox', { name: '第 1 个工作项名称', exact: true }).inputValue(),
      '存储恢复后保留这项修改',
    );
    await page.evaluate(() => {
      Storage.prototype.setItem = window.__planningStorageWrite;
      delete window.__planningStorageWrite;
    });
    await dialog.getByRole('button', { name: '保存工作项', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(writes(id).length, 1);
    assert.equal((await work(id)).items[0].item.title, '存储恢复后保留这项修改');
  });

  await step(plannedSteps[5], async () => {
    const id = 'planning-scoped';
    await task(id, items());
    const current = await work(id);
    const first = current.items.find((entry) => entry.item.id === 'interface');
    const downstream = current.items.find((entry) => entry.item.id === 'consumer');
    assert.equal(downstream.readiness.state, 'waiting');
    const cases = [
      {
        choice: {
          workItem: { ...first.selection, declarationDigest: '0'.repeat(64) },
          source: 'main',
        },
        status: 400,
        error: /^Selected work item declaration changed;/,
      },
      {
        choice: { workItem: downstream.selection, source: 'client' },
        status: 409,
        error: /^Work item implementation is waiting for checked dependencies:/,
      },
      {
        choice: { workItem: first.selection, source: 'ops' },
        status: 400,
        error: /^Select a source declared by this work item;/,
      },
    ];
    for (const { choice, status, error } of cases) {
      const result = await api('/api/product/work/' + id + '/continue/preview', {
        method: 'POST',
        body: JSON.stringify({
          text: 'Only this selected work item.',
          locale: 'en',
          purpose: 'delivery',
          ...choice,
        }),
      });
      assert.equal(result.status, status, JSON.stringify(result.body));
      assert.match(result.body.error, error);
      evidence.push({
        type: 'refused-selection',
        choice,
        status: result.status,
        error: result.body.error,
      });
    }
    const panel = await plan(id);
    const row = panel.getByRole('row').filter({ hasText: '下游订单页' });
    assert.equal(await row.getByRole('button', { name: '开始处理', exact: true }).count(), 0);
    assert.equal(deliveries().length, 0);
    assert.equal(goals().length, 0);
  });

  await step(plannedSteps[6], async () => {
    const id = 'planning-scoped';
    const summary = '准确交接：订单接口 status=ready，接口版本为 7；页面必须使用此版本。';
    await sourceHandoff(id, 'interface', summary);
    const selected = await startItem(id, 'consumer');
    const started = await running(id);
    assert.deepEqual(started.submitted.body.selection.workItem, selected.selection);
    assert.equal(started.submitted.body.selection.source, 'client');
    assert.equal(
      started.value.selection.workItem.declarationDigest,
      selected.selection.declarationDigest,
    );
    const original = await readHostGoal(root, id, started.value.id);
    const handoffPath = resolve(root, original.request.handoff.path);
    assert.ok(handoffPath.startsWith(root + '/'));
    const handoff = await readFile(handoffPath, 'utf8');
    assert.equal(sha256(handoff), original.request.handoff.digest);
    assert.equal(Buffer.byteLength(handoff), original.request.handoff.bytes);
    assert.ok(handoff.includes(summary));
    assert.ok(handoff.includes('仅完成选定工作项，遵循准确的前置交接。'));
    const jsonBlocks = [...handoff.matchAll(/^(`{3,})json\r?\n([\s\S]*?)^\1[\t ]*$/gm)].map(
      (match) => JSON.parse(match[2]),
    );
    const delivered = jsonBlocks.find((value) => value?.task?.id === id && value?.selectedWorkItem);
    assert.ok(
      delivered,
      'the actual native handoff must contain its structured selected-work-item snapshot',
    );
    assert.deepEqual(delivered.selectedWorkItem.selection, selected.selection);
    assert.deepEqual(delivered.selectedWorkItem.sourceIds, [
      started.submitted.body.selection.source,
    ]);
    assert.deepEqual(
      new Set(delivered.selectedWorkItem.contextSourceIds),
      new Set(['main', 'client']),
    );
    assert.equal(delivered.selectedWorkItem.item.scenarios[0], 'checkout');
    assert.deepEqual(delivered.task.claims, ['local']);
    assert.deepEqual(delivered.task.obligations.find((entry) => entry.id === 'behavior').claims, [
      'local',
    ]);
    assert.equal(
      delivered.task.scenarios.find((entry) => entry.id === 'checkout').obligations[0],
      'behavior',
    );
    assert.ok(
      delivered.selectedWorkItem.dependencyHandoffs.some(
        (entry) => entry.note?.summary === summary,
      ),
    );
    const actual = await taskHandoff(root, id, {
      focus: 'build',
      workItem: selected.selection,
      locale: 'zh-CN',
    });
    assert.deepEqual(actual.snapshot.selectedWorkItem.sourceIds, ['client']);
    assert.deepEqual(
      new Set(actual.snapshot.selectedWorkItem.contextSourceIds),
      new Set(['main', 'client']),
    );
    assert.equal(actual.snapshot.selectedWorkItem.contextSourceIds.includes('ops'), false);
    assert.match(original.request.objective, /持续完成本次选定工作项：下游订单页/);
    assert.equal(
      (await work(id)).items.find((entry) => entry.item.id === 'consumer').readiness.state,
      'available',
    );
    assert.equal(goals().length, 1);
    await page.screenshot({
      path: join(artifacts, '02-selected-work-running.png'),
      fullPage: true,
    });
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(
      deliveries().filter((entry) => entry.path === '/tasks/' + id + '/api/deliveries').length,
      1,
    );
    await completeSynthetic(id, started.value);
    const after = await work(id);
    assert.equal(
      after.items.find((entry) => entry.item.id === 'consumer').head,
      null,
      'synthetic Goal completion must not record item handoff',
    );
    evidence.push({
      type: 'selected-context',
      taskId: id,
      deliveryId: started.value.id,
      workItem: selected.selection,
      source: 'client',
      handoffDigest: sha256(handoff),
      contextSourceIds: actual.snapshot.selectedWorkItem.contextSourceIds,
      modelResultVerified: false,
    });
  });

  await step(plannedSteps[7], async () => {
    const id = 'planning-late-change';
    await task(id, [items()[0]]);
    const held = gate();
    deliveryHold = held;
    await startItem(id, 'interface');
    await held.received;
    const current = await parse(contractPath(id));
    current.workItems[0].outcome = 'A newer explicitly saved interface requirement.';
    await json(contractPath(id), current);
    const goalCount = goals().length;
    held.release();
    const failed = await until(async () => {
      const response = await api('/tasks/' + id + '/api/deliveries/' + held.body.id);
      return response.status === 200 && response.body.state === 'failed' ? response.body : null;
    });
    assert.equal(failed.id, held.body.id);
    assert.equal(goals().length, goalCount);
    assert.equal(
      (await parse(contractPath(id))).workItems[0].outcome,
      current.workItems[0].outcome,
    );
    assert.equal((await parse(contractPath(id))).deliveryAuthorization, undefined);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(
      deliveries().filter((entry) => entry.path === '/tasks/' + id + '/api/deliveries').length,
      1,
    );
    evidence.push({
      type: 'changed-declaration-refused',
      taskId: id,
      deliveryId: failed.id,
      state: failed.state,
      issue: failed.issue,
    });
  });

  assert.deepEqual(
    steps.map((step) => step.name),
    plannedSteps,
    'Every planned acceptance scenario must run exactly once in order',
  );
  assert.ok(
    steps.every((step) => step.passed),
    'Every planned acceptance scenario must pass',
  );
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpectedRequests, []);
  assert.deepEqual(routeFailures, []);
  assert.deepEqual(ordinaryTurns, []);
  assert.deepEqual(await inputHashes(), before);
} catch (error) {
  failure = error;
} finally {
  for (const held of pendingHolds) {
    held.cancelled = true;
    held.release();
  }
  pendingHolds.clear();
  await ownCleanup('browser-context', async () => {
    if (context) await context.close();
  });
  await ownCleanup('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  const serverClosed = await ownCleanup('review-server', async () => {
    if (review) await review.stop();
  });
  const nativeClosed = await ownCleanup('synthetic-native-server', async () => {
    if (closeNative) await closeNative();
  });
  if (serverClosed && nativeClosed && root)
    await ownCleanup('workspace-directory', () => rm(root, { recursive: true, force: true }));
  const unchanged = await inputHashes()
    .then((after) => canonical(after) === canonical(before))
    .catch(() => false);
  if (!unchanged) cleanupErrors.push(new Error('Installed package changed during this journey'));
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        scope:
          'Real isolated product HTTP, browser, archives and native WebSocket protocol; synthetic proposal/output only; no model or business acceptance',
        startedAt,
        finishedAt: new Date().toISOString(),
        packageRoot,
        packageInputs: before,
        packageUnchanged: unchanged,
        passed: !failure && !cleanupErrors.length,
        plannedSteps,
        failure: failure ? String(failure.stack || failure.message || failure) : null,
        fixturePaths,
        steps,
        cleanup,
        requests,
        evidence,
        nativeCalls: native?.calls ?? [],
        pageErrors,
        routeFailures,
        unexpectedRequests,
        ordinaryTurns,
        realModelsStarted: false,
        syntheticGoalStarts: goals().length,
      },
      null,
      2,
    ) + '\n',
  );
}
if (failure || cleanupErrors.length)
  throw new AggregateError(
    [...(failure ? [failure] : []), ...cleanupErrors],
    'Planning journey or owned cleanup failed; inspect retained evidence.',
  );
