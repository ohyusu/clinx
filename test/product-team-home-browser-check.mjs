// Real isolated team home journeys over the installed production package.
// Synthetic members and records only; no local host or model is started.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startTeamServer } from '../dist/team-server.js';
import { initTeamStore, addTeamMember } from '../dist/team-store.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-team-home-browser');
await mkdir(artifacts, { recursive: true });

const plannedSteps = [
  'an empty workspace gives each real role an allowed project action and working search next step',
  'a new contributor sees the real team introduction, project and role entry points',
  'a home-created unclaimed requirement remains findable at home and in the created filter',
  'a maintainer sees another owners pending result alongside own and self-created work',
  'the latest accepted delivery clears the review queue while preserving older pending history and item counts',
  'viewers and reviewers see their actual role guidance without creation controls',
  'one failed work query preserves other views and an explicit retry restores the missing work',
  'the 390px home keeps guidance and actions within the viewport and the new-goal action works',
];
const steps = [],
  contexts = [],
  requests = [],
  responses = [],
  fixtureRequests = [];
const pageErrors = [],
  routeFailures = [],
  externalRequests = [],
  forbiddenExecution = [];
const simulatedQueryFailures = [],
  cleanupResults = [],
  cleanupFailures = [];
const secrets = new Set();
const evidence = {},
  fixturePaths = {};
let browser, teamServer, page, adminPage, contributorPage, reviewerPage, viewerPage;
let admin, contributor, worker, reviewer, viewer, project, createdId;
let journeyFailure,
  boundaryFailure,
  failCreatedQuery = false;
const teamName = '首页旅程合成团队';
const teamDescription = '负责把业务需求整理为可审阅的交付。先了解项目，再发起需求或接手已有工作。';
const projectName = '成员第一站项目';
const projectDescription = '用可确认的成果改进客户查询体验。';
const createdTitle = '我发起但还没有认领的需求';
const createdOutcome = '让第一次加入团队的成员能找回自己刚提交的需求，并明确下一步。';
const ids = {
  pending: 'home-other-owner-pending',
  mine: 'home-admin-owned',
  adminCreated: 'home-admin-created',
  overall: 'home-overall-accepted',
  items: 'home-items-accepted',
};

