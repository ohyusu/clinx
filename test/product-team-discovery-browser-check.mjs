// Independent browser journeys for team discovery and list continuity.
// Uses one real temporary team service and a real local connection. Faults are
// explicitly injected at the HTTP boundary; no model or user workspace is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixture } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  addTeamCandidate,
  addTeamFeedback,
  addTeamMember,
  changeTeamResponsibility,
  createTeamRequirement,
  initTeamStore,
} from '../dist/team-store.js';
import { createProductProject } from '../dist/product-catalog.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = resolve(process.argv[3] || '.clinx/product-browser-acceptance/team-discovery');
await mkdir(artifacts, { recursive: true });
await rm(join(artifacts, 'failure.png'), { force: true });
const startedAt = new Date().toISOString();
const steps = [];
const pageErrors = [];
const externalRequests = [];
const workRequests = [];
const faults = [];
const contexts = [];
const titles = {
  owned: '跨页订单核对',
  handoff: '跨页交接处理',
  review: '跨页成果审阅',
  feedback: '跨页反馈修正',
  admin: '跨页维护事项',
  unassigned: '未归类资料整理',
};
const ids = Object.fromEntries(Object.keys(titles).map((key) => [key, 'z-' + key]));
const ownTitles = [titles.owned, titles.handoff, titles.feedback];
const rowSelector = '#main .data-table tbody tr td:first-child a.row-link';
const workRoute = /\/api\/team\/work(?:\?|$)/;
const members = {};
let store;
let localRoot;
let team;
let review;
let browser;
let page;
let authorPage;
let localPage;
let connectionId;
let project;
let fixtureCount = 0;

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolveValue) => {
    resolvePromise = resolveValue;
  });
  return { promise, resolve: resolvePromise };
}
async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out: ' + label)), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function step(name, operation) {
  try {
    await operation();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    const visibleText =
      page && !page.isClosed()
        ? await page
            .locator('#main')
            .innerText()
            .catch(() => '')
        : '';
    const pageState =
      page && !page.isClosed()
        ? await page
            .evaluate(
              (selector) => ({
                location: location.pathname + location.search,
                scrollY: window.scrollY,
                rows: document.querySelectorAll(selector).length,
                history: history.state,
              }),
              rowSelector,
            )
            .catch(() => null)
        : null;
    steps.push({
      name,
      passed: false,
      error: error.message,
      stack: error.stack,
      pageState,
      visibleText: visibleText.slice(0, 12000),
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function newPage(label) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  contexts.push(context);
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    ) {
      externalRequests.push({ label, origin: url.origin, path: url.pathname });
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  const result = await context.newPage();
  result.setDefaultTimeout(15000);
  result.on('pageerror', (error) => pageErrors.push({ label, message: error.message }));
  result.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/team/work') return;
    workRequests.push({
      label,
      query: Object.fromEntries(url.searchParams),
      method: request.method(),
    });
  });
  return result;
}
async function login(role, path = '/app') {
  const result = await newPage(role);
  page = result;
  await result.goto(team.origin + path, { waitUntil: 'networkidle' });
  await result.getByLabel('访问凭据', { exact: true }).fill(members[role].credential);
  await result.getByRole('button', { name: '连接', exact: true }).click();
  if (path === '/app')
    await result.getByRole('navigation', { name: '团队需求筛选', exact: true }).waitFor();
  else await result.getByRole('combobox', { name: '需求筛选', exact: true }).waitFor();
  return result;
}
async function rows(target = page) {
  return target.locator(rowSelector).allTextContents();
}
async function expectRows(expected, target = page) {
  await target.waitForFunction(
    ({ selector, expected }) => {
      const actual = [...document.querySelectorAll(selector)].map((node) => node.textContent);
      return actual.length === expected.length && expected.every((title) => actual.includes(title));
    },
    { selector: rowSelector, expected },
  );
  assert.deepEqual((await rows(target)).sort(), [...expected].sort());
}
async function waitRowCount(count, target = page) {
  await target.waitForFunction(
    ({ selector, count }) => document.querySelectorAll(selector).length === count,
    { selector: rowSelector, count },
  );
}
async function expectUniqueRows(target = page) {
  const hrefs = await target
    .locator(rowSelector)
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
  assert.equal(new Set(hrefs).size, hrefs.length, 'A requirement must appear only once');
}
async function readTeam(path, target = page) {
  const response = await target.evaluate(async (path) => {
    const token = sessionStorage.getItem('clinx-product-team-access') || '';
    const result = await fetch(path, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      cache: 'no-store',
      credentials: 'same-origin',
    });
    return { status: result.status, value: await result.json() };
  }, path);
  assert.equal(response.status, 200);
  return response.value;
}
async function goList(path, target = page, origin = team.origin) {
  page = target;
  await target.goto(origin + path, { waitUntil: 'networkidle' });
  await target.getByRole('searchbox', { name: '搜索团队需求', exact: true }).waitFor();
}
async function search(value, target = page) {
  const result = target.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/team/work' && (url.searchParams.get('q') || '') === value.trim();
  });
  await target.getByRole('searchbox', { name: '搜索团队需求', exact: true }).fill(value);
  await target.getByRole('searchbox', { name: '搜索团队需求', exact: true }).press('Enter');
  assert.equal((await result).status(), 200);
}
async function selectView(value, target = page, label = '需求筛选') {
  const picker = target.getByRole('combobox', { name: label, exact: true });
  if ((await picker.inputValue()) === value) return;
  const result = target.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/team/work' && (url.searchParams.get('view') || 'all') === value;
  });
  await picker.selectOption(value);
  assert.equal((await result).status(), 200);
}
async function addRequirement(key, title, owner) {
  const id = ids[key] || key;
  await createTeamRequirement(store, members.author.credential, {
    requestId: randomUUID(),
    requirement: {
      id,
      title,
      outcome: 'A synthetic item for discovery and exact list navigation.',
      acceptance: ['The correct requirement can be found without knowing an internal ID.'],
    },
  });
  fixtureCount++;
  if (owner) {
    await changeTeamResponsibility(store, members[owner].credential, id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      responsibility: { action: 'claim', reason: 'Synthetic browser fixture ownership.' },
    });
  }
  return id;
}
async function appendRecovery(target, path, origin, label) {
  page = target;
  await goList(path, target, origin);
  await waitRowCount(50, target);
  const original = await rows(target);
  const requested = [];
  const retryStarted = deferred();
  const releaseRetry = deferred();
  let inFlight = 0;
  let maxInFlight = 0;
  const intercept = async (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('cursor')) return route.continue();
    requested.push(Object.fromEntries(url.searchParams));
    if (requested.length === 1) {
      faults.push({ scenario: label, kind: 'append-503' });
      return route.fulfill({
        status: 503,
        json: { error: { code: 'controlled_outage', message: '受控追加读取故障，请重试。' } },
      });
    }
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    retryStarted.resolve();
    try {
      await releaseRetry.promise;
      const response = await route.fetch();
      await route.fulfill({ response });
    } finally {
      inFlight--;
    }
  };
  await target.route(workRoute, intercept);
  try {
    await target.getByRole('button', { name: '加载更多需求', exact: true }).click();
    await target.getByRole('button', { name: '重试加载', exact: true }).waitFor();
    assert.deepEqual(await rows(target), original, 'An append error must preserve the first page');
    await target.getByRole('button', { name: '重试加载', exact: true }).evaluate((button) => {
      button.click();
      button.click();
    });
    await within(retryStarted.promise, label + ' retry request');
    assert.equal(requested.length, 2, 'The repeated click must not start a second request');
    assert.deepEqual(requested[1], requested[0], 'Retry must reuse the same filters and cursor');
    releaseRetry.resolve();
    await waitRowCount(fixtureCount, target);
    assert.equal(requested.length, 2, 'One failed read and one retry are sufficient');
    assert.equal(maxInFlight, 1);
    await expectUniqueRows(target);
    assert.equal(
      await target.getByRole('button', { name: '加载更多需求', exact: true }).isVisible(),
      false,
    );
  } finally {
    releaseRetry.resolve();
    await target.unroute(workRoute, intercept);
  }
}

