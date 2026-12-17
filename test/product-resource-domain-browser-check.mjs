// Real resource workflows against isolated local/team storage and an installed package.
// Original coupon-team fixtures only. No host runtime, model, real account, or remote service.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, config, json } from './helpers.mjs';

if (!process.argv[2] || !process.argv[3])
  throw new Error('Pass Playwright and dedicated artifacts');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3]);
const packageRoot = await realpath(
  process.argv[4] || fileURLToPath(new URL('../', import.meta.url)),
);
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')));
const { startReview } = await fromPackage('review');
const { createProductProject, createProductResource, updateProductResource, readProductResource } =
  await fromPackage('product-catalog');
const { readProductMaterial } = await fromPackage('product-materials');
const { readProductResourceDetail } = await fromPackage('product-catalog');
const { projectCatalogSkill } = await fromPackage('product-resource-adapters');
const { taskHandoff } = await fromPackage('task-handoff');
const { reviewMaterials } = await fromPackage('review-materials');
const { initTeamStore, addTeamMember } = await fromPackage('team-store');
const { startTeamServer } = await fromPackage('team-server');
const { previewTeamConnection, saveTeamConnection } = await fromPackage('team-client');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inputPaths = [
  'dist/product/catalog.js',
  'dist/product/resource-adoption.js',
  'dist/product/business-source.js',
  'dist/product/work.js',
  'dist/product/reader.js',
  'dist/product-resource-adapters.js',
  'dist/product-resource-access.js',
  'dist/product-resource-skill.js',
  'dist/install.js',
  'dist/install-files.js',
  'dist/install-resource.js',
  'dist/skill-bundle.js',
  'dist/product-material-routes.js',
  'dist/product-materials.js',
  'dist/product-catalog.js',
  'dist/schema.js',
];
const inputHashes = async () =>
  Object.fromEntries(
    await Promise.all(
      inputPaths.map(async (path) => [path, digest(await readFile(join(packageRoot, path)))]),
    ),
  );
const beforeInputs = await inputHashes();
await mkdir(artifacts, { recursive: true });
const fixturePaths = {},
  steps = [],
  cleanup = [],
  failures = [],
  external = [],
  mutationPaths = [],
  decisionBodies = [],
  downloads = [];
let root,
  teamRoot,
  credentialRoot,
  review,
  teamServer,
  browser,
  page,
  browserContext,
  journeyFailure;
let knowledge,
  skill,
  service,
  workspaceDefinition,
  jsonKnowledge,
  linkOnly,
  archived,
  teamProject,
  connection,
  shared;
