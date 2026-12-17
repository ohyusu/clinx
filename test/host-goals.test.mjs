import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { put } from './helpers.mjs';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import {
  hostGoalPath,
  readHostGoal,
  readGoalJson,
  hostGoalTurnRecordSchema,
  retainGoalObservation,
} from '../dist/host-goal-records.js';
import { canonical, sha256 } from '../dist/files.js';

const task = 'change';
const methodCalls = (f, method) => f.calls.filter((message) => message.method === method);
const goalStarts = (f) =>
  methodCalls(f, 'thread/goal/set').filter((message) => message.params.objective !== undefined);
const noWorkReplay = (f) =>
  assert.equal(
    f.calls.filter((message) =>
      ['turn/start', 'thread/resume', 'thread/goal/clear'].includes(message.method),
    ).length,
    0,
  );

async function setup(t, options = {}) {
  let bridge;
  // Hooks run in registration order: finish observer writes before deleting its workspace.
  t.after(() => bridge?.detach());
  const host = await nativeGoalFixture(t, options);
  bridge = await reviewHostGoals(host.root, host.socket, options.allowCreate ?? true);
  const id = randomUUID();
  const input = {
    id,
    source: 'main',
    locale: 'en',
    objective: 'Deliver the authorized local change with evidence.',
    handoff: 'Original requirement: preserve all user constraints.\nDo not publish or deploy.\n',
    contextDigest: sha256('original-context'),
    taskDigest: sha256('original-task'),
    ...options.input,
  };
  const directory = join(host.root, hostGoalPath(task, id));
  return { ...host, bridge, id, input, directory };
}
async function prepared(f, controls) {
  const view = await f.bridge.prepare(task, f.input, controls);
  assert.equal(view.state, 'prepared', view.nativeIssue);
  return {
    id: f.id,
    requestDigest: view.requestDigest,
    policyDigest: view.policyDigest,
  };
}
async function start(f, controls) {
  const input = await prepared(f);
  const view = await f.bridge.start(task, input, controls);
  return { input, view };
}
async function observed(f) {
  return f.bridge.observe(task, f.id);
}

test('intentional observer detach preserves a verified observation when a refresh is in flight', async (t) => {
  const f = await setup(t);
  await start(f);
  f.state.goal = {
    ...f.state.goal,
    status: 'complete',
    tokensUsed: 12345,
    timeUsedSeconds: 4000,
    updatedAt: f.state.goal.updatedAt + 1,
  };
  f.state.active = false;
  f.state.turns = [nativeTurn('completed-before-detach')];
  const verified = await observed(f);
  assert.equal(verified.state, 'complete');
  assert.equal(verified.observation.goal.tokensUsed, 12345);
  let reading = false;
  f.state.beforeCall = ({ message }) => {
    if (message.method !== 'thread/read') return false;
    reading = true;
    return true; // Hold the read until the observer explicitly closes its connection.
  };
  f.event('thread/goal/updated', { threadId: f.state.threadId, goal: f.state.goal });
  await untilGoal(() => reading);
  const headPath = join(f.directory, 'head.json');
  const originalHead = await readFile(headPath);
  await f.bridge.detach();
  assert.deepEqual(await readFile(headPath), originalHead);
  const retained = await f.bridge.inspect(task, f.id);
  assert.equal(retained.connected, false);
  assert.equal(retained.state, 'complete');
  assert.equal(retained.nativeIssue, null);
  assert.equal(retained.observation.goal.tokensUsed, 12345);
  assert.equal(retained.observation.goal.timeUsedSeconds, 4000);
  assert.equal(goalStarts(f).length, 1);
  noWorkReplay(f);
});

test('a changed pending-request original prevents an approval response', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  f.request('pending-original', 'item/fileChange/requestApproval', {
    turnId: 'original-approval-turn',
    itemId: 'file-change',
    grantRoot: f.root,
  });
  await untilGoal(async () => (await f.bridge.inspect(task, f.id)).pending.length);
  const basisDigest = (await f.bridge.inspect(task, f.id)).pending[0].basisDigest;
  const { readdir } = await import('node:fs/promises');
  const file = await untilGoal(async () => {
    const files = await readdir(f.directory);
    const selected = files.find((name) => name.startsWith('pending-'));
    return selected ?? null;
  });
  await put(join(f.directory, file), '{}');
  await assert.rejects(
    f.bridge.reply(task, f.id, {
      requestDigest: current.requestDigest,
      request: JSON.stringify('pending-original'),
      basisDigest,
      turn: 'original-approval-turn',
      decision: 'accept',
    }),
  );
  assert.equal(
    f.calls.some((message) => message.id === 'pending-original' && message.result),
    false,
  );
});

test('a different native endpoint cannot observe or stop retained work even when its thread and goal match', async (t) => {
  const f = await setup(t);
  await start(f);
  const original = await observed(f);
  await f.bridge.detach();
  const other = await nativeGoalFixture(t, {
    root: f.root,
    state: {
      threadId: f.state.threadId,
      cwd: f.state.cwd,
      goal: structuredClone(f.state.goal),
      active: true,
    },
  });
  const reopened = await reviewHostGoals(f.root, other.socket, true);
  t.after(() => reopened.detach());
  assert.equal((await reopened.inspect(task, f.id)).requestDigest, original.requestDigest);
  await assert.rejects(reopened.observe(task, f.id), /original native endpoint changed/);
  await assert.rejects(
    reopened.pause(task, {
      id: f.id,
      requestDigest: original.requestDigest,
      goalIdentityDigest: original.goalIdentityDigest,
    }),
    /original native endpoint changed/,
  );
  assert.equal(other.calls.length, 0, 'wrong endpoint receives no initialize, read or mutation');
  assert.equal(
    (await readHostGoal(f.root, task, f.id)).goalIdentityDigest,
    original.goalIdentityDigest,
  );
});

