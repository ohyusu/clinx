// Isolated browser regressions for local requirement journeys.
// All work, projects, feedback and artifacts are synthetic; execution dispatch is blocked.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fixture, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import {
  createProductProject,
  updateProductProject,
  readProductCatalog,
} from '../dist/product-catalog.js';
import { sha256 } from '../dist/files.js';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const artifacts = resolve(process.argv[3] || '.clinx/product-journey-20261104/local-work');
await mkdir(artifacts, { recursive: true });
const root = await realpath(await fixture());
const steps = [];
const viewportChecks = [];
const pageErrors = [];
const externalRequests = [];
const requests = {
  create: [],
  assignment: [],
  lookup: [],
  candidate: [],
  continuation: [],
  preview: [],
  feedback: [],
  dispatch: [],
};
let review, browser, page;
let candidate, latest, feedback, continuation;
let creationDraftId;
const detailPath = '**/api/product/work/change';
const continuationPath = '**/api/product/work/change/feedback/*/continuation?*';
const previewPath = '**/api/product/work/change/continue/preview';
async function step(name, action) {
  try {
    await action();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  } catch (error) {
    const layout = page
      ? await page
          .evaluate(() => {
            const describe = (node) =>
              node
                ? {
                    tag: node.tagName,
                    id: node.id,
                    className: String(node.className || ''),
                    ariaLabel: node.getAttribute('aria-label'),
                    hidden: node.hidden,
                  }
                : null;
            const rect = (node) => {
              const box = node.getBoundingClientRect();
              return {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                top: box.top,
                right: box.right,
                bottom: box.bottom,
                left: box.left,
              };
            };
            return {
              viewport: { width: innerWidth, height: innerHeight, scrollX, scrollY },
              compact: matchMedia('(max-width: 900px)').matches,
              bodyClass: document.body.className,
              controls: [...document.querySelectorAll('[data-action="continue-work"]')].map(
                (node) => {
                  const box = rect(node),
                    x = box.x + box.width / 2,
                    y = box.y + box.height / 2;
                  const hit = document.elementFromPoint(x, y);
                  const ancestors = [];
                  for (let current = node; current; current = current.parentElement) {
                    const style = getComputedStyle(current);
                    ancestors.push({
                      ...describe(current),
                      rect: rect(current),
                      clientHeight: current.clientHeight,
                      scrollHeight: current.scrollHeight,
                      scrollTop: current.scrollTop,
                      clientWidth: current.clientWidth,
                      scrollWidth: current.scrollWidth,
                      scrollLeft: current.scrollLeft,
                      style: {
                        display: style.display,
                        visibility: style.visibility,
                        overflow: style.overflow,
                        overflowX: style.overflowX,
                        overflowY: style.overflowY,
                        height: style.height,
                        minHeight: style.minHeight,
                        maxHeight: style.maxHeight,
                        position: style.position,
                        flex: style.flex,
                        flexDirection: style.flexDirection,
                        flexGrow: style.flexGrow,
                        flexShrink: style.flexShrink,
                        flexBasis: style.flexBasis,
                      },
                    });
                  }
                  return {
                    ...describe(node),
                    text: node.textContent,
                    disabled: node.disabled,
                    rect: box,
                    center: { x, y },
                    centerHit: describe(hit),
                    unobstructed: !!hit && node.contains(hit),
                    hitStack: document.elementsFromPoint(x, y).slice(0, 8).map(describe),
                    ancestors,
                  };
                },
              ),
            };
          })
          .catch((diagnosticError) => ({ error: diagnosticError.message }))
      : null;
    steps.push({
      name,
      passed: false,
      error: error.message,
      stack: error.stack,
      layout,
      visibleText: page ? (await page.locator('body').innerText()).slice(0, 12000) : '',
    });
    await page
      ?.screenshot({ path: join(artifacts, 'failure-viewport.png'), fullPage: false })
      .catch(() => {});
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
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
const go = (path) => page.goto(review.origin + path, { waitUntil: 'networkidle' });
const workHref = (query = '') => '/app/work/change' + query;
async function assigned(project, id) {
  const catalog = await readProductCatalog(root);
  const matches = catalog.projects.filter((item) => item.workIds.includes(id));
  assert.deepEqual(
    matches.map((item) => item.id),
    [project.id],
  );
}
async function openCreate(project, title) {
  await go('/app/projects/' + project.id);
  await page.locator('.project-workspace').waitFor();
  await page.locator('.topbar').getByRole('button', { name: '开始新目标', exact: true }).click();
  const form = page.getByRole('form', { name: '开始一项新工作', exact: true });
  await form.waitFor();
  creationDraftId = undefined;
  assert.equal(new URL(page.url()).pathname, '/app');
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await form.getByLabel('新需求所属项目', { exact: true }).inputValue(), project.id);
  const detail = title + '\nSynthetic local journey: ' + title;
  await form.getByLabel('你想完成什么', { exact: true }).fill(detail);
  await page.waitForFunction((detail) => {
    const key = Object.keys(localStorage).find((key) => key.endsWith(':home-intent'));
    return key && JSON.parse(localStorage.getItem(key)).detail === detail;
  }, detail);
  return form;
}
async function pendingCreation() {
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const id = await dialog.getAttribute('data-draft-id');
  assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
  assert.equal(id, creationDraftId, 'recovery must retain the draft that submitted the request');
  return dialog;
}
async function finished(title) {
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.match(creationDraftId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
  assert.equal(await stored('create-work:' + creationDraftId), null);
  return new URL(page.url()).pathname.split('/').at(-1);
}
async function recoverFrom(project) {
  await go('/app/projects/' + project.id);
  await page
    .locator('[data-creation-draft="' + creationDraftId + '"]')
    .getByRole('button', { name: '核对保存', exact: true })
    .click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getAttribute('data-draft-id'), creationDraftId);
  return dialog;
}
async function mutateDetail(mutate) {
  const handler = async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    mutate(data);
    await route.fulfill({ response, json: data });
  };
  await page.route(detailPath, handler);
  return () => page.unroute(detailPath, handler);
}
const selectionHref = () =>
  workHref(
    '?view=work&' +
      new URLSearchParams({
        feedback: feedback.id,
        sequence: String(feedback.selection.sequence),
        digest: feedback.selection.digest,
      }),
  );
