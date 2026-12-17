import test, { mock } from 'node:test';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put, cli } from './helpers.mjs';
import { addEvidence } from '../dist/evidence.js';
import { evidenceStore } from '../dist/evidence-store.js';
import { openWorkspace } from '../dist/workspace.js';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import { readNativeGoalResults } from '../dist/review-goal-results.js';
import { reviewResults } from '../dist/review-results.js';
import { startReview } from '../dist/review.js';
import { addResultFeedback } from '../dist/result-feedback.js';
import { validateNativeGoalFeedbackContinuation } from '../dist/native-goal-feedback.js';
import {
  candidateGoalProducer,
  readCandidateGoalProducer,
} from '../dist/candidate-goal-producer.js';
import { previewCandidate, saveCandidate, readCandidate } from '../dist/experience-candidates.js';
import { parseGoalResults, goalResultsInstructions } from '../dist/delivery-goal-progress.js';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
async function capture(root, title, preview = false) {
  const path = '.clinx/inbox/' + randomUUID() + '.txt';
  await put(join(root, path), title + ' original bytes');
  return addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00Z',
    observer: 'Isolated native goal fixture',
    method: 'tool',
    target: { identity: 'Local fixture', revision: title },
    ...(preview ? { experience: { title, url: 'https://example.test/' + title } } : {}),
    outcome: 'inconclusive',
    summary: title,
    artifacts: [{ path, description: 'Original saved material' }],
    limitations: ['Not a real host qualification'],
  });
}
async function setup(t) {
  const root = await fixture(),
    contract = join(root, 'clinx/tasks/change/contract.json');
  await json(contract, {
    ...(await parse(contract)),
    mode: 'design',
    intake: {
      text: 'Deliver the complete original requirement and retain real results.',
      state: 'needs-review',
    },
  });
  const f = await nativeGoalFixture(t, { root }),
    goals = await reviewHostGoals(root, f.socket, true);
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
  const prepared = await manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  const input = prepared.delivery.input;
  await manager.start('change', input);
  await untilGoal(async () => (await manager.inspect('change', input.id)).state === 'running');
  const selected = await capture(root, 'Selected-original', true),
    newer = await capture(root, 'Unrelated-newer');
  const report = (record = selected, patch = {}) => ({
    version: 1,
    kind: 'clinx-goal-results',
    taskId: 'change',
    delivery: input.id,
    summary: 'Read the actual original material.',
    results: [{ id: record.record.id, sha256: record.recordSha256 }],
    ...patch,
  });
  const message = (record = selected, patch) => JSON.stringify(report(record, patch));
  const finish = async (turns) => {
    f.complete(turns);
    return untilGoal(async () => {
      const view = await manager.inspect('change', input.id);
      return view.nativeState === 'complete' && view.nativeGoal.turns.length === turns.length
        ? view
        : null;
    });
  };
  return {
    root,
    f,
    goals,
    manager,
    input,
    selected,
    newer,
    report,
    message,
    finish,
    read: () => readNativeGoalResults(root, 'change', input.id),
    directory: join(root, '.clinx/delivery-delegations/change', input.id),
  };
}
function mutations(f) {
  return f.calls.filter((call) =>
    ['thread/start', 'thread/goal/set', 'turn/start', 'thread/resume'].includes(call.method),
  );
}

test('goal results parser accepts one exact report and rejects ambiguity or duplicate originals', () => {
  const delivery = randomUUID(),
    report = {
      version: 1,
      kind: 'clinx-goal-results',
      taskId: 'change',
      delivery,
      summary: 'Actual output',
      results: [],
    };
  const fence = String.fromCharCode(96).repeat(3);
  const block =
    'Explanation\n\n' + fence + 'clinx-goal-results\n' + JSON.stringify(report) + '\n' + fence;
  assert.deepEqual(parseGoalResults(block), report);
  assert.throws(() => parseGoalResults(block + '\n' + block));
  const ref = { id: randomUUID(), sha256: 'a'.repeat(64) };
  assert.throws(() => parseGoalResults(JSON.stringify({ ...report, results: [ref, ref] })));
  for (const locale of ['en', 'zh-CN']) {
    const instructions = goalResultsInstructions('change', delivery, locale);
    assert.equal(parseGoalResults(instructions).delivery, delivery);
    assert.match(instructions, /recordSha256/);
  }
});