test('an observation whose retained socket identity differs is unknown even with a matching content hash', async (t) => {
  const f = await setup(t);
  await start(f);
  await observed(f);
  await f.bridge.detach();
  const headPath = join(f.directory, 'head.json');
  const head = JSON.parse(await readFile(headPath, 'utf8'));
  const observationPath = join(f.directory, head.file);
  const observation = JSON.parse(await readFile(observationPath, 'utf8'));
  observation.socket.ino += 1;
  const bytes = JSON.stringify(observation);
  await put(observationPath, bytes);
  await put(headPath, JSON.stringify({ ...head, digest: sha256(bytes) }));
  const damaged = await readHostGoal(f.root, task, f.id);
  assert.equal(damaged.state, 'unknown');
  assert.match(damaged.nativeIssue, /unavailable, changed, or inconsistent/);
  assert.equal(damaged.turns.length, 0);
});

test('a pending native request ID reused for a different method cannot be answered after observation', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  const params = {
    turnId: 'conflicted-turn',
    itemId: 'conflicted-item',
    command: 'local-check',
    cwd: f.root,
  };
  f.request('same-pending-id', 'item/commandExecution/requestApproval', params);
  await untilGoal(async () => (await f.bridge.inspect(task, f.id)).pending.length);
  f.request('same-pending-id', 'item/fileChange/requestApproval', params);
  await untilGoal(async () => (await f.bridge.inspect(task, f.id)).nativeIssue);
  const after = await observed(f);
  assert.equal(after.pending[0].canReply, false);
  await assert.rejects(
    f.bridge.reply(task, f.id, {
      requestDigest: current.requestDigest,
      request: JSON.stringify('same-pending-id'),
      basisDigest: after.pending[0].basisDigest,
      turn: 'conflicted-turn',
      decision: 'accept',
    }),
  );
  assert.equal(
    f.calls.some((message) => message.id === 'same-pending-id' && message.result),
    false,
  );
});

test('reused native request IDs require the newly reviewed basis and retained replies cannot be replayed', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  const params = {
    turnId: 'reused-turn',
    itemId: 'reused-item',
    command: 'original-check',
    cwd: f.root,
  };
  const send = (value) => f.request('reused-id', 'item/commandExecution/requestApproval', value);
  const pending = () =>
    untilGoal(async () => (await f.bridge.inspect(task, f.id)).pending[0] ?? null);
  const resolved = async () => {
    f.event('serverRequest/resolved', { threadId: f.state.threadId, requestId: 'reused-id' });
    await untilGoal(async () => !(await f.bridge.inspect(task, f.id)).pending.length);
  };
  send(params);
  const first = await pending();
  await resolved();
  send({ ...params, command: 'new-reviewed-check' });
  const second = await pending();
  assert.notEqual(second.basisDigest, first.basisDigest);
  const reply = {
    requestDigest: current.requestDigest,
    request: second.request,
    turn: second.turn,
    decision: 'accept',
  };
  await assert.rejects(f.bridge.reply(task, f.id, reply), /basisDigest/);
  await assert.rejects(
    f.bridge.reply(task, f.id, { ...reply, basisDigest: first.basisDigest }),
    /basis changed/,
  );
  assert.equal(f.calls.filter((x) => x.id === 'reused-id' && x.result).length, 0);
  assert.equal((await f.bridge.inspect(task, f.id)).replyHistory.entries.length, 0);
  await f.bridge.reply(task, f.id, { ...reply, basisDigest: second.basisDigest });
  await untilGoal(() => f.calls.find((x) => x.id === 'reused-id' && x.result));
  await resolved();
  send({ ...params, command: 'new-reviewed-check' });
  const repeated = await pending();
  assert.equal(repeated.basisDigest, second.basisDigest);
  assert.equal(repeated.canReply, false);
  assert.equal(repeated.continuation.notification, 'send-attempted');
  await assert.rejects(
    f.bridge.reply(task, f.id, { ...reply, basisDigest: second.basisDigest }),
    /recorded|unconfirmed|unavailable/,
  );
  assert.equal(f.calls.filter((x) => x.id === 'reused-id' && x.result).length, 1);
  noWorkReplay(f);
});

test('local dispatch claim survives interruption before send and remains historical after reconnect', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  f.request('claim-before-send', 'item/commandExecution/requestApproval', {
    turnId: 'claim-turn',
    itemId: 'claim-item',
    command: 'local-check',
    cwd: f.root,
  });
  const pending = await untilGoal(
    async () => (await f.bridge.inspect(task, f.id)).pending[0] ?? null,
  );
  const input = {
    requestDigest: current.requestDigest,
    request: pending.request,
    turn: pending.turn,
    basisDigest: pending.basisDigest,
    decision: 'decline',
  };
  let guards = 0;
  await assert.rejects(
    f.bridge.reply(task, f.id, input, {
      beforeSend: async () => {
        if (++guards === 3) throw new Error('fixture interrupted before external send');
      },
    }),
    /interrupted before external send/,
  );
  assert.equal(guards, 3);
  assert.equal(f.calls.filter((x) => x.id === 'claim-before-send' && x.result).length, 0);
  const live = await f.bridge.inspect(task, f.id);
  const retained = live.replyHistory.entries[0];
  assert.equal(retained.notification, 'send-attempted');
  assert.equal(retained.localClaim, 'claimed');
  assert.equal(retained.nativeClaim, 'unknown');
  assert.equal(retained.execution, 'not-observed');
  assert.equal(live.pending[0].canReply, false);
  await assert.rejects(f.bridge.reply(task, f.id, input), /unavailable|unconfirmed|recorded/);
  await f.bridge.detach();
  const reopened = await reviewHostGoals(f.root, f.socket, true);
  t.after(() => reopened.detach());
  const cold = await reopened.inspect(task, f.id);
  assert.deepEqual(cold.replyHistory.entries, [retained]);
  assert.equal(cold.connected, false);
  assert.equal(cold.pending.length, 0);
  const calls = f.calls.length;
  await assert.rejects(reopened.reply(task, f.id, input), /No matching connected/);
  assert.equal(f.calls.length, calls);
  const claim = (await readdir(f.directory)).find((x) => x.startsWith('dispatch-reply-'));
  assert.ok(claim);
  const original = await readFile(join(f.directory, claim));
  await writeFile(join(f.directory, claim), '{"private":"not-visible"}');
  const damaged = await reopened.inspect(task, f.id);
  assert.equal(damaged.replyHistory.entries.length, 0);
  assert.equal(damaged.replyHistory.issues, 1);
  assert.doesNotMatch(JSON.stringify(damaged.replyHistory), /not-visible/);
  await writeFile(join(f.directory, claim), original);
  assert.deepEqual((await reopened.inspect(task, f.id)).replyHistory.entries, [retained]);
  noWorkReplay(f);
});

