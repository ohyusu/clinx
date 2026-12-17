import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { reviewPlan, previewReviewPlan, saveRecordedReviewPlan } from '../dist/review-plan.js';
import { reviewScenarios, previewScenarios, saveScenarios } from '../dist/review-scenarios.js';
import { taskHandoff, workItemActionContext } from '../dist/task-handoff.js';
import {
  parseTask,
  hostTurnPreviewInputSchema,
  hostContinuationInputSchema,
} from '../dist/schema.js';
import {
  reviewWorkItems,
  previewWorkItems,
  saveWorkItems,
  reviewWorkItemProgress,
  saveWorkItemProgress,
  inspectWorkItemProgress,
  selectedWorkItemContext,
  workItemProgressBasisDigest,
} from '../dist/work-items.js';

const item = (id, sources, dependsOn = []) => ({
  id,
  title: `Prepare ${id}`,
  outcome: `A concrete ${id} result can be reviewed`,
  sources,
  dependsOn,
});
async function setup(
  t,
  workItems = [
    item('api', ['service']),
    item('web', ['main'], ['api']),
    item('client', ['client']),
  ],
) {
  const root = await fixture((config) => {
    config.sources.push(
      { id: 'service', path: 'service', inputs: ['src'] },
      { id: 'client', path: 'client', inputs: ['src'] },
    );
    config.checks[0].command = [
      process.execPath,
      '-e',
      "require('fs').writeFileSync('forbidden-execution.txt','must not run')",
    ];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await put(join(root, 'service/src/input.txt'), 'API baseline');
  await put(join(root, 'client/src/input.txt'), 'Client baseline');
  const task = {
    ...contract(),
    sources: ['main', 'service', 'client'],
    ...(workItems.length ? { workItems } : {}),
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  return { root, task };
}
async function input(root, id, overrides = {}) {
  const review = await reviewWorkItemProgress(root, 'change', id);
  return {
    id: randomUUID(),
    expectedHead: review.head,
    expectedBasisDigest: review.basisDigest,
    state: 'active',
    actor: 'Local synthetic engineer',
    summary: 'Working on the scoped result',
    next: 'Inspect the relevant result before a separate review',
    blockers: [],
    ...overrides,
  };
}

async function saveCompletionStandards(root, edit = (plan) => plan) {
  const current = await reviewPlan(root, 'change');
  const plan = edit({
    defaultClaim: current.task.defaultClaim,
    claims: [...current.task.claims],
    obligations: structuredClone(current.task.obligations),
  });
  const proposed = {
    expectedConfigDigest: current.configDigest,
    expectedContractDigest: current.contractDigest,
    reason: 'Explicitly confirm the current completion standards',
    plan,
  };
  const preview = await previewReviewPlan(root, 'change', proposed);
  return saveRecordedReviewPlan(root, 'change', {
    ...proposed,
    expectedPreviewDigest: preview.digest,
    requestId: randomUUID(),
    submission: new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID(),
  });
}

const progressPath = (root, saved) =>
  join(
    root,
    '.clinx/work-item-progress/change',
    saved.record.workItem,
    `${String(saved.record.sequence).padStart(6, '0')}-${saved.id}.json`,
  );

test('legacy task stays optional; declaration preview validates graph references and CAS without execution', async (t) => {
  const { root, task } = await setup(t, []);
  const original = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const initial = await reviewWorkItems(root, 'change');
  assert.deepEqual(initial.items, []);
  assert.equal('workItems' in initial.task, false);
  const draft = {
    expectedConfigDigest: initial.configDigest,
    expectedContractDigest: initial.contractDigest,
    reason: 'Divide independent engineering work explicitly',
    workItems: [item('api', ['service']), item('web', ['main'], ['api'])],
  };
  const preview = await previewWorkItems(root, 'change', draft);
  assert.deepEqual(preview.changes.added, ['api', 'web']);
  assert.equal(preview.executed, false);
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), original);
  await assert.rejects(
    saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: '0'.repeat(64) }),
    /draft changed/,
  );
  await saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  const saved = await reviewWorkItems(root, 'change');
  assert.deepEqual(saved.task.workItems, draft.workItems);
  assert.equal(saved.items[1].readiness.state, 'waiting');
  await assert.rejects(
    saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: preview.digest }),
    /agreement changed/,
  );
  assert.equal((await readdir(join(root, 'clinx/tasks/change/revisions'))).length, 1);
  assert.equal((await readdir(root)).includes('forbidden-execution.txt'), false);
  for (const workItems of [
    [item('api', ['service']), item('API', ['main'])],
    [item('api', ['service'], ['missing'])],
    [item('api', ['service'], ['api'])],
    [item('api', ['service'], ['web']), item('web', ['main'], ['api'])],
    [{ ...item('api', ['service']), scenarios: ['missing'] }],
    [item('api', ['service', 'service'])],
    [item('api', ['outside'])],
  ])
    assert.throws(() => parseTask({ ...task, workItems }));
});

