// Real isolated multi-file publication, dependency, evidence and recovery journeys.
// Only a temporary synthetic check command runs; no model or user source executes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fixture, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask, reviseTask } from '../dist/task.js';
import { saveCandidate, readCandidate } from '../dist/experience-candidates.js';
import { verify } from '../dist/verify.js';
import { inspectReceiptArtifacts } from '../dist/review-receipts.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  getTeamCandidate,
  getTeamRequirement,
  reviseTeamRequirement,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';
import { previewTeamScopeAdoption, saveTeamScopeAdoption } from '../dist/team-scope-adoption.js';
import { startReview } from '../dist/review.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const output = resolve(process.argv[3] || '.clinx/product-journey-20261104/multi-publication');
await mkdir(output, { recursive: true });
const root = await realpath(await fixture());
const store = await realpath(await mkdtemp(join(tmpdir(), 'clinx-multi-publication-')));
const steps = [],
  errors = [],
  externalRequests = [],
  dispatch = [];
const remoteCalls = [],
  localSubmissions = [],
  localReceipts = [],
  localContinuations = [];
const previewInputs = [];
const relayControl = { dropUploadNumber: 0, uploadCount: 0, unknownId: null, hideUnknown: false };
let team,
  relay,
  review,
  browser,
  page,
  author,
  link,
  candidate,
  legacyCandidate,
  verificationSelection;
let chosenPreview, confirmed, noEvidencePreview, comparisonPair;
const comparisonChecks = [];
let bundleKey;
const base = '/tasks/change/api/team/publications';
const files = [
  {
    id: 'api-doc',
    path: '.clinx/inbox/api/readme.md',
    text: '# API document\n\nOriginal API behavior.',
    owners: ['api'],
  },
  {
    id: 'api-schema',
    path: '.clinx/inbox/api/delivery-contract-and-validation-notes-for-the-synthetic-dependent-client-2026-11-04.json',
    text: '{"version":1,"status":"synthetic"}',
    owners: ['api'],
  },
  {
    id: 'client-doc',
    path: '.clinx/inbox/client/readme.md',
    text: '# Client document\n\nDepends on the API definition.',
    owners: ['client'],
  },
];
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
      visibleText: page ? (await page.locator('body').innerText()).slice(0, 15000) : '',
    });
    await page?.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => {});
    throw error;
  }
}
async function request(path, method = 'GET', body, expected = true) {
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
  if (expected) assert.equal(response.ok, true, JSON.stringify(data));
  return { response, data };
}
async function readDraft(key) {
  return page.evaluate(async (key) => (await import('/product-assets/ui.js')).readDraft(key), key);
}
const uploadCalls = () =>
  remoteCalls.filter(
    (call) => call.method === 'POST' && call.path.startsWith('/api/product/artifacts/'),
  );
const candidateCalls = () =>
  remoteCalls.filter((call) => call.method === 'POST' && call.path.endsWith('/candidates'));
