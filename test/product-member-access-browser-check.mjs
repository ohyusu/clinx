// Isolated real HTTP member journeys. No model, execution host, real member, or external invitation.
// Usage: node this-file PLAYWRIGHT_MODULE ARTIFACT_DIRECTORY
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initTeamStore, addTeamMember, getTeamRequirement } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  createProductProject,
  createProductResource,
  readProductProject,
} from '../dist/product-catalog.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-browser-acceptance/member-access');
await mkdir(artifacts, { recursive: true });
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-member-access-')));
await writeFile(
  join(artifacts, 'fixture-paths.json'),
  JSON.stringify({ team: root }, null, 2) + '\n',
);
const steps = [],
  pageErrors = [],
  external = [],
  dispatches = [],
  mutations = [],
  cleanup = [];
let browser, server, admin, activePage, journeyFailure;
const cleanupFailures = [];
const releases = [];
let owner,
  workspace,
  project,
  resource,
  contributorSecret = '',
  contributorId = '';
const deferred = () => {
  let resolve;
  const promise = new Promise((done, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Timed out waiting for the isolated member request')),
      45000,
    );
    resolve = () => {
      clearTimeout(timeout);
      done();
    };
  });
  releases.push(resolve);
  return { promise, resolve };
};
async function step(name, action) {
  try {
    await action();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({ name, passed: false, error: error.message });
    await activePage
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function clean(name, action) {
  try {
    await action();
    cleanup.push({ name, passed: true });
    return true;
  } catch (error) {
    cleanup.push({ name, passed: false, error: error.message });
    cleanupFailures.push(error);
    return false;
  }
}
async function request(path, token = owner.credential, options = {}) {
  const response = await fetch(server.origin + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  });
  return { status: response.status, value: await response.json() };
}
async function directory() {
  const result = await request('/api/team/members');
  assert.equal(result.status, 200);
  return result.value.members;
}
async function watch(page) {
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin !== server.origin) return;
    if (
      ['POST', 'PATCH'].includes(req.method()) &&
      /^\/api\/team\/members(?:\/|$)/.test(url.pathname)
    )
      mutations.push({ method: req.method(), path: url.pathname, payload: req.postDataJSON() });
    if (/\/api\/(?:host|goals|codex)|\/continue\//.test(url.pathname))
      dispatches.push(url.pathname);
  });
  return page;
}
async function context() {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    locale: 'zh-CN',
  });
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (!['http:', 'https:'].includes(url.protocol) || url.origin === server.origin)
      return route.continue();
    external.push(url.origin);
    await route.abort();
  });
  return ctx;
}
async function signIn(page, token, path = '/app/team?tab=members') {
  await page.goto(server.origin + path, { waitUntil: 'networkidle' });
  await page.getByLabel('访问凭据', { exact: true }).fill(token);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page.getByRole('heading', { name: '成员与权限', exact: true }).waitFor();
}
async function members(page) {
  activePage = page;
  await page.goto(server.origin + '/app/team?tab=members', { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: '成员与权限', exact: true }).waitFor();
}
async function addForm(page, name, role = 'contributor') {
  await page.getByRole('button', { name: '添加成员', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('成员姓名', { exact: true }).fill(name);
  await dialog.getByLabel('角色', { exact: true }).selectOption(role);
  return dialog;
}
async function closeCredential(page) {
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('个人登录凭证', { exact: true }).waitFor();
  const secret = await dialog.getByLabel('个人登录凭证', { exact: true }).inputValue();
  assert.match(secret, /^[a-f0-9]{64}$/);
  await dialog
    .locator('.dialog-footer')
    .getByRole('button', { name: '已保存，关闭', exact: true })
    .click();
  await page.getByRole('button', { name: '添加成员', exact: true }).waitFor();
  return secret;
}
async function pending(page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.includes(':team-member-change:'));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  });
}
async function noSecretDraft(page, secret) {
  const contains = await page.evaluate(
    (secret) => Object.values(localStorage).some((value) => value.includes(secret)),
    secret,
  );
  assert.equal(contains, false);
}
try {
  workspace = await initTeamStore(root, { name: '成员加入与权限 · 隔离验收' });
  owner = await addTeamMember(root, { id: 'owner', name: '团队管理员', role: 'maintainer' });
  const viewer = await addTeamMember(root, { id: 'viewer', name: '只读同事', role: 'viewer' });
  const access = { mode: 'team', credential: owner.credential, space: workspace.id };
  project = (
    await createProductProject(
      root,
      {
        requestId: randomUUID(),
        project: { name: '新成员上手项目', description: '通过真实项目和资料完成第一项需求。' },
      },
      access,
    )
  ).project;
  resource = (
    await createProductResource(
      root,
      {
        requestId: randomUUID(),
        resource: {
          type: 'knowledge',
          name: '成员工作说明',
          content: '先核对项目目标，再写清预期结果与验收标准。',
          projectIds: [project.id],
        },
      },
      access,
    )
  ).resource;
  server = await startTeamServer(root, { port: 0 });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const adminContext = await context();
  admin = await watch(await adminContext.newPage());
  activePage = admin;
  await signIn(admin, owner.credential);

  await step(
    'administrator delivers a real member identity with secret-free joining instructions and honest local reachability',
    async () => {
      const before = mutations.length;
      const dialog = await addForm(admin, '新加入贡献者');
      await dialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      const credential = admin.getByRole('dialog');
      await credential.getByLabel('个人登录凭证', { exact: true }).waitFor();
      contributorSecret = await credential.getByLabel('个人登录凭证', { exact: true }).inputValue();
      assert.equal(
        await credential.getByLabel('团队入口', { exact: true }).inputValue(),
        server.origin + '/app',
      );
      const reachability = credential
        .getByRole('region', { name: '成员加入方式', exact: true })
        .getByRole('paragraph')
        .filter({ hasText: '只能在运行该团队服务的电脑上打开' });
      await reachability.waitFor({ state: 'visible' });
      assert.equal(
        await reachability.innerText(),
        '这是本机地址，只能在运行该团队服务的电脑上打开。其他电脑加入前，需要管理员提供已部署、可访问的团队 HTTPS 地址。',
      );
      await admin.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async () => {
              throw new Error('Synthetic denied clipboard');
            },
          },
        }),
      );
      await credential.getByRole('button', { name: '复制加入说明', exact: true }).click();
      const guide = await credential.getByLabel('加入说明', { exact: true }).inputValue();
      assert.ok(guide.includes(server.origin + '/app'));
      assert.ok(guide.includes('贡献者'));
      assert.ok(!guide.includes(contributorSecret));
      assert.ok(!guide.includes('#token'));
      await admin.screenshot({
        path: join(artifacts, '01-joining-instructions.png'),
        fullPage: true,
      });
      assert.equal(await closeCredential(admin), contributorSecret);
      assert.equal(mutations.length, before + 1);
      contributorId = (await directory()).find((member) => member.name === '新加入贡献者').id;
      await noSecretDraft(admin, contributorSecret);
      assert.equal(await pending(admin), null);
    },
  );

  const contributorContext = await context();
  const contributor = await watch(await contributorContext.newPage());
  await step(
    'new contributor signs in independently and reaches a real project, knowledge and first saved requirement',
    async () => {
      activePage = contributor;
      await signIn(contributor, contributorSecret);
      await contributor
        .getByRole('heading', { name: '当前身份：新加入贡献者 · 贡献者', exact: true })
        .waitFor();
      await contributor.getByRole('link', { name: '查看项目', exact: true }).click();
      await contributor.getByRole('link', { name: project.name, exact: true }).first().click();
      await contributor.getByRole('heading', { name: project.name, exact: true }).waitFor();
      await contributor.goto(server.origin + '/app/resources/' + resource.id, {
        waitUntil: 'networkidle',
      });
      await contributor.getByRole('heading', { name: resource.name, exact: true }).waitFor();
      await contributor
        .getByRole('region', { name: '资源正文', exact: true })
        .locator('.reader-prose')
        .getByText('先核对项目目标，再写清预期结果与验收标准。', { exact: true })
        .waitFor();
      await contributor.goto(server.origin + '/app?compose=1&project=' + project.id, {
        waitUntil: 'networkidle',
      });
      await contributor
        .getByLabel('你想完成什么', { exact: true })
        .fill('让同事能够从项目资料开始，完成第一项明确需求。');
      await contributor.getByRole('button', { name: '开始整理需求', exact: true }).click();
      const dialog = contributor.getByRole('dialog');
      await dialog.getByLabel('需求标题', { exact: true }).fill('新成员第一项需求');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await contributor.getByRole('heading', { name: '新成员第一项需求', exact: true }).waitFor();
      const id = new URL(contributor.url()).pathname.split('/').at(-1);
      const saved = await getTeamRequirement(root, contributorSecret, id);
      assert.equal(saved.requirement.title, '新成员第一项需求');
      assert.ok((await readProductProject(root, project.id, access)).workIds.includes(id));
      await contributor.screenshot({
        path: join(artifacts, '02-first-requirement.png'),
        fullPage: true,
      });
    },
  );

  await step(
    'storage failure prevents member HTTP and explicit retry after storage recovery creates only one member',
    async () => {
      await members(admin);
      const dialog = await addForm(admin, '存储恢复成员');
      const before = mutations.length;
      await admin.evaluate(() => {
        window.originalMemberSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.includes(':team-member-change:'))
            throw new DOMException('Synthetic full storage', 'QuotaExceededError');
          return window.originalMemberSetItem.call(this, key, value);
        };
      });
      await dialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      await dialog.getByText('本机尚未保存这次成员操作状态', { exact: false }).waitFor();
      assert.equal(mutations.length, before);
      assert.equal(
        await dialog.getByLabel('成员姓名', { exact: true }).inputValue(),
        '存储恢复成员',
      );
      assert.equal(await dialog.getByLabel('成员姓名', { exact: true }).isEnabled(), true);
      await admin.evaluate(() => {
        Storage.prototype.setItem = window.originalMemberSetItem;
        delete window.originalMemberSetItem;
      });
      await dialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      await closeCredential(admin);
      assert.equal(mutations.length, before + 1);
      assert.equal(
        (await directory()).filter((member) => member.name === '存储恢复成员').length,
        1,
      );
    },
  );

  await step(
    'two administrator tabs preserve the first reservation, late responses do not refresh a new page, and stale confirmation cannot clear newer work',
    async () => {
      await members(admin);
      const other = await watch(await adminContext.newPage());
      await signIn(other, owner.credential);
      await admin
        .getByRole('row')
        .filter({ hasText: '新加入贡献者' })
        .getByRole('button', { name: '编辑', exact: true })
        .click();
      await admin
        .getByRole('dialog')
        .getByLabel('成员姓名', { exact: true })
        .fill('已核对的贡献者');
      await other
        .getByRole('row')
        .filter({ hasText: '只读同事' })
        .getByRole('button', { name: '编辑', exact: true })
        .click();
      await other
        .getByRole('dialog')
        .getByLabel('成员姓名', { exact: true })
        .fill('另一页只读同事');
      const committed = deferred(),
        release = deferred(),
        delivered = deferred();
      releases.push(release.resolve);
      const target = '**/api/team/members/' + contributorId;
      await admin.route(target, async (route) => {
        const response = await route.fetch();
        committed.resolve();
        await release.promise;
        await route.fulfill({ response });
        delivered.resolve();
      });
      const before = mutations.length;
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: '保存成员', exact: true })
        .click();
      await committed.promise;
      const original = await pending(admin);
      await other
        .getByRole('dialog')
        .getByRole('button', { name: '保存成员', exact: true })
        .click();
      await other
        .getByRole('dialog')
        .getByText('另一页面已更新成员操作', { exact: false })
        .waitFor();
      assert.equal(mutations.length, before + 1);
      assert.deepEqual(await pending(other), original);
      let catalogReads = 0;
      admin.on('request', (req) => {
        if (new URL(req.url()).pathname === '/api/product/catalog') catalogReads++;
      });
      await admin
        .getByRole('dialog')
        .locator('.dialog-heading')
        .getByRole('button', { name: '关闭', exact: true })
        .click();
      await admin.locator('.sidebar').getByRole('link', { name: '项目', exact: true }).click();
      await admin.waitForURL(server.origin + '/app/projects');
      await admin.getByRole('heading', { name: '项目', exact: true }).waitFor();
      const stableReads = catalogReads;
      release.resolve();
      await delivered.promise;
      await admin.unroute(target);
      await admin.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      assert.equal(new URL(admin.url()).pathname, '/app/projects');
      assert.equal(catalogReads, stableReads);
      assert.deepEqual(await pending(admin), original);
      await other
        .getByRole('dialog')
        .getByRole('button', { name: '读取目录并核对', exact: true })
        .click();
      await other.getByRole('button', { name: '确认当前状态并继续', exact: true }).waitFor();
      const third = await watch(await adminContext.newPage());
      await signIn(third, owner.credential);
      await third.getByRole('button', { name: '确认当前状态并继续', exact: true }).click();
      await third.getByRole('button', { name: '添加成员', exact: true }).waitFor();
      const held = deferred(),
        releaseNew = deferred();
      releases.push(releaseNew.resolve);
      await third.route('**/api/team/members', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        held.resolve();
        await releaseNew.promise;
        await route.continue();
      });
      const nextDialog = await addForm(third, '跨页后续成员', 'viewer');
      await nextDialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      await held.promise;
      const next = await pending(third);
      assert.notEqual(next.marker, original.marker);
      await other.getByRole('button', { name: '确认当前状态并继续', exact: true }).click();
      await other.getByText('另一页面已更新成员操作', { exact: false }).waitFor();
      assert.deepEqual(await pending(other), next);
      releaseNew.resolve();
      await closeCredential(third);
      await third.unroute('**/api/team/members');
      assert.equal(
        (await directory()).filter((member) => member.name === '跨页后续成员').length,
        1,
      );
      await other.close();
      await third.close();
    },
  );

  await step(
    'lost create response keeps one member and recovers access only by explicit credential rotation',
    async () => {
      await members(admin);
      const before = mutations.length;
      const lost = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await route.fetch();
        await route.abort('failed');
      };
      await admin.route('**/api/team/members', lost);
      const dialog = await addForm(admin, '响应中断成员');
      await dialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      await dialog.getByRole('button', { name: '读取目录并核对', exact: true }).waitFor();
      const original = await pending(admin);
      await admin.unroute('**/api/team/members', lost);
      await dialog.getByRole('button', { name: '读取目录并核对', exact: true }).click();
      await admin.getByRole('button', { name: '重新生成登录凭证', exact: true }).click();
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: '重置登录凭证', exact: true })
        .click();
      const secret = await closeCredential(admin);
      assert.equal(
        mutations.slice(before).filter((item) => item.path === '/api/team/members').length,
        1,
      );
      assert.equal((await directory()).filter((member) => member.id === original.id).length, 1);
      assert.equal((await request('/api/team/me', secret)).value.member.credentialVersion, 2);
      await noSecretDraft(admin, secret);
      assert.equal(await pending(admin), null);
      await admin.getByRole('button', { name: '添加成员', exact: true }).click();
      assert.equal(
        await admin.getByRole('dialog').getByLabel('成员姓名', { exact: true }).inputValue(),
        '',
      );
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: '稍后继续', exact: true })
        .click();
    },
  );

  await step(
    'interruption before the server is recoverable by one explicit retry of the exact original creation',
    async () => {
      await members(admin);
      const lost = async (route) =>
        route.request().method() === 'POST' ? route.abort('failed') : route.continue();
      await admin.route('**/api/team/members', lost);
      const dialog = await addForm(admin, '发送前中断成员');
      const before = mutations.length;
      await dialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      await dialog.getByRole('button', { name: '读取目录并核对', exact: true }).waitFor();
      const original = await pending(admin);
      await admin.unroute('**/api/team/members', lost);
      await admin.reload({ waitUntil: 'networkidle' });
      await admin.getByRole('button', { name: '重试同一次创建', exact: true }).waitFor();
      assert.deepEqual(await pending(admin), original);
      assert.equal(mutations.length, before + 1);
      await admin.getByRole('button', { name: '重试同一次创建', exact: true }).click();
      await closeCredential(admin);
      assert.equal(mutations.length, before + 2);
      assert.deepEqual(mutations.at(-1).payload, mutations.at(-2).payload);
      assert.equal((await directory()).filter((member) => member.id === original.id).length, 1);
      assert.equal(await pending(admin), null);
    },
  );

  await step(
    'current viewer permissions, last administrator protection, credential rotation and revocation remain authoritative',
    async () => {
      const viewerContext = await context();
      const viewerPage = await watch(await viewerContext.newPage());
      activePage = viewerPage;
      await signIn(viewerPage, viewer.credential);
      await viewerPage
        .getByRole('heading', { name: '当前身份：只读同事 · 只读成员', exact: true })
        .waitFor();
      assert.equal(
        await viewerPage.getByRole('button', { name: '添加成员', exact: true }).count(),
        0,
      );
      const denied = await request('/api/team/members', viewer.credential, {
        method: 'POST',
        body: JSON.stringify({ id: randomUUID(), name: '不得创建', role: 'maintainer' }),
      });
      assert.equal(denied.status, 403);
      const last = await request('/api/team/members/owner/revoke', owner.credential, {
        method: 'POST',
        body: JSON.stringify({ expectedCredentialVersion: 1 }),
      });
      assert.equal(last.status, 409);
      assert.equal(last.value.error.code, 'last_maintainer');
      await members(admin);
      await admin
        .getByRole('row')
        .filter({ hasText: '已核对的贡献者' })
        .getByRole('button', { name: '重置凭证', exact: true })
        .click();
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: '重置登录凭证', exact: true })
        .click();
      const replacement = await closeCredential(admin);
      assert.equal((await request('/api/team/me', contributorSecret)).status, 401);
      assert.equal((await request('/api/team/me', replacement)).status, 200);
      await admin
        .getByRole('row')
        .filter({ hasText: '已核对的贡献者' })
        .getByRole('button', { name: '撤销', exact: true })
        .click();
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: '撤销访问', exact: true })
        .click();
      await admin
        .getByRole('row')
        .filter({ hasText: '已核对的贡献者' })
        .getByText('已撤销', { exact: true })
        .waitFor();
      assert.equal((await request('/api/team/me', replacement)).status, 401);
      await contributor.reload({ waitUntil: 'networkidle' });
      await contributor.getByRole('heading', { name: '进入团队空间', exact: true }).waitFor();
      await viewerContext.close();
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(external, []);
      assert.deepEqual(dispatches, []);
    },
  );
} catch (error) {
  journeyFailure = error;
} finally {
  for (const release of releases) release();
  await clean('browser', () => browser?.close());
  const stopped = await clean('team-service', () => server?.close());
  if (stopped) await clean('owned-fixture', () => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        passed:
          !journeyFailure &&
          !cleanupFailures.length &&
          !pageErrors.length &&
          !external.length &&
          !dispatches.length,
        steps,
        pageErrors,
        external,
        dispatches,
        mutations,
        cleanup,
        ...(journeyFailure ? { failure: journeyFailure.message } : {}),
      },
      null,
      2,
    ) + '\n',
  );
  console.log('MEMBER_ACCESS_REPORT ' + join(artifacts, 'report.json'));
}
if (journeyFailure && cleanupFailures.length)
  throw new AggregateError(
    [journeyFailure, ...cleanupFailures],
    'Member journey and cleanup failed',
  );
if (journeyFailure) throw journeyFailure;
if (cleanupFailures.length)
  throw new AggregateError(cleanupFailures, 'Member journey cleanup failed');