test('only explicit current local handoff releases dependencies; independent progress and source inputs stay separate', async (t) => {
  const { root } = await setup(t);
  const before = await reviewWorkItems(root, 'change');
  assert.equal(before.items[0].readiness.state, 'available');
  assert.equal(before.items[1].readiness.state, 'waiting');
  assert.deepEqual(before.items[1].readiness.blockedDependencies, ['api']);
  assert.equal(before.items[2].readiness.state, 'available');
  const clientBasis = before.items[2].basisDigest;
  const blocked = await input(root, 'api', {
    state: 'blocked',
    blockers: ['Await a reviewed interface'],
  });
  await saveWorkItemProgress(root, 'change', 'api', blocked);
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'api')).readiness.state,
    'available',
    'own blocker does not prohibit diagnosis',
  );
  assert.equal((await reviewWorkItemProgress(root, 'change', 'client')).basisDigest, clientBasis);
  await assert.rejects(
    saveWorkItemProgress(root, 'change', 'web', await input(root, 'web', { state: 'handoff' })),
    /handoff requires/,
  );
  await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', {
      state: 'handoff',
      summary: 'Locally declared ready for the dependent engineer',
    }),
  );
  const readyWeb = await reviewWorkItemProgress(root, 'change', 'web');
  assert.equal(readyWeb.readiness.state, 'available');
  assert.equal(readyWeb.basis.dependencies[0].state, 'handoff');
  assert.equal(readyWeb.basis.dependencies[0].ready, true);
  const handoffWeb = await saveWorkItemProgress(
    root,
    'change',
    'web',
    await input(root, 'web', { state: 'handoff' }),
  );
  assert.equal(handoffWeb.record.trust, 'local-progress-not-attested');
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'web')).current.applicability,
    'current',
    'saving own progress does not stale its basis',
  );
  await put(join(root, 'service/src/input.txt'), 'Changed API input');
  const changed = await reviewWorkItems(root, 'change');
  assert.equal(changed.items[0].current.applicability, 'stale');
  assert.equal(changed.items[1].current.applicability, 'stale');
  assert.equal(changed.items[1].readiness.state, 'waiting');
  assert.equal(changed.items[2].basisDigest, clientBasis);
  assert.equal((await readdir(root)).includes('forbidden-execution.txt'), false);
});

test('transitive dependency handoffs become unusable when an ancestor changes', async (t) => {
  const { root } = await setup(t, [
    item('api', ['service']),
    item('web', ['main'], ['api']),
    item('client', ['client'], ['web']),
  ]);
  for (const id of ['api', 'web', 'client'])
    await saveWorkItemProgress(root, 'change', id, await input(root, id, { state: 'handoff' }));
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'client')).readiness.state,
    'available',
  );
  await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api', { state: 'active' }));
  const review = await reviewWorkItemProgress(root, 'change', 'client');
  assert.equal(review.readiness.state, 'waiting');
  assert.equal(review.current.applicability, 'stale');
  assert.equal(review.basis.dependencies[0].ready, false);
});

test('UUID recovers exact original across later events, source drift, and removed declaration; different payload never overwrites', async (t) => {
  const { root, task } = await setup(t);
  const firstInput = await input(root, 'api');
  const first = await saveWorkItemProgress(root, 'change', 'api', firstInput);
  const bytes = await readFile(progressPath(root, first));
  await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'blocked', blockers: ['Need more context'] }),
  );
  await put(join(root, 'service/src/input.txt'), 'Later source drift');
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...task,
    workItems: [item('client', ['client'])],
  });
  const repeated = await saveWorkItemProgress(root, 'change', 'api', firstInput);
  assert.equal(repeated.alreadyRecorded, true);
  assert.equal(repeated.record.sequence, 1);
  assert.equal(repeated.sha256, sha256(bytes));
  assert.deepEqual(
    (await inspectWorkItemProgress(root, 'change', 'api', firstInput.id)).record.input,
    firstInput,
  );
  await assert.rejects(
    saveWorkItemProgress(root, 'change', 'api', { ...firstInput, summary: 'Different' }),
    /Operation ID already exists/,
  );
  assert.equal(await inspectWorkItemProgress(root, 'change', 'client', firstInput.id), null);
  assert.deepEqual(await readFile(progressPath(root, first)), bytes);
});

test('CAS distinguishes progress head and scoped source basis, and no lost update is replayed', async (t) => {
  const { root } = await setup(t);
  const old = await input(root, 'api');
  await saveWorkItemProgress(root, 'change', 'api', { ...old, id: randomUUID() });
  await assert.rejects(saveWorkItemProgress(root, 'change', 'api', old), /progress changed/);
  const sourceOld = await input(root, 'api');
  await put(join(root, 'service/src/input.txt'), 'New source');
  await assert.rejects(saveWorkItemProgress(root, 'change', 'api', sourceOld), /inputs changed/);
  const latest = await input(root, 'api');
  const results = await Promise.allSettled([
    saveWorkItemProgress(root, 'change', 'api', latest),
    saveWorkItemProgress(root, 'change', 'api', { ...latest, id: randomUUID() }),
  ]);
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal((await reviewWorkItemProgress(root, 'change', 'api')).latestSequence, 2);
});