async function startRelay(upstream) {
  const server = createServer(async (incoming, outgoing) => {
    const path = incoming.url || '/';
    remoteCalls.push({ method: incoming.method, path });
    try {
      if (
        relayControl.hideUnknown &&
        relayControl.unknownId &&
        path === '/api/product/artifacts/requests/' + relayControl.unknownId
      ) {
        outgoing.writeHead(404, { 'content-type': 'application/json' });
        outgoing.end(
          JSON.stringify({
            error: { code: 'not_found', message: 'Synthetic receipt temporarily unavailable' },
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const headers = { Authorization: incoming.headers.authorization, Origin: upstream };
      for (const name of ['content-type', 'x-clinx-file-name', 'x-clinx-media-type'])
        if (incoming.headers[name]) headers[name] = incoming.headers[name];
      const remote = await fetch(upstream + path, {
        method: incoming.method,
        headers,
        ...(body.length ? { body } : {}),
        redirect: 'error',
      });
      const bytes = Buffer.from(await remote.arrayBuffer());
      const upload = incoming.method === 'POST' && path.startsWith('/api/product/artifacts/');
      if (upload) {
        relayControl.uploadCount++;
        if (relayControl.uploadCount === relayControl.dropUploadNumber) {
          relayControl.unknownId = path.split('/').at(-1);
          assert.equal(remote.ok, true);
          outgoing.destroy();
          return;
        }
      }
      outgoing.writeHead(remote.status, {
        'content-type': remote.headers.get('content-type') || 'application/octet-stream',
      });
      outgoing.end(bytes);
    } catch {
      outgoing.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
async function saveResult(single = false) {
  const id = randomUUID();
  const build = {
    identity: 'synthetic-multi-build',
    inputs: [
      {
        source: 'main',
        scope: 'Synthetic source',
        files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
      },
    ],
    configuration: [],
    records: ['build'],
  };
  await saveCandidate(root, 'change', {
    version: 1,
    id,
    title: single ? 'Legacy single-file result' : 'Two components and three exact files',
    producer: {
      kind: 'external',
      identity: 'synthetic-browser-fixture',
      description: 'Temporary acceptance fixture',
    },
    components: single
      ? [{ id: 'legacy', title: 'Legacy document', build, artifacts: ['old-file'], dependsOn: [] }]
      : [
          {
            id: 'api',
            title: 'Synthetic API',
            build,
            artifacts: ['api-doc', 'api-schema'],
            dependsOn: [],
          },
          {
            id: 'client',
            title: 'Synthetic client',
            build,
            artifacts: ['client-doc'],
            dependsOn: ['api'],
          },
        ],
    artifacts: single
      ? [{ id: 'old-file', kind: 'local', original: 'old-file' }]
      : files.map((file) => ({ id: file.id, kind: 'local', original: file.id })),
    entries: [],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Synthetic build declaration' },
      ...(single
        ? [{ id: 'old-file', path: files[0].path, description: 'Original legacy document' }]
        : files.map((file) => ({
            id: file.id,
            path: file.path,
            description: 'Original ' + file.id,
          }))),
    ],
    limitations: ['Synthetic evidence and files; no production or model execution'],
  });
  return { id, ...(await readCandidate(root, 'change', id)) };
}
async function goResult(value = candidate) {
  await page.goto(review.origin + '/app/work/change?view=results&candidate=' + value.id, {
    waitUntil: 'networkidle',
  });
}
async function revealDeliveryControls() {
  const details = page.locator('details.result-delivery');
  await details.waitFor();
  if (!(await details.evaluate((node) => node.open)))
    await details.locator('summary').first().click();
}
async function openBundle() {
  await revealDeliveryControls();
  await page.getByRole('button', { name: '提交成果组合', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[data-artifact-id="api-doc"]').waitFor();
  return dialog;
}
async function prepare(dialog) {
  const response = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === base + '/preview' &&
      response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: '查看提交内容', exact: true }).click();
  const observed = await response;
  assert.equal(observed.ok(), true, await observed.text());
  const data = await observed.json();
  await dialog.getByRole('button', { name: '提交这组成果', exact: true }).waitFor();
  return data;
}

const visualChecks = [];
async function responsiveScreenshots(target, stem) {
  for (const [name, size] of [
    ['desktop', { width: 1440, height: 1000 }],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    await target.setViewportSize(size);
    await target.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelectorAll('dialog .dialog-body').forEach((body) => {
        body.scrollTop = 0;
        body.scrollLeft = 0;
      });
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const path = join(output, stem + '-' + name + '.png');
    await target.screenshot({ path, fullPage: true, animations: 'disabled' });
    const layout = await target.evaluate(() => {
      const sidebar = document.querySelector('.sidebar');
      const style = sidebar ? getComputedStyle(sidebar) : null;
      const bounds = sidebar?.getBoundingClientRect();
      const describeBounds = (element) => {
        const rect = element.getBoundingClientRect();
        const computed = getComputedStyle(element);
        return {
          tag: element.tagName.toLowerCase(),
          className: element.className,
          text: (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 140),
          left: rect.left,
          right: rect.right,
          top: rect.top,
          width: rect.width,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          display: computed.display,
          position: computed.position,
          cssWidth: computed.width,
          minWidth: computed.minWidth,
          maxWidth: computed.maxWidth,
          whiteSpace: computed.whiteSpace,
          overflowX: computed.overflowX,
          flexShrink: computed.flexShrink,
          gridTemplateColumns: computed.gridTemplateColumns,
        };
      };
      const overflowing = document.documentElement.scrollWidth > innerWidth + 1;
      return {
        viewport: innerWidth,
        scrollX,
        scrollY,
        dialogBodyScrollTop: document.querySelector('dialog .dialog-body')?.scrollTop ?? null,
        documentWidth: document.documentElement.scrollWidth,
        overflowElements: overflowing
          ? [...document.body.querySelectorAll('*')]
              .filter((element) => {
                const rect = element.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0 && rect.right > innerWidth + 1;
              })
              .sort((left, right) => {
                const a = left.getBoundingClientRect();
                const b = right.getBoundingClientRect();
                return b.right - a.right || a.width - b.width;
              })
              .slice(0, 24)
              .map((element) => ({
                ...describeBounds(element),
                parents: [element.parentElement, element.parentElement?.parentElement]
                  .filter(Boolean)
                  .map(describeBounds),
              }))
          : [],
        comparisonColumns: document.querySelector(
          '.candidate-comparison-results > .candidate-comparison-pair',
        )
          ? getComputedStyle(
              document.querySelector('.candidate-comparison-results > .candidate-comparison-pair'),
            )
              .gridTemplateColumns.split(' ')
              .filter(Boolean).length
          : null,
        acceptanceItems: [...document.querySelectorAll('.acceptance-review-item')].map((row) => {
          const title = row.querySelector('strong');
          const technical = row.querySelector('p.muted');
          const action = row.querySelector(':scope > .actions');
          const rowBounds = row.getBoundingClientRect();
          const titleBounds = title?.getBoundingClientRect();
          const technicalBounds = technical?.getBoundingClientRect();
          const actionBounds = action?.getBoundingClientRect();
          return {
            title: title?.textContent,
            rowLeft: rowBounds.left,
            titleLeft: titleBounds?.left,
            titleTop: titleBounds?.top,
            technicalLeft: technicalBounds?.left,
            technicalTop: technicalBounds?.top,
            actionLeft: actionBounds?.left,
          };
        }),
        dialogWidth: document.querySelector('dialog')?.clientWidth ?? null,
        dialogScrollWidth: document.querySelector('dialog')?.scrollWidth ?? null,
        sidebar: sidebar
          ? {
              className: sidebar.className,
              shellClassName: document.querySelector('.app-shell')?.className,
              transform: style.transform,
              position: style.position,
              left: bounds.left,
              right: bounds.right,
              width: bounds.width,
            }
          : null,
      };
    });
    visualChecks.push({ surface: stem, viewportName: name, path, ...layout });
    if (stem === '07-candidate-comparison')
      assert.equal(layout.comparisonColumns, name === 'desktop' ? 2 : 1);
    if (stem === '04-team-multi-result' && name === 'desktop') {
      assert.equal(layout.acceptanceItems.length, 2);
      for (const item of layout.acceptanceItems) {
        assert.ok(
          Math.abs(item.titleLeft - item.rowLeft) <= 24,
          'Acceptance title must begin at the left edge of its row: ' + JSON.stringify(item),
        );
        assert.ok(
          Math.abs(item.technicalLeft - item.titleLeft) <= 1,
          'Technical evidence must follow the title in the same left column',
        );
        assert.ok(
          item.technicalTop >= item.titleTop,
          'Technical evidence must read after its acceptance title',
        );
        assert.ok(
          item.actionLeft > item.titleLeft,
          'Desktop acceptance actions must remain to the right of the description',
        );
      }
    }
    assert.ok(
      layout.documentWidth <= layout.viewport + 1,
      stem + ' at ' + name + ' must fit the viewport: ' + JSON.stringify(layout),
    );
    if (layout.dialogWidth !== null)
      assert.ok(
        layout.dialogScrollWidth <= layout.dialogWidth + 1,
        stem + ' dialog must contain long names without horizontal overflow',
      );
    if (name === 'mobile' && layout.sidebar)
      assert.ok(
        layout.sidebar.right <= 1,
        'The closed mobile navigation must settle outside the content viewport',
      );
  }
  await target.setViewportSize({ width: 1440, height: 1000 });
}
async function sharedResultScreenshots(exact) {
  const viewer = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  viewer.setDefaultTimeout(15000);
  viewer.on('pageerror', (error) => errors.push(error.message));
  await viewer.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      ![team.origin, relay.origin].includes(url.origin)
    ) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  try {
    await viewer.goto(
      team.origin +
        '/app/team/requirements/shared?tab=results&' +
        new URLSearchParams({ candidate: exact.id, candidateDigest: exact.digest }),
      { waitUntil: 'networkidle' },
    );
    await viewer.getByLabel('访问凭据', { exact: true }).fill(author.credential);
    await viewer.getByRole('button', { name: '连接', exact: true }).click();
    await viewer.getByRole('heading', { name: '交付成果', exact: true }).waitFor();
    const versions = viewer.getByText('版本与来源', { exact: true });
    if (await versions.count()) await versions.click();
    await responsiveScreenshots(viewer, '04-team-multi-result');
    const secondary = exact.composition.artifacts.find((item) => item.id === 'api-schema');
    await viewer
      .locator('a[href*="/app/team/artifacts/' + secondary.teamArtifactId + '"]')
      .first()
      .click();
    await viewer.getByRole('link', { name: '返回此版成果与验收', exact: true }).waitFor();
    await viewer.getByText('查看此版成果身份', { exact: true }).click();
    await viewer.getByText('内容校验信息', { exact: true }).click();
    await responsiveScreenshots(viewer, '05-secondary-reader');
  } catch (error) {
    await viewer
      .screenshot({ path: join(output, 'visual-failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  } finally {
    await viewer.close();
  }
}

async function openComparisonViewer(corruptBaseline = false) {
  const viewer = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  const reads = [],
    writes = [];
  let corrupted = false;
  viewer.setDefaultTimeout(15000);
  viewer.on('pageerror', (error) => errors.push(error.message));
  viewer.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.startsWith('/api/team/requirements/shared/candidates/') &&
      request.method() === 'GET'
    )
      reads.push({
        id: decodeURIComponent(url.pathname.split('/').at(-1)),
        digest: url.searchParams.get('digest'),
      });
    if (request.method() !== 'GET' && url.pathname.startsWith('/api/'))
      writes.push({ method: request.method(), path: url.pathname });
  });
  await viewer.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      ![team.origin, relay.origin].includes(url.origin)
    ) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (
      corruptBaseline &&
      url.pathname === '/api/team/requirements/shared/events' &&
      url.searchParams.get('kind') === 'candidate'
    ) {
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const body = await response.json();
      const baseline = body.items.find(
        (item) => item.kind === 'candidate' && item.data.id === comparisonPair.baseline.id,
      );
      assert.ok(baseline, 'The real candidate list must include the saved baseline');
      baseline.data.digest = '0'.repeat(64);
      corrupted = true;
      return route.fulfill({ response, body: JSON.stringify(body) });
    }
    return route.continue();
  });
  const selected = comparisonPair.selected;
  await viewer.goto(
    team.origin +
      '/app/team/requirements/shared?tab=results&' +
      new URLSearchParams({ candidate: selected.id, candidateDigest: selected.digest }),
    { waitUntil: 'networkidle' },
  );
  await viewer.getByLabel('访问凭据', { exact: true }).fill(author.credential);
  await viewer.getByRole('button', { name: '连接', exact: true }).click();
  await viewer.getByRole('heading', { name: '交付成果', exact: true }).waitFor();
  return { viewer, reads, writes, corrupted: () => corrupted };
}
async function selectComparisonBaseline(dialog, expectedDigest = comparisonPair.baseline.digest) {
  const option = dialog.locator('option[data-candidate-id="' + comparisonPair.baseline.id + '"]');
  assert.equal(await option.getAttribute('data-candidate-digest'), expectedDigest);
  const value = await option.getAttribute('value');
  assert.notEqual(value, null);
  await dialog.getByLabel('对照基准版本', { exact: true }).selectOption(value);
  return value;
}
function assertComparisonReads(reads, baselineDigest = comparisonPair.baseline.digest) {
  const expected = [
    { id: comparisonPair.baseline.id, digest: baselineDigest },
    { id: comparisonPair.selected.id, digest: comparisonPair.selected.digest },
  ];
  const order = (left, right) => left.id.localeCompare(right.id);
  assert.deepEqual([...reads].sort(order), expected.sort(order));
}
try {
  await initTeamStore(store, { name: 'Synthetic multi-file team' });
  author = await addTeamMember(store, {
    id: 'author',
    name: 'Synthetic author',
    role: 'maintainer',
  });
  await createTeamRequirement(store, author.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'shared',
      title: 'Review a complete multi-file result',
      outcome:
        'Read all declared files and recover the original upload without duplicating results.',
      acceptance: [
        { id: 'read', text: 'Read exact deliverables' },
        { id: 'recover', text: 'Recover the original upload' },
      ],
    },
  });
  team = await startTeamServer(store, { port: 0 });
  relay = await startRelay(team.origin);
  const credentialFile = join(root, '.synthetic-publication-credential');
  await writeFile(credentialFile, author.credential, { mode: 0o600 });
  const connection = {
    id: randomUUID(),
    name: 'Synthetic relay connection',
    origin: relay.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(root, connection);
  await saveTeamConnection(root, connection, connectionPreview.digest);
  const linkInput = {
    id: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared',
    taskId: 'change',
    mode: 'existing',
  };
  const linkPreview = await previewTeamLink(root, linkInput);
  link = (await saveTeamLink(root, linkInput, linkPreview.digest)).record;
  const scope = await previewTeamScopeAdoption(root, 'change', { linkId: link.id });
  await saveTeamScopeAdoption(root, 'change', scope.input, scope.digest);
  let workspace = await openWorkspace(root);
  const current = await readTask(workspace, 'change');
  const mapped = new Set(current.task.teamScopes[0].acceptance.map((item) => item.obligationId));
  const withChecks = {
    ...current.task,
    obligations: current.task.obligations.map((item) =>
      mapped.has(item.id)
        ? { id: item.id, description: item.description, claims: item.claims, checks: ['unit'] }
        : item,
    ),
  };
  await reviseTask(
    workspace,
    'change',
    withChecks,
    'Attach an explicit synthetic check to mapped criteria',
  );
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"multi-file-browser-fixture"}');
  for (const file of files) await put(join(root, file.path), file.text);
  candidate = await saveResult();
  legacyCandidate = await saveResult(true);
  workspace = await openWorkspace(root);
  const checked = await verify(workspace, 'change', 'local', { handleSignals: false });
  const receipt = await inspectReceiptArtifacts(root, 'change', checked.receipt);
  verificationSelection = {
    receipt: checked.receipt,
    claim: 'local',
    digest: receipt.receiptDigest,
  };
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
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      ![review.origin, team.origin, relay.origin].includes(url.origin)
    ) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (
      route.request().method() === 'POST' &&
      /\/(?:host-turns|deliveries|host-session-creations)(?:\/|$)/.test(url.pathname)
    ) {
      dispatch.push(url.pathname);
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"Synthetic fixture forbids model execution"}',
      });
    }
    return route.continue();
  });
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === base) localSubmissions.push(request.postDataJSON());
    if (request.method() === 'POST' && path === base + '/preview')
      previewInputs.push(request.postDataJSON());
    if (request.method() === 'GET' && path.startsWith(base + '/')) localReceipts.push(path);
    if (request.method() === 'POST' && path.startsWith(base + '/') && path.endsWith('/continue'))
      localContinuations.push(path);
  });
  await page.goto(
    review.origin +
      '/app/work/change?view=results&candidate=' +
      candidate.id +
      new URL(review.url).hash,
    { waitUntil: 'networkidle' },
  );
  bundleKey = 'team-publication:change:' + candidate.id + ':bundle';

  await step(
    'files start unselected and choosing a dependent component never silently selects dependency files',
    async () => {
      const dialog = await openBundle();
      assert.equal(await dialog.locator('[data-artifact-id]:checked').count(), 0);
      assert.equal(
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).isDisabled(),
        true,
      );
      await dialog
        .locator('[data-component-id="client"]')
        .getByRole('button', { name: '选择该组件全部本地文件', exact: true })
        .click();
      assert.equal(await dialog.locator('[data-artifact-id="client-doc"]').isChecked(), true);
      assert.equal(await dialog.locator('[data-artifact-id="api-doc"]').isChecked(), false);
      assert.equal(await dialog.locator('[data-artifact-id="api-schema"]').isChecked(), false);
      assert.equal(
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).isDisabled(),
        true,
      );
      assert.match(
        await dialog.getByLabel('成果组合完整性', { exact: true }).innerText(),
        /Synthetic API/,
      );
      assert.equal(previewInputs.length, 0);
      assert.equal(uploadCalls().length, 0);
      await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    },
  );

  await step(
    'server rejects an incomplete dependency file set before uploading or publishing anything',
    async () => {
      const input = {
        requestId: randomUUID(),
        linkId: link.id,
        candidate: {
          id: candidate.id,
          digest: candidate.digest,
          component: 'api',
          components: ['api', 'client'],
        },
        artifactIds: ['client-doc'],
      };
      const result = await request(base + '/preview', 'POST', input, false);
      assert.equal(result.response.ok, false);
      assert.ok([400, 409].includes(result.response.status));
      assert.equal(uploadCalls().length, 0);
      assert.equal(candidateCalls().length, 0);
    },
  );

  await step(
    'all three exact files including same-name documents form one dependency-complete preview without implicit verification',
    async () => {
      const dialog = await openBundle();
      for (const file of files)
        await dialog.locator('[data-artifact-id="' + file.id + '"]').check();
      assert.equal(await dialog.locator('[data-artifact-id]:checked').count(), 3);
      assert.equal(
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).isDisabled(),
        false,
      );
      assert.equal(await dialog.getByLabel('关联检查证据', { exact: true }).inputValue(), '');
      noEvidencePreview = await prepare(dialog);
      assert.deepEqual(
        new Set(noEvidencePreview.input.artifactIds),
        new Set(files.map((file) => file.id)),
      );
      assert.deepEqual(
        new Set(noEvidencePreview.input.candidate.components),
        new Set(['api', 'client']),
      );
      assert.equal(noEvidencePreview.input.verification, undefined);
      assert.equal(previewInputs.at(-1).verification, undefined);
      assert.equal(noEvidencePreview.artifacts.length, 3);
      const sameName = noEvidencePreview.artifacts.filter((item) => item.name === 'readme.md');
      assert.equal(sameName.length, 2);
      assert.notEqual(sameName[0].id, sameName[1].id);
      assert.notEqual(sameName[0].sha256, sameName[1].sha256);
      assert.equal(uploadCalls().length, 0);
      assert.equal(candidateCalls().length, 0);
      await dialog.getByRole('button', { name: '返回修改', exact: true }).click();
    },
  );

  await step(
    'an actual verification receipt is explicitly selected and bound to the reviewed multi-file preview',
    async () => {
      const dialog = page.getByRole('dialog');
      const response = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
          base + '/verification/' + candidate.id + '/' + candidate.digest,
      );
      await dialog.getByRole('button', { name: '读取可用检查记录', exact: true }).click();
      const observed = await response;
      assert.equal(observed.ok(), true, await observed.text());
      const choices = await observed.json();
      const index = choices.choices.findIndex(
        (item) => canonical(item.selection) === canonical(verificationSelection),
      );
      assert.ok(index >= 0, 'The real verification receipt must be offered');
      assert.equal(await dialog.getByLabel('关联检查证据', { exact: true }).inputValue(), '');
      await dialog.getByLabel('关联检查证据', { exact: true }).selectOption(String(index));
      chosenPreview = await prepare(dialog);
      assert.deepEqual(chosenPreview.input.verification, verificationSelection);
      assert.deepEqual(previewInputs.at(-1).verification, verificationSelection);
      await responsiveScreenshots(page, '03-publication-dialog');
      assert.equal(uploadCalls().length, 0);
      assert.equal(candidateCalls().length, 0);
    },
  );

  await step(
    'second-file unknown upload is inspected without retransmission and explicit continuation creates exactly one candidate',
    async () => {
      relayControl.dropUploadNumber = 2;
      relayControl.hideUnknown = true;
      let dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '提交这组成果', exact: true }).click();
      await dialog
        .getByText('部分文件上传结果尚未确认。先核对原请求，不会重传未知文件。', { exact: true })
        .waitFor();
      assert.equal(uploadCalls().length, 2);
      assert.equal(candidateCalls().length, 0);
      assert.equal(
        await dialog.getByRole('button', { name: '继续完成提交', exact: true }).count(),
        0,
      );
      assert.equal(await dialog.locator('[data-publication-artifact-id]').count(), 3);
      const pending = await readDraft(bundleKey);
      assert.deepEqual(pending.input, chosenPreview.input);
      const originalRequest = pending.input.requestId;
      await page.reload({ waitUntil: 'networkidle' });
      await revealDeliveryControls();
      await page.getByRole('button', { name: '查看团队提交', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog
        .getByText('部分文件上传结果尚未确认。先核对原请求，不会重传未知文件。', { exact: true })
        .waitFor();
      assert.equal(uploadCalls().length, 2);
      assert.equal(candidateCalls().length, 0);
      assert.deepEqual((await readDraft(bundleKey)).input, pending.input);
      relayControl.hideUnknown = false;
      await dialog.getByRole('button', { name: '核对提交结果', exact: true }).click();
      await dialog.getByRole('button', { name: '继续完成提交', exact: true }).waitFor();
      assert.equal(uploadCalls().length, 2);
      assert.equal(candidateCalls().length, 0);
      await dialog.getByRole('button', { name: '继续完成提交', exact: true }).click();
      await dialog
        .getByText('团队已收到这组成果，可以按同一候选版本逐份阅读和审阅。', { exact: true })
        .waitFor();
      assert.equal(uploadCalls().length, 3);
      assert.equal(candidateCalls().length, 1);
      assert.equal(new Set(uploadCalls().map((call) => call.path)).size, 3);
      assert.equal(localSubmissions.length, 1);
      assert.equal(localContinuations.length, 1);
      assert.ok(localReceipts.some((path) => path.endsWith(originalRequest)));
      confirmed = (await request(base + '/' + originalRequest)).data;
      assert.equal(confirmed.state, 'confirmed');
      assert.equal(
        confirmed.artifacts.every((item) => item.uploadState === 'stored'),
        true,
      );
      const exact = await getTeamCandidate(store, author.credential, 'shared', originalRequest);
      assert.equal(exact.event.data.composition.artifacts.length, 3);
      assert.deepEqual(exact.event.data.composition.candidate, {
        id: candidate.id,
        digest: candidate.digest,
      });
      assert.equal(
        exact.event.data.evidence.verification.receiptDigest,
        verificationSelection.digest,
      );
      assert.equal(
        exact.event.data.evidence.items.every((item) => item.disposition === 'satisfied'),
        true,
      );
      for (const file of exact.event.data.composition.artifacts)
        assert.equal(file.sha256, sha256(files.find((item) => item.id === file.id).text));
      await sharedResultScreenshots(exact.event.data);
      await page.reload({ waitUntil: 'networkidle' });
      await revealDeliveryControls();
      await page.getByRole('button', { name: '查看团队提交', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog
        .getByText('团队已收到这组成果，可以按同一候选版本逐份阅读和审阅。', { exact: true })
        .waitFor();
      assert.equal(uploadCalls().length, 3);
      assert.equal(candidateCalls().length, 1);
      await page.screenshot({ path: join(output, '01-multi-file-recovered.png'), fullPage: true });
      await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    },
  );

  await step(
    'a first successful POST immediately offers another independent submission while preserving the exact original candidate entry',
    async () => {
      const repeatCandidate = await saveResult();
      await goResult(repeatCandidate);
      const dialog = await openBundle();
      for (const file of files)
        await dialog.locator('[data-artifact-id="' + file.id + '"]').check();
      const firstPreview = await prepare(dialog);
      const before = {
        uploads: uploadCalls().length,
        candidates: candidateCalls().length,
        posts: localSubmissions.length,
        receipts: localReceipts.length,
      };
      const firstResponsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === base && response.request().method() === 'POST',
      );
      await dialog.getByRole('button', { name: '提交这组成果', exact: true }).click();
      const firstResponse = await firstResponsePromise;
      assert.equal(firstResponse.ok(), true, await firstResponse.text());
      const firstStatus = await firstResponse.json();
      assert.equal(firstStatus.state, 'confirmed');
      assert.equal(firstStatus.publication.state, 'confirmed');
      assert.equal(firstStatus.publication.candidate.id, firstPreview.input.requestId);
      const another = dialog.getByRole('button', { name: '发起另一份团队提交', exact: true });
      await another.waitFor();
      assert.equal(
        localReceipts.length,
        before.receipts,
        'The first POST response must enable another submission without a GET or reopening',
      );
      assert.equal(uploadCalls().length, before.uploads + 3);
      assert.equal(candidateCalls().length, before.candidates + 1);
      assert.equal(localSubmissions.length, before.posts + 1);
      const originalHref = await dialog
        .getByRole('link', { name: '打开团队候选', exact: true })
        .getAttribute('href');
      const originalUrl = new URL(originalHref);
      assert.equal(originalUrl.pathname, '/app/team/requirements/shared');
      assert.equal(originalUrl.searchParams.get('tab'), 'results');
      assert.equal(originalUrl.searchParams.get('candidate'), firstPreview.input.requestId);
      assert.equal(
        originalUrl.searchParams.get('candidateDigest'),
        firstStatus.publication.candidate.digest,
      );

      await another.click();
      await dialog.locator('[data-artifact-id="api-doc"]').waitFor();
      assert.equal(await dialog.locator('[data-artifact-id]:checked').count(), 0);
      assert.equal(
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).isDisabled(),
        true,
      );
      const history = dialog.getByLabel('此前已确认的团队提交', { exact: true });
      assert.equal(await history.locator('a').count(), 1);
      assert.equal(await history.locator('a').getAttribute('href'), originalHref);
      await dialog.locator('[data-artifact-id="api-doc"]').check();
      await dialog.locator('[data-artifact-id="api-schema"]').check();
      assert.equal(await dialog.locator('[data-artifact-id="client-doc"]').isChecked(), false);
      const secondPreview = await prepare(dialog);
      assert.notEqual(secondPreview.input.requestId, firstPreview.input.requestId);
      assert.deepEqual(
        new Set(secondPreview.input.artifactIds),
        new Set(['api-doc', 'api-schema']),
      );
      assert.deepEqual(secondPreview.input.candidate.components, ['api']);
      const afterFirst = {
        uploads: uploadCalls().length,
        candidates: candidateCalls().length,
        posts: localSubmissions.length,
      };
      const secondResponsePromise = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === base && response.request().method() === 'POST',
      );
      await dialog.getByRole('button', { name: '提交这组成果', exact: true }).click();
      const secondResponse = await secondResponsePromise;
      assert.equal(secondResponse.ok(), true, await secondResponse.text());
      const secondStatus = await secondResponse.json();
      assert.equal(secondStatus.state, 'confirmed');
      await dialog
        .getByText('团队已收到这组成果，可以按同一候选版本逐份阅读和审阅。', { exact: true })
        .waitFor();
      assert.equal(uploadCalls().length, afterFirst.uploads + 2);
      assert.equal(candidateCalls().length, afterFirst.candidates + 1);
      assert.equal(localSubmissions.length, afterFirst.posts + 1);
      const original = await getTeamCandidate(
        store,
        author.credential,
        'shared',
        firstPreview.input.requestId,
      );
      const second = await getTeamCandidate(
        store,
        author.credential,
        'shared',
        secondPreview.input.requestId,
      );
      assert.equal(original.event.data.digest, firstStatus.publication.candidate.digest);
      assert.equal(original.event.data.composition.artifacts.length, 3);
      assert.equal(second.event.data.composition.artifacts.length, 2);
      assert.equal(second.event.data.composition.candidate.id, repeatCandidate.id);
      comparisonPair = { baseline: original.event.data, selected: second.event.data };
      assert.equal(await history.locator('a').getAttribute('href'), originalHref);
      const currentUrl = new URL(
        await dialog.getByRole('link', { name: '打开团队候选', exact: true }).getAttribute('href'),
      );
      assert.equal(currentUrl.pathname, '/app/team/requirements/shared');
      assert.equal(currentUrl.searchParams.get('candidate'), secondPreview.input.requestId);
      assert.equal(
        currentUrl.searchParams.get('candidateDigest'),
        secondStatus.publication.candidate.digest,
      );

      const viewer = await browser.newPage({ locale: 'zh-CN' });
      viewer.setDefaultTimeout(15000);
      viewer.on('pageerror', (error) => errors.push(error.message));
      await viewer.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (
          ['http:', 'https:'].includes(url.protocol) &&
          ![team.origin, relay.origin].includes(url.origin)
        ) {
          externalRequests.push(url.origin + url.pathname);
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      try {
        await viewer.goto(originalHref, { waitUntil: 'networkidle' });
        await viewer.getByLabel('访问凭据', { exact: true }).fill(author.credential);
        await viewer.getByRole('button', { name: '连接', exact: true }).click();
        await viewer.getByRole('heading', { name: '交付成果', exact: true }).waitFor();
        await viewer
          .getByRole('heading', { name: /逐项验收|此版本的验收记录/ })
          .first()
          .waitFor();
        for (const artifact of original.event.data.composition.artifacts)
          await viewer
            .locator('a[href*="/app/team/artifacts/' + artifact.teamArtifactId + '"]')
            .first()
            .waitFor();
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidate'),
          firstPreview.input.requestId,
        );
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidateDigest'),
          firstStatus.publication.candidate.digest,
        );
      } finally {
        await viewer.close();
      }
      await page.screenshot({
        path: join(output, '06-another-confirmed-submission.png'),
        fullPage: true,
      });
      await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    },
  );

  await step(
    'a retained old artifactId request survives a lost response and refresh without upload or candidate duplication',
    async () => {
      await goResult(legacyCandidate);
      const legacy = {
        requestId: randomUUID(),
        linkId: link.id,
        candidate: { id: legacyCandidate.id, digest: legacyCandidate.digest, component: 'legacy' },
        artifactId: 'old-file',
        summary: 'Original legacy single-file pending request',
      };
      const preview = (await request(base + '/preview', 'POST', legacy)).data;
      const pending = { input: legacy, expectedPreviewDigest: preview.digest };
      const key = 'team-publication:change:' + legacyCandidate.id + ':legacy';
      const before = {
        uploads: uploadCalls().length,
        candidates: candidateCalls().length,
        posts: localSubmissions.length,
      };
      let committedStatus;
      const drop = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        committedStatus = response.status();
        await route.abort('failed');
      };
      await page.route('**' + base, drop);
      await page.evaluate(
        async ({ key, pending, base }) => {
          const ui = await import('/product-assets/ui.js');
          ui.saveDraft(key, pending);
          try {
            await ui.api(base, { method: 'POST', body: JSON.stringify(pending) });
          } catch {
            /* The original client retains its exact request for GET reconciliation. */
          }
        },
        { key, pending, base },
      );
      assert.ok([200, 201, 202].includes(committedStatus));
      await page.unroute('**' + base, drop);
      assert.deepEqual(await readDraft(key), pending);
      await page.reload({ waitUntil: 'networkidle' });
      await revealDeliveryControls();
      await page.getByRole('button', { name: '查看原文件提交', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByText('团队已收到这组成果，可以按同一候选版本逐份阅读和审阅。', { exact: true })
        .waitFor();
      assert.equal(await dialog.locator('[data-publication-artifact-id]').count(), 1);
      assert.deepEqual(await readDraft(key), pending);
      assert.equal(uploadCalls().length, before.uploads + 1);
      assert.equal(candidateCalls().length, before.candidates + 1);
      assert.equal(localSubmissions.length, before.posts + 1);
      assert.ok(localReceipts.some((path) => path.endsWith(legacy.requestId)));
      const exact = await getTeamCandidate(store, author.credential, 'shared', legacy.requestId);
      assert.equal(exact.event.data.composition.artifacts.length, 1);
      assert.equal(exact.event.data.composition.candidate.id, legacyCandidate.id);
      assert.deepEqual(errors, []);
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(dispatch, []);
      await page.screenshot({
        path: join(output, '02-legacy-pending-recovered.png'),
        fullPage: true,
      });
    },
  );

  await step(
    'two exact saved three-file and two-file compositions compare by original IDs without writes or historical acceptance leakage',
    async () => {
      const current = (await getTeamRequirement(store, author.credential, 'shared')).requirement;
      await reviseTeamRequirement(store, author.credential, 'shared', {
        requestId: randomUUID(),
        expectedRevision: current.revision,
        reason: 'Synthetic historical candidate comparison fixture.',
        content: {
          title: current.title,
          outcome:
            current.outcome + ' A later requirement revision remains independently reviewable.',
          acceptance: current.acceptance,
        },
      });
      const context = await openComparisonViewer();
      const { viewer, reads, writes } = context;
      try {
        await viewer.getByRole('button', { name: '对照另一版成果', exact: true }).click();
        const dialog = viewer.getByRole('dialog');
        const picker = dialog.getByLabel('对照基准版本', { exact: true });
        assert.equal(await picker.inputValue(), '');
        assert.equal(
          await dialog.getByRole('button', { name: '查看清单差异', exact: true }).isDisabled(),
          true,
        );
        const start = reads.length,
          writeCount = writes.length;
        await selectComparisonBaseline(dialog);
        assert.equal(
          reads.length,
          start,
          'Selecting a baseline must not implicitly read or compare',
        );
        await dialog.getByRole('button', { name: '查看清单差异', exact: true }).click();
        await dialog.locator('[data-comparison-artifact-id="client-doc"]').waitFor();
        assertComparisonReads(reads.slice(start));
        assert.equal(
          await dialog
            .locator('[data-comparison-artifact-id="client-doc"]')
            .getAttribute('data-change'),
          'removed',
        );
        for (const id of ['api-doc', 'api-schema'])
          assert.equal(
            await dialog
              .locator('[data-comparison-artifact-id="' + id + '"]')
              .getAttribute('data-change'),
            'same',
          );
        assert.equal(
          await dialog
            .locator('[data-comparison-component-id="client"]')
            .getAttribute('data-change'),
          'removed',
        );
        assert.equal(
          await dialog.locator('[data-comparison-component-id="api"]').getAttribute('data-change'),
          'same',
        );
        assert.equal(await dialog.getByText('历史需求 v1', { exact: true }).count(), 2);
        assert.equal(await dialog.getByRole('button', { name: /验收|提交|执行|处理/ }).count(), 0);
        assert.equal(writes.length, writeCount);
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidate'),
          comparisonPair.selected.id,
        );
        for (const summary of await dialog
          .locator('.candidate-comparison-identity > summary')
          .all())
          await summary.click();
        await responsiveScreenshots(viewer, '07-candidate-comparison');
        for (const [viewportName, size] of [
          ['desktop', { width: 1440, height: 1000 }],
          ['mobile', { width: 390, height: 844 }],
        ]) {
          await viewer.setViewportSize(size);
          await viewer.evaluate(() => window.scrollTo(0, 0));
          await dialog
            .locator('[data-comparison-artifact-id="client-doc"]')
            .evaluate((row) => row.scrollIntoView({ block: 'start', inline: 'nearest' }));
          await viewer.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          );
          const path = join(output, '08-candidate-comparison-files-' + viewportName + '.png');
          await viewer.screenshot({ path, animations: 'disabled' });
          const layout = await viewer.evaluate(() => {
            const row = document.querySelector('[data-comparison-artifact-id="client-doc"]');
            const body = document.querySelector('dialog .dialog-body');
            const bounds = row.getBoundingClientRect(),
              bodyBounds = body.getBoundingClientRect();
            return {
              viewport: innerWidth,
              documentWidth: document.documentElement.scrollWidth,
              dialogWidth: document.querySelector('dialog').clientWidth,
              dialogScrollWidth: document.querySelector('dialog').scrollWidth,
              dialogBodyScrollTop: body.scrollTop,
              comparisonColumns: getComputedStyle(row.querySelector('.candidate-comparison-pair'))
                .gridTemplateColumns.split(' ')
                .filter(Boolean).length,
              rowBounds: {
                left: bounds.left,
                right: bounds.right,
                top: bounds.top,
                bottom: bounds.bottom,
              },
              bodyBounds: {
                left: bodyBounds.left,
                right: bodyBounds.right,
                top: bodyBounds.top,
                bottom: bodyBounds.bottom,
              },
            };
          });
          visualChecks.push({
            surface: '08-candidate-comparison-files',
            viewportName,
            path,
            ...layout,
          });
          assert.equal(layout.comparisonColumns, viewportName === 'desktop' ? 2 : 1);
          assert.ok(layout.documentWidth <= layout.viewport + 1);
          assert.ok(layout.dialogScrollWidth <= layout.dialogWidth + 1);
          assert.ok(
            layout.rowBounds.top >= layout.bodyBounds.top - 1 &&
              layout.rowBounds.bottom <= layout.bodyBounds.bottom + 1,
            'The removed file comparison must be fully visible in the actual dialog viewport',
          );
        }
        await viewer.setViewportSize({ width: 1440, height: 1000 });
        const originalLink = dialog
          .locator('[data-comparison-artifact-id="client-doc"]')
          .getByRole('link', { name: '阅读基准版文件', exact: true });
        await originalLink.click();
        await viewer.getByRole('link', { name: '返回此版成果与验收', exact: true }).waitFor();
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidate'),
          comparisonPair.baseline.id,
        );
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidateDigest'),
          comparisonPair.baseline.digest,
        );
        await viewer.getByRole('link', { name: '返回此版成果与验收', exact: true }).click();
        await viewer.getByRole('heading', { name: '交付成果', exact: true }).waitFor();
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidate'),
          comparisonPair.baseline.id,
        );
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidateDigest'),
          comparisonPair.baseline.digest,
        );
        assert.equal(writes.length, writeCount);
        comparisonChecks.push({
          kind: 'real-three-to-two',
          exactReads: reads.slice(start, start + 2),
          writes: writes.length - writeCount,
        });
      } catch (error) {
        await viewer.screenshot({
          path: join(output, 'comparison-failure.png'),
          fullPage: true,
          animations: 'disabled',
        });
        throw error;
      } finally {
        await viewer.close();
      }
    },
  );

  await step(
    'a wrong baseline digest reaches the real exact endpoint and its 409 cannot fall back to another candidate',
    async () => {
      const { viewer, reads, writes, corrupted } = await openComparisonViewer(true);
      try {
        assert.equal(corrupted(), true);
        await viewer.getByRole('button', { name: '对照另一版成果', exact: true }).click();
        const dialog = viewer.getByRole('dialog');
        const selectedValue = await selectComparisonBaseline(dialog, '0'.repeat(64));
        const start = reads.length,
          writeCount = writes.length;
        const conflictPromise = viewer.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname.endsWith('/candidates/' + comparisonPair.baseline.id) &&
            url.searchParams.get('digest') === '0'.repeat(64)
          );
        });
        const selectedResponse = viewer.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname.endsWith('/candidates/' + comparisonPair.selected.id) &&
            url.searchParams.get('digest') === comparisonPair.selected.digest
          );
        });
        await dialog.getByRole('button', { name: '查看清单差异', exact: true }).click();
        assert.equal((await conflictPromise).status(), 409);
        assert.equal((await selectedResponse).ok(), true);
        await dialog.getByText(/^无法读取所选两版成果，未建立对照。/).waitFor();
        assert.equal(await dialog.locator('[data-comparison-artifact-id]').count(), 0);
        assert.equal(
          await dialog.getByLabel('对照基准版本', { exact: true }).inputValue(),
          selectedValue,
        );
        assert.equal(
          await dialog.getByRole('button', { name: '重新读取所选两版', exact: true }).isEnabled(),
          true,
        );
        assertComparisonReads(reads.slice(start), '0'.repeat(64));
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidate'),
          comparisonPair.selected.id,
        );
        assert.equal(
          new URL(viewer.url()).searchParams.get('candidateDigest'),
          comparisonPair.selected.digest,
        );
        assert.equal(writes.length, writeCount);
        comparisonChecks.push({
          kind: 'real-409-after-list-digest-fault',
          exactReads: reads.slice(start),
          writes: writes.length - writeCount,
        });
      } catch (error) {
        await viewer.screenshot({
          path: join(output, 'comparison-conflict-failure.png'),
          fullPage: true,
          animations: 'disabled',
        });
        throw error;
      } finally {
        await viewer.close();
      }
    },
  );

  await step(
    'a delayed real exact response cannot restore a comparison after the user clears the baseline',
    async () => {
      const { viewer, reads, writes } = await openComparisonViewer();
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let captured, settled;
      const capturedPromise = new Promise((resolve) => {
        captured = resolve;
      });
      const settledPromise = new Promise((resolve) => {
        settled = resolve;
      });
      try {
        await viewer.route(
          '**/api/team/requirements/shared/candidates/' + comparisonPair.baseline.id + '?**',
          async (route) => {
            try {
              const response = await route.fetch();
              assert.equal(response.ok(), true);
              captured();
              await gate;
              await route.fulfill({ response }).catch(() => {});
            } finally {
              settled();
            }
          },
        );
        await viewer.getByRole('button', { name: '对照另一版成果', exact: true }).click();
        const dialog = viewer.getByRole('dialog');
        await selectComparisonBaseline(dialog);
        const start = reads.length,
          writeCount = writes.length;
        await dialog.getByRole('button', { name: '查看清单差异', exact: true }).click();
        await capturedPromise;
        await dialog.getByLabel('对照基准版本', { exact: true }).selectOption('');
        release();
        await settledPromise;
        await viewer.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        assertComparisonReads(reads.slice(start));
        assert.equal(await dialog.locator('[data-comparison-artifact-id]').count(), 0);
        assert.equal(await dialog.getByLabel('对照基准版本', { exact: true }).inputValue(), '');
        await dialog.getByText('请选择一版已加载的成果。', { exact: true }).waitFor();
        assert.equal(
          await dialog.getByRole('button', { name: '查看清单差异', exact: true }).isDisabled(),
          true,
        );
        assert.equal(writes.length, writeCount);
        comparisonChecks.push({
          kind: 'late-read-cleared-selection',
          exactReads: reads.slice(start),
          writes: writes.length - writeCount,
        });
      } finally {
        release?.();
        await viewer.close();
      }
    },
  );
} catch (error) {
  console.log('FAILED ' + error.message);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(output, 'report.json'),
    JSON.stringify(
      {
        fixture:
          'temporary synthetic workspace and team; real file persistence and exact receipt checks',
        steps,
        passed: steps.filter((item) => item.passed).length,
        failed: steps.filter((item) => !item.passed).length,
        errors,
        externalRequests,
        executionDispatch: dispatch,
        realVerificationCheck: 'fixture unit emits a synthetic JUnit result using Node only',
        requestCounts: {
          uploads: uploadCalls().length,
          teamCandidates: candidateCalls().length,
          localSubmissions: localSubmissions.length,
          receiptReads: localReceipts.length,
          continuations: localContinuations.length,
        },
        remoteCalls,
        visualChecks,
        comparisonChecks,
        mockedPersistence: false,
      },
      null,
      2,
    ),
  );
  console.log('MULTI_PUBLICATION_JOURNEY_REPORT ' + join(output, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  if (relay) await relay.close();
  if (team) await team.close();
  await rm(root, { recursive: true, force: true });
  await rm(store, { recursive: true, force: true });
}
