import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, withLock, writeNew } from './files.js';
import { readDeliveryProgress, assertDeliveryProgressUnchanged } from './delivery-progress.js';
import { repairFailureEvidence } from './feedback-repair-cycle.js';
import { reviewExecutions } from './review-execution.js';
import { inspectReceiptArtifacts } from './review-receipts.js';
import { selectedVerificationContext } from './verification-context.js';
import { deliveryStartRequestSchema, type DeliveryStartRequest } from './schema.js';
import { taskPath } from './task.js';
import { readDeliveryDecisionRebind, assertDeliveryDecisionCurrent } from './delivery-decisions.js';

import { deliveryDecisionTarget } from './delivery-decisions.js';
import {
  syncTaskRevisionDirectory,
  assertTaskRevisionSettled,
} from './task-revision-transaction.js';
import { dirname } from 'node:path';

const uuid = z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  identity = z.strictObject({ id: uuid, digest });
const roundSchema = z.strictObject({
  version: z.literal(1),
  delivery: uuid,
  requestDigest: digest,
  round: z.number().int().min(2).max(3),
  operation: uuid,
  previous: identity,
  previousRoundDigest: digest,
  progress: z.strictObject({ operation: uuid, progressDigest: digest }),
  decision: identity.optional(),
  intentId: digest.optional(),
  createdAt: z.string().datetime(),
});
type Progress = Awaited<ReturnType<typeof readDeliveryProgress>>;
export type DeliveryRound = {
  round: number;
  operation: string;
  previous: { id: string; digest: string } | null;
  progress: { operation: string; progressDigest: string } | null;
  digest: string;
  decision?: { id: string; digest: string };
  intentId?: string;
};

export function deliveryRoundPath(base: string, round: number) {
  z.number().int().min(1).max(3).parse(round);
  return round === 1 ? base : `${base}/rounds/${String(round).padStart(2, '0')}`;
}
function directory(request: DeliveryStartRequest) {
  taskPath(request.taskId);
  uuid.parse(request.input.id);
  return `.clinx/delivery-delegations/${request.taskId}/${request.input.id}`;
}
async function read(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 256 * 1024)).toString('utf8'),
  ) as unknown;
}
async function assertRequest(root: string, request: DeliveryStartRequest) {
  const saved = deliveryStartRequestSchema.parse(
    await read(root, `${directory(request)}/request.json`),
  );
  if (canonical(saved) !== canonical(request))
    throw new Error('Delivery root changed during round inspection');
}
function predecessor(progress: Progress) {
  return {
    id: progress.operation,
    digest: sha256(canonical({ request: progress.request, result: progress.result })),
  };
}
function assertProgress(
  request: DeliveryStartRequest,
  round: DeliveryRound,
  progress: Progress,
  decision?: { id: string; digest: string },
) {
  const input = progress.request.input,
    initial = request.input.expectedPreview;
  if (
    progress.delivery !== request.input.id ||
    progress.operation !== round.operation ||
    progress.taskId !== request.taskId ||
    (decision
      ? progress.report.version === 1 ||
        progress.report.disposition !== 'blocked' ||
        !progress.report.blockers.length ||
        progress.report.blockers.some((blocker) => blocker.kind !== 'decision')
      : progress.report.disposition !== 'continue') ||
    input.session !== initial.session ||
    input.source !== initial.source ||
    input.locale !== initial.locale ||
    progress.request.cwd !== request.cwd ||
    canonical(progress.request.socket) !== canonical(request.socket) ||
    progress.request.policyDigest !== request.policyDigest ||
    canonical(input.previous ?? null) !== canonical(round.previous)
  )
    throw new Error('Delivery progress does not belong to the exact continuing round');
}
async function assertDecision(
  root: string,
  request: DeliveryStartRequest,
  progress: Progress,
  reference: { id: string; digest: string },
) {
  const saved = await readDeliveryDecisionRebind(root, request.taskId, request.input.id, reference);
  if (
    saved.input.delivery !== request.input.id ||
    saved.input.requestDigest !== sha256(canonical(request)) ||
    saved.input.operation !== progress.operation ||
    saved.input.progressDigest !== progress.progressDigest
  )
    throw new Error('Business answers do not belong to this exact delivery progress');
  return saved;
}

/** Historical chain inspection. It checks original progress and native results,
 * never recomputes old receipt applicability after a later legitimate edit. */
