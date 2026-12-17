// Real browser and product HTTP journey against an isolated native protocol host.
// Usage: node test/product-goal-journey-browser-check.mjs PLAYWRIGHT [ARTIFACTS] [PACKAGE_ROOT]
// PACKAGE_ROOT selects an independently installed package without changing this journey.
// The host is a Unix WebSocket fixture: no real model, deployment or business acceptance.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, contract, put } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn } from './host-goal-fixture.mjs';

if (!process.argv[2]) throw new Error('Pass an existing Playwright module path');
const { chromium } = createRequire(import.meta.url)(process.argv[2]);
const packageRoot = await realpath(
  process.argv[4] ? resolve(process.argv[4]) : fileURLToPath(new URL('../', import.meta.url)),
);
const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
const { startReview } = await fromPackage('review');
const { saveCandidate } = await fromPackage('experience-candidates');
const { candidateGoalProducer } = await fromPackage('candidate-goal-producer');
const { readHostGoal, hostGoalPath, retainGoalObservation, nativeGoalIdentityDigest } =
  await fromPackage('host-goal-records');
const { sha256 } = await fromPackage('files');
const artifacts = process.argv[3]
  ? resolve(process.argv[3])
  : await mkdtemp(join(tmpdir(), 'clinx-goal-journey-'));
await mkdir(artifacts, { recursive: true });
const root = await realpath(await fixture());
const cleanups = [];
const steps = [];
const pageErrors = [];
const unexpectedRequests = [];
const requests = [];
const visuals = [];
const observationChecks = [];
const originalThreads = new Map();
const recoveryHosts = [];
const recoveryPreviewObservations = [];
const recoveryRouteFailures = [];
let closeOriginalNative, recoveryDelivery;
let browser, review, page, native, observerPage;
let nativeUnavailable = false;
let taskId, firstDelivery, secondDelivery, feedbackDelivery, candidate, feedback;
let nativeThreads = 0;
let ordinaryTurns = 0;
let finishProposalQuestion;
const proposalAnswer = 'This completed turn only proposes a plan; no implementation or handoff.';
const packageInputs = [
  'dist/product-workspace.js',
  'dist/delivery-native-goal.js',
  'dist/delivery-native-steer.js',
  'dist/review-host-goals.js',
  'dist/host-goal-records.js',
  'dist/host-goal-history.js',
  'dist/product/execution.js',
  'dist/product/home.js',
  'dist/product/work.js',
];
async function inputHashes() {
  return Object.fromEntries(
    await Promise.all(
      packageInputs.map(async (path) => [path, sha256(await readFile(join(packageRoot, path)))]),
    ),
  );
}
const beforeInputs = await inputHashes();
const report = {
  scope:
    'Real Chromium, product HTTP and isolated native WebSocket protocol; no model or external business claim',
  runtime: {
    packageRoot,
    version: JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')).version,
  },
  startedAt: new Date().toISOString(),
};
const nativeCalls = () => [native, ...recoveryHosts].filter(Boolean).flatMap((host) => host.calls);
const goalStarts = () =>
  nativeCalls().filter(
    (call) => call.method === 'thread/goal/set' && typeof call.params?.objective === 'string',
  );
const submissions = () =>
  requests.filter((request) => request.method === 'POST' && request.path.endsWith('/deliveries'));
const pane = () => page.locator('[aria-label="需求进展"]');
async function progressRefreshButton(target = page) {
  const panel = target.locator('[aria-label="需求进展"]');
  const refresh = panel.getByRole('button', { name: '刷新进展', exact: true });
  if (!(await refresh.isVisible())) await panel.locator('.work-progress-options > summary').click();
  await refresh.waitFor({ state: 'visible' });
  return refresh;
}
async function refreshProgress(target = page) {
  await (await progressRefreshButton(target)).click();
}