test('real native goal replies keep independent exact turn origins and never infer a final material by order', async (t) => {
  const s = await setup(t);
  const first = nativeTurn('host-second', 'completed', s.message());
  first.items.unshift({
    type: 'reasoning',
    id: 'private-reasoning',
    content: 'Never project this raw item',
  });
  const second = nativeTurn('host-first', 'completed', s.message(s.newer));
  await s.finish([first, second]);
  const before = mutations(s.f),
    result = await s.read();
  assert.equal(result.driver, 'native-goal');
  assert.equal(result.state, 'complete');
  assert.deepEqual(
    result.turns.map((turn) => turn.turnId),
    ['host-second', 'host-first'],
  );
  assert.equal(result.turns[0].output.messages.length, 1);
  assert.equal(JSON.stringify(result).includes('Never project'), false);
  assert.equal(result.selectedResults.length, 2);
  assert.deepEqual(
    result.selectedResults.map((selection) => selection.origin.turnId),
    ['host-second', 'host-first'],
  );
  assert.equal(result.selectedResults[0].records[0].reference.id, s.selected.record.id);
  assert.equal(result.selectedResults[1].records[0].reference.id, s.newer.record.id);
  assert.equal(result.selectedResults[0].records[0].remoteState, 'not-checked');
  assert.equal(result.selectedResults[0].businessAcceptance, 'not-evaluated');
  assert.equal(
    result.selectedResults[0].records[0].observation.experience.title,
    'Selected-original',
  );
  assert.equal(result.selectedResults[1].records[0].observation.experience, undefined);
  assert.equal(result.selectedResults[0].origin.requestDigest, result.nativeRequestDigest);
  assert.equal(result.selectedResults[0].origin.turnDigest, result.turns[0].digest);
  assert.deepEqual(mutations(s.f), before, 'reading output never starts or resumes work');
  const review = await reviewResults(s.root, 'change', { delivery: s.input.id });
  assert.equal(review.selection.delivery, s.input.id);
  assert.equal(review.selection.work, null);
  assert.equal(review.work, null);
  assert.equal(review.nativeGoal.selectedResults.length, 2);
  await assert.rejects(
    () => reviewResults(s.root, 'change', { delivery: s.input.id, work: randomUUID() }),
    /either exact native delivery/,
  );
});

async function duringSelectedMaterialRead(s, change, read = s.read) {
  const target = await realpath(
    join(s.root, evidenceStore('change'), s.selected.record.id, 'record.json'),
  );
  const originalOpen = fsPromises.open;
  let changed = false;
  const mocked = mock.method(fsPromises, 'open', async (...args) => {
    if (!changed && args[0] === target) {
      changed = true;
      await change();
    }
    return originalOpen(...args);
  });
  syncBuiltinESMExports();
  try {
    return await read();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
    assert.equal(
      changed,
      true,
      'the actual result read must overlap the native observation refresh',
    );
  }
}

test('equal native observation refreshes do not invalidate exact results or select by history order', async (t) => {
  const s = await setup(t);
  await s.finish([
    nativeTurn('same-second', 'completed', s.message()),
    nativeTurn('same-first', 'completed', s.message(s.newer)),
  ]);
  const before = await s.goals.observe('change', s.input.id);
  const headBefore = await readFile(join(s.directory, 'native/head.json'), 'utf8');
  const calls = mutations(s.f);
  const result = await duringSelectedMaterialRead(s, async () => {
    s.f.state.turns.reverse();
    const after = await s.goals.observe('change', s.input.id);
    assert.notEqual(after.observation.observationId, before.observation.observationId);
    assert.notEqual(await readFile(join(s.directory, 'native/head.json'), 'utf8'), headBefore);
    assert.deepEqual(
      after.turns.map((turn) => turn.digest).sort(),
      before.turns.map((turn) => turn.digest).sort(),
    );
  });
  assert.equal(result.nativeIssue, null);
  assert.equal(result.state, 'complete');
  assert.deepEqual(
    result.selectedResults.map((selection) => selection.origin.turnId),
    ['same-second', 'same-first'],
  );
  assert.deepEqual(
    result.selectedResults.map((selection) => selection.records[0].reference.id),
    [s.selected.record.id, s.newer.record.id],
  );
  assert.deepEqual(mutations(s.f), calls, 'refreshing result evidence never submits native work');
});

