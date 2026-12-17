import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, cli, json, contract } from './helpers.mjs';
import {
  createProductResource,
  readProductResourceDetail,
  readProductResourceHistory,
  updateProductResource,
  applyProductResourceImprovement,
  inspectProductRequest,
} from '../dist/product-catalog.js';
import { captureProductResource } from '../dist/product-resource-adapters.js';
import {
  previewMaterialAdoption,
  decideProductMaterial,
  readResourceSnapshot,
  materialReferencePath,
  readProductMaterial,
} from '../dist/product-materials.js';
import {
  previewResourceReview,
  applyResourceReview,
  readResourceReview,
  listResourceReviews,
  resourceReviewEvidence,
  previewResourceImprovement,
} from '../dist/resource-learning.js';
import { productMaterialRoute } from '../dist/product-material-routes.js';
import { sha256, canonical } from '../dist/files.js';
import { activityReport, captureActivity, configureActivity } from '../dist/activity-ledger.js';

const contractPath = (root, task = 'change') => join(root, 'clinx/tasks', task, 'contract.json');
const reviewPath = (root, task, id) =>
  join(root, '.clinx/product-materials/resource-reviews', task, id + '.json');
async function adopt(root, task, resource, detail) {
  const snapshot = await captureProductResource(root, {
    id: randomUUID(),
    taskId: task,
    resourceId: resource.id,
    expectedRevision: resource.revision,
    expectedDigest: detail.digest,
  });
  const preview = await previewMaterialAdoption(root, task, snapshot.id, { useAs: 'method' });
  assert.equal(
    (
      await decideProductMaterial(root, {
        id: randomUUID(),
        taskId: task,
        snapshotId: snapshot.id,
        decision: 'adopt',
        useAs: 'method',
        reason: 'Use the exact original method.',
        expectedPreviewDigest: preview.previewDigest,
      })
    ).state,
    'adopted',
  );
  return snapshot;
}
async function setup(t) {
  const root = await realpath(
    await fixture((c) => {
      c.checks = [
        {
          id: 'boundary',
          source: 'main',
          description: 'Run real fixture assertions',
          command: [process.execPath, 'src/check.mjs'],
          result: { format: 'junit', from: 'stdout', minTests: 2 },
        },
      ];
    }),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'src/check.mjs'),
    'import assert from \'node:assert/strict\';\nassert.equal(2>0,true);assert.equal(0>0,false);console.log(\'<testsuite tests="2" name="Boundary"><testcase name="positive"/><testcase name="zero"/></testsuite>\');\n',
  );
  const task = JSON.parse(await readFile(contractPath(root), 'utf8'));
  await json(contractPath(root), {
    ...task,
    obligations: [
      {
        id: 'behavior',
        description: 'Run original boundary assertions',
        claims: ['local'],
        checks: ['boundary'],
      },
    ],
  });
  const resource = (
    await createProductResource(root, {
      requestId: randomUUID(),
      resource: {
        type: 'skill',
        name: 'Boundary review',
        skillName: 'boundary-review',
        description: 'Review the local boundary.',
        content: 'Check positive stock. Read [guide](references/guide.md).',
        skillFiles: [
          {
            path: 'references/guide.md',
            dataBase64: Buffer.from('Original guide.\n').toString('base64'),
          },
        ],
        defaultUse: 'method',
      },
    })
  ).resource;
  const detail = await readProductResourceDetail(root, resource.id);
  const snapshot = await adopt(root, 'change', resource, detail);
  const input = {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    contentDigest: snapshot.contentDigest,
    reportedUse: 'used',
    assessment: 'needs-improvement',
    note: 'The method did not explicitly mention the zero boundary.',
    improvement: 'Add a zero boundary reminder.',
  };
  return { root, resource, detail, snapshot, input };
}
const save = async (root, input) => {
  const preview = await previewResourceReview(root, input);
  return applyResourceReview(root, { review: input, previewDigest: preview.previewDigest });
};
const improve = (f, receipt, detail = f.detail) => ({
  requestId: randomUUID(),
  taskId: 'change',
  reviewId: receipt.record.id,
  reviewDigest: receipt.digest,
  resourceId: f.resource.id,
  expectedRevision: detail.resource.revision,
  expectedDigest: detail.digest,
  content: 'Check positive and zero stock. Read [guide](references/guide.md).',
});
const publish = (root, input, preview) =>
  applyProductResourceImprovement(root, { ...input, previewDigest: preview.previewDigest });

