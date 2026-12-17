// Real local Workbench and authenticated team server, two isolated identities.
// No external provider, actual credentials, source script or model execution.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, json } from './helpers.mjs';
const [, , playwright, evidence, distribution = fileURLToPath(new URL('../', import.meta.url))] =
  process.argv;
if (!playwright || !evidence)
  throw Error(
    'Pass Playwright, a dedicated evidence directory and optionally an installed package.',
  );
await mkdir(evidence, { recursive: true, mode: 0o700 });
const artifacts = await realpath(evidence),
  packageRoot = await realpath(distribution);
const { chromium } = createRequire(import.meta.url)(resolve(playwright));
const load = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await load('review');
const { initTeamStore, addTeamMember } = await load('team-store');
const { startTeamServer } = await load('team-server');
const { previewTeamConnection, saveTeamConnection } = await load('team-client');
const {
  createProductResource,
  readProductResourceDetail,
  readProductResourceHistory,
  listTeamResourceContributions,
} = await load('product-catalog');
const { captureProductResource } = await load('product-resource-adapters');
const { previewMaterialAdoption, decideProductMaterial, readProductMaterial } =
  await load('product-materials');
const { previewResourceReview, applyResourceReview } = await load('resource-learning');
const { inspectTeamResourceContribution } = await load('team-resource-contribution');
const root = await realpath(await fixture()),
  store = await mkdtemp(join(artifacts, 'team-')),
  secrets = await mkdtemp(join(artifacts, 'credentials-'));
const files = [
  'dist/team-resource-contribution.js',
  'dist/product-catalog.js',
  'dist/product-catalog-routes.js',
  'dist/product-material-routes.js',
  'dist/product/team-resource-contributions.js',
  'dist/product-ui.js',
];
const hashes = async () =>
  Object.fromEntries(
    await Promise.all(
      files.map(async (path) => [
        path,
        createHash('sha256')
          .update(await readFile(join(packageRoot, path)))
          .digest('hex'),
      ]),
    ),
  );
const before = await hashes(),
  steps = [],
  errors = [],
  external = [],
  cleanup = [];
