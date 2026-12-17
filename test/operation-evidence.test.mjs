import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { openWorkspace } from '../dist/workspace.js';
import { previewBoundChecks } from '../dist/verify.js';
import { inspectCheckReference } from '../dist/operation-reference.js';
import { executionObservations } from '../dist/review-execution-observations.js';
import { previewEvidence, addEvidence, listEvidence } from '../dist/evidence.js';
import { delivery } from '../dist/delivery.js';
import { renderDeliveryHtml } from '../dist/delivery-view.js';
import { startReview } from '../dist/review.js';

async function setup(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await openWorkspace(root),
    preview = await previewBoundChecks(workspace, 'change');
  const id = randomUUID();
  const request = {
    version: 1,
    taskId: 'change',
    input: { id, claim: 'local', expectedDigest: preview.digest, allowExternal: false },
    runId: randomUUID(),
    createdAt: '2026-01-01T00:00:00.000Z',
    taskDigest: preview.taskDigest,
    definition: { sources: preview.plan.sources, checks: preview.plan.checks },
    directories: preview.directories,
  };
  const path = join(root, '.clinx/review-operations/change', id, 'request.json');
  await json(path, request);
  await put(join(root, 'observed.txt'), 'Synthetic result remains unknown');
  const operation = (await inspectCheckReference(root, 'change', id)).reference;
  const observation = {
    operation,
    obligations: ['behavior'],
    observedAt: '2026-01-02T00:00:00.000Z',
    observer: 'Fixture reviewer',
    method: 'tool',
    target: { identity: 'isolated target', revision: 'r1' },
    outcome: 'inconclusive',
    summary: 'Read-back did not establish the effect',
    artifacts: [{ path: 'observed.txt', description: 'Synthetic query output' }],
    limitations: ['No remote execution'],
  };
  return { root, workspace, id, request, path, observation };
}

test('follow-up evidence binds an existing request without a result or receipt and never resolves it', async (t) => {
  const f = await setup(t),
    before = await readFile(f.path);
  const saved = await addEvidence(f.workspace, 'change', f.observation);
  assert.deepEqual(saved.record.observation.operation, f.observation.operation);
  const listing = await executionObservations(f.root, 'change', f.id);
  assert.equal(listing.linked[0].id, saved.record.id);
  assert.equal(listing.executed, false);
  assert.equal(listing.remoteState, 'not-checked');
  assert.equal(listing.integrity, 'not-checked');
  assert.deepEqual(await readFile(f.path), before);
  assert.deepEqual(await readdir(join(f.root, '.clinx/review-operations/change', f.id)), [
    'request.json',
  ]);
  assert.equal(
    (await listEvidence(f.root, 'change', saved.record.id)).records[0].integrity,
    'intact',
  );
  const snapshot = (await delivery(f.root, 'change')).delivery;
  assert.equal(snapshot.receipt.verdict, null);
  assert.match(renderDeliveryHtml(snapshot, 'en'), new RegExp(f.id));
});

test('unlinked records remain unlinked and changes to the original request stay visible as history', async (t) => {
  const f = await setup(t);
  const old = await addEvidence(f.workspace, 'change', f.observation);
  const { operation, ...unlinked } = f.observation;
  await addEvidence(f.workspace, 'change', unlinked);
  await json(f.path, { ...f.request, createdAt: '2026-01-01T01:00:00.000Z' });
  const result = await executionObservations(f.root, 'change', f.id);
  assert.equal(result.linked.length, 0);
  assert.equal(result.changedRequest[0].id, old.record.id);
  assert.equal(result.unlinkedCount, 1);
  await assert.rejects(addEvidence(f.workspace, 'change', f.observation), /request changed/);
  assert.equal((await readdir(join(f.root, '.clinx/evidence/change'))).length, 2);
});

test('changed and missing operation requests reject capture after preview without reserving an archive', async (t) => {
  const f = await setup(t);
  const preview = await previewEvidence(f.workspace, 'change', f.observation);
  await json(f.path, { ...f.request, createdAt: '2026-01-01T01:00:00.000Z' });
  await assert.rejects(
    addEvidence(f.workspace, 'change', f.observation, {
      recordId: randomUUID(),
      expectedPreviewDigest: preview.digest,
    }),
    /request changed/,
  );
  await unlink(f.path);
  await assert.rejects(previewEvidence(f.workspace, 'change', f.observation), /ENOENT/);
  assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('evidence'));
});

test('request association rejects foreign identity, path escapes, unsupported kinds, malformed and symlinked requests', async (t) => {
  const f = await setup(t);
  for (const request of [
    { ...f.request, taskId: 'other' },
    { ...f.request, input: { ...f.request.input, id: randomUUID() } },
  ]) {
    await json(f.path, request);
    await assert.rejects(inspectCheckReference(f.root, 'change', f.id), /identity mismatch/);
  }
  await put(f.path, '{invalid');
  await assert.rejects(
    inspectCheckReference(f.root, 'change', f.id),
    /Invalid operation request JSON/,
  );
  await assert.rejects(inspectCheckReference(f.root, '../change', f.id));
  await assert.rejects(inspectCheckReference(f.root, 'change', '../outside'));
  await assert.rejects(
    previewEvidence(f.workspace, 'change', {
      ...f.observation,
      operation: { ...f.observation.operation, kind: 'remote' },
    }),
  );
  await json(join(f.root, 'other-request.json'), f.request);
  await unlink(f.path);
  await symlink(join(f.root, 'other-request.json'), f.path);
  await assert.rejects(inspectCheckReference(f.root, 'change', f.id), /[Ss]ymbolic|[Ss]ymlink/);
});

test('linked metadata does not hide corrupt artifacts or assert a newest passing observation', async (t) => {
  const f = await setup(t);
  const saved = await addEvidence(f.workspace, 'change', { ...f.observation, outcome: 'pass' });
  await addEvidence(f.workspace, 'change', f.observation);
  await put(join(f.root, '.clinx/evidence/change', saved.record.id, 'artifacts/0.txt'), 'tampered');
  const index = await executionObservations(f.root, 'change', f.id);
  assert.equal(index.linked.length, 2);
  assert.equal(index.integrity, 'not-checked');
  assert.equal(
    (await listEvidence(f.root, 'change', saved.record.id)).records[0].integrity,
    'invalid',
  );
});

test('operation observation API is authenticated, read-only, task scoped and available without write flags', async (t) => {
  const f = await setup(t),
    server = await startReview(f.root, undefined);
  t.after(() => server.stop());
  const url = new URL(server.url),
    token = url.hash.slice('#token='.length);
  const endpoint = `${url.origin}/tasks/change/api/execution-observations/${f.id}`;
  assert.equal((await fetch(endpoint)).status, 401);
  const headers = { Authorization: `Bearer ${token}` };
  const response = await fetch(endpoint, { headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).operation.reference.id, f.id);
  assert.notEqual(
    (await fetch(endpoint.replace('/tasks/change/', '/tasks/other/'), { headers })).status,
    200,
  );
  assert.notEqual((await fetch(endpoint, { method: 'POST', headers })).status, 200);
  assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('runs'));
});
