// Real loopback HTTP and isolated browser fault-injection regressions.
// Fixtures are synthetic; model dispatch, host startup, and external requests are denied.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, contract, json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { createProductProject } from '../dist/product-catalog.js';
import { saveCandidate } from '../dist/experience-candidates.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
// Optional existing browser executable; Playwright still creates an isolated profile.
const browserExecutable = process.argv[4] || process.env.CLINX_BROWSER_EXECUTABLE;
const browserRuntime = {
  selection: browserExecutable ? 'explicit-executable' : 'playwright-default',
  version: null,
};
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const artifacts = resolve(
  process.argv[3] ||
    join('.clinx', 'product-resilience', new Date().toISOString().replace(/[:.]/g, '-')),
);
await mkdir(artifacts, { recursive: true });
const hash = (value) => createHash('sha256').update(value).digest('hex');
const sourcePaths = [
  'test/product-resilience-browser-check.mjs',
  'web/product/work.ts',
  'web/product/work-list.ts',
  'web/product/app.ts',
  'web/product/home.ts',
  'web/product/ui.ts',
  'src/product-workspace.ts',
  'src/product-workspace-routes.ts',
  'src/result-feedback.ts',
  'src/feedback.ts',
  'src/feedback-store.ts',
  'src/review.ts',
  'src/review-agreement.ts',
  'src/task.ts',
  'dist/product/work.js',
  'dist/product/work-list.js',
  'dist/product/app.js',
  'dist/product/ui.js',
  'dist/product-workspace.js',
  'dist/product-workspace-routes.js',
  'dist/result-feedback.js',
  'dist/feedback.js',
  'dist/feedback-store.js',
  'dist/review.js',
];
const snapshot = async () =>
  Object.fromEntries(
    await Promise.all(
      sourcePaths.map(async (path) => [path, hash(await readFile(join(sourceRoot, path)))]),
    ),
  );
const steps = [];
const pageErrors = [];
const externalRequests = [];
const blockedWrites = [];
const createRequests = [];
const feedbackRequests = [];
const feedbackInspections = [];
const listPages = [];
const transportFaults = [];
const crossTabObservations = [];
const creationIntentObservations = [];
let lastCreationDraftId = null;
const feedbackOpenChecks = [];
const feedbackOpenFailures = [];
const routeErrors = [];
let routeHandler,
  feedbackHold = null;
