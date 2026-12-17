// Actual browser journey with a local synthetic Git repository. No model,
// remote provider, account credentials, or execution of source scripts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture } from './helpers.mjs';
import { newGitFixture, skillPath, entryText, guideText } from './git-skill-fixture.mjs';

const [, , playwright, evidence, distribution = fileURLToPath(new URL('../', import.meta.url))] =
  process.argv;
if (!playwright || !evidence)
  throw new Error('Pass Playwright, evidence directory and optional installed package root.');
await mkdir(evidence, { recursive: true, mode: 0o700 });
const artifacts = await realpath(evidence),
  packageRoot = await realpath(distribution);
const { chromium } = createRequire(import.meta.url)(resolve(playwright));
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const { readProductResourceDetail, readProductResourceHistory, listProductResources } =
  await fromPackage('product-catalog');
const { exportResourceSkill } = await fromPackage('product-resource-adapters');
const root = await realpath(await fixture()),
  f = await newGitFixture(dirname(root));
const inputs = [
  'dist/git-skill-source.js',
  'dist/skill-entry.js',
  'dist/product-catalog.js',
  'dist/product-catalog-routes.js',
  'dist/product/catalog.js',
  'dist/product-resource-skill.js',
];
const hashes = async () =>
  Object.fromEntries(
    await Promise.all(
      inputs.map(async (path) => [
        path,
        createHash('sha256')
          .update(await readFile(join(packageRoot, path)))
          .digest('hex'),
      ]),
    ),
  );
const before = await hashes();
const steps = [],
  errors = [],
  external = [],
  cleanup = [];
