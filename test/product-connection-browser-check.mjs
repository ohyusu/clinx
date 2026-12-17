// Browser acceptance of the installed product and real local HTTP/socket services.
// The native socket is an original protocol fixture. No real Codex, model or user session is read.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

assert.ok(process.argv[2], 'Pass an existing Playwright module path');
const packageRoot = await realpath(resolve(process.argv[4] || '.'));
const { startReview } = await import(pathToFileURL(join(packageRoot, 'dist/review.js')));
const { WebSocketServer } = createRequire(join(packageRoot, 'package.json'))('ws');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-connection-browser');
await mkdir(artifacts, { recursive: true });
await writeFile(join(artifacts, 'exclusive-run'), new Date().toISOString(), { flag: 'wx' });
const report = {
  scope: 'Installed UI, actual HTTP storage/connection handlers, original local socket fixture',
  realModel: false,
  packageRoot,
  startedAt: new Date().toISOString(),
  steps: [],
  externalRequests: [],
  localStartRequests: 0,
  cleanup: [],
};
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CLINX_BROWSER_EXECUTABLE
    ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
    : {}),
});
let activePage, failure;

async function until(read, label) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 40));
  }
  throw new Error('Timed out: ' + label);
}
async function step(name, action) {
  try {
    await action();
    report.steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    report.steps.push({ name, passed: false, error: error.message });
    if (activePage && !activePage.isClosed())
      await activePage
        .screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
        .catch(() => {});
    throw error;
  }
}
async function isolated(action, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cx-pc-')));
  const originalSearchPath = process.env.PATH;
  const discoveryDirectory = join(root, 'fixture-bin');
  await mkdir(discoveryDirectory);
  await writeFile(join(discoveryDirectory, 'codex'), '#!/bin/sh\nexit 95\n', { mode: 0o700 });
  // Discovery is deterministic; every local-start POST is blocked below before the service.
  process.env.PATH = discoveryDirectory + delimiter + (originalSearchPath || '');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/app.js'), 'export const originalFixture = true;\n');
  await writeFile(
    join(root, 'clinx.config.json'),
    JSON.stringify({
      version: 1,
      name: 'connection-acceptance',
      sources: [{ id: 'main', path: '.', inputs: ['src'] }],
      checks: [],
    }),
  );
  const socket = join(root, 'host.sock'),
    native = createServer();
  const wss = new WebSocketServer({ server: native }),
    clients = new Set();
  const nativeCalls = [],
    posts = [],
    pageErrors = [];
  const nativeState = { unknownAccount: false };
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (bytes) => {
      const input = JSON.parse(bytes.toString());
      nativeCalls.push(input.method);
      if (!['initialize', 'account/read'].includes(input.method)) return;
      ws.send(
        JSON.stringify(
          input.method === 'account/read' && nativeState.unknownAccount
            ? {
                id: input.id,
                error: { code: -1, message: 'Original fixture has no account observation' },
              }
            : {
                id: input.id,
                result:
                  input.method === 'account/read'
                    ? { account: { type: 'apiKey' }, requiresOpenaiAuth: true }
                    : {},
              },
        ),
      );
    });
  });
  await new Promise((done) => native.listen(socket, done));
  await chmod(socket, 0o600);
  const review = await startReview(root, undefined, {
    allowHostSetup: options.readOnly !== true,
    allowLocalHostStart: options.readOnly !== true,
  });
  const context = await browser.newContext({
    viewport: { width: 1400, height: 920 },
    locale: 'zh-CN',
  });
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  const request = async () => {
    const response = await fetch(review.origin + '/api/host-connection', {
      headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  let interceptor = null;
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) {
      report.externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (req.method() === 'POST' && url.pathname.startsWith('/api/host-connection'))
      posts.push({ path: url.pathname, body: req.postDataJSON() });
    if (req.method() === 'POST' && url.pathname === '/api/host-connection/local') {
      report.localStartRequests++;
      // A broken storage gate is observed without starting the real installed tool.
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Native startup is forbidden in this browser fixture' }),
      });
    }
    if (interceptor && (await interceptor(route, url))) return;
    await route.continue();
  });
  const openPage = async () => {
    const page = await context.newPage();
    activePage = page;
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(review.origin + '/app/settings/connection#token=' + token);
    await page.getByRole('heading', { name: '开发连接', exact: true }).waitFor();
    return page;
  };
  const fields = async (page, value = socket, create = false) => {
    const details = page
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: '连接已有运行（进阶）' }) });
    if ((await details.getAttribute('open')) === null) await details.locator('summary').click();
    await page.getByLabel('本地 socket 路径', { exact: true }).fill(value);
    await page.getByLabel('允许为新需求创建会话', { exact: true }).setChecked(create);
  };
  const saved = (page) =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((name) => name.endsWith(':local-connection'));
      return key ? JSON.parse(localStorage.getItem(key)) : null;
    });
  const page = await openPage();
  try {
    await action({
      page,
      context,
      openPage,
      fields,
      saved,
      posts,
      nativeCalls,
      nativeState,
      socket,
      request,
      intercept: (fn) => {
        interceptor = fn;
      },
    });
    assert.deepEqual(pageErrors, []);
    assert.ok(
      nativeCalls.every((method) => ['initialize', 'initialized', 'account/read'].includes(method)),
    );
  } finally {
    if (originalSearchPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalSearchPath;
    interceptor = null;
    await context.close();
    await review.stop();
    clients.forEach((ws) => ws.terminate());
    await new Promise((done) => wss.close(done));
    await new Promise((done) => native.close(done));
    await rm(root, { recursive: true, force: true });
    report.cleanup.push({
      serverStopped: true,
      nativeFixtureStopped: true,
      temporaryWorkspaceRemoved: true,
    });
  }
}

