// Installed-package acceptance-editor journeys over an isolated real loopback service.
// All plan/scenario persistence is real. Faults affect transport, browser storage,
// or exact own-fixture filesystem boundaries; successful persistence is never fabricated.
// No model, native host, check command, external request or real workspace is allowed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, contract, json } from './helpers.mjs';
import { startReview } from '../dist/review.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-acceptance-browser');
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
await mkdir(artifacts, { recursive: true });
const names = [
  'editing preserves existing condition identities, claims and scenario links while linked removal is blocked',
  'removing an unlinked condition and adding another keeps stable unique identities across a restored draft',
  'removing a scenario then adding one keeps the remaining scenario identity and creates a unique new identity',
  'a lost successful save response is recovered by its original receipt after reload without another write',
  'a request interrupted before arrival can explicitly resume the same exact request after an absent read',
  'browser storage failure retains the input and sends no save until storage is restored',
  'closing a dialog during its actual preview sends no save and retains the draft for reopening',
  'a second old editor cannot overwrite another page pending request and narrow recovery actions stay visible',
  'an archive-before-contract interruption can be explicitly closed and the retained input edited and saved after reloading',
  'a committed contract with a missing final receipt is recovered by exact read after reloading with no repeated save',
];
const taskIds = [
  'identity',
  'append',
  'scenarios',
  'lost',
  'absent',
  'storage',
  'cancel',
  'tabs',
  'seal',
  'receipt',
];
const steps = [];
const writes = [];
const inspections = [];
const responses = [];
const responseReads = new Set();
const faults = [];
const routeErrors = [];
const forbiddenWrites = [];
const externalRequests = [];
const pageErrors = [];
const cleanup = { browserClosed: false, serverStopped: false, fixtureRemoved: false, errors: [] };
const evidence = {};
const contexts = [];
const releases = [];
let root,
  review,
  browser,
  token = '',
  activePage,
  failure;
let mode = null;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const clean = (value) =>
  String(value ?? '')
    .split(token || '\u0000')
    .join('[synthetic credential omitted]');