test('unreadable independent source does not block available item; own missing input can be recorded but cannot hand off', async (t) => {
  const { root } = await setup(t);
  await rm(join(root, 'client'), { recursive: true });
  const overview = await reviewWorkItems(root, 'change');
  assert.equal(overview.items[0].readiness.state, 'available');
  assert.equal(overview.items[2].readiness.state, 'unknown');
  await saveWorkItemProgress(
    root,
    'change',
    'client',
    await input(root, 'client', { state: 'blocked', blockers: ['Locate the client checkout'] }),
  );
  await assert.rejects(
    saveWorkItemProgress(
      root,
      'change',
      'client',
      await input(root, 'client', { state: 'handoff' }),
    ),
    /handoff requires/,
  );
  const selected = await selectedWorkItemContext(root, 'change', overview.items[0].selection);
  assert.equal(selected.readiness.state, 'available');
  assert.deepEqual(selected.contextSourceIds, ['service']);
});

test('selected context fixes item declaration and recursively captures only needed source scope; schemas retain explicit selection', async (t) => {
  const { root, task } = await setup(t);
  const review = await reviewWorkItemProgress(root, 'change', 'web');
  const selected = await selectedWorkItemContext(root, 'change', review.selection);
  assert.deepEqual(selected.sourceIds, ['main']);
  assert.deepEqual(selected.contextSourceIds, ['main', 'service']);
  await put(join(root, 'AGENTS.md'), 'Workspace navigation');
  await put(join(root, 'service/AGENTS.md'), 'Required API project navigation');
  await put(join(root, 'client/AGENTS.md'), 'Independent client navigation');
  const handoff = await taskHandoff(root, 'change', { workItem: review.selection, focus: 'build' });
  assert.deepEqual(
    handoff.snapshot.engineeringNavigation.roots.map((g) => g.source),
    ['main', 'service'],
  );
  assert.ok(
    handoff.snapshot.engineeringNavigation.roots.every((g) =>
      g.entries.some((e) => e.path === 'AGENTS.md'),
    ),
  );
  assert.equal(selected.item.id, 'web');
  const parsed = hostTurnPreviewInputSchema.parse({
    session: randomUUID(),
    workItem: review.selection,
  });
  assert.deepEqual(parsed.workItem, review.selection);
  assert.deepEqual(
    hostContinuationInputSchema.parse({
      id: randomUUID(),
      host: 'codex',
      session: randomUUID(),
      expectedDigest: 'a'.repeat(64),
      workItem: review.selection,
    }).workItem,
    review.selection,
  );
  await assert.rejects(
    selectedWorkItemContext(root, 'change', {
      ...review.selection,
      declarationDigest: '0'.repeat(64),
    }),
    /declaration changed/,
  );
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...task,
    workItems: task.workItems.map((entry) =>
      entry.id === 'web' ? { ...entry, outcome: 'Changed result' } : entry,
    ),
  });
  await assert.rejects(
    selectedWorkItemContext(root, 'change', review.selection),
    /declaration changed/,
  );
});

test('renaming the requirement leaves recorded progress current', async (t) => {
  const { root, task } = await setup(t);
  await saveWorkItemProgress(
    root,
    'change',
    'client',
    await input(root, 'client', { state: 'handoff' }),
  );
  await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api'));
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'client')).current.applicability,
    'current',
  );
  // The title is how people refer to the requirement, not what the item was
  // built against; renaming it must not revoke an existing handoff.
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...task,
    title: 'A newly reviewed task definition',
  });
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'client')).current.applicability,
    'current',
  );
});

test('saving unchanged completion standards preserves a checked dependency while retaining distinct save identities', async (t) => {
  const { root } = await setup(t);
  const saved = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  const originalHistory = await readFile(progressPath(root, saved));
  const before = await reviewWorkItemProgress(root, 'change', 'api');
  assert.equal((await reviewWorkItemProgress(root, 'change', 'web')).readiness.state, 'available');

  const first = await saveCompletionStandards(root);
  const second = await saveCompletionStandards(root);
  assert.equal(first.state, 'saved');
  assert.equal(second.state, 'saved');
  assert.notEqual(first.record.revision, second.record.revision);
  const currentTask = JSON.parse(
    await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'),
  );
  assert.equal(currentTask.completionPlanSave.revision, second.record.revision);

  const after = await reviewWorkItemProgress(root, 'change', 'api');
  assert.equal(after.current.applicability, 'current');
  assert.deepEqual(after.head, before.head);
  assert.equal(after.basis.sharedTaskDigest, before.basis.sharedTaskDigest);
  assert.notEqual(
    after.basis.taskDigest,
    before.basis.taskDigest,
    'The full audit binding retains the new save identity',
  );
  const next = await reviewWorkItemProgress(root, 'change', 'web');
  const selected = await workItemActionContext(
    root,
    'change',
    next.selection,
    'main',
    undefined,
    'build',
  );
  assert.equal(selected.readiness.state, 'available');
  assert.deepEqual(await readFile(progressPath(root, saved)), originalHistory);
  await assert.rejects(readFile(join(root, 'forbidden-execution.txt')), { code: 'ENOENT' });
});

