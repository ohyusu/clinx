// Manual real-browser acceptance with an already installed Playwright module.
// Creates only temporary synthetic workspaces and never starts a model or code command.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile, chmod, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  addTeamFeedback,
  changeTeamResponsibility,
} from '../dist/team-store.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { listTeamLinks } from '../dist/team-links.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const root = await realpath(await fixture());
const store = await realpath(await mkdtemp(join(tmpdir(), 'clinx-collaboration-team-')));
const artifacts = await realpath(await mkdtemp(join(tmpdir(), 'clinx-collaboration-browser-')));
const steps = [];
const errors = [];
let browser;
let page;
let review;
let team;
let connectionId;
let saves = 0;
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
      visibleText: page ? (await page.locator('body').innerText()).slice(0, 7000) : '',
    });
    if (page)
      await page
        .screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
        .catch(() => {});
    throw error;
  }
}
const detail = (id) => review.origin + '/app/team/work/' + connectionId + '/' + id;
async function openLinkEditor(id) {
  await page.goto(detail(id), { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: '接入本地工作', exact: true }).click();
  return page.getByRole('dialog');
}
async function continueAssociatedWork(requirementId, expectedTaskId) {
  await page.waitForURL(
    (url) =>
      url.pathname === new URL(detail(requirementId)).pathname &&
      Boolean(url.searchParams.get('localTask')) &&
      Boolean(url.searchParams.get('localLink')),
  );
  const saved = (await listTeamLinks(root)).records.find(
    (item) => item.requirementId === requirementId,
  );
  assert.equal(saved?.state, 'saved');
  const url = new URL(page.url());
  assert.equal(url.searchParams.get('localLink'), saved.id);
  assert.equal(url.searchParams.get('localTask'), saved.taskId);
  if (expectedTaskId) assert.equal(saved.taskId, expectedTaskId);
  await page.locator('[data-team-link="' + saved.id + '"]').waitFor();
  await assert.rejects(stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
  const work = page.getByRole('link', { name: '查看本地工作与历史', exact: true });
  assert.equal(
    new URL(await work.getAttribute('href'), review.origin).pathname,
    '/app/work/' + saved.taskId,
  );
  await work.click();
  await page.waitForURL((url) => url.pathname === '/app/work/' + saved.taskId);
}
try {
  await initTeamStore(store, { name: 'Collaboration acceptance team' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Browser author',
    role: 'contributor',
  });
  for (const [id, title] of [
    ['new-work', 'Shared delivery agreement'],
    ['existing-work', 'Existing local work association'],
    ['unknown-save', 'Recover original local association'],
  ]) {
    await createTeamRequirement(store, author.credential, {
      requestId: randomUUID(),
      requirement: {
        id,
        title,
        outcome: 'Deliver a readable implementation with a verifiable original agreement.',
        acceptance: [
          'A reviewer can inspect the exact result.',
          'A developer can continue the associated local task.',
        ],
      },
    });
  }
  await changeTeamResponsibility(store, author.credential, 'new-work', {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'Browser fixture ownership' },
  });
  await addTeamFeedback(store, author.credential, 'new-work', {
    requestId: randomUUID(),
    expectedRevision: 2,
    feedback: {
      requirementRevision: 1,
      text: 'Please keep keyboard interactions in the delivery scope.',
    },
  });
  team = await startTeamServer(store);
  const credentialPath = join(root, '.browser-member-credential');
  await writeFile(credentialPath, author.credential, { mode: 0o600 });
  await chmod(credentialPath, 0o600);
  const connectionInput = {
    id: randomUUID(),
    name: 'Browser team connection',
    origin: team.origin,
    credentialFile: credentialPath,
    allowLoopback: true,
  };
  const preview = await previewTeamConnection(root, connectionInput);
  await saveTeamConnection(root, connectionInput, preview.digest);
  connectionId = connectionInput.id;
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
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/team/links')
      saves++;
  });
  await page.goto(
    review.origin + '/app/team/work?connectionId=' + connectionId + new URL(review.url).hash,
    { waitUntil: 'networkidle' },
  );
  await step(
    'connected team list and detail expose real agreement, owner and feedback',
    async () => {
      await page.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
      await page.getByRole('link', { name: 'Shared delivery agreement', exact: true }).click();
      await page.getByRole('heading', { name: 'Shared delivery agreement', exact: true }).waitFor();
      const context = page.getByLabel('团队上下文与本地工作', { exact: true });
      await context.getByRole('heading', { name: 'Browser author', exact: true }).waitFor();
      await context.getByText('需求负责人', { exact: true }).waitFor();
      await page.getByRole('link', { name: '反馈', exact: true }).click();
      await page
        .getByText('Please keep keyboard interactions in the delivery scope.', { exact: true })
        .waitFor();
      await page.screenshot({ path: join(artifacts, '01-team-detail.png'), fullPage: true });
    },
  );
  await step(
    'explicit source preview creates a design task and continues it without execution',
    async () => {
      const dialog = await openLinkEditor('new-work');
      await dialog.getByRole('checkbox').first().check();
      await dialog.getByRole('button', { name: '查看接入内容', exact: true }).click();
      await dialog.getByRole('heading', { name: '团队验收标准', exact: true }).waitFor();
      await dialog.getByText('A reviewer can inspect the exact result.', { exact: true }).waitFor();
      await page.screenshot({ path: join(artifacts, '02-source-preview.png'), fullPage: true });
      await dialog.getByRole('button', { name: '确认接入并继续', exact: true }).click();
      await continueAssociatedWork('new-work');
      const links = await listTeamLinks(root);
      const saved = links.records.find((item) => item.requirementId === 'new-work');
      assert.equal(saved.state, 'saved');
      assert.equal(saved.task.mode, 'design');
      assert.equal(saved.task.intake.state, 'needs-review');
      assert.deepEqual(saved.task.sources, ['main']);
      await assert.rejects(stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
      await page.goto(detail('new-work'), { waitUntil: 'networkidle' });
      await page.getByRole('link', { name: '查看本地工作与历史', exact: true }).waitFor();
      await page.getByRole('button', { name: '核对并采纳需求', exact: true }).waitFor();
      assert.equal(
        await page.getByRole('button', { name: '接入本地工作', exact: true }).count(),
        0,
      );
    },
  );
  await step(
    'existing local work is selected by title and preserves its original contract',
    async () => {
      const dialog = await openLinkEditor('existing-work');
      await dialog.getByLabel('接入方式', { exact: true }).selectOption('existing');
      await dialog
        .getByLabel('已有工作', { exact: true })
        .selectOption({ label: 'Fixture change' });
      await dialog.getByRole('button', { name: '查看接入内容', exact: true }).click();
      await dialog.getByRole('button', { name: '确认接入并继续', exact: true }).click();
      await continueAssociatedWork('existing-work', 'change');
      const links = await listTeamLinks(root);
      const saved = links.records.find((item) => item.requirementId === 'existing-work');
      assert.equal(saved.taskId, 'change');
      assert.equal(saved.task.title, 'Fixture change');
      assert.equal(saved.mode, 'existing');
    },
  );
  await step(
    'lost save response is reconciled by original link without another creation',
    async () => {
      const before = saves;
      const dialog = await openLinkEditor('unknown-save');
      await dialog.getByRole('checkbox').first().check();
      await dialog.getByRole('button', { name: '查看接入内容', exact: true }).click();
      const drop = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await route.fetch();
        await route.abort('failed');
      };
      await page.route('**/api/team/links', drop);
      await dialog.getByRole('button', { name: '确认接入并继续', exact: true }).click();
      await dialog.getByRole('heading', { name: '本地接入等待确认', exact: true }).waitFor();
      await page.unroute('**/api/team/links', drop);
      await dialog.getByRole('button', { name: '核对接入结果', exact: true }).click();
      await continueAssociatedWork('unknown-save');
      assert.equal(saves, before + 1);
      assert.equal(
        (await listTeamLinks(root)).records.filter((item) => item.requirementId === 'unknown-save')
          .length,
        1,
      );
    },
  );
  await step(
    'reserved local link resumes the same task and produces no duplicate association',
    async () => {
      const saved = (await listTeamLinks(root)).records.find(
        (item) => item.requirementId === 'unknown-save',
      );
      await unlink(join(root, '.clinx/team-links', saved.id, 'record.json'));
      await page.goto(detail('unknown-save'), { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '核对接入结果', exact: true }).click();
      await page.getByRole('button', { name: '继续完成接入', exact: true }).click();
      await continueAssociatedWork('unknown-save', saved.taskId);
      const records = (await listTeamLinks(root)).records.filter(
        (item) => item.requirementId === 'unknown-save',
      );
      assert.equal(records.length, 1);
      assert.equal(records[0].state, 'saved');
      assert.equal(records[0].taskId, saved.taskId);
      await assert.rejects(stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
      assert.deepEqual(errors, []);
      await page.screenshot({ path: join(artifacts, '03-continued-work.png'), fullPage: true });
    },
  );
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify({ steps, pageErrors: errors, saves }, null, 2),
  );
  console.log('ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  if (team) await team.close();
  await rm(root, { recursive: true, force: true });
  await rm(store, { recursive: true, force: true });
}
