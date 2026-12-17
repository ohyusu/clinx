// Real isolated team delivery journeys. No external service or model execution.
// Pass an existing Playwright installation; all persisted records are synthetic.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixture } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  getTeamRequirement,
  reviseTeamRequirement,
  addTeamCandidate,
  getTeamEvent,
  getTeamCandidate,
} from '../dist/team-store.js';
import { uploadProductTeamArtifact } from '../dist/product-team-artifacts.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';
import { inspectTeamFeedbackAdoption } from '../dist/team-feedback.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-journey-20261104/team-delivery');
await mkdir(artifacts, { recursive: true });
const root = await realpath(await fixture());
const store = await realpath(await mkdtemp(join(tmpdir(), 'clinx-team-delivery-')));
const steps = [],
  errors = [],
  externalRequests = [],
  dispatch = [];
const scopeWrites = [],
  scopeReads = [],
  feedbackWrites = [],
  teamWrites = [];
let team, review, browser, teamPage, localPage, page;
let author, requirementId, originalCriteria, localLink, connectionId;
let selectedCandidate, needsWorkEvent, firstScope, firstTask;
const files = [
  {
    name: 'team-result.md',
    type: 'text/markdown',
    bytes: Buffer.from(
      '# Team Markdown\n\n| Criterion | Result |\n| --- | --- |\n| Original version | Readable |\n\n**Saved content**.',
    ),
  },
  {
    name: 'team-result.html',
    type: 'text/html',
    bytes: Buffer.from(
      '<h1>Team static HTML</h1><table><tr><th>Criterion</th></tr><tr><td>Readable</td></tr></table>' +
        '<script>window.syntheticTeamScriptRan=true</script><img src="https://reader.invalid/remote.png" onerror="window.syntheticTeamScriptRan=true">' +
        '<iframe src="https://reader.invalid/frame"></iframe>',
    ),
  },
  {
    name: 'team-result.png',
    type: 'image/png',
    bytes: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII=',
      'base64',
    ),
  },
];
const saved = [];
const head = async (id = requirementId) =>
  (await getTeamRequirement(store, author.credential, id)).requirement;
const resultHref = (candidate, id = requirementId) =>
  '/app/team/requirements/' +
  id +
  '?tab=results&' +
  new URLSearchParams({ candidate: candidate.id, candidateDigest: candidate.digest });