test('real completion standards, claims and scenario changes still invalidate a checked dependency', async (t) => {
  for (const change of ['obligations', 'claims', 'scenarios']) {
    const { root } = await setup(t);
    await saveCompletionStandards(root);
    const saved = await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff' }),
    );
    const originalHistory = await readFile(progressPath(root, saved));
    assert.equal(
      (await reviewWorkItemProgress(root, 'change', 'web')).readiness.state,
      'available',
    );

    if (change === 'scenarios') {
      const current = await reviewScenarios(root, 'change');
      const proposed = {
        expectedConfigDigest: current.configDigest,
        expectedContractDigest: current.contractDigest,
        reason: 'Require observation through the actual user path',
        scenarios: [
          {
            id: 'actual-behavior',
            title: 'Observe the promised behavior',
            surfaces: ['web'],
            entry: 'Synthetic product page',
            preconditions: [],
            steps: ['Perform the declared action'],
            expected: ['Observe the completion standard'],
            recovery: 'Retain the original result and report the mismatch',
            obligations: ['behavior'],
          },
        ],
      };
      const preview = await previewScenarios(root, 'change', proposed);
      await saveScenarios(root, 'change', { ...proposed, expectedPreviewDigest: preview.digest });
    } else {
      const result = await saveCompletionStandards(root, (plan) => {
        if (change === 'obligations')
          plan.obligations[0].description =
            'The behavior must also preserve submitted input after a retry';
        else {
          plan.claims.push('consumer');
          plan.obligations[0].claims.push('consumer');
        }
        return plan;
      });
      assert.equal(result.state, 'saved', change);
    }

    const after = await reviewWorkItemProgress(root, 'change', 'api');
    assert.equal(after.current.applicability, 'stale', change);
    assert.ok(
      after.current.changes.some((entry) => entry.kind === 'shared-task'),
      change,
    );
    const next = await reviewWorkItemProgress(root, 'change', 'web');
    assert.equal(next.readiness.state, 'waiting', change);
    await assert.rejects(
      workItemActionContext(root, 'change', next.selection, 'main', undefined, 'build'),
      /waiting for checked dependencies/,
      change,
    );
    assert.deepEqual(await readFile(progressPath(root, saved)), originalHistory, change);
    await assert.rejects(readFile(join(root, 'forbidden-execution.txt')), { code: 'ENOENT' });
  }
});

test('later damaged or unexpected history never falls back to past handoff, while independent items remain usable', async (t) => {
  const { root } = await setup(t);
  const first = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  const second = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'blocked', blockers: ['Missing detail'] }),
  );
  await put(progressPath(root, second), '{"broken":');
  const review = await reviewWorkItems(root, 'change');
  assert.equal(review.items[0].latest, null);
  assert.equal(review.items[0].current.applicability, 'unknown');
  assert.equal(review.items[1].readiness.state, 'unknown');
  assert.equal(review.items[2].readiness.state, 'available');
  await assert.rejects(
    inspectWorkItemProgress(root, 'change', 'api', first.id),
    /history is incomplete/,
  );
  await assert.rejects(
    saveWorkItemProgress(root, 'change', 'api', first.record.input),
    /history is incomplete/,
  );
});

test('chain gaps, raw hash edits and scope substitution fail closed', async (t) => {
  for (const mutation of ['gap', 'raw', 'scope']) {
    const { root } = await setup(t);
    const first = await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff' }),
    );
    await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'active' }),
    );
    if (mutation === 'gap') await rm(progressPath(root, first));
    if (mutation === 'raw')
      await put(
        progressPath(root, first),
        (await readFile(progressPath(root, first), 'utf8')) + '\n',
      );
    if (mutation === 'scope')
      await json(progressPath(root, first), { ...first.record, workItem: 'client' });
    const read = await reviewWorkItemProgress(root, 'change', 'api');
    assert.equal(read.latest, null, mutation);
    assert.equal(read.current.applicability, 'unknown', mutation);
  }
});

test('progress read bounds detect excess entries and symlink escapes instead of accepting old handoff', async (t) => {
  const { root } = await setup(t);
  const first = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  const directory = join(root, '.clinx/work-item-progress/change/api');
  for (let i = 0; i < 129; i++) await put(join(directory, `extra-${i}`), '{}');
  const limited = await reviewWorkItemProgress(root, 'change', 'api');
  assert.equal(limited.history.truncated, true);
  assert.equal(limited.latest, null);
  await assert.rejects(
    inspectWorkItemProgress(root, 'change', 'api', first.id),
    /history is incomplete/,
  );
  const other = await setup(t);
  const record = await saveWorkItemProgress(
    other.root,
    'change',
    'api',
    await input(other.root, 'api'),
  );
  await rm(progressPath(other.root, record));
  await symlink(progressPath(root, first), progressPath(other.root, record));
  const escaped = await reviewWorkItemProgress(other.root, 'change', 'api');
  assert.equal(escaped.current.applicability, 'unknown');
});

