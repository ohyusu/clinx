import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { addEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';
import { hostSourceBinding } from '../dist/host-sessions.js';
import { readHostTurn } from '../dist/host-turn-records.js';
import { reviewResults } from '../dist/review-results.js';
import { reviewSelectedResults } from '../dist/review-selected-results.js';

async function capture(root, title, observedAt, preview = true) {
  const file = '.clinx/inbox/' + randomUUID() + '.txt';
  await put(join(root, file), title + ' original bytes');
  return addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt,
    observer: 'Original selected-material fixture',
    method: 'tool',
    target: { identity: 'Isolated result', revision: title },
    ...(preview ? { experience: { title, url: 'https://example.test/' + title } } : {}),
    outcome: 'inconclusive',
    summary: title,
    artifacts: [{ path: file, description: 'Original saved report' }],
    limitations: ['Not a real platform qualification'],
  });
}

async function setup(t, version = 2, reportPatch = {}) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const selected = await capture(root, 'Selected-original', '2026-01-01T00:00:00Z');
  const newer = await capture(root, 'Unrelated-newer', '2026-02-01T00:00:00Z');
  const id = randomUUID(),
    session = randomUUID(),
    delivery = randomUUID();
  const turn = 'original-material-turn',
    continuation = 'Implement the original requirement.';
  const workspace = await openWorkspace(root);
  const { taskDigest } = await readTask(workspace, 'change');
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session,
      locale: 'en',
      focus: 'build',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: root,
    taskDigest,
    sourceBindingDigest: await hostSourceBinding(root, 'change'),
    policyDigest: 'c'.repeat(64),
    continuationDigest: sha256(continuation),
    socket: { path: join(root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
  };
  const directory = join(root, '.clinx/browser-host-operations/change', id);
  const reference = { id: selected.record.id, sha256: selected.recordSha256 };
  const report = {
    version,
    kind: 'clinx-delivery-progress',
    taskId: 'change',
    delivery,
    operation: id,
    basisDigest: request.input.expectedDigest,
    disposition: 'review',
    summary: 'Review the exact selected preview and report.',
    remaining: [],
    blockers: [],
    results: [reference],
    ...reportPatch,
  };
  const output = {
    version: 1,
    id,
    taskId: 'change',
    requestDigest: sha256(canonical(request)),
    threadId: session,
    turnId: turn,
    recordedAt: '2026-01-01T00:01:00Z',
    messages: [
      {
        id: 'final',
        phase: 'final_answer',
        text: 'Completed work\n\n```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```',
        truncated: false,
      },
    ],
    fileChanges: [],
    diff: null,
    incomplete: false,
  };
  const bytes = JSON.stringify(output) + '\n';
  const result = {
    version: 1,
    id,
    taskId: 'change',
    requestDigest: sha256(canonical(request)),
    state: 'completed',
    turn,
    finishedAt: '2026-01-01T00:01:00Z',
    error: null,
    outputDigest: sha256(bytes),
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await json(join(directory, 'ack.json'), { requestDigest: sha256(canonical(request)), turn });
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), result);
  const parent = {
    version: 1,
    taskId: 'change',
    input: {
      version: 1,
      kind: 'clinx-delivery-start',
      id: delivery,
      expectedPreview: request.input,
      authorization: {
        deliveryId: delivery,
        expectedConfigDigest: 'a'.repeat(64),
        expectedContractDigest: 'b'.repeat(64),
        intent: 'local-delivery',
        locale: 'en',
        submission: '2026-01-01T00-00-00-000Z-' + randomUUID(),
        expectedPreviewDigest: 'c'.repeat(64),
      },
    },
    operation: id,
    native: {},
    policyDigest: request.policyDigest,
    checkout: { state: 'unavailable' },
    cwd: root,
    socket: request.socket,
    createdAt: '2026-01-01T00:00:00Z',
    expiresAt: '2026-01-01T00:20:00Z',
  };
  const parentPath = join(root, '.clinx/delivery-delegations/change', delivery, 'request.json');
  await json(parentPath, parent);
  return { root, id, directory, parent, parentPath, selected, newer, reference, report, result };
}

