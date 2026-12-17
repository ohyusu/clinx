import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs, { readFile, readdir, realpath, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';
import {
  previewDeliveryAuthorization,
  saveDeliveryAuthorization,
} from '../dist/delivery-authorization.js';
import { hostPolicyDigest } from '../dist/review-host-turns.js';
import { readDeliveryProgress } from '../dist/delivery-progress.js';
import {
  captureDeliveryDecisionBasis,
  reviewDeliveryDecisions,
  saveDeliveryDecisions,
  readDeliveryDecisionSubmission,
  readDeliveryDecisionRebind,
  assertDeliveryDecisionChain,
  assertDeliveryDecisionCurrent,
} from '../dist/delivery-decisions.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
async function setup(t, options = {}) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskPath = join(root, 'clinx/tasks/change/contract.json'),
    contract = await parse(taskPath),
    delivery = randomUUID(),
    workspace = await openWorkspace(root);
  Object.assign(contract, {
    mode: 'design',
    intake: { text: 'Retain the original saved selection.', state: 'needs-review' },
    authority: ['Local engineering only.'],
    nonGoals: ['No unrelated feature changes.'],
  });
  await json(taskPath, contract);
  const auth = await previewDeliveryAuthorization(root, 'change', {
    deliveryId: delivery,
    intent: 'local-delivery',
    locale: 'en',
    expectedConfigDigest: sha256(canonical(workspace.config)),
    expectedContractDigest: sha256(canonical(contract)),
  });
  await saveDeliveryAuthorization(root, 'change', auth.saveInput);
  const authorized = await parse(taskPath),
    operation = randomUUID(),
    session = randomUUID(),
    native = {
      model: 'original-delivery-decision-fixture',
      modelProvider: 'fixture',
      cwd: root,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: { type: 'workspaceWrite' },
    },
    createdAt = new Date().toISOString(),
    request = {
      version: 1,
      taskId: 'change',
      operation,
      input: {
        version: 1,
        kind: 'clinx-delivery-start',
        id: delivery,
        expectedPreview: {
          id: randomUUID(),
          session,
          source: 'main',
          focus: 'build',
          locale: 'en',
          expectedDigest: 'a'.repeat(64),
          nativeDigest: 'b'.repeat(64),
        },
        authorization: auth.saveInput,
        policy: { version: 1, maxRounds: 3 },
      },
      native,
      policyDigest: hostPolicyDigest(native),
      checkout: { state: 'unavailable' },
      cwd: root,
      socket: { path: join(root, 'original-unused.sock'), dev: 1, ino: 1, uid: 501 },
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 20 * 60 * 1000).toISOString(),
    },
    base = join(root, '.clinx/delivery-delegations/change', delivery);
  await json(join(base, 'request.json'), request);
  const state = { root, taskPath, authorized, request, base, options };
  state.select = async (patch = {}, id = operation) => {
    const directory = join(root, '.clinx/browser-host-operations/change', id),
      current = await readTask(await openWorkspace(root), 'change'),
      source = options.contractCitation ? 'clinx/tasks/change/contract.json' : 'src/input.txt',
      citations = [
        {
          ...(options.contractCitation ? {} : { source: 'main' }),
          path: source,
          sha256: sha256(await readFile(join(root, source))),
        },
      ],
      report = {
        version: 2,
        kind: 'clinx-delivery-progress',
        taskId: 'change',
        delivery,
        operation: id,
        basisDigest: 'a'.repeat(64),
        disposition: 'blocked',
        summary: 'Original implementation needs an explicit business choice.',
        remaining: ['Apply the chosen value and verify the original behavior.'],
        blockers: [
          {
            kind: 'decision',
            description: 'Choose the saved-value behavior.',
            decision: {
              id: 'selection',
              question: 'Should the saved selection remain available after reopening?',
              impact: 'Determines the original persistence behavior.',
              citations,
              options: [
                { id: 'retain', label: 'Retain it', tradeoff: 'Keep the original saved value.' },
                { id: 'clear', label: 'Clear it', tradeoff: 'Start without a saved value.' },
              ],
            },
          },
          {
            kind: 'decision',
            description: 'Choose the original retention limit.',
            decision: {
              id: 'limit',
              question: 'How many saved values are retained?',
              impact: 'Determines the bounded retention count.',
              citations,
              input: {
                kind: 'number',
                label: 'Retention count',
                minimum: 1,
                maximum: 5,
                integer: true,
                unit: 'values',
              },
            },
          },
        ],
        ...patch,
      },
      nativeRequest = {
        version: 1,
        taskId: 'change',
        input: {
          id,
          session,
          source: 'main',
          focus: 'build',
          locale: 'en',
          expectedDigest: report.basisDigest,
          nativeDigest: 'b'.repeat(64),
        },
        createdAt,
        cwd: root,
        taskDigest: current.taskDigest,
        policyDigest: request.policyDigest,
        continuationDigest: sha256('Original delivery continuation'),
        socket: request.socket,
      },
      output = {
        version: 1,
        id,
        taskId: 'change',
        requestDigest: sha256(canonical(nativeRequest)),
        threadId: session,
        turnId: 'original-turn-' + id,
        recordedAt: createdAt,
        messages: [
          {
            id: 'original-final-' + id,
            phase: 'final_answer',
            text: '```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```',
            truncated: false,
          },
        ],
        fileChanges: [],
        diff: null,
        incomplete: false,
      },
      outputBytes = JSON.stringify(output) + '\n';
    await json(join(directory, 'request.json'), nativeRequest);
    await put(join(directory, 'continuation.md'), 'Original delivery continuation');
    await put(join(directory, 'output.json'), outputBytes);
    await json(join(directory, 'result.json'), {
      version: 1,
      id,
      taskId: 'change',
      requestDigest: sha256(canonical(nativeRequest)),
      state: 'completed',
      turn: output.turnId,
      finishedAt: createdAt,
      error: null,
      outputDigest: sha256(outputBytes),
    });
    const progress = await readDeliveryProgress(root, 'change', { operation: id, delivery });
    return {
      delivery,
      requestDigest: sha256(canonical(request)),
      operation: id,
      progressDigest: progress.progressDigest,
    };
  };
  state.selected = await state.select(options.report);
  state.prepare = async (selected = state.selected) => {
    const captured = await captureDeliveryDecisionBasis(root, 'change', selected),
      selection = { ...selected, basisDigest: captured.basisDigest },
      view = await reviewDeliveryDecisions(root, 'change', selection),
      input = {
        version: 1,
        id: randomUUID(),
        ...selected,
        expectedBasisDigest: captured.basisDigest,
        expectedConfigDigest: view.configDigest,
        expectedContractDigest: view.contractDigest,
        choices: [
          { questionId: 'selection', option: 'retain' },
          { questionId: 'limit', value: 3 },
        ],
      };
    return { selection, view, input };
  };
  return state;
}

