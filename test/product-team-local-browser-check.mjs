// Real isolated team -> local source -> adoption journeys. Never starts a model.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  getTeamRequirement,
  reviseTeamRequirement,
} from '../dist/team-store.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { listTeamLinks } from '../dist/team-links.js';
import { createProductResource, updateProductResource } from '../dist/product-catalog.js';
import { readMaterialResourceCatalog } from '../dist/product-resource-adapters.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-team-local-browser');
await mkdir(artifacts, { recursive: true });
const plannedSteps = [
  'an empty local workspace returns from source setup to the original team requirement and draft',
  'saved association stays in context and explicit scope adoption reaches the same local contract',
  'a lost association response recovers the original local work without another write',
  'two pages preserve one pending association and never create a second local work',
  'direct local material recovery preserves drafts and exposes first start without replay or automatic execution',
  'new team content is shown for explicit review without silently changing adopted work',
  'unavailable draft storage prevents link and scope writes while preserving editable input',
  'failed adoption reads gate first start while existing local work and narrow preparation remain usable',
  'ordinary local work shows fixed material names, source, version and original content while excluded references stay excluded',
  'an absent scope submission can recover the exact original request while unknown state never enables replay',
  'local responsibility actions reach the exact team requirement without claiming work or carrying credentials',
  'local feedback preserves both original and repair result destinations when a newer candidate exists',
];
const fixturePaths = {},
  steps = [],
  requests = [],
  responses = [],
  pageErrors = [],
  routeFailures = [],
  forbiddenExecution = [],
  externalRequests = [],
  cleanupResults = [],
  evidence = {};
const secrets = new Set(),
  allowedOrigins = new Set(),
  contexts = [],
  responseReads = new Set();
let browser, review, team, page, member, workspace, connectionId, token, failure;
let heldRelease;
const clean = (value) => {
  let result = String(value ?? '');
  for (const secret of secrets)
    if (secret) result = result.split(secret).join('[synthetic credential omitted]');
  return result;
};
const recordPaths = () =>
  writeFile(join(artifacts, 'fixture-paths.json'), JSON.stringify(fixturePaths, null, 2) + '\n', {
    mode: 0o600,
  });
const sha = (value) => createHash('sha256').update(value).digest('hex');
const requirementPath = (id) => '/app/team/work/' + connectionId + '/' + id;
const posts = (path) => requests.filter((item) => item.method === 'POST' && item.path === path);
const readContract = (id) =>
  readFile(join(fixturePaths.local, 'clinx/tasks', id, 'contract.json'), 'utf8').then(JSON.parse);
async function until(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (routeFailures.length) throw new Error(JSON.stringify(routeFailures));
    const result = await read();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Timed out while ' + label);
}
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
    cleanupResults.push({ name, passed: false, error: clean(error?.message || error) });
    return false;
  }
}
async function screenshot(name) {
  await page.screenshot({
    path: join(artifacts, name + '.png'),
    fullPage: true,
    mask: [page.locator('input[type="password"]')],
  });
}
async function step(index, action) {
  const startedAt = new Date().toISOString();
  try {
    await action();
    steps.push({
      name: plannedSteps[index],
      passed: true,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
    console.log('PASS ' + plannedSteps[index]);
  } catch (error) {
    let visibleText = '',
      hiddenReasons = '';
    if (page && !page.isClosed()) {
      try {
        visibleText = clean((await page.locator('body').innerText()).slice(0, 22000));
      } catch {}
      try {
        hiddenReasons = clean((await page.locator('body').textContent()).slice(0, 26000));
      } catch {}
      try {
        await screenshot('failure');
      } catch (diagnostic) {
        evidence.screenshotIssue = clean(diagnostic.message);
      }
    }
    steps.push({
      name: plannedSteps[index],
      passed: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: clean(error?.stack || error),
      visibleText,
      hiddenReasons,
      path: page && !page.isClosed() ? new URL(page.url()).pathname : null,
    });
    throw error;
  }
}
async function newContext() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  contexts.push(context);
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    try {
      if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
      if (!allowedOrigins.has(url.origin)) {
        externalRequests.push({ method: request.method(), origin: url.origin, path: url.pathname });
        return route.abort('blockedbyclient');
      }
      if (
        request.method() !== 'GET' &&
        /\/(continue|deliveries|host-turns|host-sessions|host-session-creations|host-connections|local-host)(\/|$)/.test(
          url.pathname,
        )
      ) {
        forbiddenExecution.push({ method: request.method(), path: url.pathname });
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Execution is forbidden in this isolated team-local acceptance fixture.',
          }),
        });
      }
      return route.continue();
    } catch (error) {
      routeFailures.push(clean(error?.message || error));
      try {
        await route.abort('failed');
      } catch {}
    }
  });
  context.on('page', (target) => {
    target.setDefaultTimeout(15000);
    target.on('pageerror', (error) => pageErrors.push(clean(error.message)));
    target.on('request', (request) => {
      const url = new URL(request.url());
      if (!url.pathname.includes('/api/') || request.method() === 'GET') return;
      let body;
      try {
        body = request.postDataJSON();
      } catch {}
      // Only synthetic, non-credential mutation families are recorded.
      if (
        /\/team\/(links|scope)|\/team\/requirements\/[^/]+\/responsibility$|\/materials\/|\/workspace\/setup|\/source-registrations/.test(
          url.pathname,
        )
      )
        requests.push({ method: request.method(), path: url.pathname, body });
    });
    target.on('response', (response) => {
      const url = new URL(response.url());
      if (!url.pathname.includes('/api/') || response.status() < 400) return;
      const reading = (async () => {
        let body;
        try {
          body = clean((await response.text()).slice(0, 6000));
        } catch {
          body = 'Response unavailable';
        }
        responses.push({ path: url.pathname, status: response.status(), body });
      })();
      responseReads.add(reading);
      void reading.finally(() => responseReads.delete(reading));
    });
  });
  return context;
}
async function openPage(context, path) {
  const target = await context.newPage();
  await target.goto(review.origin + path + '#token=' + encodeURIComponent(token), {
    waitUntil: 'networkidle',
  });
  return target;
}