try {
  store = await realpath(await mkdtemp(join(tmpdir(), 'clinx-discovery-team-')));
  localRoot = await realpath(await fixture());
  const workspace = await initTeamStore(store, { name: '独立列表验收团队' });
  for (const [id, name, role] of [
    ['admin', '维护负责人', 'maintainer'],
    ['author', '深页负责人甲', 'contributor'],
    ['peer', '协作负责人乙', 'contributor'],
    ['reviewer', '独立审阅者', 'reviewer'],
    ['viewer', '只读观察者', 'viewer'],
  ]) {
    members[id] = await addTeamMember(store, { id, name, role });
  }
  const fillerIds = [];
  for (let index = 0; index < 60; index++) {
    const id = 'a-' + String(index).padStart(3, '0');
    fillerIds.push(await addRequirement(id, '常规事项 ' + String(index).padStart(3, '0')));
  }
  await addRequirement('owned', titles.owned, 'author');
  await addRequirement('handoff', titles.handoff, 'peer');
  await changeTeamResponsibility(store, members.peer.credential, ids.handoff, {
    requestId: randomUUID(),
    expectedRevision: 2,
    responsibility: { action: 'offer', toMemberId: 'author', reason: 'Synthetic pending handoff.' },
  });
  await addRequirement('review', titles.review, 'peer');
  await addTeamCandidate(store, members.peer.credential, ids.review, {
    requestId: randomUUID(),
    expectedRevision: 2,
    candidate: {
      id: 'synthetic-review',
      requirementRevision: 1,
      sourceRevision: 'synthetic-source-v1',
      artifactRevision: 'synthetic-artifact-v1',
      url: 'https://example.invalid/synthetic-result',
      summary: 'Synthetic candidate used only to exercise the team review list.',
      sha256: 'a'.repeat(64),
    },
  });
  await addRequirement('feedback', titles.feedback, 'author');
  await addTeamFeedback(store, members.reviewer.credential, ids.feedback, {
    requestId: randomUUID(),
    expectedRevision: 2,
    feedback: { requirementRevision: 1, text: 'Synthetic open feedback for list discovery.' },
  });
  await addRequirement('admin', titles.admin, 'admin');
  await addRequirement('unassigned', titles.unassigned);
  const access = { mode: 'team', credential: members.admin.credential, space: workspace.id };
  await createProductProject(
    store,
    { requestId: randomUUID(), project: { name: '日常事项', workIds: fillerIds } },
    access,
  );
  project = (
    await createProductProject(
      store,
      {
        requestId: randomUUID(),
        project: {
          name: '订单协作',
          workIds: [ids.owned, ids.handoff, ids.review, ids.feedback, ids.admin],
        },
      },
      access,
    )
  ).project;
  team = await startTeamServer(store, { port: 0 });
  const credentialFile = join(localRoot, '.discovery-member');
  await writeFile(credentialFile, members.author.credential, { mode: 0o600 });
  await chmod(credentialFile, 0o600);
  const connection = {
    id: randomUUID(),
    name: '独立本地连接',
    origin: team.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(localRoot, connection);
  await saveTeamConnection(localRoot, connection, connectionPreview.digest);
  connectionId = connection.id;
  const linkInput = {
    id: randomUUID(),
    connectionId,
    requirementId: ids.owned,
    taskId: 'change',
    mode: 'existing',
  };
  const linkPreview = await previewTeamLink(localRoot, linkInput);
  await saveTeamLink(localRoot, linkInput, linkPreview.digest);
  review = await startReview(localRoot, undefined, {
    allowTaskWrites: true,
    allowTeamWrites: true,
    allowWorkspaceSetup: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  authorPage = await login('author');
  page = authorPage;

  await step(
    'project, keyword and owner queries find real matches beyond the first 50 requirements',
    async () => {
      const initial = await readTeam('/api/team/work?limit=50&view=all');
      assert.equal(initial.items.length, 50);
      assert.ok(initial.nextCursor);
      for (const id of Object.values(ids)) {
        assert.equal(
          initial.items.some((row) => row.requirement.id === id),
          false,
        );
      }
      await goList('/app/team/requirements?project=' + project.id);
      await expectRows([
        titles.owned,
        titles.handoff,
        titles.review,
        titles.feedback,
        titles.admin,
      ]);
      await goList('/app/team/requirements');
      await search(titles.owned);
      await expectRows([titles.owned]);
      await search('深页负责人甲');
      await page.getByRole('link', { name: titles.feedback, exact: true }).waitFor();
      const ownerMatches = await rows();
      assert.ok(ownerMatches.includes(titles.owned));
      assert.ok(ownerMatches.includes(titles.feedback));
      assert.ok(ownerMatches.every((title) => ownTitles.includes(title)));
    },
  );

  await step(
    'home follows actual responsibility while all, reviewer and read-only views remain explicit',
    async () => {
      await page.goto(team.origin + '/app', { waitUntil: 'networkidle' });
      const filters = page.getByRole('navigation', { name: '团队需求筛选', exact: true });
      await page
        .locator('[data-work-id="' + ids.handoff + '"]')
        .getByText('待你接手', { exact: true })
        .waitFor();
      await page
        .locator('[data-work-id="' + ids.feedback + '"]')
        .getByText('有待处理反馈', { exact: true })
        .waitFor();
      assert.ok((await page.locator('.home-work-row').count()) <= 4);
      await filters.getByRole('link', { name: '我负责的', exact: true }).click();
      await expectRows(ownTitles);
      assert.equal(
        await page.getByRole('combobox', { name: '需求筛选', exact: true }).inputValue(),
        'mine',
      );
      await selectView('all');
      await waitRowCount(50);
      assert.equal(new URL(page.url()).pathname, '/app/team/requirements');
      assert.equal(new URL(page.url()).searchParams.get('view'), 'all');
      await page.reload({ waitUntil: 'networkidle' });
      await waitRowCount(50);
      assert.equal(
        await page.getByRole('combobox', { name: '需求筛选', exact: true }).inputValue(),
        'all',
      );
      await page.goto(team.origin + '/app', { waitUntil: 'networkidle' });
      await page.locator('[data-work-id="' + ids.handoff + '"]').waitFor();
      await page.locator('.sidebar').getByRole('link', { name: '全部需求', exact: true }).click();
      await waitRowCount(50);
      assert.equal(
        await page.getByRole('combobox', { name: '需求筛选', exact: true }).inputValue(),
        'all',
      );
      const adminPage = await login('admin');
      await adminPage
        .getByRole('navigation', { name: '团队需求筛选', exact: true })
        .getByRole('link', { name: '我负责的', exact: true })
        .click();
      await expectRows([titles.admin], adminPage);
      const reviewerPage = await login('reviewer');
      await reviewerPage
        .locator('[data-work-id="' + ids.review + '"]')
        .getByRole('link', { name: '审阅成果', exact: true })
        .waitFor();
      await reviewerPage
        .getByRole('navigation', { name: '团队需求筛选', exact: true })
        .getByRole('link', { name: '待我审阅', exact: true })
        .click();
      assert.equal(
        await reviewerPage.getByRole('combobox', { name: '需求筛选', exact: true }).inputValue(),
        'review',
      );
      await expectRows([titles.review], reviewerPage);
      const viewerPage = await login('viewer');
      assert.match(await viewerPage.locator('#main').innerText(), /只读/);
      assert.equal(await viewerPage.getByLabel('你想完成什么', { exact: true }).isVisible(), false);
      await viewerPage
        .getByRole('navigation', { name: '团队需求筛选', exact: true })
        .getByRole('link', { name: '团队全部需求', exact: true })
        .click();
      assert.equal(
        await viewerPage.getByRole('combobox', { name: '需求筛选', exact: true }).inputValue(),
        'all',
      );
      await waitRowCount(50, viewerPage);
      for (const name of ['创建需求', '新建需求', '开始新目标']) {
        const create = viewerPage.getByRole('button', { name, exact: true });
        for (let index = 0; index < (await create.count()); index++) {
          assert.ok(
            !(await create.nth(index).isVisible()) || (await create.nth(index).isDisabled()),
          );
        }
      }
      page = authorPage;
    },
  );

  await step(
    'search and view changes survive detail navigation, browser back and refresh',
    async () => {
      await goList('/app/team/requirements?project=' + project.id, authorPage);
      await search('跨页');
      await selectView('mine');
      await expectRows(ownTitles);
      const listUrl = new URL(page.url());
      assert.equal(listUrl.searchParams.get('q'), '跨页');
      assert.equal(listUrl.searchParams.get('view'), 'mine');
      assert.equal(listUrl.searchParams.get('project'), project.id);
      await page.getByRole('link', { name: titles.owned, exact: true }).click();
      await page.getByRole('heading', { name: titles.owned, exact: true }).waitFor();
      await page.goBack();
      await expectRows(ownTitles);
      assert.equal(
        new URL(page.url()).pathname + new URL(page.url()).search,
        listUrl.pathname + listUrl.search,
      );
      assert.equal(
        await page.getByRole('searchbox', { name: '搜索团队需求', exact: true }).inputValue(),
        '跨页',
      );
      await page.reload({ waitUntil: 'networkidle' });
      await expectRows(ownTitles);
    },
  );

  await step(
    'an append outage preserves results and retries the same cursor without overlapping requests',
    async () => {
      await appendRecovery(authorPage, '/app/team/requirements', team.origin, 'team');
    },
  );

  await step(
    'returning from a deep result restores loaded depth, selected query and scroll position',
    async () => {
      page = authorPage;
      await page
        .getByRole('link', { name: titles.unassigned, exact: true })
        .scrollIntoViewIfNeeded();
      const scrollY = await page.evaluate(() => window.scrollY);
      assert.ok(scrollY > 0);
      await page.getByRole('link', { name: titles.unassigned, exact: true }).click();
      await page.getByRole('heading', { name: titles.unassigned, exact: true }).waitFor();
      await page.goBack();
      await waitRowCount(fixtureCount);
      await page.waitForFunction(() => window.scrollY > 0);
      await expectUniqueRows();
      assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - scrollY) < 160);
    },
  );

  await step(
    'Back and Forward preserve a newly scrolled list without entering a result detail',
    async () => {
      page = authorPage;
      // A new explicit view entry starts at page one; reloading the previous
      // identical URL correctly retains its two-page history from the prior step.
      await goList('/app/team/requirements?view=all');
      await waitRowCount(50);
      await page.locator(rowSelector).nth(42).scrollIntoViewIfNeeded();
      const firstPosition = await page.evaluate(() => window.scrollY);
      assert.ok(firstPosition > 0);
      await page.locator('.sidebar').getByRole('link', { name: '项目', exact: true }).click();
      await page.waitForURL((url) => url.pathname === '/app/projects');
      await page.locator('#main').getByRole('heading', { name: '项目', exact: true }).waitFor();
      await page.goBack();
      await waitRowCount(50);
      await page.waitForFunction(
        (expected) => Math.abs(window.scrollY - expected) < 160,
        firstPosition,
      );
      await page.locator(rowSelector).nth(14).scrollIntoViewIfNeeded();
      const nextPosition = await page.evaluate(() => window.scrollY);
      assert.ok(Math.abs(nextPosition - firstPosition) > 500);
      await page.waitForTimeout(250);
      await page.goForward();
      await page.waitForURL((url) => url.pathname === '/app/projects');
      await page.locator('#main').getByRole('heading', { name: '项目', exact: true }).waitFor();
      await page.goBack();
      await waitRowCount(50);
      await page.waitForFunction(
        (expected) => Math.abs(window.scrollY - expected) < 160,
        nextPosition,
      );
      await expectUniqueRows();
    },
  );

  await step(
    'a cancelled restart after a 409 discards the old cursor when the user continues',
    async () => {
      page = authorPage;
      await goList('/app/team/requirements');
      await waitRowCount(50);
      const original = await rows();
      const requests = [];
      const restartStarted = deferred();
      const releaseRestart = deferred();
      const restartFinished = deferred();
      const continued = deferred();
      let oldCursor;
      const intercept = async (route) => {
        const url = new URL(route.request().url());
        const query = Object.fromEntries(url.searchParams);
        requests.push(query);
        if (requests.length === 1) {
          oldCursor = url.searchParams.get('cursor');
          assert.ok(oldCursor);
          await route.fulfill({
            status: 409,
            json: {
              error: {
                code: 'query_changed',
                message: '受控查询版本变化，请重新查找。',
              },
            },
          });
          return;
        }
        if (requests.length === 2) {
          assert.equal(url.searchParams.has('cursor'), false);
          restartStarted.resolve();
          await releaseRestart.promise;
          await route.abort('aborted').catch(() => {});
          restartFinished.resolve();
          return;
        }
        continued.resolve(query);
        await route.continue();
      };
      await page.route(workRoute, intercept);
      try {
        await page.getByRole('button', { name: '加载更多需求', exact: true }).click();
        await page.getByRole('button', { name: '重新查找', exact: true }).waitFor();
        assert.deepEqual(await rows(), original);
        await page.getByRole('button', { name: '重新查找', exact: true }).click();
        await within(restartStarted.promise, 'new first page after query conflict');
        await page.getByRole('button', { name: '停止查找', exact: true }).click();
        await page.getByRole('button', { name: '继续查找', exact: true }).waitFor();
        releaseRestart.resolve();
        await within(restartFinished.promise, 'cancelled first-page request cleanup');
        await page.getByRole('button', { name: '继续查找', exact: true }).click();
        const nextQuery = await within(continued.promise, 'continuation after cancelled restart');
        assert.equal(
          Object.hasOwn(nextQuery, 'cursor'),
          false,
          'Do not resume the rejected old cursor',
        );
        await waitRowCount(50);
        await page.getByRole('button', { name: '加载更多需求', exact: true }).waitFor();
        assert.equal(requests.length, 3);
        assert.deepEqual(await rows(), original);
        faults.push({
          scenario: 'cancelled-query-reset',
          kind: 'append-409-then-cancel-first-page',
          requests: requests.map((query) => ({
            ...query,
            cursor: query.cursor ? '<present>' : null,
          })),
        });
      } finally {
        releaseRestart.resolve();
        await page.unroute(workRoute, intercept);
      }
    },
  );

  await step(
    'an incomplete empty scan remains pending, can pause and resumes to a real matching result',
    async () => {
      page = authorPage;
      await goList('/app/team/requirements');
      const cursor = 'controlled-empty-scan-cursor';
      const cursorStarted = deferred();
      const releaseCursor = deferred();
      const cursorFinished = deferred();
      let realResult;
      let cursorRequests = 0;
      const intercept = async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.get('q') !== titles.owned) return route.continue();
        if (!url.searchParams.has('cursor')) {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          realResult = await response.json();
          assert.equal(realResult.items[0].requirement.id, ids.owned);
          faults.push({ scenario: 'partial-empty-scan', kind: 'synthetic-incomplete-read' });
          return route.fulfill({
            status: 200,
            json: {
              ...realResult,
              items: [],
              nextCursor: cursor,
              coverage: { scanned: 1, complete: false },
            },
          });
        }
        assert.equal(url.searchParams.get('cursor'), cursor);
        cursorRequests++;
        if (cursorRequests === 1) {
          cursorStarted.resolve();
          await releaseCursor.promise;
          await route.abort('aborted').catch(() => {});
          cursorFinished.resolve();
          return;
        }
        await route.fulfill({ status: 200, json: realResult });
      };
      await page.route(workRoute, intercept);
      try {
        await search(titles.owned);
        await within(cursorStarted.promise, 'automatic continuation of an incomplete empty scan');
        assert.doesNotMatch(
          await page.locator('#main').innerText(),
          /当前筛选下没有需求|当前没有符合条件|项目还没有关联|从一个明确的交付需求开始/,
        );
        await page.getByRole('button', { name: '停止查找', exact: true }).click();
        await page.getByRole('button', { name: '继续查找', exact: true }).waitFor();
        releaseCursor.resolve();
        await within(cursorFinished.promise, 'cancelled scan response cleanup');
        await page.getByRole('button', { name: '继续查找', exact: true }).click();
        await expectRows([titles.owned]);
        assert.equal(cursorRequests, 2);
      } finally {
        releaseCursor.resolve();
        await page.unroute(workRoute, intercept);
      }
    },
  );

  await step('a slow previous query cannot overwrite a newer completed search', async () => {
    page = authorPage;
    await goList('/app/team/requirements');
    const entered = deferred();
    const release = deferred();
    const finished = deferred();
    const intercept = async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('q') !== titles.owned) return route.continue();
      const response = await route.fetch();
      entered.resolve();
      await release.promise;
      await route.fulfill({ response }).catch(() => {});
      finished.resolve();
    };
    await page.route(workRoute, intercept);
    try {
      const searchbox = page.getByRole('searchbox', { name: '搜索团队需求', exact: true });
      await searchbox.fill(titles.owned);
      await searchbox.press('Enter');
      await within(entered.promise, 'held previous query');
      await search(titles.unassigned);
      await expectRows([titles.unassigned]);
      release.resolve();
      await within(finished.promise, 'late query delivery or cancellation');
      await page.evaluate(
        () =>
          new Promise((resolveValue) => {
            requestAnimationFrame(() => requestAnimationFrame(resolveValue));
          }),
      );
      await expectRows([titles.unassigned]);
      assert.equal(new URL(page.url()).searchParams.get('q'), titles.unassigned);
      faults.push({ scenario: 'query-order', kind: 'delayed-previous-response' });
    } finally {
      release.resolve();
      await page.unroute(workRoute, intercept);
    }
  });

  await step(
    'the local connection searches the full remote collection and isolates genuinely linked work',
    async () => {
      localPage = await newPage('local');
      page = localPage;
      await page.goto(
        review.origin + '/app/team/work?connectionId=' + connectionId + new URL(review.url).hash,
        { waitUntil: 'networkidle' },
      );
      await page.getByRole('combobox', { name: '需求视图', exact: true }).waitFor();
      await waitRowCount(50);
      await search(titles.owned);
      await expectRows([titles.owned]);
      await search('');
      await selectView('linked', localPage, '需求视图');
      await expectRows([titles.owned]);
      await page.getByRole('link', { name: '继续本地工作', exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('connectionId'), connectionId);
      await selectView('mine', localPage, '需求视图');
      await expectRows(ownTitles);
      const before = new URL(page.url());
      await page.getByRole('link', { name: titles.handoff, exact: true }).click();
      await page.getByRole('heading', { name: titles.handoff, exact: true }).waitFor();
      await page.goBack();
      await expectRows(ownTitles);
      assert.equal(new URL(page.url()).search, before.search);
    },
  );

  await step(
    'local proxy append failures retain records and recover the original query without duplicate rows',
    async () => {
      await appendRecovery(
        localPage,
        '/app/team/work?connectionId=' + connectionId,
        review.origin,
        'local-proxy',
      );
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(externalRequests, []);
    },
  );
  await step(
    'a remote 401 retains local results and offers connection repair without an automatic reload loop',
    async () => {
      page = localPage;
      const query = new URLSearchParams({ connectionId, q: '常规事项' });
      await goList('/app/team/work?' + query, localPage, review.origin);
      await waitRowCount(50);
      const original = await rows();
      const beforeUrl = page.url();
      let rejectedRequests = 0;
      const intercept = async (route) => {
        rejectedRequests++;
        await route.fulfill({
          status: 401,
          json: {
            error: {
              code: 'unauthorized',
              message: '受控远端凭据失效；本地服务及连接目录仍可读取。',
            },
          },
        });
      };
      await page.route(workRoute, intercept);
      try {
        await page.getByRole('button', { name: '加载更多需求', exact: true }).click();
        const repair = page.getByRole('link', { name: '检查团队连接', exact: true });
        await repair.waitFor();
        assert.deepEqual(await rows(), original);
        assert.equal(page.url(), beforeUrl);
        assert.equal(
          await page.getByRole('searchbox', { name: '搜索团队需求', exact: true }).inputValue(),
          '常规事项',
        );
        const repairUrl = new URL(await repair.getAttribute('href'), page.url());
        assert.equal(repairUrl.origin, review.origin);
        assert.equal(repairUrl.pathname, '/app/team');
        // A bounded quiet window detects the prior refresh feedback loop. This
        // is explicitly an observation window, not a claim about indefinite uptime.
        await page.waitForTimeout(750);
        assert.equal(rejectedRequests, 1, 'A remote authentication error must not auto-refresh');
        assert.deepEqual(await rows(), original);
        faults.push({
          scenario: 'local-remote-auth',
          kind: 'remote-work-401',
          rejectedRequests,
          observationMs: 750,
        });
      } finally {
        await page.unroute(workRoute, intercept);
      }
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(externalRequests, []);
    },
  );
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        startedAt,
        completedAt: new Date().toISOString(),
        scope:
          'Isolated synthetic team and local connection; no model execution or real business trial.',
        fixtureCount,
        projects: project ? 2 : 0,
        identities: Object.keys(members).length,
        steps,
        pageErrors,
        externalRequests,
        faults,
        workRequests,
      },
      null,
      2,
    ) + '\n',
  );
  console.log('TEAM_DISCOVERY_ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
  await browser?.close();
  await review?.stop();
  await team?.close();
  if (localRoot) await rm(localRoot, { recursive: true, force: true });
  if (store) await rm(store, { recursive: true, force: true });
}