test('an immutable results page survives unrelated history advance during its material read while native goal state still gates it', async (t) => {
  const s = await setup(t);
  const original = nativeTurn('pinned-old-result', 'completed', s.message()),
    recent = nativeTurn('other-retained-reply');
  await s.finish([recent, original]);
  const pinned = await readNativeGoalResults(s.root, 'change', s.input.id, { turn: original.id });
  const read = () =>
    readNativeGoalResults(s.root, 'change', s.input.id, { cursor: pinned.page.cursor });
  const calls = mutations(s.f);
  const result = await duringSelectedMaterialRead(
    s,
    async () => {
      s.f.state.turns = [nativeTurn('unrelated-new-archive'), recent, original];
      const current = await s.goals.observe('change', s.input.id);
      assert.equal(current.nativeIssue, null);
      assert.ok(current.turns.some((turn) => turn.turnId === 'unrelated-new-archive'));
    },
    read,
  );
  assert.equal(result.page.cursor, pinned.page.cursor);
  assert.equal(result.page.snapshotDigest, pinned.page.snapshotDigest);
  assert.deepEqual(
    result.turns.map((turn) => [turn.turnId, turn.digest]),
    pinned.turns.map((turn) => [turn.turnId, turn.digest]),
  );
  assert.equal(result.selectedResults[0].records[0].reference.id, s.selected.record.id);
  await assert.rejects(
    () =>
      duringSelectedMaterialRead(
        s,
        async () => {
          s.f.state.goal = {
            ...s.f.state.goal,
            status: 'paused',
            updatedAt: s.f.state.goal.updatedAt + 1,
          };
          const current = await s.goals.observe('change', s.input.id);
          assert.equal(current.state, 'paused');
          assert.equal(current.nativeIssue, null);
        },
        read,
      ),
    /changed during result inspection/,
  );
  assert.deepEqual(
    mutations(s.f),
    calls,
    'source reads and native observation do not submit or resume work',
  );
});

test('a real native turn content or state change during material reading still invalidates the result snapshot', async (t) => {
  for (const kind of ['content', 'state'])
    await t.test(kind, async (t) => {
      const s = await setup(t);
      await s.finish([nativeTurn('changing-turn', 'completed', s.message())]);
      await s.goals.observe('change', s.input.id);
      await assert.rejects(
        () =>
          duringSelectedMaterialRead(s, async () => {
            s.f.state.turns = [
              kind === 'content'
                ? nativeTurn('changing-turn', 'completed', s.message(s.newer))
                : nativeTurn('changing-turn', 'failed', s.message()),
            ];
            const current = await s.goals.observe('change', s.input.id);
            assert.notEqual(
              current.nativeIssue,
              null,
              'conflicting terminal originals remain unconfirmed',
            );
            assert.equal(current.state, 'unknown');
          }),
        /The native history has no confirmed thread and goal identity|The selected native delivery changed during result inspection; refresh/,
      );
    });
});

test('partial, ambiguous, failed, missing-error and misbound replies remain readable but cannot select materials', async (t) => {
  const s = await setup(t);
  const missingError = nativeTurn('missing-error', 'completed', s.message());
  delete missingError.error;
  const partial = { ...nativeTurn('partial-view', 'completed', s.message()), itemsView: 'summary' };
  const duplicate = nativeTurn('duplicate-finals', 'completed', s.message());
  duplicate.items.push({ ...duplicate.items[0], id: 'another-final' });
  const duplicateId = nativeTurn('duplicate-message', 'completed', s.message());
  duplicateId.items.push({ ...duplicateId.items[0] });
  await s.finish([
    nativeTurn('failed', 'failed', s.message()),
    missingError,
    partial,
    duplicate,
    duplicateId,
    nativeTurn('wrong-delivery', 'completed', s.message(s.selected, { delivery: randomUUID() })),
  ]);
  const result = await s.read();
  assert.equal(result.turns.length, 6);
  assert.equal(result.selectedResults.length, 0);
  assert.ok(result.turns.every((turn) => turn.output.messages.length > 0));
  assert.ok(result.turns.every((turn) => turn.issue));
});