export async function readDeliveryRounds(
  root: string,
  value: DeliveryStartRequest,
): Promise<DeliveryRound[]> {
  const request = deliveryStartRequestSchema.parse(value),
    base = directory(request),
    requestDigest = sha256(canonical(request));
  await assertRequest(root, request);
  const rounds: DeliveryRound[] = [
    {
      round: 1,
      operation: request.operation,
      previous: request.input.expectedPreview.previous ?? null,
      progress: null,
      digest: sha256(canonical({ requestDigest, round: 1, operation: request.operation })),
    },
  ];
  const seen = new Set([request.input.id, request.operation, request.input.expectedPreview.id]);
  for (const expected of [2, 3]) {
    let value: unknown;
    try {
      value = await read(root, `${base}/round-${String(expected).padStart(2, '0')}.json`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    const previous = rounds.at(-1)!;
    if (previous.round !== expected - 1 || expected > (request.input.policy?.maxRounds ?? 1))
      throw new Error('Delivery round chain is incomplete or exceeds its authorized limit');
    const saved = roundSchema.parse(value);
    if (
      saved.delivery !== request.input.id ||
      saved.requestDigest !== requestDigest ||
      saved.round !== expected ||
      saved.previousRoundDigest !== previous.digest ||
      saved.previous.id !== previous.operation ||
      saved.progress.operation !== previous.operation ||
      seen.has(saved.operation)
    )
      throw new Error('Delivery round identity or chain mismatch');
    const progress = await readDeliveryProgress(root, request.taskId, {
      operation: previous.operation,
      delivery: request.input.id,
    });
    assertProgress(request, previous, progress, saved.decision);
    if (saved.decision) {
      const proof = await assertDecision(root, request, progress, saved.decision);
      if (
        (saved.intentId ?? null) !== (proof.decisionIntent?.intent.id ?? null) ||
        (proof.decisionIntent &&
          canonical(proof.decisionIntent.intent.target) !==
            canonical(deliveryDecisionTarget(request, proof.input.expectedBasisDigest)))
      )
        throw new Error('Delivery round does not claim its original decision continuation intent');
    } else if (saved.intentId)
      throw new Error('Delivery round has a decision claim without an answer');
    if (
      progress.progressDigest !== saved.progress.progressDigest ||
      canonical(predecessor(progress)) !== canonical(saved.previous)
    )
      throw new Error('Delivery round no longer matches its exact predecessor progress');
    rounds.push({
      round: saved.round,
      operation: saved.operation,
      previous: saved.previous,
      progress: saved.progress,
      digest: sha256(canonical(saved)),
      ...(saved.decision ? { decision: saved.decision } : {}),
      ...(saved.intentId ? { intentId: saved.intentId } : {}),
    });
    seen.add(saved.operation);
  }
  await assertRequest(root, request);
  return rounds;
}

/** An agent reference only selects evidence. This read neither starts checks nor
 * promotes a progress declaration to a business acceptance or runtime result. */
export async function validateDeliveryProgressVerification(
  root: string,
  task: string,
  progress: Progress,
) {
  await assertDeliveryProgressUnchanged(root, task, progress);
  const reference = progress.report.verification;
  if (!reference) return { state: 'not-referenced' as const };
  const executions = reviewExecutions(root),
    execution = await executions.inspect(task, reference.execution),
    work = { id: progress.operation, digest: sha256(canonical(progress.request)) };
  if (
    execution.requestDigest !== reference.requestDigest ||
    execution.request.taskId !== task ||
    execution.request.input.id !== reference.execution ||
    canonical(execution.request.input.work) !== canonical(work) ||
    execution.request.taskDigest !== progress.request.taskDigest ||
    execution.state !== 'finished' ||
    execution.result?.state !== 'finished' ||
    execution.result.error !== null ||
    !execution.receiptAvailable ||
    execution.receiptIssue ||
    !execution.receiptDigest ||
    execution.request.input.allowExternal ||
    execution.request.definition.checks.some((check) => check.sideEffects !== 'local') ||
    !execution.checks?.length ||
    execution.checks.some(
      (check) => check.execution !== 'completed' || !['pass', 'fail'].includes(check.observation),
    )
  )
    throw new Error('Delivery verification is not a complete known local check of this exact work');
  const verification = {
    receipt: execution.receipt,
    claim: execution.request.input.claim,
    digest: execution.receiptDigest,
  };
  const artifacts = await inspectReceiptArtifacts(
    root,
    task,
    execution.receipt,
    reference.execution,
  );
  if (artifacts.receiptDigest !== verification.digest || !artifacts.basis)
    throw new Error('Delivery verification receipt and execution binding changed');
  const selected = await selectedVerificationContext(root, task, verification);
  if (
    selected.verdict.applicability !== 'current' ||
    !['supported', 'failed'].includes(selected.verdict.decision)
  )
    throw new Error('Delivery verification is stale, unknown or inconclusive');
  const state =
    selected.verdict.decision === 'failed' ? ('failed' as const) : ('supported' as const);
  if (state === 'failed') {
    await repairFailureEvidence(
      root,
      task,
      {
        request: progress.request,
        state: progress.result.state,
        connected: false,
        continuationBasis: predecessor(progress),
      },
      {
        state: 'finished',
        issue: null,
        execution: reference.execution,
        work,
        result: execution,
        delivery: null,
      },
    );
  }
  const after = await executions.inspect(task, reference.execution);
  if (
    after.requestDigest !== reference.requestDigest ||
    canonical(after.result) !== canonical(execution.result) ||
    after.receiptDigest !== verification.digest ||
    after.receiptIssue
  )
    throw new Error('Delivery verification changed during evidence inspection');
  await assertDeliveryProgressUnchanged(root, task, progress);
  return {
    state,
    execution: { id: reference.execution, digest: reference.requestDigest },
    verification,
    work,
  };
}

/** Reserve exactly one later work identity before any native preparation. An
 * existing or uncertain reservation is never replaced or silently replayed. */
export async function appendDeliveryRound(
  root: string,
  value: DeliveryStartRequest,
  previous: DeliveryRound,
  progress: Progress,
  decision?: { id: string; digest: string },
): Promise<DeliveryRound> {
  const request = deliveryStartRequestSchema.parse(value),
    current = await readDeliveryRounds(root, request),
    last = current.at(-1)!;
  if (
    canonical(last) !== canonical(previous) ||
    last.round >= (request.input.policy?.maxRounds ?? 1)
  )
    throw new Error('The delivery round is no longer the current authorized predecessor');
  if (Date.now() >= Date.parse(request.expiresAt))
    throw new Error('The delivery budget has expired');
  assertProgress(request, previous, progress, decision);
  let intentId: string | undefined;
  if (decision) {
    await assertDecision(root, request, progress, decision);
    const proof = await assertDeliveryDecisionCurrent(
      root,
      request.taskId,
      request.input.id,
      decision,
    );
    if (
      !proof.decisionIntent ||
      canonical(proof.decisionIntent.intent.target) !==
        canonical(deliveryDecisionTarget(request, proof.input.expectedBasisDigest))
    )
      throw new Error('No committed decision intent targets this exact continuing delivery');
    await assertTaskRevisionSettled(root, request.taskId);
    intentId = proof.decisionIntent.intent.id;
  } else await validateDeliveryProgressVerification(root, request.taskId, progress);
  const saved = roundSchema.parse({
    version: 1,
    delivery: request.input.id,
    requestDigest: sha256(canonical(request)),
    round: last.round + 1,
    operation: randomUUID(),
    previous: predecessor(progress),
    previousRoundDigest: previous.digest,
    progress: { operation: progress.operation, progressDigest: progress.progressDigest },
    createdAt: new Date().toISOString(),
    ...(decision ? { decision } : {}),
    ...(intentId ? { intentId } : {}),
  });
  const beforePublish = await readDeliveryRounds(root, request);
  if (canonical(beforePublish) !== canonical(current))
    throw new Error('Delivery rounds changed before continuation reservation');
  await assertDeliveryProgressUnchanged(root, request.taskId, progress);
  if (Date.now() >= Date.parse(request.expiresAt))
    throw new Error('The delivery budget has expired');
  const path = `${directory(request)}/round-${String(saved.round).padStart(2, '0')}.json`;
  const claim = async () => {
    if (decision) {
      await assertTaskRevisionSettled(root, request.taskId);
      const proof = await assertDeliveryDecisionCurrent(
        root,
        request.taskId,
        request.input.id,
        decision,
      );
      if (proof.decisionIntent?.intent.id !== intentId)
        throw new Error('The decision continuation intent changed before claiming');
      if (Date.now() >= Date.parse(request.expiresAt))
        throw new Error('The delivery budget has expired');
    }
    await writeNew(await boundedPath(root, path, true), JSON.stringify(saved) + '\n');
    await syncTaskRevisionDirectory(await boundedPath(root, dirname(path)));
  };
  if (decision) await withLock(root, claim);
  else await claim();
  const after = await readDeliveryRounds(root, request),
    appended = after.at(-1)!;
  if (appended.digest !== sha256(canonical(saved)))
    throw new Error('The reserved delivery round changed');
  return appended;
}