test('typed questions save one exact decision-only revision and retain readable history without promoting source applicability', async (t) => {
  const f = await setup(t, { contractCitation: true }),
    prepared = await f.prepare();
  assert.equal(prepared.view.state, 'ready');
  assert.equal(prepared.view.questions.length, 2);
  assert.equal(prepared.view.questions[0].recommendation, undefined);
  const before = await readFile(f.taskPath),
    [saved, retry] = await Promise.all([
      saveDeliveryDecisions(f.root, 'change', prepared.input),
      saveDeliveryDecisions(f.root, 'change', prepared.input),
    ]);
  assert.equal(saved.saved, true);
  assert.equal(retry.saved, true);
  assert.deepEqual(retry.reference, saved.reference);
  assert.deepEqual(retry.decisionIntent, saved.decisionIntent);
  assert.equal(saved.decisionIntent.intent.target.kind, 'manual');
  assert.equal(saved.decisionIntent.intent.source.operation, prepared.input.operation);
  assert.equal(saved.decisionIntent.intent.source.reportDigest, prepared.input.progressDigest);
  assert.ok(saved.alreadyRecorded || retry.alreadyRecorded);
  const current = await parse(f.taskPath);
  assert.equal(current.decisions.length, 2);
  assert.equal(current.decisions[0].choice, 'Retain it');
  assert.equal(current.decisions[1].choice, '3 values');
  for (const field of ['intake', 'authority', 'nonGoals', 'scope', 'mode', 'deliveryAuthorization'])
    assert.deepEqual(current[field], f.authorized[field]);
  assert.equal((await readdir(join(f.root, 'clinx/tasks/change/revisions'))).length, 2);
  const proof = await readDeliveryDecisionRebind(
    f.root,
    'change',
    f.request.input.id,
    saved.reference,
  );
  assert.deepEqual(proof.beforeContract, JSON.parse(before));
  assert.deepEqual(proof.afterContract, current);
  assert.deepEqual(proof.decisionIntent, saved.decisionIntent);
  await assertDeliveryDecisionCurrent(f.root, 'change', f.request.input.id, saved.reference);
  await assertDeliveryDecisionChain(
    f.root,
    'change',
    f.request.input.id,
    [saved.reference],
    f.authorized,
  );
  await put(join(f.root, 'src/input.txt'), 'A later authorized implementation changed the source.');
  await readDeliveryDecisionRebind(f.root, 'change', f.request.input.id, saved.reference);
  await assert.rejects(
    assertDeliveryDecisionCurrent(f.root, 'change', f.request.input.id, saved.reference),
    /basis changed/,
  );
  assert.equal(
    (await reviewDeliveryDecisions(f.root, 'change', prepared.selection)).state,
    'saved',
  );
  const snapshot = await readFile(f.taskPath);
  const submission = await readDeliveryDecisionSubmission(
    f.root,
    'change',
    f.request.input.id,
    saved.id,
  );
  assert.equal(submission.state, 'saved');
  assert.equal(submission.inputDigest, saved.inputDigest);
  assert.deepEqual(submission.decisionIntent, saved.decisionIntent);
  assert.deepEqual(await readFile(f.taskPath), snapshot);
  assert.equal(
    (await saveDeliveryDecisions(f.root, 'change', prepared.input)).alreadyRecorded,
    true,
  );
});