async function teamApi(path, options = {}, actor = member) {
  assert.ok(team && path.startsWith('/api/team/') && !path.startsWith('//'));
  const response = await fetch(team.origin + path, {
    method: options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + actor.credential,
      Origin: team.origin,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(5000),
  });
  const value = await response.json();
  assert.equal(response.status, options.status || 200, clean(JSON.stringify(value)));
  return value;
}
async function addSyntheticCandidate(requirementId, candidateId, summary) {
  const current = (await teamApi('/api/team/requirements/' + requirementId)).requirement;
  await teamApi('/api/team/requirements/' + requirementId + '/candidates', {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      candidate: {
        id: candidateId,
        requirementRevision: current.contentRevision,
        sourceRevision: 'synthetic-source-' + candidateId,
        artifactRevision: 'synthetic-artifact-' + candidateId,
        url: 'https://example.test/synthetic-results/' + candidateId,
        summary,
      },
    },
  });
  const saved = await teamApi(
    '/api/team/requirements/' + requirementId + '/candidates/' + candidateId,
  );
  assert.equal(saved.requirementId, requirementId);
  assert.equal(saved.event.data.id, candidateId);
  return { id: candidateId, digest: saved.event.data.digest };
}
async function checkTeamDestination(control, requirementId, candidate) {
  const expected = new URL('/app/team/requirements/' + requirementId, team.origin);
  if (candidate) {
    expected.searchParams.set('tab', 'results');
    expected.searchParams.set('candidate', candidate.id);
    expected.searchParams.set('candidateDigest', candidate.digest);
  }
  const href = new URL(await control.getAttribute('href'));
  assert.equal(href.origin, expected.origin);
  assert.equal(href.pathname, expected.pathname);
  assert.deepEqual(
    [...href.searchParams.entries()].sort(),
    [...expected.searchParams.entries()].sort(),
  );
  assert.equal(href.hash, '', 'local credentials never travel in the team destination');
  assert.equal(await control.getAttribute('target'), '_blank');
  const originalPath = new URL(page.url()).pathname;
  const opened = page.waitForEvent('popup');
  await control.click();
  const target = await opened;
  try {
    await target.waitForURL(
      (url) => url.origin === expected.origin && url.pathname === expected.pathname,
    );
    const destination = new URL(target.url());
    assert.deepEqual(
      [...destination.searchParams.entries()].sort(),
      [...expected.searchParams.entries()].sort(),
    );
    assert.equal(destination.hash, '');
    assert.equal(new URL(page.url()).pathname, originalPath);
  } finally {
    await target.close();
  }
}
async function go(id) {
  await page.goto(review.origin + requirementPath(id), { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: titles[id], exact: true }).waitFor();
}
const dialog = () => page.getByRole('dialog');
const preparation = (record) => page.locator('[data-team-link="' + record.id + '"]');
async function editor(id, selected = true) {
  await go(id);
  await page.getByRole('button', { name: '接入本地工作', exact: true }).click();
  if (selected) await dialog().getByRole('checkbox').first().check();
  return dialog();
}
async function preview() {
  await dialog().getByRole('button', { name: '查看接入内容', exact: true }).click();
  await dialog().getByRole('heading', { name: '团队验收标准', exact: true }).waitFor();
}
async function savedLink(id) {
  return until(
    async () =>
      (await listTeamLinks(fixturePaths.local)).records.find(
        (item) => item.requirementId === id && item.state === 'saved',
      ),
    'reading saved link for ' + id,
  );
}
async function confirmLink(id) {
  await dialog().getByRole('button', { name: '确认接入并继续', exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname === requirementPath(id) && url.searchParams.has('localLink'),
  );
  const record = await savedLink(id);
  await preparation(record).getByRole('heading', { name: '开始前核对', exact: true }).waitFor();
  return record;
}
async function openAdoption(record) {
  await preparation(record).getByRole('button', { name: '核对并采纳需求', exact: true }).click();
  await dialog().getByRole('heading', { name: '验收标准变化', exact: true }).waitFor();
}
async function finishAdoption(record) {
  await dialog().getByRole('button', { name: '确认采纳到本地', exact: true }).click();
  await dialog().getByText('团队需求已写入当前本地开发约定。', { exact: true }).waitFor();
  await dialog().getByRole('button', { name: '返回工程与材料核对', exact: true }).click();
  await preparation(record)
    .getByRole('button', { name: '确认工程与材料，打开本地工作', exact: true })
    .waitFor();
}
async function storedDraft(target, suffix) {
  return target.evaluate((ending) => {
    const key = Object.keys(localStorage).find((value) => value.endsWith(ending));
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, suffix);
}
async function rejectStorage(target, fragment) {
  await target.evaluate((value) => {
    window.__teamLocalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, content) {
      if (String(key).includes(value) && !String(key).endsWith(':draft'))
        throw new DOMException('Synthetic storage refusal', 'QuotaExceededError');
      return window.__teamLocalSetItem.call(this, key, content);
    };
  }, fragment);
}
async function restoreStorage(target) {
  await target.evaluate(() => {
    Storage.prototype.setItem = window.__teamLocalSetItem;
    delete window.__teamLocalSetItem;
  });
}
const titles = {
  main: '完整团队需求接入',
  lost: '接入响应丢失恢复',
  concurrent: '两页同时接入',
  storage: '本机存储拒绝恢复',
  existing: '关联已有本地工作',
  'scope-resume': '原需求采纳中断恢复',
  responsibility: '本机入口与团队负责人',
  'feedback-links': '本机反馈对应精确团队成果',
};
const acceptance = ['结果可由原团队核对。', '本机工程与采用的资料可追溯。'];
let mainLink, storageLink;
try {
  fixturePaths.local = await realpath(await mkdtemp(join(tmpdir(), 'clinx-team-local-work-')));
  await recordPaths();
  fixturePaths.team = await realpath(await mkdtemp(join(tmpdir(), 'clinx-team-local-team-')));
  await recordPaths();
  fixturePaths.credentials = await realpath(
    await mkdtemp(join(tmpdir(), 'clinx-team-local-credentials-')),
  );
  await recordPaths();
  await put(join(fixturePaths.local, 'src/input.txt'), 'Synthetic member checkout only.\n');
  workspace = await initTeamStore(fixturePaths.team, { name: '团队接入验收 · 合成团队' });
  member = await addTeamMember(fixturePaths.team, {
    id: 'local-owner',
    name: '合成项目维护者',
    role: 'maintainer',
  });
  secrets.add(member.credential);
  for (const [id, title] of Object.entries(titles))
    await createTeamRequirement(fixturePaths.team, member.credential, {
      requestId: randomUUID(),
      requirement: {
        id,
        title,
        outcome: '在成员本机完成同一团队需求，保留工程、资料与验收依据。',
        acceptance,
      },
    });
  await createProductResource(
    fixturePaths.team,
    {
      requestId: randomUUID(),
      resource: {
        type: 'knowledge',
        name: '团队需求固定资料',
        content:
          'Synthetic team source v1: retain the original requirement identity and exact local task.',
      },
    },
    { mode: 'team', credential: member.credential, space: workspace.id },
  );
  team = await startTeamServer(fixturePaths.team, { port: 0 });
  allowedOrigins.add(team.origin);
  const credentialFile = join(fixturePaths.credentials, 'member.json');
  await json(credentialFile, member);
  await chmod(credentialFile, 0o600);
  const connection = {
    id: randomUUID(),
    name: '原团队连接',
    origin: team.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(fixturePaths.local, connection);
  await saveTeamConnection(fixturePaths.local, connection, connectionPreview.digest);
  connectionId = connection.id;
  review = await startReview(fixturePaths.local, undefined, {
    allowTaskWrites: true,
    allowTeamWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
    allowSourceRegistration: true,
  });
  allowedOrigins.add(review.origin);
  token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  assert.ok(token);
  secrets.add(token);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const context = await newContext();
  page = await openPage(context, requirementPath('main'));

  await step(0, async () => {
    await page.getByRole('button', { name: '接入本地工作', exact: true }).click();
    const original = await storedDraft(page, 'collaboration-link:' + connectionId + ':main:draft');
    assert.ok(original?.id);
    assert.equal(original.mode, 'create');
    await dialog().getByRole('button', { name: '连接本机工程并返回', exact: true }).click();
    await page.waitForURL(
      (url) =>
        url.pathname === '/app/settings/sources' &&
        url.searchParams.get('teamDraft') === original.id,
    );
    assert.equal(new URL(page.url()).searchParams.get('teamRequirement'), 'main');
    assert.equal(new URL(page.url()).searchParams.has('project'), false);
    await page.getByRole('button', { name: '连接工程', exact: true }).click();
    await dialog().getByRole('textbox', { name: '工程名称', exact: true }).fill('成员本机工程');
    await dialog()
      .getByRole('textbox', { name: '本机代码位置', exact: true })
      .fill(fixturePaths.local);
    await dialog().getByRole('textbox', { name: '使用范围', exact: true }).fill('src');
    await dialog().getByRole('button', { name: '接入工程', exact: true }).click();
    await page.waitForURL(
      (url) =>
        url.pathname === requirementPath('main') &&
        url.searchParams.get('resumeLink') === original.id,
    );
    await dialog()
      .getByText(/已回到原团队需求/)
      .waitFor();
    assert.equal(
      (await storedDraft(page, 'collaboration-link:' + connectionId + ':main:draft')).id,
      original.id,
    );
    assert.equal(
      await dialog().getByRole('checkbox').first().isChecked(),
      false,
      'new source remains an explicit selection',
    );
    await dialog().getByRole('checkbox').first().check();
    await preview();
    assert.ok((await dialog().innerText()).includes(fixturePaths.local));
    assert.equal(posts('/api/team/links').length, 0);
    evidence.sourceReturn = { draftId: original.id, requirementId: 'main', connectionId };
    await screenshot('01-source-return');
  });

  await step(1, async () => {
    mainLink = await confirmLink('main');
    assert.equal(mainLink.id, evidence.sourceReturn.draftId);
    let task = await readContract(mainLink.taskId);
    assert.deepEqual(task.sources, ['main']);
    assert.equal(task.teamScopes?.length || 0, 0);
    await preparation(mainLink)
      .getByText(/关联已保存，团队内容需明确采纳/)
      .waitFor();
    assert.equal(
      await preparation(mainLink)
        .getByRole('button', { name: '确认工程与材料，打开本地工作', exact: true })
        .isVisible(),
      false,
    );
    const preparationBox = await preparation(mainLink).boundingBox();
    const mainBox = await page.locator('main.team-main').boundingBox();
    const sideBox = await page.locator('aside.team-context').boundingBox();
    assert.ok(preparationBox && mainBox && sideBox);
    assert.ok(
      preparationBox.width >= mainBox.width * 0.85,
      'preparation uses the main content column',
    );
    assert.ok(
      preparationBox.width > sideBox.width * 1.5,
      'preparation is wider than the side summary',
    );
    assert.equal(await page.locator('aside.team-context [data-team-link]').count(), 0);
    await screenshot('02-before-scope-adoption');
    await page.goto(review.origin + '/app/work/' + mainLink.taskId, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).waitFor();
    await page.getByRole('link', { name: '返回原团队需求', exact: true }).click();
    await openAdoption(mainLink);
    for (const item of acceptance) assert.ok((await dialog().innerText()).includes(item));
    await finishAdoption(mainLink);
    task = await readContract(mainLink.taskId);
    assert.equal(task.teamScopes[0].linkId, mainLink.id);
    assert.deepEqual(
      task.teamScopes[0].acceptance.map((item) => item.text),
      acceptance,
    );
    for (const item of acceptance)
      assert.ok(task.obligations.some((entry) => entry.description === item));
    assert.deepEqual(task.sources, ['main']);
    assert.equal(task.context?.length || 0, 0);
    const workRead = review.origin + '/api/product/work/' + encodeURIComponent(mainLink.taskId);
    const originalOpen = await preparation(mainLink)
      .getByRole('button', { name: '确认工程与材料，打开本地工作', exact: true })
      .elementHandle();
    assert.ok(originalOpen);
    let readHeld = false,
      readReturned = false,
      readCount = 0;
    const readGate = new Promise((resolve) => {
      heldRelease = resolve;
    });
    const holdWorkRead = async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      try {
        readCount += 1;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const detail = await response.json();
        assert.equal(detail.work.id, mainLink.taskId);
        assert.equal(detail.requirement.task.id, mainLink.taskId);
        readHeld = true;
        await readGate;
        await route.fulfill({ response });
      } catch (error) {
        routeFailures.push(clean(error?.stack || error));
      } finally {
        readReturned = true;
      }
    };
    await page.route(workRead, holdWorkRead);
    const mutationsBeforeLeaving = requests.length;
    try {
      await originalOpen.click();
      await until(() => readHeld, 'holding the exact confirmation read before leaving');
      assert.equal(await originalOpen.evaluate((node) => node.disabled), true);
      await page
        .locator('#app-navigation')
        .getByRole('link', { name: '项目', exact: true })
        .click();
      await page.waitForURL((url) => url.pathname === '/app/projects');
      heldRelease();
      heldRelease = null;
      await until(() => readReturned, 'returning the delayed confirmation read');
      await until(
        () => originalOpen.evaluate((node) => !node.disabled),
        'settling the original confirmation action',
      );
      assert.equal(new URL(page.url()).pathname, '/app/projects');
      assert.equal(await page.locator('[data-team-link]').count(), 0);
      assert.equal(readCount, 1);
      assert.equal(requests.length, mutationsBeforeLeaving, 'leaving the confirmation only reads');
      evidence.lateConfirmation = {
        taskId: mainLink.taskId,
        destination: '/app/projects',
        reads: readCount,
        actionSettled: true,
        mutations: 0,
      };
    } finally {
      heldRelease?.();
      heldRelease = null;
      await page.unroute(workRead, holdWorkRead);
      await originalOpen.dispose();
    }
    await go('main');
    await preparation(mainLink)
      .getByRole('button', { name: '确认工程与材料，打开本地工作', exact: true })
      .click();
    await page.waitForURL((url) => url.pathname === '/app/work/' + mainLink.taskId);
    const compactContext = page.getByRole('region', { name: '团队需求与本机工程', exact: true });
    await compactContext.waitFor();
    assert.equal(
      await compactContext.evaluate((node) => node.open),
      false,
      'adopted team context is compact by default',
    );
    await compactContext.locator(':scope > summary').click();
    assert.equal(
      await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).count(),
      0,
    );
    assert.equal(
      new URL(
        await page.getByRole('link', { name: '返回原团队需求', exact: true }).getAttribute('href'),
        review.origin,
      ).pathname,
      requirementPath('main'),
    );
    assert.deepEqual(forbiddenExecution, []);
    evidence.main = {
      linkId: mainLink.id,
      taskId: mainLink.taskId,
      adoptedRevision: task.teamScopes[0].contentRevision,
    };
  });

  await step(2, async () => {
    await editor('lost');
    await preview();
    const before = posts('/api/team/links').length;
    const drop = async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort('failed');
    };
    await page.route('**/api/team/links', drop);
    await dialog().getByRole('button', { name: '确认接入并继续', exact: true }).click();
    await dialog().getByRole('heading', { name: '本地接入等待确认', exact: true }).waitFor();
    await page.unroute('**/api/team/links', drop);
    const original = await storedDraft(page, 'collaboration-link:' + connectionId + ':lost');
    assert.ok(original?.input.id);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '核对接入结果', exact: true }).click();
    const record = await savedLink('lost');
    await page.waitForURL((url) => url.searchParams.get('localLink') === record.id);
    assert.equal(record.id, original.input.id);
    assert.equal(record.taskId, original.input.taskId);
    assert.equal(posts('/api/team/links').length - before, 1);
    assert.equal(
      (await listTeamLinks(fixturePaths.local)).records.filter(
        (item) => item.requirementId === 'lost',
      ).length,
      1,
    );
    evidence.lostLink = { id: record.id, taskId: record.taskId, writes: 1 };
  });

  await step(3, async () => {
    await editor('concurrent');
    await preview();
    const first = page;
    const second = await openPage(context, requirementPath('concurrent'));
    page = second;
    await page.getByRole('button', { name: '接入本地工作', exact: true }).click();
    await preview();
    const before = posts('/api/team/links').length;
    let held = false;
    const gate = new Promise((resolve) => {
      heldRelease = resolve;
    });
    const hold = async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      held = true;
      await gate;
      await route.abort('failed');
    };
    await first.route('**/api/team/links', hold);
    await first
      .getByRole('dialog')
      .getByRole('button', { name: '确认接入并继续', exact: true })
      .click();
    await until(() => held, 'retaining the original sent association');
    const original = await storedDraft(first, 'collaboration-link:' + connectionId + ':concurrent');
    assert.equal(await first.getByRole('dialog').getByRole('checkbox').first().isDisabled(), true);
    assert.equal(
      await first
        .getByRole('dialog')
        .getByRole('combobox', { name: '接入方式', exact: true })
        .isDisabled(),
      true,
    );
    await dialog().getByRole('button', { name: '确认接入并继续', exact: true }).click();
    await dialog()
      .getByText(/已有待核对的接入请求/)
      .waitFor();
    assert.deepEqual(
      await storedDraft(second, 'collaboration-link:' + connectionId + ':concurrent'),
      original,
    );
    assert.equal(posts('/api/team/links').length - before, 1);
    heldRelease();
    heldRelease = null;
    await first
      .getByRole('dialog')
      .getByRole('heading', { name: '本地接入等待确认', exact: true })
      .waitFor();
    await first.unroute('**/api/team/links', hold);
    await dialog().getByRole('button', { name: '核对接入结果', exact: true }).click();
    const record = await savedLink('concurrent');
    await page.waitForURL((url) => url.searchParams.get('localLink') === record.id);
    assert.equal(record.id, original.input.id);
    assert.equal(
      (await listTeamLinks(fixturePaths.local)).records.filter(
        (item) => item.requirementId === 'concurrent',
      ).length,
      1,
    );
    evidence.concurrent = { linkId: record.id, taskId: record.taskId, writes: 1 };
    await first.close();
  });

  await step(4, async () => {
    const composerDraft = '这份人工补充在资料恢复后必须原样保留。';
    await page.goto(review.origin + '/app/work/' + mainLink.taskId, { waitUntil: 'networkidle' });
    await page.getByRole('textbox', { name: '本次工作要求', exact: true }).fill(composerDraft);
    assert.equal(
      (await storedDraft(page, 'continue:' + mainLink.taskId + ':input')).text,
      composerDraft,
    );
    await go('main');
    await preparation(mainLink)
      .getByRole('button', { name: '选择资料用于这项工作', exact: true })
      .click();
    await dialog()
      .getByRole('combobox', { name: '资料所在空间', exact: true })
      .selectOption(connectionId);
    await dialog().getByRole('button', { name: '读取所选空间资料', exact: true }).click();
    await dialog().getByRole('heading', { name: '团队需求固定资料', exact: true }).waitFor();
    await dialog().getByRole('button', { name: '查看资源', exact: true }).click();
    await dialog().getByRole('button', { name: '带入工作', exact: true }).click();
    await dialog()
      .getByText('带入当前工作：' + titles.main, { exact: true })
      .waitFor();
    assert.equal(
      await dialog().getByRole('combobox', { name: '选择本地工作', exact: true }).count(),
      0,
    );
    assert.equal(
      await dialog().getByRole('button', { name: '用这份资料新建需求', exact: true }).count(),
      0,
    );
    assert.equal(
      await dialog().getByRole('button', { name: '预览作为工程定义应用', exact: true }).count(),
      0,
    );
    const capture = posts('/api/product/materials/resources/reads').at(-1);
    assert.equal(capture.body.taskId, mainLink.taskId);
    assert.equal(capture.body.connectionId, connectionId);
    await dialog().getByRole('button', { name: '预览带入工作', exact: true }).click();
    await until(
      () => dialog().getByRole('button', { name: '确认带入工作', exact: true }).isEnabled(),
      'enabling explicit material adoption',
    );
    const decisionPath = '/api/product/materials/' + capture.body.id + '/decisions';
    const before = posts(decisionPath).length;
    const drop = async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort('failed');
    };
    await page.route('**' + decisionPath, drop);
    await dialog().getByRole('button', { name: '确认带入工作', exact: true }).click();
    await dialog().getByRole('button', { name: '核对上次决策', exact: true }).waitFor();
    await page.unroute('**' + decisionPath, drop);
    const request = posts(decisionPath).at(-1).body;
    const startIntent = {
      id: randomUUID(),
      task: mainLink.taskId,
      instruction: '这是先前保留的开始意图，资料核对不能自动执行。',
      state: 'pending',
    };
    await page.evaluate(
      ({ taskId, intent }) => {
        const suffix = 'material-decision:' + taskId;
        const pendingKey = Object.keys(localStorage).find((key) => key.endsWith(suffix));
        if (!pendingKey) throw new Error('Expected the exact retained material decision');
        const prefix = pendingKey.slice(0, -suffix.length);
        localStorage.setItem(prefix + 'start-delivery:' + taskId, JSON.stringify(intent));
      },
      { taskId: mainLink.taskId, intent: startIntent },
    );
    await page.keyboard.press('Escape');
    await page.goto(review.origin + '/app/work/' + mainLink.taskId, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: '本次工作要求', exact: true }).count(), 0);
    const documentMarker = randomUUID();
    await page.evaluate((marker) => {
      window.__materialRecoveryDocument = marker;
    }, documentMarker);
    await preparation(mainLink).getByText('补充资料与核对已保存版本', { exact: true }).click();
    const savedUrl = 'https://github.com/example/project/issues/123';
    await preparation(mainLink)
      .getByRole('textbox', { name: '公开 issue 地址', exact: true })
      .fill(savedUrl);
    await preparation(mainLink).getByRole('button', { name: '核对上次决策', exact: true }).click();
    await page
      .getByRole('heading', { name: '先核对团队需求与本机工程', exact: true })
      .waitFor({ state: 'hidden' });
    await page.getByRole('textbox', { name: '本次工作要求', exact: true }).waitFor();
    assert.equal(
      await page.getByRole('textbox', { name: '本次工作要求', exact: true }).inputValue(),
      composerDraft,
    );
    await until(
      () => page.getByRole('button', { name: '准备开始', exact: true }).isEnabled(),
      'exposing the explicit start after material recovery',
    );
    assert.equal(await page.evaluate(() => window.__materialRecoveryDocument), documentMarker);
    assert.deepEqual(
      await storedDraft(page, 'start-delivery:' + mainLink.taskId),
      startIntent,
      'a material receipt does not claim the earlier start intent',
    );
    assert.equal(await storedDraft(page, 'material-decision:' + mainLink.taskId), null);
    await preparation(mainLink).getByText('补充资料与核对已保存版本', { exact: true }).click();
    assert.equal(
      await preparation(mainLink)
        .getByRole('textbox', { name: '公开 issue 地址', exact: true })
        .inputValue(),
      savedUrl,
    );
    assert.equal(posts(decisionPath).length - before, 1);
    const receipt = await page.evaluate(async (id) => {
      const access = sessionStorage.getItem('clinx-review-token');
      const response = await fetch('/api/product/materials/decisions/' + id, {
        headers: { Authorization: 'Bearer ' + access },
      });
      if (!response.ok) throw new Error('Exact receipt read failed: ' + response.status);
      return response.json();
    }, request.id);
    assert.equal(receipt.state, 'saved');
    assert.equal(receipt.receipt.input.taskId, mainLink.taskId);
    assert.equal(receipt.receipt.input.snapshotId, capture.body.id);
    assert.equal(receipt.receipt.state, 'adopted');
    const task = await readContract(mainLink.taskId);
    assert.ok(task.context.some((item) => item.path === receipt.receipt.materialPath));
    assert.equal(task.teamScopes[0].linkId, mainLink.id);
    assert.equal(task.id, mainLink.taskId);
    assert.deepEqual(forbiddenExecution, []);
    evidence.material = {
      snapshotId: capture.body.id,
      decisionId: request.id,
      taskId: mainLink.taskId,
      materialPath: receipt.receipt.materialPath,
      writes: 1,
      recoveredWithoutReload: true,
      preservedStartIntentId: startIntent.id,
    };
    await go('main');
    await preparation(mainLink)
      .getByRole('button', { name: '重新核对工程与资料', exact: true })
      .click();
    await until(
      async () => (await preparation(mainLink).innerText()).includes('团队需求固定资料'),
      'showing adopted material in the original requirement',
    );
    const material = preparation(mainLink).locator(
      '[data-adopted-material="' + capture.body.id + '"]',
    );
    await material.getByText('团队需求固定资料', { exact: true }).waitFor();
    assert.ok((await material.innerText()).includes('团队资料'));
    assert.ok((await material.innerText()).includes('第 1 版'));
    assert.equal(
      (await preparation(mainLink).innerText()).includes('.clinx/product-materials/content/'),
      false,
    );
    await material.getByRole('button', { name: '查看资料原文', exact: true }).click();
    await dialog().getByRole('heading', { name: '这项工作采用的固定版本', exact: true }).waitFor();
    await dialog().locator('.resource-reading .reader-prose').waitFor({ state: 'visible' });
    assert.equal(
      await dialog().locator('.resource-reading .reader-prose').innerText(),
      'Synthetic team source v1: retain the original requirement identity and exact local task.',
    );
    await page.keyboard.press('Escape');
  });

  await step(5, async () => {
    const before = sha(
      await readFile(join(fixturePaths.local, 'clinx/tasks', mainLink.taskId, 'contract.json')),
    );
    const current = (await getTeamRequirement(fixturePaths.team, member.credential, 'main'))
      .requirement;
    await reviseTeamRequirement(fixturePaths.team, member.credential, 'main', {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      reason: '合成团队更新范围与验收，供本机明确核对。',
      content: {
        title: current.title,
        outcome: current.outcome + '\n团队新增的明确范围。',
        acceptance: [...current.acceptance, '新增标准必须明确采纳后才生效。'],
      },
    });
    await go('main');
    await preparation(mainLink)
      .getByText(/团队已更新至 v2/)
      .waitFor();
    assert.equal(
      sha(
        await readFile(join(fixturePaths.local, 'clinx/tasks', mainLink.taskId, 'contract.json')),
      ),
      before,
    );
    await openAdoption(mainLink);
    await dialog().getByText('新增标准必须明确采纳后才生效。', { exact: true }).waitFor();
    await dialog()
      .locator('.dialog-footer')
      .getByRole('button', { name: '关闭', exact: true })
      .click();
    assert.equal(
      sha(
        await readFile(join(fixturePaths.local, 'clinx/tasks', mainLink.taskId, 'contract.json')),
      ),
      before,
    );
    assert.equal((await readContract(mainLink.taskId)).teamScopes[0].contentRevision, 1);
    assert.deepEqual(forbiddenExecution, []);
  });

  await step(6, async () => {
    await editor('storage');
    await preview();
    const before = posts('/api/team/links').length;
    await rejectStorage(page, 'collaboration-link:' + connectionId + ':storage');
    await dialog().getByRole('button', { name: '确认接入并继续', exact: true }).click();
    await dialog()
      .getByText(/无法保留接入状态，本次尚未发送/)
      .waitFor();
    assert.equal(posts('/api/team/links').length, before);
    assert.equal(await dialog().getByRole('checkbox').first().isChecked(), true);
    await restoreStorage(page);
    await preview();
    storageLink = await confirmLink('storage');
    await openAdoption(storageLink);
    const path = '/tasks/' + storageLink.taskId + '/api/team/scope';
    const scopeBefore = posts(path).length;
    await rejectStorage(page, 'team-scope:' + storageLink.taskId + ':' + storageLink.id);
    await dialog().getByRole('button', { name: '确认采纳到本地', exact: true }).click();
    await dialog()
      .getByText(/本次尚未发送，输入与预览仍保留/)
      .waitFor();
    assert.equal(posts(path).length, scopeBefore);
    assert.equal((await readContract(storageLink.taskId)).teamScopes?.length || 0, 0);
    await restoreStorage(page);
    await finishAdoption(storageLink);
    assert.equal(posts(path).length - scopeBefore, 1);
    assert.equal((await readContract(storageLink.taskId)).teamScopes[0].linkId, storageLink.id);
  });

  await step(7, async () => {
    const scopePath = '/tasks/' + storageLink.taskId + '/api/team/scope';
    const unavailable = (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Synthetic exact adoption read unavailable' }),
          })
        : route.continue();
    await page.route('**' + scopePath + '**', unavailable);
    await page.goto(review.origin + '/app/work/' + storageLink.taskId, {
      waitUntil: 'networkidle',
    });
    await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).waitFor();
    await page.getByRole('region', { name: '成果工作区', exact: true }).waitFor();
    assert.deepEqual(forbiddenExecution, []);
    await page.unroute('**' + scopePath + '**', unavailable);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('region', { name: '团队需求与本机工程', exact: true }).waitFor();
    assert.equal(
      await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).count(),
      0,
    );
    const oldTask = {
      version: 1,
      id: 'existing-local',
      title: '成员原有本地工作',
      outcome: '保留这项工作原有目标。',
      mode: 'design',
      scope: ['原有范围保持不变。'],
      sources: ['main'],
    };
    await json(join(fixturePaths.local, 'clinx/tasks/existing-local/contract.json'), oldTask);
    const original = sha(
      await readFile(join(fixturePaths.local, 'clinx/tasks/existing-local/contract.json')),
    );
    await editor('existing', false);
    await dialog()
      .getByRole('combobox', { name: '接入方式', exact: true })
      .selectOption('existing');
    await dialog()
      .getByRole('combobox', { name: '已有工作', exact: true })
      .selectOption('existing-local');
    await preview();
    const record = await confirmLink('existing');
    assert.equal(record.taskId, 'existing-local');
    assert.equal(
      sha(await readFile(join(fixturePaths.local, 'clinx/tasks/existing-local/contract.json'))),
      original,
    );
    await page.goto(review.origin + '/app/work/existing-local', { waitUntil: 'networkidle' });
    await page.getByRole('region', { name: '任务对话', exact: true }).waitFor();
    assert.equal(
      await page.getByRole('heading', { name: '先核对团队需求与本机工程', exact: true }).count(),
      0,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await go('main');
    await preparation(mainLink).getByRole('heading', { name: '开始前核对', exact: true }).waitFor();
    await until(
      async () => (await preparation(mainLink).innerText()).includes('成员本机工程'),
      'loading the narrow source view',
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
    await screenshot('03-narrow-team-preparation');
  });

  await step(8, async () => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const taskId = 'ordinary-material-work';
    const includedWhy = '用于确认本次输入含义的说明。';
    const excludedWhy = '已经明确排除的资料不可冒充采用。';
    await put(join(fixturePaths.local, 'src/excluded.txt'), 'Excluded synthetic material.\n');
    await json(join(fixturePaths.local, 'clinx/tasks', taskId, 'contract.json'), {
      version: 1,
      id: taskId,
      title: '普通本机工作资料',
      outcome: '采用固定资料并保留人工说明。',
      scope: ['采用指定的固定资料供这项工作参考。'],
      mode: 'design',
      sources: ['main'],
      context: [
        {
          source: 'main',
          path: 'src/input.txt',
          why: includedWhy,
          role: 'reference',
          use: 'include',
        },
        {
          source: 'main',
          path: 'src/excluded.txt',
          why: excludedWhy,
          role: 'reference',
          use: 'exclude',
        },
      ],
    });
    const materialTitle = '普通工作固定本机资料';
    const originalText = 'Synthetic local v1: this is the exact adopted document.';
    await createProductResource(fixturePaths.local, {
      requestId: randomUUID(),
      resource: { type: 'knowledge', name: materialTitle, content: originalText },
    });
    const resource = (await readMaterialResourceCatalog(fixturePaths.local, null)).resources.find(
      (item) => item.name === materialTitle,
    );
    assert.ok(resource);
    await page.goto(review.origin + '/app/resources/' + resource.id, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '带入工作', exact: true }).click();
    const picker = dialog().getByRole('combobox', { name: '选择本地工作', exact: true });
    await until(
      () => picker.locator('option[value="' + taskId + '"]').count(),
      'loading the real ordinary work in the material picker',
    );
    await picker.selectOption(taskId);
    await dialog().getByRole('button', { name: '预览带入工作', exact: true }).click();
    await until(
      () => dialog().getByRole('button', { name: '确认带入工作', exact: true }).isEnabled(),
      'preparing the ordinary material decision',
    );
    await dialog().getByRole('button', { name: '确认带入工作', exact: true }).click();
    await dialog().getByRole('link', { name: '打开这项工作', exact: true }).waitFor();
    const contract = await readContract(taskId);
    const selected = contract.context.find((item) => !item.source && item.use === 'include');
    assert.ok(selected?.path);
    const snapshotId = selected.path.split('/').at(-1).replace(/\.md$/, '');
    await updateProductResource(fixturePaths.local, resource.id, {
      requestId: randomUUID(),
      expectedRevision: resource.revision,
      changes: { content: 'Synthetic local v2 must not replace the adopted original.' },
    });
    await dialog().getByRole('link', { name: '打开这项工作', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/app/work/' + taskId);
    await page.getByRole('button', { name: '目标与材料', exact: true }).click();
    const references = page.getByRole('region', { name: '本次采用的资料', exact: true });
    const selectedMaterial = references.locator('[data-adopted-material="' + snapshotId + '"]');
    await selectedMaterial.getByText(materialTitle, { exact: true }).waitFor();
    assert.ok((await selectedMaterial.innerText()).includes('本机资料'));
    assert.ok((await selectedMaterial.innerText()).includes('第 1 版'));
    assert.ok((await references.innerText()).includes(includedWhy));
    assert.equal((await references.innerText()).includes(excludedWhy), false);
    assert.equal((await references.innerText()).includes('src/excluded.txt'), false);
    assert.equal(
      (await references.innerText()).includes('.clinx/product-materials/content/'),
      false,
    );
    await selectedMaterial.getByRole('button', { name: '查看资料原文', exact: true }).click();
    await dialog().locator('.resource-reading .reader-prose').waitFor({ state: 'visible' });
    assert.equal(
      await dialog().locator('.resource-reading .reader-prose').innerText(),
      originalText,
    );
    await page.keyboard.press('Escape');
    const history = page.locator('section.panel.stack').filter({
      has: page.getByRole('heading', { name: '业务来源与版本', exact: true }),
    });
    await history.getByText('本机资源', { exact: true }).waitFor();
    assert.equal(await history.getByText('团队资源', { exact: true }).count(), 0);
    assert.equal(
      (await readContract(taskId)).context.find((item) => !item.source).path,
      selected.path,
    );
    assert.deepEqual(forbiddenExecution, []);
    evidence.ordinaryMaterial = {
      taskId,
      snapshotId,
      resourceId: resource.id,
      adoptedRevision: 1,
      liveResourceRevision: 2,
      excludedNotDisplayed: true,
    };
    await screenshot('04-ordinary-fixed-material');
  });

  await step(9, async () => {
    await editor('scope-resume');
    await preview();
    const record = await confirmLink('scope-resume');
    await openAdoption(record);
    const endpoint = '/tasks/' + record.taskId + '/api/team/scope';
    const before = posts(endpoint).length;
    const first = page;
    let second;
    let originalHeld = false;
    let recoveryHeld = false;
    let releaseOriginal, releaseRecovery;
    const originalGate = new Promise((resolve) => {
      releaseOriginal = resolve;
    });
    const recoveryGate = new Promise((resolve) => {
      releaseRecovery = resolve;
    });
    heldRelease = () => {
      releaseOriginal();
      releaseRecovery();
    };
    const refusal = {
      error: {
        code: 'scope_conflict',
        message: 'Synthetic preparation failed before this attempt was recorded.',
      },
      notRecorded: true,
    };
    const holdOriginal = async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      originalHeld = true;
      await originalGate;
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify(refusal),
      });
    };
    const holdRecovery = async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      recoveryHeld = true;
      await recoveryGate;
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify(refusal),
      });
    };
    try {
      await first.route(review.origin + endpoint, holdOriginal);
      await dialog().getByRole('button', { name: '确认采纳到本地', exact: true }).click();
      await until(() => originalHeld, 'holding the original scope request before the backend');
      const pendingKey = 'team-scope:' + record.taskId + ':' + record.id;
      const pending = await storedDraft(first, pendingKey);
      assert.ok(pending?.input.id && pending.expectedPreviewDigest);
      assert.deepEqual(pending, {
        input: pending.input,
        expectedPreviewDigest: pending.expectedPreviewDigest,
      });
      assert.equal((await readContract(record.taskId)).teamScopes?.length || 0, 0);
      second = await openPage(context, requirementPath('scope-resume'));
      page = second;
      const exactRead = review.origin + endpoint + '/' + pending.input.id;
      const unknownRead = async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const absent = await response.json();
        assert.equal(absent.id, pending.input.id);
        assert.equal(absent.state, 'absent');
        await route.fulfill({ response, json: { ...absent, state: 'unknown', canAbandon: false } });
      };
      await second.route(exactRead, unknownRead);
      await preparation(record)
        .getByRole('button', { name: '核对并采纳需求', exact: true })
        .click();
      await dialog()
        .getByText('这次采纳的结果仍待确认，请核对原操作后再继续。', { exact: true })
        .waitFor();
      assert.equal(
        await dialog().getByRole('button', { name: '恢复这次采纳', exact: true }).isVisible(),
        false,
      );
      assert.equal(posts(endpoint).length - before, 1);
      assert.deepEqual(await storedDraft(second, pendingKey), pending);
      await second.unroute(exactRead, unknownRead);
      await dialog().getByRole('button', { name: '核对这次采纳', exact: true }).click();
      await dialog().getByRole('button', { name: '恢复这次采纳', exact: true }).waitFor();

      await second.route(review.origin + endpoint, holdRecovery);
      await dialog().getByRole('button', { name: '恢复这次采纳', exact: true }).click();
      await until(() => recoveryHeld, 'holding the explicit recovery after its durable marker');
      const retained = { ...pending, recoveryStarted: true };
      assert.deepEqual(await storedDraft(second, pendingKey), retained);
      assert.deepEqual(
        posts(endpoint)
          .slice(before)
          .map((attempt) => attempt.body),
        [pending, pending],
      );
      releaseOriginal();
      await first
        .getByRole('dialog')
        .getByText('请先核对这次保存的结果，输入和版本信息已保留。', { exact: true })
        .waitFor();
      assert.deepEqual(
        await storedDraft(first, pendingKey),
        retained,
        'a late refusal of the first attempt cannot clear another page recovery',
      );
      assert.deepEqual(await storedDraft(second, pendingKey), retained);
      assert.equal(posts(endpoint).length - before, 2);
      assert.equal((await readContract(record.taskId)).teamScopes?.length || 0, 0);

      releaseRecovery();
      await dialog()
        .getByText('恢复结果仍需核对，原请求与输入已保留。当前没有创建另一条采纳。', {
          exact: true,
        })
        .waitFor();
      assert.deepEqual(await storedDraft(second, pendingKey), retained);
      assert.equal(
        await dialog().getByRole('button', { name: '恢复这次采纳', exact: true }).isVisible(),
        false,
      );
      assert.equal(posts(endpoint).length - before, 2);
      await second.unroute(review.origin + endpoint, holdRecovery);
      await dialog().getByRole('button', { name: '核对这次采纳', exact: true }).click();
      await dialog().getByRole('button', { name: '恢复这次采纳', exact: true }).waitFor();
      assert.equal(posts(endpoint).length - before, 2, 'reading absent never submits by itself');
      await dialog().getByRole('button', { name: '恢复这次采纳', exact: true }).click();
      await dialog().getByText('团队需求已写入当前本地开发约定。', { exact: true }).waitFor();
      const attempts = posts(endpoint).slice(before);
      assert.equal(attempts.length, 3);
      for (const attempt of attempts) {
        assert.deepEqual(attempt.body, pending, 'every attempt keeps the original wire identity');
        assert.equal(Object.hasOwn(attempt.body, 'recoveryStarted'), false);
      }
      assert.equal(await storedDraft(second, pendingKey), null);
      const task = await readContract(record.taskId);
      assert.equal(task.teamScopes.length, 1);
      assert.equal(task.teamScopes[0].linkId, record.id);
      await dialog().getByRole('button', { name: '返回工程与材料核对', exact: true }).click();
      await preparation(record)
        .getByRole('button', { name: '确认工程与材料，打开本地工作', exact: true })
        .waitFor();
      assert.deepEqual(forbiddenExecution, []);
      evidence.scopeRecovery = {
        taskId: record.taskId,
        linkId: record.id,
        operationId: pending.input.id,
        attempts: 3,
        syntheticNotRecordedBeforeBackend: 2,
        delayedOriginalProtectedAcrossPages: true,
        recoveryMarkerPreserved: true,
        savedScopeCount: 1,
        unknownReadSimulated: true,
      };
    } finally {
      heldRelease?.();
      heldRelease = null;
      await first.unroute(review.origin + endpoint, holdOriginal);
      if (second) await second.unroute(review.origin + endpoint, holdRecovery);
    }
    await first.close();
  });

  await step(10, async () => {
    await go('responsibility');
    const remote = '/api/team/requirements/responsibility';
    const side = page.locator('aside.team-context');
    await side.getByRole('heading', { name: '等待团队成员接手', exact: true }).waitFor();
    await side.getByText(/接入本地只关联你的工程与工作，不会改变这项需求的负责人/).waitFor();
    const before = requests.length;
    await checkTeamDestination(
      side.getByRole('link', { name: '去团队接手', exact: true }),
      'responsibility',
    );
    assert.equal(
      requests.length,
      before,
      'opening responsibility does not claim local or team work',
    );
    const owner = await addTeamMember(fixturePaths.team, {
      id: 'other-delivery-owner',
      name: '合成原负责人',
      role: 'contributor',
    });
    secrets.add(owner.credential);
    let current = (await teamApi(remote)).requirement;
    await teamApi(
      remote + '/responsibility',
      {
        method: 'POST',
        body: {
          requestId: randomUUID(),
          expectedRevision: current.revision,
          responsibility: { action: 'claim', reason: '合成成员明确接手。' },
        },
      },
      owner,
    );
    await go('responsibility');
    await side.getByRole('heading', { name: owner.member.name, exact: true }).waitFor();
    await checkTeamDestination(
      side.getByRole('link', { name: '查看需求负责人', exact: true }),
      'responsibility',
    );
    current = (await teamApi(remote)).requirement;
    await teamApi(
      remote + '/responsibility',
      {
        method: 'POST',
        body: {
          requestId: randomUUID(),
          expectedRevision: current.revision,
          responsibility: {
            action: 'offer',
            toMemberId: member.member.id,
            reason: '交给当前连接成员明确接受。',
          },
        },
      },
      owner,
    );
    await go('responsibility');
    await side.getByText(/等待 合成项目维护者 接手/).waitFor();
    await checkTeamDestination(
      side.getByRole('link', { name: '查看并接受交接', exact: true }),
      'responsibility',
    );
    assert.deepEqual(forbiddenExecution, []);
    assert.equal(posts(remote + '/responsibility').length, 0);
    evidence.responsibilityDestinations = {
      requirementId: 'responsibility',
      ownerId: owner.member.id,
      offeredTo: member.member.id,
      localClaimWrites: 0,
    };
  });

  await step(11, async () => {
    const id = 'feedback-links';
    const remote = '/api/team/requirements/' + id;
    const original = await addSyntheticCandidate(
      id,
      'local-original-result',
      '原成果：等待团队核对。',
    );
    let current = (await teamApi(remote)).requirement;
    const feedbackText = '需要补齐原成果中的恢复说明，必须保留对应版本。';
    await teamApi(remote + '/feedback', {
      method: 'POST',
      body: {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        feedback: {
          requirementRevision: current.contentRevision,
          candidate: original,
          text: feedbackText,
        },
      },
    });
    const events = await teamApi(remote + '/events?kind=feedback&order=desc&limit=50');
    const event = events.items.find((item) => item.data.text === feedbackText);
    assert.ok(event);
    const originalEvent = await teamApi(remote + '/events/' + event.id);
    const repair = await addSyntheticCandidate(
      id,
      'local-repair-result',
      '修复成果：已补齐恢复说明。',
    );
    current = (await teamApi(remote)).requirement;
    const handlingText = '这条反馈已对应第二版修复成果。';
    await teamApi(remote + '/feedback-handling', {
      method: 'POST',
      body: {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        handling: {
          feedback: { id: event.id, digest: originalEvent.digest },
          state: 'addressed',
          summary: handlingText,
          candidate: repair,
        },
      },
    });
    const latest = await addSyntheticCandidate(
      id,
      'local-later-result',
      '另一个较新成果，不替代反馈选择。',
    );
    await page.goto(review.origin + requirementPath(id) + '?tab=feedback', {
      waitUntil: 'networkidle',
    });
    const card = page
      .locator('article')
      .filter({ has: page.getByText(feedbackText, { exact: true }) });
    await card.getByText(handlingText, { exact: true }).waitFor();
    await checkTeamDestination(
      card.getByRole('link', { name: '查看反馈对应成果', exact: true }),
      id,
      original,
    );
    await checkTeamDestination(
      card.getByRole('link', { name: '查看修复成果', exact: true }),
      id,
      repair,
    );
    assert.notEqual(original.id, latest.id);
    assert.notEqual(repair.id, latest.id);
    assert.deepEqual(forbiddenExecution, []);
    evidence.feedbackDestinations = { requirementId: id, original, repair, latest };
    await screenshot('05-team-feedback-exact-results');
  });
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(routeFailures, []);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(forbiddenExecution, []);
} catch (error) {
  failure = error;
} finally {
  heldRelease?.();
  for (const [index, context] of contexts.entries())
    await cleanup('browser-context-' + index, () => context.close());
  await cleanup('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  await Promise.all(responseReads);
  const localClosed = await cleanup(
    'local-server',
    async () => {
      if (review) await review.stop();
    },
    true,
  );
  const teamClosed = await cleanup(
    'team-server',
    async () => {
      if (team) await team.close();
    },
    true,
  );
  if (localClosed && fixturePaths.local)
    await cleanup('local-directory', () =>
      rm(fixturePaths.local, { recursive: true, force: true }),
    );
  if (teamClosed && fixturePaths.team)
    await cleanup('team-directory', () => rm(fixturePaths.team, { recursive: true, force: true }));
  if (localClosed && teamClosed && fixturePaths.credentials)
    await cleanup('credentials-directory', () =>
      rm(fixturePaths.credentials, { recursive: true, force: true }),
    );
  const passed =
    !failure &&
    steps.length === plannedSteps.length &&
    steps.every((item) => item.passed) &&
    cleanupResults.every((item) => item.passed) &&
    !pageErrors.length &&
    !routeFailures.length &&
    !externalRequests.length &&
    !forbiddenExecution.length;
  try {
    await writeFile(
      join(artifacts, 'report.json'),
      clean(
        JSON.stringify(
          {
            passed,
            plannedSteps,
            steps,
            fixturePaths,
            cleanupResults,
            requests,
            responses,
            pageErrors,
            routeFailures,
            externalRequests,
            forbiddenExecution,
            evidence,
            failure: failure ? clean(failure.stack || failure) : null,
            realModelsStarted: false,
            completedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
      ) + '\n',
      { mode: 0o600 },
    );
  } catch (error) {
    failure ||= error;
  }
  if (!passed || failure) process.exitCode = 1;
}
if (failure) console.error(clean(failure.stack || failure));
console.log('REPORT ' + join(artifacts, 'report.json'));
