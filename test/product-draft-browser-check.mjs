// Narrow real-browser regressions for ambiguous writes and stale requirement drafts.
// Pass an existing Playwright installation. All data is temporary and synthetic.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rm, writeFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fixture, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import { sha256 } from '../dist/files.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = resolve(
  process.argv[3] ||
    '.clinx/product-browser-acceptance/draft-' +
      new Date().toISOString().replaceAll(':', '-') +
      '-' +
      randomUUID().slice(0, 8),
);
await mkdir(dirname(artifacts), { recursive: true });
await mkdir(artifacts); // A completed or failed run keeps its own immutable evidence directory.
const requestedBrowserExecutable = process.argv[4] || process.env.CLINX_BROWSER_EXECUTABLE;
const browserExecutable = requestedBrowserExecutable
  ? await realpath(resolve(requestedBrowserExecutable))
  : undefined;
const root = await realpath(await fixture());
const steps = [];
const pageErrors = [];
const counts = { create: 0, feedback: 0, edit: 0 };
let review;
let browser;
let page;
let createdId;
let originalIntake;
let sourceRevision;
let newestRevision;
let longDraftId;
const creationDraftIds = new Set();
const defer = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function step(name, action) {
  try {
    await action();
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
async function stored(suffix) {
  return page.evaluate((suffix) => {
    const key = Object.keys(localStorage).find(
      (key) => key.startsWith('clinx-product:') && key.endsWith(':' + suffix),
    );
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, suffix);
}
async function creationDialog(draftId) {
  const dialog = page.locator('dialog[data-draft-id="' + draftId + '"]');
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('data-draft-id'), draftId);
  assert.equal(new URL(page.url()).searchParams.get('draft'), draftId);
  return dialog;
}
async function newCreation() {
  await page
    .getByRole('navigation', { name: '工作', exact: true })
    .getByRole('link', { name: '全部需求', exact: true })
    .click();
  await page
    .locator('.page-heading')
    .getByRole('button', { name: '新建需求', exact: true })
    .click();
  const composer = page.getByRole('form', { name: '开始一项新工作', exact: true });
  await composer.waitFor();
  const initial = '准备一份独立的恢复测试需求';
  await composer.getByLabel('你想完成什么', { exact: true }).fill(initial);
  await composer.getByLabel('新需求所属项目', { exact: true }).selectOption('');
  const before = counts.create;
  const preparation = '**/api/product/work/new';
  const refusePreparation = (route) =>
    route.fulfill({ status: 503, json: { error: 'Synthetic preparation outage' } });
  await page.route(preparation, refusePreparation);
  const dialog = page.locator('dialog[data-draft-id]');
  try {
    await composer.getByRole('button', { name: '开始处理', exact: true }).click();
    await dialog.getByRole('button', { name: '重新准备创建', exact: true }).waitFor();
  } finally {
    await page.unroute(preparation, refusePreparation);
  }
  const draftId = await dialog.getAttribute('data-draft-id');
  assert.match(draftId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
  assert.equal(
    creationDraftIds.has(draftId),
    false,
    'New creation must have its own draft identity',
  );
  creationDraftIds.add(draftId);
  await dialog.getByRole('button', { name: '重新准备创建', exact: true }).click();
  await creationDialog(draftId);
  await dialog.getByLabel('目标与材料', { exact: true }).waitFor();
  assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).inputValue(), initial);
  assert.equal(counts.create, before, 'Preparation recovery must not submit the requirement');
  return { dialog, draftId };
}
const creationStored = (draftId) => stored('create-work:' + draftId);
async function reopenCreation(draftId, pending = false) {
  const entry = page.locator(
    '[aria-label="本机未完成需求"] [data-creation-draft="' + draftId + '"]',
  );
  await entry.getByRole('button', { name: pending ? '核对保存' : '继续编辑', exact: true }).click();
  return creationDialog(draftId);
}
async function local(path, method = 'GET', body) {
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  const response = await fetch(review.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      Origin: review.origin,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  assert.equal(response.ok, true, JSON.stringify(data));
  return data;
}
try {
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"draft-browser-fixture"}');
  await put(
    join(root, '.clinx/inbox/review.md'),
    '# Original result\n\nA complete document for feedback recovery.',
  );
  const candidate = await saveCandidate(root, 'change', {
    version: 1,
    id: randomUUID(),
    title: 'Draft recovery result',
    producer: {
      kind: 'external',
      identity: 'draft-browser-fixture',
      description: 'Synthetic acceptance',
    },
    components: [
      {
        id: 'document',
        title: 'Reviewable document',
        build: {
          identity: 'fixture-build',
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
        artifacts: ['document'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'document', kind: 'local', original: 'document' }],
    entries: [],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Build declaration' },
      { id: 'document', path: '.clinx/inbox/review.md', description: 'Original review document' },
    ],
    limitations: ['Synthetic fixture without execution'],
  });
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
    allowHostTurns: false,
    allowHostCreate: false,
    allowHostSetup: false,
    allowLocalHostStart: false,
    withCodex: false,
  });
  browser = await chromium.launch({
    headless: true,
    ...(browserExecutable ? { executablePath: browserExecutable } : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/api/product/work') counts.create++;
    if (request.method() === 'POST' && /\/api\/product\/work\/[^/]+\/feedback$/.test(path))
      counts.feedback++;
    if (request.method() === 'PATCH' && path.endsWith('/api/agreement')) counts.edit++;
  });
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });
  await step(
    'long original PRD stays intact across reload and is rejected before any create request',
    async () => {
      const before = counts.create;
      const original = '完整的原始需求与验收材料必须保留。\n'.repeat(1000);
      assert.ok(original.length > 16384);
      const home = page.getByRole('form', { name: '开始一项新工作', exact: true });
      await home.getByLabel('你想完成什么', { exact: true }).fill(original);
      await home.getByRole('button', { name: '开始处理', exact: true }).click();
      await home.getByText('这段材料超过 16,384 个字符。', { exact: false }).waitFor();
      assert.equal(counts.create, before);
      await page.reload({ waitUntil: 'networkidle' });
      assert.equal(await home.getByLabel('你想完成什么', { exact: true }).inputValue(), original);
      // Separately cover the retained detailed editor's own size guard.
      const opened = await newCreation();
      let dialog = opened.dialog;
      const draftId = opened.draftId;
      longDraftId = draftId;
      await dialog.getByLabel('需求名称', { exact: true }).fill('Keep the complete long request');
      await dialog.getByLabel('目标与材料', { exact: true }).fill(original);
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      await dialog.getByText('标题与材料合计超过 16,384 个字符', { exact: false }).waitFor();
      assert.equal(counts.create, before);
      assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).inputValue(), original);
      assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).isDisabled(), false);
      const retained = await creationStored(draftId);
      assert.equal(retained.detail, original);
      assert.equal(retained.pending, undefined);
      await page.reload({ waitUntil: 'networkidle' });
      dialog = await creationDialog(draftId);
      assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).inputValue(), original);
      assert.equal((await creationStored(draftId)).pending, undefined);
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      dialog = await reopenCreation(draftId);
      assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).inputValue(), original);
      assert.equal((await creationStored(draftId)).detail, original);
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    },
  );
  await step(
    'explicit notRecorded rejection restores editable original inputs and permits a corrected creation',
    async () => {
      const before = counts.create;
      let rejected;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        rejected = route.request().postDataJSON();
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: '服务已确认本次尚未写入。', notRecorded: true }),
        });
      };
      await page.route('**/api/product/work', intercept);
      const { dialog, draftId } = await newCreation();
      const original = 'Preserve this editable request after a definite rejection.';
      await dialog.getByLabel('需求名称', { exact: true }).fill('Recover a rejected creation');
      await dialog.getByLabel('目标与材料', { exact: true }).fill(original);
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      await dialog.getByText('本次没有创建需求，输入已保留', { exact: false }).waitFor();
      await page.unroute('**/api/product/work', intercept);
      assert.equal(counts.create, before + 1);
      assert.ok(rejected.intake.id);
      for (const label of ['需求名称', '目标与材料', '所属项目'])
        assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), false);
      assert.equal(
        await dialog.getByRole('checkbox', { includeHidden: true }).first().isDisabled(),
        false,
      );
      assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).inputValue(), original);
      assert.equal((await creationStored(draftId)).detail, original);
      assert.equal((await creationStored(draftId)).pending, undefined);
      const corrected = original + '\nCorrected description after reviewing the refusal.';
      await dialog.getByLabel('目标与材料', { exact: true }).fill(corrected);
      const sent = page.waitForRequest(
        (request) =>
          request.method() === 'POST' && new URL(request.url()).pathname === '/api/product/work',
      );
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      const submitted = (await sent).postDataJSON();
      await page.waitForURL(
        (url) =>
          url.pathname === '/app/work/' + submitted.intake.id && !url.searchParams.has('draft'),
      );
      assert.notEqual(submitted.intake.id, rejected.intake.id);
      assert.equal(counts.create, before + 2);
      assert.equal(await creationStored(draftId), null);
      assert.ok(
        (await creationStored(longDraftId)).detail.length > 16384,
        'Completing one draft must preserve other drafts',
      );
      const saved = await local('/api/product/work/' + submitted.intake.id);
      assert.equal(saved.requirement.task.intake.text, submitted.intake.text);
      assert.ok(submitted.intake.text.endsWith(corrected));
      const listing = await local('/api/product/work');
      assert.equal(
        listing.items.some((item) => item.id === rejected.intake.id),
        false,
      );
    },
  );
  await step(
    'committed create followed by HTTP 409 without notRecorded retains ID and freezes fields through refresh',
    async () => {
      const before = counts.create;
      const committed = defer();
      const release = defer();
      let submitted;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        submitted = route.request().postDataJSON();
        const response = await route.fetch();
        committed.resolve(response.status());
        await release.promise;
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'conflict',
              message: 'Synthetic 409 after actual commit; no non-recording proof.',
            },
          }),
        });
      };
      await page.route('**/api/product/work', intercept);
      const opened = await newCreation();
      let dialog = opened.dialog;
      const draftId = opened.draftId;
      await dialog.getByLabel('需求名称', { exact: true }).fill('Recover a confirmed creation');
      await dialog
        .getByLabel('目标与材料', { exact: true })
        .fill(
          'Original request must remain intact.\nA response failure cannot create another task.',
        );
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      try {
        assert.ok([200, 201].includes(await committed.promise));
        createdId = submitted.intake.id;
        for (const label of ['需求名称', '目标与材料', '所属项目'])
          assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), true);
        assert.equal(
          await dialog.getByRole('checkbox', { includeHidden: true }).first().isDisabled(),
          true,
        );
        await dialog.getByLabel('需求名称', { exact: true }).dispatchEvent('input');
        assert.equal((await creationStored(draftId)).pending.intake.id, createdId);
      } finally {
        release.resolve();
      }
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      await page.unroute('**/api/product/work', intercept);
      assert.equal((await creationStored(draftId)).pending.intake.id, createdId);
      await page.screenshot({ path: join(artifacts, '01-create-pending.png'), fullPage: true });
      await page.reload({ waitUntil: 'networkidle' });
      dialog = await creationDialog(draftId);
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      assert.equal(await dialog.getByLabel('需求名称', { exact: true }).isDisabled(), true);
      await dialog.getByLabel('目标与材料', { exact: true }).dispatchEvent('input');
      assert.equal((await creationStored(draftId)).pending.intake.id, createdId);
      assert.deepEqual((await creationStored(draftId)).pending, submitted);
      await dialog
        .locator('.dialog-footer')
        .getByRole('button', { name: '关闭', exact: true })
        .click();
      await dialog.waitFor({ state: 'hidden' });
      dialog = await reopenCreation(draftId, true);
      assert.deepEqual((await creationStored(draftId)).pending, submitted);
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).click();
      await page.waitForURL(
        (url) => url.pathname === '/app/work/' + createdId && !url.searchParams.has('draft'),
      );
      assert.equal(counts.create, before + 1);
      const work = await local('/api/product/work/' + createdId);
      assert.equal(work.work.id, createdId);
      originalIntake = work.requirement.task.intake.text;
      assert.equal(originalIntake, submitted.intake.text);
      assert.equal(await creationStored(draftId), null);
      const listing = await local('/api/product/work');
      assert.equal(listing.items.filter((item) => item.id === createdId).length, 1);
    },
  );
  await step(
    'committed feedback with dropped response preserves exact feedback ID and never sends twice after refresh',
    async () => {
      await page.goto(review.origin + '/app/work/change?view=results&candidate=' + candidate.id, {
        waitUntil: 'networkidle',
      });
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      let dialog = page.locator('.result-feedback-editor');
      await dialog.getByText('补充标题与期望（可选）', { exact: true }).click();
      await dialog.getByLabel('问题', { exact: true }).fill('Preserve the original feedback');
      await dialog.getByLabel('实际情况', { exact: true }).fill('The saved response may be lost.');
      await dialog
        .getByLabel('期望结果', { exact: true })
        .fill('Reconcile this exact feedback without posting another.');
      const committed = defer();
      const release = defer();
      let submitted;
      const path = '**/api/product/work/change/feedback';
      const intercept = async (route) => {
        submitted = route.request().postDataJSON();
        const response = await route.fetch();
        committed.resolve(response.status());
        await release.promise;
        await route.abort('failed');
      };
      await page.route(path, intercept);
      await dialog.getByRole('button', { name: '仅保存反馈', exact: true }).click();
      const key = 'feedback:change:' + candidate.id + ':document';
      try {
        assert.ok([200, 201].includes(await committed.promise));
        for (const label of ['问题', '实际情况', '期望结果'])
          assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), true);
        await dialog.getByLabel('实际情况', { exact: true }).dispatchEvent('input');
        assert.equal((await stored(key)).pending.id, submitted.id);
      } finally {
        release.resolve();
      }
      await dialog.getByRole('button', { name: '查看保存结果', exact: true }).waitFor();
      await page.unroute(path, intercept);
      await page.screenshot({ path: join(artifacts, '02-feedback-pending.png'), fullPage: true });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '核对已提交反馈', exact: true }).click();
      dialog = page.locator('.result-feedback-editor');
      await dialog.getByRole('button', { name: '查看保存结果', exact: true }).waitFor();
      assert.equal(await dialog.getByLabel('问题', { exact: true }).isDisabled(), true);
      await dialog.getByLabel('期望结果', { exact: true }).dispatchEvent('input');
      assert.equal((await stored(key)).pending.id, submitted.id);
      assert.deepEqual((await stored(key)).pending, submitted);
      await dialog.getByRole('button', { name: '查看保存结果', exact: true }).click();
      await dialog.getByRole('heading', { name: '修改建议已保存', exact: true }).waitFor();
      assert.equal(await dialog.getByLabel('实际情况', { exact: true }).count(), 0);
      assert.equal(counts.feedback, 1);
      const detail = await local('/api/product/work/change');
      assert.equal(detail.feedback.records.filter((item) => item.id === submitted.id).length, 1);
      assert.equal(await stored(key), null);
    },
  );
  await step(
    'stale requirement draft keeps old basis until explicit adoption and preserves current target plus original intake',
    async () => {
      await page.goto(review.origin + '/app/work/' + createdId + '?view=requirement', {
        waitUntil: 'networkidle',
      });
      await page.getByRole('button', { name: '编辑目标与要求', exact: true }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('名称', { exact: true }).fill('My recovered revision');
      await dialog
        .getByLabel('目标与范围说明', { exact: true })
        .fill('My earlier unsubmitted draft.');
      await dialog.getByLabel('修改原因', { exact: true }).fill('Reconcile a concurrent change');
      sourceRevision = (await stored('requirement:' + createdId)).digest;
      const current = await local('/api/product/work/' + createdId);
      const originalTask = current.requirement.task;
      const currentTarget =
        'CURRENT AUTHORITATIVE TARGET\nKeep the newly agreed accessibility requirement.';
      const edit = Object.fromEntries(
        [
          'id',
          'title',
          'outcome',
          'mode',
          'scope',
          'invariants',
          'authority',
          'nonGoals',
          'sources',
          'context',
        ]
          .filter((key) => originalTask[key] !== undefined)
          .map((key) => [key, originalTask[key]]),
      );
      await local(current.links.agreement, 'PATCH', {
        expectedConfigDigest: current.requirement.configDigest,
        expectedContractDigest: current.requirement.contractDigest,
        edit: { ...edit, title: 'Concurrent committed revision', outcome: currentTarget },
        reason: 'Another editor clarified the authoritative target',
      });
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '编辑目标与要求', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByText('需求已有新版本，你的草稿仍保留在下方。', { exact: true }).waitFor();
      await dialog.getByText('CURRENT AUTHORITATIVE TARGET', { exact: false }).waitFor();
      newestRevision = (await local('/api/product/work/' + createdId)).requirement.contractDigest;
      assert.notEqual(sourceRevision, newestRevision);
      assert.equal((await stored('requirement:' + createdId)).digest, sourceRevision);
      const merged = currentTarget + '\n\nMy additional delivery clarification.';
      await dialog.getByLabel('目标与范围说明', { exact: true }).fill(merged);
      assert.equal((await stored('requirement:' + createdId)).digest, sourceRevision);
      const before = counts.edit;
      await dialog.getByRole('button', { name: '保存修改', exact: true }).click();
      await dialog
        .getByText('草稿基于旧版需求，请先对照当前版本整理修改；已保留草稿。', { exact: true })
        .waitFor();
      assert.equal(counts.edit, before);
      await page.screenshot({ path: join(artifacts, '03-stale-comparison.png'), fullPage: true });
      await dialog
        .getByRole('button', { name: '已对照当前版本，继续整理修改', exact: true })
        .click();
      assert.equal((await stored('requirement:' + createdId)).digest, newestRevision);
      assert.equal(await dialog.getByLabel('目标与范围说明', { exact: true }).inputValue(), merged);
      await dialog
        .getByLabel('修改原因', { exact: true })
        .fill('Preserve the current target and add my clarification');
      assert.equal((await stored('requirement:' + createdId)).digest, newestRevision);
      await dialog.getByRole('button', { name: '保存修改', exact: true }).click();
      await page.getByRole('heading', { name: 'My recovered revision', exact: true }).waitFor();
      const saved = await local('/api/product/work/' + createdId);
      assert.equal(saved.requirement.task.outcome, merged);
      assert.equal(saved.requirement.task.intake.text, originalIntake);
      assert.equal(await stored('requirement:' + createdId), null);
      assert.equal(counts.edit, before + 1);
      await page.getByText('原始需求材料', { exact: true }).click();
      await page.getByText('Original request must remain intact.', { exact: false }).waitFor();
      await page.screenshot({ path: join(artifacts, '04-recovered-revision.png'), fullPage: true });
      await assert.rejects(stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
      assert.deepEqual(pageErrors, []);
    },
  );
  await step(
    'unproven HTTP 400 followed by a 404 inspection keeps the original pending request through reload',
    async () => {
      const before = counts.create;
      let submitted;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        submitted = route.request().postDataJSON();
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: '请求结果尚未确认，没有未写入的证明。' }),
        });
      };
      await page.route('**/api/product/work', intercept);
      const opened = await newCreation();
      let dialog = opened.dialog;
      const draftId = opened.draftId;
      await dialog.getByLabel('需求名称', { exact: true }).fill('Keep uncertain creation identity');
      await dialog
        .getByLabel('目标与材料', { exact: true })
        .fill('Do not replay an unknown request.');
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      await page.unroute('**/api/product/work', intercept);
      assert.equal(counts.create, before + 1);
      assert.deepEqual((await creationStored(draftId)).pending, submitted);
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).click();
      await dialog
        .getByText('当前还未读到这项需求。可以重试原创建请求，编号、材料和项目选择保持不变', {
          exact: false,
        })
        .waitFor();
      assert.equal(counts.create, before + 1);
      assert.deepEqual((await creationStored(draftId)).pending, submitted);
      for (const label of ['需求名称', '目标与材料', '所属项目'])
        assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), true);
      await page.reload({ waitUntil: 'networkidle' });
      dialog = await creationDialog(draftId);
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      assert.deepEqual((await creationStored(draftId)).pending, submitted);
      assert.equal(await dialog.getByLabel('目标与材料', { exact: true }).isDisabled(), true);
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).click();
      await dialog
        .getByText('当前还未读到这项需求。可以重试原创建请求，编号、材料和项目选择保持不变', {
          exact: false,
        })
        .waitFor();
      assert.equal(counts.create, before + 1);
      assert.deepEqual((await creationStored(draftId)).pending, submitted);
      assert.deepEqual(pageErrors, []);
    },
  );
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        steps,
        pageErrors,
        requestCounts: counts,
        creationDraftIds: [...creationDraftIds],
        creationStorageIdentity: 'create-work:<draftId>',
        nativeExecutionAllowed: false,
        artifacts,
        staleBasisChangedOnlyAfterConfirmation: steps.some(
          (step) => step.passed && step.name.startsWith('stale requirement'),
        ),
      },
      null,
      2,
    ),
  );
  console.log('DRAFT_ACCEPTANCE_REPORT ' + join(artifacts, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  await rm(root, { recursive: true, force: true });
}
