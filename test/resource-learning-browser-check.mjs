// Actual Workbench, real local assertions, and explicit retrospective and
// publication recovery. No model, telemetry or external services.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, json } from './helpers.mjs';
const [, , playwright, evidence, distribution = fileURLToPath(new URL('../', import.meta.url))] =
  process.argv;
if (!playwright || !evidence)
  throw Error('Pass Playwright, dedicated evidence directory and optional installed package.');
await mkdir(evidence, { recursive: true, mode: 0o700 });
const artifacts = await realpath(evidence),
  packageRoot = await realpath(distribution);
const { chromium } = createRequire(import.meta.url)(resolve(playwright));
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const { createProductResource, readProductResourceDetail, readProductResourceHistory } =
  await fromPackage('product-catalog');
const { captureProductResource } = await fromPackage('product-resource-adapters');
const { previewMaterialAdoption, decideProductMaterial, readProductMaterial } =
  await fromPackage('product-materials');
const { listResourceReviews, readResourceReview } = await fromPackage('resource-learning');
const { openWorkspace } = await fromPackage('workspace');
const { verify } = await fromPackage('verify');
const root = await realpath(
  await fixture((c) => {
    c.checks = [
      {
        id: 'boundary',
        source: 'main',
        description: 'Check real boundary assertions',
        command: [process.execPath, 'src/check.mjs'],
        result: { format: 'junit', from: 'stdout', minTests: 2 },
      },
    ];
  }),
);
const contractFile = join(root, 'clinx/tasks/change/contract.json');
await writeFile(
  join(root, 'src/check.mjs'),
  'import assert from \'node:assert/strict\';\nassert.equal(2>0,true);assert.equal(0>0,false);console.log(\'<testsuite tests="2" name="Boundary"><testcase name="positive"/><testcase name="zero"/></testsuite>\');\n',
);
await json(contractFile, {
  ...JSON.parse(await readFile(contractFile, 'utf8')),
  obligations: [
    {
      id: 'behavior',
      description: 'Verify original boundary assertions',
      claims: ['local'],
      checks: ['boundary'],
    },
  ],
});
const inputs = [
  'dist/resource-learning.js',
  'dist/product-catalog.js',
  'dist/product-material-routes.js',
  'dist/product/resource-learning.js',
  'dist/product/business-source.js',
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
const beforeInputs = await hashes(),
  steps = [],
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
try {
  const resource = (
    await createProductResource(root, {
      requestId: randomUUID(),
      resource: {
        type: 'skill',
        name: '边界检查方法',
        description: '检查真实边界。',
        skillName: 'boundary-review',
        content: 'Check positive stock. Read [guide](references/guide.md).',
        skillFiles: [
          {
            path: 'references/guide.md',
            dataBase64: Buffer.from('Original boundary guide.\n').toString('base64'),
          },
        ],
        defaultUse: 'method',
      },
    })
  ).resource;
  const detail = await readProductResourceDetail(root, resource.id);
  const snapshot = await captureProductResource(root, {
    id: randomUUID(),
    taskId: 'change',
    resourceId: resource.id,
    expectedRevision: 1,
    expectedDigest: detail.digest,
  });
  const adoption = await previewMaterialAdoption(root, 'change', snapshot.id, { useAs: 'method' });
  await decideProductMaterial(root, {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    decision: 'adopt',
    useAs: 'method',
    reason: 'Use the original fixture method.',
    expectedPreviewDigest: adoption.previewDigest,
  });
  const beforeContract = await readFile(contractFile);
  const proof = await verify(await openWorkspace(root), 'change');
  assert.equal(proof.verdict.decision, 'supported');
  review = await startReview(root, undefined, {
    locale: 'zh-CN',
    allowTaskWrites: true,
    allowWorkspaceSetup: true,
    allowChecks: true,
    allowFeedback: true,
    allowAttachments: true,
    allowCheckWrites: true,
    allowSourceRegistration: true,
    allowSourceRelocation: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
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
  await page.goto(review.origin + '/app/work/change', { waitUntil: 'networkidle' });
  try {
    await page.getByRole('button', { name: '目标与材料', exact: true }).click();
  } catch (error) {
    await page.screenshot({ path: join(artifacts, 'navigation-failure.png'), fullPage: true });
    console.log(
      'NAVIGATION',
      page.url().split('#')[0],
      (await page.locator('body').innerText()).slice(0, 6000),
    );
    throw error;
  }
  const card = page.locator('[data-adopted-material="' + snapshot.id + '"]');
  const proposed = 'Check positive and zero stock. Read [guide](references/guide.md).';
  let originalReview, originalPublication;
  await step(
    'fixed adopted resource offers explicit private review with no default inference of use',
    async () => {
      await card.getByRole('button', { name: '复盘资源使用', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByLabel('报告使用情况', { exact: true }).waitFor();
      assert.equal(
        await dialog.getByLabel('报告使用情况', { exact: true }).inputValue(),
        'unknown',
      );
      assert.equal(await dialog.getByLabel('报告效果', { exact: true }).isDisabled(), true);
      await dialog.getByLabel('报告使用情况', { exact: true }).selectOption('used');
      await dialog.getByLabel('报告效果', { exact: true }).selectOption('needs-improvement');
      await dialog
        .getByLabel('实际情况与复盘', { exact: true })
        .fill('本机复盘：当前方法缺少零库存边界提示。');
      await dialog.getByLabel('改进建议（可选）', { exact: true }).fill('增加零库存断言提示。');
      await dialog.getByRole('button', { name: '读取可关联的实际检查回执', exact: true }).click();
      const evidenceSelect = dialog.getByLabel('独立检查回执（可选）', { exact: true });
      await evidenceSelect.locator('option').nth(1).waitFor({ state: 'attached' });
      await evidenceSelect.selectOption({ index: 1 });
      await dialog.getByRole('button', { name: '预览复盘记录', exact: true }).click();
      await dialog.getByText('固定版本复盘 · v1', { exact: true }).waitFor();
      assert.equal(
        await dialog.getByRole('button', { name: '确认保存复盘', exact: true }).isDisabled(),
        true,
      );
      assert.equal((await listResourceReviews(root, 'change')).items.length, 0);
      assert.deepEqual(await readFile(contractFile), beforeContract);
      await page.screenshot({
        path: join(artifacts, 'resource-review-preview.png'),
        fullPage: true,
      });
    },
  );
  await step(
    'lost review response recovers original exact record without duplicating or changing the task',
    async () => {
      const dialog = page.getByRole('dialog').last();
      let intercepted = 0;
      const pattern = '**/api/product/materials/resource-reviews/apply';
      const lose = async (route) => {
        intercepted++;
        originalReview = route.request().postDataJSON().review;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await page.route(pattern, lose);
      await dialog
        .getByLabel('已核对固定版本及事实陈述，确认保存本机复盘', { exact: true })
        .check();
      await dialog.getByRole('button', { name: '确认保存复盘', exact: true }).click();
      await dialog.getByRole('button', { name: '核对原复盘结果', exact: true }).waitFor();
      assert.equal(intercepted, 1);
      assert.equal((await listResourceReviews(root, 'change')).items.length, 1);
      await page.unroute(pattern, lose);
      await dialog.getByRole('button', { name: '核对原复盘结果', exact: true }).click();
      await dialog
        .getByText('已核对原复盘回执。它是报告，不是实际调用或提效证明。', { exact: true })
        .waitFor();
      assert.equal(
        (await readResourceReview(root, 'change', originalReview.id)).record.trust,
        'reported-use-not-attested',
      );
      assert.deepEqual(await readFile(contractFile), beforeContract);
    },
  );
  await step(
    'explicit improvement compares historical, current and candidate bytes; preview alone never publishes',
    async () => {
      const dialog = page.getByRole('dialog').last();
      await dialog.getByRole('button', { name: '审阅并改进本机资源', exact: true }).click();
      const improve = page.getByRole('dialog').last();
      await improve.getByLabel('候选资源正文', { exact: true }).fill(proposed);
      await improve.getByRole('button', { name: '预览改进版本', exact: true }).click();
      await improve.getByText('核对版本变更 v1 → v2', { exact: true }).waitFor();
      assert.equal((await readProductResourceDetail(root, resource.id)).resource.revision, 1);
      assert.equal(
        await improve.getByRole('button', { name: '确认发布本机新版本', exact: true }).isDisabled(),
        true,
      );
      await improve.getByText('原复盘所用 v1', { exact: true }).click();
      await improve.getByText('拟保存的新正文', { exact: true }).click();
      await page.screenshot({
        path: join(artifacts, 'resource-improvement-preview.png'),
        fullPage: true,
      });
    },
  );
  await step(
    'lost publication response recovers a single new version and preserves historical adoption',
    async () => {
      const dialog = page.getByRole('dialog').last();
      const pattern = '**/api/product/materials/resource-improvement/apply';
      let intercepted = 0;
      const lose = async (route) => {
        intercepted++;
        originalPublication = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await page.route(pattern, lose);
      await dialog
        .getByLabel('已核对原版本、当前版本及候选正文，确认保存新版本', { exact: true })
        .check();
      await dialog.getByRole('button', { name: '确认发布本机新版本', exact: true }).click();
      await dialog.getByRole('button', { name: '核对原改进结果', exact: true }).waitFor();
      assert.equal(intercepted, 1);
      const current = await readProductResourceDetail(root, resource.id);
      assert.equal(current.resource.revision, 2);
      assert.equal(current.resource.content, proposed);
      assert.equal(JSON.stringify(current.resource).includes(originalReview.note), false);
      await page.unroute(pattern, lose);
      await dialog.getByRole('button', { name: '核对原改进结果', exact: true }).click();
      await dialog
        .getByText('改进已作为资源第 2 版保存。历史任务不会被更新。', { exact: true })
        .waitFor();
      assert.deepEqual(
        (await readProductResourceHistory(root, resource.id)).items.map((x) => x.revision),
        [2, 1],
      );
      assert.deepEqual(await readFile(contractFile), beforeContract);
      assert.equal((await readProductMaterial(root, snapshot.id)).origin.revision, 1);
      assert.ok(originalPublication.requestId);
      await assert.rejects(stat(join(root, '.agents/skills/boundary-review')), { code: 'ENOENT' });
      await page.screenshot({
        path: join(artifacts, 'resource-improvement-recovered.png'),
        fullPage: true,
      });
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(await hashes(), beforeInputs);
} catch (error) {
  failure = error;
} finally {
  await clean('Chrome', async () => {
    if (browser) await browser.close();
  });
  await clean('Workbench', async () => {
    if (review) await review.stop();
  });
  await clean('synthetic workspace', () => rm(root, { recursive: true, force: true }));
  const report = {
    passed: !failure && steps.length === 4 && cleanup.every((x) => x.passed),
    packageRoot,
    inputs: beforeInputs,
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
