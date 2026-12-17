import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import { addEvidence } from '../dist/evidence.js';
import { addResultFeedback } from '../dist/result-feedback.js';
import { updateFeedback } from '../dist/feedback.js';
import { openWorkspace } from '../dist/workspace.js';
import { deliveryNativeGoalStartInputSchema } from '../dist/schema.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
const mutations = (f) =>
  f.calls.filter((call) =>
    ['thread/start', 'thread/goal/set', 'thread/resume', 'turn/start', 'turn/interrupt'].includes(
      call.method,
    ),
  );
const starts = (f) =>
  f.calls.filter(
    (call) => call.method === 'thread/goal/set' && call.params.objective !== undefined,
  );
async function setup(t, options = {}) {
  const root = await realpath(
    await fixture((config) => {
      config.sources[0].path = 'engine';
      config.sources[0].inputs = ['src'];
    }),
  );
  await put(join(root, 'engine/src/input.txt'), 'original engineering source');
  const cwd = await realpath(join(root, 'engine'));
  const contract = join(root, 'clinx/tasks/change/contract.json');
  await json(contract, {
    ...(await parse(contract)),
    mode: 'design',
    intake: { text: 'Deliver the complete original consumer requirement.', state: 'needs-review' },
  });
  const originalThreads = new Map();
  const controls = { beforeSecondThread: null };
  const f = await nativeGoalFixture(t, {
    root,
    state: { cwd },
    async beforeCall({ message, state, send, error }) {
      const prior = originalThreads.get(message.params?.threadId);
      if (prior) {
        if (message.method === 'thread/read') send({ thread: prior.thread });
        else if (message.method === 'thread/goal/get') send({ goal: prior.goal });
        else if (message.method === 'thread/turns/list')
          send({ data: prior.turns, nextCursor: null, backwardsCursor: null });
        else error();
        return true;
      }
      if (message.method === 'thread/read' && state.threadStatus) {
        send({
          thread: {
            id: state.threadId,
            cwd: state.cwd,
            status: { type: state.threadStatus },
            canAcceptDirectInput: true,
          },
        });
        return true;
      }
      if (message.method === 'thread/start' && state.created) {
        originalThreads.set(state.threadId, {
          thread: {
            id: state.threadId,
            cwd: state.cwd,
            status: { type: state.threadStatus ?? 'idle' },
            canAcceptDirectInput: true,
          },
          goal: structuredClone(state.goal),
          turns: structuredClone(state.turns),
        });
        state.threadId = randomUUID();
        state.goal = null;
        state.turns = [];
        state.active = false;
        state.activeFlags = [];
        state.threadStatus = undefined;
        if (controls.beforeSecondThread) await controls.beforeSecondThread();
      }
      return false;
    },
  });
  const goals = await reviewHostGoals(root, f.socket, true);
  const manager = deliveryDelegations(root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({
      acquireDelegation() {
        return { release() {} };
      },
    }),
  });
  t.after(async () => {
    await manager.stop();
    await rm(root, { recursive: true, force: true });
  });
  const first = await manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  await manager.start('change', first.delivery.input);
  await untilGoal(
    async () => (await manager.inspect('change', first.delivery.input.id)).state === 'running',
  );
  const artifact = '.clinx/inbox/original-result.txt';
  await put(join(root, artifact), 'Actual fixture result original');
  const material = await addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00Z',
    observer: 'Isolated native goal fixture',
    method: 'tool',
    target: { identity: 'Local fixture', revision: 'original' },
    outcome: 'inconclusive',
    summary: 'Original result selected by the completed goal',
    artifacts: [{ path: artifact, description: 'Original saved material' }],
    limitations: ['Not authenticated native host or consumer acceptance'],
  });
  const report = JSON.stringify({
    version: 1,
    kind: 'clinx-goal-results',
    taskId: 'change',
    delivery: first.delivery.input.id,
    summary: 'Actual saved material',
    results: [{ id: material.record.id, sha256: material.recordSha256 }],
  });
  const originalTurns = [nativeTurn('completed-original', 'completed', report)];
  if (options.twoReports) originalTurns.push(nativeTurn('second-original', 'completed', report));
  f.complete(originalTurns);
  const completed = await untilGoal(async () => {
    const view = await manager.inspect('change', first.delivery.input.id);
    return view.nativeState === 'complete' &&
      view.nativeGoal.turns.length === originalTurns.length &&
      view.nativeGoal.observation?.thread.status.type === 'idle'
      ? view
      : null;
  });
  const feedback = await addResultFeedback(root, 'change', {
    id: 'repair-consumer-result',
    reportedAt: new Date().toISOString(),
    locale: 'en',
    origin: { kind: 'observation', id: material.record.id, sha256: material.recordSha256 },
    actual: 'The selected consumer result loses entered values after returning.',
    expected: 'Preserve the entered values as required by the original request.',
  });
  const continuation = {
    delivery: completed.id,
    requestDigest: completed.requestDigest,
    nativeRequestDigest: completed.nativeGoal.requestDigest,
    goalIdentityDigest: completed.nativeGoal.goalIdentityDigest,
    feedback: feedback.id,
    selection: { sequence: feedback.latest.sequence, digest: feedback.latestEventSha256 },
  };
  const update = () =>
    updateFeedback(root, 'change', feedback.id, {
      expectedSequence: feedback.latest.sequence,
      state: 'investigating',
      actor: 'Fixture reviewer',
      summary: 'Additional problem detail remains feedback, not authority withdrawal.',
      next: 'Inspect the selected input-retention path and preserve the original observations.',
    });
  return {
    root,
    cwd,
    contract,
    f,
    manager,
    first,
    completed,
    material,
    feedback,
    continuation,
    controls,
    update,
    prepare: (patch = {}) =>
      manager.prepare('change', {
        driver: 'native-goal',
        locale: 'en',
        feedbackContinuation: continuation,
        ...patch,
      }),
  };
}

