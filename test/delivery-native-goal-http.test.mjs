import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { startReview } from '../dist/review.js';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { json } from './helpers.mjs';

async function setup(t, options = {}) {
  const cleanups = [];
  const host = await nativeGoalFixture({ after: (cleanup) => cleanups.push(cleanup) });
  const contractPath = join(host.root, 'clinx/tasks/change/contract.json');
  const original = JSON.parse(await readFile(contractPath, 'utf8'));
  await json(contractPath, {
    ...original,
    mode: 'design',
    intake: {
      text: 'Deliver the original requirement and retain all output.',
      state: 'needs-review',
    },
  });
  const review = await startReview(host.root, 'change', {
    allowHostTurns: true,
    allowHostCreate: true,
    allowHostRead: true,
    allowTaskWrites: options.taskWrites ?? true,
    codexSocket: host.socket,
  });
  t.after(async () => {
    await review.stop();
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const url = new URL(review.url),
    token = new URLSearchParams(url.hash.slice(1)).get('token');
  const base = url.origin + (url.pathname.startsWith('/tasks/') ? '/tasks/change' : '');
  async function raw(path, input, origin = true) {
    return fetch(base + path, {
      method: input === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(input === undefined
          ? {}
          : { 'Content-Type': 'application/json', ...(origin ? { Origin: url.origin } : {}) }),
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
  }
  async function call(path, input, origin = true) {
    const response = await raw(path, input, origin);
    return { status: response.status, value: await response.json() };
  }
  async function start() {
    const prepared = await call('/api/deliveries/preview', { driver: 'native-goal', locale: 'en' });
    assert.equal(prepared.status, 200, JSON.stringify(prepared.value));
    const submitted = await call('/api/deliveries', prepared.value.delivery.input);
    assert.equal(submitted.status, 202, JSON.stringify(submitted.value));
    const id = submitted.value.id;
    const running = await untilGoal(async () => {
      const result = await call('/api/deliveries/' + id);
      return result.status === 200 && result.value.nativeGoal?.goal?.status === 'active'
        ? result.value
        : null;
    });
    return { id, prepared: prepared.value, running };
  }
  return { host, review, raw, call, start, contractPath };
}

test('native delivery HTTP preview observes only, then one explicit start creates the goal without a clinx deadline or turn cap', async (t) => {
  const f = await setup(t);
  const before = await readFile(f.contractPath, 'utf8');
  const prepared = await f.call('/api/deliveries/preview', { driver: 'native-goal', locale: 'en' });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.value));
  assert.equal(f.host.calls.length, 0);
  assert.equal(await readFile(f.contractPath, 'utf8'), before);
  assert.equal(prepared.value.delivery.input.version, 2);
  assert.equal(prepared.value.delivery.input.selection.tokenBudget, undefined);
  assert.equal(prepared.value.delivery.input.policy, undefined);
  assert.equal(prepared.value.delivery.input.expiresAt, undefined);
  assert.equal(prepared.value.native, null);
  const started = await f.call('/api/deliveries', prepared.value.delivery.input);
  assert.equal(started.status, 202, JSON.stringify(started.value));
  const running = await untilGoal(async () => {
    const result = await f.call('/api/deliveries/' + started.value.id);
    return result.value.nativeGoal?.goal ? result.value : null;
  });
  assert.equal(running.operation, null);
  assert.equal(running.operationReady, false);
  assert.equal(running.nativeGoalReady, true);
  assert.equal(running.budget, null);
  assert.equal(running.expiresAt, undefined);
  assert.equal(f.host.calls.filter((call) => call.method === 'thread/start').length, 1);
  const goalCalls = f.host.calls.filter((call) => call.method === 'thread/goal/set');
  assert.equal(goalCalls.length, 1);
  assert.equal(goalCalls[0].params.origin, 'user');
  assert.equal(goalCalls[0].params.tokenBudget, undefined);
  assert.equal(
    f.host.calls.some((call) => ['turn/start', 'thread/resume'].includes(call.method)),
    false,
  );
  const duplicate = await f.call('/api/deliveries', prepared.value.delivery.input);
  assert.equal(duplicate.status, 202);
  assert.equal(duplicate.value.id, running.id);
  assert.equal(f.host.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
});

test('native delivery HTTP retains seven actual host turns and selects output by delivery without inventing old work', async (t) => {
  const f = await setup(t),
    { id } = await f.start();
  f.host.complete(
    Array.from({ length: 7 }, (_, index) =>
      nativeTurn('host-' + index, 'completed', 'Original output ' + index),
    ),
  );
  const completed = await untilGoal(async () => {
    const result = await f.call('/api/deliveries/' + id);
    return result.value.state === 'awaiting-review' && result.value.nativeGoal?.turns?.length === 7
      ? result.value
      : null;
  });
  assert.equal(completed.nativeState, 'complete');
  assert.equal(completed.nativeGoal.goal.timeUsedSeconds, 4000);
  const results = await f.call('/api/results?delivery=' + id);
  assert.equal(results.status, 200, JSON.stringify(results.value));
  assert.equal(results.value.selection.delivery, id);
  assert.equal(results.value.nativeGoal.delivery, id);
  assert.equal(results.value.nativeGoal.threadId, completed.nativeGoal.threadId);
  assert.equal(
    results.value.nativeGoal.goalIdentityDigest,
    completed.nativeGoal.goalIdentityDigest,
  );
  assert.equal(results.value.nativeGoal.turns.length, 7);
  assert.equal(results.value.nativeGoal.turns[6].output.messages[0].text, 'Original output 6');
  assert.equal(results.value.workSelection, null);
  assert.equal(results.value.nativeGoal.executed, false);
  const current = await f.call('/api/host-turns');
  assert.equal(current.value.deliveryDelegation.id, id);
  assert.equal(current.value.deliveryDelegation.driver, 'native-goal');
  assert.equal(f.host.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
  assert.equal(
    f.host.calls.some((call) => ['turn/start', 'thread/resume'].includes(call.method)),
    false,
  );
  const mixed = await f.call('/api/results?delivery=' + id + '&work=' + id);
  assert.equal(mixed.status, 400);
});

test('native delivery HTTP responses require the current request and keep the original authorization', async (t) => {
  const f = await setup(t),
    { id, running } = await f.start();
  f.host.state.turns = [nativeTurn('question-turn', 'inProgress')];
  f.host.state.activeFlags = ['waitingOnUserInput'];
  f.host.request('business-choice', 'item/tool/requestUserInput', {
    turnId: 'question-turn',
    questions: [
      {
        id: 'audience',
        question: 'Who should have access?',
        options: [{ label: 'Members' }, { label: 'Public' }],
      },
    ],
  });
  const waiting = await untilGoal(async () => {
    const result = await f.call('/api/deliveries/' + id);
    return result.value.nativeGoal?.pending?.length === 1 ? result.value : null;
  });
  assert.equal(waiting.state, 'awaiting-decision');
  const authorization = JSON.parse(await readFile(f.contractPath, 'utf8')).deliveryAuthorization;
  const invalid = await f.call('/api/deliveries/' + id + '/reply', {
    requestDigest: '0'.repeat(64),
    request: '"business-choice"',
    turn: 'question-turn',
    answers: { audience: 'Members' },
    basisDigest: waiting.nativeGoal.pending[0].basisDigest,
  });
  assert.equal(invalid.status, 400);
  const answered = await f.call('/api/deliveries/' + id + '/reply', {
    requestDigest: running.requestDigest,
    request: '"business-choice"',
    basisDigest: waiting.nativeGoal.pending[0].basisDigest,
    turn: 'question-turn',
    answers: { audience: 'Members' },
  });
  assert.equal(answered.status, 200, JSON.stringify(answered.value));
  const replies = f.host.calls.filter((call) => call.id === 'business-choice' && 'result' in call);
  assert.equal(replies.length, 1);
  assert.deepEqual(replies[0].result, { answers: { audience: { answers: ['Members'] } } });
  assert.deepEqual(
    JSON.parse(await readFile(f.contractPath, 'utf8')).deliveryAuthorization,
    authorization,
  );
  assert.equal(f.host.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
  assert.equal(
    f.host.calls.some((call) => call.method === 'thread/resume'),
    false,
  );
});

test('native delivery HTTP refresh is read-only and stopping pauses the goal before interrupting its exact active turn', async (t) => {
  const f = await setup(t),
    { id, running } = await f.start();
  f.host.state.turns = [nativeTurn('active-host-turn', 'inProgress')];
  const refresh = await f.call('/api/deliveries/' + id + '/observe', {});
  assert.equal(refresh.status, 200, JSON.stringify(refresh.value));
  assert.equal(f.host.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
  const missingOrigin = await f.call('/api/deliveries/' + id + '/observe', {}, false);
  assert.equal(missingOrigin.status, 403);
  const invalidInput = await f.call('/api/deliveries/' + id + '/observe', { resume: true });
  assert.equal(invalidInput.status, 400);
  const stopped = await f.call('/api/deliveries/' + id + '/cancel', {
    requestDigest: running.requestDigest,
  });
  assert.equal(stopped.status, 200, JSON.stringify(stopped.value));
  assert.equal(stopped.value.state, 'stopped');
  assert.equal(stopped.value.stopCheck.state, 'confirmed');
  const calls = f.host.calls.filter((call) =>
    ['thread/goal/set', 'turn/interrupt'].includes(call.method),
  );
  assert.equal(calls[1].method, 'thread/goal/set');
  assert.equal(calls[1].params.status, 'paused');
  assert.equal(calls[1].params.objective, undefined);
  assert.equal(calls[2].method, 'turn/interrupt');
  assert.equal(calls[2].params.turnId, 'active-host-turn');
  assert.equal(
    f.host.calls.some((call) => ['thread/resume', 'thread/goal/clear'].includes(call.method)),
    false,
  );
});