test('opt-in activity captures original adoption and review without storing content or duplicating facts', async (t) => {
  const f = await setup(t),
    root = f.root;
  const file = join(root, '.clinx/activity/observations.sqlite');
  assert.equal((await activityReport(root)).state, 'disabled');
  await assert.rejects(stat(file), { code: 'ENOENT' });
  const review = await save(root, f.input);
  const decisionIds = await import('node:fs/promises').then((fs) =>
    fs.readdir(join(root, '.clinx/product-materials/task-decisions/change')),
  );
  assert.equal(decisionIds.length, 1);
  const selection = {
    taskId: 'change',
    kind: 'resource-decision',
    recordId: decisionIds[0].slice(0, -5),
  };
  await assert.rejects(captureActivity(root, selection), /Enable/);
  const config = { enabled: true, retentionDays: 30 };
  const preview = await configureActivity(root, config);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await assert.rejects(configureActivity(root, config, '0'.repeat(64)), /changed/);
  await configureActivity(root, config, preview.previewDigest);
  const adoption = await captureActivity(root, selection);
  assert.equal((await activityReport(root)).retainedFacts, 0);
  await captureActivity(root, selection, adoption.previewDigest);
  assert.equal((await captureActivity(root, selection, adoption.previewDigest)).replayed, true);
  const selectedReview = { taskId: 'change', kind: 'resource-review', recordId: review.record.id };
  const candidate = await captureActivity(root, selectedReview);
  await captureActivity(root, selectedReview, candidate.previewDigest);
  const report = await activityReport(root, 'change');
  assert.equal(report.selectedArchives, 2);
  assert.equal(report.retainedFacts, 2);
  assert.equal(report.resources.length, 1);
  assert.equal(report.resources[0].adopted, 1);
  assert.equal(report.resources[0].reportedUsed, 1);
  assert.equal(report.resources[0].reportedNeedsImprovement, 1);
  assert.equal(report.resources[0].completedReadItems, null);
  assert.equal(report.causalImpact, 'not-established');
  assert.ok(!(await readFile(file)).includes(f.input.note));
  assert.ok(!(await readFile(file)).includes(f.input.improvement));
  assert.ok(!(await readFile(file)).includes(root));
  assert.equal((await activityReport(root, 'unrelated')).retainedFacts, 0);
  const disabled = { enabled: false, retentionDays: 7, purge: true };
  const reviewed = await configureActivity(root, disabled);
  await configureActivity(root, disabled, reviewed.previewDigest);
  const after = await activityReport(root, 'change');
  assert.equal(after.state, 'disabled');
  assert.equal(after.retainedFacts, 0);
  assert.equal(after.expiredOrPurgedFacts, 2);
  assert.equal((await captureActivity(root, selection, adoption.previewDigest)).replayed, true);
  assert.equal((await activityReport(root)).retainedFacts, 0);
  assert.deepEqual(await readResourceReview(root, 'change', review.record.id), review);
});