test('blocked/handoff semantics require explicit facts; responsibility remains a local label', async (t) => {
  const { root } = await setup(t);
  await assert.rejects(
    saveWorkItemProgress(root, 'change', 'api', await input(root, 'api', { state: 'blocked' })),
    /concrete blocker/,
  );
  await assert.rejects(
    saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff', blockers: ['Still blocked'] }),
    ),
    /handoff requires/,
  );
  const saved = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { responsibility: { owner: 'Local role', recipient: 'Review role' } }),
  );
  assert.equal(saved.record.trust, 'local-progress-not-attested');
  assert.equal(saved.record.input.responsibility.owner, 'Local role');
  assert.equal(saved.record.previousDigest, null);
  assert.equal(
    saved.record.input.expectedBasisDigest,
    workItemProgressBasisDigest(saved.record.basis),
  );
  assert.equal((await readdir(join(root, '.clinx'))).includes('runs'), false);
});

test('removing declarations preserves progress archives and uses definition CAS without inventing UUID idempotence', async (t) => {
  const { root } = await setup(t);
  const saved = await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api'));
  const before = await reviewWorkItems(root, 'change');
  const draft = {
    expectedConfigDigest: before.configDigest,
    expectedContractDigest: before.contractDigest,
    reason: 'Revise division of work',
    workItems: [],
  };
  const preview = await previewWorkItems(root, 'change', draft);
  await saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  const after = await reviewWorkItems(root, 'change');
  assert.equal('workItems' in after.task, false);
  assert.deepEqual(after.items, []);
  assert.equal(
    (await inspectWorkItemProgress(root, 'change', 'api', saved.id)).sha256,
    saved.sha256,
  );
  await assert.rejects(
    saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: preview.digest }),
    /agreement changed/,
  );
});

test('selected context carries actual local progress and direct dependency handoff text with exact record locators', async (t) => {
  const { root } = await setup(t);
  const dependency = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', {
      state: 'handoff',
      summary: 'The synthetic API shape is ready for its consumer',
      next: 'Consumer engineer must inspect the response mapping',
      responsibility: { owner: 'API role', recipient: 'Consumer role' },
    }),
  );
  const selectedWork = await saveWorkItemProgress(
    root,
    'change',
    'web',
    await input(root, 'web', {
      state: 'blocked',
      summary: 'Response mapping has been inspected',
      next: 'Clarify timeout behavior',
      blockers: ['Timeout details remain open'],
    }),
  );
  const review = await reviewWorkItemProgress(root, 'change', 'web');
  const selected = await selectedWorkItemContext(root, 'change', review.selection);
  assert.equal(selected.progress.note.summary, selectedWork.record.input.summary);
  assert.deepEqual(selected.progress.note.blockers, ['Timeout details remain open']);
  assert.match(selected.progress.recordPath, new RegExp(selectedWork.id));
  assert.equal(selected.dependencyHandoffs[0].note.summary, dependency.record.input.summary);
  assert.equal(selected.dependencyHandoffs[0].note.responsibility.recipient, 'Consumer role');
  assert.equal(selected.dependencyHandoffs[0].head.digest, dependency.sha256);
  assert.equal(selected.dependencyHandoffs[0].contentTruncated, false);
  assert.match(selected.dependencyHandoffs[0].recordPath, new RegExp(dependency.id));
  assert.equal(
    sha256(await readFile(join(root, selected.dependencyHandoffs[0].recordPath))),
    dependency.sha256,
  );
});

test('scoped progress survives independent declaration additions, edits, removal and ordering without rewriting history', async (t) => {
  const { root, task } = await setup(t);
  const api = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  await saveWorkItemProgress(root, 'change', 'web', await input(root, 'web', { state: 'handoff' }));
  const before = await reviewWorkItemProgress(root, 'change', 'web');
  const beforeApi = await reviewWorkItemProgress(root, 'change', 'api');
  const bytes = await readFile(progressPath(root, api));
  assert.equal(before.basis.bindingVersion, 2);
  assert.notEqual(before.basis.sharedTaskDigest, before.basis.taskDigest);
  const originalInput = await input(root, 'api');
  for (const workItems of [
    [...task.workItems, item('other', ['client'])],
    task.workItems.map((entry) =>
      entry.id === 'client'
        ? { ...entry, title: 'A separately edited output', outcome: 'Another client output' }
        : entry,
    ),
    [...task.workItems].reverse(),
    task.workItems.filter((entry) => entry.id !== 'client'),
  ]) {
    await json(join(root, 'clinx/tasks/change/contract.json'), { ...task, workItems });
    const review = await reviewWorkItemProgress(root, 'change', 'web');
    assert.equal(review.current.applicability, 'current');
    assert.deepEqual(review.current.changes, []);
    assert.equal(review.readiness.state, 'available');
    assert.equal(review.basisDigest, before.basisDigest);
    assert.notEqual(
      review.basis.taskDigest,
      before.basis.taskDigest,
      'full audit identity still reflects the actual task',
    );
    assert.equal(
      (await reviewWorkItemProgress(root, 'change', 'api')).basisDigest,
      beforeApi.basisDigest,
    );
  }
  assert.deepEqual(await readFile(progressPath(root, api)), bytes);
  const newlySaved = await saveWorkItemProgress(root, 'change', 'api', originalInput);
  assert.equal(newlySaved.record.sequence, 2);
  assert.equal(newlySaved.record.basis.bindingVersion, 2);
  assert.equal(
    newlySaved.record.basis.taskDigest,
    (await reviewWorkItemProgress(root, 'change', 'api')).basis.taskDigest,
  );
});