test('selected native materials remain gaps when an original is replaced or missing, never replaced by newer task evidence', async (t) => {
  const s = await setup(t);
  await s.finish([nativeTurn('selected-original', 'completed', s.message())]);
  const path = join(s.root, evidenceStore('change'), s.selected.record.id, 'record.json');
  const original = await readFile(path, 'utf8');
  await put(path, original.trimEnd() + ' \n');
  const replaced = await s.read();
  assert.equal(replaced.selectedResults[0].records[0].reference.id, s.selected.record.id);
  assert.equal(replaced.selectedResults[0].records[0].observation, null);
  assert.notEqual(replaced.selectedResults[0].records[0].reference.id, s.newer.record.id);
  await rm(path);
  const missing = await s.read();
  assert.equal(missing.selectedResults[0].records.length, 1);
  assert.equal(missing.selectedResults[0].records[0].observation, null);
});

test('goal result source verification refuses parent binding changes and changed native turn originals', async (t) => {
  const s = await setup(t);
  const view = await s.finish([nativeTurn('intact', 'completed', s.message())]);
  const bindingPath = join(s.directory, 'native-binding.json'),
    binding = await parse(bindingPath);
  await json(bindingPath, { ...binding, inputDigest: '0'.repeat(64) });
  await assert.rejects(s.read, /does not belong/);
  await json(bindingPath, binding);
  const turnPath = join(s.directory, 'native', view.nativeGoal.turns[0].file),
    turn = await parse(turnPath);
  await json(turnPath, { ...turn, turn: { ...turn.turn, id: 'replaced-turn' } });
  const result = await s.read();
  assert.equal(result.state, 'unknown');
  assert.ok(result.nativeIssue);
  assert.equal(result.selectedResults.length, 0);
  assert.equal(result.turns.length, 0);
});

test('bounded native output shows truncation and never treats truncated text as a result declaration', async (t) => {
  const s = await setup(t);
  await s.finish([nativeTurn('bounded', 'completed', '文'.repeat(30000) + s.message())]);
  const result = await s.read();
  assert.equal(result.turns[0].output.incomplete, true);
  assert.equal(result.turns[0].output.messages[0].truncated, true);
  assert.ok(Buffer.byteLength(result.turns[0].output.messages[0].text) <= 64 * 1024);
  assert.equal(result.turns[0].output.messages[0].text.includes('\ufffd'), false);
  assert.equal(result.selectedResults.length, 0);
});

test('complete native originals select a unique bounded declaration after long display text', async (t) => {
  const s = await setup(t),
    fence = String.fromCharCode(96).repeat(3);
  const text =
    '文'.repeat(30000) + '\n\n' + fence + 'clinx-goal-results\n' + s.message() + '\n' + fence;
  await s.finish([nativeTurn('long-final-declaration', 'completed', text)]);
  const result = await s.read(),
    source = result.selectedResults[0];
  assert.equal(result.turns[0].output.incomplete, true);
  assert.equal(result.turns[0].output.messages[0].truncated, true);
  assert.equal(source.records[0].reference.id, s.selected.record.id);
  assert.deepEqual(result.turns[0].resultDeclaration, {
    messageId: source.origin.messageId,
    reportDigest: source.reportDigest,
  });
  assert.match(result.turns[0].issue, /displayed reply is shortened.*complete native original/);
  assert.deepEqual(parseGoalResults(text), s.report());
  assert.throws(
    () =>
      parseGoalResults(text + '\n' + fence + 'clinx-goal-results\n' + s.message() + '\n' + fence),
    /exactly one/,
  );
  const oversized = JSON.stringify(s.report()).replace(
    '"summary":',
    '"padding":"' + 'x'.repeat(33000) + '","summary":',
  );
  assert.throws(
    () => parseGoalResults(fence + 'clinx-goal-results\n' + oversized + '\n' + fence),
    /32 KiB/,
  );
  assert.throws(() => parseGoalResults('x'.repeat(1024 * 1024 + 1)), /1 MiB/);
});

