import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';

test('confirmed native completion takes precedence over retained attempted and unanswered input requests', async (t) => {
  let manager;
  t.after(async () => {
    await manager?.stop();
  });
  const f = await nativeGoalFixture(t);
  const root = await realpath(f.root);
  const goals = await reviewHostGoals(root, f.socket, true);
  manager = deliveryDelegations(root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({
      acquireDelegation() {
        return { release() {} };
      },
    }),
  });
  const preview = await manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  const id = preview.delivery.input.id;
  await manager.start('change', preview.delivery.input);
  await untilGoal(async () => (await manager.inspect('change', id)).state === 'running');
  f.state.activeFlags = ['waitingOnUserInput'];
  f.request(1701, 'item/tool/requestUserInput', {
    turnId: 'native-question',
    itemId: 'first-question',
    questions: [{ id: 'business', header: 'Behavior', question: 'Keep the original behavior?' }],
  });
  const waiting = await untilGoal(async () => {
    const view = await manager.inspect('change', id);
    return view.nativeGoal.pending.length === 1 ? view : null;
  });
  await manager.observe('change', id);
  const pending = waiting.nativeGoal.pending[0];
  await manager.reply('change', id, {
    requestDigest: waiting.requestDigest,
    request: pending.request,
    turn: pending.turn,
    basisDigest: pending.basisDigest,
    answers: { business: 'Keep the original behavior.' },
  });
  const attempted = await manager.inspect('change', id);
  assert.equal(attempted.nativeGoal.pending[0].replyState, 'attempted');
  assert.equal(attempted.nativeGoal.pending[0].canReply, false);
  assert.equal(
    attempted.pendingRequests,
    1,
    'active goal keeps its existing unconfirmed-reply count',
  );
  assert.equal(
    attempted.state,
    'awaiting-decision',
    'an active native waiting flag still needs attention',
  );
  assert.equal(
    attempted.nativeWaiting.replyAvailable,
    true,
    'active observation projection remains unchanged',
  );
  const directory = join(root, '.clinx/delivery-delegations/change', id, 'native');
  const replies = (await readdir(directory)).filter((file) => /^reply-.*\.json$/.test(file));
  assert.equal(replies.length, 1);
  const replyBytes = await readFile(join(directory, replies[0]));
  const reply = JSON.parse(replyBytes.toString('utf8'));
  assert.equal(reply.decision, 'answers');
  assert.equal(typeof reply.createdAt, 'string');
  assert.equal(reply.intent.basisDigest, pending.basisDigest);
  assert.equal(reply.intent.payloadDigest, null);
  assert.equal(attempted.nativeGoal.replyHistory.entries[0].notification, 'send-attempted');
  assert.equal(replyBytes.includes(Buffer.from('Keep the original behavior.')), false);

  f.request(1702, 'item/tool/requestUserInput', {
    turnId: 'native-question',
    itemId: 'second-question',
    questions: [{ id: 'followup', header: 'Behavior', question: 'Any remaining clarification?' }],
  });
  const unanswered = await untilGoal(async () => {
    const view = await manager.inspect('change', id);
    return view.nativeGoal.pending.length === 2 ? view : null;
  });
  assert.equal(unanswered.pendingRequests, 2);
  assert.equal(unanswered.state, 'awaiting-decision');

  // A client can observe the completed goal without receiving turn/completed.
  // Keep that missing notification explicit so the live request originals remain.
  f.state.turns = [nativeTurn('native-question')];
  f.state.active = false;
  f.state.goal = { ...f.state.goal, status: 'complete', updatedAt: f.state.goal.updatedAt + 1 };
  f.event('thread/goal/updated', { threadId: f.state.threadId, goal: f.state.goal });
  const complete = await untilGoal(async () => {
    const view = await manager.inspect('change', id);
    return view.nativeState === 'complete' &&
      view.nativeGoal.observation?.thread.status.type === 'idle'
      ? view
      : null;
  });
  assert.equal(complete.state, 'awaiting-review');
  assert.equal(complete.pendingRequests, 0);
  assert.equal(complete.advancing, false);
  assert.deepEqual(
    complete.nativeGoal.pending.map((row) => row.replyState),
    ['attempted', 'unanswered'],
  );
  assert.ok((await readFile(join(directory, replies[0]))).equals(replyBytes));
  assert.match(complete.message, /business acceptance is not inferred/);
  await assert.rejects(
    () =>
      manager.reply('change', id, {
        requestDigest: waiting.requestDigest,
        request: pending.request,
        turn: pending.turn,
        basisDigest: pending.basisDigest,
        answers: { business: 'Keep the original behavior.' },
      }),
    /already unconfirmed|unavailable|answered/,
  );

  f.state.beforeCall = async ({ message, send }) => {
    if (message.method !== 'thread/read') return false;
    send({
      thread: {
        id: f.state.threadId,
        cwd: f.state.cwd,
        status: { type: 'notLoaded' },
        canAcceptDirectInput: true,
      },
    });
    return true;
  };
  const unloaded = await manager.observe('change', id);
  assert.equal(unloaded.nativeGoal.observation.thread.status.type, 'notLoaded');
  assert.equal(unloaded.state, 'awaiting-review');
  assert.equal(unloaded.pendingRequests, 0);
  assert.equal(unloaded.nativeGoal.pending.length, 2);
  f.state.rejectGoalGet = true;
  const unknown = await manager.observe('change', id);
  assert.equal(
    unknown.state,
    'unknown',
    'failed native read does not become a terminal review state',
  );
  assert.equal(f.calls.filter((call) => call.method === 'thread/start').length, 1);
  assert.equal(f.calls.filter((call) => call.method === 'thread/goal/set').length, 1);
  assert.equal(
    f.calls.some((call) => ['turn/start', 'thread/resume'].includes(call.method)),
    false,
  );
});