test('scoped changes identify own declaration, exact source and direct dependency instead of generic task changes', async (t) => {
  const { root, task } = await setup(t);
  await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api', { state: 'handoff' }));
  await saveWorkItemProgress(root, 'change', 'web', await input(root, 'web', { state: 'handoff' }));
  await put(join(root, 'service/src/input.txt'), 'API behavior changed');
  const changedSource = await reviewWorkItemProgress(root, 'change', 'api');
  assert.deepEqual(changedSource.current.changes, [{ kind: 'source', id: 'service' }]);
  const dependent = await reviewWorkItemProgress(root, 'change', 'web');
  assert.deepEqual(dependent.current.changes, [{ kind: 'dependency', id: 'api' }]);
  assert.match(dependent.current.reasons[0], /api: dependency/);
  await put(join(root, 'service/src/input.txt'), 'API baseline');
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...task,
    workItems: task.workItems.map((entry) =>
      entry.id === 'api' ? { ...entry, outcome: 'New API output' } : entry,
    ),
  });
  assert.deepEqual((await reviewWorkItemProgress(root, 'change', 'api')).current.changes, [
    { kind: 'declaration' },
  ]);
  assert.deepEqual((await reviewWorkItemProgress(root, 'change', 'web')).current.changes, [
    { kind: 'dependency', id: 'api' },
  ]);
});

test('referenced bytes and configuration invalidate progress while the requirement narrative does not', async (t) => {
  const { root, task } = await setup(t);
  await put(join(root, 'requirement.md'), 'Original shared requirement');
  const boundTask = {
    ...task,
    context: [{ path: 'requirement.md', why: 'Shared delivery rules' }],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), boundTask);
  await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api', { state: 'handoff' }));
  await put(join(root, 'requirement.md'), 'Updated shared requirement');
  let review = await reviewWorkItemProgress(root, 'change', 'api');
  assert.deepEqual(review.current.changes, [{ kind: 'shared-task' }]);
  await put(join(root, 'requirement.md'), 'Original shared requirement');
  // A team sharpens the requirement while delivery is under way. Restating the
  // outcome must not erase a handoff that already happened.
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...boundTask,
    outcome: 'Updated shared outcome',
  });
  review = await reviewWorkItemProgress(root, 'change', 'api');
  assert.equal(review.current.applicability, 'current');
  assert.deepEqual(review.current.changes, []);
  await json(join(root, 'clinx/tasks/change/contract.json'), boundTask);
  const configPath = join(root, 'clinx.config.json'),
    config = JSON.parse(await readFile(configPath, 'utf8'));
  config.checks[0].description = 'A newly reviewed check definition';
  await json(configPath, config);
  review = await reviewWorkItemProgress(root, 'change', 'api');
  assert.deepEqual(review.current.changes, [{ kind: 'configuration' }]);
});

test('legacy progress keeps full binding semantics, does not receive an implicit version and remains exactly recoverable', async (t) => {
  const { root, task } = await setup(t);
  const saved = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  // A faithful fixture of the historical format: it had no scope marker and
  // compared every basis field. Production history is never converted.
  const { bindingVersion, sharedTaskDigest, ...legacyBasis } = saved.record.basis;
  assert.equal(bindingVersion, 2);
  assert.ok(sharedTaskDigest);
  const legacy = {
    ...saved.record,
    basis: legacyBasis,
    input: { ...saved.record.input, expectedBasisDigest: sha256(canonical(legacyBasis)) },
  };
  await json(progressPath(root, saved), legacy);
  const original = await readFile(progressPath(root, saved));
  const current = await reviewWorkItemProgress(root, 'change', 'api');
  assert.equal(current.current.applicability, 'current');
  assert.equal('bindingVersion' in current.latest.record.basis, false);
  assert.deepEqual(await readFile(progressPath(root, saved)), original);
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...task,
    workItems: [...task.workItems, item('other', ['client'])],
  });
  const after = await reviewWorkItemProgress(root, 'change', 'api');
  assert.equal(after.current.applicability, 'stale');
  assert.deepEqual(after.current.changes, [{ kind: 'legacy-binding' }]);
  assert.equal('bindingVersion' in after.latest.record.basis, false);
  const replay = await saveWorkItemProgress(root, 'change', 'api', legacy.input);
  assert.equal(replay.alreadyRecorded, true);
  assert.equal(replay.sha256, sha256(original));
  assert.deepEqual(await readFile(progressPath(root, saved)), original);
  const newDeclaration = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  assert.equal(newDeclaration.record.basis.bindingVersion, 2);
  assert.equal(newDeclaration.record.previousDigest, sha256(original));
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'api')).current.applicability,
    'current',
  );
});

