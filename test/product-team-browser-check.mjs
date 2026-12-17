// End-to-end product acceptance with a real local HTTP server and isolated browsers.
// Pass an existing Playwright installation. No model, execution host or user browser is used.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, realpath, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startReview } from '../dist/review.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = resolve('.clinx/product-browser-acceptance/team-final');
await mkdir(artifacts, { recursive: true });
await rm(join(artifacts, 'failure.png'), { force: true });
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-team-product-empty-')));
const steps = [];
const errors = [];
const statuses = [];
let browser;
let review;
let admin;
let reviewer;
let adminContext;
let reviewerContext;
let teamOrigin = '';
let requirementPath = '';
let artifactPath = '';
let reviewerSecret = '';
let uploadedBytes;
async function step(name, operation) {
  try {
    await operation();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    const active = reviewer && !reviewer.isClosed() && name.includes('reviewer') ? reviewer : admin;
    steps.push({
      name,
      passed: false,
      error: error.message,
      visibleText: active ? (await active.locator('body').innerText()).slice(0, 9000) : '',
    });
    if (active)
      await active
        .screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
        .catch(() => {});
    throw error;
  }
}
async function actorRequest(page, path) {
  return page.evaluate(async (path) => {
    const token = sessionStorage.getItem('clinx-product-team-access') || '';
    const response = await fetch(path, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      credentials: 'same-origin',
      cache: 'no-store',
    });
    let value;
    try {
      value = await response.json();
    } catch {
      value = null;
    }
    return { status: response.status, value };
  }, path);
}
try {
  // There is intentionally no clinx.config.json and no source repository.
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowTeamWrites: true,
    allowWorkspaceSetup: true,
    allowFeedback: true,
    allowAttachments: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  adminContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  admin = await adminContext.newPage();
  admin.setDefaultTimeout(15000);
  admin.on('pageerror', (error) => errors.push(error.message));
  await step(
    'create team before connecting code and enter by one-use ticket without typing administrator credentials',
    async () => {
      await admin.goto(review.origin + '/app/team' + new URL(review.url).hash, {
        waitUntil: 'networkidle',
      });
      await admin.getByRole('button', { name: '创建团队', exact: true }).click();
      const dialog = admin.getByRole('dialog');
      await dialog.getByLabel('团队名称', { exact: true }).fill('商用产品验收团队');
      await dialog.getByLabel('你的姓名', { exact: true }).fill('验收管理员');
      await dialog.getByRole('button', { name: '创建并进入', exact: true }).click();
      await admin.waitForURL(
        (url) => url.origin !== review.origin && url.pathname.startsWith('/app'),
      );
      await admin.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
      teamOrigin = new URL(admin.url()).origin;
      assert.equal(new URL(admin.url()).searchParams.has('ticket'), false);
      assert.equal(new URL(admin.url()).hash.includes('token'), false);
      const identity = await actorRequest(admin, '/api/team/me');
      assert.equal(identity.status, 200);
      assert.equal(identity.value.member.role, 'maintainer');
      assert.equal(identity.value.member.name, '验收管理员');
      assert.equal(identity.value.workspace.name, '商用产品验收团队');
      assert.equal(await admin.getByLabel('访问凭据', { exact: true }).count(), 0);
      assert.ok((await adminContext.cookies(teamOrigin)).length > 0);
      await assert.rejects(stat(join(root, 'clinx.config.json')), { code: 'ENOENT' });
      await admin.screenshot({ path: join(artifacts, '01-created-team.png'), fullPage: true });
    },
  );
  await step(
    'create a real project and project-scoped knowledge resource without engineering setup',
    async () => {
      await admin.goto(teamOrigin + '/app/projects', { waitUntil: 'networkidle' });
      await admin.getByRole('button', { name: '新建项目', exact: true }).first().click();
      let dialog = admin.getByRole('dialog');
      await dialog.getByLabel('项目名称', { exact: true }).fill('共享交付项目');
      await dialog.getByLabel('项目用途', { exact: true }).fill('沉淀团队约定、知识与可审阅成果。');
      await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
      await admin.getByRole('heading', { name: '共享交付项目', exact: true }).waitFor();
      assert.equal(await admin.locator('.loading').count(), 0);
      await admin.goto(teamOrigin + '/app/resources', { waitUntil: 'networkidle' });
      await admin.getByRole('button', { name: '添加资源', exact: true }).first().click();
      dialog = admin.getByRole('dialog');
      await dialog.getByLabel('名称', { exact: true }).fill('成果验收约定');
      await dialog
        .getByLabel('解决什么问题', { exact: true })
        .fill('所有成员使用同一组交付与核对规则。');
      await dialog
        .getByLabel('内容与使用说明', { exact: true })
        .fill('# 验收约定\n\n审阅共享副本，核对需求版本，再记录明确结论。');
      await dialog.getByLabel('共享交付项目', { exact: true }).check();
      await dialog.getByRole('button', { name: '添加资源', exact: true }).click();
      await admin.getByRole('heading', { name: '成果验收约定', exact: true }).waitFor();
      await admin.getByRole('link', { name: '共享交付项目', exact: true }).last().waitFor();
      assert.equal(await admin.locator('.loading').count(), 0);
      const catalog = (await actorRequest(admin, '/api/product/catalog')).value;
      assert.equal(catalog.projects.length, 1);
      assert.equal(catalog.resources.length, 1);
      assert.deepEqual(catalog.resources[0].projectIds, [catalog.projects[0].id]);
      await admin.screenshot({ path: join(artifacts, '02-project-knowledge.png'), fullPage: true });
    },
  );
  await step(
    'create a reviewer using member controls and reveal its credential only in the immediate response',
    async () => {
      await admin.getByRole('link', { name: '成员与设置', exact: true }).click();
      await admin.getByRole('heading', { name: '成员与权限', exact: true }).waitFor();
      await admin.getByRole('button', { name: '添加成员', exact: true }).click();
      const dialog = admin.getByRole('dialog');
      await dialog.getByLabel('成员姓名', { exact: true }).fill('验收审阅者');
      await dialog.getByLabel('角色', { exact: true }).selectOption('reviewer');
      await dialog.getByRole('button', { name: '创建成员并取得凭证', exact: true }).click();
      const credentialDialog = admin.getByRole('dialog');
      await credentialDialog.getByLabel('个人登录凭证', { exact: true }).waitFor();
      reviewerSecret = await credentialDialog
        .getByLabel('个人登录凭证', { exact: true })
        .inputValue();
      assert.match(reviewerSecret, /^[a-f0-9]{64}$/i);
      await credentialDialog.getByRole('button', { name: '已保存，关闭', exact: true }).click();
      await admin.getByRole('row').filter({ hasText: '验收审阅者' }).waitFor();
      const retained = await admin.evaluate(() =>
        Object.keys(localStorage)
          .map((key) => localStorage.getItem(key))
          .join('\n'),
      );
      assert.equal(retained.includes(reviewerSecret), false);
      const directory = await actorRequest(admin, '/api/team/members');
      assert.equal(JSON.stringify(directory.value).includes(reviewerSecret), false);
      await admin.screenshot({ path: join(artifacts, '03-members.png'), fullPage: true });
    },
  );
  await step(
    'global create opens a real requirement and an uploaded Markdown artifact is stored before review',
    async () => {
      await admin.getByRole('button', { name: '新建需求', exact: true }).click();
      let dialog = admin.getByRole('dialog');
      await dialog.getByLabel('需求标题', { exact: true }).fill('可独立审阅的交付');
      await dialog
        .getByLabel('预期结果', { exact: true })
        .fill('团队审阅者无需访问作者磁盘即可核对完整成果。');
      await dialog
        .getByLabel('验收标准', { exact: true })
        .fill('正文可直接阅读\n下载内容与上传原件完全一致\n结论绑定确切成果版本');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await admin.getByRole('heading', { name: '可独立审阅的交付', exact: true }).waitFor();
      requirementPath = new URL(admin.url()).pathname;
      await admin.getByRole('button', { name: '提交成果', exact: true }).first().click();
      dialog = admin.getByRole('dialog');
      await dialog
        .getByLabel('交付说明', { exact: true })
        .fill('验收原件：可供团队独立阅读、下载与审阅。');
      uploadedBytes = Buffer.from(
        '# 完整交付原件\n\n此正文来自真实上传的 Markdown 文件。\n\n- 已实现独立审阅\n- 下载字节必须一致\n\n<script>throw new Error("must remain text")</script>\n',
      );
      await dialog.getByLabel('选择文件', { exact: true }).setInputFiles({
        name: 'delivery-review.md',
        mimeType: 'text/markdown',
        buffer: uploadedBytes,
      });
      await dialog.getByRole('button', { name: '上传到团队', exact: true }).click();
      await dialog.getByText('已存入团队', { exact: true }).waitFor();
      const reference = await dialog.getByLabel('成果链接', { exact: true }).inputValue();
      assert.equal(new URL(reference).origin, teamOrigin);
      artifactPath = new URL(reference).pathname;
      assert.match(artifactPath, /^\/app\/team\/artifacts\/[a-f0-9-]{36}$/);
      await dialog.getByRole('button', { name: '提交成果供审阅', exact: true }).click();
      await admin.getByRole('dialog').waitFor({ state: 'hidden' });
      await admin.getByRole('link', { name: '成果与审阅', exact: true }).click();
      await admin.getByRole('link', { name: '阅读附件', exact: true }).waitFor();
      await admin.screenshot({ path: join(artifacts, '04-stored-result.png'), fullPage: true });
    },
  );
  await step(
    'reviewer signs in separately, reads the entire saved artifact and downloads identical bytes',
    async () => {
      reviewerContext = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        locale: 'zh-CN',
        acceptDownloads: true,
      });
      reviewer = await reviewerContext.newPage();
      reviewer.setDefaultTimeout(15000);
      reviewer.on('pageerror', (error) => errors.push(error.message));
      await reviewer.goto(teamOrigin + artifactPath, { waitUntil: 'networkidle' });
      await reviewer.getByRole('heading', { name: '进入团队空间', exact: true }).waitFor();
      await reviewer.getByLabel('访问凭据', { exact: true }).fill(reviewerSecret);
      await reviewer.getByRole('button', { name: '连接', exact: true }).click();
      await reviewer.getByRole('heading', { name: 'delivery-review.md', exact: true }).waitFor();
      await reviewer.locator('.reader pre').waitFor();
      assert.equal(
        await reviewer.locator('.reader pre').textContent(),
        uploadedBytes.toString('utf8'),
      );
      assert.deepEqual(errors, []);
      const pendingDownload = reviewer.waitForEvent('download');
      await reviewer.getByRole('button', { name: '下载原文件', exact: true }).first().click();
      const download = await pendingDownload;
      assert.equal(download.suggestedFilename(), 'delivery-review.md');
      assert.deepEqual(await readFile(await download.path()), uploadedBytes);
      const me = await actorRequest(reviewer, '/api/team/me');
      assert.equal(me.value.member.role, 'reviewer');
      await reviewer.screenshot({
        path: join(artifacts, '05-independent-reader.png'),
        fullPage: true,
      });
    },
  );
  await step(
    'reviewer decision binds the exact submitted candidate digest and requirement revision',
    async () => {
      await reviewer.goto(teamOrigin + requirementPath + '?tab=results', {
        waitUntil: 'networkidle',
      });
      await reviewer.getByRole('button', { name: '审阅此成果', exact: true }).click();
      const dialog = reviewer.getByRole('dialog');
      await dialog.getByLabel('审阅结论', { exact: true }).selectOption('accepted');
      await dialog
        .getByLabel('审阅说明', { exact: true })
        .fill('已阅读团队保存的完整原件并核对下载字节，同意此成果。');
      await dialog.getByRole('button', { name: '提交审阅结论', exact: true }).click();
      await reviewer.getByText('已确认此成果', { exact: true }).waitFor();
      const id = requirementPath.split('/').at(-1);
      const snapshot = (await actorRequest(reviewer, '/api/team/requirements/' + id)).value;
      const events = snapshot.events.items;
      const candidate = events.find((event) => event.kind === 'candidate');
      const decision = events.find(
        (event) => event.kind === 'decision' && event.data.kind === 'candidate',
      );
      assert.ok(candidate);
      assert.ok(decision);
      assert.equal(decision.data.candidate.id, candidate.data.id);
      assert.equal(decision.data.candidate.digest, candidate.data.digest);
      assert.equal(decision.data.requirementRevision, candidate.data.requirementRevision);
      assert.equal(decision.data.verdict, 'accepted');
      await reviewer.screenshot({ path: join(artifacts, '06-exact-review.png'), fullPage: true });
    },
  );
  await step(
    'administrator revocation immediately rejects the old reviewer credential and artifact read with 401',
    async () => {
      await admin.goto(teamOrigin + '/app/team?tab=members', { waitUntil: 'networkidle' });
      const row = admin.getByRole('row').filter({ hasText: '验收审阅者' });
      await row.getByRole('button', { name: '撤销', exact: true }).click();
      await admin
        .getByRole('dialog')
        .getByRole('button', { name: '撤销访问', exact: true })
        .click();
      await admin
        .getByRole('row')
        .filter({ hasText: '验收审阅者' })
        .getByText('已撤销', { exact: true })
        .waitFor();
      const identity = await actorRequest(reviewer, '/api/team/me');
      assert.equal(identity.status, 401);
      const artifactId = artifactPath.split('/').at(-1);
      const content = await actorRequest(
        reviewer,
        '/api/product/artifacts/' + artifactId + '/content',
      );
      assert.equal(content.status, 401);
      statuses.push(
        { operation: 'revokedIdentity', status: identity.status },
        { operation: 'revokedArtifact', status: content.status },
      );
      await reviewer.reload({ waitUntil: 'networkidle' });
      await reviewer.getByRole('heading', { name: '进入团队空间', exact: true }).waitFor();
      await admin.screenshot({ path: join(artifacts, '07-revoked-member.png'), fullPage: true });
    },
  );
  await step(
    'explicit administrator logout clears the automatic cookie session and stays signed out after refresh',
    async () => {
      await admin.getByRole('button', { name: '退出当前身份', exact: true }).click();
      await admin.getByRole('heading', { name: '进入团队空间', exact: true }).waitFor();
      const response = await adminContext.request.get(teamOrigin + '/api/team/me');
      assert.equal(response.status(), 401);
      statuses.push({ operation: 'afterLogout', status: response.status() });
      await admin.reload({ waitUntil: 'networkidle' });
      await admin.getByRole('heading', { name: '进入团队空间', exact: true }).waitFor();
      assert.equal(await admin.getByRole('link', { name: '成员与设置', exact: true }).count(), 0);
      await assert.rejects(stat(join(root, 'clinx.config.json')), { code: 'ENOENT' });
      assert.deepEqual(errors, []);
      await admin.screenshot({ path: join(artifacts, '08-signed-out.png'), fullPage: true });
    },
  );
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  reviewerSecret = '';
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        steps,
        pageErrors: errors,
        statuses,
        createdBeforeEngineering: steps.some(
          (step) => step.passed && step.name.startsWith('create team before'),
        ),
      },
      null,
      2,
    ),
  );
  console.log('TEAM_ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  await rm(root, { recursive: true, force: true });
}