const clean = (value) => {
  let text = String(value ?? '');
  for (const secret of secrets)
    if (secret) text = text.split(secret).join('[synthetic credential omitted]');
  return text;
};
const pathOf = (target) => {
  if (!target || target.isClosed()) return null;
  try {
    return new URL(target.url()).pathname;
  } catch {
    return null;
  }
};
const requestInfo = (request, label) => {
  const url = new URL(request.url());
  return {
    page: label,
    method: request.method(),
    path: url.pathname,
    ...(url.pathname === '/api/team/work' ? { view: url.searchParams.get('view') || 'all' } : {}),
  };
};
const selection = (candidate) => ({ id: candidate.id, digest: candidate.digest });
function homeCard(target, id) {
  return target.locator('.home-work-row[data-work-id="' + id + '"]');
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
    cleanupFailures.push(error);
    cleanupResults.push({ name, passed: false, error: clean(error?.message || error) });
    return false;
  }
}
async function api(path, member = admin, options = {}) {
  assert.ok(teamServer && /^\/api\/(?:team|product)\//.test(path));
  const method = options.method || 'GET';
  const url = new URL(path, teamServer.origin);
  const started = Date.now();
  const observed = {
    member: member.member.id,
    method,
    path: url.pathname,
    ...(url.pathname === '/api/team/work' ? { view: url.searchParams.get('view') || 'all' } : {}),
  };
  fixtureRequests.push(observed);
  try {
    const response = await fetch(teamServer.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + member.credential,
        Origin: teamServer.origin,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(5000),
    });
    observed.status = response.status;
    const value = await response.json();
    assert.equal(response.status, options.status || 200, clean(JSON.stringify(value)));
    return value;
  } catch (error) {
    observed.error = clean(error?.name || 'Error');
    throw error;
  } finally {
    observed.elapsedMs = Date.now() - started;
  }
}
async function head(id) {
  return (await api('/api/team/requirements/' + id)).requirement;
}
async function workRows(member, view) {
  return (await api('/api/team/work?view=' + view + '&limit=50', member)).items;
}
async function createRequirement(id, title, member, acceptance = []) {
  await api('/api/team/requirements', member, {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      requirement: { id, title, outcome: '合成旅程：' + title, acceptance },
    },
  });
  return head(id);
}
async function claim(id, member) {
  const current = await head(id);
  await api('/api/team/requirements/' + id + '/responsibility', member, {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      responsibility: { action: 'claim', reason: '合成成员明确接手，仅用于隔离首页旅程。' },
    },
  });
}
async function addCandidate(id, member, candidateId = 'result-' + id) {
  const current = await head(id);
  await api('/api/team/requirements/' + id + '/candidates', member, {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      candidate: {
        id: candidateId,
        requirementRevision: current.contentRevision,
        sourceRevision: 'synthetic-source-' + candidateId,
        artifactRevision: 'synthetic-artifact-' + candidateId,
        url: 'https://example.test/synthetic-deliveries/' + candidateId,
        summary: '用于首页状态与导航验证的合成成果：' + candidateId,
      },
    },
  });
  const saved = await api('/api/team/requirements/' + id + '/candidates/' + candidateId);
  assert.equal(saved.event.kind, 'candidate');
  assert.equal(saved.event.data.id, candidateId);
  return saved.event.data;
}
async function accept(id, candidate, acceptanceId) {
  const current = await head(id);
  await api('/api/team/requirements/' + id + '/decisions', reviewer, {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      decision: {
        kind: acceptanceId ? 'acceptance' : 'candidate',
        ...(acceptanceId ? { acceptanceId } : {}),
        requirementRevision: current.contentRevision,
        candidate: selection(candidate),
        verdict: 'accepted',
        reason: '合成审阅者确认这项交付符合约定。',
      },
    },
  });
}
async function newPage(label) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  contexts.push({ label, context });
  const target = await context.newPage();
  target.setDefaultTimeout(15000);
  target.on('pageerror', (error) => pageErrors.push({ page: label, error: clean(error.message) }));
  target.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === teamServer.origin && url.pathname.startsWith('/api/'))
      requests.push(requestInfo(request, label));
  });
  target.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin === teamServer.origin && url.pathname.startsWith('/api/'))
      responses.push({ ...requestInfo(response.request(), label), status: response.status() });
  });
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    try {
      if (['http:', 'https:'].includes(url.protocol) && url.origin !== teamServer.origin) {
        externalRequests.push({
          page: label,
          method: request.method(),
          path: url.origin + url.pathname,
        });
        return await route.abort('blockedbyclient');
      }
      if (
        !['GET', 'HEAD'].includes(request.method()) &&
        /\/(?:host-turns|deliveries|host-sessions|host-session-creations|local-host|host-connections|execute|continue)(?:\/|$)/.test(
          url.pathname,
        )
      ) {
        forbiddenExecution.push({ page: label, method: request.method(), path: url.pathname });
        return await route.abort('blockedbyclient');
      }
      if (
        label === 'admin' &&
        failCreatedQuery &&
        request.method() === 'GET' &&
        url.origin === teamServer.origin &&
        url.pathname === '/api/team/work' &&
        url.searchParams.get('view') === 'created'
      ) {
        simulatedQueryFailures.push({
          page: label,
          path: url.pathname,
          view: 'created',
          status: 503,
        });
        return await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'synthetic_query_unavailable',
              message: 'Synthetic created-query interruption.',
            },
          }),
        });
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
  return target;
}
async function go(target, path) {
  page = target;
  await target.goto(teamServer.origin + path, { waitUntil: 'networkidle' });
}
async function login(target, member) {
  await go(target, '/app/team/requirements');
  await target.getByLabel('访问凭据', { exact: true }).fill(member.credential);
  await target.getByRole('button', { name: '连接', exact: true }).click();
  await target.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
}
async function home(target) {
  await go(target, '/app');
  await target.getByRole('region', { name: '团队介绍与开始方式', exact: true }).waitFor();
  await target.locator('.home-work-list').waitFor();
}
function assertPath(target, pathname, query = {}) {
  const url = new URL(target.url());
  assert.equal(url.origin, teamServer.origin);
  assert.equal(url.pathname, pathname);
  for (const [key, value] of Object.entries(query)) assert.equal(url.searchParams.get(key), value);
}
async function assertLinkTarget(locator, path) {
  const href = await locator.getAttribute('href');
  assert.ok(href);
  const actual = new URL(href, teamServer.origin);
  const expected = new URL(path, teamServer.origin);
  assert.equal(actual.origin, teamServer.origin);
  assert.equal(actual.pathname, expected.pathname);
  assert.equal(actual.search, expected.search);
  assert.equal(actual.hash, expected.hash);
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
        visibleText = clean((await page.locator('body').innerText()).slice(0, 16000));
      } catch (diagnostic) {
        visibleText =
          'Could not read the failing fixture page: ' + clean(diagnostic?.message || diagnostic);
      }
    }
    steps.push({
      name,
      passed: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: clean(error?.message || error),
      path: pathOf(page),
      visibleText,
    });
    throw error;
  }
}