test('legacy text blockers have no fabricated answer form or decision basis', async (t) => {
  const f = await setup(t, {
    report: {
      version: 1,
      blockers: [{ kind: 'decision', description: 'Original untyped blocker.' }],
    },
  });
  await assert.rejects(captureDeliveryDecisionBasis(f.root, 'change', f.selected), /typed blocked/);
  await assert.rejects(readdir(join(f.base, 'decisions')), { code: 'ENOENT' });
});

test('wrong identities, recommendations, invalid scalar answers and source changes cannot be saved as user decisions', async (t) => {
  const f = await setup(t),
    prepared = await f.prepare(),
    before = await readFile(f.taskPath);
  for (const patch of [
    { progressDigest: '0'.repeat(64) },
    { requestDigest: '0'.repeat(64) },
    { expectedBasisDigest: '0'.repeat(64) },
    {
      choices: [
        { questionId: 'selection', option: 'invented' },
        { questionId: 'limit', value: 3 },
      ],
    },
    {
      choices: [
        { questionId: 'selection', option: 'retain' },
        { questionId: 'limit', value: 0 },
      ],
    },
    {
      choices: [
        { questionId: 'selection', option: 'retain' },
        { questionId: 'limit', value: 1.5 },
      ],
    },
    { choices: [{ questionId: 'selection', option: 'retain' }] },
  ])
    await assert.rejects(
      saveDeliveryDecisions(f.root, 'change', { ...prepared.input, ...patch, id: randomUUID() }),
    );
  assert.deepEqual(await readFile(f.taskPath), before);
  await put(join(f.root, 'src/input.txt'), 'Unrelated concurrent edit');
  assert.equal(
    (await reviewDeliveryDecisions(f.root, 'change', prepared.selection)).state,
    'unavailable',
  );
  await assert.rejects(saveDeliveryDecisions(f.root, 'change', prepared.input), /basis.*current/);
  assert.deepEqual(await readFile(f.taskPath), before);
});

