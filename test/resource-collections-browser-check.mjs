// Real installed-product browser journey. Original isolated fixtures only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture } from './helpers.mjs';
const [
  ,
  ,
  playwright,
  evidence,
  distribution = fileURLToPath(new URL('../', import.meta.url)),
  storage = 'files',
] = process.argv;
if (!['files', 'sqlite'].includes(storage))
  throw new Error('Select files or sqlite catalog storage.');
if (!playwright || !evidence)
  throw new Error('Pass Playwright, dedicated evidence and optional installed package.');
await mkdir(evidence, { recursive: true, mode: 0o700 });
const artifacts = await realpath(evidence),
  packageRoot = await realpath(distribution);
const { chromium } = createRequire(import.meta.url)(resolve(playwright));
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const {
  createProductResource,
  updateProductResource,
  listProductResources,
  previewLocalCatalogMigration,
  applyLocalCatalogMigration,
  readProductResourceDetail,
} = await fromPackage('product-catalog');
const { readResourceCollectionDecision } = await fromPackage('product-resource-collections');
const { readProductMaterial } = await fromPackage('product-materials');
const root = await realpath(await fixture()),
  contractFile = join(root, 'clinx/tasks/change/contract.json'),
  beforeContract = await readFile(contractFile);
const inputs = [
  'dist/product-resource-collections.js',
  'dist/product-materials.js',
  'dist/product-resource-adapters.js',
  'dist/product-catalog-storage.js',
  'dist/product-catalog.js',
  'dist/product/catalog.js',
  'dist/product/resource-adoption.js',
  'dist/schema.js',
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
let review, browser, failure, originalCatalog;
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
const make = async (resource) =>
  (await createProductResource(root, { requestId: randomUUID(), resource })).resource;
try {
  const skill = await make({
    type: 'skill',
    name: '资格核对技能',
    description: '核对实际业务边界。',
    skillName: 'eligibility-review',
    content: 'Read [guide](references/guide.md).',
    skillFiles: [
      {
        path: 'references/guide.md',
        dataBase64: Buffer.from('Exact original guide.\n').toString('base64'),
      },
    ],
    defaultUse: 'method',
  });
  const knowledge = await make({
    type: 'knowledge',
    name: '业务边界说明',
    description: '业务规则。',
    content: 'Only enabled items with stock are eligible.',
  });
  await make({
    type: 'service',
    name: '测试服务入口',
    description: 'Open original service.',
    url: 'https://example.invalid/service',
  });
  if (storage === 'sqlite') {
    const catalog = join(root, '.clinx/product-catalog');
    const transactions = join(catalog, 'transactions');
    const names = (await readdir(transactions)).sort();
    originalCatalog = {
      index: await readFile(join(catalog, 'index.json')),
      names,
      requests: await Promise.all(names.map((name) => readFile(join(transactions, name)))),
    };
    const preview = await previewLocalCatalogMigration(root);
    assert.equal(preview.summary.committed, 3);
    assert.equal((await applyLocalCatalogMigration(root, preview.migrationDigest)).state, 'sqlite');
  }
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
  let group, operation;
  await step(
    'create a reusable collection by choosing existing resources rather than duplicating their contents',
    async () => {
      await page.getByRole('button', { name: '创建能力组合', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByLabel('组合名称', { exact: true }).fill('日常研发能力');
      await dialog.getByLabel('适用说明', { exact: true }).fill('选择需要的资料和方法。');
      for (const name of ['资格核对技能', '业务边界说明', '测试服务入口'])
        await dialog.getByRole('button', { name: '添加 ' + name, exact: true }).click();
      await dialog.getByRole('button', { name: '保存能力组合', exact: true }).click();
      await page.waitForURL('**/app/resources/*');
      const found = (await listProductResources(root, { type: 'collection' })).items;
      assert.equal(found.length, 1);
      group = found[0];
      assert.equal(group.collectionMembers.length, 3);
      assert.equal((await listProductResources(root)).items.length, 4);
      assert.deepEqual(await readFile(contractFile), beforeContract);
    },
  );
  await step(
    'explicit subset selection previews exact members without saving snapshots or modifying the task',
    async () => {
      await page.getByRole('button', { name: '选择组合成员', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      const skillChoice = dialog.getByRole('checkbox', { name: '选用 资格核对技能', exact: true });
      const docChoice = dialog.getByRole('checkbox', { name: '选用 业务边界说明', exact: true });
      await skillChoice.waitFor();
      assert.equal(await skillChoice.isChecked(), false);
      await skillChoice.check();
      await docChoice.check();
      assert.equal(
        await dialog.getByRole('checkbox', { name: '选用 测试服务入口', exact: true }).isChecked(),
        false,
      );
      await dialog.getByLabel('组合目标工作', { exact: true }).selectOption('change');
      await dialog.getByRole('button', { name: '预览组合采用', exact: true }).click();
      await dialog.getByText('将一次采用 2 项固定版本', { exact: true }).waitFor();
      const confirm = dialog.getByLabel('已核对所选版本、用途及目标工作，确认一次采用', {
        exact: true,
      });
      assert.equal(await confirm.isChecked(), false);
      assert.equal(
        await dialog.getByRole('button', { name: '确认采用组合资料', exact: true }).isDisabled(),
        true,
      );
      assert.deepEqual(await readFile(contractFile), beforeContract);
      await assert.rejects(stat(join(root, '.clinx/product-materials/snapshots')), {
        code: 'ENOENT',
      });
      await page.screenshot({
        path: join(artifacts, 'collection-adoption-preview.png'),
        fullPage: true,
      });
    },
  );
  await step(
    'a lost HTTP response is recovered from the original receipt with one contract revision',
    async () => {
      const dialog = page.getByRole('dialog').last();
      let intercepted = 0;
      const pattern = '**/api/product/materials/collections/apply';
      const lose = async (route) => {
        intercepted++;
        operation = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await page.route(pattern, lose);
      await dialog
        .getByLabel('已核对所选版本、用途及目标工作，确认一次采用', { exact: true })
        .check();
      await dialog.getByRole('button', { name: '确认采用组合资料', exact: true }).click();
      await dialog.getByRole('button', { name: '核对原采用结果', exact: true }).waitFor();
      assert.equal(intercepted, 1);
      const current = JSON.parse(await readFile(contractFile, 'utf8'));
      assert.equal(current.context.length, 2);
      assert.deepEqual(
        current.context.map((ref) => ref.material.source.resourceId),
        [skill.id, knowledge.id],
      );
      assert.equal(
        (await readdir(join(root, 'clinx/tasks/change/revisions'))).filter((x) =>
          x.endsWith('.json'),
        ).length,
        1,
      );
      await page.unroute(pattern, lose);
      await dialog.getByRole('button', { name: '核对原采用结果', exact: true }).click();
      await dialog.getByText('已采用 2 项资料', { exact: true }).waitFor();
      const status = await readResourceCollectionDecision(root, operation.id);
      assert.equal(status.state, 'saved');
      assert.equal(status.receipt.executed, false);
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    },
  );
  await step(
    'collection editing and member archival preserve earlier task materials and do not install native files',
    async () => {
      await page.getByRole('button', { name: '编辑资源', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByLabel('组合名称', { exact: true }).fill('更新后的研发能力');
      await dialog.getByRole('button', { name: '移除 测试服务入口', exact: true }).click();
      await dialog.getByRole('button', { name: '保存组合修改', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      const updated = await readProductResourceDetail(root, group.id);
      assert.equal(updated.resource.revision, 2);
      assert.equal(updated.resource.collectionMembers.length, 2);
      await updateProductResource(root, skill.id, {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { status: 'archived' },
      });
      await page.getByRole('button', { name: '选择组合成员', exact: true }).click();
      const choose = page.getByRole('dialog').last(),
        archived = choose.getByRole('checkbox', { name: '选用 资格核对技能', exact: true });
      await archived.waitFor();
      assert.equal(await archived.isDisabled(), true);
      const old = await readProductMaterial(root, operation.members[0].snapshotId);
      assert.equal(old.origin.revision, 1);
      assert.equal(old.skillFiles.length, 1);
      await assert.rejects(stat(join(root, '.agents/skills/eligibility-review')), {
        code: 'ENOENT',
      });
      assert.equal(
        (await readdir(join(root, 'clinx/tasks/change/revisions'))).filter((x) =>
          x.endsWith('.json'),
        ).length,
        1,
      );
      await page.screenshot({
        path: join(artifacts, 'collection-archived-member.png'),
        fullPage: true,
      });
    },
  );
  if (originalCatalog) {
    const catalog = join(root, '.clinx/product-catalog');
    const transactions = join(catalog, 'transactions');
    assert.deepEqual(await readFile(join(catalog, 'index.json')), originalCatalog.index);
    assert.deepEqual((await readdir(transactions)).sort(), originalCatalog.names);
    assert.deepEqual(
      await Promise.all(originalCatalog.names.map((name) => readFile(join(transactions, name)))),
      originalCatalog.requests,
    );
    assert.equal((await previewLocalCatalogMigration(root)).state, 'sqlite');
  }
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
    catalogStorage: storage,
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
