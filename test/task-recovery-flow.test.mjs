import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, put, json, config, cli } from './helpers.mjs';
import { addEvidence } from '../dist/evidence.js';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { reviewTaskRecovery, saveTaskRecovery } from '../dist/task-recovery.js';
import {
  previewDeliveryAuthorization,
  saveDeliveryAuthorization,
} from '../dist/delivery-authorization.js';
import {
  checkpoint,
  context,
  listTasks,
  reviewTaskProgress,
  saveTaskProgress,
} from '../dist/task.js';
import { reviewSavedContext } from '../dist/review-saved-context.js';
import { startReview } from '../dist/review.js';

async function lost(t, withNote = false) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const p = await openWorkspace(root);
  const evidence = await addEvidence(p, 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'fixture',
    method: 'tool',
    target: { identity: 'fixture', revision: 'one' },
    outcome: 'inconclusive',
    summary: 'Historical <script>text</script>, not acceptance',
    artifacts: [{ path: 'src/input.txt', description: 'Input bytes' }],
    limitations: [],
  });
  if (withNote)
    await checkpoint(p, 'change', {
      focus: 'build',
      state: 'active',
      summary: 'Old work',
      next: 'Old next step',
      blockers: [],
      responsibility: { owner: 'Old owner' },
    });
  await rm(join(root, 'clinx/tasks/change/contract.json'));
  return { root, evidence };
}
async function input(root) {
  const view = await reviewTaskRecovery(root, 'change');
  return {
    submission: randomUUID(),
    expectedHistoryDigest: view.historyDigest,
    expectedConfigDigest: view.workspace.configDigest,
    text: 'Original request\nhttps://example.test/prd',
    sources: ['main'],
    locale: 'zh-CN',
  };
}

test('recovery reads without configuration and restores only a fresh intake under the same identity', async (t) => {
  const { root, evidence } = await lost(t);
  const bytes = await readFile(join(root, evidence.path));
  await rm(join(root, 'clinx.config.json'));
  const view = await reviewTaskRecovery(root, 'change');
  assert.equal(view.state, 'missing');
  assert.equal(view.workspace.state, 'unavailable');
  assert.equal(view.summaries[0].text, 'Historical <script>text</script>, not acceptance');
  await assert.rejects(readFile(join(root, 'clinx/tasks/change/contract.json')), {
    code: 'ENOENT',
  });
  await json(join(root, 'clinx.config.json'), config());
  const request = await input(root);
  const result = await saveTaskRecovery(root, 'change', request);
  const after = JSON.parse(await readFile(join(root, result.path)));
  assert.equal(after.id, 'change');
  assert.equal(after.mode, 'design');
  assert.deepEqual(after.intake, { text: request.text, state: 'needs-review' });
  assert.deepEqual(after.authority, []);
  assert.deepEqual(after.decisions, []);
  assert.equal(after.deliveryAuthorization, undefined);
  assert.equal(after.claims, undefined);
  assert.equal(after.recovery.submission, request.submission);
  assert.equal(after.recovery.records[0].path, evidence.path);
  assert.deepEqual(await readFile(join(root, evidence.path)), bytes);
  assert.equal((await listTasks(root)).tasks.length, 1);
  assert.equal((await saveTaskRecovery(root, 'change', request)).alreadyRecorded, true);
  assert.equal(cli(root, 'task', 'show', 'change').status, 0);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('delivery-delegations'));
});

for (const locale of ['zh-CN', 'en']) {
  test(`explicit delivery after ${locale} recovery expands the generated scope without accepting requirements or starting work`, async (t) => {
    const { root, evidence } = await lost(t);
    const request = { ...(await input(root)), locale };
    await saveTaskRecovery(root, 'change', request);
    const path = join(root, 'clinx/tasks/change/contract.json');
    const before = await readFile(path);
    const original = JSON.parse(before);
    const evidenceBefore = await readFile(join(root, evidence.path));
    const preview = await previewDeliveryAuthorization(root, 'change', {
      deliveryId: randomUUID(),
      expectedConfigDigest: sha256(canonical((await openWorkspace(root)).config)),
      expectedContractDigest: sha256(canonical(original)),
      intent: 'local-delivery',
      locale,
    });
    assert.equal(preview.executed, false);
    assert.deepEqual(await readFile(path), before, 'preview does not authorize delivery');
    const saved = await saveDeliveryAuthorization(root, 'change', preview.saveInput);
    assert.equal(saved.state, 'saved');
    assert.equal(saved.executed, false);
    assert.deepEqual(saved.contract, preview.candidate);
    const current = JSON.parse(await readFile(path));
    assert.equal(current.mode, 'implementation');
    assert.deepEqual(current.scope, [
      locale === 'zh-CN'
        ? '围绕原始需求，在声明工程与现有权限内完成调查、实现、相关检查、失败修复和成果整理；业务歧义需明确决定。'
        : 'Investigate and deliver the original request in the declared projects within existing permissions, including implementation, relevant checks, supported repairs and result handoff; obtain explicit decisions for business ambiguities.',
    ]);
    assert.deepEqual(current.intake, { text: request.text, state: 'needs-review' });
    assert.deepEqual(current.sources, original.sources);
    assert.deepEqual(current.recovery, original.recovery);
    assert.deepEqual(current.authority, original.authority);
    assert.deepEqual(current.decisions, original.decisions);
    assert.equal(current.claims, undefined);
    assert.ok(current.deliveryAuthorization);
    assert.deepEqual(await readFile(join(root, evidence.path)), evidenceBefore);
    const localRecords = await readdir(join(root, '.clinx'));
    for (const directory of ['delivery-delegations', 'browser-host-operations', 'runs'])
      assert.ok(!localRecords.includes(directory), `${directory} requires separate execution`);
  });
}