test('a goal change during the last reply guard prevents approval after a reply reservation', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  f.request('last-guard', 'item/commandExecution/requestApproval', {
    turnId: 'last-guard-turn',
    itemId: 'command',
    command: 'local-check',
    cwd: f.root,
  });
  await untilGoal(async () => (await f.bridge.inspect(task, f.id)).pending.length);
  const basisDigest = (await f.bridge.inspect(task, f.id)).pending[0].basisDigest;
  let guards = 0;
  await assert.rejects(
    f.bridge.reply(
      task,
      f.id,
      {
        requestDigest: current.requestDigest,
        request: JSON.stringify('last-guard'),
        basisDigest,
        turn: 'last-guard-turn',
        decision: 'accept',
      },
      {
        beforeSend: async () => {
          if (++guards !== 2) return;
          f.state.goal = { ...f.state.goal, objective: 'A different user goal.' };
          f.event('thread/goal/updated', { threadId: f.state.threadId, goal: f.state.goal });
          await untilGoal(async () => (await f.bridge.inspect(task, f.id)).nativeIssue);
        },
      },
    ),
    /resolved or changed/,
  );
  assert.equal(guards, 2);
  assert.equal(
    f.calls.some((message) => message.id === 'last-guard' && message.result),
    false,
  );
  const view = await f.bridge.inspect(task, f.id);
  assert.equal(view.pending[0].replyState, 'attempted');
  assert.equal(view.pending[0].canReply, false);
  assert.equal(view.pending[0].continuation.notification, 'not-attempted');
  assert.equal(view.pending[0].continuation.localClaim, 'none');
  assert.equal(view.pending[0].continuation.nativeClaim, 'unknown');
});

test('dedicated native goal is submitted once, omits arbitrary execution budgets, and retains more than three native turns', async (t) => {
  const f = await setup(t, { input: { handoff: '完整原始要求必须保留。\n'.repeat(3000) } });
  assert.equal(f.calls.length, 0, 'factory is local identity validation only');
  let policy;
  const prep = await f.bridge.prepare(task, f.input, {
    afterCreate: async (value) => {
      policy = value;
    },
  });
  assert.equal(prep.state, 'prepared');
  assert.equal(policy.model, 'fixture-model');
  assert.equal(methodCalls(f, 'thread/start').length, 1);
  assert.equal(goalStarts(f).length, 0, 'session preparation is not model work');
  assert.equal((await f.bridge.prepare(task, f.input)).requestDigest, prep.requestDigest);
  assert.equal(
    methodCalls(f, 'thread/start').length,
    1,
    'same operation never recreates its thread',
  );
  const original = await readFile(join(f.directory, 'handoff.md'), 'utf8');
  assert.equal(original, f.input.handoff);
  assert.equal(prep.inputDigest, sha256(canonical(f.input)));
  assert.match(prep.request.objective, new RegExp(sha256(f.input.handoff)));
  assert.ok(Array.from(prep.request.objective).length <= 4000);
  const input = { id: f.id, requestDigest: prep.requestDigest, policyDigest: prep.policyDigest };
  await f.bridge.start(task, input);
  const firstSet = goalStarts(f)[0].params;
  assert.equal(firstSet.origin, 'user');
  assert.equal(Object.hasOwn(firstSet, 'tokenBudget'), false);
  assert.equal(firstSet.threadId, prep.threadId);
  assert.deepEqual(methodCalls(f, 'thread/start')[0].params, {
    cwd: f.state.cwd,
    ephemeral: false,
  });
  assert.equal(methodCalls(f, 'initialize')[0].params.capabilities.experimentalApi, true);
  const turns = Array.from({ length: 7 }, (_, index) =>
    nativeTurn('native-' + (7 - index), 'completed', 'Original result ' + index),
  );
  f.complete(turns);
  const complete = await untilGoal(async () => {
    const view = await f.bridge.inspect(task, f.id);
    return view.state === 'complete' && view.turns.length === 7 && view.historyComplete
      ? view
      : null;
  });
  assert.equal(complete.goal.timeUsedSeconds, 4000, 'native work can exceed twenty minutes');
  assert.equal(complete.turns.length, 7, 'native work is not stopped after three turns');
  assert.equal(complete.historyComplete, true);
  assert.equal(complete.historyIssue, null);
  assert.equal(complete.submission, 'acknowledged');
  assert.equal(complete.goal.tokenBudget, null);
  assert.equal(Object.hasOwn(complete.request, 'limits'), false);
  const ref = complete.turns[0];
  const record = hostGoalTurnRecordSchema.parse(
    await readGoalJson(f.root, join(hostGoalPath(task, f.id), ref.file), 1024 * 1024),
  );
  assert.equal(record.source, 'native-goal-history');
  assert.equal(record.requestDigest, complete.requestDigest);
  assert.equal(record.goalIdentityDigest, complete.goalIdentityDigest);
  assert.deepEqual(record.turn, turns[0]);
  assert.equal(sha256(await readFile(join(f.directory, ref.file))), ref.digest);
  // Finish the event-driven observer before measuring the independent archive reader.
  await f.bridge.detach();
  assert.equal(f.state.goal.status, 'complete');
  const reopened = await reviewHostGoals(f.root, f.socket, false);
  t.after(() => reopened.detach());
  assert.equal((await reopened.observe(task, f.id)).state, 'complete');
  const before = f.calls.length;
  assert.equal((await reopened.inspect(task, f.id)).state, 'complete');
  assert.equal(f.calls.length, before, 'inspection is a pure archive read');
  await reopened.start(task, input);
  assert.equal(goalStarts(f).length, 1);
  noWorkReplay(f);
});

for (const [name, options, expected, sent] of [
  ['optional user token budget', { input: { tokenBudget: 5000 } }, 5000, 5000],
  ['existing host token policy', { state: { hostTokenBudget: 9000 } }, 9000, undefined],
]) {
  test(name + ' retains native semantics without an added default', async (t) => {
    const f = await setup(t, options);
    await start(f);
    const view = await observed(f);
    assert.equal(view.goal.tokenBudget, expected);
    assert.equal(goalStarts(f)[0].params.tokenBudget, sent);
    noWorkReplay(f);
  });
}