test('native results paginate over 120 turns and 8 MiB while exact early materials, candidates and feedback remain reachable', async (t) => {
  const s = await setup(t),
    earlyId = 'early-original-result';
  s.f.state.turns = [nativeTurn(earlyId, 'inProgress', 'Produce the actual early result')];
  await s.goals.observe('change', s.input.id);
  const producer = await candidateGoalProducer(s.root, 'change', s.input.id, earlyId);
  const declaration = await candidateDeclaration(s.root, producer.producer);
  const preview = await previewCandidate(s.root, 'change', declaration);
  const candidate = await saveCandidate(s.root, 'change', declaration, {
    expectedPreviewDigest: preview.digest,
  });
  const fence = String.fromCharCode(96).repeat(3);
  const reportText =
    'Saved explanation. '.repeat(4000) +
    '\n' +
    fence +
    'clinx-goal-results\n' +
    s.message(s.selected, { candidates: [{ id: declaration.id, digest: candidate.digest }] }) +
    '\n' +
    fence;
  const turns = [
    ...Array.from({ length: 120 }, (_, index) =>
      nativeTurn(
        'later-' + String(120 - index).padStart(3, '0'),
        'completed',
        'Unrelated retained explanation. '.repeat(2400),
      ),
    ),
    nativeTurn(earlyId, 'completed', reportText),
  ];
  assert.ok(Buffer.byteLength(JSON.stringify(turns)) > 8 * 1024 * 1024);
  s.f.complete(turns);
  await untilGoal(async () => {
    const view = await s.manager.inspect('change', s.input.id);
    return (
      view.nativeState === 'complete' &&
      view.nativeGoal.historyComplete &&
      !view.nativeGoal.historyPending
    );
  }, 15000);
  const before = mutations(s.f),
    first = await s.read();
  assert.equal(first.turns.length, 8);
  assert.equal(first.selectedResults.length, 0);
  assert.ok(first.page.nextCursor);
  const seen = new Set();
  let page = first,
    selectedPage = null,
    pages = 0;
  while (page) {
    assert.ok(page.turns.length <= 8);
    for (const turn of page.turns) {
      assert.equal(
        seen.has(turn.turnId),
        false,
        'one immutable snapshot never repeats a turn across pages',
      );
      seen.add(turn.turnId);
    }
    if (page.selectedResults.length) selectedPage = page;
    pages++;
    assert.ok(
      pages <= 32,
      'this fixed 121-turn fixture completes within a finite read-page budget',
    );
    page = page.page.nextCursor
      ? await readNativeGoalResults(s.root, 'change', s.input.id, { cursor: page.page.nextCursor })
      : null;
  }
  assert.equal(seen.size, 121);
  assert.equal(selectedPage.selectedResults.length, 1);
  assert.equal(selectedPage.selectedResults[0].origin.turnId, earlyId);
  assert.equal(selectedPage.selectedResults[0].records[0].reference.id, s.selected.record.id);
  const exact = await readNativeGoalResults(s.root, 'change', s.input.id, { turn: earlyId });
  assert.equal(exact.turns.length, 1);
  assert.equal(exact.turns[0].turnId, earlyId);
  assert.equal(exact.selectedResults[0].businessAcceptance, 'not-evaluated');
  const freshProducer = await candidateGoalProducer(s.root, 'change', s.input.id, earlyId);
  assert.equal(freshProducer.turn, earlyId);
  assert.equal(freshProducer.producer.turnDigest, exact.turns[0].digest);
  assert.notEqual(
    freshProducer.producer.turnDigest,
    producer.producer.turnDigest,
    'terminal lookup retains its own exact original rather than replacing the earlier running producer',
  );
  const oldPage = await reviewResults(s.root, 'change', {
    delivery: s.input.id,
    goalCursor: selectedPage.page.cursor,
  });
  assert.equal(oldPage.nativeGoal.selectedResults[0].origin.turnId, earlyId);
  assert.deepEqual(
    oldPage.candidates.records.map((record) => record.reference),
    [{ id: declaration.id, digest: candidate.digest }],
  );
  assert.equal(
    oldPage.candidates.selection.issue,
    undefined,
    'candidate verification rereads the same exact page',
  );
  const feedback = await addResultFeedback(s.root, 'change', {
    id: 'early-result-problem',
    reportedAt: new Date().toISOString(),
    locale: 'en',
    origin: { kind: 'observation', id: s.selected.record.id, sha256: s.selected.recordSha256 },
    actual: 'Preserve the exact earlier preview while correcting its original problem.',
  });
  const reference = {
    ...exact.feedbackContinuationBasis,
    originalTurn: { turnId: earlyId, turnDigest: exact.turns[0].digest },
    feedback: feedback.id,
    selection: { sequence: feedback.latest.sequence, digest: feedback.latestEventSha256 },
  };
  const context = await validateNativeGoalFeedbackContinuation(s.root, 'change', reference);
  assert.deepEqual(
    context.selectedBy.map((item) => item.turnId),
    [earlyId],
  );
  assert.equal(context.origin.id, s.selected.record.id);
  await assert.rejects(
    () =>
      validateNativeGoalFeedbackContinuation(s.root, 'change', {
        ...reference,
        originalTurn: { ...reference.originalTurn, turnDigest: '0'.repeat(64) },
      }),
    /exact bytes differ/,
  );
  await assert.rejects(
    () =>
      validateNativeGoalFeedbackContinuation(s.root, 'change', {
        ...reference,
        originalTurn: { ...reference.originalTurn, turnId: 'later-120' },
      }),
    /exact bytes differ/,
  );

  // A new read-only archive observation cannot replace the snapshot already being browsed.
  s.f.state.turns = [nativeTurn('subsequently-archived'), ...turns];
  await s.goals.observe('change', s.input.id);
  const again = await readNativeGoalResults(s.root, 'change', s.input.id, {
    cursor: first.page.cursor,
  });
  assert.deepEqual(
    again.turns.map((turn) => [turn.turnId, turn.digest]),
    first.turns.map((turn) => [turn.turnId, turn.digest]),
  );
  assert.equal(again.page.nextCursor, first.page.nextCursor);
  assert.equal((await s.read()).turns[0].turnId, 'subsequently-archived');
  assert.deepEqual(mutations(s.f), before, 'paging and feedback inspection never send execution');

  const server = await startReview(s.root, 'change');
  try {
    const address = new URL(server.url),
      token = new URLSearchParams(address.hash.slice(1)).get('token');
    async function get(query) {
      const response = await fetch(address.origin + '/api/results?' + new URLSearchParams(query), {
        headers: { Authorization: 'Bearer ' + token },
      });
      return { status: response.status, body: await response.json() };
    }
    const wire = await get({ delivery: s.input.id, goalCursor: selectedPage.page.cursor });
    assert.equal(wire.status, 200);
    assert.equal(wire.body.nativeGoal.selectedResults[0].origin.turnId, earlyId);
    assert.equal(wire.body.selection.goalCursor, selectedPage.page.cursor);
    const byTurn = await get({ delivery: s.input.id, goalTurn: earlyId });
    assert.equal(byTurn.status, 200);
    assert.equal(byTurn.body.nativeGoal.turns[0].digest, exact.turns[0].digest);
    for (const query of [
      { goalCursor: selectedPage.page.cursor },
      { goalTurn: earlyId },
      { delivery: s.input.id, goalCursor: selectedPage.page.cursor, goalTurn: earlyId },
      { delivery: s.input.id, goalTurn: earlyId, limit: '80' },
    ]) {
      const invalid = await get(query);
      assert.notEqual(invalid.status, 200);
    }
    const wrongGoal = await get({ delivery: randomUUID(), goalCursor: selectedPage.page.cursor });
    assert.equal(wrongGoal.body.nativeGoal, null);
    assert.ok(wrongGoal.body.issues.some((issue) => issue.scope === 'delivery'));
    const internal = await readNativeGoalResults(s.root, 'change', s.input.id, { limit: 80 });
    const tooLarge = await get({ delivery: s.input.id, goalCursor: internal.page.cursor });
    assert.equal(tooLarge.body.nativeGoal, null);
    assert.ok(
      tooLarge.body.issues.some((issue) => /page size changed|read budget/.test(issue.message)),
    );
  } finally {
    await server.stop();
  }
});