test('explicit delivery after recovery preserves a user-defined scope', async (t) => {
  const { root } = await lost(t);
  await saveTaskRecovery(root, 'change', await input(root));
  const path = join(root, 'clinx/tasks/change/contract.json');
  const original = JSON.parse(await readFile(path));
  original.scope = ['Implement the selected filter; leave unrelated behavior unchanged.'];
  await json(path, original);
  const preview = await previewDeliveryAuthorization(root, 'change', {
    deliveryId: randomUUID(),
    expectedConfigDigest: sha256(canonical((await openWorkspace(root)).config)),
    expectedContractDigest: sha256(canonical(original)),
    intent: 'local-delivery',
    locale: 'zh-CN',
  });
  const saved = await saveDeliveryAuthorization(root, 'change', preview.saveInput);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.contract.mode, 'implementation');
  assert.deepEqual(saved.contract.scope, original.scope);
  assert.deepEqual(saved.contract.intake, original.intake);
  assert.deepEqual(saved.contract.recovery, original.recovery);
  assert.equal(saved.executed, false);
});

test('old progress and responsibility stay historical; the first new handoff retries exactly once', async (t) => {
  const { root } = await lost(t, true);
  const oldNote = await readFile(join(root, 'clinx/tasks/change/checkpoints/00000001.json'));
  await saveTaskRecovery(root, 'change', await input(root));
  assert.equal((await listTasks(root)).tasks[0].checkpoint, null);
  assert.equal((await reviewSavedContext(root, 'change')).checkpoint, null);
  assert.equal((await context(await openWorkspace(root), 'change')).checkpoint, null);
  const view = await reviewTaskProgress(root, 'change');
  assert.equal(view.expectedSequence, 1);
  assert.equal(view.expectedPreviousDigest, null);
  const request = {
    expectedSequence: view.expectedSequence,
    expectedPreviousDigest: view.expectedPreviousDigest,
    expectedBindingDigest: view.expectedBindingDigest,
    note: {
      focus: 'discover',
      state: 'active',
      summary: 'Reviewed current inputs',
      next: 'Review current scope',
      blockers: [],
    },
  };
  const saved = await saveTaskProgress(root, 'change', request);
  assert.equal(saved.checkpoint.sequence, 2);
  assert.equal(saved.checkpoint.note.responsibility, undefined);
  assert.equal((await saveTaskProgress(root, 'change', request)).alreadyRecorded, true);
  assert.deepEqual(
    await readFile(join(root, 'clinx/tasks/change/checkpoints/00000001.json')),
    oldNote,
  );
});

test('changed history, configuration, competing task and corrupt current records refuse recovery', async (t) => {
  const { root, evidence } = await lost(t);
  const request = await input(root);
  const original = await readFile(join(root, evidence.path));
  await put(join(root, evidence.path), original.toString().replace('Historical', 'Changed'));
  await assert.rejects(saveTaskRecovery(root, 'change', request), /history changed/);
  await put(join(root, evidence.path), original);
  await json(join(root, 'clinx.config.json'), { ...config(), name: 'changed' });
  await assert.rejects(saveTaskRecovery(root, 'change', request), /configuration changed/);
  await json(join(root, 'clinx.config.json'), config());
  await put(join(root, 'clinx/tasks/change/contract.json'), '{broken');
  assert.equal((await reviewTaskRecovery(root, 'change')).state, 'invalid');
  await assert.rejects(saveTaskRecovery(root, 'change', request), /Invalid JSON/);
  await rm(join(root, 'clinx/tasks/change/contract.json'));
  await saveTaskRecovery(root, 'change', request);
  await assert.rejects(
    saveTaskRecovery(root, 'change', { ...request, submission: randomUUID() }),
    /already exists/,
  );
  const path = join(root, 'clinx/tasks/change/contract.json');
  const current = JSON.parse(await readFile(path));
  await json(path, { ...current, title: 'Newly edited title' });
  await assert.rejects(saveTaskRecovery(root, 'change', request), /since changed/);
});

test('unverified archives cannot be used to establish a replacement requirement', async (t) => {
  const { root, evidence } = await lost(t);
  const request = await input(root);
  await put(join(root, evidence.path), '{broken');
  assert.equal((await reviewTaskRecovery(root, 'change')).state, 'unverified');
  await assert.rejects(saveTaskRecovery(root, 'change', request), /Matching historical identity/);
  await assert.rejects(readFile(join(root, 'clinx/tasks/change/contract.json')), {
    code: 'ENOENT',
  });
});

test('HTTP recovery requires authentication, same origin and task write capability', async (t) => {
  const { root } = await lost(t);
  const request = await input(root);
  for (const allowTaskWrites of [false, true]) {
    const server = await startReview(root, undefined, { allowTaskWrites });
    try {
      const url = new URL(server.url);
      const headers = {
        Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
        Origin: url.origin,
        'Content-Type': 'application/json',
      };
      const path = url.origin + '/tasks/change/api/recovery';
      assert.equal((await fetch(path)).status, 401);
      const shell = await (await fetch(url.origin + '/tasks/change/recovery')).text();
      assert.doesNotMatch(shell, /Historical <script>text/);
      assert.equal((await (await fetch(path, { headers })).json()).state, 'missing');
      assert.equal(
        (
          await fetch(path, {
            method: 'POST',
            headers: { ...headers, Origin: 'http://elsewhere.test' },
            body: JSON.stringify(request),
          })
        ).status,
        403,
      );
      const response = await fetch(path, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
      });
      assert.equal(response.status, allowTaskWrites ? 200 : 403);
    } finally {
      await server.stop();
    }
  }
});