const cleanup = {
  browserClosed: false,
  serverStopped: false,
  fixtureRemoved: false,
  historyIssueRemoved: null,
  errors: [],
};
const deviceLocator = 'simulator://resilience-device/synthetic-build-2';
let root, review, browser, context, page, candidate;
let sourceInputsSha256, sourceInputsAfterSha256, failure;
let createFault = null,
  feedbackFault = null,
  listHold = null;
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function within(promise, label) {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(label + ' timed out')), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function step(name, action) {
  try {
    await action();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({
      name,
      passed: false,
      error: error.message,
      visibleText: page
        ? (
            await page
              .locator('body')
              .innerText()
              .catch(() => '')
          ).slice(0, 10000)
        : '',
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
const go = (path) => page.goto(review.origin + path, { waitUntil: 'networkidle' });
async function local(path) {
  // Only the token freshly issued by this temporary test server is used.
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  const response = await fetch(review.origin + path, {
    headers: { Authorization: 'Bearer ' + token, Origin: review.origin },
  });
  const value = await response.json();
  assert.equal(response.ok, true, JSON.stringify(value));
  return value;
}
async function stored(suffix, target = page) {
  if (suffix === 'create-work') {
    assert.ok(lastCreationDraftId, 'Select the exact creation draft before reading it');
    suffix += ':' + lastCreationDraftId;
  }
  return target.evaluate((suffix) => {
    const key = Object.keys(localStorage).find(
      (key) => key.startsWith('clinx-product:') && key.endsWith(':' + suffix),
    );
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, suffix);
}
async function absent(path) {
  try {
    await stat(path);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}
const resultHref = () =>
  '/app/work/change?' +
  new URLSearchParams({
    view: 'results',
    candidate: candidate.id,
    candidateDigest: candidate.digest,
    component: 'second',
  });
async function goalComposerFromList(target, initial = '准备一份独立的需求草稿 ' + randomUUID()) {
  await target
    .locator('.page-heading')
    .getByRole('button', { name: '新建需求', exact: true })
    .click();
  const form = target.getByRole('form', { name: '开始一项新工作', exact: true });
  await form.getByLabel('你想完成什么', { exact: true }).fill(initial);
  return form;
}
async function manualCreationFromList(target) {
  const form = await goalComposerFromList(target);
  const preparation = '**/api/product/work/new';
  const unavailable = (route) =>
    route.fulfill({ status: 503, json: { error: 'Synthetic preparation outage' } });
  await target.route(preparation, unavailable);
  const dialog = target.getByRole('dialog');
  try {
    await form.getByRole('button', { name: '开始处理', exact: true }).click();
    await dialog.getByRole('button', { name: '重新准备创建', exact: true }).waitFor();
  } finally {
    await target.unroute(preparation, unavailable);
  }
  const id = await dialog.getAttribute('data-draft-id');
  await dialog.getByRole('button', { name: '重新准备创建', exact: true }).click();
  await dialog.getByLabel('需求名称', { exact: true }).waitFor();
  assert.equal(await dialog.getAttribute('data-draft-id'), id);
  return dialog;
}
async function openCreation(title) {
  await go('/app/work?project=unassigned');
  const dialog = await manualCreationFromList(page);
  lastCreationDraftId = await dialog.getAttribute('data-draft-id');
  assert.match(
    lastCreationDraftId,
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
  );
  await dialog.getByLabel('需求名称', { exact: true }).fill(title);
  await dialog
    .getByLabel('目标与材料', { exact: true })
    .fill(title + '\nSynthetic requirement for interrupted request recovery.');
  assert.equal(await dialog.getByLabel('所属项目', { exact: true }).inputValue(), '');
  return dialog;
}
async function finishCreation(title, expectedId) {
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/app/work/' + expectedId);
  assert.equal(await stored('create-work'), null);
  return JSON.parse(await readFile(join(root, 'clinx/tasks', expectedId, 'contract.json'), 'utf8'));
}
async function openFeedback(actual) {
  await go(resultHref());
  await page
    .locator('.result-reader')
    .getByRole('heading', { name: 'Second component document', exact: true })
    .waitFor();
  await page.getByRole('button', { name: '提出修改', exact: true }).click();
  const editor = page.locator('.result-feedback-editor');
  await editor.getByLabel('实际情况', { exact: true }).fill(actual);
  return editor;
}
async function savedFeedback(id, expected) {
  const detail = await local('/api/product/work/change');
  const matches = detail.feedback.records.filter((item) => item.id === id);
  assert.equal(matches.length, 1, 'The original feedback ID must have exactly one record');
  const record = matches[0];
  assert.equal(record.report.actual, expected.actual.trim());
  assert.equal(record.report.reportedAt, expected.reportedAt);
  assert.deepEqual(record.report.resultContext.origin, {
    kind: 'candidate',
    id: expected.candidate.id,
    digest: expected.candidate.digest,
    component: expected.candidate.component,
  });
  return { detail, record };
}

async function feedbackAcrossTabs(mode) {
  const primaryPage = page;
  const isolated = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  const withoutSecureOnlyApis = () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });
  };
  if (mode === 'indexeddb') await isolated.addInitScript(withoutSecureOnlyApis);
  await isolated.route('**/*', routeHandler);
  const first = await isolated.newPage();
  const second = await isolated.newPage();
  if (mode === 'mixed') await second.addInitScript(withoutSecureOnlyApis);
  for (const target of [first, second]) {
    target.setDefaultTimeout(15000);
    target.on('pageerror', (error) => pageErrors.push(error.message));
  }
  const suffix = 'feedback:change:' + candidate.id + ':second';
  const open = async (target, body) => {
    let expectedAction = null;
    try {
      await target.goto(review.origin + resultHref() + new URL(review.url).hash, {
        waitUntil: 'networkidle',
      });
      await target
        .locator('.result-reader')
        .getByRole('heading', { name: 'Second component document', exact: true })
        .waitFor();
      const shared = await stored(suffix, target);
      expectedAction = shared?.pending ? '核对已提交反馈' : '提出修改';
      const entry = target.getByRole('button', { name: expectedAction, exact: true });
      const actualLabel = await entry.innerText();
      await entry.click();
      feedbackOpenChecks.push({
        mode,
        page: target === first ? 'first' : 'second',
        pendingId: shared?.pending?.id ?? null,
        expectedAction,
        actualLabel,
      });
      const editor = target.locator('.result-feedback-editor');
      await editor.waitFor();
      if (body !== undefined) {
        await editor.getByLabel('实际情况', { exact: true }).fill(body);
        await target.waitForFunction(
          ({ suffix, body }) => {
            const key = Object.keys(localStorage).find(
              (key) => key.startsWith('clinx-product:') && key.endsWith(':' + suffix),
            );
            return key && JSON.parse(localStorage.getItem(key)).actual === body;
          },
          { suffix, body },
        );
      }
      return editor;
    } catch (error) {
      const pages = [];
      for (const [index, current] of [first, second].entries()) {
        const state = await current
          .evaluate(() => ({
            url: location.origin + location.pathname + location.search,
            hasAccess: Boolean(
              sessionStorage.getItem('clinx-product-local-access') ||
              sessionStorage.getItem('clinx-review-token'),
            ),
            buttons: [...document.querySelectorAll('button')]
              .filter((button) => /提出修改|核对已提交反馈/.test(button.textContent || ''))
              .map((button) => ({
                label: button.textContent,
                disabled: button.disabled,
                visible: !button.hidden && button.getClientRects().length > 0,
              })),
            editors: document.querySelectorAll('.result-feedback-editor').length,
          }))
          .catch(() => ({ unreadable: true }));
        pages.push({ page: index === 0 ? 'first' : 'second', ...state });
        await current
          .screenshot({
            path: join(artifacts, 'feedback-open-failure-' + mode + '-' + index + '.png'),
            fullPage: true,
          })
          .catch(() => {});
      }
      feedbackOpenFailures.push({
        mode,
        page: target === first ? 'first' : 'second',
        expectedAction,
        pages,
      });
      throw error;
    }
  };
  const hold = () => {
    feedbackHold = { page: first, arrived: deferred(), release: deferred(), fired: false };
    return feedbackHold;
  };
  const saved = (editor) =>
    editor.getByRole('heading', { name: '修改建议已保存', exact: true }).waitFor();
  try {
    page = first;
    let firstEditor = await open(first, 'Original pending feedback ' + mode);
    let secondEditor = await open(second);
    const capabilities = await Promise.all(
      [first, second].map((target) =>
        target.evaluate(() => ({
          webLocks: typeof navigator.locks?.request === 'function',
          randomUUID: typeof crypto.randomUUID === 'function',
          secureRandomValues: typeof crypto.getRandomValues === 'function',
          indexedDB: typeof indexedDB?.open === 'function',
        })),
      ),
    );
    assert.deepEqual(
      capabilities.map((item) => item.webLocks),
      mode === 'indexeddb' ? [false, false] : mode === 'mixed' ? [true, false] : [true, true],
    );
    assert.deepEqual(
      capabilities.map((item) => item.randomUUID),
      capabilities.map((item) => item.webLocks),
    );
    assert.ok(capabilities.every((item) => item.indexedDB && item.secureRandomValues));
    let held = hold();
    // Multiple input events and submit in one task must reserve the final text.
    await firstEditor.evaluate((editor) => {
      const input = editor.querySelector('textarea');
      for (const character of ' / final') {
        input.value += character;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      [...editor.querySelectorAll('button')]
        .find((button) => button.textContent === '仅保存反馈')
        .click();
    });
    await within(held.arrived.promise, 'First tab committed feedback');
    assert.equal(held.error, undefined);
    assert.ok([200, 201].includes(held.status));
    const pendingA = (await stored(suffix, first))?.pending;
    assert.match(
      pendingA?.id,
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    assert.equal(pendingA.actual, 'Original pending feedback ' + mode + ' / final');
    const beforeB = feedbackRequests.length;
    feedbackFault = { mode: 'before', fired: false };
    await secondEditor.getByLabel('实际情况', { exact: true }).fill('Stale tab edit ' + mode);
    await secondEditor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
    await secondEditor.locator('.form-status.error').waitFor();
    const afterB = await stored(suffix, second);
    const secondText = await secondEditor.getByLabel('实际情况', { exact: true }).inputValue();
    const stalePosts = feedbackRequests.length - beforeB;
    held.release.resolve();
    await saved(firstEditor);
    const afterLateA = await stored(suffix, first);
    crossTabObservations.push({
      mode,
      case: 'stale-tab-cannot-replace-pending',
      capabilities,
      originalPending: pendingA,
      afterStaleTab: afterB,
      afterLateSuccess: afterLateA,
      stalePosts,
      localStaleText: secondText,
    });
    feedbackHold = null;
    feedbackFault = null;
    assert.deepEqual(
      afterB?.pending,
      pendingA,
      'A stale tab must retain the original pending identity',
    );
    assert.equal(stalePosts, 0, 'A stale tab must not post a new feedback ID');
    assert.equal(secondText, 'Stale tab edit ' + mode, 'Rejected local text stays visible');
    assert.equal(afterLateA, null);
    await savedFeedback(pendingA.id, pendingA);

    // A successful inspection in B may consume A. B then starts a distinct
    // pending request; A's late response must not clear it, even with the same text.
    page = first;
    const identicalText = 'Same text with a distinct feedback identity ' + mode;
    firstEditor = await open(first, identicalText);
    held = hold();
    const beforeContinuation = blockedWrites.length;
    assert.equal(await stored('start-delivery:change', first), null);
    await firstEditor.getByRole('button', { name: '发送并继续修改', exact: true }).click();
    await within(held.arrived.promise, 'Second original committed feedback');
    assert.equal(held.error, undefined);
    assert.ok([200, 201].includes(held.status));
    const olderPending = (await stored(suffix, first))?.pending;
    secondEditor = await open(second);
    await secondEditor.getByRole('button', { name: '查看保存结果', exact: true }).click();
    await saved(secondEditor);
    assert.equal(await stored(suffix, second), null);
    secondEditor = await open(second, identicalText);
    feedbackFault = { mode: 'before', fired: false };
    await secondEditor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
    await secondEditor.locator('.form-status.error').waitFor();
    const newerDraft = await stored(suffix, second);
    const newerPending = newerDraft?.pending;
    assert.ok(newerPending?.id);
    assert.notEqual(newerPending.id, olderPending.id);
    assert.equal(newerPending.actual, olderPending.actual);
    held.release.resolve();
    await saved(firstEditor);
    const afterLateSuccess = await stored(suffix, second);
    const continuationIntent = await stored('start-delivery:change', first);
    const unexpectedExecutionWrites = blockedWrites.length - beforeContinuation;
    assert.equal(
      continuationIntent,
      null,
      'A late non-owner must not create a continuation intent',
    );
    assert.equal(unexpectedExecutionWrites, 0, 'A late non-owner must not start execution');
    crossTabObservations.push({
      mode,
      case: 'late-success-retains-newer-unknown',
      originalPending: olderPending,
      newerDraft,
      afterLateSuccess,
      continuationIntent,
      unexpectedExecutionWrites,
    });
    feedbackHold = null;
    feedbackFault = null;
    assert.deepEqual(
      afterLateSuccess,
      newerDraft,
      'Late success must preserve the exact newer unknown draft',
    );
    const beforeInspect = feedbackRequests.length;
    await secondEditor.getByRole('button', { name: '查看保存结果', exact: true }).click();
    await secondEditor.getByRole('button', { name: '重新保存反馈', exact: true }).waitFor();
    assert.equal(
      feedbackRequests.length,
      beforeInspect,
      'Unknown readback never resends automatically',
    );
    assert.deepEqual((await stored(suffix, second))?.pending, newerPending);
    await secondEditor.getByRole('button', { name: '重新保存反馈', exact: true }).click();
    await saved(secondEditor);
    assert.equal(feedbackRequests.length, beforeInspect + 1);
    assert.deepEqual(
      feedbackRequests.at(-1),
      newerPending,
      'Explicit retry preserves all original request fields',
    );
    assert.equal(await stored(suffix, second), null);
    await savedFeedback(newerPending.id, newerPending);
    if (mode === 'indexeddb') {
      secondEditor = await open(second);
      await second.evaluate(() =>
        Object.defineProperty(crypto, 'getRandomValues', { configurable: true, value: undefined }),
      );
      const beforeUnavailable = feedbackRequests.length;
      await secondEditor
        .getByLabel('实际情况', { exact: true })
        .fill('Retain text without secure randomness');
      await secondEditor.locator('.form-status.error').waitFor();
      await secondEditor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
      assert.equal(
        await secondEditor.getByLabel('实际情况', { exact: true }).inputValue(),
        'Retain text without secure randomness',
      );
      assert.equal(feedbackRequests.length, beforeUnavailable);
      assert.equal(await stored(suffix, second), null);
    }
    assert.deepEqual(routeErrors, []);
    await second.screenshot({
      path: join(artifacts, 'feedback-tabs-' + mode + '.png'),
      fullPage: true,
    });
  } finally {
    feedbackHold?.release.resolve();
    feedbackHold = null;
    feedbackFault = null;
    await isolated.close();
    page = primaryPage;
  }
}
async function creationIntentsAcrossTabs() {
  const requests = [];
  const observations = creationIntentObservations;
  const heldReleases = [];
  let context,
    hold = null;
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => (resolve = done));
    return { promise, resolve };
  };
  const within = async (p, label) => {
    let timer;
    try {
      return await Promise.race([
        p,
        new Promise(
          (_, reject) => (timer = setTimeout(() => reject(new Error(label + ' timed out')), 15000)),
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const absent = async (path) => {
    try {
      await stat(path);
      return false;
    } catch (e) {
      if (e.code === 'ENOENT') return true;
      throw e;
    }
  };
  const stored = (page, suffix) =>
    page.evaluate((suffix) => {
      const key = Object.keys(localStorage).find(
        (key) => key.startsWith('clinx-product:') && key.endsWith(':' + suffix),
      );
      return key ? JSON.parse(localStorage.getItem(key)) : null;
    }, suffix);
  async function authenticatedPage() {
    const p = await context.newPage();
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => pageErrors.push(e.message));
    await p.goto(review.origin + '/app/work?project=unassigned' + new URL(review.url).hash, {
      waitUntil: 'networkidle',
    });
    return p;
  }
  async function editor(p, title, draftId) {
    await p.goto(
      review.origin +
        '/app/work?project=unassigned' +
        (draftId ? '&draft=' + encodeURIComponent(draftId) : ''),
      { waitUntil: 'networkidle' },
    );
    const dialog = draftId ? p.getByRole('dialog') : await manualCreationFromList(p);
    await dialog.getByLabel('需求名称', { exact: true }).waitFor();
    if (title) {
      await dialog.getByLabel('需求名称', { exact: true }).fill(title);
      await dialog
        .getByLabel('目标与材料', { exact: true })
        .fill(
          title + '\nSynthetic requirement: preserve this exact material and request identity.',
        );
    }
    return dialog;
  }
  async function runCase(name, body) {
    try {
      await step(name, body);
    } finally {
      for (const release of heldReleases) release.resolve();
      heldReleases.length = 0;
      hold?.release.resolve();
      hold = null;
      if (context) {
        await context.close();
        context = null;
      }
    }
  }
  async function newContext(withoutSecureOnlyApis = false) {
    context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN',
    });
    if (withoutSecureOnlyApis)
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
        Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
      });
    await context.route('**/*', async (route) => {
      try {
        const request = route.request(),
          url = new URL(request.url()),
          method = request.method();
        if (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) {
          externalRequests.push(url.origin + url.pathname);
          return route.abort('blockedbyclient');
        }
        if (method === 'POST' && url.pathname === '/api/product/work') {
          const body = request.postDataJSON();
          requests.push({ body, sha256: hash(JSON.stringify(body)) });
          createRequests.push(body);
          if (hold && request.frame().page() === hold.page) {
            const active = hold;
            if (active.mode === 'after') {
              heldReleases.push(active.release);
              const response = await route.fetch();
              active.status = response.status();
              assert.ok(
                [200, 201].includes(active.status),
                'Held response must follow real persistence',
              );
              active.arrived.resolve();
              await active.release.promise;
              return route.fulfill({ response });
            }
            active.arrived.resolve();
            return route.abort('failed');
          }
          return route.continue();
        }
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
          blockedWrites.push({ method, path: url.pathname });
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: '{"error":"Synthetic fixture denies model dispatch, host startup, and unrelated writes"}',
          });
        }
        return route.continue();
      } catch (error) {
        routeErrors.push({ path: new URL(route.request().url()).pathname, error: error.message });
        hold?.arrived.resolve();
        hold?.release.resolve();
        await route.abort('failed').catch(() => {});
      }
    });
  }
  await runCase('late creation response preserves a newer exact pending creation', async () => {
    await newContext();
    const a = await authenticatedPage();
    const da = await editor(a, '迟到回执原需求 A');
    const aHold = { page: a, mode: 'after', arrived: deferred(), release: deferred() };
    hold = aHold;
    const offset = requests.length;
    await da.getByRole('button', { name: '开始处理', exact: true }).click();
    await within(aHold.arrived.promise, 'A committed');
    const aId = await da.getAttribute('data-draft-id');
    assert.ok(aId);
    const original = (await stored(a, 'create-work:' + aId)).pending;
    assert.equal(
      await absent(join(root, 'clinx/tasks', original.intake.id, 'contract.json')),
      false,
    );
    const b = await authenticatedPage();
    const db = await editor(b, undefined, aId);
    await db.getByRole('button', { name: '核对上次保存', exact: true }).click();
    await b.getByRole('heading', { name: '迟到回执原需求 A', exact: true }).waitFor();
    assert.equal(await stored(b, 'create-work:' + aId), null);
    assert.equal(requests.length, offset + 1, 'Other page reconciles A by GET only');
    const next = await editor(b, '应保留的新需求 B');
    const bId = await next.getAttribute('data-draft-id');
    assert.ok(bId && aId !== bId);
    hold = { page: b, mode: 'before', arrived: deferred(), release: deferred() };
    await next.getByRole('button', { name: '开始处理', exact: true }).click();
    await within(hold.arrived.promise, 'B request interrupted');
    await next.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
    const newer = await stored(b, 'create-work:' + bId);
    assert.ok(newer?.pending?.intake?.id && newer.pending.intake.id !== original.intake.id);
    assert.equal(
      await absent(join(root, 'clinx/tasks', newer.pending.intake.id, 'contract.json')),
      true,
    );
    const intentBefore = await stored(b, 'start-delivery:' + original.intake.id);
    aHold.release.resolve();
    await a.waitForFunction(
      (id) =>
        location.pathname === '/app/work/' + id ||
        !!document.querySelector('.create-work-dialog .form-status.error'),
      original.intake.id,
    );
    const after = await stored(b, 'create-work:' + bId);
    assert.equal(
      await stored(a, 'create-work:' + aId),
      null,
      'Late receipt must not resurrect the completed intent',
    );
    const intentAfter = await stored(b, 'start-delivery:' + original.intake.id);
    observations.push({
      case: 'late-response',
      original,
      newer,
      newerSha256: hash(JSON.stringify(newer)),
      after,
      afterSha256: hash(JSON.stringify(after)),
      intentBefore,
      intentAfter,
      aText: await a.locator('body').innerText(),
      bText: await b.locator('body').innerText(),
      createRequests: requests.slice(offset),
      aCommitted: true,
      bCommitted: false,
    });
    await a.screenshot({ path: join(artifacts, 'late-response-a.png'), fullPage: true });
    await b.screenshot({ path: join(artifacts, 'late-response-b.png'), fullPage: true });
    assert.deepEqual(after, newer, 'A late response must preserve B exact pending creation');
    assert.deepEqual(
      intentAfter,
      intentBefore,
      'A late response must not replace or rearm the existing start intent',
    );
    assert.equal(requests.length, offset + 2);
  });
  await runCase('stale editor cannot replace or dispatch over an unresolved creation', async () => {
    await newContext();
    const a = await authenticatedPage();
    const da = await editor(a, '待核对的原需求');
    const aId = await da.getAttribute('data-draft-id');
    const b = await authenticatedPage();
    const db = await editor(b, undefined, aId);
    const offset = requests.length;
    hold = { page: a, mode: 'before', arrived: deferred(), release: deferred() };
    await da.getByRole('button', { name: '开始处理', exact: true }).click();
    await within(hold.arrived.promise, 'A interrupted');
    await da.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
    const original = await stored(a, 'create-work:' + aId);
    await db.getByLabel('需求名称', { exact: true }).fill('旧页面的新输入');
    await db
      .getByLabel('目标与材料', { exact: true })
      .fill('这份新材料应保留在旧页面，不应覆盖待核对的原请求。');
    hold = { page: b, mode: 'before', arrived: deferred(), release: deferred() };
    await db.getByRole('button', { name: '开始处理', exact: true }).click();
    await db.locator('.form-status.error').waitFor();
    const after = await stored(a, 'create-work:' + aId);
    observations.push({
      case: 'stale-editor',
      original,
      originalSha256: hash(JSON.stringify(original)),
      after,
      afterSha256: hash(JSON.stringify(after)),
      visibleMaterial: await db.getByLabel('目标与材料', { exact: true }).inputValue(),
      status: await db.locator('.form-status').innerText(),
      createRequests: requests.slice(offset),
    });
    await b.screenshot({ path: join(artifacts, 'stale-editor-b.png'), fullPage: true });
    assert.deepEqual(after, original, 'Stale editor input must preserve the exact pending request');
    assert.equal(requests.length, offset + 1, 'Stale editor must not dispatch another creation');
  });
  await runCase(
    'independent creations survive refresh and reconcile separately without secure-context-only APIs',
    async () => {
      await newContext(true);
      const a = await authenticatedPage(),
        da = await editor(a, '独立需求甲');
      const aId = await da.getAttribute('data-draft-id');
      const b = await authenticatedPage(),
        db = await editor(b, '独立需求乙');
      const bId = await db.getAttribute('data-draft-id');
      assert.ok(aId && bId && aId !== bId);
      const offset = requests.length;
      hold = { page: a, mode: 'before', arrived: deferred(), release: deferred() };
      await da.getByRole('button', { name: '开始处理', exact: true }).click();
      await within(hold.arrived.promise, 'Independent A interrupted');
      await da.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      const savedA = await stored(a, 'create-work:' + aId);
      hold = { page: b, mode: 'before', arrived: deferred(), release: deferred() };
      await db.getByRole('button', { name: '开始处理', exact: true }).click();
      await within(hold.arrived.promise, 'Independent B interrupted');
      await db.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      const savedB = await stored(b, 'create-work:' + bId);
      assert.notEqual(savedA.pending.intake.id, savedB.pending.intake.id);
      await a.reload({ waitUntil: 'networkidle' });
      const restored = a.getByRole('dialog');
      await restored.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      assert.equal(await restored.getAttribute('data-draft-id'), aId);
      assert.deepEqual(await stored(a, 'create-work:' + aId), savedA);
      assert.deepEqual(await stored(a, 'create-work:' + bId), savedB);
      assert.equal(requests.length, offset + 2, 'Reload observes and restores only');
      await a.goto(review.origin + '/app/work', { waitUntil: 'networkidle' });
      assert.equal(await a.locator('[data-creation-draft]').count(), 2);
      await a
        .locator('[data-creation-draft="' + aId + '"]')
        .getByRole('button', { name: '核对保存', exact: true })
        .click();
      const recovery = a.getByRole('dialog');
      await recovery.getByRole('button', { name: '核对上次保存', exact: true }).click();
      await recovery.getByRole('button', { name: '重试原创建', exact: true }).waitFor();
      assert.equal(requests.length, offset + 2);
      hold = null;
      await recovery.getByRole('button', { name: '重试原创建', exact: true }).click();
      await a.getByRole('heading', { name: '独立需求甲', exact: true }).waitFor();
      assert.equal(await stored(a, 'create-work:' + aId), null);
      assert.deepEqual(await stored(a, 'create-work:' + bId), savedB);
      await a
        .locator('[data-creation-draft="' + bId + '"]')
        .getByRole('button', { name: '核对保存', exact: true })
        .click();
      const second = a.getByRole('dialog');
      await second.getByRole('button', { name: '核对上次保存', exact: true }).click();
      await second.getByRole('button', { name: '重试原创建', exact: true }).waitFor();
      assert.equal(requests.length, offset + 3);
      await second.getByRole('button', { name: '重试原创建', exact: true }).click();
      await a.getByRole('heading', { name: '独立需求乙', exact: true }).waitFor();
      assert.equal(await stored(a, 'create-work:' + bId), null);
      assert.deepEqual(
        requests.slice(offset).map((r) => r.body),
        [savedA.pending, savedB.pending, savedA.pending, savedB.pending],
      );
      const contracts = await Promise.all(
        [savedA, savedB].map((d) =>
          readFile(join(root, 'clinx/tasks', d.pending.intake.id, 'contract.json'), 'utf8').then(
            JSON.parse,
          ),
        ),
      );
      assert.deepEqual(
        contracts.map((c) => c.intake.text),
        [savedA.pending.intake.text, savedB.pending.intake.text],
      );
      const capabilities = await a.evaluate(() => ({
        webLocks: !!navigator.locks,
        randomUUID: typeof crypto.randomUUID === 'function',
        secureRandomValues: typeof crypto.getRandomValues === 'function',
        indexedDB: !!indexedDB,
      }));
      assert.deepEqual(capabilities, {
        webLocks: false,
        randomUUID: false,
        secureRandomValues: true,
        indexedDB: true,
      });
      observations.push({
        case: 'independent-intents-refresh-exact-recovery',
        aId,
        bId,
        savedA,
        savedB,
        contracts: contracts.map((c) => ({ id: c.id, intake: c.intake })),
        capabilities,
        createRequests: requests.slice(offset),
      });
      await a.screenshot({ path: join(artifacts, 'independent-recovered.png'), fullPage: true });
    },
  );
  await runCase(
    'unsubmitted material refreshes under the same identity and remains individually discoverable',
    async () => {
      await newContext();
      const a = await authenticatedPage(),
        da = await editor(a, '未发送完整材料');
      const aId = await da.getAttribute('data-draft-id');
      const detail = await da.getByLabel('目标与材料', { exact: true }).inputValue();
      await a.reload({ waitUntil: 'networkidle' });
      const restored = a.getByRole('dialog');
      await restored.getByLabel('目标与材料', { exact: true }).waitFor();
      assert.equal(await restored.getAttribute('data-draft-id'), aId);
      assert.equal(await restored.getByLabel('目标与材料', { exact: true }).inputValue(), detail);
      await a.goto(review.origin + '/app', { waitUntil: 'networkidle' });
      const row = a.locator('[data-creation-draft="' + aId + '"]');
      await row.getByRole('button', { name: '继续编辑', exact: true }).click();
      assert.equal(await a.getByRole('dialog').getAttribute('data-draft-id'), aId);
      const before = await stored(a, 'create-work:' + aId);
      await a.goto(review.origin + '/app/work?draft=create-work%3Ainvalid', {
        waitUntil: 'networkidle',
      });
      assert.equal(await a.getByRole('dialog').count(), 0);
      assert.deepEqual(await stored(a, 'create-work:' + aId), before);
      observations.push({ case: 'unsubmitted-refresh-discovery-and-invalid-link', aId, before });
    },
  );

  await runCase(
    'draft scope and materials survive recovery from a different project page',
    async () => {
      const projectNames = ['草稿范围原项目', '草稿范围另一个项目'];
      for (const name of projectNames)
        await createProductProject(root, {
          requestId: randomUUID(),
          project: { name, sourceIds: ['main'], workIds: [] },
        });
      const catalog = await local('/api/product/catalog');
      const targets = projectNames.map((name) => catalog.projects.find((p) => p.name === name));
      assert.ok(targets.every((p) => p?.id));
      await newContext();
      const a = await authenticatedPage();
      await a.goto(review.origin + '/app/work?project=' + targets[0].id, {
        waitUntil: 'networkidle',
      });
      let da = await manualCreationFromList(a);
      await da.getByLabel('需求名称', { exact: true }).waitFor();
      const aId = await da.getAttribute('data-draft-id');
      const defaults = await stored(a, 'create-work:' + aId);
      assert.equal(defaults.project, targets[0].id);
      assert.deepEqual(
        defaults.sources,
        ['main'],
        'Default scope is durable before any field input',
      );
      await a.reload({ waitUntil: 'networkidle' });
      da = a.getByRole('dialog');
      await da.getByLabel('需求名称', { exact: true }).waitFor();
      assert.equal(await da.getAttribute('data-draft-id'), aId);
      assert.equal(await da.getByLabel('所属项目', { exact: true }).inputValue(), targets[0].id);
      await da.getByLabel('需求名称', { exact: true }).fill('保留原项目和明确工程选择');
      await da
        .getByLabel('目标与材料', { exact: true })
        .fill('这份材料属于原项目，恢复入口不能改写范围。');
      await da.locator('details.create-work-options').evaluate((node) => (node.open = true));
      await da.locator('input[type="checkbox"][value="main"]').uncheck();
      await a.waitForFunction((id) => {
        const key = Object.keys(localStorage).find((k) => k.endsWith(':create-work:' + id));
        const d = key ? JSON.parse(localStorage.getItem(key)) : null;
        return d?.sources?.length === 0;
      }, aId);
      const before = await stored(a, 'create-work:' + aId);
      await a.goto(review.origin + '/app/work?project=' + targets[1].id, {
        waitUntil: 'networkidle',
      });
      await a
        .locator('[data-creation-draft="' + aId + '"]')
        .getByRole('button', { name: '继续编辑', exact: true })
        .click();
      const recovered = a.getByRole('dialog');
      await recovered.getByLabel('需求名称', { exact: true }).waitFor();
      assert.equal(await recovered.getAttribute('data-draft-id'), aId);
      assert.equal(
        await recovered.getByLabel('所属项目', { exact: true }).inputValue(),
        targets[0].id,
      );
      assert.equal(
        await recovered.locator('input[type="checkbox"][value="main"]').isChecked(),
        false,
      );
      assert.equal(
        await recovered.getByLabel('目标与材料', { exact: true }).inputValue(),
        before.detail,
      );
      assert.deepEqual(await stored(a, 'create-work:' + aId), before);
      observations.push({
        case: 'scope-preserved-across-project-entry',
        aId,
        defaultProject: defaults.project,
        defaultSources: defaults.sources,
        entryProject: targets[1].id,
        retained: before,
      });
      await a.screenshot({ path: join(artifacts, 'creation-scope-recovery.png'), fullPage: true });
    },
  );
  await runCase(
    'late creation completion preserves a home draft with the same text and a changed project',
    async () => {
      await newContext();
      const a = await authenticatedPage();
      await a.goto(review.origin + '/app', { waitUntil: 'networkidle' });
      const goal = '相同目标在另一个项目中继续保留';
      await a.getByLabel('你想完成什么', { exact: true }).fill(goal);
      await a.getByLabel('新需求所属项目', { exact: true }).selectOption('');
      const aHold = { page: a, mode: 'after', arrived: deferred(), release: deferred() };
      hold = aHold;
      const offset = requests.length;
      await a
        .locator('form.home-composer')
        .getByRole('button', { name: '开始处理', exact: true })
        .click();
      await within(aHold.arrived.promise, 'Home goal persisted');
      const aId = new URL(a.url()).searchParams.get('draft');
      assert.ok(aId);
      const original = await stored(a, 'create-work:' + aId);
      const b = await authenticatedPage();
      await b.goto(review.origin + '/app', { waitUntil: 'networkidle' });
      const catalog = await local('/api/product/catalog');
      const project = catalog.projects.find((p) => p.name === '草稿范围另一个项目');
      assert.equal(await b.getByLabel('你想完成什么', { exact: true }).inputValue(), goal);
      await b.getByLabel('新需求所属项目', { exact: true }).selectOption(project.id);
      const homeBefore = await stored(b, 'home-intent');
      assert.equal(homeBefore.detail, original.homeIntent.detail);
      assert.notEqual(homeBefore.project, original.homeIntent.project);
      aHold.release.resolve();
      await a.getByRole('heading', { name: goal, exact: true }).waitFor();
      const homeAfter = await stored(b, 'home-intent');
      assert.deepEqual(homeAfter, homeBefore);
      assert.equal(await stored(a, 'create-work:' + aId), null);
      assert.equal(requests.length, offset + 1);
      observations.push({
        case: 'home-exact-snapshot-cleanup',
        aId,
        originalHome: original.homeIntent,
        homeBefore,
        homeAfter,
      });
      await b.screenshot({
        path: join(artifacts, 'home-newer-project-retained.png'),
        fullPage: true,
      });
    },
  );

  await runCase(
    'failed preparation retains explicit project and reopens the same draft without losing its URL',
    async () => {
      await newContext();
      const targets = (await local('/api/product/catalog')).projects;
      const target = targets.find((item) => item.name === '草稿范围原项目');
      assert.ok(target?.id);
      const a = await authenticatedPage();
      await a.goto(review.origin + '/app/work?project=' + target.id, { waitUntil: 'networkidle' });
      let preparationReads = 0;
      await a.route('**/api/product/work/new', async (route) => {
        preparationReads++;
        if (preparationReads === 1) return route.abort('failed');
        return route.continue();
      });
      const offset = requests.length;
      const composer = await goalComposerFromList(a, '验证准备失败后保留项目');
      await composer.getByRole('button', { name: '开始处理', exact: true }).click();
      const failed = a.getByRole('dialog');
      await failed.getByRole('button', { name: '重新准备创建', exact: true }).waitFor();
      const id = await failed.getAttribute('data-draft-id');
      assert.equal((await stored(a, 'create-work:' + id)).project, target.id);
      await failed.getByRole('button', { name: '重新准备创建', exact: true }).click();
      const recovered = a.getByRole('dialog');
      await recovered.getByLabel('需求名称', { exact: true }).waitFor();
      assert.equal(await recovered.getAttribute('data-draft-id'), id);
      assert.equal(await recovered.getByLabel('所属项目', { exact: true }).inputValue(), target.id);
      assert.equal(new URL(a.url()).searchParams.get('draft'), id);
      const kept = await stored(a, 'create-work:' + id);
      assert.deepEqual(kept.sources, ['main']);
      await a.reload({ waitUntil: 'networkidle' });
      const refreshed = a.getByRole('dialog');
      await refreshed.getByLabel('需求名称', { exact: true }).waitFor();
      assert.equal(await refreshed.getAttribute('data-draft-id'), id);
      assert.equal(await refreshed.getByLabel('所属项目', { exact: true }).inputValue(), target.id);
      assert.equal(requests.length, offset);
      observations.push({
        case: 'preparation-failure-keeps-scope-and-pointer',
        id,
        kept,
        preparationReads,
      });
    },
  );
  await runCase(
    'navigation during real IDB coordination does not reopen an abandoned editor or alter the new route',
    async () => {
      await newContext();
      const a = await authenticatedPage();
      await a.evaluate(async () => {
        const name = 'clinx-product-feedback-coordination';
        const database = await new Promise((resolve, reject) => {
          const opening = indexedDB.open(name, 1);
          opening.onupgradeneeded = () => opening.result.createObjectStore('drafts');
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => resolve(opening.result);
        });
        const original = IDBDatabase.prototype.transaction;
        const holding = original.call(database, 'drafts', 'readwrite');
        const gate = { released: false };
        const keepAlive = () => {
          holding.objectStore('drafts').get('fixture-only-gate').onsuccess = () => {
            if (!gate.released) keepAlive();
          };
        };
        keepAlive();
        window.creationCoordinationQueued = false;
        IDBDatabase.prototype.transaction = function (...args) {
          const transaction = original.apply(this, args);
          if (this.name === name && args[1] === 'readwrite')
            window.creationCoordinationQueued = true;
          return transaction;
        };
        window.releaseCreationCoordination = () => {
          gate.released = true;
          IDBDatabase.prototype.transaction = original;
          return new Promise((resolve, reject) => {
            // A real transaction queued after the product transaction is a
            // completion barrier; no timer or simulated storage result is used.
            const barrier = original.call(database, 'drafts', 'readwrite');
            barrier.objectStore('drafts').get('fixture-only-barrier');
            barrier.oncomplete = () => {
              database.close();
              resolve();
            };
            barrier.onabort = () => {
              database.close();
              reject(barrier.error);
            };
          });
        };
      });
      const offset = requests.length;
      const composer = await goalComposerFromList(a, '验证页面离开后的独立需求');
      await composer.getByRole('button', { name: '开始处理', exact: true }).click();
      await a.waitForFunction(() => window.creationCoordinationQueued);
      await a
        .getByRole('navigation', { name: '工作', exact: true })
        .getByRole('link', { name: '项目', exact: true })
        .click();
      await a.locator('[data-nav="projects"][aria-current="page"]').waitFor();
      await a.evaluate(() => window.releaseCreationCoordination());
      assert.equal(new URL(a.url()).pathname, '/app/projects');
      assert.equal(new URL(a.url()).searchParams.has('draft'), false);
      assert.equal(await a.getByRole('dialog').count(), 0);
      const retainedKeys = await a.evaluate(() =>
        Object.keys(localStorage).filter((key) => /:create-work:[a-f0-9-]{36}$/.test(key)),
      );
      assert.equal(
        retainedKeys.length,
        1,
        'The independent intent stays recoverable without claiming the new route',
      );
      assert.equal(requests.length, offset);
      observations.push({
        case: 'navigation-before-coordination-completion',
        route: new URL(a.url()).pathname,
        retainedDraftCount: retainedKeys.length,
      });
    },
  );
}