let review, teamServer, browser, failure;
const credentials = [];
const scrub = (value) =>
  credentials.reduce(
    (s, secret) => s.split(secret).join('[fixture credential omitted]'),
    String(value),
  );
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
    cleanup.push({ name, passed: false, error: scrub(error) });
  }
};
try {
  const team = await initTeamStore(store, { name: '隔离团队验收' });
  const admin = await addTeamMember(store, { id: 'owner', name: '资源维护者', role: 'maintainer' });
  const contributor = await addTeamMember(store, {
    id: 'contributor',
    name: '贡献成员',
    role: 'contributor',
  });
  credentials.push(admin.credential, contributor.credential);
  const access = { mode: 'team', space: team.id, credential: admin.credential };
  const resource = (
    await createProductResource(
      store,
      {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: '资格核验方法',
          description: '核对真实业务边界。',
          skillName: 'boundary-review',
          content: 'Check positive stock. Read [guide](references/guide.md).',
          defaultUse: 'method',
          skillFiles: [
            {
              path: 'references/guide.md',
              dataBase64: Buffer.from('Original guide.\n').toString('base64'),
            },
          ],
        },
      },
      access,
    )
  ).resource;
  const detail = await readProductResourceDetail(store, resource.id, access);
  teamServer = await startTeamServer(store);
  const credentialFile = join(secrets, 'member.json');
  await json(credentialFile, contributor);
  await chmod(credentialFile, 0o600);
  const connectionInput = {
    id: randomUUID(),
    name: '原团队',
    origin: teamServer.origin,
    credentialFile,
    allowLoopback: true,
  };
  const cp = await previewTeamConnection(root, connectionInput);
  const connection = (await saveTeamConnection(root, connectionInput, cp.digest)).record;
  const snapshot = await captureProductResource(root, {
    id: randomUUID(),
    taskId: 'change',
    connectionId: connection.id,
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
    reason: 'Use the exact original resource.',
    expectedPreviewDigest: adoption.previewDigest,
  });
  const privateNote = 'PRIVATE_REVIEW_' + randomUUID();
  const privateSuggestion = 'PRIVATE_SUGGESTION_' + randomUUID();
  const report = {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    contentDigest: snapshot.contentDigest,
    reportedUse: 'unknown',
    assessment: 'unknown',
    note: privateNote,
    improvement: privateSuggestion,
  };
  const rp = await previewResourceReview(root, report);
  await applyResourceReview(root, { review: report, previewDigest: rp.previewDigest });
  const beforeContract = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  review = await startReview(root, undefined, {
    locale: 'zh-CN',
    allowTaskWrites: true,
    allowTeamWrites: true,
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
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(scrub(error.message)));
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (
        [review.origin, teamServer.origin].includes(u.origin) ||
        ['blob:', 'data:'].includes(u.protocol)
      )
        await route.continue();
      else {
        external.push(u.origin);
        await route.abort();
      }
    });
    return page;
  };
  const local = await open();
  await local.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });
  await local.goto(review.origin + '/app/work/change', { waitUntil: 'networkidle' });
  await local.getByRole('button', { name: '目标与材料', exact: true }).click();
  await local
    .locator('[data-adopted-material="' + snapshot.id + '"]')
    .getByRole('button', { name: '复盘资源使用', exact: true })
    .click();
  await local.getByRole('button', { name: '提交团队改进提案', exact: true }).click();
  const dialog = local.getByRole('dialog').last();
  const shared = '明确共享：增加零库存边界';
  const proposed = 'Check positive and zero stock. Read [guide](references/guide.md).';
  let selected;
  await step(
    'private local retrospective prepares a separately reviewed team payload with no automatic upload',
    async () => {
      await dialog.getByLabel('明确共享的改进说明', { exact: true }).waitFor();
      assert.equal(await dialog.getByLabel('明确共享的改进说明', { exact: true }).inputValue(), '');
      await dialog.getByLabel('明确共享的改进说明', { exact: true }).fill(shared);
      await dialog.getByLabel('候选团队资源正文', { exact: true }).fill(proposed);
      await dialog.getByRole('button', { name: '预览团队共享提案', exact: true }).click();
      await dialog.getByText('将提交给 隔离团队验收 · 贡献成员', { exact: true }).waitFor();
      assert.equal(
        await dialog.getByRole('button', { name: '确认提交团队提案', exact: true }).isDisabled(),
        true,
      );
      assert.equal(
        (await listTeamResourceContributions(store, resource.id, access)).items.length,
        0,
      );
      await local.screenshot({ path: join(artifacts, 'contribution-preview.png'), fullPage: true });
    },
  );
  await step(
    'lost local submission response is recovered from the original actual team proposal',
    async () => {
      const pattern = '**/api/product/materials/team-contributions/apply';
      let count = 0;
      const lose = async (route) => {
        count++;
        selected = route.request().postDataJSON().contribution;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await local.route(pattern, lose);
      await dialog.getByLabel('已核对共享内容与团队，明确确认提交提案', { exact: true }).check();
      await dialog.getByRole('button', { name: '确认提交团队提案', exact: true }).click();
      await dialog.getByRole('button', { name: '核对原团队提案', exact: true }).waitFor();
      assert.equal(count, 1);
      await local.unroute(pattern, lose);
      await dialog.getByRole('button', { name: '核对原团队提案', exact: true }).click();
      await dialog
        .getByText('已核对准确团队提案。提交本身不修改资源或执行技能。', { exact: true })
        .waitFor();
      const listed = await listTeamResourceContributions(store, resource.id, access);
      assert.equal(listed.items.length, 1);
      assert.deepEqual(listed.items[0].proposal.input, selected);
      for (const value of [
        privateNote,
        privateSuggestion,
        report.id,
        snapshot.id,
        root,
        contributor.credential,
      ])
        assert.equal(JSON.stringify(listed).includes(value), false);
      assert.equal(
        (await readProductResourceDetail(store, resource.id, access)).resource.revision,
        1,
      );
    },
  );
  const owner = await open();
  await owner.goto(
    teamServer.origin +
      '/app/resources/' +
      resource.id +
      '#token=' +
      encodeURIComponent(admin.credential),
    { waitUntil: 'networkidle' },
  );
  await step(
    'real authenticated maintainer reviews the exact candidate and explicitly accepts it',
    async () => {
      await owner.getByRole('button', { name: '团队改进提案', exact: true }).click();
      const d = owner.getByRole('dialog').last();
      await d.getByRole('button', { name: '审阅 ' + shared, exact: true }).click();
      await d.getByLabel('决定', { exact: true }).selectOption('accept');
      assert.equal(
        await d.getByRole('button', { name: '确认团队决定', exact: true }).isDisabled(),
        true,
      );
      await d.getByText('候选正文', { exact: true }).click();
      await owner.screenshot({ path: join(artifacts, 'maintainer-review.png'), fullPage: true });
      const pattern =
        '**/api/product/resources/' + resource.id + '/contributions/' + selected.id + '/decision';
      let count = 0;
      const lose = async (route) => {
        count++;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort('failed');
      };
      await owner.route(pattern, lose);
      await d.getByLabel('已核对原提案、基线及候选正文，确认此决定', { exact: true }).check();
      await d.getByRole('button', { name: '确认团队决定', exact: true }).click();
      await d.getByRole('button', { name: '核对原团队决定', exact: true }).waitFor();
      assert.equal(count, 1);
      await owner.unroute(pattern, lose);
      await d.getByRole('button', { name: '核对原团队决定', exact: true }).click();
      await d.getByText('已核对团队最终决定，不再次发送。', { exact: true }).waitFor();
      const changed = await readProductResourceDetail(store, resource.id, access);
      assert.equal(changed.resource.revision, 2);
      assert.equal(changed.resource.content, proposed);
      await owner.screenshot({ path: join(artifacts, 'maintainer-recovered.png'), fullPage: true });
    },
  );
  await step(
    'original contributor observes final decision; old task and historical bytes remain unchanged',
    async () => {
      await dialog.getByRole('button', { name: '核对团队决定', exact: true }).click();
      await dialog.getByText('已接受并生成新版本 · 基线 v1', { exact: true }).waitFor();
      assert.equal(
        (await inspectTeamResourceContribution(root, selected.id)).view.state,
        'accepted',
      );
      assert.deepEqual(
        await readFile(join(root, 'clinx/tasks/change/contract.json')),
        beforeContract,
      );
      assert.equal((await readProductMaterial(root, snapshot.id)).origin.revision, 1);
      assert.deepEqual(
        (await readProductResourceHistory(store, resource.id, access)).items.map((x) => x.revision),
        [2, 1],
      );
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
  await clean('team server', async () => {
    if (teamServer) await teamServer.close();
  });
  await clean('synthetic stores and credentials', async () => {
    for (const dir of [root, store, secrets]) await rm(dir, { recursive: true, force: true });
  });
  const result = {
    passed: !failure && steps.length === 4 && cleanup.every((x) => x.passed),
    packageRoot,
    inputs: before,
    steps,
    errors,
    external,
    cleanup,
    nativeModelCalls: 0,
    failure: failure ? scrub(failure.stack ?? failure) : null,
  };
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