async function until(read, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (recoveryRouteFailures.length)
      throw new Error('Recovery route failed: ' + JSON.stringify(recoveryRouteFailures));
    const value = await read();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('The product journey did not reach the expected state');
}
async function step(name, action) {
  const started = Date.now();
  try {
    await action();
    steps.push({ name, passed: true, milliseconds: Date.now() - started });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({
      name,
      passed: false,
      milliseconds: Date.now() - started,
      error: error.message,
      pages: browser
        ? await Promise.all(
            browser
              .contexts()
              .flatMap((context) => context.pages())
              .map(async (target) => ({
                current: target === page,
                url: target.url().split('#')[0],
                localAccessPresent: await target
                  .evaluate(() =>
                    Boolean(
                      sessionStorage.getItem('clinx-product-local-access') ||
                      sessionStorage.getItem('clinx-review-token'),
                    ),
                  )
                  .catch(() => false),
                visibleText: await target
                  .locator('body')
                  .innerText()
                  .then((value) => value.slice(0, 14000))
                  .catch(() => ''),
              })),
          )
        : [],
      visibleText: page
        ? await page
            .locator('body')
            .innerText()
            .then((text) => text.slice(0, 14000))
            .catch(() => '')
        : '',
    });
    console.error('FAIL ' + name + ': ' + error.message);
    await page
      ?.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
      .catch(() => {});
    throw error;
  }
}
async function captureNarrow(name, controls) {
  const starts = goalStarts().length;
  const turns = ordinaryTurns;
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    // Resizing starts a real sidebar transition; inspect the settled mobile view.
    await page.waitForFunction(
      () => document.querySelector('.sidebar')?.getBoundingClientRect().right <= 1,
    );
    for (const control of controls) {
      if (!(await control.isVisible())) {
        const paneId = await control.evaluate(
          (node) => node.closest('[id^="task-conversation-"],[id^="task-results-"]')?.id,
        );
        assert.ok(paneId, 'a hidden narrow control must belong to a switchable workspace pane');
        await page
          .getByRole('navigation', { name: '工作区视图', exact: true })
          .locator('button[aria-controls="' + paneId + '"]')
          .click();
      }
      await control.scrollIntoViewIfNeeded();
      assert.equal(await control.isVisible(), true);
      const box = await control.boundingBox();
      assert.ok(box && box.width > 0 && box.x >= -1 && box.x + box.width <= 391);
      assert.equal(
        await control.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          );
        }),
        true,
        'a visible action must also be unobstructed',
      );
    }
    const layout = await page.evaluate(() => ({
      viewportWidth: innerWidth,
      documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    }));
    assert.ok(layout.documentWidth <= layout.viewportWidth + 1, JSON.stringify(layout));
    await page.evaluate(() => scrollTo(0, 0));
    const viewportName = name.replace(/\.png$/, '-viewport.png');
    await page.screenshot({ path: join(artifacts, name), fullPage: true, animations: 'disabled' });
    await page.screenshot({
      path: join(artifacts, viewportName),
      fullPage: false,
      animations: 'disabled',
    });
    visuals.push({ name, viewportName, viewport: { width: 390, height: 844 }, ...layout });
    assert.equal(goalStarts().length, starts);
    assert.equal(ordinaryTurns, turns);
  } finally {
    await page.setViewportSize({ width: 1440, height: 813 });
  }
}
async function attachPage(target) {
  target.setDefaultTimeout(20000);
  target.on('pageerror', (error) => pageErrors.push(error.message));
  await target.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      (['http:', 'https:'].includes(url.protocol) && url.origin !== review.origin) ||
      (request.method() === 'POST' && url.pathname === '/api/host-connection/local')
    ) {
      unexpectedRequests.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  target.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.origin === review.origin &&
      request.method() === 'GET' &&
      /\/steer\/[^/]+$/.test(url.pathname)
    )
      requests.push({ method: 'GET', path: url.pathname });
    if (url.origin !== review.origin || !['POST', 'PATCH'].includes(request.method())) return;
    requests.push({ method: request.method(), path: url.pathname, body: request.postDataJSON() });
  });
}
async function storedDraft(suffix, target = page) {
  return target.evaluate((suffix) => {
    const key = Object.keys(localStorage).find(
      (key) => key.startsWith('clinx-product:') && key.endsWith(':' + suffix),
    );
    return key ? JSON.parse(localStorage.getItem(key)) : null;
  }, suffix);
}
async function replyRecords(task, legacy = false, target = page) {
  return target.evaluate(
    ({ task, legacy }) =>
      Object.keys(localStorage)
        .filter((key) =>
          key.includes(
            ':' + (legacy ? 'host-turn-reply-legacy:' : 'host-turn-reply:') + task + ':',
          ),
        )
        .sort()
        .map((key) => ({ key, value: JSON.parse(localStorage.getItem(key)) })),
    { task, legacy },
  );
}
async function failDraftWrites(match, target = page) {
  await target.evaluate((match) => {
    const original = Storage.prototype.setItem;
    window.restoreQuestionDraftWrites = () => {
      Storage.prototype.setItem = original;
      delete window.restoreQuestionDraftWrites;
    };
    Storage.prototype.setItem = function (key, value) {
      if (
        key.startsWith('clinx-product:') &&
        (match.includes ? key.includes(match.includes) : key.endsWith(match.suffix))
      )
        throw new DOMException('Synthetic local draft storage failure', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  }, match);
  return () => target.evaluate(() => window.restoreQuestionDraftWrites?.());
}
async function holdObservation(target, delivery) {
  const pattern = '**/tasks/' + taskId + '/api/deliveries/' + delivery.id;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const captured = [];
  let released = false;
  const delayed = async (route) => {
    const response = await route.fetch();
    captured.push({ ok: response.ok(), value: await response.json() });
    await gate;
    await route.fulfill({ response });
  };
  await target.route(pattern, delayed);
  const finish = async () => {
    if (released) return;
    released = true;
    release();
    await target.waitForLoadState('networkidle');
    await target.unroute(pattern, delayed);
  };
  try {
    await refreshProgress(target);
    await until(() => captured.length > 0);
    for (const response of captured) {
      assert.equal(response.ok, true);
      assert.equal(response.value.id, delivery.id);
      assert.equal(response.value.requestDigest, delivery.requestDigest);
    }
    return finish;
  } catch (error) {
    await finish();
    throw error;
  }
}
async function local(path) {
  const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  const response = await fetch(review.origin + path, {
    headers: { Authorization: 'Bearer ' + token },
  });
  const value = await response.json();
  assert.equal(response.ok, true, JSON.stringify(value));
  return value;
}
const workPath = (id = taskId, query = '') => '/app/work/' + id + query;
const detail = (id = taskId) => local('/api/product/work/' + id);
async function go(path) {
  await page.goto(review.origin + path, { waitUntil: 'networkidle' });
}
async function stateIs(state, id) {
  await page.waitForFunction(
    ({ state, id }) => {
      const panel = document.querySelector('[aria-label="需求进展"]');
      return panel?.dataset.deliveryState === state && (!id || panel.dataset.deliveryId === id);
    },
    { state, id },
  );
}
async function running(count) {
  await until(() => goalStarts().length === count);
  const current = await until(async () => {
    const value = (await detail()).delivery;
    return value?.state === 'running' ? value : null;
  });
  await stateIs('running', current.id);
  assert.equal(current.driver, 'native-goal');
  return current;
}
async function assertNativeHandoff(delivery, instruction) {
  const retained = await readHostGoal(root, taskId, delivery.id);
  const handoff = retained.request.handoff;
  const bytes = await readFile(join(root, handoff.path));
  assert.equal(bytes.length, handoff.bytes);
  assert.equal(sha256(bytes), handoff.digest);
  assert.ok(bytes.toString('utf8').includes(instruction));
  const dispatched = goalStarts().find((call) => call.params.threadId === retained.threadId);
  assert.equal(dispatched.params.objective, retained.request.objective);
}
async function finish(delivery, references = [], prose = '') {
  const prior = native.state.turns[0];
  const declaration = JSON.stringify({
    version: 1,
    kind: 'clinx-goal-results',
    taskId,
    delivery: delivery.id,
    summary: 'The synthetic result is retained for user review.',
    results: [],
    candidates: references,
  });
  const answer = prose
    ? prose + '\n\n```clinx-goal-results\n' + declaration + '\n```'
    : declaration;
  const completed = nativeTurn(prior.id, 'completed', answer);
  completed.items.unshift(...prior.items.filter((item) => item.type === 'userMessage'));
  native.complete([completed]);
  await stateIs('awaiting-review', delivery.id);
  const current = (await detail()).delivery;
  assert.deepEqual(current.continuationBasis, {
    id: delivery.id,
    requestDigest: delivery.requestDigest,
  });
}

async function archiveHashes(directory) {
  const result = {};
  async function visit(relative = '') {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await visit(path);
      else {
        assert.equal(entry.isFile(), true);
        result[path] = sha256(await readFile(join(directory, path)));
      }
    }
  }
  await visit();
  return result;
}

function originalThread(state) {
  return {
    thread: {
      id: state.threadId,
      cwd: state.cwd,
      status: {
        type: state.active ? 'active' : 'idle',
        ...(state.active ? { activeFlags: state.activeFlags } : {}),
      },
      canAcceptDirectInput: true,
    },
    goal: structuredClone(state.goal),
    turns: structuredClone(state.turns),
  };
}
try {
  await put(
    join(root, 'clinx/tasks/change/contract.json'),
    JSON.stringify({
      ...contract(),
      workItems: [
        {
          id: 'first-surface',
          title: 'Entry surface',
          outcome: 'Retain the entry behavior',
          sources: ['main'],
          dependsOn: [],
        },
        {
          id: 'second-surface',
          title: 'Result surface',
          outcome: 'Use the entry result',
          sources: ['main'],
          dependsOn: ['first-surface'],
        },
      ],
    }),
  );
  native = await nativeGoalFixture(
    {
      after: (cleanup) => {
        let closing;
        closeOriginalNative = () => (closing ??= cleanup());
        cleanups.push(closeOriginalNative);
      },
    },
    {
      root,
      beforeCall: async ({ message, state, send, error }) => {
        if (nativeUnavailable) {
          for (const client of native.clients) client.terminate();
          return true;
        }
        if (message.method === 'account/read') {
          send({
            account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'fixture' },
            requiresOpenaiAuth: false,
          });
          return true;
        }
        if (message.method === 'thread/list') {
          send({ data: [], nextCursor: null });
          return true;
        }
        const original = originalThreads.get(message.params?.threadId);
        if (original) {
          if (message.method === 'thread/read') send({ thread: original.thread });
          else if (message.method === 'thread/goal/get') send({ goal: original.goal });
          else if (message.method === 'thread/turns/list')
            send({ data: original.turns, nextCursor: null, backwardsCursor: null });
          else if (message.method === 'thread/resume')
            send({ ...state.nativePolicy, cwd: state.cwd, thread: original.thread });
          else error();
          return true;
        }
        if (message.method === 'thread/start') {
          if (state.created) {
            originalThreads.set(state.threadId, originalThread(state));
            state.threadId = randomUUID();
            state.goal = null;
            state.turns = [];
            state.active = false;
            state.activeFlags = [];
          }
          nativeThreads++;
          state.initialTurns = [
            nativeTurn(
              'goal-turn-' + nativeThreads,
              'inProgress',
              'Investigating the original requirement.',
            ),
          ];
          return false;
        }
        if (message.method === 'thread/resume') {
          send({ ...state.nativePolicy, cwd: state.cwd, thread: originalThread(state).thread });
          return true;
        }
        if (message.method === 'turn/steer') {
          const turn = state.turns.find((item) => item.id === message.params.expectedTurnId);
          assert.equal(message.params.threadId, state.threadId);
          assert.equal(turn?.status, 'inProgress');
          turn.items.push({
            type: 'userMessage',
            id: 'input-' + message.params.clientUserMessageId,
            clientId: message.params.clientUserMessageId,
            content: structuredClone(message.params.input),
          });
          send({ turnId: turn.id });
          return true;
        }
        if (message.method === 'turn/start') {
          ordinaryTurns++;
          const turn = nativeTurn('proposal-turn-' + ordinaryTurns, 'inProgress', proposalAnswer);
          state.turns = [turn];
          state.active = true;
          send({ turn: { id: turn.id, status: 'inProgress' } });
          finishProposalQuestion = () => {
            turn.status = 'completed';
            turn.completedAt = 2;
            state.active = false;
            native.event('item/completed', {
              threadId: state.threadId,
              turnId: turn.id,
              item: turn.items[0],
            });
            native.event('turn/completed', { threadId: state.threadId, turn });
          };
          setTimeout(() => {
            native.request('proposal-question-draft', 'item/tool/requestUserInput', {
              turnId: turn.id,
              itemId: 'proposal-question-fixture',
              questions: [
                { id: 'constraint', question: '这次拆分需要保留哪项约束？', isSecret: false },
              ],
            });
          }, 100);
          return true;
        }
        return false;
      },
    },
  );
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
    allowHostTurns: true,
    allowHostCreate: true,
    allowLocalHostStart: false,
    codexSocket: native.socket,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const browserContext = await browser.newContext({
    viewport: { width: 1440, height: 813 },
    locale: 'zh-CN',
  });
  page = await browserContext.newPage();
  await attachPage(page);
  await page.goto(review.origin + '/app' + new URL(review.url).hash, { waitUntil: 'networkidle' });

  await step(
    'one home action creates the requirement and starts exactly one native Goal',
    async () => {
      const objective = '完善订单筛选，保留用户选择并提供可阅读的交付成果。';
      await page.getByRole('textbox', { name: '你想完成什么', exact: true }).fill(objective);
      await page.getByRole('button', { name: '开始处理', exact: true }).click();
      await page.waitForURL((url) => /^\/app\/work\/[^/]+$/.test(url.pathname));
      taskId = new URL(page.url()).pathname.split('/').at(-1);
      firstDelivery = await running(1);
      assert.equal(requests.filter((request) => request.path === '/api/product/work').length, 1);
      assert.equal(submissions().length, 1);
      assert.equal(native.calls.filter((call) => call.method === 'thread/start').length, 1);
      assert.equal(ordinaryTurns, 0);
      await assertNativeHandoff(firstDelivery, objective);
      const saved = JSON.parse(
        await readFile(join(root, 'clinx/tasks', taskId, 'contract.json'), 'utf8'),
      );
      assert.ok(saved.intake.text.includes(objective));
      assert.equal(await page.getByRole('dialog').count(), 0);
    },
  );

  await step(
    'two automatic delivery observations retain the conversation draft, selection, focus and result pane',
    async () => {
      const input = pane().getByLabel('本次工作要求', { exact: true });
      const originalValue = await input.inputValue();
      const draft = 'Unsent continuation remains owned by this active requirement.';
      const inputNode = await input.elementHandle();
      const resultsPane = page.locator('[data-work-results]');
      const resultNode = await resultsPane.elementHandle();
      const starts = goalStarts().length;
      const writes = submissions().length;
      const turns = ordinaryTurns;
      const observations = [];
      const failures = [];
      const endpoint = '/tasks/' + taskId + '/api/deliveries/' + firstDelivery.id;
      const observed = (response) => {
        if (new URL(response.url()).pathname !== endpoint || response.request().method() !== 'GET')
          return;
        void response
          .json()
          .then((value) => {
            assert.equal(response.ok(), true);
            assert.equal(value.id, firstDelivery.id);
            assert.equal(value.requestDigest, firstDelivery.requestDigest);
            observations.push(value.id);
          })
          .catch((error) => failures.push(error.message));
      };
      await input.fill(draft);
      await input.focus();
      await input.evaluate((node) => node.setSelectionRange(4, 12));
      page.on('response', observed);
      try {
        await until(() => {
          assert.deepEqual(failures, []);
          return observations.length >= 2;
        });
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        assert.equal(
          await input.evaluate(
            (node, original) => node === original && node.isConnected,
            inputNode,
          ),
          true,
        );
        assert.equal(
          await resultsPane.evaluate(
            (node, original) => node === original && node.isConnected,
            resultNode,
          ),
          true,
        );
        assert.equal(await input.inputValue(), draft);
        assert.equal(await input.evaluate((node) => document.activeElement === node), true);
        assert.deepEqual(
          await input.evaluate((node) => [node.selectionStart, node.selectionEnd]),
          [4, 12],
        );
        assert.equal(goalStarts().length, starts);
        assert.equal(submissions().length, writes);
        assert.equal(ordinaryTurns, turns);
        observationChecks.push({
          kind: 'automatic-workspace-poll-retention',
          delivery: firstDelivery.id,
          successfulResponses: observations.length,
          sameInputNode: true,
          sameResultsNode: true,
        });
      } finally {
        page.off('response', observed);
        await input.fill(originalValue);
        await inputNode.dispose();
        await resultNode.dispose();
      }
    },
  );

  await step(
    'refresh and reopening retain the same active Goal without dispatching again',
    async () => {
      const starts = goalStarts().length;
      const writes = submissions().length;
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('running', firstDelivery.id);
      await go('/app');
      await go(workPath(taskId, '?view=work'));
      await stateIs('running', firstDelivery.id);
      assert.equal(goalStarts().length, starts);
      assert.equal(submissions().length, writes);
      assert.equal((await detail()).delivery.id, firstDelivery.id);
      assert.equal(
        await page.getByText('还没有开始执行。可以在下方直接交给 AI。', { exact: true }).count(),
        0,
      );
      assert.equal(
        await page
          .getByText('需求内容暂时不可读，请重新读取后再开始工作。', { exact: true })
          .count(),
        0,
      );
      const visibleProgress = await pane().locator('.work-live').innerText();
      assert.match(visibleProgress, /正在处理/);
      assert.doesNotMatch(visibleProgress, /Goal|原生宿主|回执|核对原工作/);
      assert.equal(await pane().locator('[data-action="refresh-progress"]').isVisible(), false);
      await captureNarrow('02-running-mobile.png', [
        pane().getByLabel('本次工作要求', { exact: true }),
        pane().getByRole('button', { name: '停止处理', exact: true }),
      ]);
    },
  );

  await step(
    'question drafts restore exact answers, keep secrets in memory and send only after an explicit complete reply',
    async () => {
      const requestId = 'goal-question-drafts';
      const turn = native.state.turns[0].id;
      const noteLabel = '需要保留哪些筛选条件？';
      const customLabel = '界面应怎样呈现？';
      const secretLabel = '临时访问口令（仅此问题使用）';
      const secret = 'synthetic-question-secret-only-in-memory';
      const note = () => pane().getByLabel(noteLabel, { exact: true });
      const custom = () => pane().getByLabel(customLabel, { exact: true });
      const secretInput = () => pane().getByLabel(secretLabel, { exact: true });
      const submit = () => pane().getByRole('button', { name: '提交回答', exact: true });
      const replyPosts = () =>
        requests.filter((request) => request.method === 'POST' && request.path.endsWith('/reply'));
      const beforeReplies = replyPosts().length;
      const starts = goalStarts().length;
      const mainInput = pane().getByLabel('本次工作要求', { exact: true });
      const originalInput = await mainInput.inputValue();
      await mainInput.fill('独立的主输入草稿，不与问题答案混写。');
      const mainDraft = await storedDraft('continue:' + taskId + ':input');
      native.request(requestId, 'item/tool/requestUserInput', {
        turnId: turn,
        itemId: 'question-draft-fixture',
        questions: [
          {
            id: 'scope',
            question: '先检查哪种交互？',
            isOther: false,
            isSecret: false,
            options: [{ label: '键盘流程' }, { label: '鼠标流程' }],
          },
          { id: 'note', question: noteLabel, isSecret: false },
          {
            id: 'layout',
            question: customLabel,
            isOther: true,
            isSecret: false,
            options: [{ label: '基础页面' }, { label: '完整页面' }],
          },
          { id: 'secret', question: secretLabel, isSecret: true },
        ],
      });
      await submit().waitFor();
      assert.equal(await submit().isDisabled(), true);
      assert.equal(await pane().getByRole('textbox', { name: '先检查哪种交互？' }).count(), 0);
      await pane().getByRole('radio', { name: '键盘流程', exact: true }).check();
      await note().fill('保留状态和日期筛选。');
      await custom().fill('自定义界面要求。');
      await pane().getByText('已填写 3 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
      assert.equal(await submit().isDisabled(), true);
      await pane().getByRole('radio', { name: '基础页面', exact: true }).check();
      assert.equal(await custom().inputValue(), '');
      await custom().fill('紧凑列表，保留筛选摘要。');
      assert.equal(
        await pane().getByRole('radio', { name: '基础页面', exact: true }).isChecked(),
        false,
      );
      await secretInput().fill(secret);
      assert.equal(await submit().isEnabled(), true);
      assert.equal(
        await page.evaluate(
          (secret) =>
            [localStorage, sessionStorage].some((storage) =>
              Object.keys(storage).some(
                (key) => key.includes(secret) || storage.getItem(key)?.includes(secret),
              ),
            ),
          secret,
        ),
        false,
      );
      const answerNode = await note().elementHandle();
      await note().focus();
      await note().evaluate((node) => node.setSelectionRange(2, 5));
      const endpoint = '/tasks/' + taskId + '/api/deliveries/' + firstDelivery.id;
      let observations = 0;
      const observed = (response) => {
        if (
          new URL(response.url()).pathname === endpoint &&
          response.request().method() === 'GET' &&
          response.ok()
        )
          observations++;
      };
      page.on('response', observed);
      try {
        await until(() => observations >= 2);
        assert.equal(
          await note().evaluate(
            (node, original) => node === original && node.isConnected,
            answerNode,
          ),
          true,
        );
        assert.equal(await note().evaluate((node) => document.activeElement === node), true);
        assert.deepEqual(
          await note().evaluate((node) => [node.selectionStart, node.selectionEnd]),
          [2, 5],
        );
        assert.equal(await secretInput().inputValue(), secret);
      } finally {
        page.off('response', observed);
        await answerNode.dispose();
      }
      await page.reload({ waitUntil: 'networkidle' });
      await pane().getByText('已填写 3 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
      assert.equal(await note().inputValue(), '保留状态和日期筛选。');
      assert.equal(await custom().inputValue(), '紧凑列表，保留筛选摘要。');
      assert.equal(await secretInput().inputValue(), '');
      assert.equal(await submit().isDisabled(), true);

      const otherPage = await browserContext.newPage();
      await attachPage(otherPage);
      try {
        await otherPage.goto(
          review.origin + workPath(taskId, '?view=work') + new URL(review.url).hash,
          { waitUntil: 'networkidle' },
        );
        await otherPage.getByLabel(noteLabel, { exact: true }).fill('另一页面补充的日期范围。');
        await custom().fill('当前页面补充的紧凑列表。');
        assert.deepEqual(await storedDraft('continue:' + taskId + ':input'), mainDraft);
      } finally {
        await otherPage.close();
      }
      await go('/app');
      await go(workPath(taskId, '?view=work'));
      await pane().getByText('已填写 3 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
      assert.equal(await note().inputValue(), '另一页面补充的日期范围。');
      assert.equal(await custom().inputValue(), '当前页面补充的紧凑列表。');
      assert.equal(await secretInput().inputValue(), '');
      const restoreAnswerWrites = await failDraftWrites({ includes: ':question-answer:' });
      try {
        await note().fill('本页暂未保存的补充。');
        await pane()
          .getByText('部分回答未能保存，请保留当前页面；尚未提交。', { exact: true })
          .waitFor();
        assert.equal(await note().inputValue(), '本页暂未保存的补充。');
        assert.equal(
          await pane().getByText('普通回答草稿已自动保存，尚未提交。', { exact: true }).count(),
          0,
        );
      } finally {
        await restoreAnswerWrites();
      }
      await note().fill('最终保留状态和日期范围。');
      await page.reload({ waitUntil: 'networkidle' });
      await pane().getByText('已填写 3 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
      await pane()
        .getByText('敏感回答只保留在当前页面；刷新或离开后需要重新填写。', { exact: true })
        .waitFor();
      assert.equal(await secretInput().inputValue(), '');
      await page.screenshot({
        path: join(artifacts, '02-question-drafts-restored.png'),
        fullPage: true,
        animations: 'disabled',
      });
      visuals.push({
        name: '02-question-drafts-restored.png',
        scope:
          'Isolated native protocol fixture; restored ordinary answers and empty sensitive answer',
      });

      // Change only the observed fixture response. Never submit a mismatched
      // question, request or turn to the backend.
      let changed = 'question';
      const drift = async (route) => {
        const response = await route.fetch();
        const value = await response.json();
        const pending = value.nativeGoal.pending.find(
          (entry) => entry.request === JSON.stringify(requestId),
        );
        assert.ok(pending);
        if (changed === 'question') pending.params.questions[1].question = '问题内容已经变更';
        if (changed === 'turn') pending.turn += '-changed';
        if (changed === 'request') pending.request = JSON.stringify('different-question-request');
        await route.fulfill({ response, json: value });
      };
      await page.route('**' + endpoint, drift);
      try {
        await refreshProgress();
        await pane().getByLabel('问题内容已经变更', { exact: true }).waitFor();
        await pane().getByText('已填写 0 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
        await pane().getByLabel('问题内容已经变更', { exact: true }).fill('仅属于变更问题的草稿。');
        for (const kind of ['turn', 'request']) {
          changed = kind;
          await refreshProgress();
          await note().waitFor();
          await pane().getByText('已填写 0 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
          assert.equal(await note().inputValue(), '');
          assert.equal(await submit().isDisabled(), true);
          await note().fill('仅属于变更上下文 ' + kind + ' 的草稿。');
        }
      } finally {
        await page.unroute('**' + endpoint, drift);
      }
      await refreshProgress();
      await pane().getByText('已填写 3 / 4 项，全部填写后可提交。', { exact: true }).waitFor();
      assert.equal(await note().inputValue(), '最终保留状态和日期范围。');
      assert.equal(await custom().inputValue(), '当前页面补充的紧凑列表。');
      assert.equal(await secretInput().inputValue(), '');
      assert.equal(replyPosts().length, beforeReplies);
      await secretInput().fill(secret);
      const restoreReplyWrites = await failDraftWrites({ suffix: ':continue:' + taskId });
      try {
        await submit().click();
        const failure = pane().locator('.work-guidance').getByRole('alert');
        await failure.waitFor();
        await failure.locator('summary').click();
        await failure
          .getByText('浏览器无法保留这次答复，尚未发送。请保留本页，恢复保存后重新提交。', {
            exact: true,
          })
          .waitFor();
        assert.equal(replyPosts().length, beforeReplies);
        assert.equal(native.calls.filter((call) => call.id === requestId && call.result).length, 0);
        assert.equal(await submit().isEnabled(), true);
        assert.equal(await secretInput().inputValue(), secret);
        assert.equal(await note().inputValue(), '最终保留状态和日期范围。');
        assert.equal(
          await pane().getByRole('button', { name: '查看答复结果', exact: true }).count(),
          0,
        );
      } finally {
        await restoreReplyWrites();
      }
      const expectedAnswers = {
        scope: '键盘流程',
        note: '最终保留状态和日期范围。',
        layout: '当前页面补充的紧凑列表。',
        secret,
      };
      const savedAnswers = () =>
        page.evaluate(() =>
          Object.keys(localStorage)
            .filter((key) => key.includes(':question-answer:'))
            .sort()
            .map((key) => [key, localStorage.getItem(key)]),
        );
      const beforeSendDrafts = await savedAnswers();
      let releaseReply;
      const replyGate = new Promise((resolve) => {
        releaseReply = resolve;
      });
      const delayedReply = async (route) => {
        const response = await route.fetch();
        await replyGate;
        await route.fulfill({ response });
      };
      await page.route('**' + endpoint + '/reply', delayedReply);
      try {
        await submit().click();
        const response = await until(() =>
          native.calls.find((call) => call.id === requestId && call.result),
        );
        assert.equal(await note().isDisabled(), true);
        assert.equal(await custom().isDisabled(), true);
        assert.equal(await secretInput().isDisabled(), true);
        assert.equal(
          await pane().getByRole('radio', { name: '键盘流程', exact: true }).isDisabled(),
          true,
        );
        assert.equal(await submit().isDisabled(), true);
        assert.equal(await note().inputValue(), expectedAnswers.note);
        assert.equal(await custom().inputValue(), expectedAnswers.layout);
        assert.equal(await secretInput().inputValue(), secret);
        assert.deepEqual(await savedAnswers(), beforeSendDrafts);
        assert.deepEqual(replyPosts().at(-1).body.answers, expectedAnswers);
        assert.deepEqual(
          response.result.answers,
          Object.fromEntries(
            Object.entries(expectedAnswers).map(([key, value]) => [key, { answers: [value] }]),
          ),
        );
      } finally {
        releaseReply();
        await page.waitForLoadState('networkidle');
        await page.unroute('**' + endpoint + '/reply', delayedReply);
      }
      native.event('serverRequest/resolved', { threadId: native.state.threadId, requestId });
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('running', firstDelivery.id);
      assert.equal(replyPosts().length, beforeReplies + 1);
      assert.equal(native.calls.filter((call) => call.id === requestId && call.result).length, 1);
      assert.equal(goalStarts().length, starts);
      assert.deepEqual(await storedDraft('continue:' + taskId + ':input'), mainDraft);
      await pane().getByLabel('本次工作要求', { exact: true }).fill(originalInput);
    },
  );

  await step(
    'native limits and model failures explain recovery without replaying or bypassing an unresolved stop',
    async () => {
      const starts = goalStarts().length;
      const writes = submissions().length;
      const turns = ordinaryTurns;
      const nativeMutations = () =>
        nativeCalls().filter((call) =>
          [
            'thread/start',
            'thread/resume',
            'thread/goal/set',
            'turn/start',
            'turn/steer',
            'turn/interrupt',
            'config/value/write',
            'config/batchWrite',
          ].includes(call.method),
        ).length;
      const mutations = nativeMutations();
      const policy = structuredClone(native.state.nativePolicy);
      const goal = structuredClone(native.state.goal);
      const originalTurns = structuredClone(native.state.turns);
      const originalActive = native.state.active;
      const originalBeforeCall = native.state.beforeCall;
      const originalRejectHistory = native.state.rejectHistory;
      const completedTurns = originalTurns.map((turn) => ({
        ...turn,
        status: 'completed',
        completedAt: 2,
      }));
      let retainedTurns = completedTurns;
      const contractBefore = sha256(
        await readFile(join(root, 'clinx/tasks', taskId, 'contract.json')),
      );
      try {
        native.state.active = false;
        native.state.turns = completedTurns;
        for (const limit of [
          {
            status: 'usageLimited',
            title: '服务额度不足',
            reason: '可用额度不足',
            screenshot: '03-usage-limit-mobile.png',
          },
          {
            status: 'budgetLimited',
            title: '本次预算已用尽',
            reason: '预算上限',
            screenshot: '03-budget-limit-mobile.png',
          },
        ]) {
          native.state.goal = { ...goal, status: limit.status, updatedAt: goal.updatedAt + 1 };
          await refreshProgress();
          await stateIs('blocked', firstDelivery.id);
          await pane().getByText(limit.title, { exact: true }).waitFor({ state: 'visible' });
          const current = (await detail()).delivery;
          assert.equal(current.nativeState, limit.status);
          assert.equal(current.requestDigest, firstDelivery.requestDigest);
          assert.equal(current.nativeGoal.threadId, firstDelivery.nativeGoal.threadId);
          assert.equal(
            current.nativeGoal.goalIdentityDigest,
            firstDelivery.nativeGoal.goalIdentityDigest,
          );
          assert.equal(Boolean(current.issue || current.nativeGoal.nativeIssue), false);
          const body = await pane().innerText();
          assert.ok(body.includes(limit.reason));
          assert.ok(body.includes('你的要求和已有成果已保留'));
          assert.equal(await pane().getByText('正在处理', { exact: true }).count(), 0);
          await captureNarrow(limit.screenshot, [
            await progressRefreshButton(),
            page
              .getByRole('navigation', { name: '工作区视图', exact: true })
              .getByRole('button', { name: '成果', exact: true }),
          ]);
          await page.reload({ waitUntil: 'networkidle' });
          await stateIs('blocked', firstDelivery.id);
          await pane().getByText(limit.title, { exact: true }).waitFor({ state: 'visible' });
          const reloaded = (await detail()).delivery;
          assert.equal(reloaded.nativeGoal.threadId, firstDelivery.nativeGoal.threadId);
          assert.equal(
            reloaded.nativeGoal.goalIdentityDigest,
            firstDelivery.nativeGoal.goalIdentityDigest,
          );
          assert.equal(goalStarts().length, starts);
          assert.equal(submissions().length, writes);
          assert.equal(ordinaryTurns, turns);
          assert.equal(nativeMutations(), mutations);
          assert.deepEqual(native.state.nativePolicy, policy);
          assert.equal(
            sha256(await readFile(join(root, 'clinx/tasks', taskId, 'contract.json'))),
            contractBefore,
          );
          observationChecks.push({
            kind: 'native-limit',
            status: limit.status,
            delivery: firstDelivery.id,
            originalGoalRetained: true,
            controlMutations: 0,
          });
        }

        const failureTitle = '上次因服务额度不足中断';
        const privateFailureMessage = 'private-fixture-quota-diagnostic-never-display';
        const failedTurn = {
          ...nativeTurn(
            'goal-turn-' + nativeThreads + '-usage-failed',
            'failed',
            'The original requirement and its work remain available.',
          ),
          error: {
            message: privateFailureMessage,
            codexErrorInfo: 'usageLimitExceeded',
            additionalDetails: null,
            misalignment: null,
          },
        };
        retainedTurns = [failedTurn, ...completedTurns];
        native.state.turns = retainedTurns;
        native.state.goal = { ...goal, status: 'usageLimited', updatedAt: goal.updatedAt + 2 };
        await refreshProgress();
        await pane().getByText('服务额度不足', { exact: true }).waitFor({ state: 'visible' });
        await until(async () => {
          const current = (await detail()).delivery;
          return current.nativeGoal.observedFailure?.turnId === failedTurn.id ? current : null;
        });
        assert.equal(await pane().getByText(failureTitle, { exact: true }).count(), 0);

        // These terminal states come only from the isolated protocol fixture.
        // The product reads them without pausing, resuming or replaying native work.
        for (const threadType of ['systemError', 'notLoaded']) {
          native.state.beforeCall = ({ message, state, send }) => {
            if (message.method !== 'thread/read') return false;
            send({
              thread: { ...originalThread(state).thread, status: { type: threadType } },
            });
            return true;
          };
          native.state.goal = { ...goal, status: 'paused', updatedAt: goal.updatedAt + 3 };
          await refreshProgress();
          const paused = await until(async () => {
            const current = (await detail()).delivery;
            return current.nativeState === 'paused' &&
              current.nativeGoal.observation?.thread.status.type === threadType &&
              current.nativeGoal.observedFailure?.turnId === failedTurn.id
              ? current
              : null;
          });
          await stateIs(paused.state, firstDelivery.id);
          await pane().getByText(failureTitle, { exact: true }).waitFor({ state: 'visible' });
          assert.equal(paused.nativeGoal.observedFailure.code, 'usageLimitExceeded');
          assert.match(paused.nativeGoal.observedFailure.turnDigest, /^[a-f0-9]{64}$/);
          assert.ok(Number.isFinite(Date.parse(paused.nativeGoal.observedFailure.observedAt)));
          assert.equal(paused.requestDigest, firstDelivery.requestDigest);
          assert.equal(paused.nativeGoal.threadId, firstDelivery.nativeGoal.threadId);
          assert.equal(
            paused.nativeGoal.goalIdentityDigest,
            firstDelivery.nativeGoal.goalIdentityDigest,
          );
          const pausedBody = await pane().innerText();
          assert.ok(pausedBody.includes('还没有确认当前额度是否恢复'));
          assert.ok(pausedBody.includes('你的要求和已有成果已保留'));
          assert.equal(pausedBody.includes(privateFailureMessage), false);
          assert.equal(await pane().getByText('正在处理', { exact: true }).count(), 0);
          if (threadType === 'systemError')
            await captureNarrow('03-paused-usage-failure-mobile.png', [
              await progressRefreshButton(),
              page
                .getByRole('navigation', { name: '工作区视图', exact: true })
                .getByRole('button', { name: '成果', exact: true }),
            ]);
          await page.reload({ waitUntil: 'networkidle' });
          await stateIs(paused.state, firstDelivery.id);
          await pane().getByText(failureTitle, { exact: true }).waitFor({ state: 'visible' });
          const reloaded = (await detail()).delivery;
          assert.equal(reloaded.nativeGoal.observedFailure.turnId, failedTurn.id);
          assert.equal(reloaded.nativeState, 'paused');
          assert.equal(nativeMutations(), mutations);
          assert.equal(goalStarts().length, starts);
          assert.equal(submissions().length, writes);
          assert.equal(ordinaryTurns, turns);
          assert.deepEqual(native.state.nativePolicy, policy);
          assert.equal(
            sha256(await readFile(join(root, 'clinx/tasks', taskId, 'contract.json'))),
            contractBefore,
          );
          observationChecks.push({
            kind: 'retained-native-failure',
            code: 'usageLimitExceeded',
            nativeState: 'paused',
            deliveryState: paused.state,
            threadType,
            delivery: firstDelivery.id,
            originalGoalRetained: true,
            controlMutations: 0,
          });
        }

        native.state.rejectHistory = true;
        await refreshProgress();
        const incomplete = await until(async () => {
          const current = (await detail()).delivery;
          return current.nativeGoal.observedFailure === null &&
            (current.nativeGoal.observation?.issue || current.nativeGoal.historyIssue)
            ? current
            : null;
        });
        await stateIs(incomplete.state, firstDelivery.id);
        await page.reload({ waitUntil: 'networkidle' });
        await stateIs(incomplete.state, firstDelivery.id);
        assert.equal(await pane().getByText(failureTitle, { exact: true }).count(), 0);
        assert.equal((await detail()).delivery.nativeGoal.observedFailure, null);
        assert.equal(nativeMutations(), mutations);
        observationChecks.push({
          kind: 'unverified-native-history-clears-failure',
          delivery: firstDelivery.id,
          controlMutations: 0,
        });
        native.state.rejectHistory = originalRejectHistory;
        await refreshProgress();
        await until(async () => {
          const current = (await detail()).delivery;
          return current.nativeGoal.observedFailure?.turnId === failedTurn.id ? current : null;
        });
        await pane().getByText(failureTitle, { exact: true }).waitFor({ state: 'visible' });

        const laterCompleted = nativeTurn(
          'goal-turn-' + nativeThreads + '-after-usage-failure',
          'completed',
          'A later fixture turn completed; the old failure is no longer the latest outcome.',
        );
        retainedTurns = [laterCompleted, ...retainedTurns];
        native.state.turns = retainedTurns;
        await refreshProgress();
        await until(async () => {
          const current = (await detail()).delivery;
          return current.nativeGoal.turns[0]?.turnId === laterCompleted.id &&
            current.nativeGoal.observedFailure === null
            ? current
            : null;
        });
        await page.reload({ waitUntil: 'networkidle' });
        await stateIs((await detail()).delivery.state, firstDelivery.id);
        assert.equal(await pane().getByText(failureTitle, { exact: true }).count(), 0);
        assert.equal((await pane().innerText()).includes('还没有确认当前额度是否恢复'), false);
        assert.equal((await detail()).delivery.nativeGoal.observedFailure, null);
        assert.equal(nativeMutations(), mutations);
        observationChecks.push({
          kind: 'latest-native-completion-clears-failure',
          delivery: firstDelivery.id,
          controlMutations: 0,
        });
        const modelFailureTitle = '上次因所选模型不可用中断';
        const modelFailureMessage =
          "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.";
        const modelFailureTurn = {
          ...nativeTurn('goal-turn-' + nativeThreads + '-model-failed', 'failed'),
          items: [],
          durationMs: 2170,
          error: {
            message: modelFailureMessage,
            codexErrorInfo: 'modelNotFound',
            additionalDetails: null,
            misalignment: null,
          },
        };
        retainedTurns = [modelFailureTurn, ...retainedTurns];
        native.state.turns = retainedTurns;
        native.state.beforeCall = originalBeforeCall;
        native.state.goal = {
          ...goal,
          status: 'blocked',
          updatedAt: native.state.goal.updatedAt + 1,
        };
        await refreshProgress();
        const modelBlocked = await until(async () => {
          const current = (await detail()).delivery;
          return current.state === 'blocked' &&
            current.nativeGoal.observedFailure?.turnId === modelFailureTurn.id
            ? current
            : null;
        });
        await stateIs('blocked', firstDelivery.id);
        await pane().getByText(modelFailureTitle, { exact: true }).waitFor({ state: 'visible' });
        assert.equal(modelBlocked.nativeGoal.observedFailure.code, 'modelNotFound');
        assert.equal(modelBlocked.nativeGoal.nativePolicy.model, policy.model);
        assert.equal(modelBlocked.continuationBasis, null);
        const connectionLink = () =>
          pane().getByRole('link', { name: '查看 Codex 连接', exact: true });
        assert.equal(
          new URL(await connectionLink().getAttribute('href'), review.origin).href,
          new URL('/app/settings/connection', review.origin).href,
        );
        let modelBody = await pane().innerText();
        assert.ok(modelBody.includes('这次使用的模型“' + policy.model + '”'));
        assert.ok(modelBody.includes('在原生 Codex 中选择该账号支持的模型'));
        assert.ok(modelBody.includes('原处理未确认结束或停止时，不会发送新的交付'));
        assert.equal(modelBody.includes(modelFailureMessage), false);
        await captureNarrow('03-model-unavailable-mobile.png', [
          await progressRefreshButton(),
          connectionLink(),
        ]);
        await connectionLink().click();
        await page.getByRole('heading', { name: '开发连接', exact: true }).waitFor();
        await go(workPath(taskId, '?view=work'));
        await stateIs('blocked', firstDelivery.id);
        await pane().getByText(modelFailureTitle, { exact: true }).waitFor();
        const modelInput = pane().getByLabel('本次工作要求', { exact: true });
        const beforeModelInput = await modelInput.inputValue();
        const modelInstruction = '已在原生 Codex 核对模型；确认原处理停止后再继续，不重复发送。';
        try {
          await modelInput.fill(modelInstruction);
          assert.equal(
            await pane().getByRole('button', { name: '继续处理', exact: true }).count(),
            0,
            'a blocked Goal has no continuation basis',
          );
          native.state.beforeCall = ({ message, state, send }) => {
            if (message.method !== 'thread/read') return false;
            send({
              thread: { ...originalThread(state).thread, status: { type: 'systemError' } },
            });
            return true;
          };
          native.state.goal = {
            ...goal,
            status: 'paused',
            updatedAt: native.state.goal.updatedAt + 1,
          };
          await refreshProgress();
          const unresolved = await until(async () => {
            const current = (await detail()).delivery;
            return current.nativeState === 'paused' &&
              current.stopCheck?.state === 'unresolved' &&
              current.nativeGoal.observedFailure?.turnId === modelFailureTurn.id
              ? current
              : null;
          });
          await stateIs('unknown', firstDelivery.id);
          assert.equal(unresolved.continuationBasis, null);
          await pane().getByText(modelFailureTitle, { exact: true }).waitFor();
          await pane().getByRole('button', { name: '继续处理', exact: true }).click();
          await until(
            async () => (await pane().getAttribute('data-delivery-recovery-state')) === 'blocked',
          );
          assert.equal(goalStarts().length, starts);
          assert.equal(submissions().length, writes);
          assert.equal(nativeMutations(), mutations);
          assert.equal(ordinaryTurns, turns);
          assert.equal(await modelInput.inputValue(), modelInstruction);
          await page.reload({ waitUntil: 'networkidle' });
          await stateIs('unknown', firstDelivery.id);
          await pane().getByText(modelFailureTitle, { exact: true }).waitFor();
          const reopened = (await detail()).delivery;
          assert.equal(reopened.requestDigest, firstDelivery.requestDigest);
          assert.equal(reopened.nativeGoal.observedFailure.turnId, modelFailureTurn.id);
          assert.equal(
            reopened.nativeGoal.observedFailure.turnDigest,
            modelBlocked.nativeGoal.observedFailure.turnDigest,
          );
          assert.equal(reopened.stopCheck.state, 'unresolved');
          assert.equal(reopened.continuationBasis, null);
          modelBody = await pane().innerText();
          assert.equal(modelBody.includes(modelFailureMessage), false);
          assert.ok(modelBody.includes('当前无法用于这个账号'));
          assert.equal(await modelInput.inputValue(), modelInstruction);
          assert.deepEqual(native.state.nativePolicy, policy);
          assert.equal(nativeMutations(), mutations);
          observationChecks.push({
            kind: 'model-failure-stays-readable-with-unresolved-stop',
            code: 'modelNotFound',
            delivery: firstDelivery.id,
            turnId: modelFailureTurn.id,
            turnDigest: reopened.nativeGoal.observedFailure.turnDigest,
            originalGoalRetained: true,
            controlMutations: 0,
            explicitContinuationRejected: true,
          });
        } finally {
          await modelInput.fill(beforeModelInput);
        }
      } finally {
        // Terminal turns stay immutable; the fixture continues in a new turn.
        native.state.beforeCall = originalBeforeCall;
        native.state.rejectHistory = originalRejectHistory;
        native.state.goal = { ...goal, updatedAt: native.state.goal.updatedAt + 1 };
        native.state.turns = [
          nativeTurn(
            'goal-turn-' + nativeThreads + '-after-limit',
            'inProgress',
            'The native host continues the same Goal after its limit is resolved.',
          ),
          ...retainedTurns,
        ];
        native.state.active = originalActive;
      }
      await refreshProgress();
      await stateIs('running', firstDelivery.id);
      await pane()
        .getByText('上次因所选模型不可用中断', { exact: true })
        .waitFor({ state: 'hidden' });
      assert.equal(nativeMutations(), mutations);
    },
  );

  await step(
    'an active Goal with an idle or disconnected host never claims advancing work or restarts',
    async () => {
      const starts = goalStarts().length;
      const writes = submissions().length;
      const completedTurns = structuredClone(native.state.turns).map((turn) =>
        turn.status === 'inProgress' ? { ...turn, status: 'completed', completedAt: 2 } : turn,
      );
      const resumedTurns = [
        nativeTurn(
          'goal-turn-' + nativeThreads + '-continued',
          'inProgress',
          'Continuing the same original Goal.',
        ),
        ...completedTurns,
      ];
      try {
        native.state.active = false;
        native.state.turns = completedTurns;
        native.event('turn/completed', {
          threadId: native.state.threadId,
          turn: completedTurns[0],
        });
        const idle = await until(async () => {
          const current = (await detail()).delivery;
          return current.nativeState === 'active' &&
            current.observationConnected === true &&
            current.advancing === false &&
            current.nativeGoal?.observation?.thread.status.type === 'idle'
            ? current
            : null;
        });
        observationChecks.push({
          kind: 'idle',
          state: idle.state,
          nativeState: idle.nativeState,
          connected: idle.observationConnected,
          advancing: idle.advancing,
        });
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForFunction(() => {
          const panel = document.querySelector('[aria-label="需求进展"]');
          return (
            panel?.dataset.deliveryAdvancing === 'false' &&
            panel?.dataset.deliveryConnected === 'true'
          );
        });
        await pane().getByText('进展暂未更新', { exact: true }).waitFor();
        await pane()
          .getByText(/暂时没有新的进展/)
          .waitFor();
        assert.equal(await pane().getByText('正在处理', { exact: true }).count(), 0);
        assert.equal(await page.getByText('正在处理', { exact: true }).count(), 0);

        native.state.turns = structuredClone(resumedTurns);
        native.state.active = true;
        native.event('turn/started', { threadId: native.state.threadId, turn: resumedTurns[0] });
        await until(async () => (await detail()).delivery.advancing === true);
        nativeUnavailable = true;
        for (const client of native.clients) client.terminate();
        const disconnected = await until(async () => {
          const current = (await detail()).delivery;
          return current.observationConnected === false ? current : null;
        });
        assert.equal(disconnected.advancing, false);
        observationChecks.push({
          kind: 'disconnected',
          state: disconnected.state,
          nativeState: disconnected.nativeState,
          connected: disconnected.observationConnected,
          advancing: disconnected.advancing,
        });
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForFunction(() => {
          const panel = document.querySelector('[aria-label="需求进展"]');
          return (
            panel?.dataset.deliveryAdvancing === 'false' &&
            panel?.dataset.deliveryConnected === 'false'
          );
        });
        await pane()
          .getByText(/暂时连不上处理服务/)
          .waitFor();
        assert.equal(await pane().getByText('正在处理', { exact: true }).count(), 0);
        assert.equal(await page.getByText('正在处理', { exact: true }).count(), 0);
        assert.equal(goalStarts().length, starts);
        assert.equal(submissions().length, writes);
      } finally {
        nativeUnavailable = false;
        native.state.active = true;
        native.state.turns = resumedTurns;
      }
      // An explicit read-only observation reconnects the original Goal; GET only reads retained state.
      await refreshProgress();
      const reconnected = await until(async () => {
        const current = (await detail()).delivery;
        return current.advancing === true ? current : null;
      });
      assert.equal(reconnected.id, firstDelivery.id);
      assert.equal(reconnected.requestDigest, firstDelivery.requestDigest);
      observationChecks.push({
        kind: 'explicit-original-observation',
        connected: reconnected.observationConnected,
        advancing: reconnected.advancing,
        originalDelivery: true,
      });
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('running', firstDelivery.id);
      assert.equal(goalStarts().length, starts);
      assert.equal(submissions().length, writes);
    },
  );

  await step(
    'a delayed observation in one real tab cannot overwrite newer input saved in another tab',
    async () => {
      const starts = goalStarts().length;
      observerPage = page;
      await pane().getByLabel('本次工作要求', { exact: true }).fill('先前标签仍未发送的补充。');
      page = await observerPage.context().newPage();
      await attachPage(page);
      await go(workPath(taskId, '?view=work') + new URL(review.url).hash);
      await stateIs('running', firstDelivery.id);
      const releaseObservation = await holdObservation(observerPage, firstDelivery);
      try {
        const newer = '另一个标签保存的新要求：保留筛选条件。';
        await pane().getByLabel('本次工作要求', { exact: true }).fill(newer);
        const input = await storedDraft('continue:' + taskId + ':input');
        assert.equal(input.text, newer);
        assert.ok(input.id);
        await releaseObservation();
        assert.deepEqual(await storedDraft('continue:' + taskId + ':input'), input);
        page.once('dialog', (dialog) => dialog.accept());
        await page.reload({ waitUntil: 'networkidle' });
        await stateIs('running', firstDelivery.id);
        assert.equal(await pane().getByLabel('本次工作要求', { exact: true }).inputValue(), newer);
        assert.equal(goalStarts().length, starts);
        observationChecks.push({ kind: 'cross-tab-input', retained: true, inputId: input.id });
      } finally {
        await releaseObservation();
      }
    },
  );

  await step(
    'a late cross-tab observation and steering receipt preserve unknown submission identity and newer input without resending',
    async () => {
      const instruction = '补充：筛选结果为空时保留筛选条件，并明确显示空状态。';
      const endpoint = '/tasks/' + taskId + '/api/deliveries/' + firstDelivery.id + '/steer';
      const receiptPattern = '**' + endpoint + '/*';
      const starts = goalStarts().length;
      const turnId = native.state.turns[0].id;
      const dropped = async (route) => {
        const response = await route.fetch();
        assert.equal(response.ok(), true, await response.text());
        await route.abort('failed');
      };
      const unavailable = (route) => route.abort('failed');
      await page.route('**' + endpoint, dropped);
      await page.route(receiptPattern, unavailable);
      await observerPage.route(receiptPattern, unavailable);
      const releaseObservation = await holdObservation(observerPage, firstDelivery);
      const newerInstruction = '稍后补充的新要求：空状态文案也需要保留，尚未发送。';
      try {
        await pane().getByLabel('本次工作要求', { exact: true }).fill(instruction);
        const submittedInput = await storedDraft('continue:' + taskId + ':input');
        await pane().getByRole('button', { name: '发送补充', exact: true }).click();
        await pane().locator('[data-steer-state="unknown"]').waitFor();
        const sent = requests.filter(
          (request) => request.method === 'POST' && request.path === endpoint,
        );
        assert.equal(sent.length, 1);
        const input = sent[0].body;
        assert.equal(input.expectedTurnId, turnId);
        assert.equal(input.requestDigest, firstDelivery.requestDigest);
        const nativeInputs = native.calls.filter((call) => call.method === 'turn/steer');
        assert.equal(nativeInputs.length, 1);
        assert.equal(nativeInputs[0].params.expectedTurnId, turnId);
        assert.equal(nativeInputs[0].params.clientUserMessageId, input.submissionId);
        assert.deepEqual(nativeInputs[0].params.input, [{ type: 'text', text: instruction }]);
        const steeringKey = 'continue:' + taskId + ':steering';
        const receiptKey = steeringKey + ':' + firstDelivery.id + ':' + input.submissionId;
        const retained = await storedDraft(receiptKey);
        assert.equal(retained.state, 'unknown');
        assert.equal(retained.input.text, instruction);
        assert.equal(retained.inputId, submittedInput.id);
        assert.deepEqual(await storedDraft(steeringKey), {
          deliveryId: firstDelivery.id,
          submissionId: input.submissionId,
        });
        await releaseObservation();
        assert.deepEqual(await storedDraft(receiptKey), retained);
        assert.deepEqual(await storedDraft('continue:' + taskId + ':input'), submittedInput);
        await pane().getByLabel('本次工作要求', { exact: true }).fill(newerInstruction);
        const newerInput = await storedDraft('continue:' + taskId + ':input');
        assert.notEqual(newerInput.id, submittedInput.id);
        page.once('dialog', (dialog) => dialog.accept());
        await page.reload({ waitUntil: 'networkidle' });
        await stateIs('running', firstDelivery.id);
        await pane().locator('[data-steer-state="unknown"]').waitFor();
        assert.equal(native.calls.filter((call) => call.method === 'turn/steer').length, 1);
        assert.equal(
          await pane().getByLabel('本次工作要求', { exact: true }).inputValue(),
          newerInstruction,
        );
        assert.deepEqual(await storedDraft(receiptKey), retained);
        await page.unroute(receiptPattern, unavailable);
        await pane().getByRole('button', { name: '核对原补充', exact: true }).click();
        await pane().locator('[data-steer-state="sent"], [data-steer-state="observed"]').waitFor();
        assert.equal(await pane().getByRole('alert').count(), 0);
        assert.equal(
          await pane().getByText('操作尚未完成，输入已保留。', { exact: true }).count(),
          0,
        );
        assert.equal(
          await pane().getByLabel('本次工作要求', { exact: true }).inputValue(),
          newerInstruction,
        );
        assert.deepEqual(await storedDraft('continue:' + taskId + ':input'), newerInput);
        observationChecks.push({
          kind: 'cross-tab-steering',
          submissionId: input.submissionId,
          retained: true,
          newerInputId: newerInput.id,
        });
        assert.ok(
          requests.some(
            (request) =>
              request.method === 'GET' && request.path === endpoint + '/' + input.submissionId,
          ),
        );
        assert.equal(native.calls.filter((call) => call.method === 'turn/steer').length, 1);
        assert.equal(
          requests.filter((request) => request.method === 'POST' && request.path === endpoint)
            .length,
          1,
        );
        assert.equal(goalStarts().length, starts);
        assert.equal(ordinaryTurns, 0);
      } finally {
        await releaseObservation();
        await page.unroute('**' + endpoint, dropped);
        await page.unroute(receiptPattern, unavailable);
        await observerPage.unroute(receiptPattern, unavailable);
        await observerPage.close();
        observerPage = undefined;
      }
    },
  );

  await step(
    'a native result keeps its exact candidate and completes for review without claiming acceptance',
    async () => {
      const document = '# Order filtering\n\nThe selected filter is retained for review.\n';
      await put(join(root, '.clinx/inbox/goal-result.md'), document);
      await put(
        join(root, '.clinx/inbox/goal-build.json'),
        '{"build":"isolated-protocol-fixture"}',
      );
      const producer = await until(async () => {
        try {
          return (
            await candidateGoalProducer(root, taskId, firstDelivery.id, native.state.turns[0].id)
          ).producer;
        } catch {
          await detail();
          return null;
        }
      });
      candidate = await saveCandidate(root, taskId, {
        version: 1,
        id: randomUUID(),
        title: '订单筛选交付成果',
        producer,
        components: [
          {
            id: 'document',
            title: 'Order filtering result',
            build: {
              identity: 'protocol-fixture-build',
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
          {
            id: 'build',
            path: '.clinx/inbox/goal-build.json',
            description: 'Synthetic build declaration',
          },
          {
            id: 'document',
            path: '.clinx/inbox/goal-result.md',
            description: 'Original review document',
          },
        ],
        limitations: ['Synthetic protocol host; no model or business acceptance is claimed.'],
      });
      await finish(
        firstDelivery,
        [{ id: candidate.id, digest: candidate.digest }],
        '交付文档已经保留，请继续核对筛选体验。',
      );
      assert.equal((await detail()).delivery.nativeState, 'complete');
      assert.equal(goalStarts().length, 1);
      await page.waitForFunction(
        ({ id, digest }) => {
          const reader = document.querySelector('[aria-label="当前成果阅读区"]');
          return reader?.dataset.candidateId === id && reader?.dataset.candidateDigest === digest;
        },
        { id: candidate.id, digest: candidate.digest },
      );
      const resultHost = page.locator('[aria-label="当前成果阅读区"]');
      await resultHost.locator('.result-reader').waitFor({ state: 'visible' });
      assert.equal(await resultHost.getAttribute('data-candidate-id'), candidate.id);
      assert.equal(await resultHost.getAttribute('data-candidate-digest'), candidate.digest);
      const latestReply = page.locator('.work-latest-reply');
      await latestReply.locator('.work-readable-reply').waitFor({ state: 'visible' });
      assert.match(await latestReply.innerText(), /交付文档已经保留，请继续核对筛选体验。/);
      assert.match(
        await latestReply.innerText(),
        /The synthetic result is retained for user review\./,
      );
      assert.equal((await latestReply.innerText()).includes('clinx-goal-results'), false);
      const originalReply = latestReply.locator('.work-original-reply');
      assert.equal(await originalReply.getAttribute('open'), null);
      await originalReply.locator('summary').click();
      assert.ok((await originalReply.innerText()).includes(firstDelivery.id));
      await originalReply.locator('summary').click();
      // An unrelated declaration cannot hide the original reply just because
      // its JSON looks like a result envelope.
      const resultsRoute = /\/api\/results\?delivery=/;
      const mismatchedDeclaration = async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        if (body.nativeGoal?.delivery === firstDelivery.id) {
          assert.ok(body.nativeGoal.selectedResults?.length);
          body.nativeGoal.selectedResults[0].origin.messageId = 'different-message';
        }
        await route.fulfill({ response, json: body });
      };
      await page.route(resultsRoute, mismatchedDeclaration);
      try {
        await page.reload();
        await page.waitForFunction(() =>
          document.querySelector('.work-latest-reply')?.innerText.includes('clinx-goal-results'),
        );
        assert.equal(await page.locator('.work-latest-reply .work-readable-reply').count(), 0);
      } finally {
        await page.unroute(resultsRoute, mismatchedDeclaration);
      }
      for (const field of ['taskId', 'requestDigest', 'nativeRequestDigest']) {
        const mismatchedArchive = async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          if (body.nativeGoal?.delivery === firstDelivery.id)
            body.nativeGoal[field] = 'different-archive-binding';
          await route.fulfill({ response, json: body });
        };
        await page.route(resultsRoute, mismatchedArchive);
        try {
          await page.reload();
          await pane()
            .getByText('暂时无法显示最新回复，已有内容已保留。', { exact: true })
            .waitFor({ state: 'visible' });
          assert.equal(await page.locator('.work-latest-reply').count(), 0);
          const details = pane().locator('.work-output .work-technical-details');
          assert.equal(await details.getAttribute('open'), null);
          await details.locator('summary').click();
          await details.getByText('归档输出与本次交付不一致。', { exact: true }).waitFor();
        } finally {
          await page.unroute(resultsRoute, mismatchedArchive);
        }
      }
      await page.reload();
      await page.locator('.work-latest-reply .work-readable-reply').waitFor({ state: 'visible' });
      assert.equal(goalStarts().length, 1);
      assert.equal(ordinaryTurns, 0);
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: join(artifacts, '01-reviewable-result.png'), fullPage: true });
      await page.screenshot({
        path: join(artifacts, '01-reviewable-result-viewport.png'),
        fullPage: false,
      });
    },
  );

  await step(
    'new instructions after completion create a new Goal with the exact previous delivery basis',
    async () => {
      const instruction = '继续核对筛选为空时的页面状态，保留已完成的交付成果。';
      await pane().getByLabel('本次工作要求', { exact: true }).fill(instruction);
      await pane().getByRole('button', { name: '继续处理', exact: true }).click();
      secondDelivery = await running(2);
      assert.notEqual(secondDelivery.id, firstDelivery.id);
      const prepared = requests
        .filter((request) => request.path.endsWith('/continue/preview'))
        .at(-1).body;
      assert.deepEqual(prepared.previousDelivery, {
        id: firstDelivery.id,
        requestDigest: firstDelivery.requestDigest,
      });
      await assertNativeHandoff(secondDelivery, instruction);
      assert.notEqual(goalStarts()[1].params.threadId, goalStarts()[0].params.threadId);
      assert.equal(originalThreads.get(goalStarts()[0].params.threadId).goal.status, 'complete');
      assert.equal(ordinaryTurns, 0);
    },
  );

  await step(
    'a blocked Goal stays blocked across refresh until the user stops the exact original work',
    async () => {
      native.state.goal = {
        ...native.state.goal,
        status: 'blocked',
        updatedAt: native.state.goal.updatedAt + 1,
      };
      native.event('thread/goal/updated', {
        threadId: native.state.threadId,
        goal: native.state.goal,
      });
      await stateIs('blocked', secondDelivery.id);
      assert.equal((await detail()).delivery.continuationBasis, null);
      const starts = goalStarts().length;
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('blocked', secondDelivery.id);
      assert.equal(goalStarts().length, starts);
      const originalTurn = native.state.turns[0].id;
      await pane().getByRole('button', { name: '停止处理', exact: true }).click();
      await stateIs('stopped', secondDelivery.id);
      assert.equal(goalStarts().length, starts);
      const pauses = native.calls.filter(
        (call) => call.method === 'thread/goal/set' && call.params.status === 'paused',
      );
      const interrupts = native.calls.filter((call) => call.method === 'turn/interrupt');
      assert.equal(pauses.length, 1);
      assert.equal(pauses[0].params.threadId, goalStarts()[1].params.threadId);
      assert.equal(interrupts.length, 1);
      assert.equal(interrupts[0].params.turnId, originalTurn);
      const current = (await detail()).delivery;
      assert.deepEqual(current.continuationBasis, {
        id: secondDelivery.id,
        requestDigest: secondDelivery.requestDigest,
      });
    },
  );

  await step(
    'sending feedback continues the selected candidate original Goal even after a later delivery',
    async () => {
      await go(workPath(taskId, '?view=results&candidate=' + candidate.id));
      const resultHost = page.locator('[aria-label="当前成果阅读区"]');
      const reader = resultHost.locator('.result-reader');
      await reader.waitFor({ state: 'visible' });
      const retainedReader = await reader.elementHandle();
      const selectedResult = Object.fromEntries(
        ['candidate', 'candidateDigest', 'artifact', 'component'].map((key) => [
          key,
          new URL(page.url()).searchParams.get(key),
        ]),
      );
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      const editor = page.locator('.result-feedback-editor');
      const actual = '筛选值返回页面后丢失，请保留这版成果中的用户选择。';
      await editor.getByLabel('实际情况', { exact: true }).fill(actual);
      await captureNarrow('03-feedback-mobile.png', [
        editor.getByLabel('实际情况', { exact: true }),
        editor.getByRole('button', { name: '发送并继续修改', exact: true }),
      ]);
      const response = page.waitForResponse(
        (value) =>
          new URL(value.url()).pathname === '/api/product/work/' + taskId + '/feedback' &&
          value.request().method() === 'POST',
      );
      await editor.getByRole('button', { name: '发送并继续修改', exact: true }).click();
      const saved = await response;
      assert.equal(saved.ok(), true, await saved.text());
      feedbackDelivery = await running(3);
      assert.equal(
        await reader.evaluate(
          (node, original) => node === original && node.isConnected,
          retainedReader,
        ),
        true,
        'feedback continuation must update conversation without remounting the selected result',
      );
      assert.equal(await resultHost.getAttribute('data-candidate-id'), candidate.id);
      assert.equal(await resultHost.getAttribute('data-candidate-digest'), candidate.digest);
      assert.deepEqual(
        Object.fromEntries(
          ['candidate', 'candidateDigest', 'artifact', 'component'].map((key) => [
            key,
            new URL(page.url()).searchParams.get(key),
          ]),
        ),
        selectedResult,
      );
      await retainedReader.dispose();
      const current = await detail();
      const original = (await saved.json()).feedback;
      feedback = current.feedback.records.find((item) => item.id === original.id);
      assert.ok(feedback?.id);
      assert.ok(Number.isSafeInteger(feedback.selection.sequence));
      assert.equal(original.report.resultContext.origin.id, candidate.id);
      assert.equal(original.report.resultContext.origin.digest, candidate.digest);
      const submitted = submissions().at(-1).body;
      assert.equal(submitted.selection.feedbackContinuation.delivery, firstDelivery.id);
      assert.equal(submitted.selection.feedbackContinuation.feedback, feedback.id);
      assert.deepEqual(submitted.selection.feedbackContinuation.selection, feedback.selection);
      assert.equal(
        submitted.selection.feedbackContinuation.originalTurn.turnId,
        candidate.manifest.input.producer.turnId,
      );
      assert.notEqual(feedbackDelivery.id, firstDelivery.id);
      assert.notEqual(feedbackDelivery.id, secondDelivery.id);
      await assertNativeHandoff(feedbackDelivery, actual);
      assert.equal(ordinaryTurns, 0);
      const posts = requests.filter(
        (request) => request.path === '/api/product/work/' + taskId + '/feedback',
      ).length;
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('running', feedbackDelivery.id);
      assert.equal(goalStarts().length, 3);
      assert.equal(
        requests.filter((request) => request.path === '/api/product/work/' + taskId + '/feedback')
          .length,
        posts,
      );
    },
  );

  await step(
    'a newly retained result offers an explicit switch while preserving the selected reader and its unsent feedback',
    async () => {
      await go(workPath(taskId, '?view=results&candidate=' + candidate.id));
      const host = page.locator('[aria-label="当前成果阅读区"]');
      const reader = host.locator('.result-reader');
      await reader.waitFor({ state: 'visible' });
      assert.equal(await host.getAttribute('data-candidate-id'), candidate.id);
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      const input = page.locator('.result-feedback-editor').getByLabel('实际情况', { exact: true });
      const draft = 'This unsent correction belongs only to the originally selected result.';
      await input.fill(draft);
      const readerNode = await reader.elementHandle();
      const inputNode = await input.elementHandle();
      const selection = Object.fromEntries(
        ['candidate', 'candidateDigest', 'artifact', 'component'].map((key) => [
          key,
          new URL(page.url()).searchParams.get(key),
        ]),
      );
      const starts = goalStarts().length;
      const posts = requests.filter(
        (request) => request.path === '/api/product/work/' + taskId + '/feedback',
      ).length;
      // New registrations must not reuse the original delivery's outdated task binding.
      await assert.rejects(
        () =>
          saveCandidate(root, taskId, {
            ...candidate.manifest.input,
            id: randomUUID(),
            title: 'Rejected stale-producer synthetic result',
          }),
        /Native candidate producer task or source binding changed/,
      );
      const currentTurn = native.state.turns[0].id;
      const currentProducer = await candidateGoalProducer(
        root,
        taskId,
        feedbackDelivery.id,
        currentTurn,
      );
      assert.equal(currentProducer.executed, false);
      assert.equal(currentProducer.taskId, taskId);
      assert.equal(currentProducer.producer.id, feedbackDelivery.id);
      assert.equal(currentProducer.producer.turnId, currentTurn);
      const newer = await saveCandidate(root, taskId, {
        ...candidate.manifest.input,
        id: randomUUID(),
        title: 'Later retained synthetic result',
        producer: currentProducer.producer,
      });
      assert.ok(Date.parse(newer.manifest.createdAt) > Date.parse(candidate.manifest.createdAt));
      // The existing real terminal transition triggers the normal detail refresh.
      // An unchanged running observation is not claimed to poll the candidate index.
      await finish(feedbackDelivery);
      await page.getByRole('button', { name: '查看新成果', exact: true }).waitFor();
      assert.equal(
        await reader.evaluate(
          (node, original) => node === original && node.isConnected,
          readerNode,
        ),
        true,
      );
      assert.equal(
        await input.evaluate((node, original) => node === original && node.isConnected, inputNode),
        true,
      );
      assert.equal(await input.inputValue(), draft);
      assert.deepEqual(
        Object.fromEntries(
          ['candidate', 'candidateDigest', 'artifact', 'component'].map((key) => [
            key,
            new URL(page.url()).searchParams.get(key),
          ]),
        ),
        selection,
      );
      assert.equal(await host.getAttribute('data-candidate-id'), candidate.id);
      assert.equal(await host.getAttribute('data-candidate-digest'), candidate.digest);
      await page.getByRole('button', { name: '查看新成果', exact: true }).click();
      await page.waitForFunction(
        ({ id, digest }) => {
          const node = document.querySelector('[aria-label="当前成果阅读区"]');
          return node?.dataset.candidateId === id && node?.dataset.candidateDigest === digest;
        },
        { id: newer.id, digest: newer.digest },
      );
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      assert.equal(
        await page
          .locator('.result-feedback-editor')
          .getByLabel('实际情况', { exact: true })
          .inputValue(),
        '',
        'a draft for the previous result must not become feedback for the new result',
      );
      await page.getByLabel('成果版本', { exact: true }).selectOption(candidate.id);
      await page.waitForFunction(
        (id) => document.querySelector('[aria-label="当前成果阅读区"]')?.dataset.candidateId === id,
        candidate.id,
      );
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      assert.equal(
        await page
          .locator('.result-feedback-editor')
          .getByLabel('实际情况', { exact: true })
          .inputValue(),
        draft,
      );
      assert.equal(goalStarts().length, starts);
      assert.equal(
        requests.filter((request) => request.path === '/api/product/work/' + taskId + '/feedback')
          .length,
        posts,
      );
      await readerNode.dispose();
      await inputNode.dispose();
    },
  );

  await step('a mismatched feedback preparation never dispatches a replacement Goal', async () => {
    const endpoint = '**/api/product/work/' + taskId + '/continue/preview';
    let prepared = false;
    const handler = async (route) => {
      const response = await route.fetch();
      const value = await response.json();
      assert.equal(value.state, 'ready', JSON.stringify(value));
      assert.equal(value.driver, 'native-goal');
      assert.equal(value.feedbackContext.feedbackId, feedback.id);
      value.feedbackContext.selection.digest = '0'.repeat(64);
      prepared = true;
      await route.fulfill({ response, json: value });
    };
    await page.route(endpoint, handler);
    try {
      await go(
        workPath(
          taskId,
          '?view=work&' +
            new URLSearchParams({
              feedback: feedback.id,
              sequence: String(feedback.selection.sequence),
              digest: feedback.selection.digest,
            }),
        ),
      );
      await pane()
        .getByLabel('本次工作要求', { exact: true })
        .fill('修复原始筛选反馈，不更换反馈来源。');
      const starts = goalStarts().length;
      const writes = submissions().length;
      await pane().getByRole('button', { name: '继续处理', exact: true }).click();
      await until(() => prepared);
      await pane().getByRole('alert').waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal(goalStarts().length, starts);
      assert.equal(submissions().length, writes);
    } finally {
      await page.unroute(endpoint, handler);
    }
  });

  await step(
    'a completed proposal turn never marks a work item handed off or releases its dependency',
    async () => {
      const before = await local('/api/product/work/change/work-items');
      assert.equal(
        before.items.find((item) => item.item.id === 'second-surface').readiness.state,
        'waiting',
      );
      const originalContract = await readFile(
        join(root, 'clinx/tasks/change/contract.json'),
        'utf8',
      );
      const starts = goalStarts().length;
      const writes = requests.filter((request) => request.path.endsWith('/progress')).length;
      await go(workPath('change', '?view=work&purpose=work-items'));
      await pane()
        .getByLabel('本次工作要求', { exact: true })
        .fill('只提出这项工作的实施计划，不宣告完成或交接。');
      await pane().getByRole('button', { name: '整理计划', exact: true }).click();
      const answer = pane().getByLabel('这次拆分需要保留哪项约束？', { exact: true });
      const answerSubmit = pane().getByRole('button', { name: '提交回答', exact: true });
      await answer.waitFor();
      assert.equal(await answerSubmit.isDisabled(), true);
      await answer.fill('保留工作项依赖，完成提议不代表实施完成。');
      const repliesBefore = requests.filter((request) => request.path.endsWith('/reply')).length;
      const restoreReplyWrites = await failDraftWrites({ includes: ':host-turn-reply:change:' });
      try {
        await answerSubmit.click();
        const failure = pane().locator('.work-guidance').getByRole('alert');
        await failure.waitFor();
        await failure.locator('summary').click();
        await failure
          .getByText('浏览器无法保留这次答复，尚未发送。请保留本页，恢复保存后重新提交。', {
            exact: true,
          })
          .waitFor();
        assert.equal(
          requests.filter((request) => request.path.endsWith('/reply')).length,
          repliesBefore,
        );
        assert.equal(await answerSubmit.isEnabled(), true);
        assert.equal(await answer.inputValue(), '保留工作项依赖，完成提议不代表实施完成。');
        assert.equal(
          await pane().getByRole('button', { name: '查看答复结果', exact: true }).count(),
          0,
        );
      } finally {
        await restoreReplyWrites();
      }
      await answerSubmit.click();
      await until(() =>
        native.calls.some(
          (call) =>
            call.id === 'proposal-question-draft' &&
            call.result?.answers?.constraint?.answers?.[0] ===
              '保留工作项依赖，完成提议不代表实施完成。',
        ),
      );
      assert.equal(
        requests.filter((request) => request.path.endsWith('/reply')).length,
        repliesBefore + 1,
      );
      assert.equal(
        native.calls.filter((call) => call.id === 'proposal-question-draft' && call.result).length,
        1,
      );
      finishProposalQuestion();
      await pane().getByText(proposalAnswer, { exact: true }).waitFor();
      await go(workPath('change', '?view=work&item=first-surface'));
      await pane().getByText(proposalAnswer, { exact: true }).waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal(ordinaryTurns, 1);
      assert.equal(goalStarts().length, starts);
      assert.equal(requests.filter((request) => request.path.endsWith('/progress')).length, writes);
      const after = await local('/api/product/work/change/work-items');
      assert.equal(
        after.items.find((item) => item.item.id === 'second-surface').readiness.state,
        'waiting',
      );
      assert.equal(
        await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'),
        originalContract,
      );
    },
  );

  await step(
    'legacy ordinary reply markers remain observational with their original or unknown operation',
    async () => {
      const oldReplies = requests.filter((request) => request.path.endsWith('/reply')).length;
      await go(workPath('change', '?view=work&purpose=work-items'));
      await pane()
        .getByLabel('本次工作要求', { exact: true })
        .fill('核对原有答复记录，不重复发送。');
      await pane().getByRole('button', { name: '整理计划', exact: true }).click();
      await pane().getByLabel('这次拆分需要保留哪项约束？', { exact: true }).waitFor();
      const control = await storedDraft('continue:change:work-items');
      const operation = control.lastOperation;
      assert.ok(operation);
      native.request('legacy-unbound-question', 'item/tool/requestUserInput', {
        turnId: native.state.turns[0].id,
        itemId: 'legacy-unbound-fixture',
        questions: [{ id: 'legacy', question: '需核对旧答复的附加问题', isSecret: false }],
      });
      await pane().getByLabel('需核对旧答复的附加问题', { exact: true }).waitFor();
      // Original-format storage represents an already reserved reply. One
      // record has a known operation, the other deliberately has no such proof.
      await page.evaluate(() => {
        const scopedKey = Object.keys(localStorage).find((key) =>
          key.endsWith(':continue:change:work-items'),
        );
        const unboundKey = Object.keys(localStorage).find((key) =>
          key.endsWith(':continue:change'),
        );
        if (!scopedKey || !unboundKey) throw new Error('Missing original ordinary control drafts');
        const scoped = JSON.parse(localStorage.getItem(scopedKey));
        scoped.replies = { ...scoped.replies, [JSON.stringify('proposal-question-draft')]: true };
        localStorage.setItem(scopedKey, JSON.stringify(scoped));
        const unbound = JSON.parse(localStorage.getItem(unboundKey));
        delete unbound.lastOperation;
        unbound.replies = { ...unbound.replies, [JSON.stringify('legacy-unbound-question')]: true };
        localStorage.setItem(unboundKey, JSON.stringify(unbound));
      });
      await page.reload({ waitUntil: 'networkidle' });
      const submissions = pane().getByRole('button', { name: '提交回答', exact: true });
      await until(async () => (await submissions.count()) === 2);
      for (const button of await submissions.all()) assert.equal(await button.isDisabled(), true);
      await pane().getByRole('button', { name: '查看答复结果', exact: true }).first().click();
      assert.equal(
        requests.filter((request) => request.path.endsWith('/reply')).length,
        oldReplies,
      );
      const preserved = await replyRecords('change', true);
      assert.ok(
        preserved.some(
          ({ value }) =>
            value.operation === operation &&
            value.request === JSON.stringify('proposal-question-draft'),
        ),
      );
      assert.ok(
        preserved.some(
          ({ value }) =>
            value.operation === null && value.request === JSON.stringify('legacy-unbound-question'),
        ),
      );
      await page.reload({ waitUntil: 'networkidle' });
      await until(async () => (await submissions.count()) === 2);
      for (const button of await submissions.all()) assert.equal(await button.isDisabled(), true);
      assert.deepEqual(await replyRecords('change', true), preserved);
      assert.equal(
        requests.filter((request) => request.path.endsWith('/reply')).length,
        oldReplies,
      );
      finishProposalQuestion();
      await until(
        async () =>
          (await local('/tasks/change/api/host-turns/' + operation)).state === 'completed',
      );
      await refreshProgress();
      await until(
        async () =>
          !(await storedDraft('continue:change:work-items')).replies?.[
            JSON.stringify('proposal-question-draft')
          ],
      );
      assert.deepEqual(await replyRecords('change', true), preserved);
    },
  );

  await step(
    'ordinary reply reservations isolate reused RPC keys and survive two tabs, stale control writes and a lost response',
    async () => {
      const previousOperation = (await storedDraft('continue:change:work-items')).lastOperation;
      const answerText = '这一轮的新答复必须只提交一次。';
      const label = '这次拆分需要保留哪项约束？';
      const submit = (target) =>
        target
          .locator('[aria-label="需求进展"]')
          .getByRole('button', { name: '提交回答', exact: true });
      await go(workPath('change', '?view=work&purpose=work-items'));
      await pane()
        .getByLabel('本次工作要求', { exact: true })
        .fill('新的独立拆分操作，复用协议请求编号。');
      await pane().getByRole('button', { name: '整理计划', exact: true }).click();
      await pane().getByLabel(label, { exact: true }).fill(answerText);
      assert.equal(await submit(page).isEnabled(), true);
      const operation = (await storedDraft('continue:change:work-items')).lastOperation;
      assert.notEqual(operation, previousOperation);
      const endpoint = '/tasks/change/api/host-turns/' + operation;
      const pendingView = await local(endpoint);
      assert.equal(pendingView.pending[0].key, JSON.stringify('proposal-question-draft'));
      const replyEndpoint = endpoint + '/reply';
      const posted = () => requests.filter((request) => request.path === replyEndpoint);
      const samePending = async (route) => route.fulfill({ status: 200, json: pendingView });
      let releaseReply;
      const gate = new Promise((resolve) => {
        releaseReply = resolve;
      });
      const responses = [];
      const loseReply = async (route) => {
        const response = await route.fetch();
        responses.push({
          page: route.request().frame().page(),
          status: response.status(),
          body: route.request().postDataJSON(),
        });
        await gate;
        await route.abort('connectionreset');
      };
      const secondPage = await browserContext.newPage();
      await attachPage(secondPage);
      await page.route('**' + endpoint, samePending);
      await page.route('**' + replyEndpoint, loseReply);
      await secondPage.route('**' + endpoint, samePending);
      await secondPage.route('**' + replyEndpoint, loseReply);
      try {
        await secondPage.goto(
          review.origin +
            workPath('change', '?view=work&purpose=work-items') +
            new URL(review.url).hash,
          { waitUntil: 'networkidle' },
        );
        await until(
          async () =>
            (await secondPage.getByLabel(label, { exact: true }).inputValue()) === answerText,
        );
        for (const target of [page, secondPage])
          await target.evaluate(() => {
            const original = Storage.prototype.setItem;
            window.replyControlWrites = [];
            window.restoreReplyControlWrites = () => {
              Storage.prototype.setItem = original;
            };
            Storage.prototype.setItem = function (key, value) {
              if (key.endsWith(':continue:change:work-items'))
                window.replyControlWrites.push(value);
              return original.call(this, key, value);
            };
          });
        const clicks = await Promise.allSettled([
          submit(page).click({ timeout: 1500 }),
          submit(secondPage).click({ timeout: 1500 }),
        ]);
        await until(() => responses.length === 1);
        for (let index = 0; index < clicks.length; index++)
          if (clicks[index].status === 'rejected')
            assert.equal(await submit(index ? secondPage : page).isDisabled(), true);
        assert.equal(responses[0].status, 200);
        assert.deepEqual(responses[0].body.answers, { constraint: answerText });
        assert.equal(posted().length, 1);
        assert.equal(await submit(page).isDisabled(), true);
        assert.equal(await submit(secondPage).isDisabled(), true);
        assert.equal(
          native.calls.filter(
            (call) =>
              call.id === 'proposal-question-draft' &&
              call.result?.answers?.constraint?.answers?.[0] === answerText,
          ).length,
          1,
        );
        const reserved = await replyRecords('change');
        const current = reserved.find(({ value }) => value.operation === operation)?.value;
        assert.ok(current);
        assert.equal(current.requestDigest, pendingView.requestDigest);
        assert.equal(current.turn, pendingView.turn);
        assert.equal(current.request, JSON.stringify('proposal-question-draft'));
        assert.equal(current.method, 'item/tool/requestUserInput');
        assert.match(current.paramsDigest, /^[a-f0-9]{64}$/);
        assert.equal(JSON.stringify(reserved).includes(answerText), false);

        // The other real tab now observes actual completion and republishes its
        // older main control draft while the submission response is still lost.
        finishProposalQuestion();
        await until(async () => (await local(endpoint)).state === 'completed');
        const observingPage = responses[0].page === page ? secondPage : page;
        await observingPage.unroute('**' + endpoint, samePending);
        await refreshProgress(observingPage);
        await until(() => observingPage.evaluate(() => window.replyControlWrites.length > 0));
        assert.deepEqual(await replyRecords('change'), reserved);
        await page.unroute('**' + endpoint, samePending);
        await page.route('**' + endpoint, samePending);
        releaseReply();
        await page.waitForLoadState('networkidle');
        await secondPage.waitForLoadState('networkidle');
        await page.reload({ waitUntil: 'networkidle' });
        await submit(page).waitFor();
        assert.equal(await submit(page).isDisabled(), true);
        assert.equal(await pane().getByLabel(label, { exact: true }).isDisabled(), true);
        await pane().getByRole('button', { name: '查看答复结果', exact: true }).click();
        assert.equal(posted().length, 1);
        assert.deepEqual(await replyRecords('change'), reserved);
        assert.equal(
          native.calls.filter(
            (call) =>
              call.id === 'proposal-question-draft' &&
              call.result?.answers?.constraint?.answers?.[0] === answerText,
          ).length,
          1,
        );
      } finally {
        releaseReply();
        await page.unroute('**' + endpoint, samePending);
        await page.evaluate(() => window.restoreReplyControlWrites?.());
        await page.unroute('**' + replyEndpoint, loseReply);
        if (!secondPage.isClosed()) {
          await secondPage.evaluate(() => window.restoreReplyControlWrites?.());
          await secondPage.unroute('**' + endpoint, samePending);
          await secondPage.unroute('**' + replyEndpoint, loseReply);
          await secondPage.close();
        }
      }
      await refreshProgress();
      await until(
        async () =>
          (await pane().getByRole('button', { name: '提交回答', exact: true }).count()) === 0,
      );
      assert.equal(posted().length, 1);
    },
  );

  await step(
    'a read-only host preserves unsent requirements without a stop action or automatic Goal dispatch',
    async () => {
      const originalPolicy = structuredClone(native.state.nativePolicy);
      const starts = goalStarts().length;
      const priorThreads = nativeThreads;
      const instruction = '在只读宿主中保留本需求，等待明确可写环境后再继续交付。';
      try {
        native.state.nativePolicy.sandbox = { type: 'readOnly' };
        await go('/app');
        await page.getByRole('textbox', { name: '你想完成什么', exact: true }).fill(instruction);
        await page.getByRole('button', { name: '开始处理', exact: true }).click();
        await page.waitForURL((url) => /^\/app\/work\/[^/]+$/.test(url.pathname));
        const readonlyTask = new URL(page.url()).pathname.split('/').at(-1);
        const blocked = await until(async () => {
          const current = (await detail(readonlyTask)).delivery;
          return current?.state === 'blocked' &&
            current.nativeState === null &&
            current.nativeGoal?.submission === 'not-sent' &&
            current.nativeGoal?.goalDispatched === false
            ? current
            : null;
        });
        assert.ok(blocked.instruction.includes(instruction));
        await stateIs('blocked', blocked.id);
        assert.deepEqual(blocked.continuationBasis, {
          id: blocked.id,
          requestDigest: blocked.requestDigest,
        });
        await page.waitForFunction(
          () =>
            document.querySelector('[aria-label="需求进展"]')?.dataset.deliveryDispatched ===
            'false',
        );
        assert.equal(
          await pane().getByLabel('本次工作要求', { exact: true }).inputValue(),
          blocked.instruction,
        );
        assert.equal(
          await pane().getByRole('button', { name: '停止处理', exact: true }).count(),
          0,
        );
        await pane()
          .getByText(/还没有开始处理/)
          .waitFor();
        const permissionNotice = pane()
          .locator('.notice')
          .filter({ hasText: 'Codex 当前为只读模式' });
        await permissionNotice.getByText('Codex 当前为只读模式', { exact: true }).waitFor();
        assert.match(await permissionNotice.innerText(), /不会替你修改权限或自动重新提交/);
        const connection = permissionNotice.getByRole('link', {
          name: '查看 Codex 连接',
          exact: true,
        });
        assert.equal(
          new URL(await connection.getAttribute('href'), review.origin).pathname,
          '/app/settings/connection',
        );
        assert.equal(nativeThreads, priorThreads + 1);
        const writes = submissions().length;
        await page.reload({ waitUntil: 'networkidle' });
        await stateIs('blocked', blocked.id);
        assert.equal(
          await pane().getByLabel('本次工作要求', { exact: true }).inputValue(),
          blocked.instruction,
        );
        assert.equal(
          await pane().getByRole('button', { name: '停止处理', exact: true }).count(),
          0,
        );
        assert.equal(nativeThreads, priorThreads + 1);
        await permissionNotice.getByText('Codex 当前为只读模式', { exact: true }).waitFor();
        assert.equal(goalStarts().length, starts);
        assert.equal(submissions().length, writes);
        observationChecks.push({
          kind: 'readonly-not-dispatched',
          taskId: readonlyTask,
          deliveryId: blocked.id,
          state: blocked.state,
          nativeState: blocked.nativeState,
          dispatched: blocked.nativeGoal.goalDispatched,
          inputRetained: true,
        });
      } finally {
        native.state.nativePolicy = originalPolicy;
      }
    },
  );

  let recoveryTask, recoveryOld, recoveryIntent, replacement, recoveryOriginal, recoveryArchive;
  let recoveryWrites, recoveryStarts;
  let recoveryInstruction = '核对原交付后继续完成筛选验证，并保留原交付的准确来源。';
  const recoveryPreviewPath = () => '/api/product/work/' + recoveryTask + '/continue/preview';
  const recoveryKey = () => 'continue:' + recoveryTask + ':recovery:' + recoveryOld.id;
  const recoveryButton = () => pane().getByRole('button', { name: '继续处理', exact: true });
  const recoveryInput = () => pane().getByLabel('本次工作要求', { exact: true });
  const recoveryState = (state) =>
    until(async () => (await pane().getAttribute('data-delivery-recovery-state')) === state);
  const recoveryPreviews = () =>
    requests.filter((request) => request.path === recoveryPreviewPath());

  async function recordRecoveryPreview(label, response, body) {
    const entry = {
      label,
      status: response.status(),
      state: body.state,
      message: body.message ?? null,
      reason: body.reason ?? null,
      fixture: {
        goalStatus: recoveryOriginal.goal.status,
        goalIdentityDigest: nativeGoalIdentityDigest(recoveryOriginal.goal),
        threadId: recoveryOriginal.thread.id,
        threadCwd: recoveryOriginal.thread.cwd,
        threadStatus: recoveryOriginal.thread.status,
        turns: recoveryOriginal.turns.map(({ id, status }) => ({ id, status })),
      },
      requestId: recoveryPreviews().at(-1)?.body?.requestId ?? null,
      previousDelivery: recoveryPreviews().at(-1)?.body?.previousDelivery ?? null,
      deliveryId: body.delivery?.id ?? null,
      submissionId: body.submission?.id ?? null,
      nativeCalls: replacement.calls
        .filter((call) => call.method)
        .map((call) => ({
          method: call.method,
          threadId: call.params?.threadId ?? null,
        })),
    };
    recoveryPreviewObservations.push(entry);
    await put(
      join(artifacts, 'recovery-preview-observations.json'),
      JSON.stringify(recoveryPreviewObservations, null, 2),
    );
    return entry;
  }
  function recoveryRoute(label, handler) {
    return async (route) => {
      try {
        const response = await route.fetch();
        const body = await response.json();
        await recordRecoveryPreview(label, response, body);
        await handler(route, response, body);
      } catch (error) {
        // A Playwright route callback is outside the step promise. Retain the
        // original failure, then make the next bounded wait throw in the step.
        recoveryRouteFailures.push({ label, error: error.stack || String(error) });
        await route.abort('failed').catch(() => {});
      }
    };
  }

  const assertNoRecoveryDispatch = () => {
    assert.equal(submissions().length, recoveryWrites);
    assert.equal(goalStarts().length, recoveryStarts);
    assert.equal(replacement.calls.filter((call) => call.method === 'thread/start').length, 0);
  };

  await step(
    'unknown acknowledged delivery has an explicit recovery action while reload and observation do not prepare work',
    async () => {
      const before = goalStarts().length;
      await go('/app');
      await page
        .getByRole('textbox', { name: '你想完成什么', exact: true })
        .fill('验证已确认原生回执但观察未知时的明确续作入口。');
      await page.getByRole('button', { name: '开始处理', exact: true }).click();
      await page.waitForURL((url) => /^\/app\/work\/[^/]+$/.test(url.pathname));
      recoveryTask = new URL(page.url()).pathname.split('/').at(-1);
      recoveryOld = await until(async () => {
        const value = (await detail(recoveryTask)).delivery;
        return value?.state === 'running' &&
          value.nativeGoal?.goalAck &&
          value.nativeGoal.observation &&
          value.nativeGoal.turns?.length
          ? value
          : null;
      });
      await until(() => goalStarts().length === before + 1);
      const retained = await readHostGoal(root, recoveryTask, recoveryOld.id);
      recoveryOriginal = originalThread(native.state);
      assert.equal(recoveryOriginal.thread.id, retained.threadId);
      assert.equal(recoveryOriginal.goal.status, 'active');
      assert.equal(recoveryOriginal.thread.cwd, retained.request.cwd);
      assert.equal(
        nativeGoalIdentityDigest(recoveryOriginal.goal),
        nativeGoalIdentityDigest(retained.goalAck.goal),
      );
      // This is controlled protocol-fixture data, not a native pause or a model operation.
      recoveryOriginal.thread.status = { type: 'notLoaded' };
      const originalTurnId = retained.turns[0].turnId;
      assert.match(originalTurnId, /^[a-zA-Z0-9_-]{1,128}$/);
      assert.ok(
        recoveryOriginal.turns.some((turn) => turn.id === originalTurnId),
        'the retained history reference must identify the original native turn',
      );
      recoveryOriginal.turns = [nativeTurn(originalTurnId, 'interrupted')];
      const originalOrigin = review.origin;
      const port = Number(new URL(originalOrigin).port);
      if (observerPage && !observerPage.isClosed()) await observerPage.close();
      await page.goto('about:blank');
      await review.stop();
      review = undefined;
      await closeOriginalNative();
      await retainGoalObservation(root, {
        ...retained.observation,
        observationId: randomUUID(),
        observedAt: new Date().toISOString(),
        goal: null,
        turns: [],
        historyComplete: false,
        historyIssue: null,
        issue:
          'The original native goal or terminal turn could not be verified through the connected host. No work was replayed.',
      });
      const unknown = await readHostGoal(root, recoveryTask, recoveryOld.id);
      assert.equal(unknown.state, 'unknown');
      assert.equal(unknown.goal, null);
      assert.equal(unknown.submission, 'acknowledged');
      recoveryArchive = await archiveHashes(join(root, hostGoalPath(recoveryTask, recoveryOld.id)));
      replacement = await nativeGoalFixture(
        { after: (cleanup) => cleanups.push(cleanup) },
        {
          root,
          state: { initialTurns: [nativeTurn('recovery-next-turn', 'inProgress')] },
          beforeCall: ({ message, send, error }) => {
            if (message.method === 'account/read') {
              send({
                account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'fixture' },
                requiresOpenaiAuth: false,
              });
              return true;
            }
            if (message.method === 'thread/list') {
              send({ data: [], nextCursor: null });
              return true;
            }
            if (message.params?.threadId !== retained.threadId) return false;
            if (message.method === 'thread/read') send({ thread: recoveryOriginal.thread });
            else if (message.method === 'thread/goal/get') send({ goal: recoveryOriginal.goal });
            else if (message.method === 'thread/turns/list')
              send({ data: recoveryOriginal.turns, nextCursor: null, backwardsCursor: null });
            else error();
            return true;
          },
        },
      );
      recoveryHosts.push(replacement);
      review = await startReview(root, undefined, {
        port,
        allowTaskWrites: true,
        allowFeedback: true,
        allowAttachments: true,
        allowWorkspaceSetup: true,
        allowHostTurns: true,
        allowHostCreate: true,
        allowLocalHostStart: false,
        codexSocket: replacement.socket,
      });
      assert.equal(
        review.origin,
        originalOrigin,
        'the local browser intent survives an explicit workbench restart',
      );
      await page.goto(review.origin + '/app' + new URL(review.url).hash, {
        waitUntil: 'networkidle',
      });
      await go(workPath(recoveryTask));
      await stateIs('unknown', recoveryOld.id);
      await recoveryInput().fill('原任务仍活跃时，这份要求只能保留等待核对。');
      recoveryWrites = submissions().length;
      recoveryStarts = goalStarts().length;
      const previousPreviews = recoveryPreviews().length;
      assert.equal(await storedDraft(recoveryKey()), null);
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('unknown', recoveryOld.id);
      await recoveryButton().waitFor();
      await refreshProgress();
      await page.waitForLoadState('networkidle');
      assert.equal(recoveryPreviews().length, previousPreviews);
      assert.equal(await storedDraft(recoveryKey()), null);
      assert.equal((await detail(recoveryTask)).delivery.continuationBasis, null);
      assert.equal(await pane().getAttribute('data-delivery-connected'), 'false');
      assertNoRecoveryDispatch();

      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({
        path: join(artifacts, '04-recovery-desktop.png'),
        fullPage: true,
        animations: 'disabled',
      });
      await recoveryButton().scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(artifacts, '04-recovery-desktop-viewport.png'),
        animations: 'disabled',
      });
      visuals.push({
        name: '04-recovery-desktop.png',
        viewportName: '04-recovery-desktop-viewport.png',
        viewport: page.viewportSize(),
      });
      await captureNarrow('04-recovery-mobile.png', [
        recoveryInput(),
        await progressRefreshButton(),
        recoveryButton(),
      ]);
      assertNoRecoveryDispatch();

      const activeReply = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === recoveryPreviewPath() &&
          response.request().method() === 'POST',
      );
      const callsBeforeActive = replacement.calls.length;
      await recoveryButton().click();
      const activeResponse = await activeReply;
      const activeBody = await activeResponse.json();
      const activeEvidence = await recordRecoveryPreview(
        'active-refusal',
        activeResponse,
        activeBody,
      );
      assert.equal(activeBody.state, 'needs-reconciliation', JSON.stringify(activeEvidence));
      assert.match(
        activeBody.reason || '',
        /original native goal is active, changed, or not verifiably terminated/,
        JSON.stringify(activeEvidence),
      );
      for (const method of ['thread/read', 'thread/goal/get', 'thread/turns/list'])
        assert.ok(
          replacement.calls
            .slice(callsBeforeActive)
            .some(
              (call) =>
                call.method === method && call.params?.threadId === recoveryOriginal.thread.id,
            ),
          'the active refusal must reach the precise old thread on the replacement host',
        );
      await recoveryState('blocked');
      recoveryIntent = await storedDraft(recoveryKey());
      assert.equal(recoveryPreviews().length, previousPreviews + 1);
      assert.equal(recoveryIntent.state, 'blocked');
      assert.deepEqual(recoveryIntent.binding.previousDelivery, {
        id: recoveryOld.id,
        requestDigest: recoveryOld.requestDigest,
      });
      assert.equal(
        recoveryIntent.goalIdentityDigest,
        nativeGoalIdentityDigest(retained.goalAck.goal),
      );
      assert.deepEqual(
        recoveryPreviews().at(-1).body.previousDelivery,
        recoveryIntent.binding.previousDelivery,
      );
      assert.equal(recoveryPreviews().at(-1).body.requestId, recoveryIntent.id);
      assertNoRecoveryDispatch();
      observationChecks.push({
        kind: 'explicit-recovery-active-rejected',
        taskId: recoveryTask,
        deliveryId: recoveryOld.id,
        requestId: recoveryIntent.id,
        continuationBasis: null,
      });
    },
  );

  await step(
    'an explicit changed requirement archives an unsubmitted recovery and an unknown preview never dispatches',
    async () => {
      const prior = recoveryIntent;
      await recoveryInput().fill(recoveryInstruction);
      // A terminal state is supplied only by the isolated fixture. No pause API is called.
      recoveryOriginal.goal = {
        ...recoveryOriginal.goal,
        status: 'paused',
        updatedAt: recoveryOriginal.goal.updatedAt + 1,
      };
      const pattern = '**' + recoveryPreviewPath();
      let fetched;
      const loseReply = recoveryRoute('lost-ready-reply', async (route, response, body) => {
        fetched = body;
        assert.equal(response.ok(), true);
        assert.equal(fetched.state, 'ready', JSON.stringify(recoveryPreviewObservations.at(-1)));
        await route.abort('failed');
      });
      await page.route(pattern, loseReply);
      try {
        await recoveryButton().click();
        await recoveryState('unknown');
      } finally {
        await page.unroute(pattern, loseReply);
      }
      recoveryIntent = await storedDraft(recoveryKey());
      assert.notEqual(recoveryIntent.id, prior.id);
      assert.equal(recoveryIntent.instruction, recoveryInstruction);
      assert.deepEqual(
        await storedDraft(recoveryKey() + ':retained:' + prior.id + ':' + prior.checkId),
        prior,
        'the unsubmitted original intent remains available verbatim',
      );
      assert.equal(fetched.submission.id, recoveryIntent.id);
      assert.equal(
        fetched.submission.selection.continuation.goalIdentityDigest,
        recoveryIntent.goalIdentityDigest,
      );
      assert.equal(
        (await storedDraft('continue:' + recoveryTask)).nativeDelivery.id,
        recoveryOld.id,
      );
      assert.equal((await storedDraft('continue:' + recoveryTask)).pending, undefined);
      const previews = recoveryPreviews().length;
      await page.reload({ waitUntil: 'networkidle' });
      await recoveryState('unknown');
      assert.equal(recoveryPreviews().length, previews);
      assert.equal(await recoveryInput().inputValue(), recoveryInstruction);
      assert.equal((await storedDraft(recoveryKey())).id, recoveryIntent.id);
      assertNoRecoveryDispatch();
      observationChecks.push({
        kind: 'explicit-recovery-preview-unknown',
        requestId: recoveryIntent.id,
        archivedRequestId: prior.id,
        automaticRetry: false,
      });
    },
  );

  await step(
    'a mismatched ready identity and a late ready after same-text reinput cannot submit recovery',
    async () => {
      const pattern = '**' + recoveryPreviewPath();
      const drift = recoveryRoute('ready-identity-drift', async (route, response, body) => {
        assert.equal(body.state, 'ready', JSON.stringify(recoveryPreviewObservations.at(-1)));
        body.submission.selection.continuation.goalIdentityDigest = sha256(
          'a different Goal identity',
        );
        await route.fulfill({ response, json: body });
      });
      await page.route(pattern, drift);
      try {
        await recoveryButton().click();
        await recoveryState('blocked');
      } finally {
        await page.unroute(pattern, drift);
      }
      assert.equal((await storedDraft(recoveryKey())).id, recoveryIntent.id);
      assert.equal(await recoveryInput().inputValue(), recoveryInstruction);
      assertNoRecoveryDispatch();

      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let ready = false;
      const delayed = recoveryRoute('same-text-delayed-ready', async (route, response, body) => {
        assert.equal(body.state, 'ready', JSON.stringify(recoveryPreviewObservations.at(-1)));
        ready = true;
        await gate;
        await route.fulfill({ response });
      });
      const originalInput = await storedDraft('continue:' + recoveryTask + ':input');
      await page.route(pattern, delayed);
      try {
        await recoveryButton().click();
        await until(() => ready);
        await recoveryInput().fill(recoveryInstruction + ' 临时修改');
        await recoveryInput().fill(recoveryInstruction);
        const currentInput = await storedDraft('continue:' + recoveryTask + ':input');
        assert.notEqual(currentInput.id, originalInput.id, 'same text has a new input identity');
        release();
        await recoveryState('blocked');
        assert.equal(
          (await storedDraft('continue:' + recoveryTask + ':input')).id,
          currentInput.id,
        );
      } finally {
        release();
        await page.unroute(pattern, delayed);
      }
      assert.equal((await storedDraft(recoveryKey())).id, recoveryIntent.id);
      assert.equal(await recoveryInput().inputValue(), recoveryInstruction);
      assertNoRecoveryDispatch();

      const firstPage = page;
      let releaseOld;
      const oldGate = new Promise((resolve) => {
        releaseOld = resolve;
      });
      let oldReady = false;
      const lateOld = recoveryRoute('other-page-delayed-ready', async (route, response, body) => {
        assert.equal(body.state, 'ready', JSON.stringify(recoveryPreviewObservations.at(-1)));
        oldReady = true;
        await oldGate;
        await route.fulfill({ response });
      });
      await firstPage.route(pattern, lateOld);
      let secondPage;
      try {
        await recoveryButton().click();
        await until(() => oldReady);
        const superseded = await storedDraft(recoveryKey(), firstPage);
        secondPage = await browserContext.newPage();
        await attachPage(secondPage);
        await secondPage.goto(review.origin + workPath(recoveryTask) + new URL(review.url).hash, {
          waitUntil: 'networkidle',
        });
        assert.equal(
          await secondPage.evaluate(() =>
            Boolean(sessionStorage.getItem('clinx-product-local-access')),
          ),
          true,
        );
        const secondPane = secondPage.locator('[aria-label="需求进展"]');
        await until(
          async () =>
            (await secondPane.getAttribute('data-delivery-id')) === recoveryOld.id &&
            (await secondPane.getAttribute('data-delivery-state')) === 'unknown',
        );
        const changedInstruction = recoveryInstruction + ' 另外核对刷新后的筛选状态。';
        await secondPane.getByLabel('本次工作要求', { exact: true }).fill(changedInstruction);
        const loseSecond = recoveryRoute(
          'other-page-lost-ready-reply',
          async (route, _response, body) => {
            assert.equal(body.state, 'ready', JSON.stringify(recoveryPreviewObservations.at(-1)));
            await route.abort('failed');
          },
        );
        await secondPage.route(pattern, loseSecond);
        try {
          await secondPane.getByRole('button', { name: '继续处理', exact: true }).click();
          await until(
            async () =>
              (await secondPane.getAttribute('data-delivery-recovery-state')) === 'unknown',
          );
        } finally {
          await secondPage.unroute(pattern, loseSecond);
        }
        const newer = await storedDraft(recoveryKey(), secondPage);
        assert.notEqual(newer.id, superseded.id);
        assert.equal(newer.state, 'unknown');
        assert.deepEqual(
          await storedDraft(
            recoveryKey() + ':retained:' + superseded.id + ':' + superseded.checkId,
            secondPage,
          ),
          superseded,
        );
        releaseOld();
        await until(
          async () => !(await firstPage.locator('[data-action="reconcile-delivery"]').isDisabled()),
        );
        assert.deepEqual(
          await storedDraft(recoveryKey(), secondPage),
          newer,
          'a late ready from another page cannot replace or claim the newer intent',
        );
        assert.equal(
          (await storedDraft('continue:' + recoveryTask + ':input', secondPage)).text,
          changedInstruction,
        );
        assertNoRecoveryDispatch();
        const previews = recoveryPreviews().length;
        await secondPage.reload({ waitUntil: 'networkidle' });
        assert.equal(recoveryPreviews().length, previews);
        assert.equal(
          await secondPage.getByLabel('本次工作要求', { exact: true }).inputValue(),
          changedInstruction,
        );
        assert.deepEqual(await storedDraft(recoveryKey(), secondPage), newer);
        recoveryIntent = newer;
        recoveryInstruction = changedInstruction;
      } finally {
        releaseOld();
        await firstPage.unroute(pattern, lateOld);
      }
      await firstPage.close();
      page = secondPage;
      assertNoRecoveryDispatch();
      observationChecks.push({
        kind: 'explicit-recovery-ready-rejected',
        requestId: recoveryIntent.id,
        identityDriftRejected: true,
        sameTextNewInputRejected: true,
        otherPageLateReadyRejected: true,
      });
    },
  );

  await step(
    'fresh explicit ready submits the retained recovery once and leaves the old unknown archive untouched',
    async () => {
      await recoveryButton().click();
      await until(() => goalStarts().length === recoveryStarts + 1);
      recoveryDelivery = await until(async () => {
        const value = (await detail(recoveryTask)).delivery;
        return value?.id === recoveryIntent.id && value.state === 'running' ? value : null;
      });
      await stateIs('running', recoveryDelivery.id);
      assert.equal(submissions().length, recoveryWrites + 1);
      const submitted = await storedDraft(recoveryKey());
      assert.equal(submitted.state, 'submitted');
      assert.equal(submitted.id, recoveryIntent.id);
      assert.equal(submitted.submissionDigest, recoveryDelivery.inputDigest);
      assert.deepEqual(recoveryDelivery.selection.continuation, {
        delivery: recoveryOld.id,
        requestDigest: recoveryOld.requestDigest,
        nativeRequestDigest: recoveryIntent.binding.nativeRequestDigest,
        goalIdentityDigest: recoveryIntent.goalIdentityDigest,
      });
      const original = await local('/tasks/' + recoveryTask + '/api/deliveries/' + recoveryOld.id);
      assert.equal(original.state, 'unknown');
      assert.equal(original.continuationBasis, null);
      assert.equal(original.nativeGoal.goal, null);
      assert.equal(original.nativeGoal.stopCheck, null);
      assert.deepEqual(
        await archiveHashes(join(root, hostGoalPath(recoveryTask, recoveryOld.id))),
        recoveryArchive,
      );
      assert.ok(
        replacement.calls
          .filter((call) => call.params?.threadId === recoveryOriginal.thread.id)
          .every((call) =>
            ['thread/read', 'thread/goal/get', 'thread/turns/list'].includes(call.method),
          ),
        'the old Goal only receives read calls on the replacement host',
      );
      const previews = recoveryPreviews().length;
      await page.reload({ waitUntil: 'networkidle' });
      await stateIs('running', recoveryDelivery.id);
      assert.equal(recoveryPreviews().length, previews);
      assert.equal(submissions().length, recoveryWrites + 1);
      assert.equal(goalStarts().length, recoveryStarts + 1);
      observationChecks.push({
        kind: 'explicit-recovery-submitted-once',
        taskId: recoveryTask,
        previousDelivery: recoveryOld.id,
        deliveryId: recoveryDelivery.id,
        originalUnknownPreserved: true,
        originalArchiveUnchanged: true,
      });
    },
  );

  assert.deepEqual(recoveryRouteFailures, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpectedRequests, []);
  report.result = 'passed';
} catch (error) {
  report.result = 'failed';
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  report.steps = steps;
  report.pageErrors = pageErrors;
  report.visuals = visuals;
  report.observationChecks = observationChecks;
  report.recoveryPreviewObservations = recoveryPreviewObservations;
  report.recoveryRouteFailures = recoveryRouteFailures;
  report.fixtureRoot = root;
  report.fixtureProcessId = process.pid;
  report.unexpectedRequests = unexpectedRequests;
  report.goalStarts = native
    ? goalStarts().map((call) => ({ threadId: call.params.threadId }))
    : [];
  report.nativeMethods = nativeCalls()
    .map((call) => call.method)
    .filter(Boolean);
  report.requests = requests.map(({ method, path, body }) => ({
    method,
    path,
    id: body?.id,
    purpose: body?.purpose,
  }));
  report.ordinaryTurns = ordinaryTurns;
  report.deliveries = [firstDelivery, secondDelivery, feedbackDelivery, recoveryDelivery]
    .filter(Boolean)
    .map(({ id, requestDigest }) => ({ id, requestDigest }));
  report.inputsBefore = beforeInputs;
  try {
    report.inputsAfter = await inputHashes();
    report.inputsUnchanged =
      JSON.stringify(report.inputsBefore) === JSON.stringify(report.inputsAfter);
  } catch (error) {
    report.inputsUnchanged = false;
    report.inputIssue = 'Runtime files could not be re-read after browser validation';
    report.inputError = error.stack || String(error);
  }
  if (!report.inputsUnchanged) {
    report.result = 'failed';
    report.inputIssue ||= 'Runtime files changed during browser validation';
    process.exitCode = 1;
  }
  report.cleanup = [];
  const clean = async (kind, action) => {
    try {
      await action();
      report.cleanup.push({ kind, completed: true });
    } catch (error) {
      report.cleanup.push({ kind, completed: false, issue: error.message });
      report.result = 'failed';
      process.exitCode = 1;
    }
  };
  await clean('owned-browser', () => browser?.close());
  await clean('owned-workbench', () => review?.stop());
  for (const [index, cleanup] of cleanups.reverse().entries())
    await clean('owned-native-fixture-' + index, cleanup);
  if (report.result === 'passed')
    await clean('temporary-workspace', () => rm(root, { recursive: true, force: true }));
  else report.fixtureRootPreserved = true;
  await put(join(artifacts, 'report.json'), JSON.stringify(report, null, 2));
  console.log('GOAL_JOURNEY_REPORT ' + join(artifacts, 'report.json'));
}
