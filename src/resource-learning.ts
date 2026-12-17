import { opendir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import {
  resourceReviewInputSchema,
  resourceReviewApplySchema,
  resourceImprovementInputSchema,
  productResourceUseSchema,
  productResourceSchema,
  type ResourceReviewInput,
  type ResourceImprovementInput,
  type ProductResource,
} from './schema.js';
import {
  materialTask,
  materialId,
  materialTaskId,
  materialHash,
  readResourceSnapshot,
  readProductMaterial,
  ProductMaterialError,
} from './product-materials.js';
import { resolveContextPolicy, isContextExcluded } from './context-policy.js';
import { receiptIndex, inspectReceiptArtifacts } from './review-receipts.js';
import { readProductResourceDetail, productResourceDigest } from './product-catalog.js';
import { buildProductResourceSkillFiles } from './product-resource-skill.js';

const directory = '.clinx/product-materials/resource-reviews';
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const conflict = (message: string): never => {
  throw new ProductMaterialError(message, 409);
};
const sourceSchema = z.strictObject({
  resourceId: materialId,
  revision: z.number().int().positive().safe(),
  resourceDigest: materialHash,
  name: z.string().min(1).max(160),
  connectionId: materialId.nullable(),
  connectionDigest: materialHash.nullable(),
  teamId: materialId.nullable(),
  role: productResourceUseSchema,
});
const evidenceSchema = z.strictObject({
  runId: materialId,
  receiptDigest: materialHash,
  taskDigest: materialHash,
  checks: z
    .array(
      z.strictObject({
        id: z.string().max(128),
        execution: z.string().max(64),
        observation: z.string().max(64),
      }),
    )
    .max(128),
  integrity: z.literal('not-checked'),
  applicability: z.literal('not-checked'),
});
const bindingSchema = z.strictObject({
  version: z.literal(1),
  root: z.string(),
  review: resourceReviewInputSchema,
  configDigest: materialHash,
  contractDigest: materialHash,
  source: sourceSchema,
  evidence: evidenceSchema.nullable(),
});
const recordSchema = z.strictObject({
  version: z.literal(1),
  id: materialId,
  createdAt: z.string().datetime(),
  binding: bindingSchema,
  previewDigest: materialHash,
  trust: z.literal('reported-use-not-attested'),
  executed: z.literal(false),
});
const envelopeSchema = z.strictObject({ record: recordSchema, digest: materialHash });
const folder = (task: string) => directory + '/' + materialTaskId.parse(task);
const path = (task: string, id: string) => folder(task) + '/' + materialId.parse(id) + '.json';
const evidencePath = (id: string) => '.clinx/runs/' + materialId.parse(id) + '/receipt.json';
async function readEnvelope(root: string, task: string, id: string) {
  const value = envelopeSchema.parse(
    JSON.parse(
      (await readBounded(await boundedPath(root, path(task, id)), 64 * 1024)).toString('utf8'),
    ),
  );
  const record = value.record;
  if (
    record.id !== id ||
    record.binding.review.id !== id ||
    record.binding.review.taskId !== task ||
    record.binding.root !== root ||
    value.digest !== sha256(canonical(record)) ||
    record.previewDigest !== sha256(canonical(record.binding))
  )
    return conflict('Resource review identity changed. Preserve the original local record.');
  return value;
}
/** Listing and inspection never infer actual use or causal impact. */
export async function readResourceReview(root: string, task: string, id: string) {
  root = await realpath(root);
  try {
    return await readEnvelope(root, task, id);
  } catch (error) {
    if (missing(error))
      throw new ProductMaterialError(
        'No saved resource review exists for the selected task and ID.',
        404,
      );
    throw error;
  }
}
export async function listResourceReviews(root: string, task: string, snapshotId?: string) {
  root = await realpath(root);
  materialTaskId.parse(task);
  if (snapshotId !== undefined) materialId.parse(snapshotId);
  let dir;
  try {
    dir = await opendir(await boundedPath(root, folder(task)));
  } catch (error) {
    if (missing(error)) return { items: [], issueCount: 0, truncated: false };
    throw error;
  }
  const items = [];
  let scanned = 0,
    issueCount = 0,
    truncated = false;
  for await (const entry of dir) {
    if (++scanned > 2048) {
      truncated = true;
      break;
    }
    if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) {
      issueCount++;
      continue;
    }
    try {
      const value = await readEnvelope(root, task, entry.name.slice(0, -5));
      if (snapshotId === undefined || value.record.binding.review.snapshotId === snapshotId)
        items.push(value);
    } catch {
      issueCount++;
    }
  }
  items.sort(
    (a, b) =>
      b.record.createdAt.localeCompare(a.record.createdAt) ||
      b.record.id.localeCompare(a.record.id),
  );
  return { items: items.slice(0, 30), issueCount, truncated: truncated || items.length > 30 };
}
async function evidenceMetadata(root: string, task: string, runId: string) {
  const details = await inspectReceiptArtifacts(root, task, evidencePath(runId));
  return evidenceSchema.parse({
    runId,
    receiptDigest: details.receiptDigest,
    taskDigest: details.taskDigest,
    checks: details.checks.map((check) => ({
      id: check.id,
      execution: check.execution,
      observation: check.observation,
    })),
    integrity: 'not-checked',
    applicability: 'not-checked',
  });
}
export async function resourceReviewEvidence(root: string, task: string) {
  const current = await materialTask(root, task);
  const policy = await resolveContextPolicy(current.workspace, current.task, {
    sourceScope: 'references',
  });
  // Do not scan run metadata through an excluded directory.
  if (
    [...policy.excludedFiles].some(
      (file) =>
        file === resolve(current.workspace.root, '.clinx/runs') ||
        file.startsWith(resolve(current.workspace.root, '.clinx/runs') + '/') ||
        resolve(current.workspace.root, '.clinx/runs').startsWith(file + '/'),
    )
  )
    return { items: [], issueCount: 0, truncated: false, excluded: true };
  const index = await receiptIndex(root, task),
    items = [];
  let issues = index.issues.length;
  for (const record of index.records.slice(0, 12)) {
    try {
      items.push(await evidenceMetadata(root, task, record.runId));
    } catch {
      issues++;
    }
  }
  return {
    items,
    issueCount: issues,
    truncated: index.truncated || index.records.length > 12,
    excluded: false,
  };
}
async function planReview(root: string, review: ResourceReviewInput) {
  root = await realpath(root);
  const current = await materialTask(root, review.taskId);
  const policy = await resolveContextPolicy(current.workspace, current.task, {
    sourceScope: 'references',
  });
  const refs = policy.taskContext.filter(
    (ref) =>
      !ref.source &&
      ref.use !== 'exclude' &&
      ref.material?.snapshotId === review.snapshotId &&
      ref.material.contentDigest === review.contentDigest,
  );
  if (refs.length !== 1)
    return conflict(
      'Select an exact currently adopted non-excluded resource for this retrospective.',
    );
  const saved = await readResourceSnapshot(
    root,
    review.snapshotId,
    review.contentDigest,
    undefined,
    review.taskId,
  );
  if (!('origin' in saved) || saved.origin.kind !== 'resource')
    return conflict('The selected snapshot is not a saved resource.');
  if (isContextExcluded(policy, resolve(root, path(review.taskId, review.id))))
    return conflict('Task context excludes the review record.');
  let evidence: null | z.infer<typeof evidenceSchema> = null;
  if (review.evidence) {
    if (isContextExcluded(policy, resolve(root, evidencePath(review.evidence.runId))))
      return conflict('The selected receipt is excluded.');
    evidence = await evidenceMetadata(root, review.taskId, review.evidence.runId);
    if (evidence.receiptDigest !== review.evidence.receiptDigest)
      return conflict('The selected receipt bytes changed.');
  }
  const next = await materialTask(root, review.taskId);
  if (
    next.contractDigest !== current.contractDigest ||
    next.configDigest !== current.configDigest ||
    (await resolveContextPolicy(next.workspace, next.task, { sourceScope: 'references' }))
      .digest !== policy.digest
  )
    return conflict('Task or context changed during review preparation.');
  const binding = bindingSchema.parse({
    version: 1,
    root,
    review,
    configDigest: current.configDigest,
    contractDigest: current.contractDigest,
    source: {
      resourceId: saved.origin.resourceId,
      revision: saved.origin.revision,
      resourceDigest: saved.origin.resourceDigest,
      name: saved.origin.name,
      connectionId: saved.origin.connectionId,
      connectionDigest: saved.origin.connectionDigest,
      teamId: saved.origin.teamId,
      role: refs[0]!.role ?? 'reference',
    },
    evidence,
  });
  return {
    binding,
    previewDigest: sha256(canonical(binding)),
    applied: false as const,
    executed: false as const,
    trust: 'reported-use-not-attested' as const,
  };
}
export async function previewResourceReview(root: string, value: unknown) {
  return planReview(root, resourceReviewInputSchema.parse(value));
}
export async function applyResourceReview(root: string, value: unknown) {
  root = await realpath(root);
  const input = resourceReviewApplySchema.parse(value),
    review = input.review;
  return withLock(root, async () => {
    try {
      const existing = await readEnvelope(root, review.taskId, review.id);
      if (
        canonical(existing.record.binding.review) !== canonical(review) ||
        existing.record.previewDigest !== input.previewDigest
      )
        return conflict('Resource review ID belongs to another exact request.');
      return existing;
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const preview = await planReview(root, review);
    if (preview.previewDigest !== input.previewDigest)
      return conflict('Task, resource or evidence changed. Review a fresh preview.');
    const record = recordSchema.parse({
      version: 1,
      id: review.id,
      createdAt: new Date().toISOString(),
      binding: preview.binding,
      previewDigest: preview.previewDigest,
      trust: 'reported-use-not-attested',
      executed: false,
    });
    const envelope = { record, digest: sha256(canonical(record)) };
    await makePrivateDir(root, folder(review.taskId));
    await writeNew(
      await boundedPath(root, path(review.taskId, review.id), true),
      JSON.stringify(envelope) + '\n',
    );
    return envelope;
  });
}

/** A retrospective can suggest change, not authorize it. The current owner
 * reviews an explicit candidate against the current and historical versions.
 * Git packages and remote team sources stay with their actual owner. */
export async function planResourceImprovement(
  root: string,
  input: ResourceImprovementInput,
  current: ProductResource,
) {
  root = await realpath(root);
  const review = await readEnvelope(root, input.taskId, input.reviewId),
    binding = review.record.binding;
  if (review.digest !== input.reviewDigest || binding.source.resourceId !== input.resourceId)
    return conflict('The selected review does not bind this resource.');
  if (!binding.review.improvement?.trim())
    return conflict('The original review has no proposed improvement.');
  if (binding.source.connectionId !== null || binding.source.teamId !== null)
    return conflict('Team resources require review and publication by the original team owner.');
  const saved = await readProductMaterial(root, binding.review.snapshotId);
  if (
    saved.origin.kind !== 'resource' ||
    saved.contentDigest !== binding.review.contentDigest ||
    saved.origin.resourceId !== current.id ||
    saved.origin.resourceDigest !== binding.source.resourceDigest ||
    saved.origin.revision !== binding.source.revision
  )
    return conflict('The original reviewed resource version changed or cannot be read.');
  if (
    current.id !== input.resourceId ||
    current.revision !== input.expectedRevision ||
    productResourceDigest(current) !== input.expectedDigest ||
    current.status !== 'active' ||
    current.type !== saved.origin.resourceType ||
    !['skill', 'knowledge'].includes(current.type) ||
    current.gitSkillSource
  )
    return conflict(
      'Only the exact active local, manually maintained knowledge or Skill can be improved here. Review the original owner and current version.',
    );
  if (current.content === input.content)
    return conflict('The proposed resource content is unchanged.');
  const candidate = productResourceSchema.parse({
    ...current,
    content: input.content,
    revision: current.revision + 1,
  });
  if (candidate.type === 'skill')
    buildProductResourceSkillFiles(candidate, productResourceDigest(candidate));
  const payload = { version: 1, root, input, reviewDigest: review.digest, source: binding.source };
  return {
    previewDigest: sha256(canonical(payload)),
    requestId: input.requestId,
    resourceId: current.id,
    previousRevision: current.revision,
    proposedRevision: candidate.revision,
    reviewedRevision: binding.source.revision,
    oldContent: saved.content,
    currentContent: current.content,
    proposedContent: candidate.content,
    improvement: binding.review.improvement,
    applied: false as const,
    executed: false as const,
  };
}
export async function previewResourceImprovement(root: string, value: unknown) {
  const input = resourceImprovementInputSchema.parse(value);
  const detail = await readProductResourceDetail(root, input.resourceId);
  if (!detail.capabilities.canEdit)
    throw new ProductMaterialError('The current actor cannot edit the resource.', 403);
  return planResourceImprovement(root, input, detail.resource);
}