test('review retains actual check metadata as independent evidence; explicit improvement creates a version and a separate task reuses it', async (t) => {
  const f = await setup(t),
    { root } = f;
  const verified = cli(root, 'verify', 'change', '--run');
  assert.equal(verified.status, 0, verified.err);
  assert.equal(verified.out.verdict.decision, 'supported');
  const evidence = await resourceReviewEvidence(root, 'change');
  assert.equal(evidence.items.length, 1);
  const observed = evidence.items[0];
  assert.equal(observed.checks[0].observation, 'pass');
  assert.equal(observed.integrity, 'not-checked');
  const input = {
    ...f.input,
    evidence: { runId: observed.runId, receiptDigest: observed.receiptDigest },
  };
  const taskBefore = await readFile(contractPath(root));
  const preview = await previewResourceReview(root, input);
  assert.equal(preview.applied, false);
  assert.equal(preview.trust, 'reported-use-not-attested');
  assert.equal(preview.binding.evidence.receiptDigest, observed.receiptDigest);
  await assert.rejects(stat(reviewPath(root, 'change', input.id)), { code: 'ENOENT' });
  assert.deepEqual(await readFile(contractPath(root)), taskBefore);
  await assert.rejects(
    applyResourceReview(root, { review: input, previewDigest: '0'.repeat(64) }),
    /fresh preview/,
  );
  const receipt = await applyResourceReview(root, {
    review: input,
    previewDigest: preview.previewDigest,
  });
  assert.equal(receipt.record.executed, false);
  assert.equal(receipt.record.binding.source.revision, 1);
  assert.deepEqual(await readResourceReview(root, 'change', input.id), receipt);
  assert.deepEqual(
    await applyResourceReview(root, { review: input, previewDigest: preview.previewDigest }),
    receipt,
  );
  assert.equal((await listResourceReviews(root, 'change', f.snapshot.id)).items.length, 1);
  assert.equal((await readProductResourceDetail(root, f.resource.id)).resource.revision, 1);
  const candidate = improve(f, receipt),
    proposal = await previewResourceImprovement(root, candidate);
  assert.equal(proposal.oldContent, f.resource.content);
  assert.equal(proposal.applied, false);
  assert.equal(proposal.proposedRevision, 2);
  const changed = await publish(root, candidate, proposal);
  assert.equal(changed.resource.revision, 2);
  assert.equal(changed.resource.content, candidate.content);
  assert.deepEqual(changed.resource.skillFiles, f.resource.skillFiles);
  assert.equal(JSON.stringify(changed.resource).includes(input.note), false);
  assert.equal(JSON.stringify(changed.resource).includes(f.snapshot.id), false);
  assert.deepEqual(await readFile(contractPath(root)), taskBefore);
  assert.equal(
    (await readResourceSnapshot(root, f.snapshot.id, f.snapshot.contentDigest, undefined, 'change'))
      .content,
    f.resource.content,
  );
  assert.equal((await inspectProductRequest(root, candidate.requestId)).state, 'committed');
  assert.equal((await publish(root, candidate, proposal)).replayed, true);
  assert.deepEqual(
    (await readProductResourceHistory(root, f.resource.id)).items.map((r) => r.revision),
    [2, 1],
  );
  // Independently select the new version for a different task, and run the
  // same real checks. This proves reuse and observations, not improvement.
  const task = JSON.parse(taskBefore.toString('utf8'));
  await json(contractPath(root, 'next'), {
    ...task,
    id: 'next',
    title: 'Independent follow-up',
    context: [],
  });
  const fresh = await readProductResourceDetail(root, f.resource.id);
  const next = await adopt(root, 'next', fresh.resource, fresh);
  assert.equal(next.origin.revision, 2);
  assert.notEqual(next.contentDigest, f.snapshot.contentDigest);
  assert.equal(
    (await readResourceSnapshot(root, next.id, next.contentDigest, undefined, 'next')).content,
    candidate.content,
  );
  const nextCheck = cli(root, 'verify', 'next', '--run');
  assert.equal(nextCheck.status, 0, nextCheck.err);
  assert.equal(nextCheck.out.verdict.decision, 'supported');
  const second = await save(root, {
    id: randomUUID(),
    taskId: 'next',
    snapshotId: next.id,
    contentDigest: next.contentDigest,
    reportedUse: 'unknown',
    assessment: 'unknown',
    note: 'Independent check passed; no model use was observed.',
  });
  assert.equal(second.record.binding.source.revision, 2);
  assert.equal(second.record.binding.review.reportedUse, 'unknown');
  await assert.rejects(stat(join(root, '.agents/skills/boundary-review')), { code: 'ENOENT' });
});

test('review cannot infer use from adoption or receipt; task exclusions, drift and conflicting ID block writes', async (t) => {
  const f = await setup(t),
    { root } = f;
  await assert.rejects(previewResourceReview(root, { ...f.input, reportedUse: 'not-used' }));
  await assert.rejects(
    previewResourceReview(root, { ...f.input, snapshotId: randomUUID() }),
    /currently adopted/,
  );
  await assert.rejects(
    previewResourceReview(root, { ...f.input, contentDigest: '0'.repeat(64) }),
    /currently adopted/,
  );
  const p = await previewResourceReview(root, f.input);
  const current = JSON.parse(await readFile(contractPath(root), 'utf8'));
  await json(contractPath(root), { ...current, title: 'Another writer changed the task' });
  await assert.rejects(
    applyResourceReview(root, { review: f.input, previewDigest: p.previewDigest }),
    /fresh preview/,
  );
  await json(contractPath(root), current);
  const receipt = await save(root, f.input);
  await assert.rejects(
    applyResourceReview(root, {
      review: { ...f.input, note: 'Different request' },
      previewDigest: receipt.record.previewDigest,
    }),
    /another exact request/,
  );
  const excluded = {
    ...current,
    context: current.context.map((ref) => ({ ...ref, use: 'exclude' })),
  };
  await json(contractPath(root), excluded);
  await assert.rejects(
    previewResourceReview(root, { ...f.input, id: randomUUID() }),
    /currently adopted/,
  );
  assert.deepEqual(await readResourceReview(root, 'change', f.input.id), receipt);
  assert.deepEqual(
    await applyResourceReview(root, { review: f.input, previewDigest: p.previewDigest }),
    receipt,
  );
});