// This is an eventual-state integration assertion, not a product latency SLO.
// Allow bounded scheduling and filesystem contention in the parallel test suite.
const feedbackRunningBudgetMs = 15000;
async function waitForRunning(s, input) {
  const started = Date.now();
  const timeline = [];
  let last, previousSignature;
  let omittedSamples = 0;
  const details = () => ({
    elapsedMs: Date.now() - started,
    state: last?.state,
    nativeState: last?.nativeState,
    message: last?.message,
    issue: last?.issue,
    nativeIssue: last?.nativeGoal?.nativeIssue,
    goalDispatched: last?.nativeGoal?.goalDispatched,
    threadAck: Boolean(last?.nativeGoal?.threadAck),
    methods: s.f.calls.reduce((counts, call) => {
      counts[call.method] = (counts[call.method] ?? 0) + 1;
      return counts;
    }, {}),
  });
  const observe = async (phase) => {
    last = await s.manager.inspect('change', input.id);
    const sample = details();
    const signature = JSON.stringify([
      phase,
      sample.state,
      sample.issue,
      sample.goalDispatched,
      sample.threadAck,
      sample.methods['thread/start'],
      sample.methods['thread/goal/set'],
    ]);
    if (signature !== previousSignature || sample.elapsedMs - timeline.at(-1).elapsedMs >= 1000) {
      if (timeline.length < 32) timeline.push({ phase, ...sample });
      else {
        timeline[31] = { phase, ...sample };
        omittedSamples++;
      }
      previousSignature = signature;
    }
    return last;
  };
  try {
    const running = await untilGoal(async () => {
      const view = await observe('original-window');
      if (view.state === 'failed') throw new Error('Native feedback repair failed before running');
      return view.state === 'running' ? view : null;
    }, feedbackRunningBudgetMs);
    console.log(
      'GOAL_FEEDBACK_DIAGNOSTIC',
      JSON.stringify({ originalWindowMs: feedbackRunningBudgetMs, timeline }),
    );
    return running;
  } catch (error) {
    const originalFailure = details();
    let postObservationError;
    if (['authorizing', 'preparing', 'unknown'].includes(last?.state)) {
      try {
        await untilGoal(async () => {
          const view = await observe('after-original-failure');
          return [
            'running',
            'failed',
            'stopped',
            'blocked',
            'awaiting-review',
            'awaiting-decision',
          ].includes(view.state)
            ? view
            : null;
        }, 15000);
      } catch (observed) {
        postObservationError = String(observed);
      }
    }
    // Later read-only progress is diagnostic; it never turns the original failed assertion into a pass.
    throw new Error(
      String(error) +
        ': ' +
        JSON.stringify({
          originalWindowMs: feedbackRunningBudgetMs,
          originalFailure,
          postFailureReadBudgetMs: 15000,
          postObservation: details(),
          postObservationError,
          timeline,
          omittedSamples,
        }),
    );
  }
}