test('disabled preparation and a revoked pre-send guard do not create native work', async (t) => {
  const f = await setup(t, { allowCreate: false });
  await assert.rejects(f.bridge.prepare(task, f.input), /disabled/);
  assert.equal(f.calls.length, 0);
  const g = await setup(t);
  await assert.rejects(
    g.bridge.prepare(task, g.input, {
      beforeSend: async () => {
        throw new Error('revoked');
      },
    }),
    /revoked/,
  );
  assert.equal(g.calls.length, 0);
});

test('actual creation policy is checked before goal submission and retained without override', async (t) => {
  const f = await setup(t, {
    state: {
      nativePolicy: {
        model: 'fixture-model',
        modelProvider: 'fixture',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandbox: { type: 'readOnly' },
      },
    },
  });
  const result = await f.bridge.prepare(task, f.input, {
    afterCreate: async (policy) => {
      assert.equal(policy.sandbox.type, 'readOnly');
      throw new Error('not writable');
    },
  });
  assert.equal(result.state, 'unknown');
  assert.equal(result.nativePolicy.sandbox.type, 'readOnly');
  assert.equal(goalStarts(f).length, 0);
  assert.equal(
    f.calls.some((message) => message.method === 'thread/settings/update'),
    false,
  );
  assert.match(result.nativeIssue, /stopped at host-policy/);
  assert.match(result.nativeIssue, /session creation was acknowledged/);
  assert.match(result.nativeIssue, /No native Goal was submitted/);
  assert.doesNotMatch(result.nativeIssue, /not writable|private-native/);
});

test('an omitted optional goal and an explicit null both prepare the original native session', async (t) => {
  for (const omitted of [false, true])
    await t.test(omitted ? 'omitted' : 'null', async (t) => {
      const f = await setup(t, {
        beforeCall({ message, send }) {
          if (message.method !== 'thread/goal/get') return false;
          send(omitted ? {} : { goal: null });
          return true;
        },
      });
      const view = await f.bridge.prepare(task, f.input);
      assert.equal(view.state, 'prepared', view.nativeIssue);
      assert.equal(view.goal, null);
      assert.equal(view.threadId, f.state.threadId);
      assert.equal(methodCalls(f, 'thread/start').length, 1);
      assert.equal(goalStarts(f).length, 0);
      noWorkReplay(f);
    });
});

test('lost session creation acknowledgement never creates a second thread or submits a goal', async (t) => {
  const f = await setup(t, { state: { dropThreadAck: true } });
  const result = await f.bridge.prepare(task, f.input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.threadId, null);
  assert.match(result.nativeIssue, /stopped at thread-start/);
  assert.match(result.nativeIssue, /creation was attempted but remains unconfirmed/);
  assert.match(result.nativeIssue, /No native Goal was submitted/);
  await f.bridge.prepare(task, f.input);
  assert.equal(methodCalls(f, 'thread/start').length, 1);
  assert.equal(goalStarts(f).length, 0);
});

test('lost goal acknowledgement is resolved by exact native observation without resubmission', async (t) => {
  const f = await setup(t, { state: { dropGoalAck: true } });
  const { input, view } = await start(f);
  assert.equal(view.state, 'unknown');
  assert.equal(view.submission, 'attempted');
  const diagnostic = await readFile(join(f.directory, 'start-issue.json'));
  const recovered = await observed(f);
  assert.equal(recovered.state, 'active');
  assert.equal(recovered.goalAck, null);
  assert.ok(recovered.goalAnchor);
  assert.equal(recovered.submission, 'observed');
  assert.deepEqual(await readFile(join(f.directory, 'start-issue.json')), diagnostic);
  await f.bridge.start(task, input);
  assert.equal(goalStarts(f).length, 1);
  noWorkReplay(f);
});

test('a rejected goal feature is an observed capability gap, never a replay or fallback turn', async (t) => {
  const f = await setup(t, { state: { rejectGoalGet: true } });
  const view = await f.bridge.prepare(task, f.input);
  assert.equal(view.state, 'unknown');
  assert.equal(goalStarts(f).length, 0);
  assert.match(view.nativeIssue, /stopped at goal-inspection/);
  assert.match(view.nativeIssue, /thread\/goal\/get, code -32601/);
  assert.match(view.nativeIssue, /session creation was acknowledged/);
  assert.match(view.nativeIssue, /No native Goal was submitted/);
  assert.doesNotMatch(JSON.stringify(view.nativeIssue), /private-native-diagnostic/);
  const issue = JSON.parse(await readFile(join(f.directory, 'prepare-issue.json'), 'utf8'));
  assert.equal(issue.issue, view.nativeIssue);
  await f.bridge.prepare(task, f.input);
  assert.equal(methodCalls(f, 'thread/start').length, 1);
  noWorkReplay(f);
});

test('an invalid native goal response retains only its safe phase and field diagnostic', async (t) => {
  const f = await setup(t, {
    beforeCall({ message, send }) {
      if (message.method !== 'thread/goal/get') return false;
      send({ goal: 'private-native-response-containing-user-data' });
      return true;
    },
  });
  const view = await f.bridge.prepare(task, f.input);
  assert.equal(view.state, 'unknown');
  assert.match(view.nativeIssue, /stopped at goal-inspection/);
  assert.match(view.nativeIssue, /goal \(invalid_type\)/);
  assert.doesNotMatch(view.nativeIssue, /private-native-response|user-data/);
  assert.equal(goalStarts(f).length, 0);
  noWorkReplay(f);
});

test('another goal appearing on the dedicated thread is not overwritten at start', async (t) => {
  const f = await setup(t);
  const input = await prepared(f);
  f.state.goal = {
    threadId: f.state.threadId,
    objective: 'A human changed this thread.',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 2,
    updatedAt: 2,
  };
  const before = structuredClone(f.state.goal);
  const view = await f.bridge.start(task, input);
  assert.equal(view.state, 'unknown');
  assert.deepEqual(f.state.goal, before);
  assert.equal(goalStarts(f).length, 0);
  noWorkReplay(f);
});

