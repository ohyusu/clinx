// Manual browser regression using temporary workspaces and an existing Playwright.
// Shared-file/adoption paths use real isolated stores. Execution UI replies below
// use explicit protocol fixtures; no model or external code command is started.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, readFile, writeFile, chmod, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  getTeamRequirement,
  addTeamFeedback,
  getTeamEvent,
  reviseTeamRequirement,
} from '../dist/team-store.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink, listTeamLinks } from '../dist/team-links.js';
import { readCandidate, saveCandidate } from '../dist/experience-candidates.js';
import { sha256 } from '../dist/files.js';
import { inspectProductTeamPublication } from '../dist/product-team-publication.js';
import {
  inspectTeamFeedbackAdoption,
  previewTeamFeedbackAdoption,
  adoptTeamFeedback,
} from '../dist/team-feedback.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an already installed Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const root = await realpath(await fixture());
const store = await realpath(await mkdtemp(join(tmpdir(), 'clinx-sharing-team-')));
const artifacts = await realpath(await mkdtemp(join(tmpdir(), 'clinx-sharing-browser-')));
const steps = [],
  errors = [],
  publications = [],
  adoptions = [],
  executionPosts = [];
const protocolCounts = {
  previews: 0,
  nativeStarts: 0,
  nativeReplies: 0,
  hostStarts: 0,
  blockedPreviews: 0,
};
let browser, page, review, team, connectionId, localLink, author, reviewer;
let candidate, publication, adopted, secondAdopted;
const original =
  '# Exact shared document\n\nThis retained version is readable by another member.\n';
