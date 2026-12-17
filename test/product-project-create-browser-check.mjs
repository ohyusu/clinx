// Real-browser project creation and recovery checks using synthetic team data only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initTeamStore, addTeamMember, listTeamRequirements } from '../dist/team-store.js';
import { createProductProject, readProductCatalog } from '../dist/product-catalog.js';
import { startTeamServer } from '../dist/team-server.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = resolve(process.argv[3] ?? '.clinx/product-browser-acceptance/project-create');
const executablePath = process.argv[4] || process.env.CLINX_BROWSER_EXECUTABLE;
await mkdir(artifacts, { recursive: true });
await rm(join(artifacts, 'failure.png'), { force: true });
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-project-create-')));
const steps = [];
const errors = [];
const counts = { create: 0, assignment: 0 };
let server;
let browser;
let page;
let member;
let workspace;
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
      visibleText: page ? (await page.locator('body').innerText()).slice(0, 9000) : '',
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
const listHref = (project) => '/app/team/requirements?project=' + project.id;
async function completeGoalEntry(project) {
  const dialog = page.getByRole('dialog');
  const goal = page.getByLabel('你想完成什么', { exact: true });
  await dialog.or(goal).first().waitFor({ state: 'visible' });
  if (!(await dialog.isVisible())) {
    const selector = page.getByLabel('新需求所属项目', { exact: true });
    await page.waitForFunction((id) => {
      const select = document.querySelector('[aria-label="新需求所属项目"]');
      return select && !select.disabled && select.value === id;
    }, project.id);
    assert.equal(await selector.inputValue(), project.id);
    await goal.fill('为' + project.name + '整理本次交付目标。');
    await page.getByRole('button', { name: '开始整理需求', exact: true }).click();
  }
  await dialog.getByLabel('所属项目', { exact: true }).waitFor();
  return dialog;
}
async function openCreate(project) {
  await page.goto(server.origin + listHref(project), { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '创建需求', exact: true }).first().click();
  const dialog = await completeGoalEntry(project);
  const selectedProject = dialog.getByLabel('所属项目', { exact: true });
  await selectedProject.waitFor();
  assert.equal(await selectedProject.inputValue(), project.id);
  return dialog;
}
async function fill(dialog, title) {
  await dialog.getByLabel('需求标题', { exact: true }).fill(title);
  await dialog.getByLabel('预期结果', { exact: true }).fill(title + '的原始交付目标');
  for (const [index, text] of ['刷新后仍属于原项目', '创建请求不得重复'].entries()) {
    const criterion = dialog.getByLabel('第 ' + (index + 1) + ' 条验收标准', { exact: true });
    if ((await criterion.count()) === 0)
      await dialog.getByRole('button', { name: '＋ 添加验收标准', exact: true }).click();
    await criterion.fill(text);
  }
}
async function assigned(project, id) {
  const catalog = await readProductCatalog(root, {
    mode: 'team',
    credential: member.credential,
    space: workspace.id,
  });
  assert.equal(catalog.projects.find((item) => item.id === project.id).workIds.includes(id), true);
  assert.equal(catalog.projects.filter((item) => item.workIds.includes(id)).length, 1);
}
try {
  workspace = await initTeamStore(root, { name: '项目创建验收团队' });
  const admin = await addTeamMember(root, { id: 'admin', name: '项目管理员', role: 'maintainer' });
  member = await addTeamMember(root, { id: 'creator', name: '需求创建者', role: 'contributor' });
  projects = [];
  for (const name of ['订单项目', '客服项目', '恢复验收项目'])
    projects.push(
      (
        await createProductProject(
          root,
          { requestId: randomUUID(), project: { name } },
          { mode: 'team', credential: admin.credential, space: workspace.id },
        )
      ).project,
    );
  server = await startTeamServer(root, { port: 0 });
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/team/requirements') counts.create++;
    if (request.method() === 'POST' && path === '/api/product/assignments') counts.assignment++;
  });
  await page.goto(server.origin + listHref(projects[0]), { waitUntil: 'networkidle' });
  await page.getByLabel('访问凭据', { exact: true }).fill(member.credential);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page
    .getByRole('heading', { name: projects[0].name + ' · 团队需求', exact: true })
    .waitFor();

  await step(
    'contributor starts a goal in a project and keeps actual project navigation through refresh',
    async () => {
      const dialog = await openCreate(projects[0]);
      await fill(dialog, '项目列表直接创建');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await page.getByRole('heading', { name: '项目列表直接创建', exact: true }).waitFor();
      const id = new URL(page.url()).pathname.split('/').at(-1);
      assert.equal(new URL(page.url()).searchParams.get('project'), projects[0].id);
      await assigned(projects[0], id);
      assert.equal(counts.create, 1);
      assert.equal(counts.assignment, 1);
      await page.reload({ waitUntil: 'networkidle' });
      const back = page.getByRole('link', { name: '← 返回需求列表', exact: true });
      const destination = new URL(await back.getAttribute('href'), server.origin);
      assert.equal(destination.pathname, '/app/team/requirements');
      assert.equal(destination.searchParams.get('project'), projects[0].id);
      await back.click();
      await page.getByRole('link', { name: '项目列表直接创建', exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/app/team/requirements');
      assert.equal(new URL(page.url()).searchParams.get('project'), projects[0].id);
    },
  );

  await step(
    'global new-requirement action on project detail preserves the same project for contributors',
    async () => {
      await page.goto(server.origin + '/app/projects/' + projects[1].id, {
        waitUntil: 'networkidle',
      });
      assert.equal(await page.getByRole('button', { name: '编辑项目', exact: true }).count(), 0);
      await page
        .locator('.topbar')
        .getByRole('button', { name: '开始新目标', exact: true })
        .click();
      const dialog = await completeGoalEntry(projects[1]);
      assert.equal(
        await dialog.getByLabel('所属项目', { exact: true }).inputValue(),
        projects[1].id,
      );
      await fill(dialog, '顶栏创建保留项目');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await page.getByRole('heading', { name: '顶栏创建保留项目', exact: true }).waitFor();
      const id = new URL(page.url()).pathname.split('/').at(-1);
      await assigned(projects[1], id);
      assert.equal(counts.create, 2);
      assert.equal(counts.assignment, 2);
    },
  );

  await step(
    'project drafts remain isolated when closing and reopening different project creation forms',
    async () => {
      const before = counts.create;
      let dialog = await openCreate(projects[0]);
      await fill(dialog, '订单项目未提交草稿');
      await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
      dialog = await openCreate(projects[1]);
      assert.equal(await dialog.getByLabel('需求标题', { exact: true }).inputValue(), '');
      await fill(dialog, '客服项目未提交草稿');
      await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
      dialog = await openCreate(projects[0]);
      assert.equal(
        await dialog.getByLabel('需求标题', { exact: true }).inputValue(),
        '订单项目未提交草稿',
      );
      assert.equal(
        await dialog.getByLabel('预期结果', { exact: true }).inputValue(),
        '订单项目未提交草稿的原始交付目标',
      );
      await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
      assert.equal(counts.create, before);
    },
  );

  await step(
    'lost creation response is reconciled by its exact receipt and completes assignment without recreating',
    async () => {
      const before = { ...counts };
      let submitted;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        submitted = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await page.route('**/api/team/requirements', intercept);
      const dialog = await openCreate(projects[2]);
      await fill(dialog, '创建回执恢复');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await dialog.getByRole('button', { name: '核对创建并完成归属', exact: true }).waitFor();
      await page.unroute('**/api/team/requirements', intercept);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '核对创建并完成归属', exact: true }).first().click();
      await page.getByRole('heading', { name: '创建回执恢复', exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname.split('/').at(-1), submitted.requirement.id);
      assert.equal(counts.create, before.create + 1);
      assert.equal(counts.assignment, before.assignment + 1);
      await assigned(projects[2], submitted.requirement.id);
    },
  );

  await step(
    'lost assignment response reconciles the original catalog request without creating or assigning again',
    async () => {
      const before = { ...counts };
      let submitted;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        submitted = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await page.route('**/api/product/assignments', intercept);
      const dialog = await openCreate(projects[1]);
      await fill(dialog, '归属回执恢复');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).waitFor();
      await page.unroute('**/api/product/assignments', intercept);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '核对项目归属', exact: true }).first().click();
      await page.getByRole('heading', { name: '归属回执恢复', exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname.split('/').at(-1), submitted.workId);
      assert.equal(counts.create, before.create + 1);
      assert.equal(counts.assignment, before.assignment + 1);
      await assigned(projects[1], submitted.workId);
    },
  );

  await step(
    'assignment outage retains a resumable second phase and resumes the exact assignment without another creation',
    async () => {
      const before = { ...counts };
      const submissions = [];
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        submissions.push(route.request().postDataJSON());
        if (submissions.length === 1)
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: '临时无法保存项目归属，请核对原请求。' }),
          });
        return route.continue();
      };
      await page.route('**/api/product/assignments', intercept);
      const dialog = await openCreate(projects[0]);
      await fill(dialog, '项目归属单独恢复');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).waitFor();
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '核对项目归属', exact: true }).first().click();
      await page.getByRole('button', { name: '继续原项目归属请求', exact: true }).click();
      await page.getByRole('heading', { name: '项目归属单独恢复', exact: true }).waitFor();
      await page.unroute('**/api/product/assignments', intercept);
      assert.equal(submissions.length, 2);
      assert.deepEqual(submissions[1], submissions[0]);
      assert.equal(counts.create, before.create + 1);
      assert.equal(counts.assignment, before.assignment + 2);
      await assigned(projects[0], submissions[0].workId);
      const requirements = await listTeamRequirements(root, member.credential, { limit: 50 });
      assert.equal(requirements.items.length, 5);
      assert.deepEqual(errors, []);
      await page.screenshot({
        path: join(artifacts, 'project-creation-recovered.png'),
        fullPage: true,
      });
    },
  );
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify({ steps, pageErrors: errors, requestCounts: counts }, null, 2) + '\n',
  );
  console.log('PROJECT_CREATE_ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
