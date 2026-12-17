// Six browser guards for material persistence, receipt identity and read-only recovery.
// API fixtures are explicit; no external source is fetched and no real work is edited.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { realpath, rm } from 'node:fs/promises';
import { config, fixture } from './helpers.mjs';
import { startReview } from '../dist/review.js';

if (!process.argv[2]) throw new Error('Pass an already installed Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const root = await realpath(await fixture());
const service = await startReview(root, undefined, {
  allowTaskWrites: true,
  allowWorkspaceSetup: true,
});
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CLINX_BROWSER_EXECUTABLE
    ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
    : {}),
});
const page = await browser.newPage({ locale: 'zh-CN' });
page.setDefaultTimeout(15000);
const hash = 'a'.repeat(64);
const snapshotId = '11111111-1111-4111-8111-111111111111';
const resourceId = '22222222-2222-4222-8222-222222222222';
const resource = {
  id: resourceId,
  name: 'Synthetic material A',
  revision: 1,
  digest: hash,
  type: 'knowledge',
  status: 'active',
  defaultUse: 'reference',
  owner: 'Synthetic maintainer',
  ownerMemberId: null,
  tags: ['synthetic'],
  projectIds: [],
  hasContent: true,
  description: 'A synthetic reference for a browser guard.',
  content: 'Synthetic fixed material A',
  url: '',
  updatedAt: '2026-01-02T03:04:05Z',
  createdAt: '2026-01-02T03:04:05Z',
  updatedBy: { id: 'synthetic', name: 'Synthetic maintainer', role: 'maintainer' },
  reviewDueAt: null,
  skillName: null,
};
const portableConfig = config();
const definition = {
  ...portableConfig,
  sources: portableConfig.sources.map(({ path: _path, ...source }) => source),
};
const workspaceResource = {
  ...resource,
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Synthetic workspace definition',
  type: 'workspace-definition',
  content: JSON.stringify(definition),
};
const secondResource = {
  ...resource,
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Synthetic material B',
  content: 'Synthetic fixed material B',
};
const resourceRecords = new Map(
  [resource, workspaceResource, secondResource].map((item) => [item.id, item]),
);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
function materialVersion(item, id, taskId = null) {
  return {
    id,
    taskId,
    sourceKey: sha256('synthetic-source:' + item.id),
    title: item.name,
    content: item.content,
    contentDigest: sha256(item.content),
    createdAt: '2026-01-02T03:04:05Z',
    origin: {
      kind: 'resource',
      url: item.url,
      revision: item.revision,
      resourceId: item.id,
      connectionId: null,
      resourceType: item.type,
      defaultUse: item.defaultUse,
      description: item.description,
      owner: item.owner,
      tags: item.tags,
      reviewDueAt: item.reviewDueAt,
      resourceStatus: item.status,
    },
    definition: item.type === 'workspace-definition' ? definition : null,
  };
}
const snapshot = materialVersion(resource, snapshotId);
const secondSnapshot = materialVersion(secondResource, '55555555-5555-4555-8555-555555555555');
const materialPath = (record) =>
  '.clinx/product-materials/content/' + record.sourceKey + '/' + record.id + '.md';
