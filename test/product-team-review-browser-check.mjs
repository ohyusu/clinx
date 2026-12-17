// Real isolated team review journeys over the installed production package.
// All members and records are synthetic. No local host or model is started.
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
const artifacts = resolve(process.argv[3] || '.clinx/product-team-review-browser');
await mkdir(artifacts, { recursive: true });

const plannedSteps = [
  'a reviewer accepts a current result with no acceptance items through overall review',
  'overall needs-work remains actionable and does not imply completion',
  'overall inconclusive returns the exact result to the pending review summary',
  'contributors and viewers cannot submit overall review',
  'requirements with acceptance items retain item review without an overall shortcut',
  'feedback opens the exact original result even when a newer result exists',
  'the feedback handling card opens its exact repair result rather than the latest result',
  'historical feedback preserves both result links while historical review stays read-only',
  'an unavailable exact result reports the original failure without silently opening the latest',
];
const steps = [];
const requests = [];
const responses = [];
const contexts = [];
const pageErrors = [];
const routeFailures = [];
const externalRequests = [];
const forbiddenExecution = [];
const simulatedMissingReads = [];
const cleanupResults = [];
const cleanupFailures = [];
const secrets = new Set();
const evidence = {};
const heldResponses = new Set();
const fixturePaths = {};
let browser, teamServer, page, reviewerPage, contributorPage, viewerPage;
let admin, reviewer, contributor, viewer;
let journeyFailure, boundaryFailure, missingCandidatePath;
let original, repair, latest, revisedCandidate, feedback;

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
const requirementId = 'overall-review-fixture';
const itemRequirementId = 'item-review-fixture';
const feedbackText = '反馈原版：查询失败时仍需说明如何恢复，请在对应成果中补齐。';
const repairText = '已补齐恢复步骤，本次处理关联第二版成果。';
const title = '无逐项标准的整体审阅旅程';
const selection = (candidate) => ({ id: candidate.id, digest: candidate.digest });
const resultPath = (candidate, id = requirementId) =>
  '/app/team/requirements/' +
  id +
  '?' +
  new URLSearchParams({
    tab: 'results',
    candidate: candidate.id,
    candidateDigest: candidate.digest,
  });