const contractBefore = await readFile(join(root, 'clinx/tasks/change/contract.json'));
const apiBase = '/tasks/change/api';
const sharedPath = () => '/app/team/work/' + connectionId + '/shared';
const stable = (value) =>
  JSON.stringify(
    (function sort(item) {
      if (Array.isArray(item)) return item.map(sort);
      if (item && typeof item === 'object')
        return Object.fromEntries(
          Object.keys(item)
            .sort()
            .filter((key) => item[key] !== undefined)
            .map((key) => [key, sort(item[key])]),
        );
      return item;
    })(value),
  );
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
    if (page)
      await page
        .screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
        .catch(() => {});
    throw error;
  }
}
async function addFeedback(text) {
  const requirement = (await getTeamRequirement(store, reviewer.credential, 'shared')).requirement;
  const receipt = await addTeamFeedback(store, reviewer.credential, 'shared', {
    requestId: randomUUID(),
    expectedRevision: requirement.revision,
    feedback: {
      requirementRevision: requirement.contentRevision,
      candidate: {
        id: publication.publication.candidate.id,
        digest: publication.publication.candidate.digest,
      },
      text,
    },
  });
  return await getTeamEvent(store, author.credential, 'shared', receipt.receipt.eventId);
}
try {
  await initTeamStore(store, { name: 'Isolated browser review team' });
  author = await addTeamMember(store, { id: 'author', name: 'Author', role: 'maintainer' });
  reviewer = await addTeamMember(store, { id: 'reviewer', name: 'Reviewer', role: 'reviewer' });
  await createTeamRequirement(store, author.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'shared',
      title: 'Review the exact document',
      outcome: 'Read the original delivered file',
      acceptance: ['The reviewer can read this exact version independently'],
    },
  });
  team = await startTeamServer(store);
  const credentialFile = join(root, '.isolated-author');
  await writeFile(credentialFile, author.credential, { mode: 0o600 });
  await chmod(credentialFile, 0o600);
  const connection = {
    id: randomUUID(),
    name: 'Isolated browser connection',
    origin: team.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(root, connection);
  await saveTeamConnection(root, connection, connectionPreview.digest);
  connectionId = connection.id;
  const linkInput = {
    id: randomUUID(),
    connectionId,
    requirementId: 'shared',
    taskId: 'change',
    mode: 'existing',
  };
  const linkPreview = await previewTeamLink(root, linkInput);
  localLink = (await saveTeamLink(root, linkInput, linkPreview.digest)).record;
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"browser-only"}');
  await put(join(root, '.clinx/inbox/result.md'), original);
  await put(
    join(root, '.clinx/inbox/appendix.txt'),
    'This appendix belongs to the explicitly selected result component.\n',
  );
  const candidateId = randomUUID();
  await saveCandidate(root, 'change', {
    version: 1,
    id: candidateId,
    title: 'Exact document version',
    producer: {
      kind: 'external',
      identity: 'browser-fixture',
      description: 'Isolated synthetic result',
    },
    components: [
      {
        id: 'document',
        title: 'Document delivery',
        build: {
          identity: 'isolated-v1',
          inputs: [
            {
              source: 'main',
              scope: 'Synthetic source',
              files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['document', 'appendix'],
        dependsOn: [],
      },
    ],
    artifacts: [
      { id: 'document', kind: 'local', original: 'document' },
      { id: 'appendix', kind: 'local', original: 'appendix' },
    ],
    entries: [],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Build declaration' },
      { id: 'document', path: '.clinx/inbox/result.md', description: 'Original document' },
      { id: 'appendix', path: '.clinx/inbox/appendix.txt', description: 'Separate appendix' },
    ],
    limitations: ['Synthetic fixture, not production acceptance'],
  });
  candidate = await readCandidate(root, 'change', candidateId);
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowTeamWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (path === apiBase + '/team/publications') publications.push(request.postDataJSON().input);
    if (path === apiBase + '/team/feedback') adoptions.push(request.postDataJSON().input);
    if (/\/(?:host-turns|deliveries|host-session-creations)(?:\/|$)/.test(path))
      executionPosts.push(path);
  });
  await page.goto(
    review.origin +
      '/app/work/change?view=results&candidate=' +
      candidateId +
      new URL(review.url).hash,
    { waitUntil: 'networkidle' },
  );
  await step(
    'complete archived result preview selects the saved team link and locks the explicit file set',
    async () => {
      const delivery = page.locator('details.result-delivery');
      await delivery.locator('summary').first().waitFor();
      if (!(await delivery.evaluate((node) => node.open)))
        await delivery.getByText('交付组合与团队审阅', { exact: true }).click();
      await page.getByRole('button', { name: '提交成果组合', exact: true }).click();
      const dialog = page.getByRole('dialog');
      assert.equal(await dialog.getByLabel('团队需求', { exact: true }).inputValue(), localLink.id);
      await dialog.locator('[data-artifact-id="document"]').check();
      assert.equal(
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).isDisabled(),
        true,
      );
      await dialog.locator('[data-artifact-id="appendix"]').check();
      let previewArrived, releasePreview;
      const arrived = new Promise((resolve) => {
        previewArrived = resolve;
      });
      const released = new Promise((resolve) => {
        releasePreview = resolve;
      });
      const previewPath = '**' + apiBase + '/team/publications/preview';
      await page.route(previewPath, async (route) => {
        const response = await route.fetch();
        previewArrived();
        await released;
        await route.fulfill({ response });
      });
      await dialog.getByRole('button', { name: '查看提交内容', exact: true }).click();
      await arrived;
      assert.equal(await dialog.getByLabel('提交说明', { exact: true }).isDisabled(), true);
      assert.equal(await dialog.locator('[data-artifact-id="document"]').isDisabled(), true);
      releasePreview();
      await dialog.getByRole('button', { name: '提交这组成果', exact: true }).waitFor();
      await page.unroute(previewPath);
      await dialog.getByRole('button', { name: '返回修改', exact: true }).click();
      await dialog
        .getByLabel('提交说明', { exact: true })
        .fill('Explicitly revised after reviewing the complete file set.');
      await dialog.getByRole('button', { name: '查看提交内容', exact: true }).click();
      await dialog
        .getByRole('heading', { name: 'Isolated browser review team · Review the exact document' })
        .waitFor();
      await dialog
        .locator('[data-publication-artifact-id="document"]')
        .getByText('result.md', { exact: true })
        .waitFor();
      assert.equal(publications.length, 0);
      await page.screenshot({ path: join(artifacts, '01-exact-preview.png'), fullPage: true });
    },
  );
  await step(
    'lost submission and transient absent receipt preserve one request across reopening',
    async () => {
      const postPath = '**' + apiBase + '/team/publications';
      const drop = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await route.fetch();
        await route.abort('failed');
      };
      await page.route(postPath, drop);
      let dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '提交这组成果', exact: true }).click();
      await dialog.getByRole('button', { name: '核对提交结果', exact: true }).waitFor();
      await page.unroute(postPath, drop);
      assert.equal(publications.length, 1);
      const requestId = publications[0].requestId;
      const absentPath = '**' + apiBase + '/team/publications/' + requestId;
      await page.route(absentPath, async (route) =>
        route.fulfill({
          json: {
            state: 'not-recorded',
            notRecorded: true,
            requestId,
            taskId: 'change',
          },
        }),
      );
      await dialog.getByRole('button', { name: '核对提交结果', exact: true }).click();
      await dialog.getByRole('button', { name: '重新核对提交内容', exact: true }).click();
      await dialog.locator('[data-artifact-id="document"]').waitFor();
      assert.equal(await dialog.locator('[data-artifact-id="document"]').isDisabled(), true);
      assert.equal(await dialog.locator('[data-artifact-id="appendix"]').isDisabled(), true);
      await dialog.getByRole('button', { name: '关闭', exact: true }).first().click();
      await page.unroute(absentPath);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '查看团队提交', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByText('已提交 · 待团队审阅', { exact: true }).waitFor();
      publication = await inspectProductTeamPublication(root, 'change', requestId);
      assert.equal(publication.state, 'confirmed');
      assert.deepEqual(publication.artifacts.map((item) => item.id).sort(), [
        'appendix',
        'document',
      ]);
      assert.equal(
        publication.artifacts.find((item) => item.id === 'document').sha256,
        sha256(original),
      );
      assert.equal(
        publication.artifacts.some((item) => item.id === 'build'),
        false,
      );
      assert.equal(publications.length, 1);
      const candidateUrl = new URL(
        '/app/team/requirements/' + encodeURIComponent(publication.requirement.id),
        new URL(publication.url).origin,
      );
      candidateUrl.searchParams.set('tab', 'results');
      candidateUrl.searchParams.set('candidate', publication.publication.candidate.id);
      candidateUrl.searchParams.set('candidateDigest', publication.publication.candidate.digest);
      assert.equal(
        await dialog.getByRole('link', { name: '打开团队候选', exact: true }).getAttribute('href'),
        candidateUrl.href,
      );
      await dialog.getByRole('button', { name: '关闭', exact: true }).first().click();
    },
  );
  await step(
    'independent reviewer reads and downloads uploaded bytes after local source removal',
    async () => {
      await unlink(join(root, '.clinx/inbox/result.md'));
      const reviewerContext = await browser.newContext({ locale: 'zh-CN', acceptDownloads: true });
      const reader = await reviewerContext.newPage();
      reader.setDefaultTimeout(15000);
      reader.on('pageerror', (error) => errors.push(error.message));
      const document = publication.artifacts.find((item) => item.id === 'document');
      await reader.goto(document.url, { waitUntil: 'networkidle' });
      await reader.getByLabel('访问凭据', { exact: true }).fill(reviewer.credential);
      await reader.getByRole('button', { name: '连接', exact: true }).click();
      await reader.getByRole('heading', { name: 'result.md', exact: true }).waitFor();
      await reader.getByRole('button', { name: '查看源码', exact: true }).click();
      assert.equal(await reader.locator('.reader-source').textContent(), original);
      const downloadEvent = reader.waitForEvent('download');
      await reader.getByRole('button', { name: '下载原文件', exact: true }).first().click();
      const download = await downloadEvent;
      assert.equal(await readFile(await download.path(), 'utf8'), original);
      await reader.screenshot({
        path: join(artifacts, '02-independent-review.png'),
        fullPage: true,
      });
      await reviewerContext.close();
    },
  );
  await step(
    'team event opens the exact shared result and adopts exact feedback into the same work',
    async () => {
      await addFeedback('Add a concrete example to this exact document.');
      await page.goto(review.origin + sharedPath(), { waitUntil: 'networkidle' });
      const candidateUrl = new URL(
        '/app/team/requirements/' + encodeURIComponent(publication.requirement.id),
        new URL(publication.url).origin,
      );
      candidateUrl.searchParams.set('tab', 'results');
      candidateUrl.searchParams.set('candidate', publication.publication.candidate.id);
      candidateUrl.searchParams.set('candidateDigest', publication.publication.candidate.digest);
      assert.equal(
        await page
          .getByRole('link', { name: '打开这版成果与审阅', exact: true })
          .getAttribute('href'),
        candidateUrl.href,
      );
      await page
        .getByRole('navigation', { name: '团队需求详情' })
        .getByRole('link', { name: '反馈', exact: true })
        .click();
      await page.getByRole('button', { name: '接到本地处理', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '查看反馈与原成果', exact: true }).click();
      await dialog
        .getByText('已找到原本地成果，修正将对应这条反馈与该成果版本。', { exact: true })
        .waitFor();
      const drop = async (route) => {
        await route.fetch();
        await route.abort('failed');
      };
      await page.route('**' + apiBase + '/team/feedback', drop);
      await dialog.getByRole('button', { name: '保存到本地工作', exact: true }).click();
      await dialog.getByRole('button', { name: '核对采纳结果', exact: true }).click();
      await page.unroute('**' + apiBase + '/team/feedback', drop);
      await dialog.getByRole('link', { name: '继续处理这条反馈', exact: true }).click();
      await page.waitForURL(/\/app\/work\/change\?adoption=[a-f0-9-]{36}$/);
      await page.getByRole('heading', { name: '正在处理团队反馈', exact: true }).waitFor();
      adopted = await inspectTeamFeedbackAdoption(root, adoptions[0].id, 'change');
      assert.equal(adoptions.length, 1);
      assert.deepEqual(adopted.record.feedback.resultContext.origin, {
        kind: 'candidate',
        id: candidateId,
        digest: candidate.digest,
        component: 'document',
        components: ['document'],
      });
      assert.deepEqual(executionPosts, []);
      await page.screenshot({
        path: join(artifacts, '03-feedback-in-current-work.png'),
        fullPage: true,
      });
      const secondEvent = await addFeedback('Second reviewer request for the same document.');
      const secondInput = {
        id: randomUUID(),
        linkId: localLink.id,
        event: { id: secondEvent.event.id, digest: secondEvent.digest },
        locale: 'zh-CN',
      };
      const secondPreview = await previewTeamFeedbackAdoption(root, secondInput);
      secondAdopted = await adoptTeamFeedback(root, secondInput, secondPreview.digest);
    },
  );
  await step(
    'scope refresh creates a new link to the original task while preserving the local contract',
    async () => {
      const current = (await getTeamRequirement(store, author.credential, 'shared')).requirement;
      await reviseTeamRequirement(store, author.credential, 'shared', {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        content: {
          title: current.title,
          outcome: 'Review the document and its new examples',
          acceptance: [
            'The original version stays readable',
            'New examples have an explicit review',
          ],
        },
        reason: 'Synthetic scope change',
      });
      await page.goto(review.origin + sharedPath(), { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '核对关联记录', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('团队需求已从 v1 更新到 v2', { exact: true }).waitFor();
      assert.equal(await dialog.getByLabel('已有工作', { exact: true }).inputValue(), 'change');
      assert.equal(await dialog.getByLabel('已有工作', { exact: true }).isDisabled(), true);
      await dialog.getByRole('button', { name: '查看接入内容', exact: true }).click();
      await dialog
        .getByText('将保存当前团队需求与本地工作的关联。本地开发约定和验收结论不会因此改变。', {
          exact: true,
        })
        .waitFor();
      await page.screenshot({ path: join(artifacts, '04-scope-comparison.png'), fullPage: true });
      await dialog.getByRole('button', { name: '更新关联并继续', exact: true }).click();
      await page.waitForURL(
        (url) =>
          url.pathname === sharedPath() &&
          url.searchParams.get('localTask') === 'change' &&
          Boolean(url.searchParams.get('localLink')),
      );
      await page.getByRole('button', { name: '核对并采纳需求', exact: true }).waitFor();
      const savedLinkId = new URL(page.url()).searchParams.get('localLink');
      const links = (await listTeamLinks(root)).records.filter(
        (entry) => entry.requirementId === 'shared',
      );
      assert.equal(links.length, 2);
      assert.deepEqual(
        links.map((entry) => entry.remote.requirement.contentRevision).sort(),
        [1, 2],
      );
      assert.ok(links.every((entry) => entry.taskId === 'change'));
      assert.equal(
        savedLinkId,
        links.find((entry) => entry.remote.requirement.contentRevision === 2).id,
      );
      const localWork = page.getByRole('link', { name: '查看本地工作与历史', exact: true });
      assert.equal(
        await localWork.getAttribute('href'),
        new URL('/app/work/change', review.origin).href,
      );
      assert.deepEqual(
        await readFile(join(root, 'clinx/tasks/change/contract.json')),
        contractBefore,
      );
      const originalReceiptPath =
        '**' + apiBase + '/team/publications/' + publications[0].requestId;
      await page.route(originalReceiptPath, async (route) =>
        route.fulfill({
          json: {
            state: 'not-recorded',
            notRecorded: true,
            requestId: publications[0].requestId,
            taskId: 'change',
          },
        }),
      );
      await page.goto(review.origin + '/app/work/change?view=results&candidate=' + candidateId, {
        waitUntil: 'networkidle',
      });
      await page.getByRole('button', { name: '查看团队提交', exact: true }).click();
      const recovered = page.getByRole('dialog');
      await recovered.getByRole('button', { name: '重新核对提交内容', exact: true }).click();
      await recovered.getByLabel('团队需求', { exact: true }).waitFor();
      assert.equal(
        await recovered.getByLabel('团队需求', { exact: true }).inputValue(),
        localLink.id,
      );
      assert.match(
        await recovered
          .getByLabel('团队需求', { exact: true })
          .locator('option:checked')
          .textContent(),
        /需求 v1/,
      );
      assert.equal(publications.length, 1);
      await recovered.getByRole('button', { name: '关闭', exact: true }).first().click();
      await page.unroute(originalReceiptPath);
    },
  );
  await step(
    'native feedback preserves exact execution and reply identities, exits explicitly, and refuses a legacy fallback',
    async () => {
      // These routes exercise the browser's execution contract, not a model.
      // The backend's provenance and native preparation have separate service tests.
      const protocolContext = await browser.newContext({ locale: 'zh-CN' });
      const previousPage = page;
      page = await protocolContext.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', (error) => errors.push(error.message));
      const nativeId = randomUUID(),
        digest = sha256('native-request'),
        goalDigest = sha256('native-goal');
      let phase = 'unknown',
        submission,
        nativeStarts = 0,
        nativeReplies = 0,
        hostStarts = 0,
        blocked = false;
      const previews = [];
      const pending = {
        request: 'native-input-1',
        basisDigest: 'a'.repeat(64),
        turn: 'native-turn-1',
        method: 'item/tool/requestUserInput',
        params: {
          questions: [
            {
              id: 'detail',
              header: 'Example',
              question: 'Which example should be included?',
              options: [],
            },
          ],
        },
        canReply: true,
        replyState: 'unanswered',
      };
      async function refreshNativeProgress() {
        const panel = page.locator('[data-delivery-id="' + nativeId + '"]');
        const refresh = panel.getByRole('button', { name: '刷新进展', exact: true });
        if (!(await refresh.isVisible()))
          await panel.getByText('更多操作', { exact: true }).click();
        await refresh.click();
      }
      const nativeRecord = () => ({
        kind: 'delivery-delegation',
        version: 2,
        driver: 'native-goal',
        id: nativeId,
        taskId: 'change',
        requestDigest: digest,
        inputDigest: sha256(stable(submission)),
        state: phase,
        observationConnected: phase !== 'unknown',
        advancing: false,
        pendingRequests: phase === 'awaiting-decision' ? 1 : 0,
        feedback: { id: adopted.nextAction.feedbackId, ...adopted.nextAction.selection },
        nativeState:
          phase === 'awaiting-review' ? 'complete' : phase === 'unknown' ? null : 'active',
        nativeGoalReady: phase !== 'unknown',
        nativeGoal:
          phase === 'unknown'
            ? null
            : {
                request: { id: nativeId, taskId: 'change' },
                connected: true,
                goalDispatched: true,
                threadId: 'native-thread',
                goalIdentityDigest: goalDigest,
                pending: phase === 'awaiting-decision' ? [pending] : [],
                observation: {
                  thread: { status: { type: phase === 'awaiting-review' ? 'idle' : 'active' } },
                },
              },
      });
      await page.route('**/api/product/work/change', async (route) => {
        const response = await route.fetch(),
          value = await response.json();
        value.connection = { enabled: true, authentication: { state: 'authenticated' } };
        value.activity = { ...value.activity, records: [] };
        value.capabilities.startLocalHost = false;
        await route.fulfill({ json: value });
      });
      await page.route('**' + apiBase + '/team/feedback/*', async (route) => {
        const response = await route.fetch(),
          value = await response.json();
        if (value.id === adopted.id)
          value.nextAction = { ...value.nextAction, kind: 'native-goal-feedback' };
        await route.fulfill({ json: value });
      });
      await page.route('**/api/product/work/change/continue/preview', async (route) => {
        const input = route.request().postDataJSON();
        previews.push(input);
        protocolCounts.previews++;
        if (blocked) {
          protocolCounts.blockedPreviews++;
          await route.fulfill({
            json: {
              state: 'feedback-blocked',
              message: '原反馈暂不能继续，尚未启动工作。',
              reason: 'Synthetic source requires reconciliation',
            },
          });
          return;
        }
        const native = input.teamFeedbackAdoption === adopted.id;
        const source = native ? adopted : secondAdopted;
        submission = native
          ? {
              version: 2,
              id: nativeId,
              selection: {
                driver: 'native-goal',
                instruction: input.text.trim(),
                feedbackContinuation: {
                  feedback: source.nextAction.feedbackId,
                  selection: source.nextAction.selection,
                },
              },
            }
          : {
              id: randomUUID(),
              instruction: input.text.trim(),
              feedback: source.nextAction.feedbackId,
              feedbackSelection: source.nextAction.selection,
            };
        await route.fulfill({
          json: {
            state: 'ready',
            driver: native ? 'native-goal' : 'host-turn',
            feedbackContext: {
              adoptionId: source.id,
              feedbackId: source.nextAction.feedbackId,
              selection: source.nextAction.selection,
              kind: native ? 'native-goal-feedback' : 'feedback-handoff',
            },
            submission,
            submitUrl: apiBase + (native ? '/deliveries' : '/host-turns'),
          },
        });
      });
      await page.route('**' + apiBase + '/deliveries', async (route) => {
        protocolCounts.nativeStarts = ++nativeStarts;
        assert.deepEqual(route.request().postDataJSON(), submission);
        await route.abort('failed');
      });
      await page.route('**' + apiBase + '/deliveries/' + nativeId, async (route) =>
        route.fulfill({ json: nativeRecord() }),
      );
      await page.route('**' + apiBase + '/deliveries/' + nativeId + '/observe', async (route) =>
        route.fulfill({ json: nativeRecord() }),
      );
      await page.route('**' + apiBase + '/deliveries/' + nativeId + '/reply', async (route) => {
        protocolCounts.nativeReplies = ++nativeReplies;
        const value = route.request().postDataJSON();
        assert.equal(value.requestDigest, digest);
        assert.equal(value.request, pending.request);
        assert.equal(value.turn, pending.turn);
        assert.equal(value.basisDigest, pending.basisDigest);
        assert.deepEqual(value.answers, { detail: 'A concise keyboard example' });
        await route.abort('failed');
      });
      await page.route('**' + apiBase + '/results?delivery=' + nativeId, async (route) =>
        route.fulfill({
          json: {
            nativeGoal: {
              delivery: nativeId,
              threadId: 'native-thread',
              goalIdentityDigest: goalDigest,
              historyComplete: true,
              turns: [],
            },
          },
        }),
      );
      await page.route('**' + apiBase + '/host-turns', async (route) => {
        protocolCounts.hostStarts = ++hostStarts;
        const value = route.request().postDataJSON();
        await route.fulfill({
          json: {
            state: 'completed',
            connected: false,
            requestDigest: sha256(stable(value)),
            request: { taskId: 'change', input: value },
            pending: [],
            output: { messages: [] },
          },
        });
      });
      await page.route('**' + apiBase + '/host-turns/*', async (route) =>
        route.fulfill({
          json: {
            state: 'completed',
            connected: false,
            requestDigest: sha256(stable(submission)),
            request: { taskId: 'change', input: submission },
            pending: [],
            output: { messages: [] },
          },
        }),
      );
      await page.goto(
        review.origin + '/app/work/change?adoption=' + adopted.id + new URL(review.url).hash,
        { waitUntil: 'networkidle' },
      );
      await page.getByRole('heading', { name: '正在处理团队反馈', exact: true }).waitFor();
      await page
        .getByLabel('本次工作要求', { exact: true })
        .fill('Repair the exact original document.');
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find((value) => value.endsWith(':continue:change'));
        const value = JSON.parse(localStorage.getItem(key));
        value.selection = { session: 'old-unrelated-session', allowLoad: true, source: 'main' };
        localStorage.setItem(key, JSON.stringify(value));
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page
        .locator('.work-composer')
        .getByRole('button', { name: '继续处理', exact: true })
        .click();
      await page
        .locator('[data-delivery-id="' + nativeId + '"][data-delivery-state="unknown"]')
        .waitFor();
      assert.equal(previews[0].teamFeedbackAdoption, adopted.id);
      assert.equal(previews[0].session, undefined);
      assert.equal(previews[0].allowLoad, undefined);
      assert.equal(nativeStarts, 1);
      assert.equal(hostStarts, 0);
      assert.equal(
        await page.getByRole('button', { name: '结束本次反馈处理', exact: true }).count(),
        0,
      );
      await refreshNativeProgress();
      await page.reload({ waitUntil: 'networkidle' });
      await page
        .locator('[data-delivery-id="' + nativeId + '"][data-delivery-state="unknown"]')
        .waitFor();
      assert.equal(nativeStarts, 1);
      phase = 'awaiting-decision';
      await refreshNativeProgress();
      await page.getByText('Which example should be included?', { exact: true }).waitFor();
      await page
        .getByRole('textbox', { name: 'Which example should be included?' })
        .fill('A concise keyboard example');
      await page.getByRole('button', { name: '提交回答', exact: true }).click();
      await page.getByRole('button', { name: '查看答复结果', exact: true }).waitFor();
      assert.equal(nativeReplies, 1);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '提交回答', exact: true }).waitFor();
      assert.equal(
        await page.getByRole('button', { name: '提交回答', exact: true }).isDisabled(),
        true,
      );
      assert.equal(nativeReplies, 1);
      phase = 'awaiting-review';
      await refreshNativeProgress();
      await page.getByRole('button', { name: '结束本次反馈处理', exact: true }).click();
      await page.waitForURL(
        (url) => url.pathname === '/app/work/change' && !url.searchParams.has('adoption'),
      );
      assert.equal(
        await page.getByRole('heading', { name: '正在处理团队反馈', exact: true }).count(),
        0,
      );
      assert.equal(nativeStarts, 1);
      assert.equal(nativeReplies, 1);
      await page.goto(review.origin + '/app/work/change?adoption=' + secondAdopted.id, {
        waitUntil: 'networkidle',
      });
      await page.getByRole('heading', { name: '正在处理团队反馈', exact: true }).waitFor();
      await page
        .getByLabel('需求进展', { exact: true })
        .getByText('Second reviewer request for the same document.', { exact: true })
        .waitFor();
      await page.getByLabel('本次工作要求', { exact: true }).fill('Handle the second feedback.');
      await page
        .locator('.work-composer')
        .getByRole('button', { name: '继续处理', exact: true })
        .click();
      // A legacy host-turn preview is not a valid continuous-delivery response.
      // Reject it rather than dispatching a different execution mechanism.
      const progress = page.getByLabel('需求进展', { exact: true });
      await progress.getByText('操作尚未完成，输入已保留。', { exact: true }).first().waitFor();
      assert.equal(previews.at(-1).teamFeedbackAdoption, secondAdopted.id);
      assert.equal(hostStarts, 0);
      assert.equal(nativeStarts, 1);
      assert.equal(
        await page.getByLabel('本次工作要求', { exact: true }).inputValue(),
        'Handle the second feedback.',
      );
      assert.equal(
        await progress.getByRole('button', { name: '结束本次反馈处理', exact: true }).count(),
        0,
      );
      blocked = true;
      await page
        .locator('.work-composer')
        .getByRole('button', { name: '继续处理', exact: true })
        .click();
      await progress
        .getByText('这条修改暂时还不能开始。你的反馈已保留，请先查看当前进展和待处理事项。', {
          exact: true,
        })
        .first()
        .waitFor();
      assert.equal(previews.at(-1).teamFeedbackAdoption, secondAdopted.id);
      assert.equal(protocolCounts.blockedPreviews, 1);
      assert.equal(nativeStarts, 1);
      assert.equal(hostStarts, 0);
      assert.equal(nativeReplies, 1);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: '正在处理团队反馈', exact: true }).waitFor();
      assert.equal(
        await page.getByLabel('本次工作要求', { exact: true }).inputValue(),
        'Handle the second feedback.',
      );
      assert.equal(nativeStarts, 1);
      assert.equal(hostStarts, 0);
      await page.screenshot({ path: join(artifacts, '05-feedback-blocked.png'), fullPage: true });
      await protocolContext.close();
      page = previousPage;
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(executionPosts, [], 'Real stores never dispatched a host turn or delivery');
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        steps,
        pageErrors: errors,
        publicationPosts: publications.length,
        adoptionPosts: adoptions.length,
        realExecutionPosts: executionPosts,
        executionProtocolCounts: protocolCounts,
        limitation:
          'Synthetic browser and execution-protocol fixtures; no live users or model acceptance',
      },
      null,
      2,
    ),
  );
  console.log('SHARING_BROWSER_REPORT ' + join(artifacts, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  if (team) await team.close();
  await Promise.all([root, store].map((path) => rm(path, { recursive: true, force: true })));
}