test('authorization is rechecked at actual goal dispatch and an abort never sends model work', async (t) => {
  const f = await setup(t);
  const input = await prepared(f);
  const controller = new AbortController();
  controller.abort();
  const view = await f.bridge.start(task, input, { signal: controller.signal });
  assert.equal(view.state, 'unknown');
  assert.equal(goalStarts(f).length, 0);
});

test('foreign thread metadata cannot poison the retained original or prevent a later safe read', async (t) => {
  const f = await setup(t);
  await start(f);
  await observed(f);
  const original = f.state.threadId;
  f.state.threadId = randomUUID();
  const wrong = await observed(f);
  assert.equal(wrong.state, 'unknown');
  assert.equal(wrong.goal, null);
  assert.ok(wrong.nativeIssue);
  f.state.threadId = original;
  const recovered = await observed(f);
  assert.equal(recovered.state, 'active', recovered.nativeIssue);
  assert.equal(goalStarts(f).length, 1);
});

test('goal disappearance does not fall back to a stale active acknowledgement', async (t) => {
  const f = await setup(t);
  await start(f);
  await observed(f);
  f.state.goal = null;
  const result = await observed(f);
  assert.equal(result.state, 'unknown');
  assert.equal(result.goal, null);
  assert.ok(result.goalAck);
  noWorkReplay(f);
});

test('an observed goal anchor survives a failed read and rejects a replacement with identical text', async (t) => {
  const f = await setup(t, { state: { dropGoalAck: true } });
  await start(f);
  const first = await observed(f);
  f.state.rejectRead = true;
  assert.equal((await observed(f)).state, 'unknown');
  f.state.rejectRead = false;
  f.state.goal = { ...f.state.goal, createdAt: first.goal.createdAt + 1 };
  const replaced = await observed(f);
  assert.equal(replaced.state, 'unknown');
  assert.equal(replaced.goalAnchor.goal.createdAt, first.goal.createdAt);
  assert.equal(goalStarts(f).length, 1);
});

test('malformed history cannot claim a complete history or hide a repeated cursor', async (t) => {
  const f = await setup(t);
  await start(f);
  await observed(f);
  f.state.pages = [
    { data: [nativeTurn('first')], nextCursor: 'page-1' },
    { data: [nativeTurn('second')], nextCursor: 'page-1' },
  ];
  const result = await observed(f);
  assert.equal(result.state, 'active', 'goal lifecycle remains a separate native fact');
  assert.equal(result.historyComplete, false);
  assert.ok(result.historyIssue);
  assert.equal(
    result.turns.some((turn) => turn.turnId === 'second'),
    false,
  );
  noWorkReplay(f);
});

test('damaged original handoff prevents goal dispatch and damaged native output prevents promotion', async (t) => {
  const f = await setup(t);
  const input = await prepared(f);
  await put(join(f.directory, 'handoff.md'), 'tampered source');
  await assert.rejects(f.bridge.start(task, input), /unavailable|changed/);
  assert.equal(goalStarts(f).length, 0);
  const g = await setup(t);
  await start(g);
  g.complete([nativeTurn('terminal', 'completed', 'complete original output')]);
  const complete = await untilGoal(async () => {
    const view = await g.bridge.inspect(task, g.id);
    return view.turns.length ? view : null;
  });
  await put(join(g.directory, complete.turns[0].file), '{}');
  const damaged = await readHostGoal(g.root, task, g.id);
  assert.equal(damaged.state, 'unknown');
  assert.ok(damaged.nativeIssue);
});

test('explicit stop pauses future continuation before interrupting the exact current native turn', async (t) => {
  const f = await setup(t, {
    state: { initialTurns: [nativeTurn('running-original', 'inProgress')] },
  });
  await start(f);
  const active = await observed(f);
  const stopped = await f.bridge.pause(task, {
    id: f.id,
    requestDigest: active.requestDigest,
    goalIdentityDigest: active.goalIdentityDigest,
  });
  assert.equal(stopped.goal.status, 'paused');
  assert.equal(stopped.stopCheck.state, 'confirmed', stopped.nativeIssue);
  assert.equal(stopped.state, 'paused');
  const pauseIndex = f.calls.findIndex(
    (message) => message.method === 'thread/goal/set' && message.params.status === 'paused',
  );
  const interruptIndex = f.calls.findIndex((message) => message.method === 'turn/interrupt');
  assert.ok(pauseIndex >= 0 && interruptIndex > pauseIndex);
  assert.equal(f.calls[interruptIndex].params.turnId, 'running-original');
  assert.equal(methodCalls(f, 'turn/interrupt').length, 1);
  noWorkReplay(f);
});

test('an unconfirmed interrupt retains a paused goal and an unresolved stop until the turn is observed idle', async (t) => {
  const f = await setup(t, {
    state: {
      initialTurns: [nativeTurn('still-running', 'inProgress')],
      dropInterrupt: true,
    },
  });
  await start(f);
  const active = await observed(f);
  const uncertain = await f.bridge.pause(task, {
    id: f.id,
    requestDigest: active.requestDigest,
    goalIdentityDigest: active.goalIdentityDigest,
  });
  assert.equal(uncertain.goal.status, 'paused');
  assert.equal(uncertain.stopCheck.state, 'unresolved');
  assert.equal(uncertain.state, 'unknown');
  f.state.active = false;
  f.state.turns[0].status = 'interrupted';
  const stopped = await observed(f);
  assert.equal(stopped.stopCheck.state, 'confirmed');
  assert.equal(methodCalls(f, 'turn/interrupt').length, 1);
});

test('a changed native goal cannot be paused using the earlier goal identity', async (t) => {
  const f = await setup(t);
  await start(f);
  const original = await observed(f);
  f.state.goal = { ...f.state.goal, objective: 'Another human-owned goal.' };
  await assert.rejects(
    f.bridge.pause(task, {
      id: f.id,
      requestDigest: original.requestDigest,
      goalIdentityDigest: original.goalIdentityDigest,
    }),
    /changed/,
  );
  assert.equal(
    methodCalls(f, 'thread/goal/set').filter((call) => call.params.status === 'paused').length,
    0,
  );
  assert.equal(methodCalls(f, 'turn/interrupt').length, 0);
});