test('invalid or partial scope version markers fail closed without promoting historical handoffs', async (t) => {
  for (const marker of ['missing-shared', 'missing-version', 'future-version']) {
    const { root } = await setup(t);
    const saved = await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff' }),
    );
    const record = structuredClone(saved.record);
    if (marker === 'missing-shared') delete record.basis.sharedTaskDigest;
    if (marker === 'missing-version') delete record.basis.bindingVersion;
    if (marker === 'future-version') record.basis.bindingVersion = 3;
    await json(progressPath(root, saved), record);
    const review = await reviewWorkItemProgress(root, 'change', 'api');
    assert.equal(review.latest, null, marker);
    assert.equal(review.current.applicability, 'unknown', marker);
    assert.deepEqual(review.current.changes, [{ kind: 'unavailable' }]);
    assert.equal((await reviewWorkItemProgress(root, 'change', 'web')).readiness.state, 'unknown');
  }
});

test('making an implicit all-project task scope explicit during an independent revision preserves scoped progress', async (t) => {
  const { root, task } = await setup(t);
  const { sources, ...implicitScope } = task;
  assert.equal(sources.length, 3);
  await json(join(root, 'clinx/tasks/change/contract.json'), implicitScope);
  await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api', { state: 'handoff' }));
  const initial = await reviewWorkItems(root, 'change');
  const before = initial.items.find((entry) => entry.item.id === 'api');
  const draft = {
    expectedConfigDigest: initial.configDigest,
    expectedContractDigest: initial.contractDigest,
    reason: 'Update an independent work item',
    workItems: task.workItems.map((entry) =>
      entry.id === 'client' ? { ...entry, title: 'Revised independent client item' } : entry,
    ),
  };
  const preview = await previewWorkItems(root, 'change', draft);
  await saveWorkItems(root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  const after = await reviewWorkItems(root, 'change'),
    api = after.items.find((entry) => entry.item.id === 'api');
  assert.ok(after.task.sources, 'existing revision behavior still materializes the full scope');
  assert.equal(api.current.applicability, 'current');
  assert.equal(api.basisDigest, before.basisDigest);
  assert.notEqual(api.basis.taskDigest, before.basis.taskDigest);
});

test('explicitly broadening or narrowing the actual task source scope still changes the shared requirement binding', async (t) => {
  for (const direction of ['broaden', 'narrow']) {
    const { root, task } = await setup(t, [
      item('api', ['service']),
      item('web', ['main'], ['api']),
    ]);
    const originalSources =
      direction === 'broaden' ? ['main', 'service'] : ['main', 'service', 'client'];
    await json(join(root, 'clinx/tasks/change/contract.json'), {
      ...task,
      sources: originalSources,
    });
    await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff' }),
    );
    const nextSources =
      direction === 'broaden' ? ['main', 'service', 'client'] : ['main', 'service'];
    await json(join(root, 'clinx/tasks/change/contract.json'), { ...task, sources: nextSources });
    const review = await reviewWorkItemProgress(root, 'change', 'api');
    assert.equal(review.current.applicability, 'stale', direction);
    assert.deepEqual(review.current.changes, [{ kind: 'shared-task' }], direction);
  }
});

const legacyStaleReason =
  'Task definition, own source inputs, or dependency progress changed since this local declaration';
async function writeLegacyFixture(root, saved, { staleDependency = false } = {}) {
  const { bindingVersion, sharedTaskDigest, ...basis } = saved.record.basis;
  assert.equal(bindingVersion, 2);
  assert.ok(sharedTaskDigest);
  if (staleDependency)
    basis.dependencies = basis.dependencies.map((dependency) => ({
      ...dependency,
      issues: dependency.applicability === 'stale' ? [legacyStaleReason] : dependency.issues,
    }));
  const record = {
    ...saved.record,
    basis,
    input: { ...saved.record.input, expectedBasisDigest: sha256(canonical(basis)) },
  };
  await json(progressPath(root, saved), record);
  return { record, bytes: await readFile(progressPath(root, saved)) };
}

test('legacy active or blocked progress with an already stale dependency stays current when only diagnostic wording evolves', async (t) => {
  for (const state of ['active', 'blocked']) {
    const { root } = await setup(t);
    const api = await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff' }),
    );
    await writeLegacyFixture(root, api);
    await put(join(root, 'service/src/input.txt'), 'API changed before the Web note');
    const web = await saveWorkItemProgress(
      root,
      'change',
      'web',
      await input(root, 'web', {
        state,
        blockers: state === 'blocked' ? ['Waiting for revised interface handoff'] : [],
      }),
    );
    const legacy = await writeLegacyFixture(root, web, { staleDependency: true });
    assert.deepEqual(legacy.record.basis.dependencies[0].issues, [legacyStaleReason]);
    const inspected = await reviewWorkItemProgress(root, 'change', 'web');
    assert.equal(inspected.current.applicability, 'current', state);
    assert.deepEqual(inspected.current.changes, []);
    assert.equal(inspected.readiness.state, 'waiting');
    assert.equal(inspected.basis.dependencies[0].applicability, 'stale');
    assert.notDeepEqual(
      inspected.basis.dependencies[0].issues,
      [legacyStaleReason],
      'the user still sees precise current diagnostic prose',
    );
    assert.deepEqual(
      await readFile(progressPath(root, web)),
      legacy.bytes,
      'compatibility never rewrites the historical record',
    );
    await assert.rejects(
      saveWorkItemProgress(root, 'change', 'web', await input(root, 'web', { state: 'handoff' })),
      /handoff requires/,
    );
    await put(join(root, 'service/src/input.txt'), 'API baseline');
    const changed = await reviewWorkItemProgress(root, 'change', 'web');
    assert.equal(changed.current.applicability, 'stale');
    assert.deepEqual(changed.current.changes, [{ kind: 'dependency', id: 'api' }]);
    assert.equal(
      changed.basis.dependencies[0].ready,
      true,
      'an actual applicability change remains part of the legacy binding',
    );
  }
});