async function refused(manager, input) {
  let last;
  try {
    return await untilGoal(async () => {
      const view = await manager.inspect('change', input.id);
      last = view;
      return ['failed', 'unknown'].includes(view.state) &&
        (/feedback|preparation is not confirmed/i.test(view.message) ||
          (view.nativeGoal?.goalDispatched === false && Boolean(view.nativeGoal.threadAck)))
        ? view
        : null;
    });
  } catch (error) {
    throw new Error(
      String(error) +
        ': ' +
        JSON.stringify({
          state: last?.state,
          message: last?.message,
          issue: last?.issue,
          nativeIssue: last?.nativeGoal?.nativeIssue,
          goalDispatched: last?.nativeGoal?.goalDispatched,
          threadAck: Boolean(last?.nativeGoal?.threadAck),
        }),
    );
  }
}

test('saved result feedback is read-only context until one explicit new native delivery repairs it in the original project', async (t) => {
  const s = await setup(t);
  await put(join(s.root, 'AGENTS.md'), 'Existing coordination guidance');
  await put(join(s.cwd, 'AGENTS.md'), 'Existing project guidance');
  await put(join(s.cwd, '.agents/skills/existing/SKILL.md'), 'Existing skill body');
  const originalPath = join(
    s.root,
    '.clinx/delivery-delegations/change',
    s.completed.id,
    'request.json',
  );
  const originalBytes = await readFile(originalPath);
  const consent = (await parse(s.contract)).deliveryAuthorization;
  const before = mutations(s.f);
  const preview = await s.prepare();
  const input = preview.delivery.input;
  assert.deepEqual(mutations(s.f), before, 'feedback and preview do not submit native work');
  assert.deepEqual((await parse(s.contract)).deliveryAuthorization, consent);
  assert.equal(preview.cwd, s.cwd);
  assert.equal(
    preview.input.source,
    'main',
    'omitted source inherits the exact original declared source',
  );
  assert.equal(input.selection.source, 'main');
  assert.deepEqual(input.selection.feedbackContinuation, s.continuation);
  assert.match(input.feedbackContextDigest, /^[a-f0-9]{64}$/);
  assert.match(preview.markdown, /loses entered values/);
  assert.match(preview.markdown, /original goal stays completed/);
  assert.ok(preview.markdown.includes(s.completed.id));
  assert.ok(preview.markdown.includes(s.material.record.id));
  assert.equal(input.selection.tokenBudget, undefined);
  assert.equal(preview.expiresAt, undefined);
  assert.throws(() =>
    deliveryNativeGoalStartInputSchema.parse({ ...input, feedbackContextDigest: undefined }),
  );
  assert.throws(() =>
    deliveryNativeGoalStartInputSchema.parse({
      ...input,
      selection: { ...input.selection, feedbackContinuation: undefined },
    }),
  );
  await s.manager.start('change', input);
  const running = await waitForRunning(s, input);
  assert.notEqual(input.id, s.completed.id);
  assert.notEqual(running.nativeGoal.threadId, s.completed.nativeGoal.threadId);
  assert.equal(starts(s.f).length, 2);
  assert.equal(s.f.calls.filter((call) => call.method === 'thread/start').length, 2);
  assert.equal(
    s.f.calls.some((call) => ['turn/start', 'thread/resume'].includes(call.method)),
    false,
  );
  assert.ok((await readFile(originalPath)).equals(originalBytes));
  assert.equal((await s.manager.inspect('change', s.completed.id)).nativeState, 'complete');
  const handoff = await readFile(
    join(s.root, '.clinx/delivery-delegations/change', input.id, 'native/handoff.md'),
    'utf8',
  );
  assert.ok(handoff.includes(input.feedbackContextDigest));
  assert.ok(handoff.includes(s.continuation.selection.digest));
  assert.match(handoff, /loses entered values/);
  assert.match(handoff, /engineeringNavigation/);
  assert.match(handoff, /AGENTS\.md/);
  assert.match(handoff, /\.agents\/skills/);
  assert.doesNotMatch(handoff, /Existing (coordination guidance|project guidance|skill body)/);
  const count = starts(s.f).length;
  await s.manager.start('change', input);
  assert.equal(starts(s.f).length, count, 'duplicate new delivery does not replay either goal');
  await s.update();
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal((await s.manager.inspect('change', input.id)).state, 'running');
  assert.equal(
    s.f.calls.filter((call) => call.method === 'thread/goal/set' && call.params.status === 'paused')
      .length,
    0,
  );
});

