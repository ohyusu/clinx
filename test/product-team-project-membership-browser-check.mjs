// Real-browser regression using only synthetic stores and an existing Playwright installation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initTeamStore, addTeamMember, getTeamRequirement } from '../dist/team-store.js';
import {
  createProductProject,
  assignProductWork,
  readProductProject,
} from '../dist/product-catalog.js';
import { startTeamServer } from '../dist/team-server.js';
import { seedLegacyProjectRequirement } from './team-project-membership-fixture.mjs';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = resolve(
  process.argv[3] ?? '.clinx/product-browser-acceptance/team-project-membership',
);
const executablePath = process.argv[4] || process.env.CLINX_BROWSER_EXECUTABLE;
await mkdir(artifacts, { recursive: true });
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-project-membership-browser-')));
const steps = [];
const errors = [];
const requests = [];
let server;
let browser;
let page;

async function step(name, operation) {
  try {
    await operation();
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

try {
  const workspace = await initTeamStore(root, { name: '项目归属回归团队' });
  const admin = await addTeamMember(root, { id: 'admin', name: '管理员', role: 'maintainer' });
  const author = await addTeamMember(root, { id: 'author', name: '需求作者', role: 'contributor' });
  const access = { mode: 'team', credential: admin.credential, space: workspace.id };
  const projects = [];
  for (const name of ['打开表单的项目', '实际选择的项目'])
    projects.push(
      (await createProductProject(root, { requestId: randomUUID(), project: { name } }, access))
        .project,
    );
  const legacy = await seedLegacyProjectRequirement(root, author.credential, projects[0].id, {
    segmented: true,
  });
  await assignProductWork(
    root,
    {
      requestId: randomUUID(),
      projectId: projects[0].id,
      workId: legacy.id,
      expectedRevision: projects[0].revision,
    },
    access,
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
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (
      path === '/api/team/requirements' ||
      path.endsWith('/revisions') ||
      path === '/api/product/assignments'
    )
      requests.push({ path, value: request.postDataJSON() });
  });
  const listUrl = server.origin + '/app/team/requirements?project=' + projects[0].id;
  await page.goto(listUrl, { waitUntil: 'networkidle' });
  await page.getByLabel('访问凭据', { exact: true }).fill(author.credential);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await page
    .getByRole('heading', { name: projects[0].name + ' · 团队需求', exact: true })
    .waitFor();

  async function openCreate() {
    if (new URL(page.url()).pathname === '/app')
      await page.goto(listUrl, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '创建需求', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    const goal = page.getByLabel('你想完成什么', { exact: true });
    await dialog.or(goal).first().waitFor({ state: 'visible' });
    if (!(await dialog.isVisible())) {
      await goal.fill('整理本次交付需求并确认实际项目归属。');
      await page.getByRole('button', { name: '开始整理需求', exact: true }).click();
    }
    await dialog.getByLabel('所属项目', { exact: true }).waitFor();
    return dialog;
  }

  await step(
    'a saved project choice controls the catalog assignment and does not enter content',
    async () => {
      let dialog = await openCreate();
      assert.equal(
        await dialog.getByLabel('所属项目', { exact: true }).inputValue(),
        projects[0].id,
      );
      assert.equal((await dialog.innerText()).includes('其他项目看不到'), false);
      await dialog.getByLabel('所属项目', { exact: true }).selectOption(projects[1].id);
      await dialog.getByLabel('需求标题', { exact: true }).fill('按实际选择归属');
      await dialog.getByLabel('预期结果', { exact: true }).fill('保存草稿后仍归到实际选中的项目。');
      await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
      dialog = await openCreate();
      assert.equal(
        await dialog.getByLabel('所属项目', { exact: true }).inputValue(),
        projects[1].id,
      );
      assert.equal(
        await dialog.getByLabel('需求标题', { exact: true }).inputValue(),
        '按实际选择归属',
      );
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await page.getByRole('heading', { name: '按实际选择归属', exact: true }).waitFor();
      const id = new URL(page.url()).pathname.split('/').at(-1);
      assert.equal(new URL(page.url()).searchParams.get('project'), projects[1].id);
      const created = requests.find((item) => item.path === '/api/team/requirements');
      assert.equal(created.value.requirement.id, id);
      assert.equal(Object.hasOwn(created.value.requirement, 'projectId'), false);
      const assignment = requests.find((item) => item.path === '/api/product/assignments');
      assert.equal(assignment.value.projectId, projects[1].id);
      assert.equal(assignment.value.workId, id);
      assert.equal(assignment.value.creationRequestId, created.value.requestId);
      assert.equal(
        (await readProductProject(root, projects[0].id, access)).workIds.includes(id),
        false,
      );
      assert.equal(
        (await readProductProject(root, projects[1].id, access)).workIds.includes(id),
        true,
      );
      assert.equal(
        Object.hasOwn(
          (await getTeamRequirement(root, author.credential, id)).requirement,
          'projectId',
        ),
        false,
      );
    },
  );

  await step(
    'a historical requirement can be edited without rewriting its previous events',
    async () => {
      await page.goto(server.origin + '/app/team/requirements/' + legacy.id, {
        waitUntil: 'networkidle',
      });
      await page.getByText('需求管理', { exact: true }).click();
      await page.getByRole('button', { name: '编辑需求', exact: true }).click();
      const dialog = page.getByRole('dialog');
      assert.equal(await dialog.getByLabel('所属项目', { exact: true }).count(), 0);
      await dialog.getByLabel('需求标题', { exact: true }).fill('历史需求正常编辑');
      await dialog.getByLabel('预期结果', { exact: true }).fill('保留历史并完成新的正文修订。');
      await dialog
        .getByLabel('变更说明', { exact: true })
        .fill('Only the current content changes.');
      const response = page.waitForResponse(
        (result) =>
          result.request().method() === 'POST' &&
          new URL(result.url()).pathname === '/api/team/requirements/' + legacy.id + '/revisions',
      );
      await dialog.getByRole('button', { name: '保存需求变更', exact: true }).click();
      assert.equal((await response).status(), 200);
      await page.getByRole('heading', { name: '历史需求正常编辑', exact: true }).waitFor();
      const sent = requests.find(
        (item) => item.path === '/api/team/requirements/' + legacy.id + '/revisions',
      );
      assert.equal(Object.hasOwn(sent.value.content, 'projectId'), false);
      const current = (await getTeamRequirement(root, author.credential, legacy.id)).requirement;
      assert.equal(Object.hasOwn(current, 'projectId'), false);
      assert.equal(current.contentRevision, 3);
      assert.equal(
        (await readProductProject(root, projects[0].id, access)).workIds.includes(legacy.id),
        true,
      );
      assert.deepEqual(await readFile(legacy.history.path), legacy.history.bytes);
    },
  );

  await step('clearing the initial project creates an unassigned requirement', async () => {
    await page.goto(listUrl, { waitUntil: 'networkidle' });
    const before = requests.filter((item) => item.path === '/api/product/assignments').length;
    const dialog = await openCreate();
    await dialog.getByLabel('所属项目', { exact: true }).selectOption('');
    await dialog.getByLabel('需求标题', { exact: true }).fill('明确暂不归入项目');
    await dialog.getByLabel('预期结果', { exact: true }).fill('创建时不执行任何项目归属。');
    await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
    await page.getByRole('heading', { name: '明确暂不归入项目', exact: true }).waitFor();
    const id = new URL(page.url()).pathname.split('/').at(-1);
    assert.equal(new URL(page.url()).searchParams.has('project'), false);
    assert.equal(
      requests.filter((item) => item.path === '/api/product/assignments').length,
      before,
    );
    for (const project of projects)
      assert.equal(
        (await readProductProject(root, project.id, access)).workIds.includes(id),
        false,
      );
  });
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(artifacts, 'completed.png'), fullPage: true });
} finally {
  await writeFile(
    join(artifacts, 'results.json'),
    JSON.stringify({ steps, errors }, null, 2) + '\n',
  );
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
