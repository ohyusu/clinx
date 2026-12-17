// Isolated installed-package settings journeys. No real model, member invitation or external service.
// Usage: node SCRIPT PLAYWRIGHT_MODULE ARTIFACT_DIRECTORY PACKAGE_ROOT
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2] || !process.argv[3] || !process.argv[4])
  throw new Error('Pass Playwright module, artifact directory and exact installed package root');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3]);
const packageRoot = await realpath(process.argv[4]);
const production = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await production('review');
const { initTeamStore, addTeamMember, rotateTeamMemberCredential } = await production('team-store');
const { startTeamServer } = await production('team-server');
const { readTeamConnection, openTeamClient } = await production('team-client');
await mkdir(artifacts, { recursive: true });
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-settings-local-')));
const teamRoot = await realpath(await mkdtemp(join(tmpdir(), 'clinx-settings-team-')));
const emptyRoot = await realpath(await mkdtemp(join(tmpdir(), 'clinx-settings-empty-')));
const fixturePaths = { root, teamRoot, emptyRoot };
await writeFile(
  join(artifacts, 'fixture-paths.json'),
  JSON.stringify(fixturePaths, null, 2) + '\n',
);
const steps = [],
  errors = [],
  external = [],
  dispatches = [],
  mutations = [];
const cleanupResults = [],
  cleanupFailures = [],
  releases = [];
let browser, context, page, other, review, emptyReview, team, failure, activePage;
let member, peer, workspace, joinedId, joinedDigest;
const allowed = new Set();
function deferred() {
  let done;
  const promise = new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Timed out waiting for isolated settings response')),
      45000,
    );
    done = () => {
      clearTimeout(timeout);
      resolve();
    };
  });
  releases.push(done);
  return { promise, resolve: done };
}
async function clean(name, action) {
  try {
    await action();
    cleanupResults.push({ name, passed: true });
    return true;
  } catch (error) {
    cleanupFailures.push(error);
    cleanupResults.push({ name, passed: false, error: error.message });
    return false;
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
      visibleText: activePage ? (await activePage.locator('body').innerText()).slice(0, 12000) : '',
    });
    await activePage
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function shot(name) {
  await activePage.screenshot({ path: join(artifacts, name + '.png'), fullPage: true });
}
function watch(target) {
  target.setDefaultTimeout(15000);
  target.on('pageerror', (error) => errors.push(error.message));
  target.on('request', (request) => {
    const url = new URL(request.url());
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method())) return;
    if (
      /\/(?:host-turns|deliveries|host-sessions|local-host|host-connections|execute)(?:\/|$)/.test(
        url.pathname,
      )
    )
      dispatches.push({ path: url.pathname, method: request.method() });
    let body;
    try {
      body = request.postDataJSON();
    } catch {}
    if (body && typeof body === 'object' && 'credential' in body) {
      const { credential: _secret, ...safe } = body;
      body = { ...safe, hasCredential: true };
    }
    mutations.push({ origin: url.origin, path: url.pathname, method: request.method(), body });
  });
  return target;
}
const count = (path, method = 'POST') =>
  mutations.filter((entry) => entry.path === path && entry.method === method).length;