try {
  await step('storage refusal blocks startup before HTTP', () =>
    isolated(async ({ page, posts }) => {
      await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.endsWith(':local-connection'))
            throw new DOMException('Fixture storage unavailable', 'QuotaExceededError');
          return original.call(this, key, value);
        };
      });
      await page.getByRole('button', { name: '启动本地 Codex', exact: true }).click();
      await until(
        async () =>
          posts.length > 0 ||
          (await page.getByRole('status').allTextContents()).some((text) =>
            /无法保存|尚未发送|未发送/.test(text),
          ),
        'visible storage refusal or unexpected HTTP',
      );
      assert.equal(posts.length, 0);
    }),
  );

  await step('coordination refusal blocks an existing-host connection', () =>
    isolated(async ({ page, fields, posts }) => {
      await fields(page);
      await page.evaluate(() =>
        Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }),
      );
      await page.getByRole('button', { name: '连接已有 Codex', exact: true }).click();
      await until(
        () =>
          page
            .getByRole('status')
            .allTextContents()
            .then((texts) => texts.some((text) => /无法协调|尚未发送/.test(text))),
        'coordination refusal',
      );
      assert.equal(posts.length, 0);
    }),
  );

  await step('unknown unsent connection survives reload and retries the same request once', () =>
    isolated(async ({ page, fields, saved, posts, nativeCalls, request, intercept }) => {
      await fields(page);
      let first = true;
      intercept(async (route, url) => {
        if (
          route.request().method() === 'POST' &&
          url.pathname === '/api/host-connection' &&
          first
        ) {
          first = false;
          await route.abort('connectionreset');
          return true;
        }
        return false;
      });
      await page.getByRole('button', { name: '连接已有 Codex', exact: true }).click();
      const original = await until(
        async () => (await saved(page))?.connection,
        'retained exact request',
      );
      await page.reload();
      await page.getByRole('button', { name: '重试原请求', exact: true }).waitFor();
      assert.equal((await saved(page)).connection.id, original.id);
      assert.equal(await page.getByLabel('本地 socket 路径', { exact: true }).isDisabled(), true);
      await page.getByRole('button', { name: '重试原请求', exact: true }).click();
      await until(async () => !(await saved(page))?.connection, 'original receipt reconciled');
      assert.equal(posts.length, 2);
      assert.deepEqual(posts[0].body, posts[1].body);
      assert.equal(nativeCalls.filter((method) => method === 'initialize').length, 1);
      const current = await request();
      assert.equal(
        current.connectionAttempts.find((entry) => entry.input.id === original.id).state,
        'checked',
      );
      assert.equal(current.allowCreate, false);
    }),
  );

  await step(
    'a second page cannot replace a pending connection and a lost reply uses its receipt',
    () =>
      isolated(async ({ page, openPage, fields, saved, posts, request, intercept }) => {
        await fields(page);
        const second = await openPage();
        await fields(second);
        let release,
          started = false,
          blockReads = false;
        const barrier = new Promise((done) => {
          release = done;
        });
        intercept(async (route, url) => {
          if (url.pathname === '/api/host-connection' && route.request().method() === 'POST') {
            started = true;
            await barrier;
            await route.fetch();
            blockReads = true;
            await route.abort('connectionreset');
            return true;
          }
          if (url.pathname === '/api/host-connection' && blockReads) {
            await route.abort('connectionreset');
            return true;
          }
          return false;
        });
        await page.getByRole('button', { name: '连接已有 Codex', exact: true }).click();
        await until(() => started, 'first request held');
        const original = await saved(page);
        assert.ok(original.connection);
        await until(
          () => second.getByLabel('本地 socket 路径', { exact: true }).isDisabled(),
          'second page frozen',
        );
        await second.getByLabel('本地 socket 路径', { exact: true }).evaluate((input) => {
          input.value = '/unrelated/stale-tab.sock';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await until(
          () =>
            second
              .getByRole('status')
              .allTextContents()
              .then((texts) => texts.some((text) => /原请求|另一页面|尚未核对/.test(text))),
          'stale edit refusal',
        );
        assert.deepEqual((await saved(second)).connection, original.connection);
        release();
        await until(
          async () =>
            (await request()).connectionAttempts.some(
              (entry) => entry.input.id === original.connection.id,
            ),
          'real saved receipt',
        );
        blockReads = false;
        intercept(null);
        await second.reload();
        await second.getByRole('heading', { name: '开发连接', exact: true }).waitFor();
        await until(
          async () => !(await saved(second))?.connection,
          'recovery from exact service receipt',
        );
        assert.equal(posts.length, 1);
      }),
  );

  await step(
    'a known failed connection can be corrected without replacing an unknown operation',
    () =>
      isolated(async ({ page, fields, saved, request, posts }) => {
        await fields(page, 'relative-invalid.sock');
        await page.getByRole('button', { name: '连接已有 Codex', exact: true }).click();
        await until(
          async () =>
            (await request()).connectionAttempts?.some((entry) => entry.state === 'failed'),
          'exact failed record',
        );
        await until(
          async () => !(await saved(page))?.connection,
          'known failure unlocks original input',
        );
        await fields(page);
        await page.getByRole('button', { name: '连接已有 Codex', exact: true }).click();
        await until(async () => (await request()).enabled, 'corrected connection succeeds');
        assert.equal(posts.length, 2);
        assert.notEqual(posts[0].body.id, posts[1].body.id);
      }),
  );

  await step(
    'unknown authentication stays visibly unconfirmed and the view fits a narrow screen',
    () =>
      isolated(async ({ page, fields, nativeState, request }) => {
        nativeState.unknownAccount = true;
        await fields(page);
        await page.getByRole('button', { name: '连接已有 Codex', exact: true }).click();
        await until(async () => (await request()).enabled, 'socket connected');
        await page.getByText('已连接，登录状态待核对', { exact: true }).waitFor();
        assert.equal((await request()).authentication.state, 'unknown');
        await page.setViewportSize({ width: 390, height: 844 });
        await until(
          () =>
            page
              .locator('#app-navigation')
              .evaluate((node) => node.getBoundingClientRect().right <= 1),
          'mobile navigation finishes closing',
        );
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        );
        await page.screenshot({ path: join(artifacts, 'connection-narrow.png'), fullPage: true });
      }),
  );

  await step('read-only connection view does not offer write authority', () =>
    isolated(
      async ({ page, posts }) => {
        assert.equal(
          await page.getByRole('button', { name: '启动本地 Codex', exact: true }).count(),
          0,
        );
        await page.locator('summary', { hasText: '连接已有运行（进阶）' }).click();
        assert.equal(
          await page.getByRole('button', { name: '连接已有 Codex', exact: true }).isDisabled(),
          true,
        );
        assert.equal(posts.length, 0);
      },
      { readOnly: true },
    ),
  );
  assert.deepEqual(report.externalRequests, []);
  assert.equal(report.localStartRequests, 0);
} catch (error) {
  failure = error;
  report.error = error.message;
} finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  report.passed = !failure;
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(
    JSON.stringify({
      passed: report.passed,
      steps: report.steps.length,
      report: join(artifacts, 'report.json'),
    }),
  );
}
if (failure) throw failure;