let adoptedSnapshotId, adoptedReference, oldContentDigest;
const startedAt = new Date().toISOString();
const apiResults = [];
async function clean(name, fn) {
  try {
    await fn();
    cleanup.push({ name, passed: true });
  } catch (error) {
    cleanup.push({ name, passed: false, error: String(error?.message || error) });
  }
}
async function step(name, fn) {
  try {
    await fn();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({
      name,
      passed: false,
      error: String(error?.message || error),
      visibleText: page ? (await page.locator('body').innerText()).slice(0, 12000) : '',
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function until(fn) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('Owned resource workflow did not reach the expected state');
}
const go = (path) => page.goto(review.origin + path, { waitUntil: 'networkidle' });
const shot = (name) => page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true });
const contract = async () =>
  JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'));
const closeDialogs = async () => {
  while (await page.getByRole('dialog').count())
    await page
      .getByRole('dialog')
      .last()
      .getByRole('button', { name: '关闭', exact: true })
      .first()
      .click();
};
async function resource(resource) {
  await go('/app/resources/' + resource.id);
  await page
    .locator('#main .page-heading')
    .getByRole('heading', { name: resource.name, exact: true })
    .waitFor();
}
async function adopt(resource, useAs) {
  await resourcePage(resource);
  await page.getByRole('button', { name: '带入工作', exact: true }).click();
  const dialog = page.getByRole('dialog').last();
  await dialog.getByLabel('选择本地工作', { exact: true }).selectOption('change');
  await dialog.getByLabel('本次用途', { exact: true }).selectOption(useAs);
  await dialog.getByRole('button', { name: '预览带入工作', exact: true }).click();
  await dialog.getByRole('button', { name: '确认带入工作', exact: true }).click();
  await dialog.getByRole('link', { name: '打开这项工作', exact: true }).waitFor();
}
const resourcePage = resource;
async function readApi(path) {
  return page.evaluate(async (path) => {
    const { api } = await import('/product-assets/ui.js');
    return api(path);
  }, path);
}
try {
  root = await realpath(await fixture());
  fixturePaths.workspace = root;
  teamRoot = await realpath(await mkdtemp(join(tmpdir(), 'clinx-resource-domain-team-')));
  fixturePaths.team = teamRoot;
  credentialRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'clinx-resource-domain-credentials-')),
  );
  fixturePaths.credentials = credentialRoot;
  await writeFile(
    join(artifacts, 'fixture-paths.json'),
    JSON.stringify(fixturePaths, null, 2) + '\n',
    { mode: 0o600 },
  );
  const team = await initTeamStore(teamRoot, { name: '券策略小组 · 真实流程隔离验证' });
  const people = [];
  for (const [id, name, role] of [
    ['tech-lead', '技术负责人', 'maintainer'],
    ['product-owner', '产品负责人', 'contributor'],
    ['backend-one', '后端甲', 'contributor'],
    ['backend-two', '后端乙', 'contributor'],
    ['frontend', '前端成员', 'contributor'],
    ['quality', '测试成员', 'reviewer'],
    ['designer', '设计成员', 'contributor'],
    ['operations', '运维成员', 'contributor'],
  ])
    people.push(await addTeamMember(teamRoot, { id, name, role }));
  const access = (person) => ({ mode: 'team', space: team.id, credential: person.credential });
  const admin = access(people[0]),
    author = access(people[1]),
    other = access(people[2]);
  const create = async (where, fields, member) =>
    (await createProductResource(where, { requestId: randomUUID(), resource: fields }, member))
      .resource;
  teamProject = (
    await createProductProject(
      teamRoot,
      { requestId: randomUUID(), project: { name: '券策略 2.0' } },
      admin,
    )
  ).project;
  shared = await create(
    teamRoot,
    {
      type: 'knowledge',
      name: '优惠券叠加与退款口径',
      description: '用于金额口径核对。',
      content: '# 退款口径\n\n按原订单分摊金额回退。',
      tags: ['券策略', '退款'],
      projectIds: [teamProject.id],
      defaultUse: 'reference',
    },
    author,
  );
  const teamArchived = await create(
    teamRoot,
    { type: 'knowledge', name: '已停用的旧券口径', content: '旧规则仅留历史。' },
    author,
  );
  await updateProductResource(
    teamRoot,
    teamArchived.id,
    { requestId: randomUUID(), expectedRevision: 1, changes: { status: 'archived' } },
    author,
  );
  const markdown =
    '# 券策略接口\n\n## 领取请求\n\n必须传入 `requestId`。\n\n| 字段 | 说明 |\n| --- | --- |\n| requestId | 幂等键 |\n\n<script>window.resourceInjected=true</script>\n';
  knowledge = await create(root, {
    type: 'knowledge',
    name: '券策略接口与幂等约定',
    description: '用于券发放接口和幂等审查。',
    content: markdown,
    tags: ['券策略', '接口'],
    defaultUse: 'reference',
    reviewDueAt: '2026-01-01T00:00:00.000Z',
  });
  skill = await create(root, {
    type: 'skill',
    name: '退款回退审查',
    skillName: 'coupon-refund-review',
    description: '在评审优惠券叠加与部分退款变更时使用，输出边界场景矩阵。',
    content:
      '# 退款回退审查\n\n1. 读取本次需求和已选资料。\n2. 核对券状态与退款金额。\n3. 输出场景矩阵和待确认问题。\n',
    defaultUse: 'method',
  });
  service = await create(root, {
    type: 'service',
    name: '测试环境券服务控制台',
    url: 'https://example.com/coupons',
    description: '用于人工查询测试券发放记录。',
    content: '请使用你在来源系统中获准的身份打开入口。',
  });
  linkOnly = await create(root, {
    type: 'knowledge',
    name: '券策略设计稿链接',
    url: 'https://example.com/coupon-design',
    description: '外部设计稿入口；当前没有保存正文。',
  });
  const definition = config();
  definition.sources = definition.sources.map(({ path, ...value }) => value);
  jsonKnowledge = await create(root, {
    type: 'knowledge',
    name: '普通 JSON 参考资料',
    content: JSON.stringify(definition, null, 2),
  });
  workspaceDefinition = await create(root, {
    type: 'workspace-definition',
    name: '券服务工程定义',
    description: '明确绑定本机目录后预览工程配置。',
    content: JSON.stringify(definition, null, 2),
  });
  archived = await create(root, {
    type: 'knowledge',
    name: '已归档的本机券规则',
    content: '仅保留历史版本。',
  });
  archived = (
    await updateProductResource(root, archived.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { status: 'archived' },
    })
  ).resource;
  await step('resource authorship and project administration remain separate', async () => {
    assert.equal(shared.createdBy.id, people[1].member.id);
    await assert.rejects(
      updateProductResource(
        teamRoot,
        shared.id,
        {
          requestId: randomUUID(),
          expectedRevision: shared.revision,
          changes: { name: '不应被别人改写' },
        },
        other,
      ),
      (error) => error.status === 403 && error.code === 'forbidden',
    );
    const unchanged = await readProductResource(teamRoot, shared.id, author);
    assert.equal(unchanged.name, shared.name);
    await assert.rejects(
      createProductProject(
        teamRoot,
        { requestId: randomUUID(), project: { name: '非管理员创建项目' } },
        author,
      ),
      (error) => error.status === 403 && error.code === 'forbidden',
    );
    const owned = (
      await updateProductResource(
        teamRoot,
        shared.id,
        {
          requestId: randomUUID(),
          expectedRevision: shared.revision,
          changes: { ownerMemberId: people[2].member.id },
        },
        author,
      )
    ).resource;
    shared = (
      await updateProductResource(
        teamRoot,
        shared.id,
        {
          requestId: randomUUID(),
          expectedRevision: owned.revision,
          changes: { description: '指定维护者已核对退款口径。' },
        },
        other,
      )
    ).resource;
    apiResults.push({
      name: 'authorship',
      creator: people[1].member.id,
      owner: people[2].member.id,
      unauthorizedForeignEditRejected: true,
      projectAdministrationStillRestricted: true,
    });
  });
  for (let index = 0; index < 44; index++)
    await create(
      teamRoot,
      {
        type: 'knowledge',
        name: '券场景参考 ' + String(index).padStart(2, '0'),
        content: 'x'.repeat(48000),
        tags: ['容量验证'],
      },
      author,
    );
  teamServer = await startTeamServer(teamRoot, { port: 0 });
  const credentialFile = join(credentialRoot, 'member.json');
  await json(credentialFile, people[1]);
  await chmod(credentialFile, 0o600);
  const input = {
    id: randomUUID(),
    name: '券策略团队 · 隔离连接',
    origin: teamServer.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(root, input);
  connection = (await saveTeamConnection(root, input, connectionPreview.digest)).record;
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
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
  browserContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    acceptDownloads: true,
  });
  page = await browserContext.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('request', (request) => {
    const u = new URL(request.url());
    if (request.method() === 'POST') {
      mutationPaths.push(u.pathname);
      if (/^\/api\/product\/materials\/[a-f0-9-]{36}\/decisions$/.test(u.pathname))
        decisionBodies.push(request.postDataJSON());
    }
  });
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (
      u.origin === review.origin ||
      u.origin === teamServer.origin ||
      u.protocol === 'blob:' ||
      u.protocol === 'data:'
    )
      await route.continue();
    else {
      external.push(u.origin + u.pathname);
      await route.abort();
    }
  });
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });
  await step(
    'knowledge renders readable headings and tables without executing markup',
    async () => {
      await resourcePage(knowledge);
      await page.getByRole('heading', { name: '领取请求', exact: true }).waitFor();
      assert.equal(await page.locator('#main table').count(), 1);
      assert.equal(await page.evaluate(() => window.resourceInjected), undefined);
      await page.getByRole('button', { name: '带入工作', exact: true }).waitFor();
      await shot('knowledge-readable');
    },
  );
  await step('ordinary JSON never acquires configuration application behavior', async () => {
    await resourcePage(jsonKnowledge);
    assert.equal(await page.getByRole('button', { name: '预览工程定义', exact: true }).count(), 0);
    await page.getByRole('button', { name: '带入工作', exact: true }).click();
    await page.getByRole('button', { name: '用这份资料新建需求', exact: true }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: '预览作为工程定义应用', exact: true }).count(),
      0,
    );
    await closeDialogs();
  });
  await step('explicit working method survives adoption and task provenance', async () => {
    await adopt(knowledge, 'method');
    const task = await contract();
    adoptedReference = task.context.find((item) => item.role === 'method');
    assert.ok(adoptedReference);
    assert.match(
      adoptedReference.path,
      /\.clinx\/product-materials\/content\/[a-f0-9]{64}\/[a-f0-9-]{36}\.md$/,
    );
    adoptedSnapshotId = adoptedReference.path.match(/([a-f0-9-]{36})\.md$/)[1];
    const saved = await readProductMaterial(root, adoptedSnapshotId);
    oldContentDigest = saved.contentDigest;
    assert.equal(saved.origin.resourceId, knowledge.id);
    assert.equal(saved.origin.revision, 1);
    assert.equal(saved.origin.description, knowledge.description);
    const handoff = await taskHandoff(root, 'change');
    assert.ok(
      handoff.snapshot?.task.context.some(
        (item) =>
          item.path === adoptedReference.path && item.role === 'method' && item.use !== 'exclude',
      ),
    );
    assert.ok(decisionBodies.some((body) => body.decision === 'adopt' && body.useAs === 'method'));
    await closeDialogs();
    await go('/app/work/change');
    await page.getByRole('button', { name: '目标与材料', exact: true }).click();
    const adopted = page.locator('[data-adopted-material="' + adoptedSnapshotId + '"]');
    await adopted.getByText('工作方法', { exact: true }).waitFor();
    await adopted.getByRole('button', { name: '查看资料原文', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('heading', { name: '领取请求', exact: true })
      .waitFor();
    await shot('adopted-method-version');
    await closeDialogs();
  });
  await step('public updates retain the exact previously selected content', async () => {
    knowledge = (
      await updateProductResource(root, knowledge.id, {
        requestId: randomUUID(),
        expectedRevision: knowledge.revision,
        changes: {
          content:
            '# 券策略接口 v2\n\n新的字段约定需要另行采用。\n\n| 字段 | 内容 | 说明 |\n| --- | --- | --- |\n| requestId | coupon-redemption-idempotency-key-for-partial-refund | 每次业务请求唯一 |',
        },
      })
    ).resource;
    const fixed = await readProductMaterial(root, adoptedSnapshotId);
    assert.equal(fixed.contentDigest, oldContentDigest);
    assert.equal(fixed.origin.revision, 1);
    assert.match(fixed.content, /requestId/);
    assert.equal(
      (await contract()).context.find((item) => item.path === adoptedReference.path).role,
      'method',
    );
    await go('/app/work/change');
    await page.getByRole('button', { name: '目标与材料', exact: true }).click();
    const adopted = page.locator('[data-adopted-material="' + adoptedSnapshotId + '"]');
    await adopted.getByText('第 1 版', { exact: true }).waitFor();
  });
  await step(
    'stopping one adopted version preserves its readable history and never starts work',
    async () => {
      const adopted = page.locator('[data-adopted-material="' + adoptedSnapshotId + '"]');
      await adopted.getByRole('button', { name: '停止用于这项工作', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByRole('button', { name: '预览停止使用', exact: true }).click();
      await dialog.getByRole('button', { name: '确认停止使用', exact: true }).click();
      await until(
        async () =>
          !(await contract()).context?.some(
            (item) => item.path === adoptedReference.path && item.use !== 'exclude',
          ),
      );
      const inspection = await reviewMaterials(root, 'change');
      assert.equal(
        inspection.inspection.documents.some(
          (item) => item.locator.path === adoptedReference.path && !item.locator.source,
        ),
        false,
      );
      const handoff = await taskHandoff(root, 'change');
      assert.equal(
        handoff.snapshot?.task.context.some(
          (item) => item.path === adoptedReference.path && item.use !== 'exclude',
        ),
        false,
      );
      assert.equal(
        (await readProductMaterial(root, adoptedSnapshotId)).contentDigest,
        oldContentDigest,
      );
      assert.ok(
        decisionBodies.some((body) => body.decision === 'remove' && body.useAs === 'method'),
      );
      await page
        .locator('[data-stopped-material="' + adoptedSnapshotId + '"]')
        .getByRole('button', { name: '查看资料原文', exact: true })
        .waitFor();
      await shot('stopped-material-history');
      assert.equal(
        mutationPaths.some((path) => /\/deliveries$|\/host-turns|\/host-goals/.test(path)),
        false,
      );
      await closeDialogs();
    },
  );
  await step('a service is an external entry and a link-only document stays explicit', async () => {
    await resourcePage(service);
    assert.equal(
      await page.getByRole('link', { name: '打开服务入口', exact: true }).getAttribute('href'),
      service.url,
    );
    assert.equal(await page.getByText('已连接', { exact: true }).count(), 0);
    await resourcePage(linkOnly);
    await page
      .getByText(/正文.*未.*读取|仅.*链接/)
      .first()
      .waitFor();
    assert.equal(
      await page.getByRole('link', { name: /打开.*来源/ }).getAttribute('href'),
      linkOnly.url,
    );
    await shot('external-reference');
  });
  await step('skill download delivers a real versioned single-directory package', async () => {
    await resourcePage(skill);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载技能包', exact: true }).click();
    const download = await downloading;
    assert.equal(await download.failure(), null);
    assert.match(download.suggestedFilename(), /^coupon-refund-review.*\.zip$/);
    const path = join(artifacts, 'coupon-refund-review.zip');
    await download.saveAs(path);
    const bytes = await readFile(path);
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    assert.ok(bytes.includes(Buffer.from('coupon-refund-review/SKILL.md')));
    assert.ok(bytes.includes(Buffer.from('name: "coupon-refund-review"')));
    assert.ok(bytes.includes(Buffer.from('clinx-resource-revision: "1"')));
    assert.equal(await page.getByText('已安装', { exact: true }).count(), 0);
    downloads.push({
      path,
      sha256: digest(bytes),
      bytes: bytes.length,
      resourceId: skill.id,
      revision: 1,
    });
    await shot('skill-download');
  });
  await step(
    'multi-file Skill editor, download and explicit local projection use the exact saved version',
    async () => {
      await resourcePage(skill);
      await page.getByRole('button', { name: '编辑资源', exact: true }).click();
      const editor = page.getByRole('dialog').last();
      const bytes = Buffer.from('# Fixture policy\nReview the actual refund boundary.\n');
      await editor.getByLabel('选择技能辅助文件', { exact: true }).setInputFiles({
        name: 'guide.md',
        mimeType: 'text/markdown',
        buffer: bytes,
      });
      await editor.getByLabel('包内路径', { exact: true }).fill('references/guide.md');
      await editor.getByRole('button', { name: '添加或替换文件', exact: true }).click();
      await editor
        .getByText('已准备 references/guide.md。保存资源时才会提交；未执行任何文件。', {
          exact: true,
        })
        .waitFor();
      await editor.getByRole('button', { name: '保存修改', exact: true }).click();
      await editor.waitFor({ state: 'hidden' });
      skill = await readProductResource(root, skill.id);
      assert.equal(skill.revision, 2);
      assert.deepEqual(skill.skillFiles, [
        { path: 'references/guide.md', dataBase64: bytes.toString('base64') },
      ]);
      await resourcePage(skill);
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: '下载技能包', exact: true }).click();
      const download = await downloading;
      assert.equal(await download.failure(), null);
      const zipPath = join(artifacts, 'coupon-refund-review-v2.zip');
      await download.saveAs(zipPath);
      const archive = await readFile(zipPath);
      assert.equal(archive.readUInt16LE(archive.length - 12), 2);
      assert.ok(archive.includes(Buffer.from('coupon-refund-review/references/guide.md')));
      assert.ok(archive.includes(bytes));
      const entry = join(root, '.agents/skills/coupon-refund-review/SKILL.md');
      await assert.rejects(readFile(entry), { code: 'ENOENT' });
      await page.getByRole('button', { name: '接入本机技能目录', exact: true }).click();
      const preview = page.getByRole('dialog').last();
      const confirm = preview.getByLabel('我已核对资源版本、工作区目标及文件变更，确认写入', {
        exact: true,
      });
      await confirm.waitFor();
      await assert.rejects(readFile(entry), { code: 'ENOENT' });
      await confirm.check();
      await preview.getByRole('button', { name: '确认写入本机技能文件', exact: true }).click();
      await preview
        .getByText('本机文件已写入并核对。请在 Codex 中确认发现和选用；本次未加载或执行技能。', {
          exact: true,
        })
        .waitFor();
      assert.ok((await readFile(entry, 'utf8')).includes('clinx-resource-revision: "2"'));
      assert.deepEqual(
        await readFile(join(root, '.agents/skills/coupon-refund-review/references/guide.md')),
        bytes,
      );
      await shot('skill-projection');
      await closeDialogs();
    },
  );
  await step('archived resources remain readable without new adoption actions', async () => {
    await resourcePage(archived);
    await page.getByText('已归档', { exact: true }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: '带入工作', exact: true }).count(), 0);
    await page
      .locator('[aria-label="资源正文"] .reader-prose')
      .getByText('仅保留历史版本。', { exact: true })
      .waitFor();
    await shot('archived-resource');
  });
  await step(
    'an explicit engineering definition has a separate reviewed configuration action',
    async () => {
      await resourcePage(workspaceDefinition);
      await page.getByRole('button', { name: '预览工程定义', exact: true }).click();
      await page.getByRole('button', { name: '预览作为工程定义应用', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByLabel('工程 main', { exact: true }).fill('.');
      await dialog.getByRole('button', { name: '预览整体替换', exact: true }).click();
      await dialog
        .getByLabel('我已核对这一资源版本、本机绑定和整体替换内容', { exact: true })
        .waitFor();
      await shot('explicit-workspace-preview');
      await closeDialogs();
      assert.equal(
        mutationPaths.some((path) => path.endsWith('/workspace-apply')),
        false,
      );
    },
  );
  await step(
    'connected resource browsing handles more than two MiB of source content',
    async () => {
      await go('/app/resources');
      await page.getByRole('button', { name: '从已连接团队选择资源', exact: true }).click();
      const dialog = page.getByRole('dialog').last();
      await dialog.getByLabel('团队连接', { exact: true }).selectOption(connection.id);
      await dialog.getByRole('button', { name: '读取所选团队资源', exact: true }).click();
      await dialog.getByLabel('搜索团队资源', { exact: true }).waitFor();
      const response = await readApi(
        '/api/product/materials/resource-catalog?connection=' + connection.id + '&limit=20',
      );
      assert.ok(Array.isArray(response.resources));
      assert.ok(response.resources.length <= 20);
      assert.ok(response.next);
      assert.ok(
        response.resources.every(
          (item) => !Object.hasOwn(item, 'content') && item.status === 'active',
        ),
      );
      assert.ok(Buffer.byteLength(JSON.stringify(response)) < 200000);
      const page2 = await readApi(
        '/api/product/materials/resource-catalog?connection=' +
          connection.id +
          '&limit=20&after=' +
          encodeURIComponent(response.next),
      );
      assert.ok(
        page2.resources.every((item) => !response.resources.some((prior) => prior.id === item.id)),
      );
      apiResults.push({
        name: 'bounded-catalog',
        sourceBodyBytes: 44 * 48000,
        firstPageItems: response.resources.length,
        secondPageItems: page2.resources.length,
        firstResponseBytes: Buffer.byteLength(JSON.stringify(response)),
        contentOmitted: true,
      });
      await dialog.getByLabel('搜索团队资源', { exact: true }).fill('优惠券叠加');
      await dialog.getByRole('button', { name: '读取所选团队资源', exact: true }).click();
      await dialog.getByText(shared.name, { exact: true }).waitFor();
      assert.equal(await dialog.getByText('已停用的旧券口径', { exact: true }).count(), 0);
      await shot('team-filtered-resources');
      await closeDialogs();
    },
  );
  await step('resource reading and controls fit a narrow viewport', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await resourcePage(skill);
    await page.getByRole('button', { name: '下载技能包', exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    );
    await shot('skill-narrow');
    await resourcePage(knowledge);
    await page.locator('[aria-label="资源正文"] .reader-table-scroll table').waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    );
    await shot('knowledge-narrow');
  });
  await step(
    'local Skill manager reviews an archived resource removal and preserves its catalog version',
    async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const target = join(root, '.agents/skills/coupon-refund-review');
      const entry = join(target, 'SKILL.md');
      await updateProductResource(root, skill.id, {
        requestId: randomUUID(),
        expectedRevision: skill.revision,
        changes: { status: 'archived' },
      });
      await go('/app/resources');
      await page.getByRole('button', { name: '管理本机技能', exact: true }).click();
      const manager = page.getByRole('dialog').last();
      await manager.getByText('coupon-refund-review', { exact: true }).waitFor();
      await manager.getByText('文件已核对', { exact: true }).waitFor();
      await manager.getByRole('button', { name: '移除本机技能', exact: true }).click();
      const confirm = manager.getByLabel('我已核对目标、实际文件及变更，确认此操作', {
        exact: true,
      });
      await confirm.waitFor();
      assert.ok((await readFile(entry, 'utf8')).includes('clinx-resource-revision: "2"'));
      assert.equal(
        await manager.getByRole('button', { name: '确认移除本机技能', exact: true }).isDisabled(),
        true,
      );
      await confirm.check();
      await manager.getByRole('button', { name: '确认移除本机技能', exact: true }).click();
      await manager.getByText('移除本机技能已核对', { exact: true }).waitFor();
      await assert.rejects(stat(target), { code: 'ENOENT' });
      const saved = await readProductResource(root, skill.id);
      assert.equal(saved.status, 'archived');
      assert.equal(saved.skillFiles.length, 1);
      await shot('skill-managed-removal');
      await closeDialogs();
    },
  );
  await step(
    'real process interruption is recoverable from the local manager without resubmitting installation',
    async () => {
      const recovery = await createProductResource(root, {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: 'Recovery fixture',
          skillName: 'recovery-fixture',
          description: 'Exercise an interrupted local install.',
          content: '# Recovery test\n',
        },
      });
      const selected = await readProductResourceDetail(root, recovery.resource.id);
      const input = {
        connectionId: null,
        resourceId: selected.resource.id,
        revision: selected.resource.revision,
        digest: selected.digest,
      };
      const preview = await projectCatalogSkill(root, input);
      const installModule = pathToFileURL(join(packageRoot, 'dist/install.js')).href;
      const catalogModule = pathToFileURL(join(packageRoot, 'dist/product-catalog.js')).href;
      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import { projectResourceSkill } from ${JSON.stringify(installModule)};
      import { readProductResourceDetail } from ${JSON.stringify(catalogModule)};
      const [root,id,digest]=process.argv.slice(1);
      const selected=await readProductResourceDetail(root,id);
      let reads=0;
      await projectResourceSkill(root,async()=>{
        if(++reads===3) process.exit(97);
        return {resource:selected.resource,digest:selected.digest,connectionDigest:null};
      },digest);
      process.exit(98);
    `,
          root,
          input.resourceId,
          preview.previewDigest,
        ],
        { encoding: 'utf8', timeout: 20000 },
      );
      assert.equal(child.status, 97, child.stderr || child.stdout);
      const lock = join(root, '.clinx/write.lock');
      assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, child.pid);
      await unlink(lock);
      const target = join(root, '.agents/skills/recovery-fixture');
      const original = await readFile(join(target, 'SKILL.md'));
      await go('/app/resources');
      await page.getByRole('button', { name: '管理本机技能', exact: true }).click();
      const manager = page.getByRole('dialog').last();
      await manager.getByText('存在待恢复操作', { exact: true }).waitFor();
      await manager.getByRole('button', { name: '恢复操作前状态', exact: true }).click();
      const confirm = manager.getByLabel('我已核对目标、实际文件及变更，确认此操作', {
        exact: true,
      });
      await confirm.waitFor();
      assert.deepEqual(await readFile(join(target, 'SKILL.md')), original);
      await confirm.check();
      await manager.getByRole('button', { name: '确认恢复操作前状态', exact: true }).click();
      await manager.getByText('恢复操作前状态已核对', { exact: true }).waitFor();
      await assert.rejects(stat(target), { code: 'ENOENT' });
      await shot('skill-managed-recovery');
      await closeDialogs();
    },
  );
  assert.deepEqual(failures, []);
  assert.deepEqual(external, []);
  assert.deepEqual(await inputHashes(), beforeInputs);
  assert.equal(
    mutationPaths.some((path) => /\/deliveries$|\/host-turns|\/host-goals/.test(path)),
    false,
  );
} catch (error) {
  journeyFailure = error;
} finally {
  await clean('browser', async () => {
    if (browser?.isConnected()) await browser.close();
  });
  await clean('review-server', async () => review?.stop());
  await clean('team-server', async () => teamServer?.close());
  if (
    cleanup
      .filter((item) => ['review-server', 'team-server'].includes(item.name))
      .every((item) => item.passed)
  )
    for (const [name, path] of Object.entries(fixturePaths))
      await clean(name, () => rm(path, { recursive: true, force: true }));
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        scope:
          'Owned browser, real isolated local/team services; no native model or business acceptance',
        packageRoot,
        packageInputs: beforeInputs,
        startedAt,
        finishedAt: new Date().toISOString(),
        passed:
          !journeyFailure &&
          cleanup.every((item) => item.passed) &&
          steps.length === 15 &&
          steps.every((item) => item.passed),
        journeyFailure: journeyFailure ? String(journeyFailure.stack || journeyFailure) : null,
        steps,
        cleanup,
        fixturePaths,
        apiResults,
        downloads,
        decisionBodies,
        mutationPaths,
        pageErrors: failures,
        externalRequests: external,
        nativeOrModelCalls: 0,
      },
      null,
      2,
    ) + '\n',
  );
}
if (journeyFailure || cleanup.some((item) => !item.passed))
  throw new AggregateError(
    [...(journeyFailure ? [journeyFailure] : [])],
    'Resource-domain journey or cleanup failed',
  );