const removalId = '66666666-6666-4666-8666-666666666666';
const removalPending = {
  id: removalId,
  path: '/api/product/materials/' + secondSnapshot.id + '/decisions',
  body: {
    id: removalId,
    taskId: 'change',
    decision: 'remove',
    useAs: 'reference',
    reason: 'Stop only synthetic material B.',
    expectedPreviewDigest: hash,
  },
};
const removalReceipt = {
  version: 1,
  input: { ...removalPending.body, snapshotId: secondSnapshot.id },
  state: 'removed',
  snapshotDigest: secondSnapshot.contentDigest,
  materialPath: materialPath(secondSnapshot),
  createdAt: '2026-01-02T03:04:05Z',
  revision: hash,
  recovered: true,
  executed: false,
};
const savedResources = new Map([
  [snapshot.id, snapshot],
  [secondSnapshot.id, secondSnapshot],
]);
const decisionReads = new Map();
const materialRequests = [];
const mutations = [];
const failures = [];
const unexpectedRequests = [];
let materialWritesAllowed = true;
let externalRequests = 0;
let passed = 0;
page.on('pageerror', (error) => failures.push(error.message));
await page.route('**/*', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== service.origin) {
    externalRequests += 1;
    return route.abort('blockedbyclient');
  }
  if (!['GET', 'HEAD'].includes(request.method())) {
    unexpectedRequests.push(request.method() + ' ' + url.pathname);
    return route.fulfill({
      status: 403,
      json: { error: 'Only the explicit synthetic material API may accept this guard request.' },
    });
  }
  return route.continue();
});
await page.route('**/api/product/materials**', async (route) => {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const method = request.method();
  materialRequests.push(method + ' ' + path);
  const mutation =
    method === 'POST' && !path.endsWith('/preview') && !path.endsWith('/workspace-preview');
  if (mutation) mutations.push(path);
  if (path.endsWith('/capabilities'))
    return route.fulfill({
      json: { canCapture: materialWritesAllowed, canAdopt: materialWritesAllowed },
    });
  if (path === '/api/product/materials')
    return route.fulfill({
      json: {
        snapshots: [],
        decisions: [],
        next: null,
        decisionsTruncated: false,
        capabilities: { canRead: materialWritesAllowed, canAdopt: materialWritesAllowed },
      },
    });
  if (path.endsWith('/resource-catalog'))
    return route.fulfill({
      json: {
        connectionId: null,
        teamName: null,
        resources: [...resourceRecords.values()],
        revision: 1,
        resourceCount: resourceRecords.size,
        next: null,
        projects: [],
        projectsNext: null,
      },
    });
  const decision = /^\/api\/product\/materials\/decisions\/([a-f0-9-]{36})$/.exec(path);
  if (decision && method === 'GET')
    return route.fulfill({
      json: decisionReads.get(decision[1]) ?? { state: 'absent', receipt: null },
    });
  if (mutation && !materialWritesAllowed)
    return route.fulfill({ status: 403, json: { error: 'Synthetic read-only material session.' } });
  if (path.endsWith('/resources/reads') && method === 'POST') {
    const input = request.postDataJSON();
    const selected = resourceRecords.get(input.resourceId);
    assert.ok(selected, 'The capture request must name an exact synthetic resource.');
    assert.equal(input.expectedRevision, selected.revision);
    assert.equal(input.expectedDigest, selected.digest);
    const saved = materialVersion(selected, input.id, input.taskId);
    savedResources.set(input.id, saved);
    return route.fulfill({ json: saved });
  }
  const material = /^\/api\/product\/materials\/([a-f0-9-]{36})$/.exec(path);
  if (material && method === 'GET') {
    const saved = savedResources.get(material[1]);
    return saved
      ? route.fulfill({ json: saved })
      : route.fulfill({
          status: 404,
          json: { error: 'Synthetic material was not saved under this ID' },
        });
  }
  if (path.endsWith('/workspace-preview'))
    return route.fulfill({
      json: {
        mode: 'replace',
        input: request.postDataJSON(),
        resourcePreviewDigest: hash,
        changes: {
          sources: { added: [], removed: [], changed: [] },
          checks: { added: [], removed: [], changed: [] },
        },
        checks: [],
        context: [],
      },
    });
  if (path.endsWith('/preview'))
    return route.fulfill({
      json: {
        previewDigest: hash,
        replaced: [],
        nextCount: 1,
        alreadyActive: false,
      },
    });
  return route.fulfill({
    status: 404,
    json: { error: 'No synthetic response for this endpoint.' },
  });
});
await page.route('**/api/product/resources/*', async (route) => {
  const path = new URL(route.request().url()).pathname;
  const id = /^\/api\/product\/resources\/([a-f0-9-]{36})$/.exec(path)?.[1];
  const selected = id && resourceRecords.get(id);
  if (route.request().method() !== 'GET' || !selected) {
    unexpectedRequests.push(route.request().method() + ' ' + path);
    return route.fulfill({
      status: 404,
      json: { error: 'No synthetic resource at this endpoint.' },
    });
  }
  return route.fulfill({
    json: {
      resource: selected,
      digest: selected.digest,
      capabilities: { canEdit: materialWritesAllowed, canExportSkill: false },
    },
  });
});
await page.route('**/api/workspace-definition', (route) =>
  route.fulfill({ json: { state: 'valid', allowApply: true, configDigest: hash } }),
);
await page.route('**/api/product/work?**', (route) =>
  route.fulfill({ json: { items: [{ id: 'change', title: 'Synthetic work' }], nextAfter: null } }),
);