test('native questions retain exact provenance and a single attempted reply without retaining private answers', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  f.request(71, 'item/tool/requestUserInput', {
    turnId: 'question-turn',
    itemId: 'question-item',
    questions: [
      { id: 'choice', header: 'Choice', question: 'Which local artifact should be delivered?' },
    ],
  });
  const waiting = await untilGoal(async () => {
    const value = await f.bridge.inspect(task, f.id);
    return value.pending.length ? value : null;
  });
  assert.equal(waiting.pending[0].request, '71');
  assert.equal(waiting.pending[0].turn, 'question-turn');
  assert.equal(waiting.pending[0].canReply, true);
  const reply = {
    requestDigest: current.requestDigest,
    request: '71',
    turn: 'question-turn',
    basisDigest: waiting.pending[0].basisDigest,
    answers: { choice: 'private-user-answer-do-not-archive' },
  };
  const sent = await f.bridge.reply(task, f.id, reply);
  assert.equal(sent.pending[0].replyState, 'attempted');
  assert.equal(sent.pending[0].canReply, false);
  await untilGoal(() => f.calls.find((message) => message.id === 71 && message.result) ?? null);
  assert.deepEqual(f.calls.find((message) => message.id === 71 && message.result).result, {
    answers: { choice: { answers: ['private-user-answer-do-not-archive'] } },
  });
  await assert.rejects(f.bridge.reply(task, f.id, reply), /answered|unconfirmed/);
  const replies = f.calls.filter((message) => message.id === 71 && message.result);
  assert.equal(replies.length, 1);
  const { readdir } = await import('node:fs/promises');
  for (const file of (await readdir(f.directory)).filter((file) => file.startsWith('reply-')))
    assert.doesNotMatch(await readFile(join(f.directory, file), 'utf8'), /private-user-answer/);
});

test('unknown native request kinds are declined by protocol capability and never grant permissions', async (t) => {
  const f = await setup(t);
  await start(f);
  await observed(f);
  f.request(72, 'item/permissions/requestApproval', {
    turnId: 'unsafe',
    permissions: { all: true },
  });
  const response = await untilGoal(
    () => f.calls.find((message) => message.id === 72 && message.error) ?? null,
  );
  assert.equal(response.error.code, -32601);
  assert.equal((await f.bridge.inspect(task, f.id)).pending.length, 0);
  assert.equal(
    f.calls.some((message) => message.id === 72 && message.result),
    false,
  );
});

test('revoked reply authority does not answer native approval or persist a success receipt', async (t) => {
  const f = await setup(t);
  await start(f);
  const current = await observed(f);
  f.request('approve-one', 'item/commandExecution/requestApproval', {
    turnId: 'approval-turn',
    itemId: 'cmd',
    command: 'trusted-local-check',
    cwd: f.root,
  });
  await untilGoal(async () => (await f.bridge.inspect(task, f.id)).pending.length);
  await assert.rejects(
    f.bridge.reply(
      task,
      f.id,
      {
        requestDigest: current.requestDigest,
        request: JSON.stringify('approve-one'),
        basisDigest: (await f.bridge.inspect(task, f.id)).pending[0].basisDigest,
        turn: 'approval-turn',
        decision: 'accept',
      },
      {
        beforeSend: async () => {
          throw new Error('authorization revoked');
        },
      },
    ),
    /revoked/,
  );
  assert.equal(
    f.calls.some((message) => message.id === 'approve-one' && message.result),
    false,
  );
});

test('detaching and reopening only observes retained native work and never resumes, clears or pauses it', async (t) => {
  const f = await setup(t);
  await start(f);
  const first = await observed(f);
  await f.bridge.detach();
  assert.equal(f.state.goal.status, 'active');
  const count = f.calls.length;
  const reopened = await reviewHostGoals(f.root, f.socket, true);
  t.after(() => reopened.detach());
  assert.equal((await reopened.inspect(task, f.id)).goalIdentityDigest, first.goalIdentityDigest);
  assert.equal(f.calls.length, count);
  f.state.turns = [nativeTurn('continued-without-ui')];
  const after = await reopened.observe(task, f.id);
  assert.equal(after.turns[0].turnId, 'continued-without-ui');
  assert.equal(goalStarts(f).length, 1);
  noWorkReplay(f);
});

test('simultaneous start and immediate stop serialize without duplicate goal submission or observer rejection', async (t) => {
  const f = await setup(t, { state: { initialTurns: [nativeTurn('fifo-turn', 'inProgress')] } });
  const input = await prepared(f);
  const [first, same] = await Promise.all([
    f.bridge.start(task, input),
    f.bridge.start(task, input),
  ]);
  assert.equal(first.requestDigest, same.requestDigest);
  const stopped = await f.bridge.pause(task, {
    id: f.id,
    requestDigest: first.requestDigest,
    goalIdentityDigest: first.goalIdentityDigest,
  });
  assert.equal(stopped.stopCheck.state, 'confirmed', stopped.nativeIssue);
  assert.equal(goalStarts(f).length, 1);
  assert.equal(methodCalls(f, 'turn/interrupt').length, 1);
});

test('a native turn started after the first goal observation refreshes its exact active history without dispatching work', async (t) => {
  const f = await setup(t, { state: { notifyGoal: false } });
  await start(f);
  const first = await observed(f);
  assert.equal(first.nativeIssue, null);
  assert.deepEqual(first.turns, []);
  const active = nativeTurn('late-native-turn', 'inProgress', 'Native work is underway');
  f.state.turns = [active];
  f.event('turn/started', { threadId: f.state.threadId, turn: active });
  const current = await untilGoal(async () => {
    const view = await f.bridge.inspect(task, f.id);
    return view.turns.some((turn) => turn.turnId === active.id) ? view : null;
  });
  assert.equal(current.requestDigest, first.requestDigest);
  assert.equal(current.threadId, first.threadId);
  assert.equal(current.goalIdentityDigest, first.goalIdentityDigest);
  assert.equal(current.turns[0].state, 'inProgress');
  assert.equal(current.nativeIssue, null);
  assert.equal(goalStarts(f).length, 1);
  assert.equal(methodCalls(f, 'thread/start').length, 1);
  noWorkReplay(f);
});