try {
  fixturePaths.team = await realpath(await mkdtemp(join(tmpdir(), 'clinx-team-home-')));
  await writeFile(
    join(artifacts, 'fixture-paths.json'),
    JSON.stringify(fixturePaths, null, 2) + '\n',
    { mode: 0o600 },
  );
  await initTeamStore(fixturePaths.team, { name: teamName });
  const members = {};
  for (const [id, role] of [
    ['admin', 'maintainer'],
    ['contributor', 'contributor'],
    ['worker', 'contributor'],
    ['reviewer', 'reviewer'],
    ['viewer', 'viewer'],
  ]) {
    members[id] = await addTeamMember(fixturePaths.team, {
      id: 'home-' + id,
      name: '合成成员 ' + id,
      role,
    });
    secrets.add(members[id].credential);
  }
  ({ admin, contributor, worker, reviewer, viewer } = members);
  teamServer = await startTeamServer(fixturePaths.team, { port: 0 });
  const beforeProfile = await api('/api/team/workspace');
  await api('/api/team/workspace', admin, {
    method: 'PATCH',
    body: {
      requestId: randomUUID(),
      expectedRevision: beforeProfile.workspace.revision,
      changes: { name: teamName, description: teamDescription },
    },
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  contributorPage = await newPage('contributor');
  adminPage = await newPage('admin');
  reviewerPage = await newPage('reviewer');
  viewerPage = await newPage('viewer');
  await login(contributorPage, contributor);
  await login(adminPage, admin);
  await login(reviewerPage, reviewer);
  await login(viewerPage, viewer);

  await step(plannedSteps[0], async () => {
    for (const [target, member, mayCreate, mayManage] of [
      [adminPage, admin, true, true],
      [contributorPage, contributor, true, false],
      [reviewerPage, reviewer, false, false],
      [viewerPage, viewer, false, false],
    ]) {
      await go(target, '/app/team/requirements');
      const shortcuts = target.locator('#project-shortcuts');
      await shortcuts
        .getByRole('link', {
          name: mayManage ? '创建第一个项目' : '查看项目准备情况',
          exact: true,
        })
        .waitFor();
      assert.equal(
        await target
          .locator('.topbar')
          .getByRole('button', { name: '开始新目标', exact: true })
          .isVisible(),
        mayCreate,
      );
      await target
        .locator('.topbar')
        .getByRole('button', { name: '搜索需求', exact: true })
        .click();
      const search = target.locator('dialog.search-dialog[open]');
      await search
        .getByText(
          mayCreate
            ? '还没有需求，可以从一个目标开始。'
            : '还没有可查看的需求，成员提交后会显示在这里。',
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await search.getByRole('link', { name: '开始新目标', exact: true }).count(),
        mayCreate ? 1 : 0,
      );
      if (member.member.role === 'reviewer')
        await target.screenshot({
          path: join(artifacts, '00-reviewer-empty-search.png'),
          fullPage: true,
        });
      const next = search.getByRole('link', {
        name: mayCreate ? '开始新目标' : '查看团队与项目',
        exact: true,
      });
      await assertLinkTarget(next, mayCreate ? '/app?compose=1' : '/app');
      await next.click();
      assertPath(target, '/app');
      await target.getByRole('region', { name: '团队介绍与开始方式', exact: true }).waitFor();
      assert.equal(await target.locator('dialog.search-dialog[open]').count(), 0);
      if (mayCreate) await target.getByLabel('你想完成什么', { exact: true }).waitFor();
    }
    evidence.emptyWorkspaceRoles = {
      roles: ['maintainer', 'contributor', 'reviewer', 'viewer'],
      truthfulProjectAction: true,
      searchCreationMatchesRole: true,
      emptySearchHasWorkingNextStep: true,
    };
  });

  project = (
    await api('/api/product/projects', admin, {
      method: 'POST',
      status: 201,
      body: {
        requestId: randomUUID(),
        project: {
          name: projectName,
          description: projectDescription,
          ownerMemberId: contributor.member.id,
        },
      },
    })
  ).project;
  assert.ok(project?.id);

  await step(plannedSteps[1], async () => {
    await home(contributorPage);
    const guide = contributorPage.getByRole('region', { name: '团队介绍与开始方式', exact: true });
    await guide.getByRole('heading', { name: teamName, exact: true }).waitFor();
    await guide.getByText(teamDescription, { exact: true }).waitFor();
    await guide.getByText('贡献者', { exact: true }).waitFor();
    assert.match(await guide.innerText(), /可以阅读项目与资料，创建和编辑需求、接手需求/);
    await guide.getByRole('heading', { name: '从项目开始', exact: true }).waitFor();
    await guide.getByText(projectDescription, { exact: true }).waitFor();
    await assertLinkTarget(
      guide.getByRole('link', { name: '查看项目', exact: true }),
      '/app/projects',
    );
    await assertLinkTarget(
      guide.getByRole('link', { name: '团队资料', exact: true }),
      '/app/resources',
    );
    await guide.getByRole('link', { name: projectName, exact: true }).click();
    await contributorPage.getByRole('heading', { name: projectName, exact: true }).waitFor();
    assertPath(contributorPage, '/app/projects/' + project.id);
    await home(contributorPage);
    await contributorPage
      .getByRole('region', { name: '团队介绍与开始方式', exact: true })
      .getByRole('link', { name: '成员与权限', exact: true })
      .click();
    await contributorPage.getByRole('heading', { name: '成员与权限', exact: true }).waitFor();
    assertPath(contributorPage, '/app/team', { tab: 'members' });
    await contributorPage
      .getByRole('heading', {
        name: '当前身份：' + contributor.member.name + ' · 贡献者',
        exact: true,
      })
      .waitFor();
    await home(contributorPage);
    await contributorPage
      .getByRole('heading', { name: '还没有与你相关的需求', exact: true })
      .waitFor();
    await contributorPage.getByRole('link', { name: '浏览团队需求', exact: true }).waitFor();
    assert.equal(
      await contributorPage.getByLabel('你想完成什么', { exact: true }).isVisible(),
      true,
    );
    evidence.newMember = {
      teamId: beforeProfile.workspace.id,
      memberId: contributor.member.id,
      role: contributor.member.role,
      projectId: project.id,
    };
  });

  await step(plannedSteps[2], async () => {
    await contributorPage.getByLabel('你想完成什么', { exact: true }).fill(createdOutcome);
    await contributorPage.getByRole('button', { name: '开始整理需求', exact: true }).click();
    const dialog = contributorPage.getByRole('dialog', { name: '创建团队需求', exact: true });
    await dialog.getByLabel('需求标题', { exact: true }).fill(createdTitle);
    assert.equal(await dialog.getByLabel('预期结果', { exact: true }).inputValue(), createdOutcome);
    const beforeWrites = requests.filter(
      (entry) =>
        entry.page === 'contributor' &&
        entry.method === 'POST' &&
        entry.path === '/api/team/requirements',
    ).length;
    const savedResponse = contributorPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/team/requirements' &&
        response.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
    assert.equal((await savedResponse).status(), 200);
    await dialog.waitFor({ state: 'hidden' });
    const created = (await workRows(contributor, 'created')).filter(
      (row) => row.requirement.title === createdTitle,
    );
    assert.equal(created.length, 1);
    const row = created[0];
    createdId = row.requirement.id;
    assert.equal(row.createdBy.id, contributor.member.id);
    assert.equal(row.responsibility.owner, null);
    assert.equal(row.responsibility.pendingHandoff, null);
    assert.equal(
      (await workRows(contributor, 'mine')).some((item) => item.requirement.id === createdId),
      false,
    );
    await home(contributorPage);
    const card = homeCard(contributorPage, createdId);
    await card.getByRole('link', { name: createdTitle, exact: true }).waitFor();
    await card.getByText('我发起的', { exact: true }).waitFor();
    await card.getByText('等待接手', { exact: true }).waitFor();
    await assertLinkTarget(
      card.getByRole('link', { name: '打开需求', exact: true }),
      '/app/team/requirements/' + createdId + '?tab=overview',
    );
    await contributorPage
      .getByRole('navigation', { name: '团队需求筛选', exact: true })
      .getByRole('link', { name: '我发起的', exact: true })
      .click();
    await contributorPage.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
    assertPath(contributorPage, '/app/team/requirements', { view: 'created' });
    assert.equal(
      await contributorPage.getByLabel('需求筛选', { exact: true }).inputValue(),
      'created',
    );
    await contributorPage.getByRole('link', { name: createdTitle, exact: true }).waitFor();
    assert.equal(
      requests.filter(
        (entry) =>
          entry.page === 'contributor' &&
          entry.method === 'POST' &&
          entry.path === '/api/team/requirements',
      ).length,
      beforeWrites + 1,
    );
    assert.equal(
      requests.some(
        (entry) =>
          entry.page === 'contributor' &&
          entry.method === 'POST' &&
          entry.path.endsWith('/responsibility'),
      ),
      false,
    );
    evidence.unclaimed = {
      requirementId: createdId,
      createdBy: row.createdBy,
      responsibility: row.responsibility,
      uiCreatePosts: 1,
    };
  });

  await step(plannedSteps[3], async () => {
    await createRequirement(ids.pending, '另一位负责人提交的待审成果', worker);
    await claim(ids.pending, worker);
    const pending = await addCandidate(ids.pending, worker);
    await createRequirement(ids.mine, '管理员自己负责的需求', worker);
    await claim(ids.mine, admin);
    await createRequirement(ids.adminCreated, '管理员发起但未认领的需求', admin);
    const before = requests.length;
    await home(adminPage);
    const rows = await workRows(admin, 'review');
    const pendingRow = rows.find((row) => row.requirement.id === ids.pending);
    assert.equal(pendingRow.responsibility.owner.id, worker.member.id);
    assert.notEqual(pendingRow.responsibility.owner.id, admin.member.id);
    assert.equal(pendingRow.summary.pendingCandidateCount, 1);
    await homeCard(adminPage, ids.mine).waitFor();
    await homeCard(adminPage, ids.adminCreated).waitFor();
    const pendingCard = homeCard(adminPage, ids.pending);
    await pendingCard.getByText('待你审阅', { exact: true }).waitFor();
    assert.equal(await adminPage.locator('.home-work-row').count(), 3);
    const queryViews = [
      ...new Set(
        requests
          .slice(before)
          .filter((entry) => entry.page === 'admin' && entry.path === '/api/team/work')
          .map((entry) => entry.view),
      ),
    ].sort();
    assert.deepEqual(queryViews, ['created', 'mine', 'review']);
    await pendingCard.getByRole('link', { name: '审阅成果', exact: true }).click();
    await adminPage.getByRole('heading', { name: '交付成果', exact: true }).waitFor();
    assertPath(adminPage, '/app/team/requirements/' + ids.pending, { tab: 'results' });
    await adminPage.getByText(pending.summary, { exact: true }).waitFor();
    evidence.maintainer = {
      views: queryViews,
      otherOwner: worker.member.id,
      pendingRequirement: ids.pending,
      candidate: selection(pending),
      homeIds: [ids.pending, ids.mine, ids.adminCreated],
    };
  });

  await step(plannedSteps[4], async () => {
    await createRequirement(ids.overall, '整体审阅通过的交付', contributor);
    const earlier = await addCandidate(ids.overall, contributor, 'earlier-unreviewed-result');
    const earlierPath = '/api/team/requirements/' + ids.overall + '/candidates/' + earlier.id;
    const beforeReplacement = await api(earlierPath);
    assert.equal(beforeReplacement.event.review.state, 'pending');
    assert.equal(beforeReplacement.event.review.pending, true);
    assert.ok(
      (await workRows(reviewer, 'review')).some((row) => row.requirement.id === ids.overall),
    );
    await home(reviewerPage);
    await homeCard(reviewerPage, ids.overall).getByText('待你审阅', { exact: true }).waitFor();
    const overall = await addCandidate(ids.overall, contributor, 'latest-accepted-result');
    assert.equal(earlier.requirementRevision, overall.requirementRevision);
    assert.notEqual(earlier.id, overall.id);
    await accept(ids.overall, overall);
    const preserved = await api(earlierPath);
    assert.deepEqual(preserved.event.data, beforeReplacement.event.data);
    assert.deepEqual(preserved.event.review, beforeReplacement.event.review);
    assert.equal(
      (await workRows(reviewer, 'review')).some((row) => row.requirement.id === ids.overall),
      false,
    );
    await createRequirement(ids.items, '逐项验收通过的交付', contributor, [
      { id: 'readable', text: '成员可以读取交付说明。' },
      { id: 'recoverable', text: '失败后有明确恢复入口。' },
    ]);
    const items = await addCandidate(ids.items, contributor);
    await accept(ids.items, items, 'readable');
    await accept(ids.items, items, 'recoverable');
    const rows = await workRows(contributor, 'created');
    const overallRow = rows.find((row) => row.requirement.id === ids.overall);
    const itemRow = rows.find((row) => row.requirement.id === ids.items);
    assert.deepEqual(overallRow.summary.delivery, {
      candidateId: overall.id,
      state: 'accepted',
      acceptedCount: 0,
      totalCount: 0,
    });
    assert.deepEqual(itemRow.summary.delivery, {
      candidateId: items.id,
      state: 'accepted',
      acceptedCount: 2,
      totalCount: 2,
    });
    assert.equal(overallRow.summary.pendingCandidateCount, 0);
    assert.equal(itemRow.summary.pendingCandidateCount, 0);
    await home(contributorPage);
    const overallCard = homeCard(contributorPage, ids.overall);
    const itemCard = homeCard(contributorPage, ids.items);
    await overallCard.getByText('整体审阅通过', { exact: true }).waitFor();
    await itemCard.getByText('已交付 · 2/2 已验收', { exact: true }).waitFor();
    assert.doesNotMatch(await overallCard.innerText(), /0\s*\/\s*0|待审阅|等待接手/);
    assert.doesNotMatch(await itemCard.innerText(), /待审阅|等待接手/);
    for (const [card, id] of [
      [overallCard, ids.overall],
      [itemCard, ids.items],
    ])
      await assertLinkTarget(
        card.getByRole('link', { name: '查看成果', exact: true }),
        '/app/team/requirements/' + id + '?tab=results',
      );
    await home(reviewerPage);
    const reviewedCard = homeCard(reviewerPage, ids.overall);
    await reviewedCard.getByText('整体审阅通过', { exact: true }).waitFor();
    assert.equal(
      await reviewedCard.getByRole('link', { name: '审阅成果', exact: true }).count(),
      0,
    );
    await reviewerPage
      .getByRole('navigation', { name: '团队需求筛选', exact: true })
      .getByRole('link', { name: '待我审阅', exact: true })
      .click();
    await reviewerPage.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
    assertPath(reviewerPage, '/app/team/requirements', { view: 'review' });
    await reviewerPage
      .getByRole('link', { name: '另一位负责人提交的待审成果', exact: true })
      .waitFor();
    assert.equal(
      await reviewerPage.getByRole('link', { name: '整体审阅通过的交付', exact: true }).count(),
      0,
    );
    evidence.accepted = {
      overall: overallRow.summary.delivery,
      items: itemRow.summary.delivery,
      earlier: { candidate: selection(earlier), review: preserved.event.review },
      latest: selection(overall),
      reviewQueueContainsRequirement: false,
    };
  });

  await step(plannedSteps[5], async () => {
    for (const [target, member, roleLabel, heading] of [
      [viewerPage, viewer, '只读成员', '团队工作'],
      [reviewerPage, reviewer, '审阅者', '查看待审阅的成果'],
    ]) {
      await home(target);
      const root = target.locator('.home-page');
      const guide = target.getByRole('region', { name: '团队介绍与开始方式', exact: true });
      await target.getByRole('heading', { name: heading, exact: true }).waitFor();
      await guide.getByText(roleLabel, { exact: true }).waitFor();
      assert.equal(await root.getByLabel('你想完成什么', { exact: true }).isVisible(), false);
      assert.equal(await root.getByRole('button', { name: '开始新目标', exact: true }).count(), 0);
      assert.equal(
        await root.getByRole('button', { name: '开始整理需求', exact: true }).count(),
        0,
      );
      assert.equal(
        await guide.getByRole('link', { name: '查看待接手需求', exact: true }).count(),
        0,
      );
      if (member.member.role === 'viewer') {
        assert.match(await guide.innerText(), /不能创建、修改或提交审阅结论/);
        assert.equal(
          await guide.getByRole('link', { name: '查看待审阅成果', exact: true }).count(),
          0,
        );
      } else {
        assert.match(await guide.innerText(), /提供反馈并记录审阅结论/);
        await guide.getByRole('link', { name: '查看待审阅成果', exact: true }).waitFor();
        await homeCard(target, ids.pending)
          .getByRole('link', { name: '审阅成果', exact: true })
          .waitFor();
      }
    }
    evidence.readOnlyRoles = {
      viewer: viewer.member.role,
      reviewer: reviewer.member.role,
      creationControlsVisible: false,
    };
  });

  await step(plannedSteps[6], async () => {
    failCreatedQuery = true;
    const before = responses.length;
    await home(adminPage);
    const error = adminPage.locator('.home-work-list .home-section-error');
    await error.getByRole('button', { name: '重试', exact: true }).waitFor();
    await homeCard(adminPage, ids.mine).waitFor();
    await homeCard(adminPage, ids.pending).getByText('待你审阅', { exact: true }).waitFor();
    assert.equal(await homeCard(adminPage, ids.adminCreated).count(), 0);
    assert.equal(await adminPage.locator('.home-work-row').count(), 2);
    await adminPage
      .getByText('部分工作尚未加载，当前显示的进展仅覆盖已读取内容。', { exact: true })
      .waitFor();
    const observed = responses
      .slice(before)
      .filter((entry) => entry.page === 'admin' && entry.path === '/api/team/work');
    for (const view of ['mine', 'review'])
      assert.ok(observed.some((entry) => entry.view === view && entry.status === 200));
    assert.ok(observed.some((entry) => entry.view === 'created' && entry.status === 503));
    const failures = simulatedQueryFailures.length;
    assert.ok(failures > 0);
    failCreatedQuery = false;
    await error.getByRole('button', { name: '重试', exact: true }).click();
    await homeCard(adminPage, ids.adminCreated).waitFor();
    await error.waitFor({ state: 'hidden' });
    assert.equal(await adminPage.locator('.home-work-row').count(), 3);
    assert.equal(simulatedQueryFailures.length, failures);
    evidence.partialRecovery = {
      failedView: 'created',
      preservedIds: [ids.mine, ids.pending],
      recoveredId: ids.adminCreated,
      simulatedReadCount: failures,
    };
  });

  await step(plannedSteps[7], async () => {
    await contributorPage.setViewportSize({ width: 390, height: 844 });
    await home(contributorPage);
    const guide = contributorPage.getByRole('region', { name: '团队介绍与开始方式', exact: true });
    await guide.getByRole('heading', { name: teamName, exact: true }).waitFor();
    await homeCard(contributorPage, createdId).waitFor();
    const dimensions = await contributorPage.locator('.home-page').evaluate((root) => {
      const rect = root.getBoundingClientRect();
      return {
        viewport: window.innerWidth,
        document: document.documentElement.scrollWidth,
        rootLeft: rect.left,
        rootRight: rect.right,
        controls: [...root.querySelectorAll('a, button, select, textarea')]
          .filter((element) => element.getClientRects().length)
          .map((element) => {
            const box = element.getBoundingClientRect();
            return {
              tag: element.tagName,
              label: element.getAttribute('aria-label') || element.textContent.trim(),
              left: box.left,
              right: box.right,
              width: box.width,
              height: box.height,
            };
          }),
      };
    });
    assert.equal(dimensions.viewport, 390);
    assert.ok(
      dimensions.document <= dimensions.viewport + 1,
      'The mobile document must not overflow horizontally',
    );
    assert.ok(dimensions.rootLeft >= -1 && dimensions.rootRight <= dimensions.viewport + 1);
    for (const control of dimensions.controls) {
      assert.ok(
        control.left >= -1 && control.right <= dimensions.viewport + 1,
        'Mobile control overflows: ' + control.label,
      );
      assert.ok(
        control.width > 0 && control.height > 0,
        'Mobile control has no usable box: ' + control.label,
      );
    }
    await contributorPage
      .locator('.home-page')
      .getByRole('button', { name: '开始新目标', exact: true })
      .click();
    assert.equal(
      await contributorPage
        .getByLabel('你想完成什么', { exact: true })
        .evaluate((element) => document.activeElement === element),
      true,
    );
    await contributorPage
      .getByRole('navigation', { name: '团队需求筛选', exact: true })
      .getByRole('link', { name: '我发起的', exact: true })
      .click();
    await contributorPage.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
    assertPath(contributorPage, '/app/team/requirements', { view: 'created' });
    await contributorPage.getByRole('link', { name: createdTitle, exact: true }).waitFor();
    evidence.mobile = dimensions;
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(routeFailures, []);
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(forbiddenExecution, []);
  });
} catch (error) {
  journeyFailure = error;
} finally {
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
  if (teamClosed && fixturePaths.team)
    await cleanup('team-directory', () => rm(fixturePaths.team, { recursive: true, force: true }));
  if (
    pageErrors.length ||
    routeFailures.length ||
    externalRequests.length ||
    forbiddenExecution.length
  )
    boundaryFailure = new Error('Page, routing or execution-boundary evidence contains failures.');
  await cleanup('report', () =>
    writeFile(
      join(artifacts, 'report.json'),
      clean(
        JSON.stringify(
          {
            schemaVersion: 1,
            scope:
              'Synthetic real-backend team home, role entry points, creator filtering and partial-query recovery; no model or local host',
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
            completedStepCount: steps.length,
            evidence,
            requests,
            responses,
            fixtureRequests,
            pageErrors,
            routeFailures,
            externalRequests,
            forbiddenExecution,
            simulatedQueryFailures,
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
if (journeyFailure) throw new Error(clean(journeyFailure?.stack || journeyFailure));
if (boundaryFailure) throw boundaryFailure;
if (cleanupFailures.length)
  throw new AggregateError(
    cleanupFailures.map((error) => new Error(clean(error?.message || error))),
    'Owned fixture cleanup failed.',
  );