let review, browser, failure;
const step = async (name, fn) => {
  await fn();
  steps.push({ name, passed: true });
  console.log('PASS ' + name);
};
const clean = async (name, fn) => {
  try {
    await fn();
    cleanup.push({ name, passed: true });
  } catch (error) {
    cleanup.push({ name, passed: false, error: String(error) });
  }
};
const missing = (path) => assert.rejects(stat(join(root, path)), { code: 'ENOENT' });
const fill = async (dialog, commit, create = true) => {
  await dialog.getByLabel('本地 Git 仓库目录', { exact: true }).fill(f.repository);
  await dialog.getByLabel('完整提交 SHA', { exact: true }).fill(commit);
  if (create) await dialog.getByLabel('仓库内技能目录', { exact: true }).fill(skillPath);
};
const applyPath = '/api/product/resources/git-import/apply';
try {
  review = await startReview(root, undefined, {
    locale: 'zh-CN',
    allowWorkspaceSetup: true,
    allowTaskWrites: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === review.origin || ['blob:', 'data:'].includes(url.protocol))
      await route.continue();
    else {
      external.push(url.origin);
      await route.abort();
    }
  });
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });
  await page.goto(review.origin + '/app/resources', { waitUntil: 'networkidle' });
  let resourceId;
  await step(
    'preview an exact old Git commit, review original files, and persist only after explicit confirmation',
    async () => {
      await page.getByRole('button', { name: '从 Git 导入技能', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await fill(dialog, f.v1);
      await dialog.getByRole('button', { name: '预览 Git 技能', exact: true }).click();
      const confirm = dialog.getByLabel(
        '已核对准确提交、完整文件与使用权，确认保存到本机资源目录',
        { exact: true },
      );
      await confirm.waitFor();
      assert.equal(
        await dialog.getByRole('button', { name: '确认导入资源', exact: true }).isDisabled(),
        true,
      );
      await dialog.getByText(/^SKILL\.md · /).click();
      assert.match(
        await dialog.getByLabel('SKILL.md 原始内容', { exact: true }).inputValue(),
        /# Fixture method 1/,
      );
      await dialog.getByText(/^references\/guide\.md · /).click();
      assert.equal(
        await dialog.getByLabel('references/guide.md 原始内容', { exact: true }).inputValue(),
        guideText(),
      );
      assert.equal((await listProductResources(root)).items.length, 0);
      await missing('.agents/skills/fixture-review');
      await page.screenshot({ path: join(artifacts, 'git-import-preview.png'), fullPage: true });
      await confirm.check();
      await dialog.getByRole('button', { name: '确认导入资源', exact: true }).click();
      await page.waitForURL('**/app/resources/*');
      resourceId = (await listProductResources(root)).items[0].id;
      assert.ok(resourceId);
      const saved = await readProductResourceDetail(root, resourceId);
      assert.equal(saved.resource.revision, 1);
      assert.equal(saved.resource.gitSkillSource.commit, f.v1);
      assert.equal(saved.resource.gitSkillSource.header + saved.resource.content, entryText());
      await missing('.agents/skills/fixture-review');
    },
  );
  await step(
    'imported package bytes are read-only in the metadata editor and Git origin stays visible',
    async () => {
      await page.getByRole('button', { name: '编辑资源', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByLabel('名称', { exact: true }).fill('Reviewed Git fixture');
      assert.equal(await dialog.getByLabel('资源类型', { exact: true }).isDisabled(), true);
      assert.equal(
        await dialog.getByLabel('内容与使用说明', { exact: true }).evaluate((el) => el.readOnly),
        true,
      );
      assert.equal(
        await dialog.getByLabel('解决什么问题', { exact: true }).evaluate((el) => el.readOnly),
        true,
      );
      await dialog.getByRole('button', { name: '保存修改', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      const saved = await readProductResourceDetail(root, resourceId);
      assert.equal(saved.resource.name, 'Reviewed Git fixture');
      assert.equal(saved.resource.revision, 2);
      assert.equal(saved.resource.gitSkillSource.header + saved.resource.content, entryText());
      await page.getByText(/^Git 来源 · /).waitFor();
    },
  );
  await step(
    'refresh the same resource from v2 and recover the original committed receipt after a lost response',
    async () => {
      await page.getByRole('button', { name: '更新 Git 技能版本', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await fill(dialog, f.v2, false);
      await dialog.getByRole('button', { name: '预览 Git 技能', exact: true }).click();
      const confirm = dialog.getByLabel(
        '已核对准确提交、完整文件与使用权，确认保存到本机资源目录',
        { exact: true },
      );
      await confirm.waitFor();
      await dialog.getByText(/^SKILL\.md · /).click();
      assert.match(
        await dialog.getByLabel('SKILL.md 原始内容', { exact: true }).inputValue(),
        /# Fixture method 2/,
      );
      assert.equal((await readProductResourceDetail(root, resourceId)).resource.revision, 2);
      let intercepted = 0,
        originalRequest;
      const routePattern = '**' + applyPath;
      const loseResponse = async (route) => {
        intercepted++;
        originalRequest = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await page.route(routePattern, loseResponse);
      await confirm.check();
      await dialog.getByRole('button', { name: '保存新资源版本', exact: true }).click();
      await dialog.getByRole('button', { name: '核对保存结果', exact: true }).waitFor();
      assert.equal(intercepted, 1);
      assert.ok(originalRequest.requestId);
      const saved = await readProductResourceDetail(root, resourceId);
      assert.equal(saved.resource.revision, 3);
      assert.equal(saved.resource.gitSkillSource.commit, f.v2);
      assert.equal(saved.resource.gitSkillSource.header + saved.resource.content, entryText(2));
      await page.unroute(routePattern, loseResponse);
      await dialog.getByRole('button', { name: '核对保存结果', exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector('[aria-label="项目与资料保存核对"]'),
      );
      assert.equal((await readProductResourceDetail(root, resourceId)).resource.revision, 3);
      assert.equal((await listProductResources(root)).items.length, 1);
      const history = await readProductResourceHistory(root, resourceId);
      assert.deepEqual(
        history.items.map((x) => x.revision),
        [3, 2, 1],
      );
      assert.equal(history.items[2].gitSkillSource.header + history.items[2].content, entryText());
      await page.screenshot({ path: join(artifacts, 'git-import-recovered.png'), fullPage: true });
    },
  );
  await step(
    'download the imported exact package from the real catalog; source and host remain unchanged',
    async () => {
      const saved = await readProductResourceDetail(root, resourceId);
      const expected = await exportResourceSkill(
        root,
        null,
        resourceId,
        saved.resource.revision,
        saved.digest,
      );
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: '下载技能包', exact: true }).click();
      const result = await download;
      assert.equal(await result.failure(), null);
      await result.saveAs(join(artifacts, 'fixture-review-v3.zip'));
      const bytes = await readFile(join(artifacts, 'fixture-review-v3.zip'));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256);
      assert.equal(await f.readWorking(), 'uncommitted working copy is not the selected package');
      assert.equal(f.git('rev-parse', 'HEAD'), f.v2);
      await missing('.agents/skills/fixture-review');
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(await hashes(), before);
} catch (error) {
  failure = error;
} finally {
  await clean('Chrome', async () => {
    if (browser) await browser.close();
  });
  await clean('Workbench', async () => {
    if (review) await review.stop();
  });
  await clean('synthetic Git and workspace', async () => {
    await rm(f.repository, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });
  const report = {
    passed: !failure && steps.length === 4 && cleanup.every((item) => item.passed),
    packageRoot,
    inputs: before,
    steps,
    errors,
    external,
    cleanup,
    nativeModelCalls: 0,
    failure: failure ? String(failure.stack ?? failure) : null,
  };
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}