const deferred = () => {
  let resolvePromise;
  const promise = new Promise((done) => {
    resolvePromise = done;
  });
  return { promise, resolve: resolvePromise };
};
async function until(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (routeErrors.length) throw new Error(JSON.stringify(routeErrors));
    const result = await read();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Timed out while ' + label);
}
async function bounded(promise, label, timeout = 15000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out while ' + label)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const contractPath = (id) => join(root, 'clinx/tasks', id, 'contract.json');
const readTask = async (id) => JSON.parse(await readFile(contractPath(id), 'utf8'));
async function revisions(id) {
  try {
    return (await readdir(join(root, 'clinx/tasks', id, 'revisions'))).filter((name) =>
      name.endsWith('.json'),
    );
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
const committedRequests = (id) =>
  writes.filter((item) => item.taskId === id && item.kind === 'save');
const originalFs = { link: fs.link, rename: fs.rename };
function restorePersistenceFault() {
  fs.link = originalFs.link;
  fs.rename = originalFs.rename;
  syncBuiltinESMExports();
}
function injectPersistenceFailure(taskId, boundary) {
  const fault = { taskId, boundary, fired: false };
  const originalRequest = () => committedRequests(taskId).at(-1)?.body;
  fs.rename = async (from, to) => {
    if (
      boundary === 'archive-before-contract' &&
      !fault.fired &&
      String(to) === contractPath(taskId)
    ) {
      const input = originalRequest();
      assert.ok(input?.requestId && input?.submission);
      const archive = JSON.parse(
        await readFile(
          join(root, 'clinx/tasks', taskId, 'revisions', input.submission + '.json'),
          'utf8',
        ),
      );
      assert.deepEqual(archive.completionPlanSave.payload.input, input);
      fault.fired = true;
      faults.push({
        taskId,
        kind: 'Own fixture EIO after exact archive publication and before contract rename',
        requestId: input.requestId,
      });
      throw Object.assign(new Error('Synthetic interrupted completion-standard replacement'), {
        code: 'EIO',
      });
    }
    return originalFs.rename(from, to);
  };
  fs.link = async (from, to) => {
    const input = originalRequest();
    if (
      boundary === 'final-receipt' &&
      !fault.fired &&
      input?.requestId &&
      String(to) === join(root, 'clinx/tasks', taskId, 'plan-saves', input.requestId + '.json')
    ) {
      assert.equal((await readTask(taskId)).completionPlanSave?.revision, input.submission);
      fault.fired = true;
      faults.push({
        taskId,
        kind: 'Own fixture EIO publishing final receipt after the exact contract commit',
        requestId: input.requestId,
      });
      throw Object.assign(new Error('Synthetic final completion-standard receipt failure'), {
        code: 'EIO',
      });
    }
    return originalFs.link(from, to);
  };
  syncBuiltinESMExports();
  return fault;
}
async function stored(page, id) {
  return page.evaluate((suffix) => {
    const keys = Object.keys(localStorage).filter(
      (key) => key.startsWith('clinx-product:') && key.endsWith(suffix),
    );
    if (keys.length > 1)
      throw new Error('Multiple editor draft partitions in the synthetic context');
    return keys.length ? JSON.parse(localStorage.getItem(keys[0])) : null;
  }, ':completion-standards:' + id);
}
async function snapshot() {
  const paths = [
    'dist/review.js',
    'dist/review-plan.js',
    'dist/task.js',
    'dist/files.js',
    'dist/schema.js',
    'dist/product/acceptance.js',
    'dist/product/scenario-editor.js',
    'dist/product/ui.js',
  ];
  return Object.fromEntries(
    await Promise.all(
      paths.map(async (path) => [path, hash(await readFile(join(packageRoot, path)))]),
    ),
  );
}
let inputsBefore, inputsAfter;

async function routeHandler(route) {
  const request = route.request(),
    url = new URL(request.url()),
    method = request.method();
  const taskId = url.pathname.match(/^\/tasks\/([^/]+)\/api\//)?.[1] || null;
  let held;
  try {
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) {
      externalRequests.push({ method, path: url.origin + url.pathname });
      return route.abort('blockedbyclient');
    }
    if (
      method === 'GET' &&
      /^\/tasks\/[^/]+\/api\/plan\/saves\/[a-f0-9-]{36}$/.test(url.pathname)
    ) {
      const response = await route.fetch();
      const data = await response.json();
      inspections.push({
        taskId,
        path: url.pathname,
        status: response.status(),
        state: data?.state,
        canSeal: data?.canSeal === true,
        requestId: data?.record?.input?.requestId ?? null,
      });
      return route.fulfill({ response });
    }
    const preview =
      method === 'POST' && /^\/tasks\/[^/]+\/api\/(?:plan|scenarios)\/preview$/.test(url.pathname);
    const planSave =
      (method === 'POST' && /\/api\/plan\/saves$/.test(url.pathname)) ||
      (method === 'PATCH' && /\/api\/plan$/.test(url.pathname));
    const scenarioSave = method === 'PATCH' && /\/api\/scenarios$/.test(url.pathname);
    const planSeal = method === 'POST' && /\/api\/plan\/saves\/seal$/.test(url.pathname);
    if (preview || planSave || scenarioSave || planSeal) {
      const body = request.postDataJSON();
      writes.push({
        taskId,
        method,
        path: url.pathname,
        kind: planSave ? 'save' : scenarioSave ? 'scenario-save' : planSeal ? 'seal' : 'preview',
        body,
      });
      if (
        mode &&
        mode.taskId === taskId &&
        !mode.fired &&
        (mode.preview ? preview : planSave) &&
        (!mode.page || mode.page === request.frame().page())
      ) {
        held = mode;
        held.fired = true;
        if (held.kind === 'before') {
          faults.push({
            taskId,
            kind: 'transport interrupted before real backend',
            method,
            path: url.pathname,
          });
          return route.abort('failed');
        }
        const response = await route.fetch();
        const data = await response.json();
        held.observed = {
          status: response.status(),
          state: data?.state ?? null,
          requestId: data?.record?.input?.requestId ?? null,
        };
        if (held.kind === 'after') {
          faults.push({
            taskId,
            kind: 'response lost after actual backend response',
            method,
            path: url.pathname,
            ...held.observed,
          });
          return route.abort('failed');
        }
        held.arrived.resolve();
        await held.release.promise;
        return route.fulfill({ response });
      }
      return route.continue();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      forbiddenWrites.push({ method, path: url.pathname });
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"Synthetic fixture prohibits native execution, checks and unrelated writes"}',
      });
    }
    return route.continue();
  } catch (error) {
    routeErrors.push({ method, path: url.pathname, error: clean(error.message) });
    held?.arrived?.resolve();
    await route.abort('failed').catch(() => {});
  } finally {
    held?.settled?.resolve();
  }
}
async function newContext(viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, locale: 'zh-CN', serviceWorkers: 'block' });
  contexts.push(context);
  await context.route('**/*', routeHandler);
  context.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.origin !== review.origin ||
      !/^\/(?:tasks\/[^/]+\/api|api\/product\/work\/[^/]+)\/(?:plan|scenarios)(?:\/|$)/.test(
        url.pathname,
      )
    )
      return;
    const item = {
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
    };
    responses.push(item);
    const reading = response
      .json()
      .then((data) => {
        if (data?.error) item.issue = clean(data.error.message || data.error);
        if (typeof data?.state === 'string') item.state = data.state;
      })
      .catch((error) => {
        item.bodyReadError = clean(error.message);
      });
    responseReads.add(reading);
    void reading.finally(() => responseReads.delete(reading));
  });
  context.on('page', (page) => {
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => pageErrors.push(clean(error.message)));
  });
  return context;
}
async function openPlan(page) {
  const panel = page.locator('section[aria-label="计划与验收"] > details');
  await panel.locator(':scope > summary').waitFor();
  if (!(await panel.evaluate((element) => element.open)))
    await panel.locator(':scope > summary').click();
  await page.getByRole('button', { name: '调整完成标准', exact: true }).waitFor();
}
async function openPage(context, id) {
  const page = await context.newPage();
  activePage = page;
  await page.goto(
    review.origin + '/app/work/' + id + '?view=requirement#token=' + encodeURIComponent(token),
    { waitUntil: 'domcontentloaded' },
  );
  await openPlan(page);
  return page;
}
async function editor(page) {
  await openPlan(page);
  await page.getByRole('button', { name: '调整完成标准', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '修改完成标准', exact: true });
  await dialog.waitFor();
  await until(async () => {
    if (await dialog.getByRole('button', { name: '核对这次保存', exact: true }).count())
      return true;
    const save = dialog.getByRole('button', { name: '保存完成标准', exact: true });
    return (await save.count()) > 0 && (await save.isEnabled());
  }, 'opening editable or pending completion standards');
  return dialog;
}
async function closeEditor(dialog) {
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}
async function saved(dialog) {
  await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}