async function failTransport(route, fault, kind) {
  fault.fired = true;
  if (fault.mode === 'after') {
    const response = await route.fetch();
    fault.status = response.status();
    assert.ok(
      [200, 201].includes(fault.status),
      'The server must commit before losing the response',
    );
  }
  transportFaults.push({
    kind,
    phase: fault.mode === 'before' ? 'before-server' : 'after-persistence',
    status: fault.status ?? null,
  });
  await route.abort('failed');
}

try {
  sourceInputsSha256 = await snapshot();
  root = await realpath(await fixture());
  for (let index = 0; index < 53; index++) {
    const id = 'resilience-' + String(index).padStart(3, '0');
    await json(join(root, 'clinx/tasks', id, 'contract.json'), {
      ...contract(),
      id,
      title: '分页需求 ' + String(index).padStart(3, '0'),
      outcome: 'Synthetic requirement ' + index + ' for real list pagination.',
    });
  }
  // The first real 50-name page is assigned; filtering it as unassigned yields
  // an empty page with a real continuation cursor, followed by four matches.
  await createProductProject(root, {
    requestId: randomUUID(),
    project: {
      name: '分页恢复测试项目',
      sourceIds: ['main'],
      workIds: [
        'change',
        ...Array.from({ length: 49 }, (_, i) => 'resilience-' + String(i).padStart(3, '0')),
      ],
    },
  });
  await put(join(root, '.clinx/inbox/resilience-build.json'), '{"build":"synthetic-resilience"}');
  await put(
    join(root, '.clinx/inbox/first.md'),
    '# First component document\n\nThis belongs to the first component.',
  );
  await put(
    join(root, '.clinx/inbox/second.md'),
    '# Second component document\n\nThis belongs to the feedback target.',
  );
  const build = {
    identity: 'synthetic-resilience-build',
    inputs: [
      {
        source: 'main',
        scope: 'Synthetic source',
        files: [{ path: 'src/input.txt', sha256: hash('baseline') }],
      },
    ],
    configuration: [],
    records: ['build'],
  };
  candidate = await saveCandidate(root, 'change', {
    version: 1,
    id: randomUUID(),
    title: '双组件恢复测试成果',
    producer: {
      kind: 'external',
      identity: 'synthetic-resilience',
      description: 'Isolated browser fixture',
    },
    components: [
      { id: 'first', title: '第一组件', build, artifacts: ['first'], dependsOn: [] },
      { id: 'second', title: '第二组件', build, artifacts: ['second'], dependsOn: [] },
    ],
    artifacts: [
      { id: 'first', kind: 'local', original: 'first' },
      { id: 'second', kind: 'local', original: 'second' },
    ],
    entries: [
      {
        id: 'device',
        title: '隔离测试设备',
        kind: 'device',
        locator: deviceLocator,
        components: ['second'],
      },
    ],
    originals: [
      {
        id: 'build',
        path: '.clinx/inbox/resilience-build.json',
        description: 'Synthetic build declaration',
      },
      { id: 'first', path: '.clinx/inbox/first.md', description: 'First component document' },
      { id: 'second', path: '.clinx/inbox/second.md', description: 'Second component document' },
    ],
    limitations: ['Synthetic browser fixture; no model or production service execution.'],
  });
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(browserExecutable ? { executablePath: browserExecutable } : {}),
  });
  browserRuntime.version = browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const handleRoute = async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      method = request.method();
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (
      method === 'GET' &&
      /^\/tasks\/change\/api\/feedback\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(url.pathname)
    ) {
      const response = await route.fetch();
      const data = await response.json();
      feedbackInspections.push({
        id: url.pathname.split('/').at(-1),
        status: response.status(),
        recordId: data.id ?? null,
      });
      return route.fulfill({ response });
    }
    if (method === 'GET' && url.pathname === '/api/product/work') {
      const response = await route.fetch();
      const data = await response.json();
      listPages.push({
        query: url.search,
        status: response.status(),
        items: Array.isArray(data.items) ? data.items.map((item) => item.id) : null,
        nextAfter: data.nextAfter ?? null,
        issuesCount: Array.isArray(data.issues) ? data.issues.length : 0,
      });
      if (listHold && url.searchParams.has('after')) {
        listHold.count++;
        listHold.arrived.resolve();
        await listHold.release.promise;
      }
      return route.fulfill({ response });
    }
    if (method === 'POST' && url.pathname === '/api/product/work') {
      createRequests.push(request.postDataJSON());
      if (createFault && !createFault.fired) return failTransport(route, createFault, 'creation');
      return route.continue();
    }
    if (method === 'POST' && url.pathname === '/api/product/work/change/feedback') {
      feedbackRequests.push(request.postDataJSON());
      if (feedbackHold && !feedbackHold.fired && request.frame().page() === feedbackHold.page) {
        const held = feedbackHold;
        held.fired = true;
        const response = await route.fetch();
        held.status = response.status();
        held.arrived.resolve();
        await held.release.promise;
        return route.fulfill({ response });
      }
      if (feedbackFault && !feedbackFault.fired)
        return failTransport(route, feedbackFault, 'feedback');
      return route.continue();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      blockedWrites.push({ method, path: url.pathname });
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"Synthetic fixture forbids model execution, host startup, and unrelated writes"}',
      });
    }
    return route.continue();
  };
  routeHandler = async (route) => {
    try {
      await handleRoute(route);
    } catch (error) {
      routeErrors.push({ path: new URL(route.request().url()).pathname, error: error.message });
      if (feedbackHold) {
        feedbackHold.error = error.message;
        feedbackHold.arrived.resolve();
        feedbackHold.release.resolve();
      }
      await route.abort('failed').catch(() => {});
    }
  };
  await context.route('**/*', routeHandler);
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });

  await step('slow real pagination admits one request and never duplicates rows', async () => {
    await go('/app/work');
    await page.waitForFunction(
      () => document.querySelectorAll('#main .data-table tbody tr').length === 50,
    );
    listHold = { arrived: deferred(), release: deferred(), count: 0 };
    const held = listHold;
    await page.getByRole('button', { name: /^加载更多/ }).evaluate((button) => {
      button.click();
      button.click();
    });
    await within(held.arrived.promise, 'A real continuation request');
    try {
      // Exercise repeated input while the real server response remains held.
      await page.getByRole('button', { name: /^加载更多/ }).evaluate((button) => button.click());
      await page.waitForTimeout(120);
      assert.equal(held.count, 1, 'Repeated clicks must not start a duplicate cursor request');
    } finally {
      held.release.resolve();
      listHold = null;
    }
    await page.waitForFunction(
      () => document.querySelectorAll('#main .data-table tbody tr').length === 54,
    );
    const links = await page
      .locator('#main .data-table .title-link')
      .evaluateAll((nodes) => nodes.map((node) => node.href));
    assert.equal(links.length, 54);
    assert.equal(new Set(links).size, 54);
  });
  await step(
    'returning from a later-page requirement restores previously visited page depth',
    async () => {
      await page.getByRole('link', { name: '分页需求 052', exact: true }).click();
      await page.getByRole('heading', { name: '分页需求 052', exact: true }).waitFor();
      await page.goBack({ waitUntil: 'networkidle' });
      await page.waitForFunction(
        () => document.querySelectorAll('#main .data-table tbody tr').length === 54,
      );
      await page.getByRole('link', { name: '分页需求 052', exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/app/work');
    },
  );
  await step(
    'a real empty filtered page with a cursor continues to matching requirements',
    async () => {
      const before = listPages.length;
      await go('/app/work?project=unassigned');
      await page.getByRole('link', { name: '分页需求 052', exact: true }).waitFor();
      const pages = listPages
        .slice(before)
        .filter((item) => new URLSearchParams(item.query).get('project') === 'unassigned');
      assert.ok(pages.length >= 2);
      assert.deepEqual(pages[0].items, []);
      assert.ok(pages[0].nextAfter);
      assert.equal(await page.locator('#main .data-table tbody tr').count(), 4);
    },
  );

  await step(
    'an empty filtered page with an unreadable history directory still reaches later readable requirements',
    async () => {
      const historyIssuePath = join(root, '.clinx/evidence');
      assert.equal(
        await absent(historyIssuePath),
        true,
        'The isolated fixture must not replace existing evidence',
      );
      await put(
        historyIssuePath,
        'Synthetic regular file where the optional history directory would be.',
      );
      cleanup.historyIssueRemoved = false;
      try {
        const before = listPages.length;
        await go('/app/work?project=unassigned');
        await page.getByRole('link', { name: '分页需求 052', exact: true }).waitFor();
        const pages = listPages
          .slice(before)
          .filter((item) => new URLSearchParams(item.query).get('project') === 'unassigned');
        assert.ok(
          pages.length >= 2,
          'An unreadable history root must not stop a valid continuation',
        );
        assert.deepEqual(pages[0].items, []);
        assert.ok(pages[0].nextAfter);
        assert.ok(
          pages[0].issuesCount > 0,
          'The real API must expose the injected directory-read issue',
        );
        assert.equal(await page.locator('#main .data-table tbody tr').count(), 4);
        await page
          .getByText('部分需求暂时不可读。已保留能确认的记录，可重新读取后继续。', { exact: true })
          .waitFor();
        const links = await page
          .locator('#main .data-table .title-link')
          .evaluateAll((nodes) => nodes.map((node) => node.href));
        assert.equal(new Set(links).size, 4);
      } finally {
        await rm(historyIssuePath, { force: true });
        assert.equal(await absent(historyIssuePath), true);
        cleanup.historyIssueRemoved = true;
      }
    },
  );

  await step(
    'creation dropped before the server retries the exact retained request only after an explicit action',
    async () => {
      const before = createRequests.length;
      const beforeTasks = (await readdir(join(root, 'clinx/tasks'))).length;
      const title = '创建请求中断恢复';
      const dialog = await openCreation(title);
      createFault = { mode: 'before', fired: false };
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      const pending = (await stored('create-work')).pending;
      assert.ok(createFault.fired);
      assert.equal(createRequests.length, before + 1);
      assert.deepEqual(createRequests[before], pending);
      assert.equal(
        await absent(join(root, 'clinx/tasks', pending.intake.id, 'contract.json')),
        true,
      );
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).click();
      const retry = dialog.getByRole('button', { name: '重试原创建', exact: true });
      await retry.waitFor();
      assert.equal(
        createRequests.length,
        before + 1,
        'Read reconciliation must not resend creation',
      );
      assert.deepEqual((await stored('create-work')).pending, pending);
      createFault = null;
      await retry.click();
      const saved = await finishCreation(title, pending.intake.id);
      assert.deepEqual(createRequests.slice(before), [pending, pending]);
      assert.equal(saved.id, pending.intake.id);
      assert.equal(saved.intake.text, pending.intake.text);
      assert.deepEqual(saved.sources, pending.intake.sources);
      assert.equal((await readdir(join(root, 'clinx/tasks'))).length, beforeTasks + 1);
    },
  );
  await step(
    'creation committed before a lost response is recovered without another POST',
    async () => {
      const before = createRequests.length;
      const title = '创建已保存回执恢复';
      const dialog = await openCreation(title);
      createFault = { mode: 'after', fired: false };
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      const pending = (await stored('create-work')).pending;
      assert.ok(createFault.fired && [200, 201].includes(createFault.status));
      assert.equal(
        await absent(join(root, 'clinx/tasks', pending.intake.id, 'contract.json')),
        false,
      );
      createFault = null;
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).click();
      await finishCreation(title, pending.intake.id);
      assert.deepEqual(createRequests.slice(before), [pending]);
    },
  );

  await creationIntentsAcrossTabs();

  const actual = '第二组件的说明需要补充失败后恢复步骤。';
  let firstFeedback;
  await step(
    'record-only feedback dropped before the server retries its original identity and content without execution',
    async () => {
      const before = feedbackRequests.length,
        blockedBefore = blockedWrites.length;
      const editor = await openFeedback(actual);
      feedbackFault = { mode: 'before', fired: false };
      await editor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
      await editor.getByRole('button', { name: '查看保存结果', exact: true }).waitFor();
      const key = 'feedback:change:' + candidate.id + ':second';
      const pending = (await stored(key)).pending;
      assert.ok(feedbackFault.fired);
      assert.equal(feedbackRequests.length, before + 1);
      assert.deepEqual(feedbackRequests[before], pending);
      assert.equal((await local('/api/product/work/change')).feedback.records.length, 0);
      await editor.getByRole('button', { name: '查看保存结果', exact: true }).click();
      const retry = editor.getByRole('button', { name: '重新保存反馈', exact: true });
      await retry.waitFor();
      assert.equal(feedbackRequests.length, before + 1);
      assert.ok(
        feedbackInspections.some((item) => item.id === pending.id),
        'Reconciliation must inspect the original feedback ID, not infer absence from a bounded list',
      );
      assert.deepEqual((await stored(key)).pending, pending);
      feedbackFault = null;
      await retry.click();
      await editor.getByRole('heading', { name: '修改建议已保存', exact: true }).waitFor();
      assert.deepEqual(feedbackRequests.slice(before), [pending, pending]);
      const saved = await savedFeedback(pending.id, pending);
      assert.equal(saved.detail.feedback.records.length, 1);
      assert.equal(await stored(key), null);
      assert.equal(
        blockedWrites.length,
        blockedBefore,
        'Record-only feedback cannot request execution',
      );
      firstFeedback = saved.record;
    },
  );
  await step(
    'feedback committed before a lost response is inspected without another POST',
    async () => {
      const before = feedbackRequests.length,
        blockedBefore = blockedWrites.length;
      const editor = await openFeedback('第二条反馈用于验证已保存但响应丢失的恢复。');
      feedbackFault = { mode: 'after', fired: false };
      await editor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
      await editor.getByRole('button', { name: '查看保存结果', exact: true }).waitFor();
      const pending = (await stored('feedback:change:' + candidate.id + ':second')).pending;
      assert.ok(feedbackFault.fired && [200, 201].includes(feedbackFault.status));
      assert.equal((await savedFeedback(pending.id, pending)).detail.feedback.records.length, 2);
      feedbackFault = null;
      await editor.getByRole('button', { name: '查看保存结果', exact: true }).click();
      await editor.getByRole('heading', { name: '修改建议已保存', exact: true }).waitFor();
      assert.deepEqual(feedbackRequests.slice(before), [pending]);
      assert.ok(
        feedbackInspections.some(
          (item) => item.id === pending.id && item.status === 200 && item.recordId === pending.id,
        ),
        'A lost acknowledgement must be recovered from the exact saved feedback',
      );
      assert.equal((await savedFeedback(pending.id, pending)).detail.feedback.records.length, 2);
      assert.equal(blockedWrites.length, blockedBefore);
    },
  );
  await step(
    'feedback links select the original digest and second component; device locator remains visible',
    async () => {
      await go('/app/work/change?view=feedback');
      const card = page.locator('.task-feedback-content article').filter({ hasText: actual });
      await card.getByRole('button', { name: '查看对应成果', exact: true }).click();
      await page.waitForURL(
        (url) => url.searchParams.get('candidate') === firstFeedback.report.resultContext.origin.id,
      );
      const url = new URL(page.url());
      assert.equal(url.searchParams.get('candidate'), firstFeedback.report.resultContext.origin.id);
      assert.equal(
        url.searchParams.get('candidateDigest'),
        firstFeedback.report.resultContext.origin.digest,
      );
      assert.equal(url.searchParams.get('component'), 'second');
      await page
        .locator('.result-reader')
        .getByRole('heading', { name: 'Second component document', exact: true })
        .waitFor();
      assert.equal(new URL(page.url()).searchParams.get('artifact'), 'second');
      assert.equal(new URL(page.url()).searchParams.get('component'), 'second');
      await page.getByText(deviceLocator, { exact: true }).waitFor();
    },
  );
  for (const mode of ['web-locks', 'indexeddb', 'mixed']) {
    await step('two-page feedback identity and late-response protection: ' + mode, () =>
      feedbackAcrossTabs(mode),
    );
  }
  await step(
    'home, list, and exact result have no document overflow at 390px and 1440px',
    async () => {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const [name, path] of [
          ['home', '/app'],
          ['list', '/app/work'],
          ['result', resultHref()],
        ]) {
          await go(path);
          await page.locator('#main .loading').waitFor({ state: 'hidden' });
          const dimensions = await page.evaluate(() => ({
            viewport: window.innerWidth,
            document: document.documentElement.scrollWidth,
            body: document.body.scrollWidth,
          }));
          assert.ok(
            dimensions.document <= dimensions.viewport + 1 &&
              dimensions.body <= dimensions.viewport + 1,
            name + ' overflow at ' + width + 'px: ' + JSON.stringify(dimensions),
          );
          await page.screenshot({
            path: join(artifacts, name + '-' + width + '.png'),
            fullPage: true,
          });
        }
      }
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(routeErrors, []);
    },
  );
  sourceInputsAfterSha256 = await snapshot();
  assert.deepEqual(
    sourceInputsAfterSha256,
    sourceInputsSha256,
    'Test inputs changed during validation',
  );
} catch (error) {
  failure = error.message;
  process.exitCode = 1;
  console.log('FAILED ' + failure);
} finally {
  listHold?.release.resolve();
  feedbackHold?.release.resolve();
  for (const [key, action] of [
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
    [
      'fixtureRemoved',
      async () => {
        if (root) {
          await rm(root, { recursive: true, force: true });
          assert.equal(await absent(root), true);
        }
      },
    ],
  ]) {
    try {
      await action();
      cleanup[key] = true;
    } catch (error) {
      cleanup.errors.push({ stage: key, error: error.message });
      process.exitCode = 1;
    }
  }
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        fixture: 'temporary synthetic workspace; real loopback HTTP; no model execution',
        browserRuntime,
        generatedAt: new Date().toISOString(),
        sourceInputsSha256,
        sourceInputsAfterSha256,
        passed: steps.filter((item) => item.passed).length,
        failed: steps.filter((item) => !item.passed).length,
        failure: failure ?? null,
        steps,
        pageErrors,
        externalRequests,
        blockedWrites,
        transportFaults,
        crossTabObservations,
        creationIntentObservations,
        feedbackOpenChecks,
        feedbackOpenFailures,
        routeErrors,
        feedbackInspections,
        listPages,
        requestCounts: {
          creation: createRequests.length,
          feedback: feedbackRequests.length,
          list: listPages.length,
        },
        requestInputSha256: {
          creation: createRequests.map((item) => hash(JSON.stringify(item))),
          feedback: feedbackRequests.map((item) => hash(JSON.stringify(item))),
        },
        realPersistence: true,
        faultInjection: 'transport failures only; no simulated success responses',
        cleanup,
      },
      null,
      2,
    ),
  );
  console.log('PRODUCT_RESILIENCE_REPORT ' + join(artifacts, 'report.json'));
}
