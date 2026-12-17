// Narrow real-HTTP navigation regression. Pass an existing Playwright installation.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { initTeamStore, addTeamMember } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { uploadProductTeamArtifact } from '../dist/product-team-artifacts.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = resolve('.clinx/product-browser-acceptance/team-navigation');
await mkdir(artifacts, { recursive: true });
await rm(join(artifacts, 'failure.png'), { force: true });
const root = await mkdtemp(join(tmpdir(), 'clinx-team-navigation-'));
const steps = [];
const errors = [];
let server;
let browser;
let page;
async function step(name, operation) {
  try {
    await operation();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({ name, passed: false, error: error.message });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function activeNav(key) {
  assert.deepEqual(
    await page
      .locator('.sidebar [data-nav][aria-current="page"]')
      .evaluateAll((items) => items.map((item) => item.dataset.nav)),
    [key],
  );
  assert.equal(await page.locator('.sidebar [data-nav].active').count(), 1);
}
try {
  await initTeamStore(root, { name: '导航验收团队' });
  const member = await addTeamMember(root, {
    id: randomUUID(),
    name: '导航验收成员',
    role: 'maintainer',
  });
  const bytes = Buffer.from('# 交付原件\n\n用于核对真实附件阅读页的导航语义。\n');
  const saved = await uploadProductTeamArtifact(root, member.credential, {
    requestId: randomUUID(),
    name: 'navigation-delivery.md',
    mediaType: 'text/markdown',
    bytes,
  });
  server = await startTeamServer(root, { port: 0 });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.origin + saved.artifact.href, { waitUntil: 'networkidle' });
  await page.getByLabel('访问凭据', { exact: true }).fill(member.credential);
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await step(
    'artifact reader belongs to requirements and exposes a delivery breadcrumb',
    async () => {
      await page.getByRole('heading', { name: 'navigation-delivery.md', exact: true }).waitFor();
      await page.locator('.reader pre').waitFor();
      assert.equal(await page.locator('.reader pre').textContent(), bytes.toString('utf8'));
      await activeNav('work');
      assert.equal(
        await page.locator('.breadcrumbs').getByText('成员与设置', { exact: true }).count(),
        0,
      );
      assert.equal(
        await page
          .locator('.breadcrumbs')
          .getByRole('link', { name: '需求', exact: true })
          .getAttribute('href'),
        server.origin + '/app/team/requirements',
      );
      await page.locator('.breadcrumbs').getByText('交付原件', { exact: true }).waitFor();
      assert.equal(await page.title(), 'navigation-delivery.md · clinx');
      await page.screenshot({
        path: join(artifacts, '01-artifact-navigation.png'),
        fullPage: true,
      });
    },
  );
  await step('members activate settings only at the explicit members destination', async () => {
    await page.getByRole('link', { name: '成员与设置', exact: true }).click();
    await page.getByRole('heading', { name: '成员与权限', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/app/team');
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'members');
    await activeNav('settings');
    await page.locator('.breadcrumbs').getByText('成员与设置', { exact: true }).waitFor();
    await page.screenshot({ path: join(artifacts, '02-members-navigation.png'), fullPage: true });
  });
  await step(
    'team root and requirement entry remain requirements and members query cannot swallow artifact routes',
    async () => {
      await page.getByRole('link', { name: '全部需求', exact: true }).click();
      await page.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
      await activeNav('work');
      for (const path of ['/app/team', '/app/team/requirements?tab=all']) {
        await page.goto(server.origin + path, { waitUntil: 'networkidle' });
        await page.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
        await activeNav('work');
        await page.locator('.breadcrumbs').getByText('需求', { exact: true }).waitFor();
      }
      await page.goto(server.origin + saved.artifact.href + '?tab=members', {
        waitUntil: 'networkidle',
      });
      await page.getByRole('heading', { name: 'navigation-delivery.md', exact: true }).waitFor();
      await activeNav('work');
      await page.locator('.breadcrumbs').getByText('交付原件', { exact: true }).waitFor();
      await page.locator('.breadcrumbs').getByRole('link', { name: '需求', exact: true }).click();
      await page.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
      await activeNav('work');
      await page.screenshot({
        path: join(artifacts, '03-requirements-navigation.png'),
        fullPage: true,
      });
      assert.deepEqual(errors, []);
    },
  );
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify({ steps, pageErrors: errors }, null, 2) + '\n',
  );
  console.log('NAVIGATION_ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
