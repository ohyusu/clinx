// End-to-end setup journeys over isolated real team and local services.
// Configuration, project, resource, source and requirement APIs are never mocked.
// Native continuation is stopped after the saved intake; no model is started.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { contract, fixture, json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import { initTeamStore, addTeamMember, revokeTeamMember } from '../dist/team-store.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-setup-browser');
await mkdir(artifacts, { recursive: true });

const plannedSteps = [
  'a maintainer saves team identity and working guidance through the real settings page',
  'a team project saves an actual owner, two repositories and delivery requirements',
  'reviewed project defaults and personal acceptance survive a draft and reach one team requirement',
  'a viewer can read settings while UI and backend both refuse changes',
  'local project setup connects a new checkout and saves the selected scope and context in an intake',
  'a lost team profile response is recovered by its original receipt without another write',
  'team and project settings remain usable at a narrow viewport',
  'a project can start without an owner, recover validation errors and receive an owner later',
  'a delayed project save freezes its fields and a revoked owner does not block editing or archiving',
  'a lost project creation response is checked in the original editor without another creation',
  'resource validation, a delayed save and a lost response preserve the original input and recover in place',
];
const fixturePaths = {};
const cleanupResults = [];
const cleanupFailures = [];
const steps = [];
const requests = [];
const responses = [];
const pageErrors = [];
const routeFailures = [];
const externalRequests = [];
const forbiddenExecution = [];
const stoppedContinuations = [];
const evidence = {};
const contexts = [];
const responseReads = new Set();
const secrets = new Set();
const allowedOrigins = new Set();
let browser, teamServer, localServer, page, adminPage, viewerPage, localPage;
let admin, viewer, owner, peer, teamWorkspace, teamProject, localProject, createdRequirement;
let unownedProject, heldProjectRelease, heldResourceRelease;
let journeyFailure, boundaryFailure;
let localToken = '';

const clean = (value) => {
  let text = String(value ?? '');
  for (const secret of secrets)
    if (secret) text = text.split(secret).join('[synthetic credential omitted]');
  return text;
};
const writePaths = () =>
  writeFile(join(artifacts, 'fixture-paths.json'), JSON.stringify(fixturePaths, null, 2) + '\n', {
    mode: 0o600,
  });
async function cleanup(name, action, acceptsClosed = false) {
  try {
    await action();
    cleanupResults.push({ name, passed: true });
    return true;
  } catch (error) {
    if (acceptsClosed && error?.code === 'ERR_SERVER_NOT_RUNNING') {
      cleanupResults.push({ name, passed: true, alreadyClosed: true });
      return true;
    }
    cleanupFailures.push(error);
    cleanupResults.push({ name, passed: false, error: clean(error?.message || error) });
    return false;
  }
}
async function until(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (routeFailures.length) throw new Error(JSON.stringify(routeFailures));
    const value = await read();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Timed out while ' + label);
}
const editorViewports = [
  { label: 'desktop', size: { width: 1440, height: 900 } },
  { label: 'narrow', size: { width: 390, height: 844 } },
];
async function visibleEditorFeedback(editor, message, action, label) {
  // Bounding boxes and focus reads never scroll. Measure before any recovery click.
  return until(async () => {
    const [body, text, control, focused, enabled] = await Promise.all([
      editor.locator('.dialog-body').boundingBox(),
      message.boundingBox(),
      action ? action.boundingBox() : Promise.resolve(null),
      (action || message).evaluate((node) => document.activeElement === node),
      action ? action.isEnabled() : Promise.resolve(true),
    ]);
    const viewport = page.viewportSize();
    if (!body || !text || !viewport || !focused || !enabled || (action && !control)) return false;
    const intersection = {
      left: Math.max(0, body.x),
      top: Math.max(0, body.y),
      right: Math.min(viewport.width, body.x + body.width),
      bottom: Math.min(viewport.height, body.y + body.height),
    };
    const inside = (box) =>
      box.width > 0 &&
      box.height > 0 &&
      box.x >= intersection.left - 1 &&
      box.y >= intersection.top - 1 &&
      box.x + box.width <= intersection.right + 1 &&
      box.y + box.height <= intersection.bottom + 1;
    if (!inside(text) || (control && !inside(control))) return false;
    return { viewport, body, intersection, message: text, action: control, focused, enabled };
  }, label + ' visible and focused without a test scroll');
}
async function shot(name) {
  await page.screenshot({
    path: join(artifacts, name + '.png'),
    fullPage: true,
    mask: [page.locator('input[type="password"]'), page.getByLabel('访问凭据', { exact: true })],
  });
}
async function step(name, action) {
  const startedAt = new Date().toISOString();
  try {
    await action();
    steps.push({ name, passed: true, startedAt, finishedAt: new Date().toISOString() });
    console.log('PASS ' + name);
  } catch (error) {
    let visibleText = '';
    if (page && !page.isClosed()) {
      try {
        visibleText = clean((await page.locator('body').innerText()).slice(0, 18000));
      } catch (diagnostic) {
        visibleText =
          'Could not read the failing page: ' + clean(diagnostic?.message || diagnostic);
      }
      try {
        await shot('failure');
      } catch (diagnostic) {
        evidence.failureScreenshotIssue = clean(diagnostic?.message || diagnostic);
      }
    }
    steps.push({
      name,
      passed: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: clean(error?.message || error),
      path: page && !page.isClosed() ? new URL(page.url()).pathname : null,
      visibleText,
    });
    throw error;
  }
}
const observedApi = (path) =>
  /^\/api\/team\/workspace(?:\/requests\/[a-f0-9-]{36})?$/.test(path) ||
  /^\/api\/product\/(?:projects|resources)(?:\/[a-f0-9-]{36})?$/.test(path) ||
  /^\/api\/product\/requests\/[a-f0-9-]{36}$/.test(path) ||
  path === '/api/team/requirements' ||
  path === '/api/product/assignments' ||
  /^\/api\/source-registrations(?:\/preview)?$/.test(path) ||
  path === '/api/product/work';
const writes = (label, path, method) =>
  requests.filter(
    (entry) => entry.page === label && entry.path === path && entry.method === method,
  );

async function newPage(label) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  contexts.push({ label, context });
  const result = await context.newPage();
  result.setDefaultTimeout(15000);
  result.on('pageerror', (error) => pageErrors.push({ page: label, error: clean(error.message) }));
  result.on('request', (request) => {
    const url = new URL(request.url());
    if (!allowedOrigins.has(url.origin) || !observedApi(url.pathname)) return;
    let body;
    if (['POST', 'PATCH'].includes(request.method())) {
      try {
        body = request.postDataJSON();
      } catch (error) {
        routeFailures.push({ page: label, path: url.pathname, error: clean(error.message) });
      }
    }
    requests.push({
      page: label,
      method: request.method(),
      path: url.pathname,
      ...(body === undefined ? {} : { body }),
    });
  });
  result.on('response', (response) => {
    const url = new URL(response.url());
    if (!allowedOrigins.has(url.origin) || !observedApi(url.pathname)) return;
    const method = response.request().method();
    const item = { page: label, method, path: url.pathname, status: response.status() };
    responses.push(item);
    if (method === 'GET' && !url.pathname.includes('/requests/')) return;
    const reading = (async () => {
      try {
        const value = await response.json();
        if (typeof value?.requestId === 'string') item.requestId = value.requestId;
        if (typeof value?.state === 'string') item.state = value.state;
        if (Number.isSafeInteger(value?.workspace?.revision))
          item.workspaceRevision = value.workspace.revision;
        if (typeof value?.project?.id === 'string') item.projectId = value.project.id;
        if (typeof value?.error?.code === 'string') item.errorCode = value.error.code;
      } catch {
        // Deliberately dropped responses have no browser-readable body.
        item.bodyUnavailable = true;
      }
    })();
    responseReads.add(reading);
    void reading.finally(() => responseReads.delete(reading));
  });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    try {
      if (['http:', 'https:'].includes(url.protocol) && !allowedOrigins.has(url.origin)) {
        externalRequests.push({
          page: label,
          method: request.method(),
          path: url.origin + url.pathname,
        });
        return await route.abort('blockedbyclient');
      }
      if (
        request.method() === 'POST' &&
        /^\/api\/product\/work\/[^/]+\/continue\/preview$/.test(url.pathname)
      ) {
        stoppedContinuations.push({ page: label, path: url.pathname });
        return await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'The isolated setup fixture stops after saving the requirement.',
          }),
        });
      }
      if (
        !['GET', 'HEAD'].includes(request.method()) &&
        /\/(?:host-turns|deliveries|host-sessions|local-host|host-connections|execute)(?:\/|$)/.test(
          url.pathname,
        )
      ) {
        forbiddenExecution.push({ page: label, method: request.method(), path: url.pathname });
        return await route.abort('blockedbyclient');
      }
      await route.continue();
    } catch (error) {
      routeFailures.push({
        page: label,
        path: url.pathname,
        error: clean(error?.message || error),
      });
      await route.abort('failed').catch(() => {});
    }
  });
  return result;
}
async function api(server, path, credential, options = {}) {
  assert.ok(allowedOrigins.has(server.origin), 'only this test owns the target service');
  assert.ok(path.startsWith('/api/') && !path.startsWith('//'));
  const result = await fetch(server.origin + path, {
    method: options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + credential,
      Origin: server.origin,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(5000),
  });
  const value = await result.json();
  assert.equal(result.status, options.status || 200, clean(JSON.stringify(value)));
  return value;
}
const teamApi = (path, options = {}, credential = admin.credential) =>
  api(teamServer, path, credential, options);
