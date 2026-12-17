// Product entry and navigation regressions. All data is isolated and synthetic.
// No model, host connection, business check, or external request is admitted.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import {
  createProductProject,
  readProductProject,
  updateProductProject,
} from '../dist/product-catalog.js';
import { initTeamStore, addTeamMember, getTeamRequirement } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-experience-050/entry');
await mkdir(artifacts, { recursive: true });
const root = await realpath(await fixture());
const errors = [],
  external = [],
  dispatches = [],
  workReads = [],
  workReadFailures = [],
  creations = [],
  teamCreations = [],
  assignments = [],
  registrations = [],
  steps = [];
const fixturePaths = { workspace: root };
const cleanupResults = [],
  cleanupFailures = [];
let journeyFailure;
const writeFixturePaths = () =>
  writeFile(join(artifacts, 'fixture-paths.json'), JSON.stringify(fixturePaths, null, 2) + '\n', {
    mode: 0o600,
  });
async function cleanup(name, action, acceptsClosedServer = false) {
  try {
    await action();
    cleanupResults.push({ name, passed: true });
    return true;
  } catch (error) {
    if (acceptsClosedServer && error?.code === 'ERR_SERVER_NOT_RUNNING') {
      cleanupResults.push({ name, passed: true, alreadyClosed: true });
      return true;
    }
    cleanupFailures.push(error);
    cleanupResults.push({
      name,
      passed: false,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
let review, browser, page;
const titles = { order: '订单导出优化', report: '结算记录整理', created: '新建需求动线验证' };
const outcome = '在订单列表增加导出入口，按当前筛选条件生成文件。';
let projects;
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
      text: page ? (await page.locator('body').innerText()).slice(0, 12000) : '',
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function shot(name) {
  await page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true });
}
const go = (path) => page.goto(review.origin + path, { waitUntil: 'networkidle' });
try {
  await writeFixturePaths();
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    title: titles.order,
    outcome,
  });
  await json(join(root, 'clinx/tasks/report/contract.json'), {
    ...contract(),
    id: 'report',
    title: titles.report,
    outcome: '整理结算字段，形成便于核对的说明。',
  });
  projects = [
    (
      await createProductProject(root, {
        requestId: randomUUID(),
        project: {
          name: '订单项目 · 隔离测试',
          description: '仅用于界面与动线验证',
          sourceIds: ['main'],
          workIds: ['change'],
        },
      })
    ).project,
    (
      await createProductProject(root, {
        requestId: randomUUID(),
        project: {
          name: '结算项目 · 隔离测试',
          sourceIds: ['main'],
          workIds: ['report'],
        },
      })
    ).project,
  ];
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 813 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === review.origin && request.method() === 'POST') {
      if (url.pathname === '/api/product/work') creations.push(request.postDataJSON());
      if (url.pathname === '/api/team/requirements') teamCreations.push(request.postDataJSON());
      if (url.pathname === '/api/product/assignments') assignments.push(request.postDataJSON());
      if (url.pathname.startsWith('/api/source-registrations'))
        registrations.push({ path: url.pathname, input: request.postDataJSON() });
    }
    if (url.origin === review.origin && url.pathname === '/api/product/work') {
      workReads.push(url.pathname + url.search);
    }
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.origin === review.origin &&
      url.pathname === '/api/product/work' &&
      response.status() >= 400
    ) {
      workReadFailures.push({ path: url.pathname + url.search, status: response.status() });
    }
  });
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) {
      external.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (
      request.method() === 'POST' &&
      /\/(host-turns|deliveries|host-sessions|local-host|host-connections|execute)$/.test(
        url.pathname,
      )
    ) {
      dispatches.push(url.pathname);
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"Synthetic fixture forbids execution"}',
      });
    }
    return route.continue();
  });
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });
  await step(
    'home is an actionable entry with real recent work, rather than a duplicate filter table',
    async () => {
      await page.getByRole('heading', { name: '继续你的工作', exact: true }).waitFor();
      const continuedWork = page.getByRole('region', { name: '继续工作', exact: true });
      await continuedWork.getByRole('link', { name: titles.order, exact: true }).waitFor();
      const workIds = await continuedWork
        .locator('.work-card[data-work-id]')
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.workId));
      assert.equal(workIds.length, 2);
      assert.equal(
        new Set(workIds).size,
        workIds.length,
        'each work appears once in the home list',
      );
      assert.equal(await page.locator('#main .data-table').count(), 0);
      assert.equal(await page.locator('.home-project-card').count(), 0);
      assert.equal(
        await page
          .locator('.topbar')
          .getByRole('button', { name: '开始新目标', exact: true })
          .count(),
        0,
        'the home editor is the single normal start surface',
      );
      assert.equal(
        await page.locator('.home-section-error').count(),
        0,
        'Healthy home must not show a request failure',
      );
      assert.equal(
        workReads.length,
        1,
        'The unified continued-work list uses one bounded list read',
      );
      assert.deepEqual(workReadFailures, []);
      assert.equal(new URL(page.url()).pathname, '/app');
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
      await shot('home-dark-desktop');
    },
  );
  await step('appearance changes persist without modifying workspace data', async () => {
    await page.getByRole('button', { name: '切换为浅色模式', exact: true }).click();
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await shot('home-light-desktop');
    await page.getByRole('button', { name: '切换为深色模式', exact: true }).click();
  });
  const goal = titles.created + '\n请为订单导出增加可读的失败提示，并保留当前筛选条件。';
  await step(
    'home and the project start entry use the same editor without auto-submitting',
    async () => {
      const before = { creations: creations.length, assignments: assignments.length };
      const input = page.getByLabel('你想完成什么', { exact: true });
      await input.fill(goal);
      await page.waitForFunction((goal) => {
        const key = Object.keys(localStorage).find((key) => key.endsWith(':home-intent'));
        return key && JSON.parse(localStorage.getItem(key)).detail === goal;
      }, goal);
      const originalInput = await input.elementHandle();
      await page.getByRole('button', { name: '开始新目标', exact: true }).click();
      assert.equal(
        await input.evaluate((node, original) => node === original, originalInput),
        true,
      );
      assert.equal(await input.evaluate((node) => document.activeElement === node), true);
      assert.equal(await input.inputValue(), goal);
      await originalInput.dispose();
      await go('/app/projects/' + projects[0].id);
      await page
        .locator('.topbar')
        .getByRole('button', { name: '开始新目标', exact: true })
        .click();
      await page.getByRole('form', { name: '开始一项新工作', exact: true }).waitFor();
      await page.waitForFunction(() => {
        const url = new URL(location.href);
        const input = document.querySelector('textarea[aria-label="你想完成什么"]');
        return (
          url.pathname === '/app' &&
          !url.searchParams.has('compose') &&
          document.activeElement === input
        );
      });
      assert.equal(new URL(page.url()).pathname, '/app');
      assert.equal(new URL(page.url()).searchParams.has('compose'), false);
      assert.equal(await input.inputValue(), goal);
      assert.equal(await input.evaluate((node) => document.activeElement === node), true);
      assert.equal(
        await page.getByLabel('新需求所属项目', { exact: true }).inputValue(),
        projects[0].id,
      );
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(creations.length, before.creations);
      assert.equal(assignments.length, before.assignments);
      assert.deepEqual(dispatches, []);
    },
  );

  await step(
    'home preserves an unfinished intent across navigation and carries its exact project into creation',
    async () => {
      await page.getByLabel('你想完成什么', { exact: true }).fill(goal);
      await page.getByLabel('新需求所属项目', { exact: true }).selectOption(projects[0].id);
      await page.locator('.sidebar').getByRole('link', { name: '全部需求', exact: true }).click();
      await page.locator('.sidebar').getByRole('link', { name: '我的工作', exact: true }).click();
      await page.getByRole('heading', { name: '继续你的工作', exact: true }).waitFor();
      assert.equal(await page.getByLabel('你想完成什么', { exact: true }).inputValue(), goal);
      assert.equal(
        await page.getByLabel('新需求所属项目', { exact: true }).inputValue(),
        projects[0].id,
      );
      const before = { creations: creations.length, assignments: assignments.length };
      await page.getByRole('button', { name: '开始处理', exact: true }).click();
      const confirmation = page.getByRole('dialog');
      await confirmation.getByLabel('使用项目背景与交付要求', { exact: true }).waitFor();
      assert.equal(
        creations.length,
        before.creations,
        'project context is shown before any creation',
      );
      assert.ok((await confirmation.innerText()).includes(projects[0].description));
      await confirmation.getByRole('button', { name: '开始处理', exact: true }).click();
      await page.getByRole('heading', { name: titles.created, exact: true }).waitFor();
      await page.getByRole('button', { name: '重新核对连接', exact: true }).waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
      const createdId = new URL(page.url()).pathname.split('/').at(-1);
      const saved = JSON.parse(
        await readFile(join(root, 'clinx/tasks', createdId, 'contract.json'), 'utf8'),
      );
      assert.equal(saved.title, titles.created);
      assert.ok(saved.intake.text.includes(goal));
      assert.equal(creations.length, before.creations + 1);
      assert.equal(assignments.length, before.assignments + 1);
      assert.equal(creations.at(-1).intake.id, createdId);
      assert.equal(assignments.at(-1).workId, createdId);
      assert.equal(assignments.at(-1).projectId, projects[0].id);
      await shot('create-from-home-desktop');
      assert.deepEqual(dispatches, []);
    },
  );
  await step(
    'project opens directly to its own real requirements and keeps settings secondary',
    async () => {
      await go('/app/projects/' + projects[0].id);
      await page.getByRole('heading', { name: projects[0].name, exact: true }).waitFor();
      const list = page.locator('.project-workspace');
      await list.getByRole('link', { name: titles.order, exact: true }).waitFor();
      await list.getByRole('link', { name: titles.created, exact: true }).waitFor();
      assert.equal(await list.getByRole('link', { name: titles.report, exact: true }).count(), 0);
      assert.equal(await page.getByRole('heading', { name: '本机工程', exact: true }).count(), 0);
      await shot('project-requirements-desktop');
      await page
        .getByRole('navigation', { name: '项目分区' })
        .getByRole('link', { name: '项目设置', exact: true })
        .click();
      await page.getByRole('heading', { name: '本机工程', exact: true }).waitFor();
      await page
        .getByRole('navigation', { name: '项目分区' })
        .getByRole('link', { name: '需求', exact: true })
        .click();
      await list.getByRole('link', { name: titles.order, exact: true }).waitFor();
    },
  );
  await step(
    'global search opens a real requirement from results and keeps the prior project return',
    async () => {
      await page.getByRole('button', { name: '搜索需求', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('searchbox', { name: '搜索关键词', exact: true }).fill('结算');
      const result = dialog.locator('.search-result').filter({ hasText: titles.report });
      await result.waitFor();
      assert.equal(await dialog.locator('.search-result').count(), 1);
      await result.click();
      await page.getByRole('heading', { name: titles.report, exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/app/work/report');
      assert.equal(await page.locator('.app-shell').getAttribute('data-detail'), 'true');
      const width = await page
        .locator('.sidebar')
        .evaluate((node) => node.getBoundingClientRect().width);
      assert.ok(width > 0 && width <= 96, 'detail navigation must remain a compact rail');
      await page.getByRole('button', { name: '展开导航', exact: true }).click();
      assert.ok(
        (await page.locator('.sidebar').evaluate((node) => node.getBoundingClientRect().width)) >
          200,
      );
      await page.getByRole('button', { name: '收起导航', exact: true }).click();
      await page.getByRole('link', { name: '返回需求', exact: true }).click();
      assert.equal(new URL(page.url()).pathname, '/app/projects/' + projects[0].id);
    },
  );
  await step('a slow previous search cannot replace the newest query results', async () => {
    let arrived, release;
    const seen = new Promise((resolve) => {
      arrived = resolve;
    });
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const handler = async (route) => {
      const url = new URL(route.request().url());
      const response = await route.fetch();
      if (url.searchParams.get('q') === '订单') {
        arrived();
        await held;
      }
      try {
        await route.fulfill({ response });
      } catch {
        /* Aborted request is expected. */
      }
    };
    await page.route('**/api/product/work?*', handler);
    try {
      await page.getByRole('button', { name: '搜索需求', exact: true }).click();
      const input = page.getByRole('searchbox', { name: '搜索关键词', exact: true });
      await input.fill('订单');
      await seen;
      await input.fill('结算');
      await page.locator('.search-result').filter({ hasText: titles.report }).waitFor();
      release();
      await page.waitForLoadState('networkidle');
      assert.equal(await page.locator('.search-result').count(), 1);
      assert.ok((await page.locator('.search-result').innerText()).includes(titles.report));
      const immediate = await input.evaluate((control) => {
        const anchor = control.closest('dialog')?.querySelector('.dialog-footer a');
        if (!(anchor instanceof HTMLAnchorElement))
          throw new Error('All-results link is unavailable');
        control.value = '   ';
        control.dispatchEvent(new Event('input', { bubbles: true }));
        const cleared = { href: anchor.href, label: anchor.textContent };
        control.value = '  订单  ';
        control.dispatchEvent(new Event('input', { bubbles: true }));
        const filtered = { href: anchor.href, label: anchor.textContent };
        // Click in the same browser event turn, before the search debounce can run.
        anchor.click();
        return { cleared, filtered };
      });
      assert.equal(new URL(immediate.cleared.href).pathname, '/app/work');
      assert.equal(new URL(immediate.cleared.href).search, '');
      assert.equal(immediate.cleared.label, '查看全部需求');
      assert.equal(new URL(immediate.filtered.href).pathname, '/app/work');
      assert.equal(new URL(immediate.filtered.href).searchParams.get('q'), '订单');
      assert.equal(immediate.filtered.label, '查看全部搜索结果');
      await page.waitForURL(
        (url) => url.pathname === '/app/work' && url.searchParams.get('q') === '订单',
      );
    } finally {
      release();
      await page.unroute('**/api/product/work?*', handler);
    }
  });
  await step('mobile navigation opens and closes without clipping the working page', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await go('/app');
    await page.getByRole('heading', { name: '继续你的工作', exact: true }).waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
    const start = await page.getByRole('button', { name: '开始新目标', exact: true }).boundingBox();
    assert.ok(
      start && start.y >= 0 && start.y + start.height <= 844,
      'the new-goal entry must fit in the narrow first viewport',
    );
    await shot('home-mobile');
    await page.getByRole('button', { name: '菜单', exact: true }).click();
    await page.locator('.sidebar').getByRole('link', { name: '项目', exact: true }).click();
    assert.equal(
      await page.locator('body').evaluate((node) => node.classList.contains('nav-open')),
      false,
    );
    await go('/app/work/change');
    await page.getByRole('heading', { name: titles.order, exact: true }).waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
    await shot('work-mobile');
  });
  const emptyLocalRoot = await realpath(await fixture());
  const previousEmptyReview = review;
  const emptyLocalReviews = [];
  try {
    fixturePaths.emptyLocal = emptyLocalRoot;
    await writeFixturePaths();
    await rm(join(emptyLocalRoot, 'clinx/tasks/change'), { recursive: true });
    await step(
      'empty local writable and read-only entries expose permitted start and search actions',
      async () => {
        const before = { creations: creations.length, dispatches: dispatches.length };
        for (const writable of [true, false]) {
          await page.goto('about:blank');
          const service = await startReview(emptyLocalRoot, undefined, {
            allowTaskWrites: writable,
          });
          emptyLocalReviews.push({ service, writable });
          review = service;
          await page.setViewportSize({ width: 1440, height: 813 });
          await page.goto(review.origin + '/app/work' + new URL(review.url).hash, {
            waitUntil: 'networkidle',
          });
          const start = page
            .locator('.topbar')
            .getByRole('button', { name: '开始新目标', exact: true });
          assert.equal(await start.isVisible(), writable);
          if (writable) {
            await start.click();
            await page.getByLabel('你想完成什么', { exact: true }).waitFor();
            assert.equal(new URL(page.url()).pathname, '/app');
            assert.equal(await page.getByLabel('你想完成什么', { exact: true }).inputValue(), '');
            await go('/app/work');
          }
          await page
            .locator('.topbar')
            .getByRole('button', { name: '搜索需求', exact: true })
            .click();
          const search = page.locator('dialog.search-dialog[open]');
          await search
            .getByText(
              writable ? '还没有需求，可以从一个目标开始。' : '当前工作空间还没有可查看的需求。',
              { exact: true },
            )
            .waitFor();
          assert.equal(
            await search.getByRole('link', { name: '开始新目标', exact: true }).count(),
            writable ? 1 : 0,
          );
          const next = search.getByRole('link', {
            name: writable ? '开始新目标' : '查看工作空间',
            exact: true,
          });
          const href = await next.getAttribute('href');
          assert.ok(href);
          assert.equal(
            new URL(href, service.origin).href,
            new URL(writable ? '/app?compose=1' : '/app', service.origin).href,
          );
          await next.click();
          await page
            .getByRole('heading', { name: writable ? '你想完成什么？' : '我的工作', exact: true })
            .waitFor();
          assert.equal(new URL(page.url()).pathname, '/app');
          assert.equal(await page.locator('dialog.search-dialog[open]').count(), 0);
          if (writable) await page.getByLabel('你想完成什么', { exact: true }).waitFor();
          else
            await page
              .getByText('当前入口仅供查看，可阅读已有工作、进展和成果。', { exact: true })
              .waitFor();
          assert.equal(
            await page.getByLabel('你想完成什么', { exact: true }).isVisible(),
            writable,
          );
          assert.equal(creations.length, before.creations);
          assert.equal(dispatches.length, before.dispatches);
        }
      },
    );
  } finally {
    await cleanup('empty-local-page', async () => {
      if (page && !page.isClosed()) await page.goto('about:blank');
    });
    review = previousEmptyReview;
    let allStopped = true;
    for (const { service, writable } of emptyLocalReviews) {
      const stopped = await cleanup(
        'empty-local-' + (writable ? 'writable' : 'readonly') + '-server',
        () => service.stop(),
        true,
      );
      allStopped = allStopped && stopped;
    }
    if (allStopped)
      await cleanup('empty-local-directory', () =>
        rm(emptyLocalRoot, { recursive: true, force: true }),
      );
  }
  const sourceRoot = await realpath(
    await fixture((config) => {
      config.sources[0].inputs = ['src'];
    }),
  );
  const previousReview = review;
  let sourceReview;
  try {
    fixturePaths.source = sourceRoot;
    await writeFixturePaths();
    const taskPath = join(sourceRoot, 'clinx/tasks/change/contract.json');
    await json(taskPath, { ...JSON.parse(await readFile(taskPath, 'utf8')), sources: ['main'] });
    for (const name of ['candidate', 'response-lost', 'storage-blocked', 'unknown'])
      await put(join(sourceRoot, name, 'src/input.txt'), 'Isolated source registration fixture');
    sourceReview = await startReview(sourceRoot, undefined, { allowSourceRegistration: true });
    review = sourceReview;
    await page.setViewportSize({ width: 1440, height: 813 });
    await page.goto(review.origin + '/app/settings/sources' + new URL(review.url).hash, {
      waitUntil: 'networkidle',
    });
    const sourceSaves = () =>
      registrations.filter((request) => request.path === '/api/source-registrations').length;
    const sourcePreviews = () =>
      registrations.filter((request) => request.path === '/api/source-registrations/preview')
        .length;
    const sourceConfig = async () =>
      JSON.parse(await readFile(join(sourceRoot, 'clinx.config.json'), 'utf8'));
    const openSource = async (name, path) => {
      await page.getByRole('button', { name: '添加工程', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('工程名称', { exact: true }).fill(name);
      await dialog.getByLabel('本机代码位置', { exact: true }).fill(path);
      await dialog.getByLabel('使用范围', { exact: true }).fill('src');
      return dialog;
    };
    await step(
      'source registration preserves input after a concurrent configuration refusal and saves after a new preview',
      async () => {
        const before = { saves: sourceSaves(), previews: sourcePreviews() };
        let changed = false;
        const concurrentChange = async (route) => {
          if (!changed) {
            changed = true;
            const configPath = join(sourceRoot, 'clinx.config.json');
            await writeFile(configPath, (await readFile(configPath, 'utf8')) + '\n');
          }
          await route.continue();
        };
        await page.route('**/api/source-registrations', concurrentChange);
        try {
          const dialog = await openSource('新接入管理端', 'candidate');
          await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
          await dialog.getByRole('button', { name: '重新预览并接入', exact: true }).waitFor();
          assert.equal(
            await dialog.getByLabel('工程名称', { exact: true }).inputValue(),
            '新接入管理端',
          );
          assert.equal(
            await dialog.getByLabel('本机代码位置', { exact: true }).inputValue(),
            'candidate',
          );
          assert.equal(await dialog.getByLabel('使用范围', { exact: true }).inputValue(), 'src');
          assert.equal((await sourceConfig()).sources.length, 1);
          assert.equal(sourceSaves(), before.saves + 1);
          await shot('source-registration-refused');
          await dialog.getByRole('button', { name: '重新预览并接入', exact: true }).click();
          await page.getByRole('heading', { name: '新接入管理端', exact: true }).waitFor();
          assert.equal(
            (await sourceConfig()).sources.filter((source) => source.path === 'candidate').length,
            1,
          );
          assert.equal(sourceSaves(), before.saves + 2);
          assert.equal(sourcePreviews(), before.previews + 2);
        } finally {
          await page.unroute('**/api/source-registrations', concurrentChange);
        }
      },
    );
    await step(
      'a lost source registration response reconciles the saved source without another write',
      async () => {
        const before = sourceSaves();
        let savedStatus;
        const loseResponse = async (route) => {
          const response = await route.fetch();
          savedStatus = response.status();
          await route.abort('failed');
        };
        await page.route('**/api/source-registrations', loseResponse);
        try {
          const dialog = await openSource('响应中断工程', 'response-lost');
          await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
          await dialog
            .getByText('原操作已保留。请核对上次接入，不会重复提交。', { exact: true })
            .waitFor();
          await dialog.getByRole('button', { name: '核对上次接入', exact: true }).waitFor();
          assert.equal(savedStatus, 200);
          assert.equal(sourceSaves(), before + 1);
          assert.equal(
            (await sourceConfig()).sources.filter((source) => source.path === 'response-lost')
              .length,
            1,
          );
          await dialog.getByRole('button', { name: '核对上次接入', exact: true }).click();
          await page.getByRole('heading', { name: '响应中断工程', exact: true }).waitFor();
          assert.equal(sourceSaves(), before + 1);
        } finally {
          await page.unroute('**/api/source-registrations', loseResponse);
        }
      },
    );
    await step(
      'source registration does not submit until its pending input survives local storage',
      async () => {
        const before = sourceSaves();
        await page.evaluate(() => {
          window.restoreSourceDraftStorage = Storage.prototype.setItem;
          window.blockSourceDraftStorage = true;
          Storage.prototype.setItem = function (key, value) {
            if (window.blockSourceDraftStorage && key.endsWith(':add-source'))
              throw new DOMException('Synthetic storage refusal', 'QuotaExceededError');
            return window.restoreSourceDraftStorage.call(this, key, value);
          };
        });
        try {
          const dialog = await openSource('存储恢复工程', 'storage-blocked');
          await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
          await dialog
            .getByText(
              '本机暂时无法保存接入状态，本次尚未提交。输入仍保留，请恢复浏览器存储后再试。',
              { exact: true },
            )
            .waitFor();
          assert.equal(sourceSaves(), before);
          assert.equal(
            await dialog.getByRole('button', { name: '核对上次接入', exact: true }).count(),
            0,
          );
          assert.equal(
            await dialog.getByLabel('工程名称', { exact: true }).inputValue(),
            '存储恢复工程',
          );
          assert.equal(
            await dialog.getByLabel('本机代码位置', { exact: true }).inputValue(),
            'storage-blocked',
          );
          assert.equal(await dialog.getByLabel('使用范围', { exact: true }).inputValue(), 'src');
          assert.equal(
            (await sourceConfig()).sources.some((source) => source.path === 'storage-blocked'),
            false,
          );
          await shot('source-registration-storage-unavailable');
          await page.evaluate(() => {
            window.blockSourceDraftStorage = false;
          });
          assert.equal(sourceSaves(), before);
          await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
          await page.getByRole('heading', { name: '存储恢复工程', exact: true }).waitFor();
          assert.equal(sourceSaves(), before + 1);
          assert.equal(
            (await sourceConfig()).sources.filter((source) => source.path === 'storage-blocked')
              .length,
            1,
          );
        } finally {
          await page.evaluate(() => {
            Storage.prototype.setItem = window.restoreSourceDraftStorage;
            delete window.restoreSourceDraftStorage;
            delete window.blockSourceDraftStorage;
          });
        }
      },
    );
    await step(
      'an unclassified source save failure keeps its pending input across refresh and never replays the write',
      async () => {
        const before = sourceSaves();
        const uncertainResponse = (route) =>
          route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'Synthetic uncertain publication response',
              code: 'OPERATION_FAILED',
            }),
          });
        await page.route('**/api/source-registrations', uncertainResponse);
        try {
          let dialog = await openSource('待核对工程', 'unknown');
          await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
          await dialog.getByRole('button', { name: '核对上次接入', exact: true }).waitFor();
          assert.equal(sourceSaves(), before + 1);
          await dialog.getByRole('button', { name: '核对上次接入', exact: true }).click();
          await dialog
            .getByText('尚未确认接入结果。已保留原输入，请刷新后核对工程列表。', { exact: true })
            .waitFor();
          await page.reload({ waitUntil: 'networkidle' });
          await page.getByRole('button', { name: '添加工程', exact: true }).click();
          dialog = page.getByRole('dialog');
          assert.equal(
            await dialog.getByLabel('工程名称', { exact: true }).inputValue(),
            '待核对工程',
          );
          assert.equal(
            await dialog.getByLabel('本机代码位置', { exact: true }).inputValue(),
            'unknown',
          );
          await dialog.getByRole('button', { name: '核对上次接入', exact: true }).click();
          await dialog
            .getByText('尚未确认接入结果。已保留原输入，请刷新后核对工程列表。', { exact: true })
            .waitFor();
          assert.equal(sourceSaves(), before + 1);
          assert.equal(
            (await sourceConfig()).sources.some((source) => source.path === 'unknown'),
            false,
          );
          await shot('source-registration-unknown');
        } finally {
          await page.unroute('**/api/source-registrations', uncertainResponse);
        }
      },
    );
  } finally {
    review = previousReview;
    const stopped = await cleanup('source-server', () => sourceReview?.stop(), true);
    if (stopped)
      await cleanup('source-directory', () => rm(sourceRoot, { recursive: true, force: true }));
  }
  const teamRoot = await realpath(await mkdtemp(join(tmpdir(), 'clinx-entry-team-')));
  const previousTeamReview = review;
  let teamReview;
  try {
    fixturePaths.team = teamRoot;
    await writeFixturePaths();
    const teamWorkspace = await initTeamStore(teamRoot, { name: '团队需求入口 · 隔离测试' });
    const member = await addTeamMember(teamRoot, {
      id: 'entry-member',
      name: '入口测试维护者',
      role: 'maintainer',
    });
    const access = { mode: 'team', credential: member.credential, space: teamWorkspace.id };
    const teamProjects = [];
    for (const name of ['待归档项目一', '待归档项目二', '可用目标项目'])
      teamProjects.push(
        (
          await createProductProject(
            teamRoot,
            { requestId: randomUUID(), project: { name } },
            access,
          )
        ).project,
      );
    teamReview = await startTeamServer(teamRoot, { port: 0 });
    review = teamReview;
    await page.goto(review.origin + '/app', { waitUntil: 'networkidle' });
    await page.getByLabel('访问凭据', { exact: true }).fill(member.credential);
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByLabel('你想完成什么', { exact: true }).waitFor();

    const homeIntent = () =>
      page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) => key.endsWith(':home-intent'));
        return key ? JSON.parse(localStorage.getItem(key)) : null;
      });
    const teamDraft = () =>
      page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) =>
          key.endsWith(':team:entry-member:requirement:new'),
        );
        return key ? JSON.parse(localStorage.getItem(key)) : null;
      });
    const openTeamDraft = async (goal, project = '') => {
      await go('/app?compose=1');
      await page.getByLabel('你想完成什么', { exact: true }).fill(goal);
      await page.getByLabel('新需求所属项目', { exact: true }).selectOption(project);
      await page.getByRole('button', { name: '开始整理需求', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('需求标题', { exact: true }).waitFor();
      return dialog;
    };
    const reopenTeamDraft = async () => {
      await go('/app/team/requirements');
      await page.getByRole('button', { name: '创建需求', exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('需求标题', { exact: true }).waitFor();
      return dialog;
    };
    const archiveProject = async (project) =>
      updateProductProject(
        teamRoot,
        project.id,
        {
          requestId: randomUUID(),
          expectedRevision: (await readProductProject(teamRoot, project.id, access)).revision,
          changes: { status: 'archived' },
        },
        access,
      );
    const readCreated = async (title) => {
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
      const id = new URL(page.url()).pathname.split('/').at(-1);
      return (await getTeamRequirement(teamRoot, member.credential, id)).requirement;
    };

    for (const [index, destination] of [
      [0, teamProjects[2].id],
      [1, ''],
    ]) {
      await step(
        'archived team draft project stays selected until explicitly changed to ' +
          (destination ? 'an active project' : 'unassigned'),
        async () => {
          const title = destination ? '归档草稿改归可用项目' : '归档草稿明确不归属';
          const goal = '保留这份需求的原文，项目失效后由我明确纠正。' + index;
          const before = { creations: teamCreations.length, assignments: assignments.length };
          let dialog = await openTeamDraft(goal);
          await dialog.getByLabel('需求标题', { exact: true }).fill(title);
          await dialog.getByLabel('所属项目', { exact: true }).selectOption(teamProjects[index].id);
          await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
          await archiveProject(teamProjects[index]);
          dialog = await reopenTeamDraft();
          await dialog.getByText('原项目当前不可用，已保留原归属。', { exact: false }).waitFor();
          assert.equal(
            await dialog.getByLabel('所属项目', { exact: true }).inputValue(),
            teamProjects[index].id,
          );
          assert.equal((await teamDraft()).projectId, teamProjects[index].id);
          assert.equal(await dialog.getByLabel('预期结果', { exact: true }).inputValue(), goal);
          assert.equal(
            await dialog.getByRole('button', { name: '创建需求', exact: true }).isDisabled(),
            true,
          );
          assert.equal(teamCreations.length, before.creations);
          assert.equal(assignments.length, before.assignments);
          await shot('team-archived-project-' + index);
          await dialog.getByLabel('所属项目', { exact: true }).selectOption(destination);
          assert.equal(
            await dialog.getByRole('button', { name: '创建需求', exact: true }).isEnabled(),
            true,
          );
          await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
          const created = await readCreated(title);
          assert.equal(created.outcome, goal);
          assert.equal(teamCreations.length, before.creations + 1);
          assert.equal(assignments.length, before.assignments + (destination ? 1 : 0));
          assert.equal(
            (await readProductProject(teamRoot, teamProjects[index].id, access)).workIds.includes(
              created.id,
            ),
            false,
          );
          assert.equal(
            (await readProductProject(teamRoot, teamProjects[2].id, access)).workIds.includes(
              created.id,
            ),
            !!destination,
          );
          if (destination) {
            assert.equal(assignments.at(-1).projectId, destination);
            assert.equal(assignments.at(-1).workId, created.id);
          }
          assert.equal(await homeIntent(), null);
          assert.equal(await teamDraft(), null);
        },
      );
    }

    await step(
      'restoring an older team draft preserves the new home intent that it did not use',
      async () => {
        const original = '旧团队草稿仍按原内容提交。';
        const incoming = '首页后来输入的另一项目标应继续保留。';
        let dialog = await openTeamDraft(original);
        await dialog.getByLabel('需求标题', { exact: true }).fill('优先恢复旧团队草稿');
        await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
        dialog = await openTeamDraft(incoming);
        await dialog
          .getByText('已优先恢复原来的需求草稿；首页这次输入没有覆盖它。', { exact: true })
          .waitFor();
        assert.equal(await dialog.getByLabel('预期结果', { exact: true }).inputValue(), original);
        await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
        assert.equal((await readCreated('优先恢复旧团队草稿')).outcome, original);
        assert.deepEqual(await homeIntent(), { detail: incoming, project: '' });
        await go('/app');
        assert.equal(await page.getByLabel('你想完成什么', { exact: true }).inputValue(), incoming);
      },
    );

    for (const changed of [false, true]) {
      await step(
        'lost team creation response is reconciled once and ' +
          (changed ? 'preserves a newer home intent' : 'consumes its original home intent'),
        async () => {
          const goal = changed
            ? '原提交确认前允许保留首页的新目标。'
            : '创建响应丢失后核对同一需求。';
          const title = changed ? '保留新首页目标' : '核对团队创建成功';
          const newer = '尚未采用的首页新目标。';
          const before = teamCreations.length;
          let savedStatus;
          const lostCreation = async (route) => {
            if (route.request().method() !== 'POST') return route.continue();
            const response = await route.fetch();
            savedStatus = response.status();
            await route.abort('connectionreset');
          };
          await page.route('**/api/team/requirements', lostCreation);
          try {
            const dialog = await openTeamDraft(goal);
            await dialog.getByLabel('需求标题', { exact: true }).fill(title);
            await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
            await dialog.getByRole('button', { name: '核对提交结果', exact: true }).waitFor();
            assert.equal(savedStatus, 200);
            assert.equal(teamCreations.length, before + 1);
            assert.deepEqual(await homeIntent(), { detail: goal, project: '' });
          } finally {
            await page.unroute('**/api/team/requirements', lostCreation);
          }
          if (changed) {
            await go('/app');
            await page.getByLabel('你想完成什么', { exact: true }).fill(newer);
          }
          await go('/app/team/requirements');
          assert.equal(teamCreations.length, before + 1);
          await page.getByRole('button', { name: '核对提交结果', exact: true }).click();
          assert.equal((await readCreated(title)).outcome, goal);
          assert.equal(teamCreations.length, before + 1);
          assert.deepEqual(await homeIntent(), changed ? { detail: newer, project: '' } : null);
        },
      );
    }

    await step(
      'lost team project assignment keeps the home intent until the original receipt is confirmed',
      async () => {
        const goal = '创建与归属全部确认后再清理首页目标。';
        const title = '核对项目归属后消费首页草稿';
        const before = { creations: teamCreations.length, assignments: assignments.length };
        let savedStatus;
        const lostAssignment = async (route) => {
          const response = await route.fetch();
          savedStatus = response.status();
          await route.abort('connectionreset');
        };
        await page.route('**/api/product/assignments', lostAssignment);
        try {
          const dialog = await openTeamDraft(goal, teamProjects[2].id);
          await dialog.getByLabel('需求标题', { exact: true }).fill(title);
          await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
          await dialog.getByRole('button', { name: '核对项目归属', exact: true }).waitFor();
          assert.equal(savedStatus, 200);
          assert.deepEqual(await homeIntent(), { detail: goal, project: teamProjects[2].id });
          assert.equal(teamCreations.length, before.creations + 1);
          assert.equal(assignments.length, before.assignments + 1);
        } finally {
          await page.unroute('**/api/product/assignments', lostAssignment);
        }
        await go('/app/team/requirements');
        await page.getByRole('button', { name: '核对项目归属', exact: true }).click();
        const created = await readCreated(title);
        assert.equal(created.outcome, goal);
        assert.equal(
          (await readProductProject(teamRoot, teamProjects[2].id, access)).workIds.includes(
            created.id,
          ),
          true,
        );
        assert.equal(teamCreations.length, before.creations + 1);
        assert.equal(assignments.length, before.assignments + 1);
        assert.equal(await homeIntent(), null);
        await go('/app');
        assert.equal(await page.getByLabel('你想完成什么', { exact: true }).inputValue(), '');
        await shot('team-creation-consumed-home-intent');
      },
    );
  } finally {
    await cleanup('team-page', async () => {
      if (page && !page.isClosed()) await page.goto('about:blank');
    });
    review = previousTeamReview;
    const closed = await cleanup('team-server', () => teamReview?.close(), true);
    if (closed)
      await cleanup('team-directory', () => rm(teamRoot, { recursive: true, force: true }));
  }
  await step('navigation and input leave execution and network boundaries intact', async () => {
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(workReadFailures, []);
    assert.deepEqual(dispatches, []);
    const first = JSON.parse(
      await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'),
    );
    assert.equal(first.outcome, outcome);
  });
} catch (error) {
  journeyFailure = error;
} finally {
  await cleanup('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  const stopped = await cleanup('workspace-server', () => review?.stop(), true);
  if (stopped)
    await cleanup('workspace-directory', () => rm(root, { recursive: true, force: true }));
  await cleanup('report', () =>
    writeFile(
      join(artifacts, 'report.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          scope: 'Synthetic isolated product-entry and navigation journey',
          passed: !journeyFailure && !cleanupFailures.length && steps.every((step) => step.passed),
          journeyFailure: journeyFailure?.message ?? null,
          fixturePaths,
          cleanup: cleanupResults,
          steps,
          pageErrors: errors,
          externalRequests: external,
          modelExecutionDispatches: dispatches,
          workListRequests: workReads,
          workListFailures: workReadFailures,
          creationRequests: creations,
          teamCreationRequests: teamCreations,
          assignmentRequests: assignments,
          sourceRegistrationRequests: registrations,
        },
        null,
        2,
      ),
    ),
  );
}
if (journeyFailure || cleanupFailures.length)
  throw new AggregateError(
    [...(journeyFailure ? [journeyFailure] : []), ...cleanupFailures],
    'Entry journey or owned resource cleanup failed; inspect the retained report.',
  );