const token = (server) => new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
async function api(server, path, options = {}) {
  const result = await fetch(server.origin + path, {
    ...options,
    headers: {
      Authorization: 'Bearer ' + token(server),
      Origin: server.origin,
      'Content-Type': 'application/json',
    },
  });
  return { status: result.status, data: await result.json() };
}
async function go(target, path, server = review) {
  activePage = target;
  await target.goto(server.origin + path + (path.includes('#') ? '' : new URL(server.url).hash), {
    waitUntil: 'networkidle',
  });
}
async function draft(target, suffix) {
  return target.evaluate((suffix) => {
    const key = Object.keys(localStorage).find((key) => key.endsWith(':' + suffix));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, suffix);
}
async function noSecret(target, secret) {
  assert.equal(
    await target.evaluate(
      (secret) => Object.values(localStorage).some((value) => value.includes(secret)),
      secret,
    ),
    false,
  );
}
async function close(target) {
  await target
    .getByRole('dialog')
    .locator('.dialog-heading')
    .getByRole('button', { name: '关闭', exact: true })
    .click();
}
async function teamForm(target, label = '加入已有团队') {
  await target.getByRole('button', { name: label, exact: true }).click();
  return target.getByRole('dialog');
}
async function sourceForm(target, name, path) {
  await target.getByRole('button', { name: '添加工程', exact: true }).click();
  const dialog = target.getByRole('dialog');
  await dialog.getByLabel('工程名称', { exact: true }).fill(name);
  await dialog.getByLabel('本机代码位置', { exact: true }).fill(path);
  await dialog.getByLabel('使用范围', { exact: true }).fill('src');
  return dialog;
}
async function relocation(target) {
  await target
    .locator('article')
    .filter({ has: target.getByRole('heading', { name: '券策略原工程', exact: true }) })
    .getByRole('button', { name: '更换本机位置', exact: true })
    .click();
  return target.getByRole('dialog');
}
async function readConfig() {
  return JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
}
try {
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/rules.txt'), '券发放规则的原创隔离样例。');
  for (const dir of ['added', 'relocated', 'relocated-again']) {
    await mkdir(join(root, dir, 'src'), { recursive: true });
    await writeFile(join(root, dir, 'src/rules.txt'), '券发放规则的原创隔离样例。');
  }
  await writeFile(
    join(root, 'clinx.config.json'),
    JSON.stringify(
      {
        version: 1,
        name: 'settings-fixture',
        sources: [{ id: 'main', name: '券策略原工程', path: '.', inputs: ['src'], exclude: [] }],
        checks: [],
      },
      null,
      2,
    ) + '\n',
  );
  await mkdir(join(emptyRoot, 'src'), { recursive: true });
  await writeFile(join(emptyRoot, 'src/rules.txt'), '首次接入原创隔离样例。');
  workspace = await initTeamStore(teamRoot, { name: '券策略团队 · 连接验收' });
  member = await addTeamMember(teamRoot, { id: 'member', name: '策略负责人', role: 'maintainer' });
  peer = await addTeamMember(teamRoot, { id: 'peer', name: '其他成员', role: 'contributor' });
  team = await startTeamServer(teamRoot, { port: 0 });
  review = await startReview(root, undefined, {
    allowTeamWrites: true,
    allowWorkspaceSetup: true,
    allowSourceRegistration: true,
    allowSourceRelocation: true,
    allowTaskWrites: true,
  });
  emptyReview = await startReview(emptyRoot, undefined, {
    allowWorkspaceSetup: true,
    allowSourceRegistration: true,
  });
  for (const server of [review, emptyReview, team]) allowed.add(server.origin);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!['http:', 'https:'].includes(url.protocol) || allowed.has(url.origin))
      return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  page = watch(await context.newPage());
  other = watch(await context.newPage());
  activePage = page;

  await step(
    'join requires a durable reservation, seals a failed credential request, and reconciles one saved connection',
    async () => {
      await go(page, '/app/settings/teams');
      let dialog = await teamForm(page);
      await dialog.getByLabel('团队名称', { exact: true }).fill('券策略连接');
      await dialog.getByLabel('团队地址', { exact: true }).fill(team.origin);
      await dialog.getByLabel('成员凭据', { exact: true }).fill('a'.repeat(64));
      await page.waitForFunction(() =>
        Object.entries(localStorage).some(
          ([key, value]) =>
            key.endsWith(':team-onboarding:join') && JSON.parse(value).name === '券策略连接',
        ),
      );
      await page.evaluate(() => {
        window.settingsStorage = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.endsWith(':team-onboarding:join'))
            throw new DOMException('Synthetic unavailable storage', 'QuotaExceededError');
          return window.settingsStorage.call(this, key, value);
        };
      });
      const before = count('/api/product/teams/connections/preview');
      try {
        const action = dialog.getByRole('button', { name: /^(加入团队|核对团队并加入)$/ });
        const originalButton = await action.elementHandle();
        await action.click();
        await page.waitForFunction((button) => !button.disabled, originalButton);
        assert.equal(
          count('/api/product/teams/connections/preview'),
          before,
          'A team join must not POST until its exact pending record survives storage',
        );
        await dialog
          .getByText('本机暂时无法保留这次操作。输入仍在本页，请恢复浏览器存储后重试。', {
            exact: true,
          })
          .waitFor();
        assert.equal(await dialog.getByLabel('团队名称', { exact: true }).isEnabled(), true);
        assert.equal((await draft(page, 'team-onboarding:join')).pending, undefined);
      } finally {
        await page.evaluate(() => {
          Storage.prototype.setItem = window.settingsStorage;
        });
      }
      await dialog.getByRole('button', { name: '核对团队并加入', exact: true }).click();
      await dialog.getByText('原操作已保留。请先核对', { exact: false }).waitFor();
      const failed = (await draft(page, 'team-onboarding:join')).pending;
      assert.equal(count('/api/product/teams/connections/preview'), before + 1);
      assert.equal(await dialog.getByLabel('成员凭据', { exact: true }).inputValue(), '');
      await noSecret(page, 'a'.repeat(64));
      await dialog.getByRole('button', { name: '重新填写连接信息', exact: true }).click();
      await dialog
        .getByText('原操作已停止，不会再保存。现在可以纠正信息后重新提交。', { exact: true })
        .waitFor();
      assert.equal(
        (await api(review, '/api/product/teams/requests/' + failed.requestId)).data.state,
        'cancelled',
      );
      await dialog.getByLabel('成员凭据', { exact: true }).fill(member.credential);
      await dialog.getByRole('button', { name: '核对团队并加入', exact: true }).click();
      await dialog.getByRole('heading', { name: '确认团队与成员', exact: true }).waitFor();
      assert.equal(
        await dialog.getByText('券策略团队 · 连接验收 · 策略负责人', { exact: true }).count(),
        1,
      );
      const original = (await draft(page, 'team-onboarding:join')).pending;
      assert.notEqual(original.requestId, failed.requestId);
      await noSecret(page, member.credential);
      let savedStatus;
      const lost = async (route) => {
        const response = await route.fetch();
        savedStatus = response.status();
        await route.abort('connectionreset');
      };
      await page.route('**/api/product/teams/connections', lost);
      const saves = count('/api/product/teams/connections');
      try {
        await dialog.getByRole('button', { name: '确认加入团队', exact: true }).click();
        await dialog.getByText('原操作已保留。请先核对', { exact: false }).waitFor();
        assert.equal(savedStatus, 201);
        assert.equal(count('/api/product/teams/connections'), saves + 1);
        assert.equal(await dialog.getByLabel('团队名称', { exact: true }).isDisabled(), true);
        await shot('team-join-pending');
        await dialog.getByRole('button', { name: '核对上次操作', exact: true }).click();
        await page
          .locator('article')
          .getByRole('heading', { name: '券策略团队 · 连接验收', exact: true })
          .waitFor();
        assert.equal(count('/api/product/teams/connections'), saves + 1);
        assert.equal(await draft(page, 'team-onboarding:join'), null);
      } finally {
        await page.unroute('**/api/product/teams/connections', lost);
      }
      const listing = (await api(review, '/api/product/teams')).data.connections;
      assert.equal(listing.length, 1);
      joinedId = listing[0].id;
      joinedDigest = listing[0].digest;
      assert.equal(joinedId, original.requestId);
      assert.equal(listing[0].workspace.id, workspace.id);
    },
  );

  await step(
    'two pages cannot overwrite a pending team creation and its late response cannot leave the new page',
    async () => {
      const dialog = await teamForm(page, '创建团队');
      await dialog.getByLabel('团队名称', { exact: true }).fill('迟到响应的唯一团队');
      await dialog.getByLabel('你的姓名', { exact: true }).fill('隔离管理员');
      await page.waitForFunction(() =>
        Object.entries(localStorage).some(
          ([key, value]) =>
            key.endsWith(':team-onboarding:create') &&
            JSON.parse(value).memberName === '隔离管理员',
        ),
      );
      await go(other, '/app/settings/teams');
      const stale = await teamForm(other, '创建团队');
      const arrived = deferred(),
        release = deferred();
      let savedStatus;
      const hold = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        savedStatus = response.status();
        arrived.resolve();
        await release.promise;
        await route.fulfill({ response });
      };
      await page.route('**/api/product/teams', hold);
      const before = count('/api/product/teams');
      const oldButton = await dialog
        .getByRole('button', { name: '创建并进入', exact: true })
        .elementHandle();
      try {
        activePage = page;
        await dialog.getByRole('button', { name: '创建并进入', exact: true }).click();
        await arrived.promise;
        assert.equal(savedStatus, 201);
        const original = (await draft(page, 'team-onboarding:create')).pending;
        assert.equal(await dialog.getByLabel('团队名称', { exact: true }).isDisabled(), true);
        await stale.getByLabel('团队名称', { exact: true }).fill('旧页面不应覆盖');
        await stale
          .getByText('已有一次操作等待核对，请关闭后重新打开；原操作已保留。', { exact: true })
          .waitFor();
        assert.deepEqual((await draft(other, 'team-onboarding:create')).pending, original);
        await close(page);
        await page.locator('[data-nav="home"]').click();
        await page.getByLabel('你想完成什么', { exact: true }).fill('离页后的新目标必须保留');
        release.resolve();
        await page.waitForFunction((button) => !button.disabled, oldButton);
        assert.equal(new URL(page.url()).pathname, '/app');
        assert.equal(
          await page.getByLabel('你想完成什么', { exact: true }).inputValue(),
          '离页后的新目标必须保留',
        );
        assert.equal(count('/api/product/teams'), before + 1);
        assert.equal(
          (await api(review, '/api/product/teams/requests/' + original.requestId)).data.state,
          'committed',
        );
        await go(page, '/app/settings/teams');
        await page.getByRole('button', { name: '核对上次操作', exact: true }).click();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: '核对上次操作', exact: true })
          .click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(count('/api/product/teams'), before + 1);
        assert.equal(
          (await api(review, '/api/product/teams')).data.connections.filter(
            (record) => record.id === original.requestId,
          ).length,
          1,
        );
        assert.equal(await draft(page, 'team-onboarding:create'), null);
      } finally {
        release.resolve();
        arrived.resolve();
        await page.unroute('**/api/product/teams', hold);
        if (await other.getByRole('dialog').count()) await close(other);
      }
    },
  );

  await step(
    'a rotated credential updates the same team member and connection after explicit review without storing secrets',
    async () => {
      await go(page, '/app/settings/teams');
      const beforeBytes = await readFile(join(root, '.clinx/team-connections', joinedId + '.json'));
      const card = page
        .locator('article')
        .filter({ has: page.getByRole('heading', { name: '券策略团队 · 连接验收', exact: true }) });
      await card.getByRole('button', { name: '更新成员凭据', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('新的成员凭据', { exact: true }).fill(peer.credential);
      await dialog.getByRole('button', { name: '核对新凭据', exact: true }).click();
      await dialog.getByText('原操作已保留。请先核对', { exact: false }).waitFor();
      assert.deepEqual(
        await readFile(join(root, '.clinx/team-connections', joinedId + '.json')),
        beforeBytes,
      );
      await dialog.getByRole('button', { name: '重新填写凭据', exact: true }).click();
      await dialog
        .getByText('原操作已停止，不会再保存。现在可以纠正信息后重新提交。', { exact: true })
        .waitFor();
      const rotated = await rotateTeamMemberCredential(teamRoot, member.member.id);
      await assert.rejects(openTeamClient(root, joinedId));
      await dialog.getByLabel('新的成员凭据', { exact: true }).fill(rotated.credential);
      await dialog.getByRole('button', { name: '核对新凭据', exact: true }).click();
      await dialog.getByRole('heading', { name: '确认团队与成员', exact: true }).waitFor();
      assert.equal(await dialog.getByLabel('新的成员凭据', { exact: true }).inputValue(), '');
      await noSecret(page, rotated.credential);
      await noSecret(page, peer.credential);
      await page.setViewportSize({ width: 390, height: 844 });
      await shot('credential-review-390');
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      let savedStatus;
      const path = '/api/product/teams/' + joinedId + '/credentials';
      const lost = async (route) => {
        const response = await route.fetch();
        savedStatus = response.status();
        await route.abort('connectionreset');
      };
      await page.route('**' + path, lost);
      const before = count(path);
      try {
        await dialog.getByRole('button', { name: '确认更新凭据', exact: true }).click();
        await dialog.getByText('原操作已保留。请先核对', { exact: false }).waitFor();
        assert.equal(savedStatus, 200);
        await dialog.getByRole('button', { name: '核对上次操作', exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(count(path), before + 1);
      } finally {
        await page.unroute('**' + path, lost);
        await page.setViewportSize({ width: 1440, height: 1000 });
      }
      assert.deepEqual(
        await readFile(join(root, '.clinx/team-connections', joinedId + '.json')),
        beforeBytes,
      );
      assert.equal((await readTeamConnection(root, joinedId)).digest, joinedDigest);
      const client = await openTeamClient(root, joinedId);
      assert.equal(client.identity.workspace.id, workspace.id);
      assert.equal(client.identity.member.id, member.member.id);
      assert.equal(client.identity.member.credentialVersion, rotated.member.credentialVersion);
      assert.equal(
        (await api(review, '/api/product/teams')).data.connections.filter(
          (record) => record.id === joinedId,
        ).length,
        1,
      );
    },
  );

  await step(
    'a late enter-team handoff does not navigate after the user starts another page',
    async () => {
      const card = page
        .locator('article')
        .filter({ has: page.getByRole('heading', { name: '券策略团队 · 连接验收', exact: true }) });
      const enter = card.getByRole('button', { name: '进入团队', exact: true });
      const handle = await enter.elementHandle();
      const arrived = deferred(),
        release = deferred();
      const path = '/api/product/teams/' + joinedId + '/open';
      const hold = async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        arrived.resolve();
        await release.promise;
        await route.fulfill({ response });
      };
      await page.route('**' + path, hold);
      try {
        await enter.click();
        await arrived.promise;
        await page.locator('[data-nav="home"]').click();
        await page
          .getByLabel('你想完成什么', { exact: true })
          .fill('进入团队的迟到回包不能打断新目标');
        release.resolve();
        await page.waitForFunction((button) => !button.disabled, handle);
        assert.equal(new URL(page.url()).pathname, '/app');
        assert.equal(
          await page.getByLabel('你想完成什么', { exact: true }).inputValue(),
          '进入团队的迟到回包不能打断新目标',
        );
      } finally {
        release.resolve();
        arrived.resolve();
        await page.unroute('**' + path, hold);
      }
    },
  );

  await step(
    'source registration freezes one exact submission and rejects stale-page overwrites and incomplete current matches',
    async () => {
      await go(page, '/app/settings/sources');
      const dialog = await sourceForm(page, '券策略新增工程', 'added');
      await page.waitForFunction(() =>
        Object.entries(localStorage).some(
          ([key, value]) => key.endsWith(':add-source') && JSON.parse(value).path === 'added',
        ),
      );
      await go(other, '/app/settings/sources');
      await other.getByRole('button', { name: '添加工程', exact: true }).click();
      const stale = other.getByRole('dialog');
      const arrived = deferred(),
        release = deferred();
      let savedStatus;
      const lost = async (route) => {
        const response = await route.fetch();
        savedStatus = response.status();
        arrived.resolve();
        await release.promise;
        await route.abort('connectionreset');
      };
      await page.route('**/api/source-registrations', lost);
      const before = count('/api/source-registrations');
      try {
        activePage = page;
        await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
        await arrived.promise;
        assert.equal(savedStatus, 200);
        const original = (await draft(page, 'add-source')).pending;
        assert.equal(await dialog.getByLabel('工程名称', { exact: true }).isDisabled(), true);
        assert.equal(await dialog.getByLabel('使用范围', { exact: true }).isDisabled(), true);
        await stale.getByLabel('工程名称', { exact: true }).fill('旧页面覆盖尝试');
        await stale
          .getByText('已有一次操作等待核对，请关闭后重新打开；原操作已保留。', { exact: true })
          .waitFor();
        assert.deepEqual((await draft(other, 'add-source')).pending, original);
        release.resolve();
        await dialog
          .getByText('原操作已保留。请核对上次接入，不会重复提交。', { exact: true })
          .waitFor();
        const savedBytes = await readFile(join(root, 'clinx.config.json'));
        const changed = JSON.parse(savedBytes);
        const source = changed.sources.find((source) => source.id === original.source.id);
        source.name = '另一人更改的工程名';
        source.exclude = ['different-exclusion'];
        await writeFile(join(root, 'clinx.config.json'), JSON.stringify(changed, null, 2) + '\n');
        await dialog.getByRole('button', { name: '核对上次接入', exact: true }).click();
        await dialog.getByText('当前配置尚未与这次接入完全对应。', { exact: false }).waitFor();
        assert.deepEqual((await draft(page, 'add-source')).pending, original);
        assert.equal(count('/api/source-registrations'), before + 1);
        await writeFile(join(root, 'clinx.config.json'), savedBytes);
        await shot('source-current-config-mismatch');
        await dialog.getByRole('button', { name: '核对上次接入', exact: true }).click();
        await page
          .locator('article')
          .getByRole('heading', { name: '券策略新增工程', exact: true })
          .waitFor();
        assert.equal(count('/api/source-registrations'), before + 1);
        assert.equal(await draft(page, 'add-source'), null);
        const exact = (await readConfig()).sources.find(
          (source) => source.id === original.source.id,
        );
        assert.equal(exact.name, original.source.name);
        assert.deepEqual(exact.exclude, original.source.exclude);
      } finally {
        release.resolve();
        arrived.resolve();
        await page.unroute('**/api/source-registrations', lost);
        if (await other.getByRole('dialog').count()) await close(other);
      }
    },
  );

  await step(
    'closing a source-location preview prevents a later save and leaves the new page input intact',
    async () => {
      const dialog = await relocation(page);
      await dialog.getByLabel('新的本机位置', { exact: true }).fill('relocated');
      await dialog.getByLabel('原因', { exact: true }).fill('关闭预览前的原输入');
      const arrived = deferred(),
        release = deferred();
      const hold = async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        arrived.resolve();
        await release.promise;
        await route.fulfill({ response });
      };
      await page.route('**/api/source-locations/preview', hold);
      const before = count('/api/source-locations', 'PATCH');
      const handle = await dialog
        .getByRole('button', { name: '保存位置', exact: true })
        .elementHandle();
      try {
        await dialog.getByRole('button', { name: '保存位置', exact: true }).click();
        await arrived.promise;
        assert.equal(await dialog.getByLabel('新的本机位置', { exact: true }).isDisabled(), true);
        await close(page);
        await page.locator('[data-nav="home"]').click();
        await page.getByLabel('你想完成什么', { exact: true }).fill('工程预览关闭后继续写新需求');
        release.resolve();
        await page.waitForFunction((button) => !button.disabled, handle);
        assert.equal(count('/api/source-locations', 'PATCH'), before);
        assert.equal((await readConfig()).sources.find((source) => source.id === 'main').path, '.');
        assert.equal(
          await page.getByLabel('你想完成什么', { exact: true }).inputValue(),
          '工程预览关闭后继续写新需求',
        );
        await go(page, '/app/settings/sources');
        const reopened = await relocation(page);
        assert.equal(
          await reopened.getByLabel('新的本机位置', { exact: true }).inputValue(),
          'relocated',
        );
        assert.equal(
          await reopened.getByLabel('原因', { exact: true }).inputValue(),
          '关闭预览前的原输入',
        );
        await close(page);
      } finally {
        release.resolve();
        arrived.resolve();
        await page.unroute('**/api/source-locations/preview', hold);
      }
    },
  );

  await step(
    'source relocation requires durable input and reconciles a lost save through authoritative current configuration',
    async () => {
      let dialog = await relocation(page);
      await dialog.getByLabel('原因', { exact: true }).fill('精确位置恢复验证');
      await page.waitForFunction(() =>
        Object.entries(localStorage).some(
          ([key, value]) =>
            key.endsWith(':source-location:main') &&
            JSON.parse(value).reason === '精确位置恢复验证',
        ),
      );
      await page.evaluate(() => {
        window.settingsLocationStorage = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.endsWith(':source-location:main'))
            throw new DOMException('Synthetic location storage refusal', 'QuotaExceededError');
          return window.settingsLocationStorage.call(this, key, value);
        };
      });
      const before = count('/api/source-locations', 'PATCH');
      try {
        await dialog.getByRole('button', { name: '保存位置', exact: true }).click();
        await dialog
          .getByText('本机暂时无法保留这次操作。输入仍在本页，请恢复浏览器存储后重试。', {
            exact: true,
          })
          .waitFor();
        assert.equal(count('/api/source-locations', 'PATCH'), before);
        assert.equal(await dialog.getByLabel('新的本机位置', { exact: true }).isEnabled(), true);
      } finally {
        await page.evaluate(() => {
          Storage.prototype.setItem = window.settingsLocationStorage;
        });
      }
      let savedStatus;
      const lost = async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        const response = await route.fetch();
        savedStatus = response.status();
        await route.abort('connectionreset');
      };
      await page.route('**/api/source-locations', lost);
      try {
        await dialog.getByRole('button', { name: '保存位置', exact: true }).click();
        await dialog.getByText('原操作等待核对，输入已锁定。', { exact: false }).waitFor();
        assert.equal(savedStatus, 200);
        assert.equal(count('/api/source-locations', 'PATCH'), before + 1);
        const original = (await draft(page, 'source-location:main')).pending;
        assert.equal(original.source.path, 'relocated');
        assert.equal(await dialog.getByLabel('新的本机位置', { exact: true }).isDisabled(), true);
        await close(page);
        await go(page, '/app/settings/sources');
        dialog = await relocation(page);
        assert.deepEqual((await draft(page, 'source-location:main')).pending, original);
        await shot('source-location-pending');
        await dialog.getByRole('button', { name: '核对当前位置', exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(count('/api/source-locations', 'PATCH'), before + 1);
        assert.equal(await draft(page, 'source-location:main'), null);
        assert.equal(
          (await readConfig()).sources.find((source) => source.id === 'main').path,
          'relocated',
        );
      } finally {
        await page.unroute('**/api/source-locations', lost);
      }
    },
  );

  await step(
    'an exact unsaved location refusal permits a new review while preserving the original fields',
    async () => {
      const dialog = await relocation(page);
      await dialog.getByLabel('新的本机位置', { exact: true }).fill('relocated-again');
      await dialog.getByLabel('原因', { exact: true }).fill('并发配置变更后重新核对');
      let changed = false;
      const stale = async (route) => {
        if (route.request().method() !== 'PATCH') return route.continue();
        if (!changed) {
          changed = true;
          const file = join(root, 'clinx.config.json');
          await writeFile(file, (await readFile(file, 'utf8')) + '\n');
        }
        await route.continue();
      };
      await page.route('**/api/source-locations', stale);
      const before = count('/api/source-locations', 'PATCH');
      try {
        await dialog.getByRole('button', { name: '保存位置', exact: true }).click();
        await dialog
          .getByText('本次尚未保存，输入已保留，可重新核对并保存位置。', { exact: false })
          .waitFor();
        assert.equal((await draft(page, 'source-location:main')).pending, undefined);
        assert.equal(await dialog.getByLabel('新的本机位置', { exact: true }).isEnabled(), true);
        assert.equal(
          await dialog.getByLabel('原因', { exact: true }).inputValue(),
          '并发配置变更后重新核对',
        );
        await dialog.getByRole('button', { name: '保存位置', exact: true }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(count('/api/source-locations', 'PATCH'), before + 2);
        assert.equal(
          (await readConfig()).sources.find((source) => source.id === 'main').path,
          'relocated-again',
        );
      } finally {
        await page.unroute('**/api/source-locations', stale);
      }
    },
  );

  await step(
    'first workspace setup remains reachable for read-only reconciliation after its response is lost',
    async () => {
      await go(page, '/app/settings/sources', emptyReview);
      await page.getByRole('button', { name: '连接工程', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('工程名称', { exact: true }).fill('首次券策略工程');
      await dialog.getByLabel('本机代码位置', { exact: true }).fill('.');
      await dialog.getByLabel('使用范围', { exact: true }).fill('src');
      let savedStatus;
      const lost = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        savedStatus = response.status();
        await route.abort('connectionreset');
      };
      await page.route('**/api/workspace', lost);
      const before = count('/api/workspace');
      try {
        await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
        await dialog
          .getByText('原操作已保留。请核对上次接入，不会重复提交。', { exact: true })
          .waitFor();
        assert.equal(savedStatus, 200);
        const original = (await draft(page, 'setup-workspace')).pending;
        await close(page);
        await go(page, '/app/settings/sources', emptyReview);
        await page.getByRole('button', { name: '核对上次接入', exact: true }).click();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: '核对上次接入', exact: true })
          .click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        assert.equal(count('/api/workspace'), before + 1);
        assert.equal(await draft(page, 'setup-workspace'), null);
        const current = JSON.parse(await readFile(join(emptyRoot, 'clinx.config.json'), 'utf8'));
        assert.equal(current.displayName, original.submission.setup.displayName);
        assert.equal(current.sources.length, 1);
        assert.deepEqual(current.sources[0], original.source);
      } finally {
        await page.unroute('**/api/workspace', lost);
      }
    },
  );

  await step(
    'settings journeys preserve read permissions and never dispatch execution or external invitations',
    async () => {
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      assert.deepEqual(dispatches, []);
      const readonly = await api(emptyReview, '/api/product/teams');
      assert.equal(readonly.data.capabilities.canManage, false);
      const denied = await api(emptyReview, '/api/product/teams', {
        method: 'POST',
        body: JSON.stringify({ requestId: randomUUID(), name: 'Blocked', memberName: 'Blocked' }),
      });
      assert.equal(denied.status, 403);
      const same = (await api(review, '/api/product/teams')).data.connections;
      assert.equal(same.length, 2);
      assert.equal(same.filter((entry) => entry.id === joinedId).length, 1);
    },
  );
} catch (error) {
  failure = error;
} finally {
  for (const release of releases) release();
  await clean('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  const localStopped = await clean('local-server', async () => {
    if (review) await review.stop();
  });
  const emptyStopped = await clean('empty-server', async () => {
    if (emptyReview) await emptyReview.stop();
  });
  const teamStopped = await clean('team-server', async () => {
    if (team) await team.close();
  });
  if (localStopped)
    await clean('local-directory', () => rm(root, { recursive: true, force: true }));
  if (emptyStopped)
    await clean('empty-directory', () => rm(emptyRoot, { recursive: true, force: true }));
  if (teamStopped)
    await clean('team-directory', () => rm(teamRoot, { recursive: true, force: true }));
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        scope: 'Isolated installed-package settings, team-connection and source-location journeys',
        packageRoot,
        fixturePaths,
        passed:
          !failure &&
          !cleanupFailures.length &&
          steps.length === 10 &&
          steps.every((step) => step.passed),
        journeyFailure: failure?.message ?? null,
        steps,
        cleanupResults,
        pageErrors: errors,
        externalRequests: external,
        modelExecutionDispatches: dispatches,
        mutations,
        realModelsStarted: false,
      },
      null,
      2,
    ) + '\n',
  );
}
if (failure) throw failure;
if (cleanupFailures.length)
  throw new AggregateError(cleanupFailures, 'Settings fixture cleanup failed');