test('feedback changes between preview and explicit consent cannot be silently replaced or submitted', async (t) => {
  const s = await setup(t);
  const preview = await s.prepare();
  const consent = (await parse(s.contract)).deliveryAuthorization;
  await s.update();
  await s.manager.start('change', preview.delivery.input);
  await refused(s.manager, preview.delivery.input);
  assert.equal(starts(s.f).length, 1);
  assert.equal(s.f.calls.filter((call) => call.method === 'thread/start').length, 1);
  assert.deepEqual((await parse(s.contract)).deliveryAuthorization, consent);
});

test('feedback changes during new thread preparation cannot cross the final goal submission guard', async (t) => {
  const s = await setup(t);
  const preview = await s.prepare();
  let updated = false;
  s.controls.beforeSecondThread = async () => {
    await s.update();
    updated = true;
  };
  await s.manager.start('change', preview.delivery.input);
  const stopped = await refused(s.manager, preview.delivery.input);
  assert.equal(updated, true, 'the exact selected feedback changed during native preparation');
  assert.equal(stopped.nativeGoal.goalDispatched, false);
  assert.ok(stopped.nativeGoal.threadAck);
  assert.equal(s.f.calls.filter((call) => call.method === 'thread/start').length, 2);
  assert.equal(starts(s.f).length, 1, 'the empty prepared thread does not acquire a new goal');
  assert.equal((await s.manager.inspect('change', s.completed.id)).nativeState, 'complete');
});

test('an explicitly prepared repair cannot use an active or unknown original goal as a completed predecessor', async (t) => {
  for (const outcome of ['active', 'unknown'])
    await t.test(outcome, async (t) => {
      const s = await setup(t);
      const preview = await s.prepare();
      const consent = (await parse(s.contract)).deliveryAuthorization;
      if (outcome === 'active') {
        s.f.state.goal.status = 'active';
        s.f.state.active = true;
      } else s.f.state.rejectGoalGet = true;
      await assert.rejects(
        () => s.manager.start('change', preview.delivery.input),
        /previous native delivery|unresolved|native delivery reservation/i,
      );
      assert.equal(starts(s.f).length, 1);
      assert.equal(s.f.calls.filter((call) => call.method === 'thread/start').length, 1);
      assert.deepEqual((await parse(s.contract)).deliveryAuthorization, consent);
    });
});

test('a complete unloaded original thread supports explicit feedback repair without reviving that thread', async (t) => {
  const s = await setup(t);
  s.f.state.threadStatus = 'notLoaded';
  const checked = await s.manager.observe('change', s.completed.id);
  assert.equal(checked.nativeGoal.observation.thread.status.type, 'notLoaded');
  const before = mutations(s.f);
  const preview = await s.prepare();
  assert.deepEqual(mutations(s.f), before);
  await s.manager.start('change', preview.delivery.input);
  const running = await waitForRunning(s, preview.delivery.input);
  assert.notEqual(running.nativeGoal.threadId, s.completed.nativeGoal.threadId);
  assert.equal(starts(s.f).length, 2);
  assert.equal(
    s.f.calls.some((call) => ['thread/resume', 'turn/start'].includes(call.method)),
    false,
  );
  assert.equal((await s.manager.inspect('change', s.completed.id)).nativeState, 'complete');
});

test('feedback repair pins stable original context across observation timestamps and native history order', async (t) => {
  const s = await setup(t, { twoReports: true });
  const preview = await s.prepare();
  const first = await s.manager.observe('change', s.completed.id);
  s.f.state.turns.reverse();
  const reordered = await s.manager.observe('change', s.completed.id);
  assert.deepEqual(
    first.nativeGoal.turns.map((turn) => [turn.turnId, turn.digest]).sort(),
    reordered.nativeGoal.turns.map((turn) => [turn.turnId, turn.digest]).sort(),
    'unchanged native originals retain their byte identity',
  );
  const repeated = await s.prepare();
  assert.equal(
    repeated.delivery.input.feedbackContextDigest,
    preview.delivery.input.feedbackContextDigest,
  );
  await s.manager.start('change', preview.delivery.input);
  await waitForRunning(s, preview.delivery.input);
  assert.equal(
    starts(s.f).length,
    2,
    'the exact prepared context survives read-only reobservation',
  );
});

test('the exact feedback context digest is pinned independently of a valid parent selection', async (t) => {
  const s = await setup(t);
  const preview = await s.prepare();
  const input = { ...preview.delivery.input, feedbackContextDigest: 'f'.repeat(64) };
  const consent = (await parse(s.contract)).deliveryAuthorization;
  await s.manager.start('change', input);
  await refused(s.manager, input);
  assert.equal(starts(s.f).length, 1);
  assert.deepEqual((await parse(s.contract)).deliveryAuthorization, consent);
});