test('mixed legacy and scoped chains still reject a real dependency head change even when state and readiness stay equal', async (t) => {
  const { root } = await setup(t);
  const firstApi = await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff' }),
  );
  await writeLegacyFixture(root, firstApi);
  const web = await saveWorkItemProgress(
    root,
    'change',
    'web',
    await input(root, 'web', { state: 'active' }),
  );
  const legacyWeb = await writeLegacyFixture(root, web);
  const before = await reviewWorkItemProgress(root, 'change', 'web');
  assert.equal(before.current.applicability, 'current');
  await saveWorkItemProgress(
    root,
    'change',
    'api',
    await input(root, 'api', { state: 'handoff', summary: 'A newly explicit scoped handoff' }),
  );
  const after = await reviewWorkItemProgress(root, 'change', 'web');
  assert.equal(after.current.applicability, 'stale');
  assert.deepEqual(after.current.changes, [{ kind: 'dependency', id: 'api' }]);
  for (const field of ['state', 'applicability', 'ready'])
    assert.equal(after.basis.dependencies[0][field], before.basis.dependencies[0][field]);
  assert.notDeepEqual(after.basis.dependencies[0].head, before.basis.dependencies[0].head);
  assert.deepEqual(await readFile(progressPath(root, web)), legacyWeb.bytes);
});

test('version 2 excludes dependency diagnostic text while binding structural unknown, state and identity facts', async (t) => {
  const { root } = await setup(t);
  await saveWorkItemProgress(root, 'change', 'api', await input(root, 'api', { state: 'handoff' }));
  await put(join(root, 'service/src/input.txt'), 'Stale before Web progress');
  const web = await saveWorkItemProgress(
    root,
    'change',
    'web',
    await input(root, 'web', { state: 'active' }),
  );
  const localized = structuredClone(web.record);
  localized.basis.dependencies[0].issues = ['An equivalent localized explanation'];
  assert.equal(workItemProgressBasisDigest(localized.basis), web.record.input.expectedBasisDigest);
  await json(progressPath(root, web), localized);
  assert.equal(
    (await reviewWorkItemProgress(root, 'change', 'web')).current.applicability,
    'current',
  );
  for (const [field, value] of [
    ['state', 'blocked'],
    ['applicability', 'unknown'],
    ['ready', true],
    ['declarationDigest', '1'.repeat(64)],
    ['head', null],
  ]) {
    const changed = structuredClone(localized.basis);
    changed.dependencies[0][field] = value;
    assert.notEqual(
      workItemProgressBasisDigest(changed),
      web.record.input.expectedBasisDigest,
      field,
    );
  }
  await rm(join(root, 'service'), { recursive: true });
  const unknown = await reviewWorkItemProgress(root, 'change', 'web');
  assert.equal(unknown.readiness.state, 'unknown');
  assert.equal(unknown.basis.dependencies[0].applicability, 'unknown');
  assert.equal(unknown.basis.dependencies[0].ready, false);
  await assert.rejects(
    saveWorkItemProgress(root, 'change', 'web', await input(root, 'web', { state: 'handoff' })),
    /handoff requires/,
  );
});

test('a handoff history entry cannot use ready=true to conceal contradictory dependency facts', async (t) => {
  for (const [field, value] of [
    ['applicability', 'unknown'],
    ['state', 'active'],
    ['head', null],
  ]) {
    const { root } = await setup(t);
    await saveWorkItemProgress(
      root,
      'change',
      'api',
      await input(root, 'api', { state: 'handoff' }),
    );
    const web = await saveWorkItemProgress(
      root,
      'change',
      'web',
      await input(root, 'web', { state: 'handoff' }),
    );
    const inconsistent = structuredClone(web.record);
    inconsistent.basis.dependencies[0][field] = value;
    inconsistent.input.expectedBasisDigest = workItemProgressBasisDigest(inconsistent.basis);
    await json(progressPath(root, web), inconsistent);
    const reviewed = await reviewWorkItemProgress(root, 'change', 'web');
    assert.equal(reviewed.latest, null, field);
    assert.equal(reviewed.current.applicability, 'unknown', field);
    assert.match(reviewed.history.issues.join(' '), /handoff requires/);
  }
});