test('old feedback references retain their original bounded lookup beyond the new first page', async (t) => {
  const s = await setup(t);
  await s.finish([
    ...Array.from({ length: 12 }, (_, index) => nativeTurn('unrelated-' + index)),
    nativeTurn('old-feedback-source', 'completed', s.message()),
  ]);
  assert.equal((await s.read()).selectedResults.length, 0);
  const original = await readNativeGoalResults(s.root, 'change', s.input.id, {
    turn: 'old-feedback-source',
  });
  const feedback = await addResultFeedback(s.root, 'change', {
    id: 'old-reference-problem',
    reportedAt: new Date().toISOString(),
    locale: 'en',
    origin: { kind: 'observation', id: s.selected.record.id, sha256: s.selected.recordSha256 },
    actual: 'Keep old saved feedback readable after introducing results pages.',
  });
  const context = await validateNativeGoalFeedbackContinuation(s.root, 'change', {
    ...original.feedbackContinuationBasis,
    feedback: feedback.id,
    selection: { sequence: feedback.latest.sequence, digest: feedback.latestEventSha256 },
  });
  assert.deepEqual(
    context.selectedBy.map((item) => item.turnId),
    ['old-feedback-source'],
  );
  for (const limit of [0, 81, 1.5, NaN])
    await assert.rejects(() => readNativeGoalResults(s.root, 'change', s.input.id, { limit }));
});