async function footerVisible(page, dialog) {
  const result = await dialog.evaluate((element) => {
    const footer = element.querySelector('.dialog-footer').getBoundingClientRect();
    const note = element.querySelector('.dialog-footer [role="status"]').getBoundingClientRect();
    const button = [...element.querySelectorAll('.dialog-footer button')]
      .find((item) => item.textContent === '核对这次保存')
      .getBoundingClientRect();
    const inside = (rect) =>
      rect.left >= 0 &&
      rect.top >= 0 &&
      rect.right <= innerWidth + 1 &&
      rect.bottom <= innerHeight + 1;
    return {
      viewport: innerWidth,
      footerVisible: inside(footer),
      noteVisible: inside(note),
      checkVisible: inside(button),
      noOverflow:
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        document.body.scrollWidth <= innerWidth + 1,
    };
  });
  assert.equal(result.viewport, 390);
  assert.ok(
    result.footerVisible && result.noteVisible && result.checkVisible && result.noOverflow,
    'Pending explanation and action must fit the actual narrow viewport: ' + JSON.stringify(result),
  );
  return result;
}
async function journey(index, action) {
  const start = Date.now();
  try {
    await action();
    assert.deepEqual(forbiddenWrites, []);
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(routeErrors, []);
    assert.deepEqual(pageErrors, []);
    steps.push({
      index: index + 1,
      name: names[index],
      passed: true,
      elapsedMs: Date.now() - start,
    });
    console.log('PASS ' + (index + 1) + ' ' + names[index]);
  } catch (error) {
    const detail = {
      index: index + 1,
      name: names[index],
      passed: false,
      elapsedMs: Date.now() - start,
      error: clean(error.message),
    };
    if (activePage && !activePage.isClosed()) {
      detail.visibleText = clean(
        await activePage
          .locator('body')
          .innerText()
          .catch(() => ''),
      ).slice(-20000);
      await activePage
        .screenshot({ path: join(artifacts, 'failure-' + (index + 1) + '.png'), fullPage: false })
        .catch(() => {});
    }
    steps.push(detail);
    throw error;
  }
}
const scenario = (id, title, obligations) => ({
  id,
  title,
  surfaces: ['web'],
  entry: '合成退款工作台',
  preconditions: [],
  steps: ['打开退款单'],
  expected: ['退款与优惠券状态一致'],
  recovery: '保留观察结果并核对订单',
  obligations,
});
try {
  inputsBefore = await snapshot();
  root = await realpath(await fixture());
  await writeFile(
    join(artifacts, 'fixture-paths.json'),
    JSON.stringify({ workspace: await realpath(root) }, null, 2) + '\n',
    { mode: 0o600 },
  );
  for (const id of taskIds) {
    await json(contractPath(id), {
      ...contract(),
      id,
      title: '优惠券完成标准隔离场景 ' + id,
      claims: ['local', 'business'],
      defaultClaim: 'local',
      obligations: [
        {
          id: 'billing-proof',
          description: '退款金额与账单一致',
          claims: ['local', 'business'],
          checks: ['unit'],
        },
        {
          id: 'refund-proof',
          description: '优惠券返还符合业务规则',
          claims: ['business'],
          external: '运营在合成订单中核对',
        },
      ],
      scenarios:
        id === 'identity'
          ? [scenario('refund-flow', '退款后返券场景', ['billing-proof'])]
          : id === 'scenarios'
            ? [
                scenario('main', '旧场景一', ['billing-proof']),
                scenario('s2', '保留场景二', ['refund-proof']),
              ]
            : undefined,
    });
  }
  review = await startReview(root, undefined, { allowTaskWrites: true });
  token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token') || '';
  assert.ok(token, 'Isolated review did not provide its own session');
  browser = await chromium.launch({
    headless: true,
    ...(process.argv[4] || process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.argv[4] || process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });

  await journey(0, async () => {
    const context = await newContext(),
      page = await openPage(context, 'identity');
    let dialog = await editor(page);
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('退款金额与账单、对账单一致');
    await saved(dialog);
    const value = await readTask('identity');
    evidence.identity = {
      ids: value.obligations.map((item) => item.id),
      claims: value.obligations.map((item) => item.claims),
      scenarioLinks: value.scenarios.map((item) => item.obligations),
    };
    assert.deepEqual(
      value.obligations.map((item) => item.id),
      ['billing-proof', 'refund-proof'],
    );
    assert.deepEqual(
      value.obligations.map((item) => item.claims),
      [['local', 'business'], ['business']],
    );
    assert.deepEqual(value.scenarios[0].obligations, ['billing-proof']);
    assert.equal(value.obligations[0].description, '退款金额与账单、对账单一致');
    dialog = await editor(page);
    const linked = dialog.locator('.acceptance-row').first();
    assert.equal(
      await linked.getByRole('button', { name: '移除', exact: true }).isDisabled(),
      true,
    );
    assert.match(await linked.innerText(), /退款后返券场景.*先调整/s);
    await page.screenshot({
      path: join(artifacts, 'completion-standard-identity.png'),
      fullPage: false,
    });
    await closeEditor(dialog);
    assert.equal((await revisions('identity')).length, 1);
    assert.equal(committedRequests('identity').length, 1);
  });
  await journey(1, async () => {
    const context = await newContext(),
      page = await openPage(context, 'append');
    let dialog = await editor(page);
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByRole('button', { name: '移除', exact: true })
      .click();
    await saved(dialog);
    const remaining = await readTask('append');
    assert.deepEqual(remaining.claims, ['business']);
    assert.equal(remaining.defaultClaim, 'business');
    assert.deepEqual(
      remaining.obligations.map((item) => item.id),
      ['refund-proof'],
    );
    assert.deepEqual(remaining.obligations[0].claims, ['business']);
    dialog = await editor(page);
    await dialog.getByRole('button', { name: '再加一条', exact: true }).click();
    const rows = dialog.locator('.acceptance-row');
    await rows.nth(1).getByLabel('要达成的结果', { exact: true }).fill('撤销退款后不会重复返券');
    const ids = await rows.evaluateAll((items) => items.map((item) => item.dataset.conditionId));
    assert.equal(ids[0], 'refund-proof');
    assert.notEqual(ids[1], 'billing-proof');
    assert.ok(ids[1] && new Set(ids).size === 2);
    await until(
      async () =>
        (await stored(page, 'append'))?.rows?.[1]?.description === '撤销退款后不会重复返券',
      'persisting the new condition draft',
    );
    await closeEditor(dialog);
    dialog = await editor(page);
    assert.deepEqual(
      await dialog
        .locator('.acceptance-row')
        .evaluateAll((items) => items.map((item) => item.dataset.conditionId)),
      ids,
    );
    assert.equal(
      await dialog
        .locator('.acceptance-row')
        .nth(1)
        .getByLabel('要达成的结果', { exact: true })
        .inputValue(),
      '撤销退款后不会重复返券',
    );
    await saved(dialog);
    const value = await readTask('append');
    assert.deepEqual(
      value.obligations.map((item) => item.id),
      ids,
    );
    assert.deepEqual(value.obligations[0].claims, ['business']);
    assert.deepEqual(value.obligations[1].claims, ['business']);
    assert.deepEqual(value.claims, ['business']);
    assert.equal(value.defaultClaim, 'business');
    assert.equal((await revisions('append')).length, 2);
    assert.equal(await stored(page, 'append'), null);
    evidence.append = { ids, revisions: (await revisions('append')).length };
  });
  await journey(2, async () => {
    const context = await newContext(),
      page = await openPage(context, 'scenarios');
    await page.getByRole('button', { name: '修改验证路径', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '修改验收场景', exact: true });
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByRole('button', { name: '移除', exact: true })
      .click();
    await dialog.getByRole('button', { name: '再加一个场景', exact: true }).click();
    const row = dialog.locator('.acceptance-row').nth(1);
    await row.getByLabel('场景名称', { exact: true }).fill('部分退款不会重复返券');
    await row.getByLabel('从哪里开始', { exact: true }).fill('合成部分退款页面');
    await row
      .getByLabel('操作步骤（每行一步）', { exact: true })
      .fill('提交部分退款\n再次查看返券状态');
    await row.getByLabel('应看到什么（每行一条）', { exact: true }).fill('同一优惠券只返还一次');
    await row
      .getByLabel('出问题时怎么处理（必填）', { exact: true })
      .fill('保留退款单并核对返券记录');
    await row.getByLabel('优惠券返还符合业务规则', { exact: true }).check();
    await dialog.getByRole('button', { name: '保存场景', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const value = await readTask('scenarios');
    assert.equal(value.scenarios[0].id, 's2');
    assert.notEqual(value.scenarios[1].id, 's2');
    assert.notEqual(value.scenarios[1].id, 'main');
    assert.equal(new Set(value.scenarios.map((item) => item.id)).size, 2);
    assert.deepEqual(value.scenarios[0], scenario('s2', '保留场景二', ['refund-proof']));
    assert.deepEqual(value.scenarios[1].obligations, ['refund-proof']);
    evidence.scenarios = {
      ids: value.scenarios.map((item) => item.id),
      revisions: (await revisions('scenarios')).length,
    };
  });
  await journey(3, async () => {
    const context = await newContext(),
      page = await openPage(context, 'lost');
    let dialog = await editor(page);
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('丢失响应仍准确保存返券标准');
    mode = { taskId: 'lost', kind: 'after' };
    await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
    await dialog.getByRole('button', { name: '核对这次保存', exact: true }).waitFor();
    const pending = (await stored(page, 'lost')).pending;
    assert.ok(pending.requestId);
    await until(
      async () =>
        (await readTask('lost')).obligations[0].description === '丢失响应仍准确保存返券标准',
      'confirming the actual committed contract',
    );
    assert.equal((await revisions('lost')).length, 1);
    assert.equal(committedRequests('lost').length, 1);
    await closeEditor(dialog);
    await page.reload({ waitUntil: 'domcontentloaded' });
    dialog = await editor(page);
    assert.deepEqual((await stored(page, 'lost')).pending, pending);
    await dialog.getByRole('button', { name: '核对这次保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(committedRequests('lost').length, 1);
    assert.equal((await revisions('lost')).length, 1);
    assert.equal(await stored(page, 'lost'), null);
    assert.ok(
      inspections.some(
        (item) =>
          item.taskId === 'lost' && item.state === 'saved' && item.requestId === pending.requestId,
      ),
    );
    evidence.lost = {
      requestId: pending.requestId,
      saveHttp: 1,
      revisions: 1,
      recoveredByRead: true,
    };
    mode = null;
  });
  await journey(4, async () => {
    const context = await newContext(),
      page = await openPage(context, 'absent');
    const dialog = await editor(page);
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('未到达服务的同一次返券标准保存');
    const before = await readFile(contractPath('absent'));
    mode = { taskId: 'absent', kind: 'before' };
    await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
    await dialog.getByRole('button', { name: '核对这次保存', exact: true }).waitFor();
    const original = (await stored(page, 'absent')).pending;
    assert.deepEqual(await readFile(contractPath('absent')), before);
    assert.equal((await revisions('absent')).length, 0);
    await dialog.getByRole('button', { name: '核对这次保存', exact: true }).click();
    await dialog.getByRole('button', { name: '恢复这次保存', exact: true }).waitFor();
    assert.deepEqual((await stored(page, 'absent')).pending, original);
    assert.ok(inspections.some((item) => item.taskId === 'absent' && item.state === 'absent'));
    mode = null;
    await dialog.getByRole('button', { name: '恢复这次保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(committedRequests('absent').length, 2);
    assert.deepEqual(
      committedRequests('absent').map((item) => item.body),
      [original, original],
    );
    assert.equal((await revisions('absent')).length, 1);
    assert.equal(
      (await readTask('absent')).obligations[0].description,
      '未到达服务的同一次返券标准保存',
    );
    evidence.absent = {
      requestId: original.requestId,
      attempts: 2,
      actualRevisions: 1,
      sameOriginalBody: true,
    };
  });
  await journey(5, async () => {
    const context = await newContext(),
      page = await openPage(context, 'storage');
    const dialog = await editor(page);
    await page.evaluate(() => {
      window.__acceptanceSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (String(key).includes(':completion-standards:'))
          throw new DOMException('Synthetic quota denial', 'QuotaExceededError');
        return window.__acceptanceSetItem.call(this, key, value);
      };
    });
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('存储恢复后保留这条业务输入');
    await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
    await until(
      async () =>
        /存储|草稿/.test(await dialog.locator('[role="status"]').innerText()) &&
        (await dialog.getByRole('button', { name: '保存完成标准', exact: true }).isEnabled()),
      'observing storage refusal before save',
    );
    assert.equal(committedRequests('storage').length, 0);
    assert.equal((await revisions('storage')).length, 0);
    assert.equal(
      await dialog
        .locator('.acceptance-row')
        .first()
        .getByLabel('要达成的结果', { exact: true })
        .inputValue(),
      '存储恢复后保留这条业务输入',
    );
    await page.evaluate(() => {
      Storage.prototype.setItem = window.__acceptanceSetItem;
      delete window.__acceptanceSetItem;
    });
    await saved(dialog);
    assert.equal(committedRequests('storage').length, 1);
    assert.equal(
      (await readTask('storage')).obligations[0].description,
      '存储恢复后保留这条业务输入',
    );
    evidence.storage = { requestsDuringDenial: 0, savedAfterRecovery: true };
  });
  await journey(6, async () => {
    const context = await newContext(),
      page = await openPage(context, 'cancel');
    let dialog = await editor(page);
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('关闭预览后稍后继续的标准');
    const held = {
      taskId: 'cancel',
      kind: 'hold',
      preview: true,
      arrived: deferred(),
      release: deferred(),
      settled: deferred(),
    };
    releases.push(held.release);
    mode = held;
    const before = await readFile(contractPath('cancel'));
    await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
    await bounded(held.arrived.promise, 'holding the actual plan preview');
    assert.equal(held.observed.status, 200);
    await closeEditor(dialog);
    held.release.resolve();
    await bounded(held.settled.promise, 'releasing the closed preview');
    assert.equal(committedRequests('cancel').length, 0);
    assert.deepEqual(await readFile(contractPath('cancel')), before);
    assert.equal((await stored(page, 'cancel')).rows[0].description, '关闭预览后稍后继续的标准');
    assert.equal((await stored(page, 'cancel')).pending, undefined);
    mode = null;
    dialog = await editor(page);
    assert.equal(
      await dialog
        .locator('.acceptance-row')
        .first()
        .getByLabel('要达成的结果', { exact: true })
        .inputValue(),
      '关闭预览后稍后继续的标准',
    );
    await closeEditor(dialog);
    evidence.cancel = { previewStatus: 200, saveHttp: 0, draftRestored: true };
  });
  await journey(7, async () => {
    const context = await newContext({ width: 390, height: 844 });
    const first = await openPage(context, 'tabs'),
      second = await openPage(context, 'tabs');
    let a = await editor(first),
      b = await editor(second);
    activePage = first;
    await a
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('第一页待核对的精确标准');
    await until(
      async () =>
        (await stored(first, 'tabs'))?.rows?.[0]?.description === '第一页待核对的精确标准',
      'persisting the first page draft',
    );
    const held = {
      taskId: 'tabs',
      page: first,
      kind: 'hold',
      arrived: deferred(),
      release: deferred(),
      settled: deferred(),
    };
    releases.push(held.release);
    mode = held;
    await a.getByRole('button', { name: '保存完成标准', exact: true }).click();
    await bounded(held.arrived.promise, 'holding the first page saved response');
    assert.equal(held.observed.status, 200);
    const pending = (await stored(first, 'tabs')).pending;
    await b
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill('第二页旧草稿不能覆盖原请求');
    await until(
      async () => /另一页/.test(await b.locator('[role="status"]').innerText()),
      'rejecting stale cross-page draft persistence',
    );
    assert.deepEqual((await stored(second, 'tabs')).pending, pending);
    assert.equal(
      await b.getByRole('button', { name: '保存完成标准', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await b
        .locator('.acceptance-row')
        .first()
        .getByLabel('要达成的结果', { exact: true })
        .inputValue(),
      '第二页旧草稿不能覆盖原请求',
    );
    await closeEditor(a);
    held.release.resolve();
    await bounded(held.settled.promise, 'releasing the closed saved response');
    mode = null;
    a = await editor(first);
    await until(
      async () => await a.getByRole('button', { name: '核对这次保存', exact: true }).isEnabled(),
      'restoring the exact pending request',
    );
    evidence.narrow = await footerVisible(first, a);
    await first.screenshot({
      path: join(artifacts, 'completion-standard-pending-narrow.png'),
      fullPage: false,
    });
    assert.deepEqual((await stored(first, 'tabs')).pending, pending);
    await a.getByRole('button', { name: '核对这次保存', exact: true }).click();
    await a.waitFor({ state: 'hidden' });
    assert.equal(committedRequests('tabs').length, 1);
    assert.equal((await revisions('tabs')).length, 1);
    assert.equal((await readTask('tabs')).obligations[0].description, '第一页待核对的精确标准');
    await closeEditor(b);
    evidence.tabs = {
      requestId: pending.requestId,
      staleDraftRefused: true,
      saveHttp: 1,
      revisionCount: 1,
    };
  });

  await journey(8, async () => {
    const context = await newContext(),
      page = await openPage(context, 'seal');
    let dialog = await editor(page);
    const description = '中断后保留返券标准，重新核对再保存';
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill(description);
    const before = await readFile(contractPath('seal'));
    const fault = injectPersistenceFailure('seal', 'archive-before-contract');
    try {
      await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
      await until(
        async () =>
          fault.fired &&
          (await dialog.getByRole('button', { name: '核对这次保存', exact: true }).isEnabled()),
        'observing the actual archive-before-contract interruption',
      );
    } finally {
      restorePersistenceFault();
    }
    const original = (await stored(page, 'seal')).pending;
    assert.ok(original.requestId && original.submission);
    assert.equal(committedRequests('seal').length, 1);
    assert.deepEqual(await readFile(contractPath('seal')), before);
    const archivePath = join(root, 'clinx/tasks/seal/revisions', original.submission + '.json');
    const archive = await readFile(archivePath);
    assert.deepEqual(JSON.parse(archive).completionPlanSave.payload.input, original);
    await closeEditor(dialog);
    await page.reload({ waitUntil: 'domcontentloaded' });
    dialog = await editor(page);
    assert.deepEqual((await stored(page, 'seal')).pending, original);
    await dialog.getByRole('button', { name: '核对这次保存', exact: true }).click();
    const closeOriginal = dialog.getByRole('button', {
      name: '结束未提交保存，继续编辑',
      exact: true,
    });
    await closeOriginal.waitFor();
    assert.ok(
      inspections.some(
        (item) => item.taskId === 'seal' && item.state === 'pending' && item.canSeal === true,
      ),
    );
    assert.equal(
      await dialog.getByRole('button', { name: '恢复这次保存', exact: true }).count(),
      0,
    );
    await page.screenshot({
      path: join(artifacts, 'completion-standard-uncommitted-recovery.png'),
      fullPage: false,
    });
    await closeOriginal.click();
    await until(
      async () =>
        (await stored(page, 'seal'))?.pending === undefined &&
        (await stored(page, 'seal'))?.needsRefresh === true,
      'retaining the input after exact explicit sealing',
    );
    assert.equal(
      await dialog
        .locator('.acceptance-row')
        .first()
        .getByLabel('要达成的结果', { exact: true })
        .inputValue(),
      description,
    );
    assert.equal(
      await dialog.getByRole('button', { name: '保存完成标准', exact: true }).isDisabled(),
      true,
    );
    const seals = writes.filter((item) => item.taskId === 'seal' && item.kind === 'seal');
    assert.equal(seals.length, 1);
    assert.deepEqual(seals[0].body, original);
    const outcomePath = join(root, 'clinx/tasks/seal/plan-saves', original.requestId + '.json');
    const outcome = JSON.parse(await readFile(outcomePath, 'utf8'));
    assert.equal(outcome.state, 'rejected');
    assert.deepEqual(outcome.input, original);
    assert.deepEqual(await readFile(contractPath('seal')), before);
    assert.deepEqual(await readFile(archivePath), archive);
    await dialog.getByRole('button', { name: '读取最新版本并保留输入', exact: true }).click();
    await until(
      async () =>
        await dialog.getByRole('button', { name: '保存完成标准', exact: true }).isEnabled(),
      'enabling an explicit new save after current basis is read',
    );
    assert.equal(
      committedRequests('seal').length,
      1,
      'Reading the latest basis must not save automatically',
    );
    assert.equal(
      await dialog
        .locator('.acceptance-row')
        .first()
        .getByLabel('要达成的结果', { exact: true })
        .inputValue(),
      description,
    );
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill(description + '，并补充运营确认');
    await saved(dialog);
    const requests = committedRequests('seal');
    assert.equal(requests.length, 2);
    assert.notEqual(requests[1].body.requestId, original.requestId);
    assert.notEqual(requests[1].body.submission, original.submission);
    assert.equal((await readTask('seal')).completionPlanSave.revision, requests[1].body.submission);
    assert.equal(
      (await readTask('seal')).obligations[0].description,
      description + '，并补充运营确认',
    );
    assert.deepEqual((await readTask('seal')).obligations[0].claims, ['local', 'business']);
    assert.equal((await revisions('seal')).length, 2);
    assert.deepEqual(await readFile(archivePath), archive);
    assert.deepEqual(JSON.parse(await readFile(outcomePath, 'utf8')), outcome);
    assert.equal(await stored(page, 'seal'), null);
    evidence.seal = {
      originalRequestId: original.requestId,
      newRequestId: requests[1].body.requestId,
      originalArchivePreserved: true,
      retainedInputEditedAndSaved: true,
      automaticSaves: 0,
      sealedRequests: 1,
      revisions: 2,
      committedRevisions: 1,
      handledFault:
        'EIO before contract rename; no forced process termination or stale lock removal',
    };
  });
  await journey(9, async () => {
    const context = await newContext(),
      page = await openPage(context, 'receipt');
    let dialog = await editor(page);
    const description = '正式合同已保存，回执中断后只核对原版本';
    await dialog
      .locator('.acceptance-row')
      .first()
      .getByLabel('要达成的结果', { exact: true })
      .fill(description);
    const fault = injectPersistenceFailure('receipt', 'final-receipt');
    try {
      await dialog.getByRole('button', { name: '保存完成标准', exact: true }).click();
      await until(
        async () =>
          fault.fired &&
          (await dialog.getByRole('button', { name: '核对这次保存', exact: true }).isEnabled()),
        'observing the actual committed contract with missing final receipt',
      );
    } finally {
      restorePersistenceFault();
    }
    const original = (await stored(page, 'receipt')).pending;
    const finalPath = join(root, 'clinx/tasks/receipt/plan-saves', original.requestId + '.json');
    await assert.rejects(fs.lstat(finalPath), { code: 'ENOENT' });
    assert.equal((await readTask('receipt')).completionPlanSave.revision, original.submission);
    assert.equal((await readTask('receipt')).obligations[0].description, description);
    assert.equal(committedRequests('receipt').length, 1);
    assert.equal((await revisions('receipt')).length, 1);
    await closeEditor(dialog);
    await page.reload({ waitUntil: 'domcontentloaded' });
    dialog = await editor(page);
    assert.deepEqual((await stored(page, 'receipt')).pending, original);
    await dialog.getByRole('button', { name: '核对这次保存', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(committedRequests('receipt').length, 1);
    assert.equal((await revisions('receipt')).length, 1);
    assert.equal(await stored(page, 'receipt'), null);
    await assert.rejects(fs.lstat(finalPath), { code: 'ENOENT' });
    assert.ok(
      inspections.some(
        (item) =>
          item.taskId === 'receipt' &&
          item.state === 'saved' &&
          item.requestId === original.requestId,
      ),
    );
    evidence.receipt = {
      requestId: original.requestId,
      revision: original.submission,
      actualContractCommitted: true,
      finalReceiptAbsent: true,
      recoveredByExactRead: true,
      saveHttp: 1,
      revisions: 1,
      replayed: false,
    };
  });

  const metadata = await readdir(join(root, '.clinx'));
  for (const name of ['runs', 'host-turns', 'host-goals'])
    assert.ok(!metadata.includes(name), 'Unexpected execution state: ' + name);
  inputsAfter = await snapshot();
  assert.deepEqual(
    inputsAfter,
    inputsBefore,
    'Installed package changed during the isolated journeys',
  );
} catch (error) {
  failure = clean(error.message);
  process.exitCode = 1;
} finally {
  restorePersistenceFault();
  for (const item of releases) item.resolve();
  for (const [name, action] of [
    [
      'browserClosed',
      async () => {
        if (browser) await browser.close();
      },
    ],
    [
      'serverStopped',
      async () => {
        if (review) await review.stop();
      },
    ],
  ]) {
    try {
      await action();
      cleanup[name] = true;
    } catch (error) {
      cleanup.errors.push({ name, error: clean(error.message) });
      process.exitCode = 1;
    }
  }
  if (cleanup.browserClosed && cleanup.serverStopped) {
    try {
      if (root) await rm(root, { recursive: true, force: true });
      cleanup.fixtureRemoved = true;
    } catch (error) {
      cleanup.errors.push({ name: 'fixtureRemoved', error: clean(error.message) });
      process.exitCode = 1;
    }
  }
  try {
    inputsAfter = await snapshot();
    assert.deepEqual(inputsAfter, inputsBefore);
  } catch (error) {
    failure ||= clean(error.message);
    process.exitCode = 1;
  }
  await bounded(Promise.all([...responseReads]), 'finishing observed responses', 5000).catch(
    (error) => {
      failure ||= clean(error.message);
      process.exitCode = 1;
    },
  );
  const report = {
    generatedAt: new Date().toISOString(),
    passed:
      !failure &&
      steps.length === names.length &&
      steps.every((item) => item.passed) &&
      cleanup.errors.length === 0,
    fixture:
      'Isolated temporary real local service; synthetic coupon refund data; no native or model execution',
    packageInputsBefore: inputsBefore,
    packageInputsAfter: inputsAfter,
    plannedSteps: names.length,
    passedCount: steps.filter((item) => item.passed).length,
    notRun: names.slice(steps.length),
    steps,
    failure: failure ?? null,
    requestCounts: {
      planSaves: writes.filter((item) => item.kind === 'save').length,
      planSeals: writes.filter((item) => item.kind === 'seal').length,
      scenarioSaves: writes.filter((item) => item.kind === 'scenario-save').length,
    },
    requests: writes.map(({ body, ...item }) => ({
      ...item,
      inputSha256: hash(JSON.stringify(body)),
      requestId: body?.requestId ?? null,
      conditionIds: body?.plan?.obligations?.map((item) => item.id) ?? null,
      conditionClaims: body?.plan?.obligations?.map((item) => item.claims) ?? null,
    })),
    responses,
    inspections,
    faults,
    evidence,
    pageErrors,
    routeErrors,
    forbiddenWrites,
    externalRequests,
    cleanup,
    realPersistence: true,
    faultInjection:
      'Browser transport/storage and exact own-fixture EIO at archive-before-contract/final-receipt boundaries; no simulated successful persistence, forced process termination, or stale lock removal',
  };
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('PRODUCT_ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
}
