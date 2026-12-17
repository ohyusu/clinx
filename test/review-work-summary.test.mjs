import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { startReview } from '../dist/review.js';
import { deriveHomeState } from '../dist/review-home-state.js';
import { fixture, json } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';

async function browser(root, id, options = {}) {
  const review = await startReview(root, id, { locale: 'en', ...options });
  const url = new URL(review.url);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const call = async (path, input) => {
    const response = await fetch(url.origin + path, {
      method: input === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(input === undefined ? {} : { 'Content-Type': 'application/json', Origin: url.origin }),
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    return { status: response.status, value: await response.json() };
  };
  return { review, url, token, call };
}

test('work summaries are task-scoped authenticated reads and leave task records unchanged', async (t) => {
  const root = await fixture();
  const page = await browser(root);
  t.after(async () => {
    await page.review.stop();
    await rm(root, { recursive: true, force: true });
  });
  const path = join(root, 'clinx/tasks/change/contract.json'),
    before = await readFile(path, 'utf8');
  const read = await page.call('/tasks/change/api/work-summary');
  assert.equal(read.status, 200);
  assert.equal(read.value.taskId, 'change');
  assert.equal(read.value.state, 'ready');
  assert.equal(read.value.action.href, '/tasks/change/work#delivery=prepare&focus=build');
  assert.equal(read.value.incomplete, false);
  assert.ok(Number.isFinite(Date.parse(read.value.observedAt)));
  assert.equal(await readFile(path, 'utf8'), before);
  assert.equal((await fetch(page.url.origin + '/tasks/change/api/work-summary')).status, 401);
  assert.equal((await page.call('/api/work-summary')).status, 404);
  assert.equal((await page.call('/tasks/change/api/work-summary', {})).status, 403);
  assert.equal(await readFile(path, 'utf8'), before);
  const unavailable = await page.call('/tasks/missing/api/work-summary');
  assert.equal(unavailable.status, 200);
  assert.equal(unavailable.value.taskId, 'missing');
  assert.equal(unavailable.value.state, 'reconcile');
  assert.equal(unavailable.value.incomplete, true);
  assert.equal(unavailable.value.action.href, '/tasks/missing/');
});

test('fixed-task and unreadable workspace summaries keep the original scope without pretending to be ready', async (t) => {
  const root = await fixture(),
    page = await browser(root, 'change');
  t.after(async () => {
    await page.review.stop();
    await rm(root, { recursive: true, force: true });
  });
  const ready = await page.call('/api/work-summary');
  assert.equal(ready.status, 200);
  assert.equal(ready.value.action.href, '/work#delivery=prepare&focus=build');
  assert.equal((await page.call('/tasks/another/api/work-summary')).status, 404);
  const config = join(root, 'clinx.config.json');
  await rename(config, config + '.retained');
  const missing = await page.call('/api/work-summary');
  assert.equal(missing.status, 200);
  assert.equal(missing.value.taskId, 'change');
  assert.equal(missing.value.state, 'reconcile');
  assert.equal(missing.value.incomplete, true);
  assert.equal(missing.value.stage, null);
  assert.equal(missing.value.action.href, '/');
});

test('work summaries follow the same owned native goal from running through input to its exact saved result', async (t) => {
  const cleanups = [],
    host = await nativeGoalFixture({ after: (cleanup) => cleanups.push(cleanup) });
  const path = join(host.root, 'clinx/tasks/change/contract.json');
  await json(path, {
    ...JSON.parse(await readFile(path, 'utf8')),
    mode: 'design',
    intake: { text: 'A synthetic summary lifecycle without a model.', state: 'needs-review' },
  });
  const page = await browser(host.root, 'change', {
    allowHostTurns: true,
    allowHostCreate: true,
    allowHostRead: true,
    allowTaskWrites: true,
    codexSocket: host.socket,
  });
  t.after(async () => {
    await page.review.stop();
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const initial = await page.call('/api/work-summary');
  assert.equal(initial.status, 200);
  assert.equal(
    host.calls.filter((call) =>
      ['thread/start', 'thread/goal/set', 'turn/start'].includes(call.method),
    ).length,
    0,
  );
  const prepared = await page.call('/api/deliveries/preview', {
    driver: 'native-goal',
    locale: 'en',
  });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.value));
  const started = await page.call('/api/deliveries', prepared.value.delivery.input);
  assert.equal(started.status, 202, JSON.stringify(started.value));
  const id = started.value.id;
  const running = await untilGoal(async () => {
    const result = await page.call('/api/work-summary');
    return result.value.state === 'working' ? result.value : null;
  });
  assert.equal(running.action.href, '/work#delivery=' + id);
  const request = await page.call('/api/deliveries/' + id);
  host.state.turns = [nativeTurn('summary-question', 'inProgress')];
  host.state.activeFlags = ['waitingOnUserInput'];
  host.request('summary-question-request', 'item/tool/requestUserInput', {
    turnId: 'summary-question',
    questions: [
      {
        id: 'audience',
        question: 'Who needs this?',
        options: [{ label: 'Members' }, { label: 'Public' }],
      },
    ],
  });
  const waiting = await untilGoal(async () => {
    const result = await page.call('/api/work-summary');
    return result.value.state === 'needs-input' ? result.value : null;
  });
  assert.equal(waiting.action.href, '/work#delivery=' + id);
  const detail = await page.call('/api/delivery'),
    activity = await page.call('/api/host-work');
  assert.equal(
    waiting.state,
    deriveHomeState(
      detail.value.delivery.task.mode,
      detail.value.overview,
      activity.value,
      detail.value.delivery.checkpoint,
    ).state,
  );
  assert.equal(
    host.calls.filter((call) => call.id === 'summary-question-request' && 'result' in call).length,
    0,
  );
  const pending = await untilGoal(async () => {
    const result = await page.call('/api/deliveries/' + id);
    return result.value.nativeGoal?.pending.find(
      (entry) => entry.request === '"summary-question-request"',
    );
  });
  const answered = await page.call('/api/deliveries/' + id + '/reply', {
    requestDigest: request.value.requestDigest,
    request: pending.request,
    turn: pending.turn,
    basisDigest: pending.basisDigest,
    answers: { audience: 'Members' },
  });
  assert.equal(answered.status, 200, JSON.stringify(answered.value));
  host.complete([nativeTurn('summary-result', 'completed', 'Synthetic recorded result')]);
  const completed = await untilGoal(async () => {
    const result = await page.call('/api/work-summary');
    return result.value.state === 'review' &&
      result.value.action.href.includes('/results#delivery=')
      ? result.value
      : null;
  });
  assert.equal(completed.action.href, '/results#delivery=' + id);
  assert.equal(completed.incomplete, false);
  const resultPage = await page.call('/api/results?delivery=' + id);
  assert.equal(resultPage.value.nativeGoal.delivery, id);
  assert.equal(
    resultPage.value.nativeGoal.turns[0].output.messages[0].text,
    'Synthetic recorded result',
  );
  const count = host.calls.filter((call) => call.method === 'thread/goal/set').length;
  await page.call('/api/work-summary');
  assert.equal(host.calls.filter((call) => call.method === 'thread/goal/set').length, count);
  assert.equal(count, 1);
  assert.ok(!host.calls.some((call) => ['turn/start', 'thread/resume'].includes(call.method)));
});