test('receipt selector rejects wrong digest, stale task and excluded run metadata', async (t) => {
  const f = await setup(t),
    { root } = f;
  assert.equal(cli(root, 'verify', 'change', '--run').status, 0);
  const run = (await resourceReviewEvidence(root, 'change')).items[0];
  const input = { ...f.input, evidence: { runId: run.runId, receiptDigest: run.receiptDigest } };
  await assert.rejects(
    previewResourceReview(root, {
      ...input,
      evidence: { ...input.evidence, receiptDigest: '0'.repeat(64) },
    }),
    /receipt bytes changed/,
  );
  const cfg = join(root, 'clinx.config.json'),
    original = JSON.parse(await readFile(cfg, 'utf8'));
  await json(cfg, {
    ...original,
    context: [
      {
        path: '.clinx/runs',
        description: 'Keep verification metadata excluded',
        when: ['always'],
        use: 'exclude',
      },
    ],
  });
  assert.equal((await resourceReviewEvidence(root, 'change')).excluded, true);
  await assert.rejects(previewResourceReview(root, input), /receipt is excluded/);
  await json(cfg, original);
  const task = JSON.parse(await readFile(contractPath(root), 'utf8'));
  await json(contractPath(root), { ...task, title: 'Different task agreement' });
  await assert.rejects(previewResourceReview(root, input), /Receipt does not match/);
});

test('improvement publication rejects changed base, review corruption, archived and invalid Skill contents', async (t) => {
  const f = await setup(t),
    { root } = f;
  const receipt = await save(root, f.input),
    candidate = improve(f, receipt);
  const preview = await previewResourceImprovement(root, candidate);
  await assert.rejects(
    previewResourceImprovement(root, {
      ...candidate,
      content: 'Use [missing](references/missing.md).',
    }),
  );
  await assert.rejects(
    publish(root, { ...candidate, content: 'Different candidate' }, preview),
    /preview changed/,
  );
  const other = await updateProductResource(root, f.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Updated metadata' },
  });
  assert.equal(other.resource.revision, 2);
  await assert.rejects(publish(root, candidate, preview), /exact active local/);
  const detail = await readProductResourceDetail(root, f.resource.id);
  const next = improve(f, receipt, detail),
    proposal = await previewResourceImprovement(root, next);
  const file = reviewPath(root, 'change', receipt.record.id),
    original = await readFile(file);
  const forged = JSON.parse(original);
  forged.record.binding.review.note = 'Changed review';
  await writeFile(file, JSON.stringify(forged));
  await assert.rejects(publish(root, next, proposal), /identity changed/);
  assert.equal((await readProductResourceDetail(root, f.resource.id)).resource.revision, 2);
  await writeFile(file, original);
  await updateProductResource(root, f.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { status: 'archived' },
  });
  await assert.rejects(
    previewResourceImprovement(
      root,
      improve(f, receipt, await readProductResourceDetail(root, f.resource.id)),
    ),
    /exact active local/,
  );
  assert.equal((await listResourceReviews(root, 'change')).items.length, 1);
});

test('HTTP permission gates and native CLI review and improve use original IDs', async (t) => {
  const f = await setup(t),
    { root } = f;
  const request = {
    root,
    method: 'POST',
    pathname: '/api/product/materials/resource-reviews/preview',
    body: f.input,
    searchParams: new URLSearchParams(),
  };
  assert.equal((await productMaterialRoute(request, {})).status, 403);
  const file = join(root, 'review.json');
  await json(file, f.input);
  const p = cli(root, 'resource', 'review', '--file', file);
  assert.equal(p.status, 0, p.err);
  assert.equal(cli(root, 'resource', 'review', '--file', file, '--apply').status, 3);
  const saved = cli(
    root,
    'resource',
    'review',
    '--file',
    file,
    '--apply',
    '--digest',
    p.out.previewDigest,
  );
  assert.equal(saved.status, 0, saved.err);
  assert.deepEqual(
    cli(root, 'resource', 'review-show', f.input.id, '--task', 'change').out,
    saved.out,
  );
  assert.equal(cli(root, 'resource', 'reviews', 'change').out.items.length, 1);
  const candidate = improve(f, saved.out);
  const improveRequest = {
    ...request,
    pathname: '/api/product/materials/resource-improvement/preview',
    body: candidate,
  };
  assert.equal((await productMaterialRoute(improveRequest, { allowTaskWrites: true })).status, 403);
  assert.equal(
    (
      await productMaterialRoute(improveRequest, {
        allowTaskWrites: true,
        allowWorkspaceSetup: true,
      })
    ).status,
    200,
  );
  await json(file, candidate);
  const preview = cli(root, 'resource', 'improve', '--file', file);
  assert.equal(preview.status, 0, preview.err);
  const applied = cli(
    root,
    'resource',
    'improve',
    '--file',
    file,
    '--apply',
    '--digest',
    preview.out.previewDigest,
  );
  assert.equal(applied.status, 0, applied.err);
  assert.equal(applied.out.resource.revision, 2);
  assert.equal(cli(root, 'resource', 'request', candidate.requestId).out.state, 'committed');
});