for (const version of [2, 3]) {
  test(
    'results API projects exact version ' +
      version +
      ' report references without selecting newer task evidence',
    async (t) => {
      const saved = await setup(t, version);
      const originals = await Promise.all(
        ['request.json', 'result.json', 'output.json'].map((name) =>
          readFile(join(saved.directory, name), 'utf8'),
        ),
      );
      const data = await reviewResults(saved.root, 'change', { work: saved.id });
      const selection = data.selectedDelivery;
      assert.equal(selection.issue, null);
      assert.equal(selection.operation, saved.id);
      assert.equal(selection.delivery, saved.report.delivery);
      assert.match(selection.progressDigest, /^[a-f0-9]{64}$/);
      assert.deepEqual(
        selection.results.records.map((row) => row.reference),
        [saved.reference],
      );
      assert.equal(selection.results.records[0].integrity, 'intact');
      assert.equal(selection.results.records[0].localBinding, 'matches');
      assert.equal(selection.results.records[0].observation.experience.title, 'Selected-original');
      assert.equal(selection.results.records[0].remoteState, 'not-checked');
      assert.equal(selection.results.meaning, 'agent-selected-observations');
      assert.equal(selection.results.businessAcceptance, 'not-evaluated');
      assert.ok(data.delivery.evidence.records.some((row) => row.id === saved.newer.record.id));
      assert.equal(data.selection.receipt, null);
      assert.equal(data.executed, false);
      assert.equal(data.candidates.selection.kind, 'none');
      assert.deepEqual(
        await Promise.all(
          ['request.json', 'result.json', 'output.json'].map((name) =>
            readFile(join(saved.directory, name), 'utf8'),
          ),
        ),
        originals,
      );
    },
  );
}

for (const change of ['missing', 'rewritten', 'artifact']) {
  test(
    'selected ' + change + ' material remains an exact gap instead of using newer evidence',
    async (t) => {
      const saved = await setup(t);
      const path = join(saved.root, saved.selected.path);
      if (change === 'missing') await rm(path);
      if (change === 'rewritten') await put(path, JSON.stringify(saved.selected.record));
      if (change === 'artifact')
        await put(
          join(
            saved.root,
            saved.selected.path.replace(/record\.json$/, ''),
            saved.selected.record.artifacts[0].path,
          ),
          'Changed original bytes',
        );
      const data = await reviewResults(saved.root, 'change', { work: saved.id });
      const row = data.selectedDelivery.results.records[0];
      assert.deepEqual(row.reference, saved.reference);
      assert.equal(data.selectedDelivery.results.records.length, 1);
      assert.equal(data.selectedDelivery.results.businessAcceptance, 'not-evaluated');
      if (change === 'artifact') assert.equal(row.integrity, 'invalid');
      else assert.equal(row.observation, null);
      assert.ok(row.issues.length);
      assert.notEqual(row.reference.id, saved.newer.record.id);
    },
  );
}

test('an unregistered delivery report cannot promote task evidence into selected materials', async (t) => {
  const saved = await setup(t);
  await json(saved.parentPath, { ...saved.parent, operation: randomUUID() });
  const data = await reviewResults(saved.root, 'change', { work: saved.id });
  assert.ok(data.selectedDelivery.issue);
  assert.equal(data.selectedDelivery.report, null);
  assert.equal(data.selectedDelivery.results, null);
  assert.equal(data.work.state, 'completed');
});

test('changed native results and unknown outcomes cannot borrow a surviving completed report', async (t) => {
  const saved = await setup(t);
  const prior = await readHostTurn(saved.root, 'change', saved.id);
  await json(join(saved.directory, 'result.json'), {
    ...saved.result,
    finishedAt: '2026-01-01T00:02:00Z',
  });
  const changed = await reviewSelectedResults(saved.root, 'change', prior);
  assert.match(changed.issue, /changed during result review/);
  assert.equal(changed.results, null);
  await json(join(saved.directory, 'result.json'), {
    ...saved.result,
    state: 'unknown',
    error: 'Original owner disconnected',
  });
  const unknown = await reviewResults(saved.root, 'change', { work: saved.id });
  assert.equal(unknown.work.state, 'unknown');
  assert.equal(unknown.selectedDelivery?.results ?? null, null);
  if (unknown.selectedDelivery) assert.ok(unknown.selectedDelivery.issue);
});

test('remaining work and decisions retain the original delivery without implying dispatch or acceptance', async (t) => {
  const saved = await setup(t, 2, {
    disposition: 'blocked',
    remaining: ['Confirm the retry rule'],
    blockers: [
      {
        kind: 'decision',
        description: 'Choose the visible retry behavior',
        decision: {
          id: 'retry-rule',
          question: 'Which retry behavior should the user see?',
          impact: 'This controls the remaining retry path.',
          citations: [],
          input: { kind: 'text', label: 'Required retry behavior' },
        },
      },
    ],
  });
  const data = await reviewResults(saved.root, 'change', { work: saved.id });
  assert.equal(data.selectedDelivery.report.disposition, 'blocked');
  assert.deepEqual(data.selectedDelivery.report.blockers, saved.report.blockers);
  assert.equal(data.selectedDelivery.delivery, saved.report.delivery);
  assert.equal(data.executed, false);
});