const localApi = (path) => api(localServer, path, localToken);
const go = (target, server, path) =>
  target.goto(server.origin + path, { waitUntil: 'networkidle' });

async function login(target, member) {
  await go(target, teamServer, '/app');
  await target.getByLabel('访问凭据', { exact: true }).fill(member.credential);
  await target.getByRole('button', { name: '连接', exact: true }).click();
  await target
    .getByRole('heading', {
      level: 1,
      name: member.member.role === 'viewer' ? '团队工作' : /^(继续你的工作|你想完成什么？)$/,
    })
    .waitFor();
  await target.locator('.sidebar').getByRole('link', { name: '团队设置', exact: true }).waitFor();
}
async function teamSettings(target) {
  await go(target, teamServer, '/app/team/settings');
  await target.getByRole('heading', { name: '团队设置', exact: true }).waitFor();
  await target.getByLabel('团队名称', { exact: true }).waitFor();
}
async function projectSettings(target, server, project) {
  await go(target, server, '/app/projects/' + project.id + '/settings');
  await target.getByRole('heading', { name: project.name, exact: true }).waitFor();
  await target.getByRole('region', { name: '项目基本信息', exact: true }).waitFor();
}
async function newProject(target, server) {
  await go(target, server, '/app/projects');
  await target.getByRole('button', { name: '新建项目', exact: true }).first().click();
  const dialog = target.getByRole('dialog', { name: '新建项目', exact: true });
  await dialog.getByLabel('项目名称', { exact: true }).waitFor();
  return dialog;
}
async function fieldValues(target, expected) {
  for (const [label, value] of Object.entries(expected))
    assert.equal(
      await target
        .getByRole(label === '所属项目' ? 'combobox' : 'textbox', { name: label, exact: true })
        .inputValue(),
      value,
      label,
    );
}
async function assertVisibleText(target, values) {
  const text = await target.innerText();
  for (const value of values) assert.ok(text.includes(value), 'visible content contains: ' + value);
}
async function noHorizontalOverflow(target, selector) {
  const measured = await target.locator(selector).evaluate((root) => {
    const viewport = window.innerWidth;
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none'
      );
    };
    const bounds = [...root.querySelectorAll('input, textarea, select')]
      .filter(visible)
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          label: node.getAttribute('aria-label') || node.id || node.tagName,
          left: rect.left,
          right: rect.right,
        };
      });
    return {
      viewport,
      documentWidth: document.documentElement.scrollWidth,
      rootWidth: root.clientWidth,
      rootScrollWidth: root.scrollWidth,
      bounds,
    };
  });
  assert.ok(measured.documentWidth <= measured.viewport + 1, JSON.stringify(measured));
  assert.ok(measured.rootScrollWidth <= measured.rootWidth + 1, JSON.stringify(measured));
  assert.ok(measured.bounds.length, 'the actual form fields must be visible');
  assert.ok(
    measured.bounds.every((box) => box.left >= -1 && box.right <= measured.viewport + 1),
    JSON.stringify(measured),
  );
  return measured;
}

const teamProfile = {
  name: '客户交付团队 · 配置验收',
  description: '负责客户服务平台与运营管理端，成员先从项目需求开始协作。',
  workingAgreement: '需求必须说明用户结果；交付时记录实际验证；由审阅者确认验收。',
};
const projectData = {
  name: '客户服务平台 · 配置验收',
  description: '帮助客户查询订单，支持运营人员处理异常订单。',
  workingAgreement: '保留现有查询接口；界面变化附操作说明；异常处理需要可复现证据。',
  acceptanceCriteria: ['客户能完成核心查询流程。', '失败场景给出明确恢复方式。'],
  repositories: [
    {
      name: '客户服务端',
      url: 'https://code.example.test/customer-delivery/customer-service-platform-api.git',
      defaultBranch: 'main',
      description: '处理订单查询与业务规则。',
    },
    {
      name: '运营管理端',
      url: 'git@code.example.test:customer-delivery/operations-console.git',
      defaultBranch: 'release',
      description: '提供异常订单处理和运营操作界面。',
    },
  ],
};
const localData = {
  name: '本机客户服务项目 · 配置验收',
  description: '在本机同时修改服务端与管理端，让两端展示一致。',
  workingAgreement: '跨工程改动先说明兼容方式，再分别验证。',
  acceptanceCriteria: ['两端字段一致。', '已有查询行为保持兼容。'],
};
const requirementTitle = '让客服看见查询失败的恢复步骤';
const requirementOutcome = '当客户查询失败时，客服能够看到明确原因和下一步处理方式。';
const personalAcceptance = '客服能将具体失败原因反馈给客户。';