test('answers remain saved when a later source change blocks continuation, and expiration never changes save authority', async (t) => {
  const f = await setup(t),
    prepared = await f.prepare(),
    originalRename = fs.rename,
    originalNow = Date.now;
  let changed = false;
  fs.rename = async (from, to) => {
    const result = await originalRename(from, to);
    if (to === f.taskPath && !changed) {
      changed = true;
      await put(join(f.root, 'src/input.txt'), 'Concurrent edit after the answers were committed.');
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    Date.now = () => originalNow() + 21 * 60 * 1000;
    const saved = await saveDeliveryDecisions(f.root, 'change', prepared.input);
    assert.equal(saved.saved, true);
    assert.equal(changed, true);
    assert.equal((await parse(f.taskPath)).decisions.length, 2);
    await readDeliveryDecisionRebind(f.root, 'change', f.request.input.id, saved.reference);
    await assert.rejects(
      assertDeliveryDecisionCurrent(f.root, 'change', f.request.input.id, saved.reference),
      /basis changed/,
    );
  } finally {
    fs.rename = originalRename;
    Date.now = originalNow;
    syncBuiltinESMExports();
  }
});

test('a lost answer receipt is read-only pending until the same submission recovers without repeating its revision', async (t) => {
  const f = await setup(t),
    prepared = await f.prepare(),
    originalLink = fs.link,
    target = join(f.base, 'decisions/answers', prepared.input.id, 'result.json');
  let failed = false;
  fs.link = async (from, to) => {
    if (to === target && !failed) {
      failed = true;
      throw Object.assign(new Error('Original receipt publication failure'), { code: 'EIO' });
    }
    return originalLink(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      saveDeliveryDecisions(f.root, 'change', prepared.input),
      /receipt publication/,
    );
  } finally {
    fs.link = originalLink;
    syncBuiltinESMExports();
  }
  const after = await readFile(f.taskPath),
    revisions = await readdir(join(f.root, 'clinx/tasks/change/revisions'));
  assert.equal(
    (await readDeliveryDecisionSubmission(f.root, 'change', f.request.input.id, prepared.input.id))
      .state,
    'pending',
  );
  await assert.rejects(readFile(target), { code: 'ENOENT' });
  const recovered = await saveDeliveryDecisions(f.root, 'change', prepared.input);
  assert.equal(recovered.saved, true);
  assert.equal(recovered.alreadyRecorded, true);
  assert.deepEqual(await readFile(f.taskPath), after);
  assert.deepEqual(await readdir(join(f.root, 'clinx/tasks/change/revisions')), revisions);
  await assert.rejects(
    saveDeliveryDecisions(f.root, 'change', {
      ...prepared.input,
      choices: [
        { questionId: 'selection', option: 'clear' },
        { questionId: 'limit', value: 3 },
      ],
    }),
    /different answers/,
  );
  await assert.rejects(
    saveDeliveryDecisions(f.root, 'change', { ...prepared.input, id: randomUUID() }),
    /another answer submission/,
  );
});

test('two decision generations form an exact chain; reordering, scope edits and a third generation are refused', async (t) => {
  const f = await setup(t),
    first = await f.prepare(),
    one = await saveDeliveryDecisions(f.root, 'change', first.input),
    secondSelection = await f.select({}, randomUUID()),
    second = await f.prepare(secondSelection),
    two = await saveDeliveryDecisions(f.root, 'change', second.input);
  await assertDeliveryDecisionChain(
    f.root,
    'change',
    f.request.input.id,
    [one.reference, two.reference],
    f.authorized,
  );
  await assert.rejects(
    assertDeliveryDecisionChain(
      f.root,
      'change',
      f.request.input.id,
      [two.reference, one.reference],
      f.authorized,
    ),
    /exact append-only chain/,
  );
  await assert.rejects(
    assertDeliveryDecisionChain(
      f.root,
      'change',
      f.request.input.id,
      [one.reference, one.reference],
      f.authorized,
    ),
    /Duplicate/,
  );
  const third = await f.prepare(await f.select({}, randomUUID()));
  await assert.rejects(saveDeliveryDecisions(f.root, 'change', third.input), /two-generation/);
  const changed = await parse(f.taskPath);
  changed.scope.push('Unrelated additional delivery');
  await json(f.taskPath, changed);
  await assert.rejects(
    assertDeliveryDecisionChain(
      f.root,
      'change',
      f.request.input.id,
      [one.reference, two.reference],
      f.authorized,
    ),
    /outside the exact delivery answers/,
  );
});

test('a pending submission cannot claim an unrelated task revision as its committed answer', async (t) => {
  const f = await setup(t),
    prepared = await f.prepare(),
    saved = await saveDeliveryDecisions(f.root, 'change', prepared.input),
    proof = await readDeliveryDecisionRebind(f.root, 'change', f.request.input.id, saved.reference),
    revision = await parse(join(f.root, proof.revision.path));
  await rm(join(f.base, 'decisions/answers', saved.id, 'result.json'));
  revision.reason = 'Unrelated task revision with no user-answer submission identity.';
  await json(join(f.root, proof.revision.path), revision);
  await assert.rejects(
    saveDeliveryDecisions(f.root, 'change', prepared.input),
    /unambiguous decision-only/,
  );
  assert.equal(
    (await readDeliveryDecisionSubmission(f.root, 'change', f.request.input.id, saved.id)).state,
    'pending',
  );
});

test('tampered answer revisions and native outputs never survive historical read or submission recovery', async (t) => {
  for (const kind of ['revision', 'native-output', 'missing-request'])
    await t.test(kind, async (t) => {
      const f = await setup(t),
        prepared = await f.prepare(),
        saved = await saveDeliveryDecisions(f.root, 'change', prepared.input),
        record = await readDeliveryDecisionRebind(
          f.root,
          'change',
          f.request.input.id,
          saved.reference,
        );
      if (kind === 'revision') await put(join(f.root, record.revision.path), '{}');
      else if (kind === 'missing-request')
        await rm(join(f.base, 'decisions/answers', saved.id, 'request.json'));
      else
        await put(
          join(
            f.root,
            '.clinx/browser-host-operations/change',
            f.selected.operation,
            'output.json',
          ),
          '{}',
        );
      await assert.rejects(
        readDeliveryDecisionRebind(f.root, 'change', f.request.input.id, saved.reference),
      );
      assert.equal(
        (await readDeliveryDecisionSubmission(f.root, 'change', f.request.input.id, saved.id))
          .state,
        'invalid',
      );
    });
});
