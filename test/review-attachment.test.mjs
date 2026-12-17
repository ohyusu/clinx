import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { fixture, json, put, contract, cli } from './helpers.mjs';
import { reviewAttachment, previewAttachment, saveAttachment } from '../dist/review-attachment.js';
import { attachmentHtml, attachmentPolicy } from '../dist/review-attachment-ui.js';
import { addEvidence, listEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import { startReview } from '../dist/review.js';
import { inspectObservation } from '../dist/review-observations.js';
import { delivery } from '../dist/delivery.js';
import { renderDeliveryHtml } from '../dist/delivery-view.js';
async function setup() {
  const root = await fixture();
  await put(join(root, 'capture/log.txt'), 'Observed bytes');
  const state = await reviewAttachment(root, 'change');
  return {
    root,
    input: {
      recordId: randomUUID(),
      expectedBindingDigest: state.bindingDigest,
      observation: {
        obligations: ['behavior'],
        observedAt: '2026-01-01T00:00:00.000Z',
        observer: 'Fixture reviewer',
        method: 'manual',
        target: { identity: 'Explicit fixture target', revision: 'v1' },
        outcome: 'inconclusive',
        summary: 'Actual fixture observation',
        limitations: ['No native device'],
        artifacts: [{ path: 'capture/log.txt', description: 'Log bytes' }],
      },
    },
  };
}
async function save(root, input) {
  const preview = await previewAttachment(root, 'change', input);
  return saveAttachment(root, 'change', { ...input, expectedPreviewDigest: preview.digest });
}
test('attachment scripts compile under their CSP without task interpolation', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = attachmentHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      attachmentPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
  }
});
test('preview is read-only and capture archives reviewed bytes under the stable identity', async () => {
  const { root, input } = await setup(),
    before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  const preview = await previewAttachment(root, 'change', input);
  assert.equal(preview.executed, false);
  assert.equal(preview.recordId, input.recordId);
  assert.equal(preview.totalBytes, 14);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const saved = await saveAttachment(root, 'change', {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  assert.equal(saved.record.id, input.recordId);
  assert.equal(saved.record.observation.outcome, 'inconclusive');
  assert.deepEqual(saved.record.observation.limitations, ['No native device']);
  assert.equal(
    (await listEvidence(root, 'change', input.recordId)).records[0].localBinding,
    'matches',
  );
  assert.equal(
    await readFile(join(root, '.clinx/evidence/change', input.recordId, 'artifacts/0.txt'), 'utf8'),
    'Observed bytes',
  );
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
  await assert.rejects(
    saveAttachment(root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
    /Observation ID already exists/,
  );
  assert.equal((await readdir(join(root, '.clinx/evidence/change'))).length, 1);
});
test('changed source, task, metadata or selected artifact bytes reject previewed saves', async () => {
  for (const change of ['source', 'task', 'artifact', 'description', 'environment', 'data']) {
    const { root, input } = await setup(),
      preview = await previewAttachment(root, 'change', input);
    if (change === 'source') await put(join(root, 'src/input.txt'), 'changed');
    if (change === 'task')
      await json(join(root, 'clinx/tasks/change/contract.json'), {
        ...contract(),
        title: 'Changed requirement',
      });
    if (change === 'artifact') await put(join(root, 'capture/log.txt'), 'Other bytes');
    if (change === 'description') input.observation.summary = 'Changed assertion';
    if (change === 'environment') input.observation.target.environment = 'Other target environment';
    if (change === 'data') input.observation.target.dataIdentity = 'Other fixture';
    await assert.rejects(
      saveAttachment(root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
      /changed since/,
    );
    assert.ok(!(await readdir(root)).includes('.clinx'));
  }
});

test('observed target context survives archiving and export without attesting the remote target', async () => {
  const { root, input } = await setup();
  input.observation.target.environment = 'Device <lab> & isolated';
  input.observation.target.dataIdentity = 'dataset-42';
  const target = { ...input.observation.target };
  const preview = await previewAttachment(root, 'change', input);
  assert.deepEqual(preview.observation.target, target);
  const saved = await save(root, input);
  assert.deepEqual(saved.record.observation.target, target);
  const entry = (await inspectObservation(root, 'change', input.recordId)).records[0];
  assert.equal(entry.integrity, 'intact');
  assert.equal(entry.localBinding, 'matches');
  assert.equal(entry.remoteState, 'not-checked');
  assert.deepEqual(entry.record.observation.target, target);
  const snapshot = (await delivery(root, 'change')).delivery;
  assert.equal(snapshot.receipt.verdict, null);
  for (const locale of ['en', 'zh-CN']) {
    const html = renderDeliveryHtml(snapshot, locale);
    assert.match(html, /Device &lt;lab&gt; &amp; isolated/);
    assert.match(html, /dataset-42/);
    assert.doesNotMatch(html, /Device <lab>/);
  }
  for (const invalid of ['', ' ', null, 42]) {
    await assert.rejects(
      previewAttachment(root, 'change', {
        ...input,
        observation: { ...input.observation, target: { ...target, environment: invalid } },
      }),
    );
  }
});
test('writer repeats byte comparison under the lock and preserves interrupted identities', async () => {
  const { root, input } = await setup(),
    preview = await previewAttachment(root, 'change', input);
  await put(join(root, 'capture/log.txt'), 'Changed after read');
  await assert.rejects(
    addEvidence(await openWorkspace(root), 'change', input.observation, {
      recordId: input.recordId,
      expectedPreviewDigest: preview.digest,
    }),
    /changed since preview/,
  );
  await put(join(root, 'capture/log.txt'), 'Observed bytes');
  const directory = join(root, '.clinx/evidence/change', input.recordId);
  await mkdir(directory, { recursive: true });
  await put(join(directory, 'interrupted.txt'), 'Retain me');
  await assert.rejects(save(root, input), /already exists/);
  assert.equal(await readFile(join(directory, 'interrupted.txt'), 'utf8'), 'Retain me');
  assert.deepEqual(await readdir(directory), ['interrupted.txt']);
});
test('capture rejects unavailable plans, duplicate or unknown conditions and unsafe files', async () => {
  const { root, input } = await setup();
  for (const patch of [
    { obligations: [] },
    { obligations: ['behavior', 'behavior'] },
    { obligations: ['missing'] },
    { observedAt: '2999-01-01T00:00:00.000Z' },
    { artifacts: [] },
    { artifacts: [{ source: 'other', path: 'capture/log.txt', description: 'Outside task' }] },
    { artifacts: [{ path: '../escape', description: 'Escape' }] },
  ])
    await assert.rejects(
      previewAttachment(root, 'change', {
        ...input,
        observation: { ...input.observation, ...patch },
      }),
    );
  await put(join(root, 'capture/log.txt'), '');
  await assert.rejects(previewAttachment(root, 'change', input), /nonempty/);
  await unlink(join(root, 'capture/log.txt'));
  await symlink(join(root, 'src/input.txt'), join(root, 'capture/log.txt'));
  await assert.rejects(previewAttachment(root, 'change', input), /symlink|symbolic/i);
  const { claims, defaultClaim, obligations, ...task } = contract();
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const state = await reviewAttachment(root, 'change');
  assert.equal(state.task.obligations, undefined);
  await assert.rejects(
    previewAttachment(root, 'change', { ...input, expectedBindingDigest: state.bindingDigest }),
    /no verification plan/,
  );
});
test('capture does not turn external observation assertions into accepted claims', async () => {
  const { root, input } = await setup();
  const task = contract();
  task.obligations.push({
    id: 'consumer',
    description: 'Real consumer',
    claims: ['local'],
    external: 'Independent observation required',
  });
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  input.expectedBindingDigest = (await reviewAttachment(root, 'change')).bindingDigest;
  input.observation.obligations = ['consumer'];
  input.observation.outcome = 'pass';
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.out.verdict.decision, 'unresolved');
  await save(root, input);
  const result = cli(root, 'reconcile', 'change', '--receipt', run.out.receipt);
  assert.equal(result.out.verdict.decision, 'unresolved');
  assert.equal((await listEvidence(root, 'change')).records[0].record.observation.outcome, 'pass');
});
test('attachment writes require an independent option, authenticated origin and selected-task scope', async (t) => {
  const { root, input } = await setup(),
    readonly = await startReview(root, undefined, {
      allowFeedback: true,
      allowTaskWrites: true,
      allowChecks: true,
    }),
    writer = await startReview(root, 'change', { allowAttachments: true });
  t.after(() => Promise.all([readonly.stop(), writer.stop()]));
  const call = async (server, path, body, extra = {}) =>
    fetch(server.origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization:
          'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
        Origin: server.origin,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...extra,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal((await call(readonly, '/tasks/change/api/attachment/preview', input)).status, 403);
  assert.equal(
    (await call(writer, '/api/attachment/preview', input, { Origin: 'http://wrong' })).status,
    403,
  );
  assert.equal(
    (await call(writer, '/api/attachment/preview', input, { Authorization: '' })).status,
    401,
  );
  assert.equal((await call(writer, '/tasks/other/api/attachment/preview', input)).status, 403);
  const state = await (await call(writer, '/api/attachment')).json();
  assert.equal(state.allowAttachments, true);
  const p = await (await call(writer, '/api/attachment/preview', input)).json();
  const response = await call(writer, '/api/attachment', {
    ...input,
    expectedPreviewDigest: p.digest,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).record.id, input.recordId);
  assert.equal(
    (await call(writer, '/api/attachment', { ...input, expectedPreviewDigest: p.digest })).status,
    409,
  );
  assert.equal((await call(writer, '/api/feedback', { id: 'unauthorized' })).status, 403);
  assert.equal((await call(writer, '/api/executions', { id: 'unauthorized' })).status, 403);
  assert.equal((await call(writer, '/api/agreement', { title: 'unauthorized' })).status, 403);
});