try {
  fixturePaths.local = await realpath(
    await fixture((config) => {
      config.sources[0].name = '现有服务端工程';
      config.sources[0].inputs = ['src'];
    }),
  );
  await writePaths();
  await json(join(fixturePaths.local, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    sources: ['main'],
  });
  await put(
    join(fixturePaths.local, 'admin-client/src/input.txt'),
    'Synthetic administration source only.',
  );
  fixturePaths.team = await realpath(await mkdtemp(join(tmpdir(), 'clinx-setup-team-')));
  await writePaths();
  teamWorkspace = await initTeamStore(fixturePaths.team, { name: '尚未配置的隔离团队' });
  admin = await addTeamMember(fixturePaths.team, {
    id: 'setup-admin',
    name: '配置管理员',
    role: 'maintainer',
  });
  owner = await addTeamMember(fixturePaths.team, {
    id: 'setup-owner',
    name: '项目协调者',
    role: 'contributor',
  });
  viewer = await addTeamMember(fixturePaths.team, {
    id: 'setup-viewer',
    name: '只读成员',
    role: 'viewer',
  });
  peer = await addTeamMember(fixturePaths.team, {
    id: 'setup-peer-admin',
    name: '协作管理员',
    role: 'maintainer',
  });
  for (const member of [admin, owner, viewer, peer]) secrets.add(member.credential);
  teamServer = await startTeamServer(fixturePaths.team, { port: 0 });
  allowedOrigins.add(teamServer.origin);
  localServer = await startReview(fixturePaths.local, undefined, {
    allowTaskWrites: true,
    allowSourceRegistration: true,
    allowWorkspaceSetup: true,
  });
  allowedOrigins.add(localServer.origin);
  localToken = new URLSearchParams(new URL(localServer.url).hash.slice(1)).get('token');
  assert.ok(localToken);
  secrets.add(localToken);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  adminPage = await newPage('admin');
  page = adminPage;
  await login(page, admin);

  await step(plannedSteps[0], async () => {
    await teamSettings(page);
    const before = await teamApi('/api/team/workspace');
    assert.equal(before.canManage, true);
    assert.equal(before.workspace.id, teamWorkspace.id);
    await page.getByLabel('团队名称', { exact: true }).fill(teamProfile.name);
    await page.getByLabel('团队简介', { exact: true }).fill(teamProfile.description);
    await page
      .getByRole('textbox', { name: '团队协作约定', exact: true })
      .fill(teamProfile.workingAgreement);
    const count = writes('admin', '/api/team/workspace', 'PATCH').length;
    const navigation = page.waitForEvent('framenavigated', {
      predicate: (frame) => frame === page.mainFrame(),
    });
    await page.getByRole('button', { name: '保存团队设置', exact: true }).click();
    await navigation;
    await page.waitForLoadState('networkidle');
    await until(async () => {
      const current = await teamApi('/api/team/workspace');
      return current.workspace.revision === before.workspace.revision + 1 && current;
    }, 'waiting for the exact team settings revision');
    await page.reload({ waitUntil: 'networkidle' });
    await fieldValues(page, {
      团队名称: teamProfile.name,
      团队简介: teamProfile.description,
      团队协作约定: teamProfile.workingAgreement,
    });
    const after = await teamApi('/api/team/workspace');
    for (const [key, value] of Object.entries(teamProfile))
      assert.equal(after.workspace[key], value);
    assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, count + 1);
    assert.equal(after.workspace.id, before.workspace.id);
    evidence.teamProfile = after.workspace;
    evidence.firstProfileRequestId = writes('admin', '/api/team/workspace', 'PATCH').at(
      -1,
    ).body.requestId;
    await shot('team-settings-desktop');
  });

  await step(plannedSteps[1], async () => {
    const dialog = await newProject(page, teamServer);
    await dialog.getByLabel('项目名称', { exact: true }).fill(projectData.name);
    await dialog.getByLabel('项目用途', { exact: true }).fill(projectData.description);
    await until(
      async () =>
        (
          await dialog.getByLabel('负责人', { exact: true }).locator('option').allTextContents()
        ).includes(owner.member.name),
      'waiting for real team members',
    );
    assert.equal(await dialog.getByLabel('负责人', { exact: true }).inputValue(), admin.member.id);
    await dialog.getByLabel('负责人', { exact: true }).selectOption(owner.member.id);
    await dialog.getByRole('button', { name: '代码与本机工程', exact: true }).click();
    for (const [index, repository] of projectData.repositories.entries()) {
      await dialog.getByRole('button', { name: '添加代码仓库', exact: true }).click();
      const number = index + 1;
      await dialog.getByLabel('仓库 ' + number + ' 名称', { exact: true }).fill(repository.name);
      await dialog.getByLabel('仓库 ' + number + ' 地址', { exact: true }).fill(repository.url);
      await dialog
        .getByLabel('仓库 ' + number + ' 默认分支', { exact: true })
        .fill(repository.defaultBranch);
      await dialog
        .getByLabel('仓库 ' + number + ' 用途', { exact: true })
        .fill(repository.description);
    }
    await shot('project-editor-repositories');
    await dialog.getByRole('button', { name: '工作约定', exact: true }).click();
    await dialog.getByLabel('工作约定', { exact: true }).fill(projectData.workingAgreement);
    await dialog
      .getByLabel('默认验收要求', { exact: true })
      .fill(projectData.acceptanceCriteria.join('\n'));
    await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
    await page.getByRole('heading', { name: projectData.name, exact: true }).waitFor();
    await dialog.waitFor({ state: 'hidden' });
    const catalog = await teamApi('/api/product/catalog');
    assert.equal(catalog.projects.length, 1);
    teamProject = catalog.projects[0];
    assert.equal(teamProject.ownerMemberId, owner.member.id);
    assert.equal(teamProject.owner, owner.member.name);
    assert.equal(teamProject.description, projectData.description);
    assert.equal(teamProject.workingAgreement, projectData.workingAgreement);
    assert.deepEqual(teamProject.acceptanceCriteria, projectData.acceptanceCriteria);
    assert.deepEqual(
      teamProject.sourceIds,
      [],
      'shared repository entries do not bind a member checkout',
    );
    assert.equal(teamProject.repositories.length, 2);
    assert.equal(new Set(teamProject.repositories.map((repository) => repository.id)).size, 2);
    teamProject.repositories.forEach((repository, index) => {
      assert.match(repository.id, /^[a-f0-9-]{36}$/);
      for (const [key, value] of Object.entries(projectData.repositories[index]))
        assert.equal(repository[key], value);
    });
    await page.reload({ waitUntil: 'networkidle' });
    await assertVisibleText(page.getByRole('region', { name: '项目基本信息', exact: true }), [
      projectData.description,
      owner.member.name,
    ]);
    await assertVisibleText(
      page.getByRole('region', { name: '项目代码仓库', exact: true }),
      projectData.repositories.flatMap((repository) => Object.values(repository)),
    );
    await assertVisibleText(page.getByRole('region', { name: '项目工作约定', exact: true }), [
      projectData.workingAgreement,
      ...projectData.acceptanceCriteria,
    ]);
    evidence.teamProject = teamProject;
    await shot('project-settings-desktop');
  });

  await step(plannedSteps[2], async () => {
    await page.getByRole('button', { name: '新建需求', exact: true }).click();
    await page.getByLabel('你想完成什么', { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel('新需求所属项目', { exact: true }).inputValue(),
      teamProject.id,
    );
    await page.getByLabel('你想完成什么', { exact: true }).fill(requirementOutcome);
    await page.getByRole('button', { name: '开始整理需求', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: '创建团队需求', exact: true });
    await dialog.getByLabel('需求标题', { exact: true }).fill(requirementTitle);
    const context = () => dialog.getByRole('region', { name: '团队与项目约定', exact: true });
    const selected = () => dialog.getByLabel('使用团队与项目约定', { exact: true });
    assert.equal(await selected().isChecked(), true);
    for (const [index, criterion] of projectData.acceptanceCriteria.entries())
      assert.equal(
        await dialog.getByLabel('第 ' + (index + 1) + ' 条验收标准', { exact: true }).inputValue(),
        criterion,
      );
    await assertVisibleText(context(), [
      teamProfile.workingAgreement,
      projectData.description,
      projectData.workingAgreement,
    ]);
    await dialog.getByRole('button', { name: '＋ 添加验收标准', exact: true }).click();
    await dialog.getByLabel('第 3 条验收标准', { exact: true }).fill(personalAcceptance);
    await dialog.getByRole('button', { name: '带入项目验收标准', exact: true }).click();
    assert.equal(
      await dialog.locator('.criteria-editor textarea').count(),
      3,
      'adding defaults does not duplicate or replace personal criteria',
    );
    await dialog.getByLabel('所属项目', { exact: true }).selectOption('');
    assert.equal(await selected().isChecked(), false);
    assert.equal(
      await dialog.getByLabel('第 3 条验收标准', { exact: true }).inputValue(),
      personalAcceptance,
    );
    await dialog.getByLabel('所属项目', { exact: true }).selectOption(teamProject.id);
    assert.equal(
      await selected().isChecked(),
      false,
      'switching back does not silently adopt a project',
    );
    await dialog.getByRole('button', { name: '带入项目验收标准', exact: true }).click();
    assert.equal(await dialog.locator('.criteria-editor textarea').count(), 3);
    await selected().check();
    assert.equal(
      await dialog.getByLabel('预期结果', { exact: true }).inputValue(),
      requirementOutcome,
    );
    await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '开始整理需求', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '创建团队需求', exact: true });
    await dialog.getByLabel('需求标题', { exact: true }).waitFor();
    await fieldValues(dialog, {
      需求标题: requirementTitle,
      预期结果: requirementOutcome,
      所属项目: teamProject.id,
    });
    assert.equal(await selected().isChecked(), true);
    assert.deepEqual(
      await dialog
        .locator('.criteria-editor textarea')
        .evaluateAll((nodes) => nodes.map((node) => node.value)),
      [...projectData.acceptanceCriteria, personalAcceptance],
    );
    await assertVisibleText(context(), [
      teamProfile.workingAgreement,
      projectData.workingAgreement,
    ]);
    await shot('team-requirement-reviewed-settings');
    const count = writes('admin', '/api/team/requirements', 'POST').length;
    await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
    await page.getByRole('heading', { name: requirementTitle, exact: true }).waitFor();
    const submission = writes('admin', '/api/team/requirements', 'POST').at(-1).body;
    assert.equal(writes('admin', '/api/team/requirements', 'POST').length, count + 1);
    createdRequirement = (await teamApi('/api/team/requirements/' + submission.requirement.id))
      .requirement;
    assert.equal(createdRequirement.title, requirementTitle);
    assert.ok(createdRequirement.outcome.startsWith(requirementOutcome + '\n\n'));
    for (const value of [
      teamProfile.workingAgreement,
      projectData.description,
      projectData.workingAgreement,
      ...projectData.repositories.flatMap((repository) => Object.values(repository)),
    ])
      assert.ok(
        createdRequirement.outcome.includes(value),
        'the saved requirement contains reviewed guidance: ' + value,
      );
    assert.deepEqual(
      createdRequirement.acceptance.map((criterion) =>
        typeof criterion === 'string' ? criterion : criterion.text,
      ),
      [...projectData.acceptanceCriteria, personalAcceptance],
    );
    assert.equal(new Set(createdRequirement.acceptance.map((criterion) => criterion.id)).size, 3);
    const bound = (await teamApi('/api/product/projects/' + teamProject.id)).project;
    assert.deepEqual(bound.workIds, [createdRequirement.id]);
    await page
      .getByRole('navigation', { name: '需求详情', exact: true })
      .getByRole('link', { name: '交付约定', exact: true })
      .click();
    await page.getByRole('heading', { name: '预期结果', exact: true }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: requirementTitle, exact: true }).waitFor();
    await assertVisibleText(page.locator('#main'), [
      personalAcceptance,
      teamProfile.workingAgreement,
      projectData.workingAgreement,
    ]);
    const reopened = (await teamApi('/api/team/requirements/' + createdRequirement.id)).requirement;
    assert.deepEqual(reopened, createdRequirement);
    evidence.teamRequirement = {
      id: createdRequirement.id,
      outcome: createdRequirement.outcome,
      acceptance: createdRequirement.acceptance,
      revision: createdRequirement.revision,
      projectId: teamProject.id,
    };
  });

  await step(plannedSteps[3], async () => {
    viewerPage = await newPage('viewer');
    page = viewerPage;
    await login(page, viewer);
    await teamSettings(page);
    await fieldValues(page, {
      团队名称: teamProfile.name,
      团队简介: teamProfile.description,
      团队协作约定: teamProfile.workingAgreement,
    });
    for (const label of ['团队名称', '团队简介', '团队协作约定'])
      assert.equal(
        await page.getByRole('textbox', { name: label, exact: true }).isDisabled(),
        true,
      );
    assert.equal(await page.getByRole('button', { name: '保存团队设置', exact: true }).count(), 0);
    await page.getByText('你可以查看团队设置；修改由团队管理员完成。', { exact: true }).waitFor();
    await projectSettings(page, teamServer, teamProject);
    await assertVisibleText(page.getByRole('region', { name: '项目工作约定', exact: true }), [
      projectData.workingAgreement,
      ...projectData.acceptanceCriteria,
    ]);
    assert.equal(await page.getByRole('button', { name: '编辑项目', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '管理代码仓库', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '新建需求', exact: true }).count(), 0);
    const beforeProfile = await teamApi('/api/team/workspace');
    const beforeProject = (await teamApi('/api/product/projects/' + teamProject.id)).project;
    const profileDenied = await teamApi(
      '/api/team/workspace',
      {
        method: 'PATCH',
        status: 403,
        body: {
          requestId: randomUUID(),
          expectedRevision: beforeProfile.workspace.revision,
          changes: { name: 'Forbidden viewer change' },
        },
      },
      viewer.credential,
    );
    const projectDenied = await teamApi(
      '/api/product/projects/' + teamProject.id,
      {
        method: 'PATCH',
        status: 403,
        body: {
          requestId: randomUUID(),
          expectedRevision: beforeProject.revision,
          changes: { workingAgreement: 'Forbidden viewer change' },
        },
      },
      viewer.credential,
    );
    assert.equal(profileDenied.error.code, 'forbidden');
    assert.equal(projectDenied.error.code, 'forbidden');
    assert.deepEqual((await teamApi('/api/team/workspace')).workspace, beforeProfile.workspace);
    assert.deepEqual(
      (await teamApi('/api/product/projects/' + teamProject.id)).project,
      beforeProject,
    );
    evidence.viewer = {
      canRead: true,
      formDisabled: true,
      profilePatchStatus: 403,
      projectPatchStatus: 403,
      profileRevision: beforeProfile.workspace.revision,
      projectRevision: beforeProject.revision,
    };
  });

  await step(plannedSteps[4], async () => {
    localPage = await newPage('local');
    page = localPage;
    await page.goto(localServer.origin + '/app' + new URL(localServer.url).hash, {
      waitUntil: 'networkidle',
    });
    let dialog = await newProject(page, localServer);
    await dialog.getByLabel('项目名称', { exact: true }).fill(localData.name);
    await dialog.getByLabel('项目用途', { exact: true }).fill(localData.description);
    await dialog.getByLabel('负责人', { exact: true }).fill('本机项目协调人');
    await dialog.getByRole('button', { name: '代码与本机工程', exact: true }).click();
    await dialog.getByRole('checkbox', { name: /现有服务端工程/ }).check();
    await dialog.getByRole('button', { name: '工作约定', exact: true }).click();
    await dialog.getByLabel('工作约定', { exact: true }).fill(localData.workingAgreement);
    await dialog
      .getByLabel('默认验收要求', { exact: true })
      .fill(localData.acceptanceCriteria.join('\n'));
    await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
    await page.getByRole('heading', { name: localData.name, exact: true }).waitFor();
    await dialog.waitFor({ state: 'hidden' });
    localProject = (await localApi('/api/product/catalog')).projects.find(
      (project) => project.name === localData.name,
    );
    assert.ok(localProject);
    assert.deepEqual(localProject.sourceIds, ['main']);
    await page.getByRole('link', { name: '接入或管理本机工程', exact: true }).click();
    await page
      .getByText('正在为项目接入代码目录。接入完成后，会返回项目确认使用这个工程。', {
        exact: true,
      })
      .waitFor();
    assert.equal(new URL(page.url()).searchParams.get('project'), localProject.id);
    await page.getByRole('button', { name: '添加工程', exact: true }).click();
    dialog = page.getByRole('dialog');
    await dialog.getByLabel('工程名称', { exact: true }).fill('新接入管理端工程');
    await dialog.getByLabel('本机代码位置', { exact: true }).fill('admin-client');
    await dialog.getByLabel('使用范围', { exact: true }).fill('src');
    await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '编辑项目', exact: true });
    await dialog.getByRole('checkbox', { name: /新接入管理端工程/ }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/app/projects/' + localProject.id + '/settings');
    assert.equal(await dialog.getByRole('checkbox', { name: /现有服务端工程/ }).isChecked(), true);
    assert.equal(
      await dialog.getByRole('checkbox', { name: /新接入管理端工程/ }).isChecked(),
      true,
    );
    const configuration = JSON.parse(
      await readFile(join(fixturePaths.local, 'clinx.config.json'), 'utf8'),
    );
    const newSource = configuration.sources.find((source) => source.path === 'admin-client');
    assert.ok(newSource);
    assert.deepEqual(newSource.inputs, ['src']);
    assert.deepEqual(
      (await localApi('/api/product/projects/' + localProject.id)).project.sourceIds,
      ['main'],
      'connecting a checkout still requires saving its project association',
    );
    await dialog.getByRole('button', { name: '保存修改', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    localProject = await until(async () => {
      const current = (await localApi('/api/product/projects/' + localProject.id)).project;
      return current.sourceIds.includes(newSource.id) && current;
    }, 'waiting for the explicit project source selection');
    assert.deepEqual([...localProject.sourceIds].sort(), ['main', newSource.id].sort());
    assert.equal(writes('local', '/api/source-registrations', 'POST').length, 1);
    assert.deepEqual(
      JSON.parse(
        await readFile(join(fixturePaths.local, 'clinx/tasks/change/contract.json'), 'utf8'),
      ).sources,
      ['main'],
      'existing work keeps its original scope',
    );
    await assertVisibleText(page.getByRole('region', { name: '项目本机工程', exact: true }), [
      '现有服务端工程',
      '新接入管理端工程',
      'admin-client',
    ]);
    await shot('local-project-connected-sources');
    await page.getByRole('button', { name: '新建需求', exact: true }).click();
    await page.getByLabel('你想完成什么', { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel('新需求所属项目', { exact: true }).inputValue(),
      localProject.id,
    );
    const goal = '让服务端与管理端显示一致的订单字段。';
    const before = writes('local', '/api/product/work', 'POST').length;
    await page.getByLabel('你想完成什么', { exact: true }).fill(goal);
    await page.getByRole('button', { name: '开始处理', exact: true }).click();
    dialog = page.getByRole('dialog', { name: '开始处理', exact: true });
    await dialog.getByLabel('使用项目背景与交付要求', { exact: true }).waitFor();
    assert.equal(
      writes('local', '/api/product/work', 'POST').length,
      before,
      'project guidance must be visible before saving it into a new requirement',
    );
    const scope = dialog.locator('[aria-label="需求归属与执行范围"]');
    await assertVisibleText(scope, [localProject.name, '现有服务端工程', '新接入管理端工程']);
    const selection = dialog.getByLabel('使用项目背景与交付要求', { exact: true });
    await selection.uncheck();
    await selection.check();
    const contextDetails = dialog.locator('.create-project-context details');
    assert.equal(
      await contextDetails.evaluate((node) => node.open),
      true,
      'project context must already be expanded for review',
    );
    await contextDetails.locator('.setup-prose').waitFor({ state: 'visible' });
    await assertVisibleText(dialog.locator('.create-project-context'), [
      localData.description,
      localData.workingAgreement,
      ...localData.acceptanceCriteria,
    ]);
    await shot('local-requirement-reviewed-project-context');
    await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
    await until(
      () => writes('local', '/api/product/work', 'POST').length === before + 1,
      'waiting for one real intake write',
    );
    const submitted = writes('local', '/api/product/work', 'POST').at(-1).body;
    await page.waitForURL((url) => url.pathname === '/app/work/' + submitted.intake.id);
    const detail = await localApi('/api/product/work/' + submitted.intake.id);
    const saved = detail.requirement.task;
    assert.ok(saved);
    assert.equal(saved.id, submitted.intake.id);
    assert.equal(saved.intake.text, submitted.intake.text);
    assert.ok(saved.intake.text.includes(goal));
    for (const value of [
      localData.description,
      localData.workingAgreement,
      ...localData.acceptanceCriteria,
    ])
      assert.ok(saved.intake.text.includes(value));
    assert.deepEqual([...saved.sources].sort(), ['main', newSource.id].sort());
    assert.deepEqual([...submitted.intake.sources].sort(), [...saved.sources].sort());
    assert.equal(
      (await localApi('/api/product/projects/' + localProject.id)).project.workIds.includes(
        saved.id,
      ),
      true,
    );
    await page.reload({ waitUntil: 'networkidle' });
    const reopened = (await localApi('/api/product/work/' + saved.id)).requirement.task;
    assert.deepEqual(reopened.intake, saved.intake);
    assert.deepEqual(reopened.sources, saved.sources);
    assert.equal(writes('local', '/api/product/work', 'POST').length, before + 1);
    evidence.localIntake = {
      id: saved.id,
      projectId: localProject.id,
      sources: saved.sources,
      text: saved.intake.text,
      newSource: { id: newSource.id, path: newSource.path, inputs: newSource.inputs },
      executionStarted: false,
    };
  });

  await step(plannedSteps[5], async () => {
    page = adminPage;
    await teamSettings(page);
    const before = (await teamApi('/api/team/workspace')).workspace;
    const later = {
      name: teamProfile.name,
      description: '更新后的团队介绍：新需求使用新版说明，已有需求保持其确认时的内容。',
      workingAgreement: '后续需求补充回滚说明；先前确认的需求保留自己的原始约定。',
    };
    const storageCount = writes('admin', '/api/team/workspace', 'PATCH').length;
    await page.evaluate(() => {
      window.__setupOriginalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (String(key).includes(':team-profile:'))
          throw new DOMException('Synthetic setup storage refusal', 'QuotaExceededError');
        return window.__setupOriginalSetItem.call(this, key, value);
      };
    });
    try {
      await page.getByLabel('团队简介', { exact: true }).fill('存储受限时保留这段未发送的介绍。');
      await page.getByRole('button', { name: '保存团队设置', exact: true }).click();
      await page
        .getByText('本机无法保留这次保存状态，请恢复浏览器存储后重试。', { exact: true })
        .waitFor();
      assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, storageCount);
      assert.equal(
        await page.getByLabel('团队简介', { exact: true }).inputValue(),
        '存储受限时保留这段未发送的介绍。',
      );
      await until(
        () => page.getByLabel('团队简介', { exact: true }).isEnabled(),
        'waiting for editable input after storage refusal',
      );
      assert.equal(await page.getByLabel('团队简介', { exact: true }).isEnabled(), true);
      assert.equal(
        await page.getByText('上次保存正在等待确认', { exact: true }).isVisible(),
        false,
      );
      evidence.storageRefusal = { writes: 0, inputRetained: true, editable: true };
    } finally {
      await page.evaluate(() => {
        Storage.prototype.setItem = window.__setupOriginalSetItem;
        delete window.__setupOriginalSetItem;
      });
    }
    await page.getByLabel('团队简介', { exact: true }).fill(later.description);
    await page
      .getByRole('textbox', { name: '团队协作约定', exact: true })
      .fill(later.workingAgreement);
    const count = writes('admin', '/api/team/workspace', 'PATCH').length;
    let lost;
    const loseResponse = async (route) => {
      if (route.request().method() !== 'PATCH' || lost) return route.continue();
      try {
        const response = await route.fetch({ timeout: 10000 });
        const result = await response.json();
        assert.equal(response.status(), 200);
        lost = { requestId: result.requestId, workspace: result.workspace };
        await route.abort('failed');
      } catch (error) {
        routeFailures.push({
          page: 'admin',
          path: '/api/team/workspace',
          error: clean(error?.message || error),
        });
        await route.abort('failed').catch(() => {});
      }
    };
    await page.route(teamServer.origin + '/api/team/workspace', loseResponse);
    try {
      await page.getByRole('button', { name: '保存团队设置', exact: true }).click();
      await until(() => lost, 'waiting for the backend to save before the synthetic response loss');
      await page.getByText('上次保存正在等待确认', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('团队名称', { exact: true }).isDisabled(), true);
      assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, count + 1);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByText('上次保存正在等待确认', { exact: true }).waitFor();
      await fieldValues(page, {
        团队名称: later.name,
        团队简介: later.description,
        团队协作约定: later.workingAgreement,
      });
      assert.equal(
        writes('admin', '/api/team/workspace', 'PATCH').length,
        count + 1,
        'refresh observes the original request without reposting',
      );
      const receipt = await teamApi('/api/team/workspace/requests/' + lost.requestId);
      assert.equal(receipt.state, 'saved');
      assert.equal(receipt.workspace.revision, before.revision + 1);
      const navigation = page.waitForEvent('framenavigated', {
        predicate: (frame) => frame === page.mainFrame(),
      });
      await page.getByRole('button', { name: '核对保存结果', exact: true }).click();
      await navigation;
      await page.waitForLoadState('networkidle');
      await page.getByRole('heading', { name: '团队设置', exact: true }).waitFor();
      await fieldValues(page, {
        团队名称: later.name,
        团队简介: later.description,
        团队协作约定: later.workingAgreement,
      });
      assert.equal(await page.getByLabel('团队名称', { exact: true }).isEnabled(), true);
      assert.equal(
        await page.getByText('上次保存正在等待确认', { exact: true }).isVisible(),
        false,
      );
      assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, count + 1);
      assert.equal((await teamApi('/api/team/workspace')).workspace.revision, before.revision + 1);
      const historical = await teamApi(
        '/api/team/workspace/requests/' + evidence.firstProfileRequestId,
      );
      assert.deepEqual(historical.workspace, evidence.teamProfile);
      const existing = (await teamApi('/api/team/requirements/' + createdRequirement.id))
        .requirement;
      assert.equal(
        existing.outcome,
        createdRequirement.outcome,
        'new team settings do not rewrite a confirmed requirement',
      );
      assert.deepEqual(existing.acceptance, createdRequirement.acceptance);
      evidence.profileRecovery = {
        requestId: lost.requestId,
        revision: receipt.workspace.revision,
        writes: 1,
        state: receipt.state,
        originalRequirementUnchanged: true,
      };
      evidence.currentTeamProfile = receipt.workspace;
    } finally {
      await page.unroute(teamServer.origin + '/api/team/workspace', loseResponse);
    }
    // A distinct real maintainer advances the profile while this page keeps its draft.
    const conflictCount = writes('admin', '/api/team/workspace', 'PATCH').length;
    const ownName = '本页核对后保存的团队名称';
    const peerName = '另一管理员已保存的团队名称';
    await page.getByLabel('团队名称', { exact: true }).fill(ownName);
    const otherRequestId = randomUUID();
    const other = await teamApi(
      '/api/team/workspace',
      {
        method: 'PATCH',
        body: {
          requestId: otherRequestId,
          expectedRevision: evidence.currentTeamProfile.revision,
          changes: { name: peerName },
        },
      },
      peer.credential,
    );
    await page.getByRole('button', { name: '保存团队设置', exact: true }).click();
    await page.getByText('当前服务器名称：' + peerName, { exact: true }).waitFor();
    assert.equal(await page.getByLabel('团队名称', { exact: true }).inputValue(), ownName);
    assert.equal(
      await page.getByRole('button', { name: '保存团队设置', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      (await teamApi('/api/team/workspace')).workspace.revision,
      other.workspace.revision,
    );
    const refused = writes('admin', '/api/team/workspace', 'PATCH').at(-1).body;
    assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, conflictCount + 1);
    await page.getByRole('button', { name: '已核对，保留草稿继续编辑', exact: true }).click();
    await page.getByText('请检查保留的草稿，再保存修改。', { exact: true }).waitFor();
    const completed = page.waitForEvent('framenavigated', {
      predicate: (frame) => frame === page.mainFrame(),
    });
    await page.getByRole('button', { name: '保存团队设置', exact: true }).click();
    await completed;
    await page.waitForLoadState('networkidle');
    assert.equal(await page.getByLabel('团队名称', { exact: true }).inputValue(), ownName);
    const resolved = (await teamApi('/api/team/workspace')).workspace;
    assert.equal(resolved.revision, other.workspace.revision + 1);
    const resubmitted = writes('admin', '/api/team/workspace', 'PATCH').at(-1).body;
    assert.notEqual(resubmitted.requestId, refused.requestId);
    assert.equal(resubmitted.expectedRevision, other.workspace.revision);
    assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, conflictCount + 2);
    evidence.profileConflict = {
      otherRequestId,
      refusedRequestId: refused.requestId,
      latestNameShown: peerName,
      retainedDraftName: ownName,
      confirmedRequestId: resubmitted.requestId,
      confirmedRevision: resolved.revision,
    };
    evidence.currentTeamProfile = resolved;
  });

  await step(plannedSteps[6], async () => {
    page = adminPage;
    await page.setViewportSize({ width: 390, height: 844 });
    await teamSettings(page);
    evidence.narrowTeamSettings = await noHorizontalOverflow(page, '#main');
    await shot('team-settings-narrow');
    await projectSettings(page, teamServer, teamProject);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot('project-settings-narrow');
    await page.getByRole('button', { name: '编辑项目', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑项目', exact: true });
    await dialog.getByLabel('项目名称', { exact: true }).waitFor();
    const bounds = {};
    for (const section of ['基本信息', '代码与本机工程', '工作约定']) {
      await dialog.getByRole('button', { name: section, exact: true }).click();
      bounds[section] = await noHorizontalOverflow(page, 'dialog .dialog-body');
      if (section === '代码与本机工程') await shot('project-editor-narrow');
    }
    evidence.narrowProjectEditor = bounds;
    await dialog.getByRole('button', { name: '稍后继续', exact: true }).click();
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(routeFailures, []);
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(forbiddenExecution, []);
  });

  await step(plannedSteps[7], async () => {
    page = adminPage;
    await page.setViewportSize({ width: 1440, height: 900 });
    const before = (await teamApi('/api/product/catalog')).projects.length;
    const dialog = await newProject(page, teamServer);
    const name = '暂不指定负责人 · 项目恢复验收';
    await dialog.getByLabel('项目名称', { exact: true }).fill(name);
    await until(
      async () =>
        (
          await dialog.getByLabel('负责人', { exact: true }).locator('option').allTextContents()
        ).includes(owner.member.name),
      'reading the owner choices for an unassigned project',
    );
    await dialog.getByLabel('负责人', { exact: true }).selectOption('');
    await dialog.getByRole('button', { name: '代码与本机工程', exact: true }).click();
    await dialog.getByRole('button', { name: '添加代码仓库', exact: true }).click();
    await dialog.getByLabel('仓库 1 名称', { exact: true }).fill('稍后维护的仓库');
    await dialog.getByLabel('仓库 1 地址', { exact: true }).fill('not a repository address');
    const rejected = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/product/projects' &&
        response.request().method() === 'POST' &&
        response.status() === 400,
    );
    await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
    assert.equal((await (await rejected).json()).error.code, 'invalid_request');
    await until(
      () => dialog.getByRole('button', { name: '创建项目', exact: true }).isEnabled(),
      'allowing correction after a definite validation rejection',
    );
    evidence.projectValidationVisibility = await visibleEditorFeedback(
      dialog,
      dialog.locator('.form-status.error'),
      null,
      'project validation error',
    );
    assert.equal(await dialog.getByLabel('仓库 1 地址', { exact: true }).isEnabled(), true);
    assert.equal((await teamApi('/api/product/catalog')).projects.length, before);
    await dialog
      .getByLabel('仓库 1 地址', { exact: true })
      .fill('https://code.example.test/setup/owner-later.git');
    await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name, exact: true }).waitFor();
    const catalog = await teamApi('/api/product/catalog');
    assert.equal(catalog.projects.length, before + 1);
    unownedProject = catalog.projects.find((project) => project.name === name);
    assert.ok(unownedProject);
    assert.equal(unownedProject.ownerMemberId, null);
    assert.equal(unownedProject.owner, '');
    const original = { id: unownedProject.id, revision: unownedProject.revision };
    await page.getByRole('button', { name: '编辑项目', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '编辑项目', exact: true });
    await editor.getByLabel('负责人', { exact: true }).selectOption(owner.member.id);
    await until(
      () => editor.getByRole('button', { name: '保存修改', exact: true }).isEnabled(),
      'enabling an explicit owner assignment',
    );
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    unownedProject = (await teamApi('/api/product/catalog')).projects.find(
      (project) => project.id === original.id,
    );
    assert.equal(unownedProject.revision, original.revision + 1);
    assert.equal(unownedProject.ownerMemberId, owner.member.id);
    assert.equal(unownedProject.owner, owner.member.name);
    evidence.unassignedOwner = {
      original,
      assignedRevision: unownedProject.revision,
      ownerMemberId: unownedProject.ownerMemberId,
    };
    await revokeTeamMember(fixturePaths.team, owner.member.id);
  });

  await step(plannedSteps[8], async () => {
    await projectSettings(page, teamServer, unownedProject);
    const editor = page.getByRole('dialog', { name: '编辑项目', exact: true });
    const description = '这段内容是本次保存的准确输入，等待期间不会被未发送的编辑替换。';
    const initialDescription = '这段内容是本次保存的准确输入，';
    const memberPath = '/api/team/members';
    let membersHeld = false;
    let releaseMembers;
    const memberGate = new Promise((resolve) => {
      releaseMembers = resolve;
    });
    const holdMembers = async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      try {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        membersHeld = true;
        await memberGate;
        await route.fulfill({ response });
      } catch (error) {
        routeFailures.push({ page: 'admin', path: memberPath, error: clean(error.message) });
        await route.abort('failed').catch(() => {});
      }
    };
    await page.route(teamServer.origin + memberPath, holdMembers);
    try {
      await page.getByRole('button', { name: '编辑项目', exact: true }).click();
      await until(() => membersHeld, 'holding the actual member directory response');
      const purpose = editor.getByLabel('项目用途', { exact: true });
      await purpose.fill(initialDescription);
      assert.equal(await purpose.evaluate((control) => document.activeElement === control), true);
      assert.equal(
        await editor.getByRole('button', { name: '保存修改', exact: true }).isDisabled(),
        true,
      );
      releaseMembers();
      await until(
        () => editor.getByRole('button', { name: '保存修改', exact: true }).isEnabled(),
        'waiting for the complete project editor',
      );
      assert.equal(
        await purpose.evaluate((control) => document.activeElement === control),
        true,
        'a late member response preserves the field selected by the user',
      );
      await page.keyboard.insertText(description.slice(initialDescription.length));
      assert.equal(await purpose.inputValue(), description);
      assert.equal(
        await editor.getByLabel('项目名称', { exact: true }).inputValue(),
        unownedProject.name,
      );
    } finally {
      releaseMembers();
      await page.unroute(teamServer.origin + memberPath, holdMembers);
    }
    const path = '/api/product/projects/' + unownedProject.id;
    const before = writes('admin', path, 'PATCH').length;
    const originalSave = await editor
      .getByRole('button', { name: '保存修改', exact: true })
      .elementHandle();
    assert.ok(originalSave);
    let held = false;
    const gate = new Promise((resolve) => {
      heldProjectRelease = resolve;
    });
    const hold = async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      try {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        held = true;
        await gate;
        await route.fulfill({ response });
      } catch (error) {
        routeFailures.push({ page: 'admin', path, error: clean(error.message) });
        await route.abort('failed').catch(() => {});
      }
    };
    await page.route(teamServer.origin + path, hold);
    try {
      await editor.getByRole('button', { name: '保存修改', exact: true }).click();
      await until(() => held, 'holding the actual saved project response');
      for (const label of ['项目名称', '项目用途', '负责人'])
        assert.equal(await editor.getByLabel(label, { exact: true }).isDisabled(), true, label);
      await editor.getByRole('button', { name: '代码与本机工程', exact: true }).click();
      for (const label of ['仓库 1 名称', '仓库 1 地址', '仓库 1 默认分支', '仓库 1 用途'])
        assert.equal(await editor.getByLabel(label, { exact: true }).isDisabled(), true, label);
      assert.equal(
        await editor.getByRole('button', { name: '添加代码仓库', exact: true }).isDisabled(),
        true,
      );
      assert.equal(await editor.getByLabel('移除仓库 1', { exact: true }).isDisabled(), true);
      await editor.getByRole('button', { name: '工作约定', exact: true }).click();
      for (const label of ['工作约定', '默认验收要求'])
        assert.equal(await editor.getByLabel(label, { exact: true }).isDisabled(), true, label);
      const retained = await page.evaluate((actor) => {
        const key = Object.keys(localStorage).find((value) =>
          value.endsWith('catalog-pending:' + actor),
        );
        return key ? JSON.parse(localStorage.getItem(key)) : null;
      }, admin.member.id);
      assert.ok(retained);
      assert.equal(retained.payload.changes.description, description);
      assert.equal(JSON.parse(retained.draftSnapshot).description, description);
      assert.deepEqual(writes('admin', path, 'PATCH').at(-1).body, {
        ...retained.payload,
        requestId: retained.requestId,
      });
      await editor.getByRole('button', { name: '稍后继续', exact: true }).click();
      await page.locator('.sidebar').getByRole('link', { name: '团队设置', exact: true }).click();
      await page.getByRole('heading', { name: '团队设置', exact: true }).waitFor();
      const currentPageInput = '已离开项目编辑；这段团队简介草稿必须保留。';
      const profileWrites = writes('admin', '/api/team/workspace', 'PATCH').length;
      await page.getByLabel('团队简介', { exact: true }).fill(currentPageInput);
      heldProjectRelease();
      heldProjectRelease = undefined;
      await until(
        () => originalSave.evaluate((control) => !control.disabled),
        'finishing the detached save callback after navigation',
      );
      assert.equal(new URL(page.url()).pathname, '/app/team/settings');
      assert.equal(
        await page.getByLabel('团队简介', { exact: true }).inputValue(),
        currentPageInput,
      );
      assert.equal(writes('admin', '/api/team/workspace', 'PATCH').length, profileWrites);
      assert.equal(writes('admin', path, 'PATCH').length, before + 1);
      const saved = (await teamApi('/api/product/catalog')).projects.find(
        (project) => project.id === unownedProject.id,
      );
      assert.equal(saved.description, description);
      assert.equal(saved.name, unownedProject.name);
      assert.equal(saved.ownerMemberId, owner.member.id);
      assert.equal(saved.owner, owner.member.name);
      assert.equal(saved.revision, unownedProject.revision + 1);
      unownedProject = saved;
      await projectSettings(page, teamServer, unownedProject);
      await page.getByRole('button', { name: '编辑项目', exact: true }).click();
      const returned = page.getByRole('dialog', { name: '编辑项目', exact: true });
      await returned.getByLabel('项目用途', { exact: true }).waitFor();
      await returned
        .getByText('原负责人已无团队访问权限；可以保留原关联，或改派、取消指定。', { exact: true })
        .waitFor();
      assert.equal(
        await returned.getByLabel('项目用途', { exact: true }).inputValue(),
        description,
      );
      await returned.getByRole('button', { name: '稍后继续', exact: true }).click();
      evidence.delayedProjectSave = {
        projectId: saved.id,
        requestId: retained.requestId,
        revision: saved.revision,
        description,
        memberReadPreservedInputFocus: true,
        lateResponseStayedOnTeamSettings: true,
      };
    } finally {
      heldProjectRelease?.();
      heldProjectRelease = undefined;
      await page.unroute(teamServer.origin + path, hold);
    }
    evidence.revokedOwnerLifecycle = [];
    for (const action of [
      { title: '归档项目', confirm: '归档', status: 'archived' },
      { title: '恢复项目', confirm: '恢复使用', status: 'active' },
    ]) {
      await page.getByRole('button', { name: action.title, exact: true }).click();
      const statusDialog = page.getByRole('dialog', { name: action.title, exact: true });
      await statusDialog.getByRole('button', { name: action.confirm, exact: true }).click();
      await statusDialog.waitFor({ state: 'hidden' });
      const current = (await teamApi('/api/product/catalog')).projects.find(
        (project) => project.id === unownedProject.id,
      );
      assert.equal(current.status, action.status);
      assert.equal(current.ownerMemberId, owner.member.id);
      assert.equal(current.owner, owner.member.name);
      assert.equal(current.revision, unownedProject.revision + 1);
      evidence.revokedOwnerLifecycle.push({
        projectId: current.id,
        revision: current.revision,
        status: current.status,
        ownerMemberId: current.ownerMemberId,
      });
      unownedProject = current;
    }
  });

  await step(plannedSteps[9], async () => {
    page = adminPage;
    evidence.projectResponseRecovery = [];
    for (const viewport of editorViewports) {
      await page.setViewportSize(viewport.size);
      const beforeCatalog = await teamApi('/api/product/catalog');
      const before = writes('admin', '/api/product/projects', 'POST').length;
      const name = '未知响应同页恢复 · 唯一项目 · ' + viewport.label;
      const editor = await newProject(page, teamServer);
      await editor.getByLabel('项目名称', { exact: true }).fill(name);
      await until(
        () => editor.getByRole('button', { name: '创建项目', exact: true }).isEnabled(),
        'readying the project creation editor',
      );
      await editor.getByLabel('负责人', { exact: true }).selectOption('');
      let lost;
      const drop = async (route) => {
        if (route.request().method() !== 'POST' || lost) return route.continue();
        try {
          const response = await route.fetch();
          assert.equal(response.status(), 201);
          lost = await response.json();
          assert.ok(lost.project?.id);
          await route.abort('failed');
        } catch (error) {
          routeFailures.push({
            page: 'admin',
            path: '/api/product/projects',
            error: clean(error.message),
          });
          await route.abort('failed').catch(() => {});
        }
      };
      await page.route(teamServer.origin + '/api/product/projects', drop);
      try {
        await editor.getByRole('button', { name: '创建项目', exact: true }).click();
        const recovery = editor.getByRole('region', { name: '项目与资料保存核对', exact: true });
        await recovery.getByRole('button', { name: '核对保存结果', exact: true }).waitFor();
        const visibility = await visibleEditorFeedback(
          editor,
          recovery.getByRole('status'),
          recovery.getByRole('button', { name: '核对保存结果', exact: true }),
          'project pending recovery at ' + viewport.label,
        );
        await shot(
          'project-editor-pending-recovery' + (viewport.label === 'narrow' ? '-narrow' : ''),
        );
        assert.ok(lost);
        assert.equal(
          await editor.getByRole('button', { name: '创建项目', exact: true }).isDisabled(),
          true,
        );
        assert.equal(await editor.getByLabel('项目名称', { exact: true }).isDisabled(), true);
        assert.equal(await editor.getByLabel('项目名称', { exact: true }).inputValue(), name);
        assert.equal(writes('admin', '/api/product/projects', 'POST').length, before + 1);
        const original = writes('admin', '/api/product/projects', 'POST').at(-1).body;
        assert.equal(original.project.ownerMemberId, null);
        assert.equal(original.project.owner, '');
        const receiptPath = '/api/product/requests/' + original.requestId;
        const checked = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === receiptPath &&
            response.request().method() === 'GET',
        );
        await recovery.getByRole('button', { name: '核对保存结果', exact: true }).click();
        const receipt = await (await checked).json();
        assert.equal(receipt.state, 'committed');
        assert.equal(receipt.result.project.id, lost.project.id);
        await editor.waitFor({ state: 'hidden' });
        const catalog = await teamApi('/api/product/catalog');
        assert.equal(catalog.projects.length, beforeCatalog.projects.length + 1);
        assert.equal(catalog.projects.filter((project) => project.name === name).length, 1);
        assert.equal(writes('admin', '/api/product/projects', 'POST').length, before + 1);
        await page.locator('#main').getByRole('link', { name, exact: true }).waitFor();
        const pending = await page.evaluate((actor) => {
          const key = Object.keys(localStorage).find((value) =>
            value.endsWith('catalog-pending:' + actor),
          );
          return key ? localStorage.getItem(key) : null;
        }, admin.member.id);
        assert.equal(pending, null);
        evidence.projectResponseRecovery.push({
          viewport: viewport.label,
          visibility,
          projectId: lost.project.id,
          requestId: original.requestId,
          receiptPath,
          createWrites: 1,
          recoveredInOriginalEditor: true,
        });
      } finally {
        await page.unroute(teamServer.origin + '/api/product/projects', drop);
      }
    }
  });

  await step(plannedSteps[10], async () => {
    page = adminPage;
    evidence.resourceResponseRecovery = [];
    for (const viewport of editorViewports) {
      await page.setViewportSize(viewport.size);
      const beforeCatalog = await teamApi('/api/product/catalog');
      await go(page, teamServer, '/app/resources');
      await page.getByRole('heading', { name: '团队资料', exact: true }).waitFor();
      await page
        .locator('.page-heading')
        .getByRole('button', { name: '添加资源', exact: true })
        .click();
      const editor = page.getByRole('dialog', { name: '添加团队资源', exact: true });
      const resourceName = '资源保存恢复 · 准确原文 · ' + viewport.label;
      const description = '保存期间保留准确输入，响应丢失后在原窗口核对。';
      const content = '这份资料的正文只保存一次，核对回执不会重新创建资料。';
      await editor.getByLabel('名称', { exact: true }).fill(resourceName);
      await editor.getByLabel('解决什么问题', { exact: true }).fill(description);
      const emptyWriteCount = writes('admin', '/api/product/resources', 'POST').length;
      assert.equal(await editor.getByLabel('内容与使用说明', { exact: true }).inputValue(), '');
      assert.equal(await editor.getByLabel('来源或使用入口', { exact: true }).inputValue(), '');
      await editor.getByRole('button', { name: '添加资源', exact: true }).click();
      await editor.getByText('请填写内容或提供有效链接。', { exact: true }).waitFor();
      const emptyVisibility = await visibleEditorFeedback(
        editor,
        editor.locator('form > p.error'),
        null,
        'empty resource content error at ' + viewport.label,
      );
      assert.equal(writes('admin', '/api/product/resources', 'POST').length, emptyWriteCount);
      assert.equal(
        await editor.getByRole('button', { name: '添加资源', exact: true }).isEnabled(),
        true,
      );
      evidence.resourceEmptyValidation ||= [];
      evidence.resourceEmptyValidation.push({
        viewport: viewport.label,
        visibility: emptyVisibility,
      });
      await editor.getByLabel('内容与使用说明', { exact: true }).fill(content);
      await editor
        .getByLabel('来源或使用入口', { exact: true })
        .fill('https://docs.example.test/' + 'x'.repeat(4096));
      const rejected = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/product/resources' &&
          response.request().method() === 'POST' &&
          response.status() === 400,
      );
      await editor.getByRole('button', { name: '添加资源', exact: true }).click();
      assert.equal((await (await rejected).json()).error.code, 'invalid_request');
      await until(
        () => editor.getByRole('button', { name: '添加资源', exact: true }).isEnabled(),
        'allowing resource correction after a definite validation rejection',
      );
      const validationVisibility = await visibleEditorFeedback(
        editor,
        editor.locator('form > p.error'),
        null,
        'resource validation error at ' + viewport.label,
      );
      assert.equal(await editor.getByLabel('来源或使用入口', { exact: true }).isEnabled(), true);
      assert.equal(
        await editor.getByLabel('内容与使用说明', { exact: true }).inputValue(),
        content,
      );
      assert.equal(
        (await teamApi('/api/product/catalog')).resources.length,
        beforeCatalog.resources.length,
      );
      await editor.getByLabel('来源或使用入口', { exact: true }).fill('');

      const path = '/api/product/resources';
      const before = writes('admin', path, 'POST').length;
      let saved;
      const gate = new Promise((resolve) => {
        heldResourceRelease = resolve;
      });
      const holdAndDrop = async (route) => {
        if (route.request().method() !== 'POST' || saved) return route.continue();
        try {
          const response = await route.fetch();
          assert.equal(response.status(), 201);
          saved = await response.json();
          assert.ok(saved.resource?.id);
          await gate;
          await route.abort('failed');
        } catch (error) {
          routeFailures.push({ page: 'admin', path, error: clean(error.message) });
          await route.abort('failed').catch(() => {});
        }
      };
      await page.route(teamServer.origin + path, holdAndDrop);
      try {
        await editor.getByRole('button', { name: '添加资源', exact: true }).click();
        await until(() => saved, 'holding the actual saved resource response');
        assert.equal(
          await editor
            .locator('form input, form textarea, form select')
            .evaluateAll((controls) => controls.every((control) => control.disabled)),
          true,
        );
        assert.equal(
          await editor.getByRole('button', { name: '添加资源', exact: true }).isDisabled(),
          true,
        );
        const retained = await page.evaluate((actor) => {
          const key = Object.keys(localStorage).find((value) =>
            value.endsWith('catalog-pending:' + actor),
          );
          return key ? JSON.parse(localStorage.getItem(key)) : null;
        }, admin.member.id);
        assert.ok(retained);
        assert.equal(retained.payload.resource.content, content);
        assert.equal(retained.payload.resource.description, description);
        assert.equal(JSON.parse(retained.draftSnapshot).content, content);
        assert.equal(JSON.parse(retained.draftSnapshot).description, description);
        const original = writes('admin', path, 'POST').at(-1).body;
        assert.deepEqual(original, { ...retained.payload, requestId: retained.requestId });
        assert.equal(writes('admin', path, 'POST').length, before + 1);
        heldResourceRelease();
        heldResourceRelease = undefined;
        const recovery = editor.getByRole('region', { name: '项目与资料保存核对', exact: true });
        await recovery.getByRole('button', { name: '核对保存结果', exact: true }).waitFor();
        const visibility = await visibleEditorFeedback(
          editor,
          recovery.getByRole('status'),
          recovery.getByRole('button', { name: '核对保存结果', exact: true }),
          'resource pending recovery at ' + viewport.label,
        );
        assert.equal(await editor.getByLabel('名称', { exact: true }).inputValue(), resourceName);
        assert.equal(
          await editor.getByLabel('内容与使用说明', { exact: true }).inputValue(),
          content,
        );
        assert.equal(await editor.getByLabel('内容与使用说明', { exact: true }).isDisabled(), true);
        assert.equal(
          await editor.getByRole('button', { name: '添加资源', exact: true }).isDisabled(),
          true,
        );
        await shot(
          'resource-editor-pending-recovery' + (viewport.label === 'narrow' ? '-narrow' : ''),
        );
        const receiptPath = '/api/product/requests/' + retained.requestId;
        const checked = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === receiptPath &&
            response.request().method() === 'GET',
        );
        await recovery.getByRole('button', { name: '核对保存结果', exact: true }).click();
        const receipt = await (await checked).json();
        assert.equal(receipt.state, 'committed');
        assert.equal(receipt.result.resource.id, saved.resource.id);
        await editor.waitFor({ state: 'hidden' });
        const catalog = await teamApi('/api/product/catalog');
        assert.equal(catalog.resources.length, beforeCatalog.resources.length + 1);
        assert.equal(
          catalog.resources.filter((resource) => resource.name === resourceName).length,
          1,
        );
        const current = catalog.resources.find((resource) => resource.id === saved.resource.id);
        assert.ok(current);
        const detail = await teamApi('/api/product/resources/' + encodeURIComponent(current.id));
        assert.equal(detail.resource.id, saved.resource.id);
        assert.equal(detail.resource.content, content);
        assert.equal(current.description, description);
        assert.equal(current.revision, 1);
        assert.equal(writes('admin', path, 'POST').length, before + 1);
        assert.equal(
          await page.evaluate((actor) => {
            const key = Object.keys(localStorage).find((value) =>
              value.endsWith('catalog-pending:' + actor),
            );
            return key ? localStorage.getItem(key) : null;
          }, admin.member.id),
          null,
        );
        await go(page, teamServer, '/app/resources/' + current.id);
        await page.getByRole('button', { name: '编辑资源', exact: true }).click();
        const returned = page.getByRole('dialog', { name: '编辑资源', exact: true });
        assert.equal(
          await returned.getByLabel('内容与使用说明', { exact: true }).inputValue(),
          content,
        );
        assert.equal(
          await returned.getByLabel('内容与使用说明', { exact: true }).isEnabled(),
          true,
        );
        await returned.getByRole('button', { name: '稍后继续', exact: true }).click();
        evidence.resourceResponseRecovery.push({
          viewport: viewport.label,
          validationVisibility,
          visibility,
          resourceId: current.id,
          requestId: retained.requestId,
          receiptPath,
          createWritesAfterCorrection: 1,
          fieldsFrozenWhileWaiting: true,
          recoveredInOriginalEditor: true,
        });
      } finally {
        heldResourceRelease?.();
        heldResourceRelease = undefined;
        await page.unroute(teamServer.origin + path, holdAndDrop);
      }
    }
  });
} catch (error) {
  journeyFailure = error;
} finally {
  heldProjectRelease?.();
  heldResourceRelease?.();
  for (const { label, context } of contexts)
    await cleanup(label + '-browser-context', () => context.close());
  await cleanup('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  const teamClosed = await cleanup(
    'team-server',
    async () => {
      if (teamServer) await teamServer.close();
    },
    true,
  );
  const localClosed = await cleanup(
    'local-server',
    async () => {
      if (localServer) await localServer.stop();
    },
    true,
  );
  if (teamClosed && fixturePaths.team)
    await cleanup('team-directory', () => rm(fixturePaths.team, { recursive: true, force: true }));
  if (localClosed && fixturePaths.local)
    await cleanup('local-directory', () =>
      rm(fixturePaths.local, { recursive: true, force: true }),
    );
  await Promise.allSettled([...responseReads]);
  if (
    pageErrors.length ||
    routeFailures.length ||
    externalRequests.length ||
    forbiddenExecution.length
  )
    boundaryFailure = new Error('Page, routing or execution-boundary evidence contains failures.');
  const completedNames = new Set(steps.map((entry) => entry.name));
  await cleanup('report', () =>
    writeFile(
      join(artifacts, 'report.json'),
      clean(
        JSON.stringify(
          {
            schemaVersion: 1,
            scope:
              'Synthetic real-backend team and project setup; local creation verified through saved intake only',
            passed:
              !journeyFailure &&
              !boundaryFailure &&
              !cleanupFailures.length &&
              steps.length === plannedSteps.length &&
              steps.every((entry) => entry.passed),
            journeyFailure: journeyFailure ? clean(journeyFailure.message) : null,
            boundaryFailure: boundaryFailure ? boundaryFailure.message : null,
            fixturePaths,
            steps: plannedSteps.map(
              (name) =>
                steps.find((entry) => entry.name === name) || { name, passed: false, notRun: true },
            ),
            completedStepCount: completedNames.size,
            evidence,
            requests,
            responses,
            pageErrors,
            routeFailures,
            externalRequests,
            forbiddenExecution,
            stoppedContinuations,
            cleanup: cleanupResults,
          },
          null,
          2,
        ),
      ) + '\n',
      { mode: 0o600 },
    ),
  );
}
if (journeyFailure || boundaryFailure || cleanupFailures.length)
  throw new AggregateError(
    [
      ...(journeyFailure ? [journeyFailure] : []),
      ...(boundaryFailure ? [boundaryFailure] : []),
      ...cleanupFailures,
    ].map((error) => {
      const safe = new Error(clean(error?.message || error));
      if (error?.stack) safe.stack = clean(error.stack);
      return safe;
    }),
    'Setup journey or owned-resource cleanup failed; inspect the retained report.',
  );