const feedbackPath = '/app/team/requirements/' + requirementId + '?tab=feedback';
const decisionPath = '/api/team/requirements/' + requirementId + '/decisions';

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
  assert.ok(teamServer && path.startsWith('/api/team/') && !path.startsWith('//'));
  const response = await fetch(teamServer.origin + path, {
    method: options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + member.credential,
      Origin: teamServer.origin,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    signal: AbortSignal.timeout(5000),
  });
  const value = await response.json();
  assert.equal(response.status, options.status || 200, clean(JSON.stringify(value)));
  return value;
}
async function head(id = requirementId) {
  return (await api('/api/team/requirements/' + id)).requirement;
}
async function addCandidate(id, summary, forRequirement = requirementId) {
  const current = await head(forRequirement);
  await api('/api/team/requirements/' + forRequirement + '/candidates', contributor, {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      candidate: {
        id,
        requirementRevision: current.contentRevision,
        sourceRevision: 'synthetic-source-' + id,
        artifactRevision: 'synthetic-artifact-' + id,
        url: 'https://example.test/synthetic-deliveries/' + id,
        summary,
      },
    },
  });
  const saved = await api('/api/team/requirements/' + forRequirement + '/candidates/' + id);
  assert.equal(saved.requirementId, forRequirement);
  assert.equal(saved.event.kind, 'candidate');
  assert.equal(saved.event.data.id, id);
  return saved.event.data;
}
async function newPage(label, sharedContext) {
  const context =
    sharedContext ||
    (await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: 'zh-CN',
      serviceWorkers: 'block',
    }));
  if (!sharedContext) contexts.push({ label, context });
  const result = await context.newPage();
  result.setDefaultTimeout(15000);
  result.on('pageerror', (error) => pageErrors.push({ page: label, error: clean(error.message) }));
  result.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== teamServer.origin || !url.pathname.startsWith('/api/team/')) return;
    requests.push({ page: label, method: request.method(), path: url.pathname });
  });
  result.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin !== teamServer.origin || !url.pathname.startsWith('/api/team/')) return;
    responses.push({
      page: label,
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
    });
  });
  if (!sharedContext)
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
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
        if (request.method() === 'GET' && missingCandidatePath === url.pathname) {
          simulatedMissingReads.push({ page: label, path: url.pathname });
          return await route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({
              error: { code: 'not_found', message: 'The exact synthetic result is unavailable.' },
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
  return result;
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
function assertSelection(target, candidate, id = requirementId) {
  const url = new URL(target.url());
  assert.equal(url.origin, teamServer.origin);
  assert.equal(url.pathname, '/app/team/requirements/' + id);
  assert.equal(url.searchParams.get('candidate'), candidate.id);
  assert.equal(url.searchParams.get('candidateDigest'), candidate.digest);
  assert.equal(url.searchParams.get('tab'), 'results');
}
async function visibleResult(target, candidate, id = requirementId) {
  await target.getByRole('heading', { name: '交付成果', exact: true }).waitFor();
  const card = target
    .locator('article')
    .filter({ has: target.getByRole('heading', { name: '交付成果', exact: true }) });
  await card.getByText(candidate.summary, { exact: true }).waitFor();
  assertSelection(target, candidate, id);
  return card;
}
async function overall(verdict, expectedText, transport) {
  await go(reviewerPage, resultPath(original));
  await visibleResult(reviewerPage, original);
  const before = await head();
  const postCount = () =>
    requests.filter((entry) => entry.method === 'POST' && entry.path === decisionPath).length;
  const beforePosts = postCount();
  const section = reviewerPage.locator('.acceptance-review');
  const action = section.getByRole('button', { name: /^(审阅整体成果|更新整体审阅)$/ });
  assert.equal(await action.count(), 1);
  await action.click();
  const dialog = reviewerPage.getByRole('dialog', { name: '记录整体审阅', exact: true });
  const rationale = 'Synthetic reviewer rationale: ' + verdict;
  await dialog.getByLabel('审阅结论', { exact: true }).selectOption(verdict);
  await dialog.getByLabel('审阅说明', { exact: true }).fill(rationale);

  let release;
  const gate = new Promise((resolveGate) => {
    release = resolveGate;
  });
  if (transport === 'held-response') heldResponses.add(release);
  let acknowledge, rejectInterception;
  const intercepted = new Promise((resolveInterception, reject) => {
    acknowledge = resolveInterception;
    rejectInterception = reject;
  });
  const endpoint = teamServer.origin + decisionPath;
  const handler = async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    try {
      const body = route.request().postDataJSON();
      if (transport === 'not-sent') {
        await route.abort('failed');
        acknowledge({ body, backendStatus: null });
        return;
      }
      const response = await route.fetch({ timeout: 5000 });
      assert.equal(response.status(), 200, clean(await response.text()));
      if (transport === 'held-response') {
        acknowledge({ body, backendStatus: response.status() });
        await gate;
        await route.fulfill({ response });
        heldResponses.delete(release);
      } else {
        await route.abort('failed');
        acknowledge({ body, backendStatus: response.status() });
      }
    } catch (error) {
      routeFailures.push({
        page: 'reviewer',
        path: decisionPath,
        error: clean(error?.message || error),
      });
      rejectInterception(error);
      await route.abort('failed').catch(() => {});
    }
  };
  await reviewerPage.route(endpoint, handler);
  const requested = reviewerPage.waitForRequest(
    (request) => new URL(request.url()).pathname === decisionPath && request.method() === 'POST',
  );
  await dialog.getByRole('button', { name: '提交审阅结论', exact: true }).click();
  const initialRequest = await requested;
  const originalPost = initialRequest.postDataJSON();
  const transportResult = await intercepted;
  assert.deepEqual(transportResult.body, originalPost);
  assert.equal(originalPost.decision.reason, rationale);
  assert.deepEqual(originalPost.decision.candidate, selection(original));
  const retained = await reviewerPage.evaluate(
    (memberId) => JSON.parse(sessionStorage.getItem('clinx-team-pending:' + memberId)),
    reviewer.member.id,
  );
  assert.equal(retained.requestId, originalPost.requestId);
  assert.equal(retained.requirementId, requirementId);
  assert.equal(retained.actorId, reviewer.member.id);
  assert.equal(retained.operation, 'decision');
  assert.deepEqual(retained.request, { path: decisionPath, body: originalPost });
  assert.equal(retained.draftSnapshot.reason, rationale);

  let recoveryPost = null;
  if (transport === 'held-response') {
    for (const control of [
      dialog.getByLabel('审阅结论', { exact: true }),
      dialog.getByLabel('审阅说明', { exact: true }),
      dialog.getByRole('button', { name: '提交审阅结论', exact: true }),
      dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }),
    ])
      assert.equal(await control.isDisabled(), true);

    // A second real page may edit a newer draft while the first response is delayed.
    const newerPage = await newPage('reviewer-newer-draft', reviewerPage.context());
    await login(newerPage, reviewer);
    await go(newerPage, resultPath(original));
    await visibleResult(newerPage, original);
    await newerPage
      .locator('.acceptance-review')
      .getByRole('button', { name: /^(审阅整体成果|更新整体审阅)$/ })
      .click();
    const newerDialog = newerPage.getByRole('dialog', { name: '记录整体审阅', exact: true });
    const newerRationale =
      'Newer unsubmitted reviewer draft must survive the previous saved response.';
    assert.equal(await newerDialog.getByLabel('审阅说明', { exact: true }).inputValue(), rationale);
    await newerDialog.getByLabel('审阅说明', { exact: true }).fill(newerRationale);
    await newerDialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
    await newerDialog.waitFor({ state: 'hidden' });

    const returned = reviewerPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === decisionPath && response.request().method() === 'POST',
    );
    release();
    assert.equal((await returned).status(), 200);
    await dialog.waitFor({ state: 'hidden' });
    await reviewerPage.unroute(endpoint, handler);
    await newerPage
      .locator('.acceptance-review')
      .getByRole('button', { name: /^(审阅整体成果|更新整体审阅)$/ })
      .click();
    assert.equal(
      await newerDialog.getByLabel('审阅说明', { exact: true }).inputValue(),
      newerRationale,
    );
    await newerDialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
    await newerDialog.waitFor({ state: 'hidden' });
    await newerPage.close();
    page = reviewerPage;
    evidence.submitLockedAndNewerDraftRetained = {
      requestId: originalPost.requestId,
      savedRationale: rationale,
      newerRationale,
      disabledDuringResponse: true,
    };
  } else {
    await dialog.getByRole('heading', { name: '有一条提交等待确认', exact: true }).waitFor();
    await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await reviewerPage.unroute(endpoint, handler);
    await reviewerPage.reload({ waitUntil: 'networkidle' });
    const notice = reviewerPage.locator('section.panel.status').filter({
      has: reviewerPage.getByRole('heading', { name: '有一条提交等待确认', exact: true }),
    });
    await notice.waitFor();
    assert.equal(
      await notice.getByRole('button', { name: '恢复这次提交', exact: true }).isVisible(),
      false,
    );
    const receiptPath =
      '/api/team/requirements/' + requirementId + '/requests/' + originalPost.requestId;
    const observedReceipt = reviewerPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === receiptPath && response.request().method() === 'GET',
    );
    await notice.getByRole('button', { name: '核对提交结果', exact: true }).click();
    const receiptResponse = await observedReceipt;
    if (transport === 'not-sent') {
      assert.equal(receiptResponse.status(), 404);
      assert.equal((await head()).revision, before.revision);
      assert.equal(postCount(), beforePosts + 1);
      await notice.getByRole('button', { name: '恢复这次提交', exact: true }).waitFor();
      // A failed recovery cannot prove that the original request has finished.
      // This exact busy response is a transport fault fixture; persistence stays real.
      const busyMessage = 'Synthetic team write is still in progress.';
      const busyHandler = async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 423,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'busy', message: busyMessage } }),
        });
      };
      await reviewerPage.route(endpoint, busyHandler);
      const busyResponse = reviewerPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === decisionPath &&
          response.request().method() === 'POST',
      );
      await notice.getByRole('button', { name: '恢复这次提交', exact: true }).click();
      const busyResult = await busyResponse;
      assert.equal(busyResult.status(), 423);
      assert.deepEqual(busyResult.request().postDataJSON(), originalPost);
      await notice.getByText('操作未完成，请重试。', { exact: true }).waitFor();
      assert.equal(
        await notice.getByRole('button', { name: '恢复这次提交', exact: true }).isVisible(),
        false,
      );
      assert.deepEqual(
        await reviewerPage.evaluate(
          (memberId) => JSON.parse(sessionStorage.getItem('clinx-team-pending:' + memberId)),
          reviewer.member.id,
        ),
        retained,
      );
      assert.equal((await head()).revision, before.revision);
      assert.equal(postCount(), beforePosts + 2);
      await reviewerPage.unroute(endpoint, busyHandler);
      const rechecked = reviewerPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === receiptPath && response.request().method() === 'GET',
      );
      await notice.getByRole('button', { name: '核对提交结果', exact: true }).click();
      assert.equal((await rechecked).status(), 404);
      await notice.getByRole('button', { name: '恢复这次提交', exact: true }).waitFor();
      evidence.busyRecoveryPreserved = {
        simulated: true,
        requestId: originalPost.requestId,
        sameBody: true,
        pendingRetained: true,
        requiredFreshInspection: true,
      };
      const recovered = reviewerPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === decisionPath &&
          response.request().method() === 'POST',
      );
      await notice.getByRole('button', { name: '恢复这次提交', exact: true }).click();
      const recoveredResponse = await recovered;
      assert.equal(recoveredResponse.status(), 200);
      recoveryPost = recoveredResponse.request().postDataJSON();
      assert.deepEqual(recoveryPost, originalPost);
    } else {
      assert.equal(receiptResponse.status(), 200);
      const receipt = await receiptResponse.json();
      assert.equal(receipt.requestId, originalPost.requestId);
      assert.equal(receipt.requirementId, requirementId);
      assert.equal(receipt.actorId, reviewer.member.id);
      assert.equal(receipt.operation, 'decision');
    }
    await notice.waitFor({ state: 'hidden' });
  }

  await visibleResult(reviewerPage, original);
  await reviewerPage
    .locator('.acceptance-review')
    .getByText(expectedText, { exact: true })
    .waitFor();
  assert.doesNotMatch(await reviewerPage.locator('.acceptance-review').innerText(), /0\s*\/\s*0/);
  assert.equal(postCount(), beforePosts + (transport === 'not-sent' ? 3 : 1));
  assert.equal((await head()).revision, before.revision + 1);
  assert.equal(
    await reviewerPage.evaluate(
      (memberId) => sessionStorage.getItem('clinx-team-pending:' + memberId),
      reviewer.member.id,
    ),
    null,
  );
  const receipt = await api(
    '/api/team/requirements/' + requirementId + '/requests/' + originalPost.requestId,
    reviewer,
  );
  assert.equal(receipt.requestId, originalPost.requestId);
  assert.equal(receipt.revision, before.revision + 1);
  const observed = await api(
    '/api/team/requirements/' + requirementId + '/candidates/' + original.id,
  );
  assert.equal(observed.event.data.digest, original.digest);
  assert.equal(observed.event.review.state, verdict);
  assert.equal(observed.event.review.pending, verdict === 'inconclusive');
  assert.equal(observed.event.review.items.length, 0);
  const work = await api('/api/team/work?view=all&limit=50');
  const row = work.items.find((entry) => entry.requirement.id === requirementId);
  assert.ok(row);
  assert.equal(row.summary.delivery.candidateId, original.id);
  assert.equal(row.summary.delivery.state, verdict);
  assert.equal(row.summary.pendingCandidateCount, verdict === 'inconclusive' ? 1 : 0);
  evidence[verdict] = {
    candidate: selection(original),
    review: observed.event.review.state,
    pending: observed.event.review.pending,
    delivery: row.summary.delivery,
    openFeedbackCount: row.summary.openFeedbackCount,
    transport,
    originalPost,
    recoveryPost,
    backendStatus: transportResult.backendStatus,
    committedRevision: receipt.revision,
  };
}
function feedbackCard(target) {
  return target
    .locator('article.card')
    .filter({ has: target.getByText(feedbackText, { exact: true }) });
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
  fixturePaths.team = await realpath(await mkdtemp(join(tmpdir(), 'clinx-team-review-')));
  await writeFile(
    join(artifacts, 'fixture-paths.json'),
    JSON.stringify(fixturePaths, null, 2) + '\n',
    { mode: 0o600 },
  );
  await initTeamStore(fixturePaths.team, { name: 'Synthetic review and feedback team' });
  for (const [id, role] of [
    ['admin', 'maintainer'],
    ['reviewer', 'reviewer'],
    ['contributor', 'contributor'],
    ['viewer', 'viewer'],
  ]) {
    const member = await addTeamMember(fixturePaths.team, {
      id: 'review-' + id,
      name: 'Synthetic ' + id,
      role,
    });
    secrets.add(member.credential);
    if (id === 'admin') admin = member;
    else if (id === 'reviewer') reviewer = member;
    else if (id === 'contributor') contributor = member;
    else viewer = member;
  }
  teamServer = await startTeamServer(fixturePaths.team, { port: 0 });
  await api('/api/team/requirements', contributor, {
    method: 'POST',
    body: {
      requestId: randomUUID(),
      requirement: {
        id: requirementId,
        title,
        outcome: '阅读成果并记录整体结论，保留反馈对应的确切版本。',
        acceptance: [],
      },
    },
  });
  original = await addCandidate(
    'original-result',
    '原版成果：提供查询结果，尚需补充失败恢复说明。',
  );
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  reviewerPage = await newPage('reviewer');
  contributorPage = await newPage('contributor');
  viewerPage = await newPage('viewer');
  await login(reviewerPage, reviewer);
  await login(contributorPage, contributor);
  await login(viewerPage, viewer);

  await step(plannedSteps[0], async () => {
    await go(reviewerPage, resultPath(original));
    await visibleResult(reviewerPage, original);
    const section = reviewerPage.locator('.acceptance-review');
    await section.getByRole('heading', { name: '整体审阅', exact: true }).waitFor();
    await section.getByText('等待整体审阅', { exact: true }).waitFor();
    assert.doesNotMatch(await section.innerText(), /0\s*\/\s*0/);
    await overall('accepted', '整体审阅已通过', 'held-response');
    await reviewerPage.screenshot({
      path: join(artifacts, 'overall-review.png'),
      fullPage: true,
      animations: 'disabled',
      mask: [
        reviewerPage.locator('input[type="password"]'),
        reviewerPage.getByLabel('访问凭据', { exact: true }),
      ],
    });
  });
  await step(plannedSteps[1], async () => {
    await overall('needs-work', '整体审阅需要修改', 'not-sent');
    assert.equal(evidence['needs-work'].openFeedbackCount, 1);
  });
  await step(plannedSteps[2], async () => {
    await overall('inconclusive', '整体审阅待进一步确认', 'lost-response');
    assert.equal(evidence.inconclusive.openFeedbackCount, 0);
    assert.equal(
      requests.filter((entry) => entry.method === 'POST' && entry.path === decisionPath).length,
      5,
    );
    const savedDecisions = await api(
      '/api/team/requirements/' + requirementId + '/events?kind=decision&order=desc&limit=50',
    );
    assert.equal(savedDecisions.items.length, 3);
    assert.deepEqual(
      savedDecisions.items.map((event) => event.id).sort(),
      ['accepted', 'needs-work', 'inconclusive']
        .map((verdict) => evidence[verdict].originalPost.requestId)
        .sort(),
    );
  });
  await step(plannedSteps[3], async () => {
    for (const target of [contributorPage, viewerPage]) {
      await go(target, resultPath(original));
      await visibleResult(target, original);
      const section = target.locator('.acceptance-review');
      assert.equal(
        await section.getByRole('button', { name: /^(审阅整体成果|更新整体审阅)$/ }).count(),
        0,
      );
      await section.getByText('整体审阅由团队审阅者或管理员完成。', { exact: true }).waitFor();
    }
    const current = await head();
    await api(decisionPath, contributor, {
      method: 'POST',
      status: 403,
      body: {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        decision: {
          kind: 'candidate',
          requirementRevision: current.contentRevision,
          candidate: selection(original),
          verdict: 'accepted',
          reason: 'Synthetic unauthorized review attempt.',
        },
      },
    });
    assert.equal((await head()).revision, current.revision);
  });
  await step(plannedSteps[4], async () => {
    await api('/api/team/requirements', contributor, {
      method: 'POST',
      body: {
        requestId: randomUUID(),
        requirement: {
          id: itemRequirementId,
          title: '保留逐项验收',
          outcome: '存在验收条目时逐项确认。',
          acceptance: [{ id: 'readable', text: '结果可以阅读。' }],
        },
      },
    });
    const candidate = await addCandidate(
      'item-result',
      '有一项验收要求的成果。',
      itemRequirementId,
    );
    await go(reviewerPage, resultPath(candidate, itemRequirementId));
    await visibleResult(reviewerPage, candidate, itemRequirementId);
    const section = reviewerPage.locator('.acceptance-review');
    await section.getByRole('heading', { name: '逐项验收', exact: true }).waitFor();
    await section.getByRole('button', { name: '验收第 1 项', exact: true }).waitFor();
    assert.equal(
      await section.getByRole('button', { name: /^(审阅整体成果|更新整体审阅)$/ }).count(),
      0,
    );
  });
  await step(plannedSteps[5], async () => {
    await go(reviewerPage, resultPath(original));
    await visibleResult(reviewerPage, original);
    await reviewerPage.getByRole('button', { name: '对此版成果提反馈', exact: true }).click();
    const dialog = reviewerPage.getByRole('dialog', { name: '对成果提出反馈', exact: true });
    await dialog.getByLabel('反馈内容', { exact: true }).fill(feedbackText);
    await dialog.getByRole('button', { name: '发表反馈', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const events = await api(
      '/api/team/requirements/' + requirementId + '/events?kind=feedback&order=desc&limit=50',
    );
    const event = events.items.find((item) => item.data.text === feedbackText);
    assert.ok(event);
    assert.deepEqual(event.data.candidate, selection(original));
    feedback = await api('/api/team/requirements/' + requirementId + '/events/' + event.id);
    repair = await addCandidate('repair-result', '修复成果：补齐查询失败原因与恢复步骤。');
    const current = await head();
    await api('/api/team/requirements/' + requirementId + '/feedback-handling', admin, {
      method: 'POST',
      body: {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        handling: {
          feedback: { id: event.id, digest: feedback.digest },
          state: 'addressed',
          summary: repairText,
          candidate: selection(repair),
        },
      },
    });
    latest = await addCandidate('later-result', '后续成果：与这条反馈的修复绑定不同。');
    await go(reviewerPage, feedbackPath);
    const card = feedbackCard(reviewerPage);
    await card.getByText(feedbackText, { exact: true }).waitFor();
    await card
      .getByText('对应当前需求版本的成果，保留提交时选定的版本。', { exact: true })
      .waitFor();
    await card.getByRole('link', { name: '查看对应成果', exact: true }).click();
    await visibleResult(reviewerPage, original);
    evidence.originalFeedbackTarget = selection(original);
    evidence.latestDecoy = selection(latest);
  });
  await step(plannedSteps[6], async () => {
    await go(reviewerPage, feedbackPath);
    const card = feedbackCard(reviewerPage);
    await card.getByText(repairText, { exact: true }).waitFor();
    await reviewerPage.screenshot({
      path: join(artifacts, 'feedback-result-links.png'),
      fullPage: true,
      animations: 'disabled',
      mask: [
        reviewerPage.locator('input[type="password"]'),
        reviewerPage.getByLabel('访问凭据', { exact: true }),
      ],
    });
    await card.getByRole('link', { name: '查看修复成果', exact: true }).click();
    await visibleResult(reviewerPage, repair);
    await reviewerPage.reload({ waitUntil: 'networkidle' });
    await visibleResult(reviewerPage, repair);
    assert.notEqual(repair.id, latest.id);
    evidence.repairFeedbackTarget = selection(repair);
  });
  await step(plannedSteps[7], async () => {
    const current = await head();
    await api('/api/team/requirements/' + requirementId + '/revisions', contributor, {
      method: 'POST',
      body: {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        content: { title, outcome: current.outcome + '\n新增下一阶段目标。', acceptance: [] },
        reason: 'Synthetic later requirement revision; original review stays historical.',
      },
    });
    revisedCandidate = await addCandidate('revised-result', '新需求版本的成果，不替代原反馈选择。');
    const before = requests.filter(
      (entry) => entry.method === 'POST' && entry.path === decisionPath,
    ).length;
    await go(reviewerPage, feedbackPath);
    let card = feedbackCard(reviewerPage);
    await card
      .getByText('对应历史需求版本的成果，不代表当前需求已经完成。', { exact: true })
      .waitFor();
    await card
      .getByText('历史处理关联的修复成果，不代表当前需求已经完成。', { exact: true })
      .waitFor();
    await card.getByRole('link', { name: '查看对应成果', exact: true }).click();
    await visibleResult(reviewerPage, original);
    let section = reviewerPage.locator('.acceptance-review');
    await section.getByText('历史版本，不影响当前验收', { exact: true }).waitFor();
    assert.equal(await section.getByRole('button').count(), 0);
    await go(reviewerPage, feedbackPath);
    card = feedbackCard(reviewerPage);
    await card.getByRole('link', { name: '查看修复成果', exact: true }).click();
    await visibleResult(reviewerPage, repair);
    section = reviewerPage.locator('.acceptance-review');
    await section.getByText('历史版本，不影响当前验收', { exact: true }).waitFor();
    assert.equal(await section.getByRole('button').count(), 0);
    assert.equal(
      requests.filter((entry) => entry.method === 'POST' && entry.path === decisionPath).length,
      before,
    );
    evidence.historicalTargets = [selection(original), selection(repair)];
  });
  await step(plannedSteps[8], async () => {
    await go(reviewerPage, feedbackPath);
    missingCandidatePath = '/api/team/requirements/' + requirementId + '/candidates/' + original.id;
    await feedbackCard(reviewerPage)
      .getByRole('link', { name: '查看对应成果', exact: true })
      .click();
    await reviewerPage
      .getByRole('heading', { name: '指定成果暂时无法打开', exact: true })
      .waitFor();
    assertSelection(reviewerPage, original);
    assert.equal(
      await reviewerPage.getByRole('heading', { name: '交付成果', exact: true }).count(),
      0,
    );
    await reviewerPage.getByRole('link', { name: '查看当前可用成果', exact: true }).waitFor();
    assert.ok(simulatedMissingReads.some((entry) => entry.path === missingCandidatePath));
    const authoritative = await api(
      '/api/team/requirements/' + requirementId + '/candidates/' + revisedCandidate.id,
    );
    assert.equal(authoritative.event.data.digest, revisedCandidate.digest);
    assert.equal(authoritative.event.appliesToCurrentRequirement, true);
    evidence.missingOriginalKept = {
      requested: selection(original),
      availableLatest: selection(revisedCandidate),
      automaticFallback: false,
    };
    missingCandidatePath = undefined;
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(routeFailures, []);
    assert.deepEqual(externalRequests, []);
    assert.deepEqual(forbiddenExecution, []);
  });
} catch (error) {
  journeyFailure = error;
} finally {
  for (const release of heldResponses) release();
  heldResponses.clear();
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
              'Synthetic real-backend team review and exact feedback result navigation; no model or local host',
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
            pageErrors,
            routeFailures,
            externalRequests,
            forbiddenExecution,
            simulatedMissingReads,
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