async function candidateDeclaration(root, producer) {
  const prefix = '.clinx/inbox/goal-' + randomUUID();
  await put(join(root, prefix + '-build.json'), '{"build":"actual-fixture-build"}');
  await put(join(root, prefix + '-app.js'), 'export const greeting = "Saved goal artifact";');
  return {
    version: 1,
    id: randomUUID(),
    title: 'Native goal experience',
    producer,
    components: [
      {
        id: 'web',
        title: 'Saved web result',
        summary: 'Inspect the original greeting',
        build: {
          identity: 'goal-fixture-build',
          inputs: [
            {
              source: 'main',
              scope: 'Declared build inputs',
              files: [{ path: 'src/old.js', sha256: 'a'.repeat(64) }],
            },
          ],
          configuration: [{ name: 'runtime', identity: 'fixture-v1' }],
          records: ['build-record'],
        },
        artifacts: ['web-module'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'web-module', kind: 'local', original: 'module' }],
    entries: [
      {
        id: 'browser',
        title: 'Open saved goal result',
        kind: 'web',
        url: 'https://example.test/goal-result',
        components: ['web'],
      },
    ],
    originals: [
      {
        id: 'build-record',
        path: prefix + '-build.json',
        description: 'Original build declaration',
      },
      { id: 'module', path: prefix + '-app.js', description: 'Actual retained module' },
    ],
    limitations: ['Fixture only; no current runtime or business acceptance is asserted'],
  };
}
test('a running native goal registers exact producer originals and its completed report selects the candidate without a fake operation', async (t) => {
  const s = await setup(t),
    active = nativeTurn('actual-producer-turn', 'inProgress', 'Building actual result');
  s.f.state.turns = [active];
  // Changing fixture state emits no native event; explicitly retain the exact active turn.
  const observed = await s.goals.observe('change', s.input.id);
  assert.equal(observed.nativeIssue, null);
  assert.equal(observed.goal.status, 'active');
  assert.deepEqual(
    observed.turns.map((turn) => ({ turnId: turn.turnId, state: turn.state })),
    [{ turnId: active.id, state: 'inProgress' }],
  );
  const before = mutations(s.f);
  const producer = await candidateGoalProducer(s.root, 'change', s.input.id);
  assert.equal(producer.producer.kind, 'native-goal');
  assert.equal(producer.producer.id, s.input.id);
  assert.equal(producer.turn, active.id);
  assert.equal(producer.state, 'inProgress');
  const command = cli(
    s.root,
    'candidate',
    'producer',
    'change',
    '--delivery',
    s.input.id,
    '--turn',
    active.id,
  );
  assert.equal(command.status, 0, command.err);
  assert.deepEqual(command.out, producer, 'CLI preserves the same exact native producer original');
  const declaration = await candidateDeclaration(s.root, producer.producer);
  const preview = await previewCandidate(s.root, 'change', declaration);
  const saved = await saveCandidate(s.root, 'change', declaration, {
    expectedPreviewDigest: preview.digest,
  });
  const final = nativeTurn(
    active.id,
    'completed',
    s.message(s.selected, {
      candidates: [{ id: declaration.id, digest: saved.digest }],
    }),
  );
  await s.finish([final]);
  const view = await reviewResults(s.root, 'change', { delivery: s.input.id });
  assert.equal(view.work, null);
  assert.equal(view.candidates.selection.kind, 'delivery');
  assert.deepEqual(
    view.candidates.records.map((record) => record.reference),
    [{ id: declaration.id, digest: saved.digest }],
  );
  assert.equal(view.candidates.records[0].components[0].feedback.work, undefined);
  assert.deepEqual(view.candidates.records[0].details.producer, producer.producer);
  assert.equal(view.candidates.records[0].components[0].runtime.relation, 'unknown');
  assert.equal(view.candidates.history, undefined);
  assert.notEqual(
    view.nativeGoal.turns[0].digest,
    producer.producer.turnDigest,
    'completion is a new native observation; registration preserves its original',
  );
  assert.equal((await readCandidate(s.root, 'change', declaration.id)).manifest.work, undefined);
  assert.equal(
    (await readCandidateGoalProducer(s.root, 'change', producer.producer)).turn.turn.status,
    'inProgress',
  );
  assert.deepEqual(
    mutations(s.f),
    before,
    'producer and result readers never send a new goal or turn',
  );

  const headPath = join(s.directory, 'native/head.json'),
    head = await readFile(headPath);
  await put(headPath, '{"broken":true}');
  assert.equal(
    (await readCandidate(s.root, 'change', declaration.id)).state,
    'available',
    'the immutable producer proof does not depend on the mutable current-history pointer',
  );
  await put(headPath, head);
  const original = join(s.directory, 'native', producer.producer.turnFile);
  await put(original, '{}');
  const corrupt = await readCandidate(s.root, 'change', declaration.id);
  assert.equal(corrupt.state, 'unknown');
  const unavailable = await reviewResults(s.root, 'change', { delivery: s.input.id });
  assert.equal(unavailable.candidates.records.length, 0);
  assert.ok(unavailable.candidates.issues.length);
});

test('native candidate lookup refuses recency selection and verifies explicit turn and request identity', async (t) => {
  const s = await setup(t);
  await s.finish([nativeTurn('saved-newer'), nativeTurn('saved-older')]);
  await assert.rejects(
    () => candidateGoalProducer(s.root, 'change', s.input.id),
    /no unique active turn/,
  );
  const exact = await candidateGoalProducer(s.root, 'change', s.input.id, 'saved-older');
  assert.equal(exact.turn, 'saved-older');
  await assert.rejects(
    () => candidateGoalProducer(s.root, 'change', s.input.id, 'unobserved'),
    /exact native turn has not been archived in this history snapshot/,
  );
  await assert.rejects(
    () =>
      readCandidateGoalProducer(s.root, 'change', {
        ...exact.producer,
        requestDigest: '0'.repeat(64),
      }),
    /prepared inputs/,
  );
  await assert.rejects(
    () =>
      readCandidateGoalProducer(s.root, 'change', {
        ...exact.producer,
        goalIdentityDigest: '0'.repeat(64),
      }),
    /goal identity/,
  );
  await assert.rejects(
    () => readCandidateGoalProducer(s.root, 'change', { ...exact.producer, turnId: 'saved-newer' }),
    /turn identity/,
  );
});