test('read-only mode after a known goal cannot silently load an unloaded native thread', async (t) => {
  const f = await setup(t);
  await start(f);
  await observed(f);
  await f.bridge.detach();
  const reopened = await reviewHostGoals(f.root, f.socket, false);
  t.after(() => reopened.detach());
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
  const result = await reopened.observe(task, f.id);
  assert.equal(result.thread.status.type, 'notLoaded');
  assert.equal(result.goal.status, 'active', 'saved active goal is distinct from a running thread');
  noWorkReplay(f);
});

function quotaFailedTurn(id = 'quota-failed') {
  return {
    ...nativeTurn(id, 'failed'),
    items: [],
    error: {
      message: 'private-provider-message-not-for-display',
      codexErrorInfo: 'usageLimitExceeded',
      additionalDetails: 'private-provider-details-not-for-display',
    },
  };
}
async function observedQuotaFixture(t, turns = [quotaFailedTurn()]) {
  const f = await setup(t, { state: { initialTurns: turns } });
  await start(f);
  f.state.active = false;
  f.state.goal = { ...f.state.goal, status: 'usageLimited', updatedAt: f.state.goal.updatedAt + 1 };
  const view = await untilGoal(async () => {
    const current = await observed(f);
    return current.historyComplete && !current.historyPending ? current : null;
  });
  return { f, view };
}

function modelFailedTurn(id = 'model-failed') {
  return {
    ...nativeTurn(id, 'failed'),
    items: [],
    durationMs: 2170,
    error: {
      message: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.",
      codexErrorInfo: 'modelNotFound',
      additionalDetails: null,
      misalignment: null,
    },
  };
}
async function observedModelFixture(t, turns = [modelFailedTurn()]) {
  const f = await setup(t, { state: { initialTurns: turns } });
  f.state.nativePolicy.model = 'gpt-5.5';
  await start(f);
  f.state.active = false;
  f.state.goal = { ...f.state.goal, status: 'blocked', updatedAt: f.state.goal.updatedAt + 1 };
  const view = await untilGoal(async () => {
    const current = await observed(f);
    return current.historyComplete && !current.historyPending ? current : null;
  });
  return { f, view };
}

test('an exact modelNotFound turn is readable without provider text, replay or a false stopped state', async (t) => {
  const { f, view } = await observedModelFixture(t);
  const original = JSON.parse(await readFile(join(f.directory, view.turns[0].file), 'utf8'));
  const expected = {
    code: 'modelNotFound',
    turnId: view.turns[0].turnId,
    turnDigest: view.turns[0].digest,
    observedAt: original.observedAt,
  };
  assert.deepEqual(view.observedFailure, expected);
  assert.equal(view.nativePolicy.model, 'gpt-5.5');
  assert.equal(view.goal.status, 'blocked');
  assert.equal(view.stopCheck, null);
  assert.deepEqual(original.turn.error, modelFailedTurn().error);
  assert.equal(JSON.stringify(view).includes(original.turn.error.message), false);
  f.state.beforeCall = ({ message, send }) => {
    if (message.method !== 'thread/read') return false;
    send({
      thread: {
        id: f.state.threadId,
        cwd: f.state.cwd,
        status: { type: 'systemError' },
        canAcceptDirectInput: true,
      },
    });
    return true;
  };
  const paused = await f.bridge.pause(task, {
    id: f.id,
    requestDigest: view.requestDigest,
    goalIdentityDigest: view.goalIdentityDigest,
  });
  assert.equal(paused.goal.status, 'paused');
  assert.equal(paused.state, 'unknown');
  assert.equal(paused.stopCheck.state, 'unresolved');
  assert.deepEqual(paused.observedFailure, expected);
  assert.equal(goalStarts(f).length, 1);
  assert.equal(
    methodCalls(f, 'thread/goal/set').filter((call) => call.params.status === 'paused').length,
    1,
  );
  assert.equal(methodCalls(f, 'turn/interrupt').length, 0, 'a failed turn is not an active turn');
  const writes = f.calls.filter((call) =>
    [
      'thread/start',
      'thread/goal/set',
      'turn/start',
      'thread/resume',
      'turn/interrupt',
      'config/value/write',
      'config/batchWrite',
    ].includes(call.method),
  ).length;
  await f.bridge.detach();
  const reloaded = await readHostGoal(f.root, task, f.id);
  assert.deepEqual(reloaded.observedFailure, expected);
  assert.equal(reloaded.stopCheck.state, 'unresolved');
  assert.equal(reloaded.state, 'unknown');
  assert.equal(JSON.stringify(reloaded).includes(original.turn.error.message), false);
  assert.equal(
    f.calls.filter((call) =>
      [
        'thread/start',
        'thread/goal/set',
        'turn/start',
        'thread/resume',
        'turn/interrupt',
        'config/value/write',
        'config/batchWrite',
      ].includes(call.method),
    ).length,
    writes,
  );
  await put(join(f.directory, view.turns[0].file), '{}');
  const damaged = await readHostGoal(f.root, task, f.id);
  assert.equal(damaged.state, 'unknown');
  assert.equal(damaged.observedFailure, null);
  assert.match(damaged.nativeIssue, /unavailable, changed, or inconsistent/);
  noWorkReplay(f);
});

test('model failure requires the structured code on the latest verified terminal turn', async (t) => {
  const cases = [
    ['newer completed turn', [nativeTurn('after-model-failure'), modelFailedTurn()]],
    [
      'newer active turn',
      [nativeTurn('after-model-failure-active', 'inProgress'), modelFailedTurn()],
    ],
    ['message-only error', [{ ...modelFailedTurn(), error: { message: 'modelNotFound' } }]],
    ['string-only error', [{ ...modelFailedTurn(), error: 'modelNotFound' }]],
    [
      'unknown structured code',
      [
        {
          ...modelFailedTurn(),
          error: {
            message: modelFailedTurn().error.message,
            codexErrorInfo: 'unrecognizedProviderFailure',
          },
        },
      ],
    ],
    ['unverified terminal time', [{ ...modelFailedTurn(), completedAt: undefined }]],
    ['unfinished failure', [{ ...modelFailedTurn(), completedAt: null }]],
    ['partial original', [{ ...modelFailedTurn(), itemsView: 'summary' }]],
  ];
  for (const [name, turns] of cases)
    await t.test(name, async (t) => {
      const { f, view } = await observedModelFixture(t, turns);
      assert.equal(view.observedFailure, null);
      assert.equal(view.goal.status, 'blocked');
      assert.equal(goalStarts(f).length, 1);
      noWorkReplay(f);
    });
});