try {
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"synthetic-local-journey"}');
  await put(
    join(root, '.clinx/inbox/journey.md'),
    '# Original result\n\n| Check | Result |\n| --- | --- |\n| Exact version | Retained |\n\n**Readable document**.',
  );
  await put(
    join(root, '.clinx/inbox/journey.html'),
    '<h1>Static journey document</h1><table><tr><th>Version</th></tr><tr><td>Archived</td></tr></table>' +
      '<label>Preview draft<input aria-label="Preview draft"></label>' +
      '<script>window.syntheticScriptRan=true</script><img src="https://reader.invalid/private.png" onerror="window.syntheticScriptRan=true">',
  );
  await put(
    join(root, '.clinx/inbox/journey.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const makeCandidate = (title, id) =>
    saveCandidate(root, 'change', {
      version: 1,
      id,
      title,
      producer: {
        kind: 'external',
        identity: 'synthetic-local-journey',
        description: 'Isolated browser fixture',
      },
      components: [
        {
          id: 'document',
          title: 'Reviewable synthetic documents',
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
          artifacts: ['markdown', 'html', 'image'],
          dependsOn: [],
        },
      ],
      artifacts: ['markdown', 'html', 'image'].map((id) => ({ id, kind: 'local', original: id })),
      entries: [],
      originals: [
        {
          id: 'build',
          path: '.clinx/inbox/build.json',
          description: 'Synthetic build declaration',
        },
        { id: 'markdown', path: '.clinx/inbox/journey.md', description: 'Markdown document' },
        { id: 'html', path: '.clinx/inbox/journey.html', description: 'Static HTML document' },
        { id: 'image', path: '.clinx/inbox/journey.png', description: 'Raster image' },
      ],
      limitations: ['Synthetic fixture without model execution'],
    });
  candidate = await makeCandidate(
    'Original synthetic result',
    '11111111-1111-4111-8111-111111111111',
  );
  latest = await makeCandidate('Latest synthetic result', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
  assert.ok(candidate.id.localeCompare(latest.id) < 0);
  assert.ok(Date.parse(candidate.manifest.createdAt) < Date.parse(latest.manifest.createdAt));
  const projects = [];
  for (const name of ['本地项目甲', '本地项目乙', '归属恢复项目']) {
    projects.push(
      (
        await createProductProject(root, {
          requestId: randomUUID(),
          project: { name, sourceIds: ['main'] },
        })
      ).project,
    );
  }
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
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
  page = await browser.newPage({ viewport: { width: 1440, height: 813 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) {
      externalRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    if (
      request.method() === 'POST' &&
      /\/(host-turns|deliveries|host-sessions|host-session-creations|local-host|host-connections|host-connection(?:\/local)?)$/.test(
        url.pathname,
      )
    ) {
      requests.dispatch.push(url.pathname);
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"Synthetic fixture forbids execution"}',
      });
    }
    return route.continue();
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === 'POST' && path === '/api/product/work') {
      requests.create.push(request.postDataJSON());
      creationDraftId = new URL(page.url()).searchParams.get('draft');
    }
    if (request.method() === 'POST' && path === '/api/product/assignments')
      requests.assignment.push(request.postDataJSON());
    if (request.method() === 'GET' && path.startsWith('/api/product/requests/'))
      requests.lookup.push(path);
    if (request.method() === 'GET' && path.startsWith('/api/product/work/change/candidates/'))
      requests.candidate.push(path + url.search);
    if (request.method() === 'GET' && path.endsWith('/continuation'))
      requests.continuation.push(path + url.search);
    if (request.method() === 'POST' && path.endsWith('/continue/preview'))
      requests.preview.push(request.postDataJSON());
    if (request.method() === 'POST' && path === '/api/product/work/change/feedback')
      requests.feedback.push(request.postDataJSON());
  });
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });

  await step(
    'one home action preserves the full requirement and awaits a connection without dispatch',
    async () => {
      await go('/app');
      const composer = page.getByRole('textbox', { name: '你想完成什么', exact: true });
      const goal = '为当前项目整理可阅读的交付结果\n保留原目标与完整背景，不开始模型执行。';
      const before = requests.create.length;
      await composer.fill(goal);
      await page.getByRole('button', { name: '开始处理', exact: true }).click();
      const id = await finished(goal.split('\n')[0]);
      await page.getByRole('button', { name: '重新核对连接', exact: true }).waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
      const saved = JSON.parse(
        await readFile(join(root, 'clinx/tasks', id, 'contract.json'), 'utf8'),
      );
      assert.ok(saved.intake.text.includes(goal));
      assert.equal(requests.create.length, before + 1);
      assert.deepEqual(requests.dispatch, []);
      await page.reload({ waitUntil: 'networkidle' });
      assert.equal(requests.create.length, before + 1);
      assert.deepEqual(requests.dispatch, []);
    },
  );
  await step(
    'the continuous workspace reads the newest exact candidate beside the original conversation',
    async () => {
      const listing = (await local('/api/product/work/change')).candidates.records;
      assert.deepEqual(
        listing.map((item) => item.reference.id),
        [candidate.id, latest.id],
        'the fixture deliberately puts the older UUID first in the real index',
      );
      const before = requests.preview.length;
      await go(workHref());
      const workspace = page.getByRole('region', { name: '任务工作区', exact: true });
      assert.equal(
        await workspace.getByRole('region', { name: '任务对话', exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await workspace.getByRole('region', { name: '成果工作区', exact: true }).isVisible(),
        true,
      );
      const host = page.locator('[aria-label="当前成果阅读区"]');
      await host
        .locator('.result-reader')
        .getByRole('cell', { name: 'Retained', exact: true })
        .waitFor();
      assert.equal(await host.getAttribute('data-candidate-id'), latest.id);
      assert.equal(await host.getAttribute('data-candidate-digest'), latest.digest);
      assert.equal(new URL(page.url()).searchParams.get('candidate'), latest.id);
      assert.equal(new URL(page.url()).searchParams.get('candidateDigest'), latest.digest);
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await page.locator('[data-section="results"]').count(), 0);
      const instruction = page.getByLabel('本次工作要求', { exact: true });
      assert.match(await instruction.inputValue(), /Observe expected behavior/);
      const action = page.locator('.execution-panel [data-action="continue-work"]');
      const box = await action.boundingBox();
      assert.ok(
        box && box.y >= 0 && box.y + box.height <= 813,
        'the conversation action must fit in the desktop first viewport',
      );
      assert.equal(requests.preview.length, before);
      assert.deepEqual(requests.dispatch, []);
      await page.screenshot({ path: join(artifacts, '00-first-work-action.png'), fullPage: true });
    },
  );

  await step(
    'a partial result index labels the known results honestly and keeps the exact selected version',
    async () => {
      const stop = await mutateDetail((data) => {
        data.candidates.truncated = true;
      });
      try {
        await go(workHref('?view=work'));
        const section = page.locator('[data-work-results]');
        const host = page.locator('[aria-label="当前成果阅读区"]');
        await host
          .locator('.result-reader')
          .getByRole('cell', { name: 'Retained', exact: true })
          .waitFor();
        assert.equal(await host.getAttribute('data-candidate-id'), latest.id);
        assert.equal(await host.getAttribute('data-candidate-digest'), latest.digest);
        assert.equal(await section.getByRole('button', { name: /^全部成果/ }).count(), 0);
        assert.equal(new URL(page.url()).searchParams.get('candidate'), latest.id);
        assert.equal(new URL(page.url()).searchParams.get('candidateDigest'), latest.digest);
        await page
          .getByRole('status')
          .filter({ hasText: '当前显示 2 份成果，部分成果尚未加载。' })
          .waitFor();
        assert.deepEqual(requests.dispatch, []);
      } finally {
        await stop();
      }
    },
  );

  await step(
    'a partial index with no readable records offers recovery without claiming no results or starting work',
    async () => {
      for (const kind of ['truncated', 'unreadable']) {
        const stop = await mutateDetail((data) => {
          data.candidates.records = [];
          data.candidates.truncated = kind === 'truncated';
          data.candidates.issues =
            kind === 'unreadable'
              ? [{ path: 'synthetic/unreadable-result', error: 'Synthetic unreadable metadata' }]
              : [];
        });
        try {
          await go(workHref('?view=results'));
          await page.getByRole('heading', { name: '成果尚未完整加载', exact: true }).waitFor();
          await page.getByRole('button', { name: '重新读取成果', exact: true }).waitFor();
          assert.equal(
            await page.getByRole('heading', { name: '成果会出现在这里', exact: true }).count(),
            0,
          );
          assert.equal(
            await page
              .getByRole('region', { name: '成果工作区', exact: true })
              .getByRole('button', { name: '继续交流', exact: true })
              .count(),
            0,
          );
          await go(
            workHref(
              '?view=results&candidate=' + candidate.id + '&candidateDigest=' + candidate.digest,
            ),
          );
          await page.getByRole('heading', { name: '这版成果暂时无法读取', exact: true }).waitFor();
          assert.equal(new URL(page.url()).searchParams.get('candidate'), candidate.id);
          assert.equal(new URL(page.url()).searchParams.get('candidateDigest'), candidate.digest);
          assert.deepEqual(requests.dispatch, []);
        } finally {
          await stop();
        }
      }
    },
  );

  await step(
    'unreadable result and feedback sections show retry while healthy requirement content remains readable',
    async () => {
      let stop = await mutateDetail((data) => {
        data.candidates = null;
        data.issues.push({
          section: 'candidates',
          message: 'Synthetic unreadable candidate index',
        });
      });
      await go(workHref('?view=results'));
      await page.getByRole('heading', { name: '成果暂时无法读取', exact: true }).waitFor();
      assert.equal(
        await page.getByRole('heading', { name: '成果会出现在这里', exact: true }).count(),
        0,
      );
      await page.getByRole('button', { name: '目标与材料', exact: true }).click();
      await page
        .locator('.task-information-content')
        .getByText('Observe expected behavior', { exact: true })
        .waitFor();
      await stop();
      await go(workHref('?view=results'));
      await page.getByLabel('成果版本', { exact: true }).waitFor();
      stop = await mutateDetail((data) => {
        data.feedback = null;
        data.issues.push({ section: 'feedback', message: 'Synthetic unreadable feedback index' });
      });
      await go(workHref('?view=feedback'));
      const history = page.locator('#task-feedback-change');
      const related = page.getByRole('region', { name: '当前成果反馈', exact: true });
      const unavailable = '这版成果的既有反馈暂时无法读取。可重新读取后核对处理进展。';
      const issue = page
        .locator('.task-workspace-issues')
        .getByText('Synthetic unreadable feedback index', { exact: true });
      await history.getByRole('heading', { name: '反馈暂时无法读取', exact: true }).waitFor();
      assert.equal(await issue.count(), 1);
      await related.getByText(unavailable, { exact: true }).waitFor();
      assert.equal(
        await page
          .getByText('还没有修改记录。阅读成果后，可以直接提出修改。', { exact: true })
          .count(),
        0,
      );
      const reader = await page.locator('.result-reader').elementHandle();
      const selection = page.url();
      await stop();
      await history.getByRole('button', { name: '重新读取反馈', exact: true }).click();
      await history
        .getByText('还没有修改记录。阅读成果后，可以直接提出修改。', { exact: true })
        .waitFor();
      await issue.waitFor({ state: 'detached' });
      await related.getByText(unavailable, { exact: true }).waitFor({ state: 'hidden' });
      assert.equal(
        await page
          .locator('.result-reader')
          .evaluate((node, original) => node === original && node.isConnected, reader),
        true,
      );
      assert.equal(page.url(), selection);
      await reader.dispose();

      // An active editor must survive the same recovery, even with an unchanged candidate index.
      stop = await mutateDetail((data) => {
        data.feedback = null;
        data.issues.push({ section: 'feedback', message: 'Synthetic unreadable feedback index' });
      });
      await go(workHref('?view=feedback'));
      await history.getByRole('heading', { name: '反馈暂时无法读取', exact: true }).waitFor();
      assert.equal(await issue.count(), 1);
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      const editor = page
        .locator('.result-feedback-editor')
        .getByLabel('实际情况', { exact: true });
      const draft = 'Keep this unsent correction while reloading the feedback index.';
      await editor.fill(draft);
      const editorNode = await editor.elementHandle();
      const readerNode = await page.locator('.result-reader').elementHandle();
      const posts = requests.feedback.length;
      await stop();
      await history.getByRole('button', { name: '重新读取反馈', exact: true }).click();
      await history
        .getByText('还没有修改记录。阅读成果后，可以直接提出修改。', { exact: true })
        .waitFor();
      await issue.waitFor({ state: 'detached' });
      assert.equal(
        await editor.evaluate(
          (node, original) => node === original && node.isConnected,
          editorNode,
        ),
        true,
      );
      assert.equal(await editor.inputValue(), draft);
      assert.equal(
        await page
          .locator('.result-reader')
          .evaluate((node, original) => node === original && node.isConnected, readerNode),
        true,
      );
      assert.equal(requests.feedback.length, posts);
      await editorNode.dispose();
      await readerNode.dispose();
    },
  );

  await step(
    'a delayed real candidate response cannot move the URL back after switching to requirement material',
    async () => {
      let arrived, release;
      const started = new Promise((resolve) => {
        arrived = resolve;
      });
      const held = new Promise((resolve) => {
        release = resolve;
      });
      const path = '**/api/product/work/change/candidates/*?digest=*';
      const delayed = async (route) => {
        const response = await route.fetch();
        arrived();
        await held;
        await route.fulfill({ response });
      };
      await page.route(path, delayed);
      try {
        await page.goto(review.origin + workHref('?view=results&candidate=' + candidate.id), {
          waitUntil: 'domcontentloaded',
        });
        await started;
        await page.getByRole('button', { name: '目标与材料', exact: true }).click();
        await page
          .locator('.task-information-content')
          .getByText('Observe expected behavior', { exact: true })
          .waitFor();
        const selectedUrl = page.url();
        assert.equal(new URL(selectedUrl).searchParams.get('view'), 'requirement');
        release();
        await page.waitForLoadState('networkidle');
        await page.waitForFunction(
          ({ id, digest }) => {
            const node = document.querySelector('[aria-label="当前成果阅读区"]');
            return node?.dataset.candidateId === id && node?.dataset.candidateDigest === digest;
          },
          { id: candidate.id, digest: candidate.digest },
        );
        const beforeUrl = new URL(selectedUrl);
        const afterUrl = new URL(page.url());
        const resultKeys = new Set(['candidate', 'candidateDigest', 'artifact', 'component']);
        assert.equal(afterUrl.origin, beforeUrl.origin);
        assert.equal(afterUrl.pathname, beforeUrl.pathname);
        assert.equal(afterUrl.hash, beforeUrl.hash);
        assert.deepEqual(afterUrl.searchParams.getAll('view'), ['requirement']);
        assert.deepEqual(
          [...afterUrl.searchParams].filter(([key]) => !resultKeys.has(key)),
          [...beforeUrl.searchParams].filter(([key]) => !resultKeys.has(key)),
        );
        for (const [key, value] of Object.entries({
          candidate: candidate.id,
          candidateDigest: candidate.digest,
          artifact: 'markdown',
          component: 'document',
        })) {
          assert.deepEqual(afterUrl.searchParams.getAll(key), [value]);
          if (beforeUrl.searchParams.has(key))
            assert.deepEqual(beforeUrl.searchParams.getAll(key), [value]);
        }
        assert.equal(
          await page.locator('#task-information-change').evaluate((node) => node.open),
          true,
        );
        await page
          .locator('.task-information-content')
          .getByText('Observe expected behavior', { exact: true })
          .waitFor();
      } finally {
        release();
        await page.unroute(path, delayed);
      }
    },
  );

  await step(
    'explicit missing or duplicate candidate selection never falls back to the latest result',
    async () => {
      const missing = randomUUID();
      const before = requests.candidate.length;
      await go(workHref('?view=results&candidate=' + missing));
      await page.getByRole('heading', { name: '这版成果暂时无法读取', exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('candidate'), missing);
      assert.equal(await page.getByLabel('成果版本', { exact: true }).inputValue(), '');
      assert.equal(requests.candidate.length, before);
      await page.getByLabel('成果版本', { exact: true }).selectOption(candidate.id);
      await page.getByRole('button', { name: /journey\.md/ }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('candidate'), candidate.id);
      await go(workHref('?view=results&candidate=' + candidate.id + '&candidate=' + latest.id));
      await page.getByRole('heading', { name: '这版成果暂时无法读取', exact: true }).waitFor();
      assert.deepEqual(new URL(page.url()).searchParams.getAll('candidate'), [
        candidate.id,
        latest.id,
      ]);
    },
  );

  await step(
    'Markdown, static HTML and raster reading stay inline at the exact candidate without loading remote content',
    async () => {
      await go(workHref('?view=results&candidate=' + candidate.id));
      const reader = page.locator('.result-reader');
      await reader.getByRole('cell', { name: 'Retained', exact: true }).waitFor();
      const originalUrl = page.url();
      assert.equal(new URL(originalUrl).searchParams.get('candidateDigest'), candidate.digest);
      assert.equal(await page.getByRole('dialog').count(), 0);
      await reader.getByRole('button', { name: '查看源码', exact: true }).click();
      assert.match(await reader.locator('pre').innerText(), /\| Exact version \| Retained \|/);
      await page.getByRole('button', { name: /journey\.html/ }).click();
      const preview = reader.locator('iframe[title="成果预览"]');
      await preview.waitFor();
      assert.equal((await preview.getAttribute('sandbox')).includes('allow-same-origin'), false);
      await reader
        .frameLocator('iframe[title="成果预览"]')
        .getByRole('heading', { name: 'Static journey document', exact: true })
        .waitFor();
      assert.equal(await page.evaluate(() => window.syntheticScriptRan), undefined);
      const previewNode = await preview.elementHandle();
      const previewDraft = reader
        .frameLocator('iframe[title="成果预览"]')
        .getByLabel('Preview draft', { exact: true });
      await previewDraft.fill('Keep the interactive result state');
      await reader.getByRole('button', { name: '预览', exact: true }).click();
      assert.equal(await previewDraft.inputValue(), 'Keep the interactive result state');
      await reader.getByRole('button', { name: '查看内容', exact: true }).click();
      const documentHeading = reader.getByRole('heading', {
        name: 'Static journey document',
        exact: true,
      });
      await documentHeading.waitFor();
      const documentNode = await documentHeading.elementHandle();
      assert.equal(await reader.locator('script').count(), 0);
      assert.equal(await preview.isVisible(), false);
      await reader.getByRole('button', { name: '预览', exact: true }).click();
      assert.equal(await previewDraft.inputValue(), 'Keep the interactive result state');
      assert.equal(
        await preview.evaluate(
          (node, original) => node === original && node.isConnected,
          previewNode,
        ),
        true,
      );
      await reader.getByRole('button', { name: '查看内容', exact: true }).click();
      assert.equal(
        await documentHeading.evaluate(
          (node, original) => node === original && node.isConnected,
          documentNode,
        ),
        true,
      );
      await previewNode.dispose();
      await documentNode.dispose();
      assert.equal(await page.evaluate(() => window.syntheticScriptRan), undefined);
      assert.equal(new URL(page.url()).searchParams.get('candidate'), candidate.id);
      assert.equal(new URL(page.url()).searchParams.get('candidateDigest'), candidate.digest);
      await page.getByRole('button', { name: /journey\.png/ }).click();
      await reader.getByRole('img', { name: 'journey.png', exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('artifact'), 'image');
      await page.getByRole('button', { name: /journey\.md/ }).click();
      await reader.getByRole('cell', { name: 'Retained', exact: true }).waitFor();
      assert.equal(page.url(), originalUrl);
      assert.equal(await page.getByLabel('成果版本', { exact: true }).inputValue(), candidate.id);
      assert.deepEqual(externalRequests, []);
      await reader.evaluate((node) => {
        for (let current = node; current; current = current.parentElement) {
          current.scrollTop = 0;
          current.scrollLeft = 0;
        }
        scrollTo(0, 0);
      });
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const viewport = page.viewportSize();
      assert.deepEqual(viewport, { width: 1440, height: 813 });
      const firstContent = reader.getByRole('heading', { name: 'Original result', exact: true });
      const bodyBox = await firstContent.boundingBox();
      const editBox = await page
        .getByRole('button', { name: '提出修改', exact: true })
        .boundingBox();
      const visibleBody = await firstContent.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const left = Math.max(0, box.left),
          right = Math.min(innerWidth, box.right);
        const top = Math.max(0, box.top),
          bottom = Math.min(innerHeight, box.bottom);
        return {
          width: Math.max(0, right - left),
          height: Math.max(0, bottom - top),
          unobstructed:
            right > left &&
            bottom > top &&
            node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)),
        };
      });
      viewportChecks.push({
        name: 'exact-result-first-viewport',
        candidate: { id: candidate.id, digest: candidate.digest },
        viewport,
        bodyBox,
        editBox,
        visibleBody,
        screenshot: '01-exact-results-viewport.png',
      });
      assert.ok(
        bodyBox && visibleBody.width > 0 && visibleBody.height > 0 && visibleBody.unobstructed,
        'the first result content must be visible and unobstructed without scrolling',
      );
      assert.ok(
        editBox &&
          editBox.width > 0 &&
          editBox.height > 0 &&
          editBox.x >= 0 &&
          editBox.y >= 0 &&
          editBox.x + editBox.width <= viewport.width &&
          editBox.y + editBox.height <= viewport.height,
        'the modification action must fit in the desktop first viewport',
      );
      await page.screenshot({ path: join(artifacts, '01-exact-results.png'), fullPage: true });
      await page.screenshot({
        path: join(artifacts, '01-exact-results-viewport.png'),
        fullPage: false,
      });
    },
  );
  await step(
    'narrow workspace switching retains the exact reader, iframe, conversation and feedback draft nodes',
    async () => {
      await go(workHref('?view=results&candidate=' + candidate.id));
      await page.getByRole('button', { name: /journey\.html/ }).click();
      const readerHost = page.locator('[aria-label="当前成果阅读区"]');
      const reader = readerHost.locator('.result-reader');
      await reader
        .frameLocator('iframe[title="成果预览"]')
        .getByRole('heading', { name: 'Static journey document', exact: true })
        .waitFor();
      const instruction = page.getByLabel('本次工作要求', { exact: true });
      const originalInstruction = await instruction.inputValue();
      const unsentInstruction = 'Unsent conversation draft retained across workspace views.';
      await instruction.fill(unsentInstruction);
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      const actual = page
        .locator('.result-feedback-editor')
        .getByLabel('实际情况', { exact: true });
      const unsentFeedback = 'Unsent exact-version feedback retained across workspace views.';
      await actual.fill(unsentFeedback);
      const retained = [
        [readerHost, await readerHost.elementHandle()],
        [reader, await reader.elementHandle()],
        [
          reader.locator('iframe[title="成果预览"]'),
          await reader.locator('iframe[title="成果预览"]').elementHandle(),
        ],
        [instruction, await instruction.elementHandle()],
        [actual, await actual.elementHandle()],
      ];
      const selection = () =>
        Object.fromEntries(
          ['candidate', 'candidateDigest', 'artifact', 'component'].map((key) => [
            key,
            new URL(page.url()).searchParams.get(key),
          ]),
        );
      const beforeSelection = selection();
      const before = { feedback: requests.feedback.length, preview: requests.preview.length };
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        const navigation = page.getByRole('navigation', { name: '工作区视图', exact: true });
        await navigation.getByRole('button', { name: '成果', exact: true }).click();
        assert.equal(
          await page.getByRole('region', { name: '成果工作区', exact: true }).isVisible(),
          true,
        );
        assert.equal(
          await page.getByRole('region', { name: '任务对话', exact: true }).isVisible(),
          false,
        );
        await navigation.getByRole('button', { name: /^交流/ }).click();
        assert.equal(
          await page.getByRole('region', { name: '任务对话', exact: true }).isVisible(),
          true,
        );
        assert.equal(await instruction.inputValue(), unsentInstruction);
        await navigation.getByRole('button', { name: '成果', exact: true }).click();
        assert.equal(await actual.inputValue(), unsentFeedback);
        for (const [locator, handle] of retained) {
          assert.equal(
            await locator.evaluate(
              (node, original) => node === original && node.isConnected,
              handle,
            ),
            true,
          );
        }
        assert.deepEqual(selection(), beforeSelection);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          true,
        );
        assert.equal(requests.feedback.length, before.feedback);
        assert.equal(requests.preview.length, before.preview);
        assert.deepEqual(requests.dispatch, []);
        await page.waitForFunction(() => {
          const sidebar = document.querySelector('.sidebar');
          return (
            !document.body.classList.contains('nav-open') &&
            !!sidebar &&
            sidebar.getBoundingClientRect().right <= 0
          );
        });
        await page.screenshot({
          path: join(artifacts, '02-persistent-narrow-reader.png'),
          fullPage: false,
        });
      } finally {
        await page.setViewportSize({ width: 1440, height: 813 });
        for (const [, handle] of retained) await handle.dispose();
      }
      await page.waitForFunction(() => {
        const visible = (node) => {
          if (!node || node.hidden || getComputedStyle(node).visibility === 'hidden') return false;
          const box = node.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        };
        const switcher = document.querySelector('[aria-label="工作区视图"]');
        return (
          innerWidth === 1440 &&
          innerHeight === 813 &&
          !matchMedia('(max-width: 900px)').matches &&
          visible(document.getElementById('task-conversation-change')) &&
          visible(document.getElementById('task-results-change')) &&
          switcher?.hidden &&
          getComputedStyle(switcher).display === 'none'
        );
      });
      assert.equal(
        await page.getByRole('region', { name: '任务对话', exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await page.getByRole('region', { name: '成果工作区', exact: true }).isVisible(),
        true,
      );
      await instruction.fill(originalInstruction);
    },
  );

  await step(
    'local project topbar creation keeps project context and creates one requirement with one assignment',
    async () => {
      const before = { create: requests.create.length, assignment: requests.assignment.length };
      const dialog = await openCreate(projects[0], '本地项目直接创建');
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      const id = await finished('本地项目直接创建');
      await assigned(projects[0], id);
      assert.equal(requests.create.length, before.create + 1);
      assert.equal(requests.assignment.length, before.assignment + 1);
    },
  );

  await step(
    'the unified unassigned entry preserves an independent retained project draft',
    async () => {
      const before = { create: requests.create.length, assignment: requests.assignment.length };
      await openCreate(projects[0], '保留未提交项目草稿');
      const priorId = randomUUID();
      const retainedDraft = {
        revision: randomUUID(),
        updatedAt: new Date().toISOString(),
        title: '保留未提交项目草稿',
        detail: 'Independent retained project draft',
        project: projects[0].id,
      };
      // This models an existing draft from the supported recovery protocol,
      // without restoring the removed normal-creation modal entry.
      await page.evaluate(
        ({ id, draft }) => {
          const intentKey = Object.keys(localStorage).find((key) => key.endsWith(':home-intent'));
          if (!intentKey) throw new Error('The normal editor did not retain its home intent');
          localStorage.setItem(
            intentKey.slice(0, -'home-intent'.length) + 'create-work:' + id,
            JSON.stringify(draft),
          );
        },
        { id: priorId, draft: retainedDraft },
      );
      await go('/app/projects/' + projects[0].id + '?draft=' + priorId);
      let dialog = page.getByRole('dialog');
      assert.equal(await dialog.getAttribute('data-draft-id'), priorId);
      assert.equal(
        await dialog.getByLabel('所属项目', { exact: true }).inputValue(),
        projects[0].id,
      );
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      const priorDraft = await stored('create-work:' + priorId);
      assert.equal(priorDraft.project, projects[0].id);
      await go('/app/work?project=unassigned');
      await page
        .locator('.topbar')
        .getByRole('button', { name: '开始新目标', exact: true })
        .click();
      const form = page.getByRole('form', { name: '开始一项新工作', exact: true });
      await form.waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(await form.getByLabel('新需求所属项目', { exact: true }).inputValue(), '');
      await form.getByRole('button', { name: '清空草稿', exact: true }).click();
      assert.equal(await form.getByLabel('你想完成什么', { exact: true }).inputValue(), '');
      await form.getByLabel('你想完成什么', { exact: true }).fill('明确未归属的新需求');
      await form.getByRole('button', { name: '开始处理', exact: true }).click();
      const id = await finished('明确未归属的新需求');
      assert.notEqual(creationDraftId, priorId);
      assert.deepEqual(await stored('create-work:' + priorId), priorDraft);
      const catalog = await readProductCatalog(root);
      assert.equal(
        catalog.projects.some((project) => project.workIds.includes(id)),
        false,
      );
      assert.equal(requests.create.length, before.create + 1);
      assert.equal(requests.assignment.length, before.assignment);
    },
  );

  await step(
    'lost creation response resumes the original requirement and original project even from another project page',
    async () => {
      const before = { create: requests.create.length, assignment: requests.assignment.length };
      let committed;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        committed = response.status();
        await route.abort('failed');
      };
      await page.route('**/api/product/work', intercept);
      let dialog = await openCreate(projects[0], '创建回执丢失恢复');
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      dialog = await pendingCreation();
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).waitFor();
      assert.ok([200, 201].includes(committed));
      const pending = await stored('create-work:' + creationDraftId);
      assert.equal(pending.assignment.input.projectId, projects[0].id);
      assert.equal(pending.assignment.input.workId, pending.pending.intake.id);
      await page.unroute('**/api/product/work', intercept);
      dialog = await recoverFrom(projects[1]);
      assert.equal(
        await dialog.getByLabel('所属项目', { exact: true }).inputValue(),
        projects[0].id,
      );
      assert.equal(await dialog.getByLabel('所属项目', { exact: true }).isDisabled(), true);
      await dialog.getByRole('button', { name: '核对上次保存', exact: true }).click();
      const id = await finished('创建回执丢失恢复');
      assert.equal(id, pending.pending.intake.id);
      await assigned(projects[0], id);
      assert.equal(requests.create.length, before.create + 1);
      assert.equal(requests.assignment.length, before.assignment + 1);
      assert.deepEqual(requests.assignment.at(-1), pending.assignment.input);
    },
  );

  await step(
    'lost committed assignment response checks the original receipt without creating or assigning again',
    async () => {
      const before = {
        create: requests.create.length,
        assignment: requests.assignment.length,
        lookup: requests.lookup.length,
      };
      let committed;
      const intercept = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        committed = response.status();
        await route.abort('failed');
      };
      await page.route('**/api/product/assignments', intercept);
      let dialog = await openCreate(projects[1], '归属回执丢失恢复');
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      dialog = await pendingCreation();
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).waitFor();
      assert.ok([200, 201].includes(committed));
      const pending = await stored('create-work:' + creationDraftId);
      assert.equal(pending.createdId, pending.pending.intake.id);
      await page.unroute('**/api/product/assignments', intercept);
      dialog = await recoverFrom(projects[0]);
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).click();
      const id = await finished('归属回执丢失恢复');
      await assigned(projects[1], id);
      assert.equal(requests.create.length, before.create + 1);
      assert.equal(requests.assignment.length, before.assignment + 1);
      assert.equal(requests.lookup.length, before.lookup + 1);
      assert.ok(requests.lookup.at(-1).endsWith(pending.assignment.input.requestId));
    },
  );

  await step(
    'uncommitted assignment retry reuses exactly the retained request and never recreates the requirement',
    async () => {
      const before = { create: requests.create.length, assignment: requests.assignment.length };
      const intercept = (route) =>
        route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: '{"error":"Synthetic interrupted assignment before recording"}',
        });
      await page.route('**/api/product/assignments', intercept);
      let dialog = await openCreate(projects[2], '归属未写入恢复');
      await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
      dialog = await pendingCreation();
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).waitFor();
      const original = (await stored('create-work:' + creationDraftId)).assignment.input;
      await page.unroute('**/api/product/assignments', intercept);
      dialog = await recoverFrom(projects[1]);
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).click();
      await dialog.getByRole('button', { name: '继续原项目归属请求', exact: true }).click();
      const id = await finished('归属未写入恢复');
      await assigned(projects[2], id);
      assert.equal(requests.create.length, before.create + 1);
      assert.equal(requests.assignment.length, before.assignment + 2);
      assert.deepEqual(requests.assignment.at(-1), original);
      assert.deepEqual(requests.assignment.at(-2), original);
    },
  );

  await step(
    'definite project revision conflict requires review before a new assignment request and preserves the original requirement',
    async () => {
      const before = { create: requests.create.length, assignment: requests.assignment.length };
      let changed;
      const concurrentEdit = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const catalog = await readProductCatalog(root);
        const current = catalog.projects.find((item) => item.id === projects[2].id);
        changed = await updateProductProject(root, current.id, {
          requestId: randomUUID(),
          expectedRevision: current.revision,
          changes: { description: 'Synthetic concurrent project revision' },
        });
        await route.continue();
      };
      await page.route('**/api/product/assignments', concurrentEdit);
      let dialog = await openCreate(projects[2], '项目并发修改恢复');
      try {
        await dialog.getByRole('button', { name: '开始处理', exact: true }).click();
        dialog = await pendingCreation();
        await dialog.getByRole('button', { name: '核对项目归属', exact: true }).waitFor();
      } finally {
        await page.unroute('**/api/product/assignments', concurrentEdit);
      }
      const pending = await stored('create-work:' + creationDraftId);
      assert.equal(pending.assignment.state, 'rejected');
      await dialog.getByRole('button', { name: '核对项目归属', exact: true }).click();
      await dialog.getByRole('button', { name: '按当前项目状态完成归属', exact: true }).waitFor();
      assert.equal(requests.assignment.length, before.assignment + 1);
      await dialog.getByRole('button', { name: '按当前项目状态完成归属', exact: true }).click();
      const id = await finished('项目并发修改恢复');
      assert.equal(id, pending.createdId);
      await assigned(projects[2], id);
      const [oldInput, newInput] = requests.assignment.slice(-2);
      assert.notEqual(newInput.requestId, oldInput.requestId);
      assert.equal(newInput.workId, oldInput.workId);
      assert.equal(newInput.expectedRevision, changed.project.revision);
      assert.equal(requests.create.length, before.create + 1);
      assert.equal(requests.assignment.length, before.assignment + 2);
    },
  );

  await step(
    'record-only feedback protects unsent instructions and continues its exact saved selection after explicit draft clearing',
    async () => {
      await go(workHref('?view=results&candidate=' + candidate.id));
      await page
        .locator('.result-reader')
        .getByRole('cell', { name: 'Retained', exact: true })
        .waitFor();
      const readingUrl = page.url();
      const retainedReader = await page.locator('.result-reader').elementHandle();
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      const panel = page.locator('.result-feedback-editor');
      assert.equal(await panel.locator('details').evaluate((node) => node.open), false);
      await panel
        .getByLabel('实际情况', { exact: true })
        .fill('The original document needs one precise correction.');
      const beforeFeedback = requests.feedback.length;
      let committedStatus;
      const dropped = async (route) => {
        const response = await route.fetch();
        committedStatus = response.status();
        await route.abort('failed');
      };
      await page.route('**/api/product/work/change/feedback', dropped);
      try {
        await panel.getByRole('button', { name: '仅保存反馈', exact: true }).click();
        await panel.getByRole('button', { name: '查看保存结果', exact: true }).waitFor();
        assert.equal(committedStatus, 200);
      } finally {
        await page.unroute('**/api/product/work/change/feedback', dropped);
      }
      assert.equal(requests.feedback.length, beforeFeedback + 1);
      const originalFeedback = requests.feedback.at(-1);
      assert.deepEqual(originalFeedback.candidate, {
        id: candidate.id,
        digest: candidate.digest,
        component: 'document',
      });
      assert.equal(originalFeedback.title, undefined);
      assert.equal(originalFeedback.expected, undefined);
      await panel.getByRole('button', { name: '查看保存结果', exact: true }).click();
      await panel.getByRole('heading', { name: '修改建议已保存', exact: true }).waitFor();
      assert.equal(
        requests.feedback.length,
        beforeFeedback + 1,
        'exact GET recovery must not replay the feedback POST',
      );
      assert.equal(page.url(), readingUrl);
      assert.equal(
        await page
          .locator('.result-reader')
          .evaluate((node, previous) => node === previous && node.isConnected, retainedReader),
        true,
      );
      await retainedReader.dispose();
      await page
        .locator('.result-reader')
        .getByRole('cell', { name: 'Retained', exact: true })
        .waitFor();
      feedback = (await local('/api/product/work/change')).feedback.records[0];
      assert.ok(Number.isSafeInteger(feedback.selection.sequence));
      assert.match(feedback.selection.digest, /^[a-f0-9]{64}$/);
      const before = requests.preview.length;
      await go(workHref('?view=feedback'));
      const instruction = page.getByLabel('本次工作要求', { exact: true });
      const retainedInput = await stored('continue:change:input');
      assert.ok(retainedInput?.id && retainedInput.text?.trim());
      assert.equal(await instruction.inputValue(), retainedInput.text);
      const retainedUrl = page.url();
      const continuationReads = requests.continuation.length;
      const feedbackPosts = requests.feedback.length;
      const continueFeedback = page
        .locator('#task-feedback-change')
        .getByRole('button', { name: '继续修改', exact: true });
      await continueFeedback.click();
      const protectedDraft = page.getByRole('alert').filter({
        hasText: '当前工作还有未发送的补充，请先处理该草稿；本次已保存的需求或反馈仍然保留。',
      });
      await protectedDraft.waitFor({ state: 'visible' });
      assert.equal(page.url(), retainedUrl);
      assert.equal(await instruction.inputValue(), retainedInput.text);
      assert.deepEqual(await stored('continue:change:input'), retainedInput);
      assert.equal(requests.feedback.length, feedbackPosts);
      assert.equal(requests.continuation.length, continuationReads);
      assert.equal(requests.preview.length, before);
      assert.deepEqual(requests.dispatch, []);
      const stillSaved = (await local('/api/product/work/change')).feedback.records.find(
        (item) => item.id === feedback.id,
      );
      assert.deepEqual(stillSaved.selection, feedback.selection);
      assert.deepEqual(stillSaved.report, feedback.report);
      await protectedDraft.getByRole('button', { name: '关闭', exact: true }).click();
      await instruction.fill('');
      await page.waitForFunction(() => {
        const key = Object.keys(localStorage).find(
          (key) => key.startsWith('clinx-product:') && key.endsWith(':continue:change:input'),
        );
        return key && JSON.parse(localStorage.getItem(key)).text === '';
      });
      assert.equal(await instruction.inputValue(), '');
      await continueFeedback.click();
      await page.getByRole('heading', { name: '正在处理这条反馈', exact: true }).waitFor();
      await page.getByRole('button', { name: '重新核对连接', exact: true }).waitFor();
      const selected = new URL(page.url());
      assert.equal(selected.searchParams.get('feedback'), feedback.id);
      assert.equal(selected.searchParams.get('digest'), feedback.selection.digest);
      assert.equal(selected.searchParams.get('sequence'), String(feedback.selection.sequence));
      assert.equal(requests.preview.length, before);
      assert.deepEqual(requests.dispatch, []);
      assert.deepEqual((await stored('continue:change')).feedback, {
        id: feedback.id,
        ...feedback.selection,
      });
      continuation = await local(
        '/api/product/work/change/feedback/' +
          feedback.id +
          '/continuation?' +
          new URLSearchParams({
            sequence: String(feedback.selection.sequence),
            digest: feedback.selection.digest,
          }),
      );
      assert.equal(continuation.executed, false);
      assert.deepEqual(continuation.selection, feedback.selection);
    },
  );

  await step(
    'blocked feedback shows recovery guidance and cannot dispatch a preview or start local execution',
    async () => {
      const before = requests.preview.length;
      const handler = (route) =>
        route.fulfill({
          json: {
            ...continuation,
            nextAction: {
              ...continuation.nextAction,
              kind: 'feedback-handoff',
              blockedReason: 'Synthetic original context must be recovered',
            },
          },
        });
      await page.route(continuationPath, handler);
      await go(selectionHref());
      await page.getByRole('button', { name: '重新核对反馈', exact: true }).waitFor();
      await page.locator('[data-action="continue-work"]').click();
      await page
        .getByText('这条修改暂时还不能开始，请先刷新进展。你的反馈已保留。', { exact: true })
        .waitFor();
      assert.equal(requests.preview.length, before);
      await page.unroute(continuationPath, handler);
    },
  );

  await step(
    'continuation preview binds the exact feedback object and rejects a mismatched ready response before dispatch',
    async () => {
      const stop = await mutateDetail((data) => {
        data.connection = { enabled: true, authentication: { state: 'ready' } };
        data.activity.records = [];
      });
      const handler = (route) =>
        route.fulfill({
          json: {
            ...continuation,
            nextAction: {
              ...continuation.nextAction,
              kind: 'feedback-handoff',
              blockedReason: null,
            },
          },
        });
      let mismatch = false;
      const preview = (route) => {
        const input = route.request().postDataJSON();
        return route.fulfill({
          json: mismatch
            ? {
                state: 'ready',
                driver: 'native-goal',
                submitUrl: '/tasks/change/api/deliveries',
                submission: {
                  id: input.requestId || randomUUID(),
                  selection: { instruction: input.text.trim() },
                },
                feedbackContext: {
                  kind: 'feedback-handoff',
                  feedbackId: feedback.id,
                  selection: { sequence: feedback.selection.sequence, digest: '0'.repeat(64) },
                },
              }
            : {
                state: 'feedback-blocked',
                message: 'Synthetic preview stopped before dispatch',
                reason: 'Boundary validation only',
              },
        });
      };
      await page.route(continuationPath, handler);
      await page.route(previewPath, preview);
      await go(selectionHref());
      await page.getByRole('heading', { name: '正在处理这条反馈', exact: true }).waitFor();
      await page
        .getByLabel('本次工作要求', { exact: true })
        .fill('Correct the exact archived feedback.');
      await page.locator('[data-action="continue-work"]').click();
      await page
        .getByText('这条修改暂时还不能开始。你的反馈已保留，请先查看当前进展和待处理事项。', {
          exact: true,
        })
        .first()
        .waitFor();
      const previewDetails = page.locator('details.work-technical-details').filter({
        has: page.getByText('Synthetic preview stopped before dispatch', { exact: true }),
      });
      assert.equal(await previewDetails.evaluate((node) => node.open), false);
      await previewDetails.locator(':scope > summary').click();
      await previewDetails
        .getByText('Synthetic preview stopped before dispatch', { exact: true })
        .waitFor();
      assert.deepEqual(requests.preview.at(-1).feedback, {
        id: feedback.id,
        ...feedback.selection,
      });
      assert.equal(requests.preview.at(-1).teamFeedbackAdoption, undefined);
      mismatch = true;
      await page.locator('[data-action="continue-work"]').click();
      await page.getByRole('alert').getByText('查看原因', { exact: true }).click();
      await page
        .getByText('准备结果与本次要求或反馈来源不一致，请重新核对。', { exact: true })
        .waitFor();
      assert.deepEqual(requests.dispatch, []);
      await page.unroute(previewPath, preview);
      await page.unroute(continuationPath, handler);
      await stop();
    },
  );

  await step(
    'stale or malformed feedback selection never falls back to a newer version or starts work',
    async () => {
      const before = requests.preview.length;
      const handler = (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: '{"error":"Synthetic saved feedback changed; reselect the exact version"}',
        });
      await page.route(continuationPath, handler);
      await go(selectionHref());
      await page
        .getByText('内容已经变化，请查看最新版本；你的输入仍然保留。', { exact: true })
        .waitFor();
      await page.locator('[data-action="continue-work"]').click();
      await page.getByRole('alert').waitFor();
      assert.equal(requests.preview.length, before);
      assert.equal(new URL(page.url()).searchParams.get('digest'), feedback.selection.digest);
      await page.unroute(continuationPath, handler);
      const reads = requests.continuation.length;
      await go(
        workHref('?view=work&feedback=' + feedback.id + '&sequence=' + feedback.selection.sequence),
      );
      await page
        .getByText('反馈入口缺少准确版本，请返回反馈列表重新选择。', { exact: true })
        .waitFor();
      assert.equal(await page.locator('[data-action="continue-work"]').isDisabled(), true);
      assert.equal(requests.continuation.length, reads);
      const stop = await mutateDetail((data) => {
        for (const item of data.feedback.records) {
          delete item.selection;
          item.issue = 'Synthetic unreadable event bytes';
        }
      });
      await go(workHref('?view=feedback'));
      assert.equal(await page.getByRole('button', { name: '继续修改', exact: true }).count(), 0);
      await page
        .locator('#task-feedback-change')
        .getByRole('button', { name: '重新读取反馈', exact: true })
        .waitFor();
      await stop();
      assert.deepEqual(requests.dispatch, []);
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(pageErrors, []);
    },
  );

  await step(
    'a single-file result retains an invalid deep link until its real file is explicitly selected',
    async () => {
      const single = await saveCandidate(root, 'change', {
        ...candidate.manifest.input,
        id: randomUUID(),
        title: 'Single-file recovery result',
        components: candidate.manifest.input.components.map((component) => ({
          ...component,
          artifacts: ['markdown'],
        })),
        artifacts: candidate.manifest.input.artifacts.filter(
          (artifact) => artifact.id === 'markdown',
        ),
        originals: candidate.manifest.input.originals.filter((original) =>
          ['build', 'markdown'].includes(original.id),
        ),
      });
      const before = requests.dispatch.length;
      for (const [key, heading] of [
        ['artifact', '指定文件不在这版成果中'],
        ['component', '指定组件不在这版成果中'],
      ]) {
        await go(
          workHref(
            '?view=results&candidate=' +
              single.id +
              '&candidateDigest=' +
              single.digest +
              '&' +
              key +
              '=missing-selection',
          ),
        );
        await page.getByRole('heading', { name: heading, exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get(key), 'missing-selection');
        assert.equal(
          await page
            .locator('.result-reader')
            .getByRole('cell', { name: 'Retained', exact: true })
            .count(),
          0,
        );
        const file = page.locator('.result-file-nav').getByRole('button', { name: /journey\.md/ });
        await file.waitFor({ state: 'visible' });
        await file.click();
        await page
          .locator('.result-reader')
          .getByRole('cell', { name: 'Retained', exact: true })
          .waitFor();
        const selected = new URL(page.url()).searchParams;
        assert.equal(selected.get('candidate'), single.id);
        assert.equal(selected.get('candidateDigest'), single.digest);
        assert.equal(selected.get('artifact'), 'markdown');
        assert.equal(selected.get('component'), 'document');
        assert.equal(
          await page.locator('[aria-label="当前成果阅读区"]').getAttribute('data-candidate-id'),
          single.id,
        );
      }
      assert.equal(requests.dispatch.length, before);
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(pageErrors, []);
    },
  );

  await step(
    'an unknown team submission stays discoverable and confirmed history never becomes an unconfirmed warning',
    async () => {
      const exact = await local(
        '/api/product/work/change/candidates/' + candidate.id + '?digest=' + candidate.digest,
      );
      const teamPath = '**/tasks/change/api/team/**';
      const linkId = randomUUID();
      const teamArtifacts = new Map(exact.artifacts.map((artifact) => [artifact.id, randomUUID()]));
      const calls = { preview: 0, submit: 0, inspect: 0 };
      let submitted;
      const publication = (input) => ({
        input,
        taskId: 'change',
        candidate: input.candidate,
        digest: 'a'.repeat(64),
        team: { name: 'Synthetic review team', memberName: 'Synthetic reviewer' },
        requirement: {
          id: 'synthetic-share',
          title: 'Synthetic shared result',
          contentRevision: 1,
        },
        artifacts: input.artifactIds.map((id) => {
          const artifact = exact.artifacts.find((item) => item.id === id);
          return {
            id,
            name: artifact.name,
            size: artifact.bytes,
            sha256: artifact.sha256,
            teamArtifactId: teamArtifacts.get(id),
          };
        }),
        composition: {
          candidate: input.candidate,
          components: input.candidate.components.map((id) => ({ id })),
          artifacts: input.artifactIds.map((id) => ({ id })),
        },
      });
      const handler = async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/links'))
          return route.fulfill({
            json: {
              records: [
                {
                  id: linkId,
                  connectionId: 'synthetic-team',
                  requirementId: 'synthetic-share',
                  taskId: 'change',
                  state: 'saved',
                  remote: { requirement: { title: 'Synthetic shared result', contentRevision: 1 } },
                },
              ],
              capabilities: { allowTeamWrites: true },
              truncated: false,
            },
          });
        if (path.endsWith('/publications/preview')) {
          calls.preview++;
          return route.fulfill({ json: publication(request.postDataJSON()) });
        }
        if (path.endsWith('/publications') && request.method() === 'POST') {
          calls.submit++;
          submitted = request.postDataJSON().input;
          return route.fulfill({ status: 503, json: { error: 'Synthetic unknown submission' } });
        }
        if (submitted && path.endsWith('/publications/' + submitted.requestId)) {
          calls.inspect++;
          return route.fulfill({
            json: {
              ...publication(submitted),
              requestId: submitted.requestId,
              state: 'confirmed',
              url: review.origin + '/synthetic-shared-file',
              publication: {
                state: 'confirmed',
                requestId: submitted.requestId,
                candidate: { id: submitted.requestId, digest: 'b'.repeat(64) },
              },
            },
          });
        }
        return route.fallback();
      };
      await page.route(teamPath, handler);
      try {
        await go(workHref('?view=results&candidate=' + candidate.id));
        const reader = page.locator('.result-reader');
        await reader.getByRole('cell', { name: 'Retained', exact: true }).waitFor();
        const readerNode = await reader.elementHandle();
        await page.getByRole('button', { name: '提出修改', exact: true }).click();
        const editor = page
          .locator('.result-feedback-editor')
          .getByLabel('实际情况', { exact: true });
        const draft = 'Keep this exact-version feedback while checking the team submission.';
        await editor.fill(draft);
        const editorNode = await editor.elementHandle();
        const notice = page.getByRole('status', { name: '团队提交记录', exact: true });
        assert.equal(await notice.isVisible(), false);
        await page.locator('.result-delivery > summary').click();
        await page.getByRole('button', { name: '提交成果组合', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: '选择该组件全部本地文件', exact: true }).click();
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).click();
        await dialog.getByRole('button', { name: '提交这组成果', exact: true }).click();
        await dialog
          .getByText('尚未确认这次操作的结果。原请求和文件集合已保留，请先核对同一次提交。', {
            exact: true,
          })
          .waitFor();
        await dialog
          .locator(':scope > .dialog-footer')
          .getByRole('button', { name: '关闭', exact: true })
          .click();
        await notice.waitFor({ state: 'visible' });
        assert.equal(await editor.inputValue(), draft);
        for (const [locator, original] of [
          [reader, readerNode],
          [editor, editorNode],
        ])
          assert.equal(
            await locator.evaluate(
              (node, retained) => node === retained && node.isConnected,
              original,
            ),
            true,
          );
        await notice.getByRole('button', { name: '查看分享状态', exact: true }).click();
        await page.getByRole('button', { name: '查看团队提交', exact: true }).click();
        await dialog.getByText('已提交 · 待团队审阅', { exact: true }).waitFor();
        await dialog
          .locator(':scope > .dialog-footer')
          .getByRole('button', { name: '关闭', exact: true })
          .click();
        assert.equal(await notice.isVisible(), true);
        assert.equal(
          await page
            .getByText('这版成果的团队分享尚需确认，请查看是否已经提交成功。', { exact: true })
            .count(),
          0,
        );
        assert.equal(await editor.inputValue(), draft);
        await readerNode.dispose();
        await editorNode.dispose();
        await page.reload({ waitUntil: 'networkidle' });
        await notice.waitFor({ state: 'visible' });
        assert.equal(
          await page
            .getByText('这版成果的团队分享尚需确认，请查看是否已经提交成功。', { exact: true })
            .count(),
          0,
        );
        await page.getByRole('button', { name: '查看团队提交', exact: true }).click();
        await dialog.getByText('已提交 · 待团队审阅', { exact: true }).waitFor();
        await dialog.getByRole('button', { name: '发起另一份团队提交', exact: true }).click();
        await dialog.getByRole('button', { name: '查看提交内容', exact: true }).waitFor();
        await dialog
          .locator(':scope > .dialog-footer')
          .getByRole('button', { name: '关闭', exact: true })
          .click();
        assert.equal(await notice.isVisible(), false);
        assert.deepEqual(calls, { preview: 1, submit: 1, inspect: 2 });
        assert.deepEqual(requests.dispatch, []);
        assert.deepEqual(externalRequests, []);
        assert.deepEqual(pageErrors, []);
      } finally {
        await page.unroute(teamPath, handler);
      }
    },
  );
} catch (error) {
  console.log('FAILED ' + (error.stack || error.message));
  process.exitCode = 1;
} finally {
  await writeFile(
    join(artifacts, 'report.json'),
    JSON.stringify(
      {
        fixture: 'temporary synthetic workspace; no model execution',
        steps,
        passed: steps.filter((item) => item.passed).length,
        viewportChecks,
        failed: steps.filter((item) => !item.passed).length,
        pageErrors,
        externalRequests,
        requestCounts: Object.fromEntries(
          Object.entries(requests).map(([key, items]) => [key, items.length]),
        ),
        previewBoundaryMocked: true,
        realCatalogAndFeedbackPersistence: true,
      },
      null,
      2,
    ),
  );
  console.log('LOCAL_WORK_JOURNEY_REPORT ' + join(artifacts, 'report.json'));
  if (browser) await browser.close();
  if (review) await review.stop();
  await rm(root, { recursive: true, force: true });
}