async function mount(kind, storageWritable, options = {}) {
  materialWritesAllowed = options.canWrite !== false;
  await page.goto(service.origin + '/app' + new URL(service.url).hash, {
    waitUntil: 'networkidle',
  });
  await page.evaluate(
    async ({
      kind,
      storageWritable,
      snapshot,
      secondSnapshot,
      resource,
      workspaceResource,
      pending,
    }) => {
      const ui = await import('/product-assets/ui.js');
      const business = await import('/product-assets/business-source.js');
      const resources = await import('/product-assets/resource-adoption.js');
      window.materialOriginalStorageSet ||= Storage.prototype.setItem;
      Storage.prototype.setItem = window.materialOriginalStorageSet;
      localStorage.clear();
      if (!storageWritable)
        Storage.prototype.setItem = function () {
          throw new DOMException('Synthetic storage denied', 'QuotaExceededError');
        };
      const content = ui.el('main', { id: 'material-test' });
      document.body.replaceChildren(content, ui.el('div', { id: 'notifications' }));
      const controller = new AbortController();
      const ctx = {
        mode: 'local',
        route: [],
        query: new URLSearchParams(),
        content,
        signal: controller.signal,
        navigate() {},
        refresh() {},
      };
      window.materialSavedReceipts = [];
      const onSaved = (receipt) => window.materialSavedReceipts.push(receipt ?? null);
      if (pending) ui.saveDraft('material-decision:change', pending);
      if (kind === 'source')
        content.append(
          business.renderBusinessSourcePanel(ctx, {
            taskId: 'change',
            url: 'https://github.com/example/project/issues/42',
          }),
        );
      else if (kind === 'decision')
        content.append(business.renderMaterialDecision(ctx, { taskId: 'change', snapshot }));
      else if (kind === 'pending')
        content.append(business.materialPendingPanel(ctx, 'change', onSaved));
      else if (kind === 'adopted') {
        const context = [snapshot, secondSnapshot].map((item) => ({
          path: '.clinx/product-materials/content/' + item.sourceKey + '/' + item.id + '.md',
          role: 'reference',
          use: 'include',
        }));
        content.append(
          ...(await business.adoptedMaterials(ctx, context, {
            taskId: 'change',
            canEdit: true,
            onSaved,
          })),
        );
      } else {
        const selected = kind === 'workspace' ? workspaceResource : resource;
        content.append(
          resources.renderResourceAdoptionPanel(ctx, {
            resourceId: selected.id,
            resourceName: selected.name,
            revision: selected.revision,
            type: selected.type,
            status: selected.status,
            digest: selected.digest,
            hasContent: selected.hasContent,
            skillName: selected.skillName,
          }),
        );
      }
    },
    {
      kind,
      storageWritable,
      snapshot,
      secondSnapshot,
      resource,
      workspaceResource,
      pending: options.pending ?? null,
    },
  );
}
async function blockStorage() {
  await page.evaluate(() => {
    Storage.prototype.setItem = function () {
      throw new DOMException('Synthetic storage denied', 'QuotaExceededError');
    };
  });
}
async function check(name, operation) {
  const before = mutations.length;
  await operation();
  await page
    .getByText(/尚未发送/)
    .last()
    .waitFor();
  assert.equal(mutations.length, before, name + ' sent a mutation despite unavailable persistence');
  passed += 1;
  console.log('PASS ' + name);
}
try {
  await check('public issue read is not sent without retained request ID', async () => {
    await mount('source', false);
    await page.getByRole('button', { name: '读取并保存一个版本', exact: true }).click();
  });
  await check('material adoption is not sent without retained decision ID', async () => {
    await mount('decision', false);
    await page.getByRole('button', { name: '预览带入工作', exact: true }).click();
    await page.getByRole('button', { name: '确认带入工作', exact: true }).click();
  });
  await check('resource capture is not sent without retained read ID', async () => {
    await mount('resource', false);
    await page.getByRole('button', { name: '带入工作', exact: true }).click();
  });
  await mount('workspace', true);
  await page.getByRole('button', { name: '预览工程定义', exact: true }).click();
  await page.getByRole('button', { name: '预览作为工程定义应用', exact: true }).click();
  const dialog = page.getByRole('dialog').last();
  await dialog.getByLabel('工程 main', { exact: true }).fill('.');
  await dialog.getByRole('button', { name: '预览整体替换', exact: true }).click();
  await dialog.getByLabel('我已核对这一资源版本、本机绑定和整体替换内容', { exact: true }).check();
  await check('workspace application is not sent without retained application ID', async () => {
    await blockStorage();
    await dialog.getByRole('button', { name: '确认应用这一工程定义', exact: true }).click();
  });
  decisionReads.set(removalId, { state: 'saved', receipt: removalReceipt });
  await mount('adopted', true, { pending: removalPending });
  const beforeRecovery = mutations.length;
  const firstCard = page.locator('[data-adopted-material="' + snapshot.id + '"]');
  await firstCard.getByRole('button', { name: '停止用于这项工作', exact: true }).click();
  await page
    .getByRole('dialog')
    .last()
    .getByRole('button', { name: '核对上次决策', exact: true })
    .click();
  await page.waitForFunction(() => window.materialSavedReceipts.length === 1);
  assert.equal(await firstCard.count(), 1);
  assert.equal(await page.locator('[data-stopped-material="' + snapshot.id + '"]').count(), 0);
  assert.doesNotMatch(await firstCard.innerText(), /已停止用于这项工作/);
  assert.deepEqual(await page.evaluate(() => window.materialSavedReceipts), [removalReceipt]);
  assert.equal(mutations.length, beforeRecovery);
  assert.equal(
    await page.evaluate(async () => {
      const ui = await import('/product-assets/ui.js');
      return ui.readDraft('material-decision:change');
    }),
    null,
  );
  passed += 1;
  console.log('PASS recovering material B removal does not mark material A as stopped');

  decisionReads.set(removalId, { state: 'absent', receipt: null });
  await mount('pending', true, { canWrite: false, pending: removalPending });
  const beforeReadOnly = mutations.length;
  await page
    .getByText('当前入口只读。可以核对原决策是否保存；恢复提交需要可修改工作的入口。', {
      exact: true,
    })
    .waitFor();
  const priorReads = materialRequests.filter(
    (value) => value === 'GET /api/product/materials/decisions/' + removalId,
  ).length;
  await page.getByRole('button', { name: '核对上次决策', exact: true }).click();
  await page.getByText(/尚未找到完成记录/).waitFor();
  assert.equal(
    await page.getByRole('button', { name: '恢复原决策', exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    await page.getByRole('button', { name: '保留原记录，重新预览', exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    materialRequests.filter(
      (value) => value === 'GET /api/product/materials/decisions/' + removalId,
    ).length,
    priorReads + 1,
  );
  assert.deepEqual(
    await page.evaluate(async () => {
      const ui = await import('/product-assets/ui.js');
      return ui.readDraft('material-decision:change');
    }),
    removalPending,
  );
  assert.deepEqual(await page.evaluate(() => window.materialSavedReceipts), []);
  assert.equal(mutations.length, beforeReadOnly);
  passed += 1;
  console.log('PASS read-only pending decisions remain inspectable without a submit action');

  assert.equal(passed, 6);
  assert.equal(externalRequests, 0);
  assert.deepEqual(unexpectedRequests, []);
  assert.deepEqual(failures, []);
  console.log(JSON.stringify({ passed, failed: 0, externalRequests, executed: false }));
} finally {
  try {
    await browser.close();
  } finally {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  }
}