test('retained quota failure explains the exact failed turn after pause without confirming an unresolved stop', async (t) => {
  const { f, view } = await observedQuotaFixture(t);
  const original = JSON.parse(await readFile(join(f.directory, view.turns[0].file), 'utf8'));
  const expected = {
    code: 'usageLimitExceeded',
    turnId: view.turns[0].turnId,
    turnDigest: view.turns[0].digest,
    observedAt: original.observedAt,
  };
  assert.deepEqual(view.observedFailure, expected);
  assert.equal(JSON.stringify(view).includes('private-provider-'), false);
  let threadState = 'systemError';
  f.state.beforeCall = async ({ message, send }) => {
    if (message.method !== 'thread/read') return false;
    send({
      thread: {
        id: f.state.threadId,
        cwd: f.state.cwd,
        status: { type: threadState },
        canAcceptDirectInput: true,
      },
    });
    return true;
  };
  const paused = await f.bridge.pause(task, {
    id: f.id,
    requestDigest: view.requestDigest,
    goalIdentityDigest: view.goalIdentityDigest,
  });
  assert.equal(paused.goal.status, 'paused');
  assert.equal(paused.state, 'unknown');
  assert.equal(paused.stopCheck.state, 'unresolved');
  assert.deepEqual(paused.observedFailure, expected);
  const writes = f.calls.filter((call) =>
    ['thread/start', 'thread/goal/set', 'turn/start', 'thread/resume', 'turn/interrupt'].includes(
      call.method,
    ),
  ).length;
  threadState = 'notLoaded';
  const rechecked = await observed(f);
  assert.equal(rechecked.state, 'unknown');
  assert.equal(rechecked.stopCheck.state, 'unresolved');
  assert.deepEqual(rechecked.observedFailure, expected);
  await f.bridge.detach();
  const reloaded = await readHostGoal(f.root, task, f.id);
  assert.deepEqual(reloaded.observedFailure, expected);
  assert.equal(reloaded.stopCheck.state, 'unresolved');
  assert.equal(
    f.calls.filter((call) =>
      ['thread/start', 'thread/goal/set', 'turn/start', 'thread/resume', 'turn/interrupt'].includes(
        call.method,
      ),
    ).length,
    writes,
  );
  noWorkReplay(f);
});

test('retained quota failure is not borrowed from an earlier turn or an unverified error', async (t) => {
  const cases = [
    ['newer completed turn', [nativeTurn('newer-completed'), quotaFailedTurn()]],
    ['newer active turn', [nativeTurn('newer-active', 'inProgress'), quotaFailedTurn()]],
    [
      'unknown error code',
      [{ ...quotaFailedTurn(), error: { codexErrorInfo: 'unrecognizedProviderFailure' } }],
    ],
    ['message-only error', [{ ...quotaFailedTurn(), error: { message: 'usageLimitExceeded' } }]],
    ['string-only error', [{ ...quotaFailedTurn(), error: 'usageLimitExceeded' }]],
    ['unverified terminal time', [{ ...quotaFailedTurn(), completedAt: undefined }]],
    ['unfinished failure', [{ ...quotaFailedTurn(), completedAt: null }]],
    ['partial original', [{ ...quotaFailedTurn(), itemsView: 'summary' }]],
  ];
  for (const [name, turns] of cases)
    await t.test(name, async (t) => {
      const { f, view } = await observedQuotaFixture(t, turns);
      assert.equal(view.observedFailure, null);
      assert.equal(view.goal.status, 'usageLimited');
      noWorkReplay(f);
    });
});

test('retained quota failure requires complete latest-page evidence and fails closed on changed originals', async (t) => {
  const { f, view } = await observedQuotaFixture(t, [
    quotaFailedTurn(),
    nativeTurn('older-completed'),
  ]);
  assert.equal(view.observedFailure.code, 'usageLimitExceeded');
  await f.bridge.detach();
  const original = structuredClone(view.observation);
  const variants = [
    [
      'incomplete history',
      (value) => {
        value.historyComplete = false;
      },
    ],
    [
      'history issue',
      (value) => {
        value.historyIssue = 'Earlier history is unavailable';
      },
    ],
    [
      'pending history',
      (value) => {
        value.history.tail = { cursor: null, anchor: null, seen: null };
      },
    ],
    [
      'latest read pending',
      (value) => {
        value.history.needsLatest = true;
      },
    ],
    [
      'unwitnessed legacy order',
      (value) => {
        delete value.history;
      },
    ],
    [
      'changed latest signature',
      (value) => {
        value.history.latestSignature = sha256('changed');
      },
    ],
    [
      'reordered references',
      (value) => {
        value.turns.reverse();
      },
    ],
    [
      'observation issue',
      (value) => {
        value.issue = 'Native observation is unverified';
      },
    ],
  ];
  for (const [name, mutate] of variants)
    await t.test(name, async () => {
      const value = structuredClone(original);
      value.observationId = randomUUID();
      mutate(value);
      await retainGoalObservation(f.root, value);
      const current = await readHostGoal(f.root, task, f.id);
      assert.equal(current.observedFailure, null);
      assert.equal(current.goal.status, 'usageLimited');
      if (name !== 'observation issue') assert.equal(current.nativeIssue, null);
    });
  await retainGoalObservation(f.root, { ...original, observationId: randomUUID() });
  const restored = await readHostGoal(f.root, task, f.id);
  assert.deepEqual(restored.observedFailure, view.observedFailure);
  await put(join(f.directory, restored.turns[1].file), '{}');
  const damaged = await readHostGoal(f.root, task, f.id);
  assert.equal(damaged.state, 'unknown');
  assert.equal(damaged.observation, null);
  assert.equal(
    damaged.observedFailure,
    null,
    'a later bad reference must clear the earlier candidate',
  );
  noWorkReplay(f);
});