const sharedHref = () => '/app/team/work/' + connectionId + '/' + requirementId;
async function contract() {
  return JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'));
}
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
      visibleText: page ? (await page.locator('body').innerText()).slice(0, 14000) : '',
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function configurePage(target) {
  target.setDefaultTimeout(15000);
  target.on('pageerror', (error) => errors.push(error.message));
  await target.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      ![team.origin, review?.origin].includes(url.origin)
    ) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (
      request.method() === 'POST' &&
      /\/(?:host-turns|deliveries|host-session-creations|host-sessions)(?:\/|$)/.test(url.pathname)
    ) {
      dispatch.push(url.pathname);
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"Synthetic fixture forbids execution"}',
      });
    }
    return route.continue();
  });
  target.on('request', (request) => {
    const requestUrl = new URL(request.url());
    const path = requestUrl.pathname;
    if (request.method() === 'POST' && requestUrl.origin === team.origin) teamWrites.push(path);
    if (request.method() === 'POST' && path === '/tasks/change/api/team/scope')
      scopeWrites.push(request.postDataJSON());
    if (request.method() === 'GET' && path.startsWith('/tasks/change/api/team/scope/'))
      scopeReads.push(path);
    if (request.method() === 'POST' && path === '/tasks/change/api/team/feedback')
      feedbackWrites.push(request.postDataJSON().input);
  });
}
async function teamApi(path) {
  const response = await fetch(team.origin + path, {
    headers: { Authorization: 'Bearer ' + author.credential },
  });
  const data = await response.json();
  assert.equal(response.ok, true, JSON.stringify(data));
  return data;
}
async function goTeam(path) {
  page = teamPage;
  await teamPage.goto(team.origin + path, { waitUntil: 'networkidle' });
}
async function goLocal(path) {
  page = localPage;
  await localPage.goto(review.origin + path, { waitUntil: 'networkidle' });
}
async function setupLocal() {
  const credentialFile = join(root, '.synthetic-team-credential');
  await writeFile(credentialFile, author.credential, { mode: 0o600 });
  const input = {
    id: randomUUID(),
    name: 'Synthetic delivery connection',
    origin: team.origin,
    credentialFile,
    allowLoopback: true,
  };
  const preview = await previewTeamConnection(root, input);
  await saveTeamConnection(root, input, preview.digest);
  connectionId = input.id;
  const link = {
    id: randomUUID(),
    connectionId,
    requirementId,
    taskId: 'change',
    mode: 'existing',
  };
  const linked = await previewTeamLink(root, link);
  localLink = (await saveTeamLink(root, link, linked.digest)).record;
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowTeamWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
  });
  localPage = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  await configurePage(localPage);
  page = localPage;
  await localPage.goto(review.origin + sharedHref() + new URL(review.url).hash, {
    waitUntil: 'networkidle',
  });
}
async function openScope() {
  await goLocal(sharedHref());
  const response = localPage.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/tasks/change/api/team/scope/preview' &&
      response.request().method() === 'POST',
  );
  await localPage.getByRole('button', { name: '核对并采纳需求', exact: true }).click();
  const observed = await response;
  assert.equal(observed.ok(), true, await observed.text());
  const preview = await observed.json();
  await localPage
    .getByRole('dialog')
    .getByRole('button', { name: '确认采纳到本地', exact: true })
    .waitFor();
  return preview;
}
try {
  await initTeamStore(store, { name: 'Synthetic delivery team' });
  author = await addTeamMember(store, {
    id: 'author',
    name: 'Synthetic maintainer',
    role: 'maintainer',
  });
  await createTeamRequirement(store, author.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'legacy',
      title: '旧字符串标准兼容',
      outcome: 'Keep old requirements readable',
      acceptance: ['旧标准甲保持原意', '旧标准乙仍可审阅'],
    },
  });
  team = await startTeamServer(store, { port: 0 });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  teamPage = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  page = teamPage;
  await configurePage(teamPage);
  await goTeam('/app/team/requirements');
  await teamPage.getByLabel('访问凭据', { exact: true }).fill(author.credential);
  await teamPage.getByRole('button', { name: '连接', exact: true }).click();
  await teamPage.getByRole('heading', { name: '团队需求', exact: true }).waitFor();

  await step(
    'creating, editing and reordering acceptance criteria preserves their saved identities',
    async () => {
      await teamPage
        .locator('.page-heading')
        .getByRole('button', { name: '创建需求', exact: true })
        .click();
      const composer = teamPage.getByRole('form', { name: '开始一项新工作', exact: true });
      await composer
        .getByLabel('你想完成什么', { exact: true })
        .fill('Read the exact archived result and verify each criterion.');
      await composer.getByRole('button', { name: '开始整理需求', exact: true }).click();
      let dialog = teamPage.getByRole('dialog');
      await dialog.getByLabel('需求标题', { exact: true }).fill('团队交付真实旅程');
      await dialog
        .getByLabel('预期结果', { exact: true })
        .fill('Read the exact archived result and verify each criterion.');
      await dialog.getByRole('button', { name: '＋ 添加验收标准', exact: true }).click();
      await dialog
        .getByLabel('第 1 条验收标准', { exact: true })
        .fill('第一项标准：文件可独立阅读');
      await dialog.getByRole('button', { name: '＋ 添加验收标准', exact: true }).click();
      await dialog
        .getByLabel('第 2 条验收标准', { exact: true })
        .fill('第二项标准：修订关联原版本');
      await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await teamPage.getByRole('heading', { name: '团队交付真实旅程', exact: true }).waitFor();
      requirementId = new URL(teamPage.url()).pathname.split('/').at(-1);
      const initial = await head();
      assert.equal(initial.acceptance.length, 2);
      originalCriteria = initial.acceptance.map((item) => ({ ...item }));
      assert.ok(
        originalCriteria.every((item) => typeof item.id === 'string' && item.id.length > 0),
      );
      assert.notEqual(originalCriteria[0].id, originalCriteria[1].id);
      await teamPage.locator('details.team-management > summary').click();
      await teamPage.getByRole('button', { name: '编辑需求', exact: true }).click();
      dialog = teamPage.getByRole('dialog');
      await dialog
        .getByLabel('第 1 条验收标准', { exact: true })
        .fill('第一项标准：完整文件可独立阅读');
      await dialog.getByRole('button', { name: '下移第 1 条', exact: true }).click();
      assert.equal(
        await dialog.getByLabel('第 2 条验收标准', { exact: true }).inputValue(),
        '第一项标准：完整文件可独立阅读',
      );
      await dialog
        .getByLabel('变更说明', { exact: true })
        .fill('Synthetic user-reviewed requirement revision.');
      await dialog.getByRole('button', { name: '保存需求变更', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      const changed = await head();
      assert.deepEqual(
        changed.acceptance.map((item) => item.id),
        [originalCriteria[1].id, originalCriteria[0].id],
      );
      assert.equal(changed.acceptance[1].text, '第一项标准：完整文件可独立阅读');
      assert.equal(changed.contentRevision, initial.contentRevision + 1);
      originalCriteria = changed.acceptance;
    },
  );

  await step(
    'a saved candidate draft shows revised criterion text and cannot publish before explicit scope confirmation',
    async () => {
      const id = 'candidate-draft-scope';
      await createTeamRequirement(store, author.credential, {
        requestId: randomUUID(),
        requirement: {
          id,
          title: '陈旧成果草稿核对',
          outcome: 'Review current criteria before publishing a saved candidate draft.',
          acceptance: [
            { id: 'first', text: '原始第一项标准' },
            { id: 'second', text: '原始第二项标准' },
          ],
        },
      });
      await goTeam('/app/team/requirements/' + id);
      await teamPage.getByRole('button', { name: '提交成果', exact: true }).first().click();
      let dialog = teamPage.getByRole('dialog');
      const summary = 'Retain this original candidate draft across the requirement revision.';
      await dialog.getByLabel('交付说明', { exact: true }).fill(summary);
      await dialog
        .getByLabel('成果链接', { exact: true })
        .fill('https://example.test/reviewed-result');
      await dialog.locator('details > summary').filter({ hasText: '成果版本' }).click();
      await dialog.getByLabel('代码或来源版本', { exact: true }).fill('fixture-source-v1');
      await dialog.getByLabel('成果版本', { exact: true }).fill('fixture-build-v1');
      await dialog.getByRole('button', { name: '保存草稿并关闭', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });

      const before = await head(id);
      const criteria = [
        { id: 'second', text: '当前第一项：说明实际限制并保留原始依据' },
        { id: 'first', text: '当前第二项：可独立阅读完整交付成果' },
      ];
      await reviseTeamRequirement(store, author.credential, id, {
        requestId: randomUUID(),
        expectedRevision: before.revision,
        content: {
          title: before.title,
          outcome: before.outcome,
          acceptance: criteria,
        },
        reason: 'A second review changes and reorders the acceptance criteria.',
      });
      const current = await head(id);
      await goTeam('/app/team/requirements/' + id);
      await teamPage.getByRole('button', { name: '提交成果', exact: true }).first().click();
      dialog = teamPage.getByRole('dialog');
      await dialog.getByText('交付约定已经变化', { exact: true }).waitFor();
      await dialog.getByText('查看当前交付约定', { exact: true }).click();
      assert.deepEqual(
        await dialog.locator('ol li').allTextContents(),
        criteria.map((item) => item.text),
      );
      assert.equal((await dialog.innerText()).includes('[object Object]'), false);
      assert.equal(await dialog.getByLabel('交付说明', { exact: true }).inputValue(), summary);
      const endpoint = '/api/team/requirements/' + id + '/candidates';
      const writesBefore = teamWrites.filter((path) => path === endpoint).length;
      await dialog.getByRole('button', { name: '提交成果供审阅', exact: true }).click();
      await dialog
        .getByRole('alert')
        .getByText('请先对照当前交付约定并确认成果草稿。', { exact: true })
        .waitFor();
      assert.equal(teamWrites.filter((path) => path === endpoint).length, writesBefore);
      await dialog
        .getByRole('checkbox', { name: '我已对照当前约定，继续准备此成果', exact: true })
        .check();
      await dialog.getByRole('button', { name: '提交成果供审阅', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      const published = await teamApi(
        '/api/team/requirements/' + id + '/events?kind=candidate&order=desc&limit=10',
      );
      assert.equal(published.items.length, 1);
      assert.equal(published.items[0].data.requirementRevision, current.contentRevision);
      assert.equal(published.items[0].data.summary, summary);
      assert.equal(teamWrites.filter((path) => path === endpoint).length, writesBefore + 1);
    },
  );

  await step(
    'legacy string criteria remain readable and convert to stable identities when explicitly edited',
    async () => {
      const before = await head('legacy');
      assert.equal(typeof before.acceptance[0], 'string');
      await goTeam('/app/team/requirements/legacy');
      await teamPage.locator('details.team-management > summary').click();
      await teamPage.getByRole('button', { name: '编辑需求', exact: true }).click();
      const dialog = teamPage.getByRole('dialog');
      assert.equal(
        await dialog.getByLabel('第 1 条验收标准', { exact: true }).inputValue(),
        before.acceptance[0],
      );
      await dialog.getByRole('button', { name: '下移第 1 条', exact: true }).click();
      await dialog
        .getByLabel('变更说明', { exact: true })
        .fill('Synthetic user-reviewed requirement revision.');
      await dialog.getByRole('button', { name: '保存需求变更', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      const after = await head('legacy');
      assert.deepEqual(after.acceptance, [
        { id: 'legacy-r1-i2', text: before.acceptance[1] },
        { id: 'legacy-r1-i1', text: before.acceptance[0] },
      ]);
    },
  );

  for (const file of files) {
    const uploaded = await uploadProductTeamArtifact(store, author.credential, {
      requestId: randomUUID(),
      name: file.name,
      mediaType: file.type,
      bytes: file.bytes,
    });
    const current = await head();
    const receipt = await addTeamCandidate(store, author.credential, requirementId, {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      candidate: {
        id: randomUUID(),
        requirementRevision: current.contentRevision,
        sourceRevision: 'synthetic-' + file.name,
        artifactRevision: uploaded.artifact.sha256,
        url: team.origin + uploaded.artifact.href,
        summary: 'Exact shared ' + file.name,
        sha256: uploaded.artifact.sha256,
      },
    });
    const event = await getTeamEvent(
      store,
      author.credential,
      requirementId,
      receipt.receipt.eventId,
    );
    saved.push({ file, artifact: uploaded.artifact, candidate: event.event.data });
  }
  selectedCandidate = saved[0].candidate;

  await step(
    'default candidate remains pinned across detail tabs when a later candidate arrives',
    async () => {
      const pinned = saved.at(-1).candidate;
      await goTeam('/app/team/requirements/' + requirementId);
      await teamPage.getByRole('heading', { name: '逐项验收', exact: true }).waitFor();
      assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), pinned.id);
      assert.equal(new URL(teamPage.url()).searchParams.get('candidateDigest'), pinned.digest);
      const tabs = teamPage.getByRole('navigation', { name: '需求详情', exact: true });
      const overview = tabs.getByRole('link', { name: '交付约定', exact: true });
      const observedHref = new URL(await overview.getAttribute('href'), team.origin);
      assert.equal(observedHref.searchParams.get('candidate'), pinned.id);
      assert.equal(observedHref.searchParams.get('candidateDigest'), pinned.digest);
      const current = await head();
      const receipt = await addTeamCandidate(store, author.credential, requirementId, {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        candidate: {
          id: randomUUID(),
          requirementRevision: current.contentRevision,
          sourceRevision: 'synthetic-later-arrival',
          artifactRevision: saved[0].artifact.sha256,
          url: team.origin + saved[0].artifact.href,
          summary: 'A later version must not replace the observed selection',
          sha256: saved[0].artifact.sha256,
        },
      });
      const later = (
        await getTeamEvent(store, author.credential, requirementId, receipt.receipt.eventId)
      ).event.data;
      assert.notEqual(later.id, pinned.id);
      const writesBefore = teamWrites.length;
      await overview.click();
      await teamPage.getByRole('heading', { name: '预期结果', exact: true }).waitFor();
      assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), pinned.id);
      await teamPage
        .getByRole('navigation', { name: '需求详情', exact: true })
        .getByRole('link', { name: '成果与审阅', exact: true })
        .click();
      await teamPage.getByRole('heading', { name: '逐项验收', exact: true }).waitFor();
      assert.equal(
        await teamPage.getByLabel('选择成果版本', { exact: true }).inputValue(),
        pinned.id,
      );
      assert.equal(new URL(teamPage.url()).searchParams.get('candidateDigest'), pinned.digest);
      assert.equal(teamWrites.length, writesBefore);
    },
  );

  await step(
    'Markdown tables, static HTML and raster files read online and return to their exact candidate without remote requests or scripts',
    async () => {
      for (const [index, item] of saved.entries()) {
        await goTeam(resultHref(item.candidate));
        await teamPage.getByRole('link', { name: '阅读附件', exact: true }).first().click();
        const url = new URL(teamPage.url());
        assert.equal(url.searchParams.get('requirement'), requirementId);
        assert.equal(url.searchParams.get('candidate'), item.candidate.id);
        assert.equal(url.searchParams.get('candidateDigest'), item.candidate.digest);
        if (index === 0) {
          await teamPage.getByRole('cell', { name: 'Readable', exact: true }).waitFor();
          await teamPage.getByRole('button', { name: '查看源码', exact: true }).click();
          assert.match(
            await teamPage.locator('.reader-source').innerText(),
            /\| Original version \| Readable \|/,
          );
        } else if (index === 1) {
          await teamPage.getByRole('heading', { name: 'Team static HTML', exact: true }).waitFor();
          assert.equal(
            await teamPage.locator('.document-reader script,.document-reader iframe').count(),
            0,
          );
          assert.equal(await teamPage.evaluate(() => window.syntheticTeamScriptRan), undefined);
        } else await teamPage.getByRole('img', { name: 'team-result.png', exact: true }).waitFor();
        await teamPage.getByRole('link', { name: '返回此版成果与验收', exact: true }).click();
        assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), item.candidate.id);
        assert.equal(
          new URL(teamPage.url()).searchParams.get('candidateDigest'),
          item.candidate.digest,
        );
        await teamPage.getByRole('heading', { name: '逐项验收', exact: true }).waitFor();
      }
      assert.deepEqual(externalRequests, []);
      await teamPage.screenshot({
        path: join(artifacts, '01-team-exact-result.png'),
        fullPage: true,
      });
    },
  );

  await step(
    'wrong candidate digest or mismatched artifact never invents requirement context or silently changes the selected version',
    async () => {
      const item = saved[0];
      const bad = '0'.repeat(64);
      await goTeam(
        '/app/team/artifacts/' +
          item.artifact.id +
          '?' +
          new URLSearchParams({
            requirement: requirementId,
            candidate: item.candidate.id,
            candidateDigest: bad,
          }),
      );
      await teamPage.getByRole('button', { name: '重新核对来源', exact: true }).waitFor();
      assert.equal(
        await teamPage.getByRole('link', { name: '返回此版成果与验收', exact: true }).count(),
        0,
      );
      assert.equal(new URL(teamPage.url()).searchParams.get('candidateDigest'), bad);
      await goTeam(
        '/app/team/artifacts/' +
          item.artifact.id +
          '?' +
          new URLSearchParams({
            requirement: requirementId,
            candidate: saved[1].candidate.id,
            candidateDigest: saved[1].candidate.digest,
          }),
      );
      await teamPage
        .getByText('此附件与指定成果版本不一致，当前独立阅读此附件。', { exact: true })
        .waitFor();
      assert.equal(
        await teamPage.getByRole('link', { name: '返回此版成果与验收', exact: true }).count(),
        0,
      );
      await goTeam(
        '/app/team/requirements/' +
          requirementId +
          '?tab=results&' +
          new URLSearchParams({ candidate: item.candidate.id, candidateDigest: bad }),
      );
      await teamPage.getByRole('heading', { name: '指定成果暂时无法打开', exact: true }).waitFor();
      assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), item.candidate.id);
      assert.equal(new URL(teamPage.url()).searchParams.get('candidateDigest'), bad);
      assert.equal(await teamPage.getByRole('button', { name: /^验收第/ }).count(), 0);
    },
  );

  await step(
    'one accepted criterion stays partial and a needs-work criterion is saved against the precise candidate',
    async () => {
      await goTeam(resultHref(selectedCandidate));
      await teamPage.getByRole('button', { name: '验收第 1 项', exact: true }).click();
      let dialog = teamPage.getByRole('dialog');
      await dialog.getByLabel('审阅结论', { exact: true }).selectOption('accepted');
      await dialog
        .getByLabel('审阅说明', { exact: true })
        .fill('Synthetic first criterion verified against the archived file.');
      await dialog.getByRole('button', { name: '提交审阅结论', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await teamPage.getByText('1 / 2 项已确认', { exact: true }).waitFor();
      let observed = await getTeamCandidate(
        store,
        author.credential,
        requirementId,
        selectedCandidate.id,
        selectedCandidate.digest,
      );
      assert.equal(observed.event.review.acceptedCount, 1);
      assert.equal(observed.event.review.totalCount, 2);
      assert.notEqual(observed.event.review.state, 'accepted');
      await teamPage.getByRole('button', { name: '验收第 2 项', exact: true }).click();
      dialog = teamPage.getByRole('dialog');
      await dialog.getByLabel('审阅结论', { exact: true }).selectOption('needs-work');
      await dialog
        .getByLabel('审阅说明', { exact: true })
        .fill('Synthetic exact criterion needs an additional original example.');
      await dialog.getByRole('button', { name: '提交审阅结论', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await teamPage.getByText('仍有待修改项', { exact: true }).waitFor();
      observed = await getTeamCandidate(
        store,
        author.credential,
        requirementId,
        selectedCandidate.id,
        selectedCandidate.digest,
      );
      assert.equal(observed.event.review.state, 'needs-work');
      const events = await teamApi(
        '/api/team/requirements/' + requirementId + '/events?kind=decision&order=desc&limit=10',
      );
      needsWorkEvent = events.items.find(
        (item) => item.data.kind === 'acceptance' && item.data.verdict === 'needs-work',
      );
      assert.equal(needsWorkEvent.data.acceptanceId, originalCriteria[1].id);
      assert.deepEqual(needsWorkEvent.data.candidate, {
        id: selectedCandidate.id,
        digest: selectedCandidate.digest,
      });
    },
  );

  await step(
    'feedback list action opens feedback and returns to the original search and filter',
    async () => {
      const query = new URLSearchParams({ view: 'feedback', q: '团队交付真实旅程' });
      const listHref = '/app/team/requirements?' + query;
      await goTeam(listHref);
      const row = teamPage.locator('tbody tr').filter({
        has: teamPage.getByRole('link', { name: '团队交付真实旅程', exact: true }),
      });
      await row.getByRole('link', { name: /条反馈$/ }).click();
      await teamPage.getByRole('heading', { name: '反馈与处理进展', exact: true }).waitFor();
      assert.equal(new URL(teamPage.url()).searchParams.get('tab'), 'feedback');
      const writesBefore = teamWrites.length;
      await teamPage.getByRole('link', { name: '← 返回需求列表', exact: true }).click();
      await teamPage.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
      assert.equal(new URL(teamPage.url()).pathname + new URL(teamPage.url()).search, listHref);
      assert.equal(
        await teamPage.getByLabel('搜索团队需求', { exact: true }).inputValue(),
        '团队交付真实旅程',
      );
      assert.equal(await teamPage.getByLabel('需求筛选', { exact: true }).inputValue(), 'feedback');
      assert.equal(teamWrites.length, writesBefore);
    },
  );

  await step(
    'the actual needs-work acceptance event enters the same local work feedback chain without starting execution',
    async () => {
      await setupLocal();
      await localPage
        .getByRole('navigation', { name: '团队需求详情', exact: true })
        .getByRole('link', { name: '反馈', exact: true })
        .click();
      assert.equal(new URL(localPage.url()).searchParams.get('tab'), 'feedback');
      await localPage.getByRole('button', { name: '接到本地处理', exact: true }).click();
      const dialog = localPage.getByRole('dialog');
      await dialog.getByRole('button', { name: '查看反馈与原成果', exact: true }).click();
      await dialog.getByRole('button', { name: '保存到本地工作', exact: true }).click();
      await dialog.getByRole('link', { name: '继续处理这条反馈', exact: true }).waitFor();
      assert.equal(feedbackWrites.length, 1);
      const adopted = await inspectTeamFeedbackAdoption(root, feedbackWrites[0].id, 'change');
      assert.equal(adopted.state, 'saved');
      assert.equal(adopted.record.remote.event.id, needsWorkEvent.id);
      assert.equal(adopted.record.remote.event.data.acceptanceId, originalCriteria[1].id);
      assert.deepEqual(adopted.record.feedback.teamSource.candidate, {
        id: selectedCandidate.id,
        digest: selectedCandidate.digest,
      });
      await dialog.getByRole('link', { name: '继续处理这条反馈', exact: true }).click();
      await localPage.getByRole('heading', { name: '正在处理团队反馈', exact: true }).waitFor();
      assert.deepEqual(dispatch, []);
    },
  );

  await step(
    'a requirement revision makes historical candidate acceptance read-only instead of completing the current requirement',
    async () => {
      await goTeam('/app/team/requirements/' + requirementId);
      await teamPage.locator('details.team-management > summary').click();
      await teamPage.getByRole('button', { name: '编辑需求', exact: true }).click();
      const dialog = teamPage.getByRole('dialog');
      await dialog
        .getByLabel('预期结果', { exact: true })
        .fill('Updated delivery scope requires the original example and precise review.');
      await dialog
        .getByLabel('变更说明', { exact: true })
        .fill('Synthetic user-reviewed requirement revision.');
      await dialog.getByRole('button', { name: '保存需求变更', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await goTeam(resultHref(selectedCandidate));
      await teamPage.getByRole('heading', { name: '此版本的验收记录', exact: true }).waitFor();
      await teamPage.getByText('历史版本，不影响当前验收', { exact: true }).waitFor();
      assert.equal(await teamPage.getByRole('button', { name: /^(验收第|更新第)/ }).count(), 0);
      const observed = await getTeamCandidate(
        store,
        author.credential,
        requirementId,
        selectedCandidate.id,
        selectedCandidate.digest,
      );
      assert.equal(observed.event.appliesToCurrentRequirement, false);
      assert.equal(observed.event.review.appliesToCurrentRequirement, false);
      assert.deepEqual(
        (await head()).acceptance.map((item) => item.id),
        originalCriteria.map((item) => item.id),
      );
    },
  );

  await step(
    'scope preview and explicit adoption write real local contract obligations while preserving existing checks',
    async () => {
      const before = await contract();
      firstScope = await openScope();
      assert.equal(firstScope.taskId, 'change');
      assert.equal(firstScope.input.linkId, localLink.id);
      assert.equal(firstScope.canApply, true);
      assert.equal(firstScope.criteria.filter((item) => item.change === 'added').length, 2);
      assert.deepEqual(await contract(), before);
      const dialog = localPage.getByRole('dialog');
      await dialog.getByRole('button', { name: '确认采纳到本地', exact: true }).click();
      await dialog.getByText('团队需求已写入当前本地开发约定。', { exact: true }).waitFor();
      firstTask = await contract();
      assert.notDeepEqual(firstTask, before);
      assert.deepEqual(
        firstTask.obligations.find((item) => item.id === 'behavior'),
        before.obligations.find((item) => item.id === 'behavior'),
      );
      for (const item of firstScope.criteria.filter((item) => item.change !== 'removed'))
        assert.equal(
          firstTask.obligations.find((obligation) => obligation.id === item.obligationId)
            .description,
          item.text,
        );
      for (const change of firstScope.changes.filter((item) =>
        ['title', 'outcome', 'scope'].includes(item.field),
      ))
        assert.deepEqual(firstTask[change.field], change.after);
      assert.equal(firstTask.teamScopes.length, 1);
      assert.deepEqual(dispatch, []);
      await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    },
  );

  await step(
    'lost committed scope response recovers by original operation GET and preserves stable obligation identities across team changes',
    async () => {
      const current = await head();
      await reviseTeamRequirement(store, author.credential, requirementId, {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        reason: 'Synthetic follow-up scope adoption and recovery.',
        content: {
          title: current.title,
          outcome: current.outcome + ' Include the expanded example.',
          acceptance: [
            { ...current.acceptance[0], text: current.acceptance[0].text + '（补充细节）' },
            current.acceptance[1],
            { id: randomUUID(), text: '新增标准：复核操作可恢复' },
          ],
        },
      });
      const preview = await openScope();
      assert.equal(
        preview.criteria.find((item) => item.id === originalCriteria[0].id).change,
        'changed',
      );
      const oldMapping = firstScope.criteria.find((item) => item.id === originalCriteria[0].id);
      assert.equal(
        preview.criteria.find((item) => item.id === originalCriteria[0].id).obligationId,
        oldMapping.obligationId,
      );
      const beforeWrites = scopeWrites.length,
        beforeReads = scopeReads.length;
      let committed;
      const endpoint = '**/tasks/change/api/team/scope';
      const drop = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        committed = response.status();
        await route.abort('failed');
      };
      await localPage.route(endpoint, drop);
      let dialog = localPage.getByRole('dialog');
      await dialog.getByRole('button', { name: '确认采纳到本地', exact: true }).click();
      await dialog
        .getByText('请先核对这次保存的结果，输入和版本信息已保留。', { exact: true })
        .waitFor();
      assert.ok([200, 201].includes(committed));
      assert.equal(scopeWrites.length, beforeWrites + 1);
      const original = scopeWrites.at(-1);
      const committedContract = await contract();
      assert.equal(
        committedContract.obligations.find((item) => item.id === oldMapping.obligationId)
          .description,
        preview.criteria.find((item) => item.id === originalCriteria[0].id).text,
      );
      await localPage.unroute(endpoint, drop);
      await goLocal(sharedHref());
      await localPage.getByRole('button', { name: '核对并采纳需求', exact: true }).click();
      dialog = localPage.getByRole('dialog');
      await dialog.getByText('团队需求已写入当前本地开发约定。', { exact: true }).waitFor();
      assert.equal(scopeWrites.length, beforeWrites + 1);
      assert.ok(scopeReads.length > beforeReads);
      assert.ok(scopeReads.at(-1).endsWith(original.input.id));
      assert.deepEqual(await contract(), committedContract);
      assert.deepEqual(dispatch, []);
      assert.deepEqual(errors, []);
      assert.deepEqual(externalRequests, []);
      await localPage.screenshot({
        path: join(artifacts, '02-scope-recovered.png'),
        fullPage: true,
      });
    },
  );

  let composedCandidate, composition;
  const compose = async (value, summary) => {
    const current = await head();
    const receipt = await addTeamCandidate(store, author.credential, requirementId, {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      candidate: {
        id: randomUUID(),
        requirementRevision: current.contentRevision,
        sourceRevision: 'synthetic-composition-reference',
        artifactRevision: 'synthetic-three-file-result',
        url: team.origin + saved[0].artifact.href,
        summary,
        sha256: saved[0].artifact.sha256,
        composition: value,
      },
    });
    return (await getTeamEvent(store, author.credential, requirementId, receipt.receipt.eventId))
      .event.data;
  };
  await step(
    'a secondary file in a real multi-file candidate reads online and returns to the original candidate',
    async () => {
      composition = {
        candidate: { id: randomUUID(), digest: 'c'.repeat(64) },
        components: [
          {
            id: 'documents',
            title: 'Synthetic documents',
            dependsOn: [],
            artifacts: ['markdown', 'html'],
          },
          { id: 'image', title: 'Synthetic image', dependsOn: ['documents'], artifacts: ['image'] },
        ],
        artifacts: saved.map((item, index) => ({
          id: ['markdown', 'html', 'image'][index],
          teamArtifactId: item.artifact.id,
          name: item.artifact.name,
          mediaType: item.artifact.mediaType,
          size: item.artifact.size,
          sha256: item.artifact.sha256,
          url: team.origin + item.artifact.href,
          componentIds: index < 2 ? ['documents'] : ['image'],
        })),
      };
      composedCandidate = await compose(composition, 'Synthetic multi-file reader result');
      await goTeam(resultHref(composedCandidate));
      await teamPage
        .locator('a[href*="/app/team/artifacts/' + saved[1].artifact.id + '"]')
        .first()
        .click();
      await teamPage.getByRole('heading', { name: 'Team static HTML', exact: true }).waitFor();
      assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), composedCandidate.id);
      assert.equal(
        new URL(teamPage.url()).searchParams.get('candidateDigest'),
        composedCandidate.digest,
      );
      await teamPage.getByRole('link', { name: '返回此版成果与验收', exact: true }).click();
      assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), composedCandidate.id);
      assert.equal(
        new URL(teamPage.url()).searchParams.get('candidateDigest'),
        composedCandidate.digest,
      );
      await teamPage.getByRole('heading', { name: '逐项验收', exact: true }).waitFor();
    },
  );
  await step(
    'a wrong saved secondary file hash cannot establish candidate context or review actions',
    async () => {
      const corrupted = structuredClone(composition);
      corrupted.artifacts[1].sha256 = '0'.repeat(64);
      const badCandidate = await compose(corrupted, 'Synthetic declared secondary hash mismatch');
      await goTeam(
        '/app/team/artifacts/' +
          saved[1].artifact.id +
          '?' +
          new URLSearchParams({
            requirement: requirementId,
            candidate: badCandidate.id,
            candidateDigest: badCandidate.digest,
          }),
      );
      await teamPage.getByRole('button', { name: '重新核对来源', exact: true }).waitFor();
      await teamPage.getByRole('heading', { name: 'Team static HTML', exact: true }).waitFor();
      assert.equal(
        await teamPage.getByRole('link', { name: '返回此版成果与验收', exact: true }).count(),
        0,
      );
      assert.equal(
        await teamPage.getByRole('button', { name: '对此版成果提反馈', exact: true }).count(),
        0,
      );
      assert.equal(new URL(teamPage.url()).searchParams.get('candidate'), badCandidate.id);
      assert.equal(
        new URL(teamPage.url()).searchParams.get('candidateDigest'),
        badCandidate.digest,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(dispatch, []);
      await teamPage.screenshot({
        path: join(artifacts, '03-secondary-hash-rejected.png'),
        fullPage: true,
      });
    },
  );
  await step(
    'viewer can read the workspace while creation, editing and review writes stay unavailable',
    async () => {
      const viewer = await addTeamMember(store, {
        id: 'viewer',
        name: 'Synthetic read-only member',
        role: 'viewer',
      });
      const viewerPage = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
        locale: 'zh-CN',
      });
      page = viewerPage;
      await configurePage(viewerPage);
      try {
        await viewerPage.goto(team.origin + '/app/team/requirements', { waitUntil: 'networkidle' });
        await viewerPage.getByLabel('访问凭据', { exact: true }).fill(viewer.credential);
        await viewerPage.getByRole('button', { name: '连接', exact: true }).click();
        await viewerPage.getByRole('heading', { name: '团队需求', exact: true }).waitFor();
        assert.equal(
          await viewerPage.getByRole('button', { name: '新建需求', exact: true }).count(),
          0,
        );
        assert.equal(
          await viewerPage.getByRole('button', { name: '创建需求', exact: true }).count(),
          0,
        );
        const writesBefore = teamWrites.length;
        await viewerPage.getByRole('link', { name: '团队交付真实旅程', exact: true }).click();
        await viewerPage.getByRole('heading', { name: '团队交付真实旅程', exact: true }).waitFor();
        assert.equal(
          await viewerPage.getByRole('button', { name: '编辑需求', exact: true }).count(),
          0,
        );
        assert.equal(
          await viewerPage.getByRole('button', { name: '提交成果', exact: true }).count(),
          0,
        );
        assert.equal(
          await viewerPage.getByRole('button', { name: '发表反馈', exact: true }).count(),
          0,
        );
        assert.equal(await viewerPage.getByRole('button', { name: /^(验收第|更新第)/ }).count(), 0);
        await viewerPage
          .getByRole('navigation', { name: '需求详情', exact: true })
          .getByRole('link', { name: '反馈', exact: true })
          .click();
        await viewerPage.getByRole('heading', { name: '反馈与处理进展', exact: true }).waitFor();
        assert.equal(teamWrites.length, writesBefore);
        await viewerPage.screenshot({
          path: join(artifacts, '04-viewer-feedback.png'),
          fullPage: true,
        });
      } finally {
        await viewerPage.close();
        page = teamPage;
      }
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
        fixture: 'temporary synthetic local workspace and team store; no model execution',
        steps,
        passed: steps.filter((item) => item.passed).length,
        failed: steps.filter((item) => !item.passed).length,
        errors,
        externalRequests,
        executionDispatch: dispatch,
        requestCounts: {
          scopeWrites: scopeWrites.length,
          scopeReads: scopeReads.length,
          feedbackWrites: feedbackWrites.length,
        },
        mockedPersistence: false,
      },
      null,
      2,
    ),
  );
  console.log('TEAM_DELIVERY_JOURNEY_REPORT ' + join(artifacts, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  if (team) await team.close();
  await rm(root, { recursive: true, force: true });
  await rm(store, { recursive: true, force: true });
}
