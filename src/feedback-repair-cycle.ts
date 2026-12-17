import { z } from 'zod';
import { canonical, sha256 } from './files.js';
import { selectedVerificationContext } from './verification-context.js';
import { inspectReceiptArtifacts, receiptArtifact } from './review-receipts.js';
import { parseJUnit, mergeJUnit } from './junit.js';
import type { RepairVerificationView } from './feedback-repair-verification.js';
import {
  hostTurnRequestSchema,
  verificationSelectionSchema,
  workVerificationSelectionSchema,
  type FeedbackRepairRequest,
  type Verdict,
} from './schema.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.strictObject({ id: z.string().uuid(), digest });
const base = {
  version: z.literal(1),
  repair: z.string().uuid(),
  requestDigest: digest,
};
export const repairRoundSchema = z.strictObject({
  ...base,
  round: z.number().int().min(2).max(3),
  operationId: z.string().uuid(),
  previous: identity,
  previousRoundDigest: digest,
  failure: z.strictObject({
    work: workVerificationSelectionSchema,
    execution: identity,
    verification: verificationSelectionSchema,
  }),
  createdAt: z.string().datetime(),
});
export const repairCycleStopSchema = z.strictObject({
  code: z.enum([
    'checks-supported',
    'checks-observed',
    'round-limit',
    'deadline',
    'cancelled',
    'scope-changed',
    'scope-unconfirmed',
    'feedback-changed',
    'verification-unconfirmed',
    'native-unconfirmed',
    'authority-unavailable',
    'archive-changed',
    'internal-error',
  ]),
  message: z.string().min(1).max(4096),
});
export type RepairCycleStop = z.infer<typeof repairCycleStopSchema>;
const resultSchema = z.strictObject({
  ...base,
  round: z.number().int().min(1).max(3),
  state: z.enum(['finished', 'stopped', 'unknown']),
  stop: repairCycleStopSchema,
  finishedAt: z.string().datetime(),
});
export type RepairRound = {
  round: number;
  operationId: string;
  previous: { id: string; digest: string } | null;
  failure: z.infer<typeof repairRoundSchema>['failure'] | null;
  digest: string;
};
export const roundPath = (path: string, round: number) =>
  round === 1 ? path : `${path}/rounds/${String(round).padStart(2, '0')}`;
export const repairCycleRecommendation = {
  version: 1 as const,
  maxRounds: 3,
  maxDurationMs: 1200000,
};
export const cycleExpiresAt = (request: FeedbackRepairRequest) =>
  new Date(Date.parse(request.createdAt) + request.input.repairPolicy!.maxDurationMs).toISOString();

export function repairCycleArchive(
  read: (path: string) => Promise<unknown | undefined>,
  publish: (path: string, value: unknown) => Promise<void>,
) {
  async function inspect(request: FeedbackRepairRequest, requestDigest: string, path: string) {
    const rounds: RepairRound[] = [
      {
        round: 1,
        operationId: request.operation,
        previous: request.origin,
        failure: null,
        digest: sha256(canonical({ requestDigest, round: 1, operationId: request.operation })),
      },
    ];
    const bound = <T extends { repair: string; requestDigest: string }>(value: T) => {
      if (value.repair !== request.input.id || value.requestDigest !== requestDigest)
        throw new Error('Repair cycle archive binding mismatch');
      return value;
    };
    if (!request.input.repairPolicy) return { rounds, result: null };
    let missing = false;
    for (let index = 2; index <= 3; index++) {
      const value = await read(`${roundPath(path, index)}/round.json`);
      if (value === undefined) {
        missing = true;
        continue;
      }
      const round = bound(repairRoundSchema.parse(value)),
        previous = rounds.at(-1)!;
      if (
        missing ||
        index > request.input.repairPolicy.maxRounds ||
        round.round !== index ||
        round.previous.id !== previous.operationId ||
        round.failure.work.id !== previous.operationId ||
        round.previousRoundDigest !== previous.digest ||
        rounds.some((item) => item.operationId === round.operationId)
      )
        throw new Error('Repair cycle round chain is incomplete or changed');
      rounds.push({
        round: index,
        operationId: round.operationId,
        previous: round.previous,
        failure: round.failure,
        digest: sha256(canonical(round)),
      });
    }
    const saved = await read(`${path}/cycle-result.json`);
    const result = saved === undefined ? null : bound(resultSchema.parse(saved));
    if (result && result.round !== rounds.at(-1)!.round)
      throw new Error('Repair cycle result does not match the final recorded round');
    return { rounds, result };
  }
  async function append(
    request: FeedbackRepairRequest,
    requestDigest: string,
    path: string,
    value: unknown,
  ) {
    const round = repairRoundSchema.parse(value),
      current = await inspect(request, requestDigest, path);
    const previous = current.rounds.at(-1)!;
    if (
      !request.input.repairPolicy ||
      current.result ||
      round.round !== previous.round + 1 ||
      round.round > request.input.repairPolicy.maxRounds ||
      round.repair !== request.input.id ||
      round.requestDigest !== requestDigest ||
      round.previousRoundDigest !== previous.digest ||
      round.previous.id !== previous.operationId ||
      round.failure.work.id !== previous.operationId
    )
      throw new Error('Repair continuation no longer matches the authorized round chain');
    await publish(`${roundPath(path, round.round)}/round.json`, round);
    return (await inspect(request, requestDigest, path)).rounds.at(-1)!;
  }
  async function finish(
    request: FeedbackRepairRequest,
    requestDigest: string,
    path: string,
    round: number,
    state: 'finished' | 'stopped' | 'unknown',
    stop: RepairCycleStop,
  ) {
    const value = resultSchema.parse({
      version: 1,
      repair: request.input.id,
      requestDigest,
      round,
      state,
      stop,
      finishedAt: new Date().toISOString(),
    });
    await publish(`${path}/cycle-result.json`, value);
    return value;
  }
  return { inspect, append, finish };
}

type RepairOperation = {
  request: z.infer<typeof hostTurnRequestSchema>;
  state: string;
  connected: boolean;
  continuationBasis: { id: string; digest: string } | null;
};

// This is a diagnostic decision about the exact execution owned by the live
// repair cycle. It never renews a historical runtime observation.
function observedRepairDecision(verdict: Verdict): Verdict['decision'] {
  const runtime = verdict.runtimeEvidence;
  return verdict.applicability === 'current'
    ? verdict.decision
    : runtime?.state === 'historical' && runtime.inputApplicability === 'current'
      ? runtime.observedDecision
      : 'unresolved';
}

function exactRepairReceipt(operation: RepairOperation, verified: RepairVerificationView) {
  const result = verified.result;
  const work = { id: operation.request.input.id, digest: sha256(canonical(operation.request)) };
  if (
    operation.state !== 'completed' ||
    operation.connected ||
    !operation.continuationBasis ||
    verified.state !== 'finished' ||
    result?.state !== 'finished' ||
    result.result?.state !== 'finished' ||
    !result.receiptAvailable ||
    result.receiptIssue ||
    !result.receiptDigest ||
    canonical(verified.work) !== canonical(work) ||
    canonical(result.request.input.work) !== canonical(work) ||
    result.request.input.id !== verified.execution ||
    !result.checks?.length ||
    result.checks.some(
      (check) => check.execution !== 'completed' || !['pass', 'fail'].includes(check.observation),
    )
  )
    throw new Error(
      'Automatic repair requires complete known checks from the exact preceding repair',
    );
  const selection = verificationSelectionSchema.parse({
    receipt: result.receipt,
    claim: result.request.input.claim,
    digest: result.receiptDigest,
  });
  return { result, checks: result.checks, previous: operation.continuationBasis, work, selection };
}

/** The live owner can finish a repair/check cycle after a complete, passing
 * run-only observation, but cannot claim that the target is still current. */
export async function repairObservedSupport(
  root: string,
  task: string,
  operation: RepairOperation,
  verified: RepairVerificationView,
) {
  const runtime = verified.delivery?.receipt.verdict?.runtimeEvidence;
  if (
    runtime?.state !== 'historical' ||
    runtime.inputApplicability !== 'current' ||
    runtime.observedDecision !== 'supported'
  )
    return false;
  const { checks, selection } = exactRepairReceipt(operation, verified);
  const selected = await selectedVerificationContext(root, task, selection);
  if (
    selected.verdict.runtimeEvidence?.state !== 'historical' ||
    observedRepairDecision(selected.verdict) !== 'supported' ||
    checks.some((check) => check.observation !== 'pass') ||
    selected.verdict.checks.some((check) => check.observation !== 'pass')
  )
    throw new Error('The exact preceding runtime observation changed or is inconclusive');
  return true;
}

/** A failed claim alone can contain malformed JUnit or uncertain checks.
 * Require complete, attributable execution with current local inputs and
 * reparse its original reports before another send. Run-only failures are
 * diagnostic observations, not assertions about the current target. */
export async function repairFailureEvidence(
  root: string,
  task: string,
  operation: RepairOperation,
  verified: RepairVerificationView,
) {
  const { result, checks, previous, work, selection } = exactRepairReceipt(operation, verified);
  const selected = await selectedVerificationContext(root, task, selection);
  if (observedRepairDecision(selected.verdict) !== 'failed')
    throw new Error('The exact preceding verification is no longer a usable failed observation');
  // Artifact navigation binds the original request bytes; the execution chain
  // separately binds the canonical request. These digests are not interchangeable.
  const artifacts = await inspectReceiptArtifacts(
    root,
    task,
    result.receipt,
    result.request.input.id,
  );
  if (artifacts.receiptDigest !== selection.digest || !artifacts.basis)
    throw new Error('The exact preceding receipt artifact binding changed');
  for (const definition of result.request.definition.checks) {
    if (definition.result.format !== 'junit') continue;
    const index = selected.recorded.checks.findIndex((check) => check.id === definition.id);
    const checked = selected.recorded.checks[index];
    const storedSummary = checks.find((check) => check.id === definition.id)?.summary;
    if (
      !checked ||
      !storedSummary ||
      storedSummary.total - storedSummary.skipped <= 0 ||
      (definition.result.from === 'stdout' && checked.outputTruncated)
    )
      throw new Error(
        'Automatic repair cannot continue from zero tests or unavailable JUnit evidence',
      );
    const wanted =
      definition.result.from === 'stdout'
        ? [`${definition.id}.stdout`]
        : definition.result.paths.map((_, index) => `${definition.id}.${index}.xml`);
    const parsed = [];
    for (const name of wanted) {
      const artifact = checked.artifacts.findIndex((item) => item.path === name);
      if (artifact < 0) throw new Error('Automatic repair requires every original JUnit artifact');
      const file = await receiptArtifact(
        root,
        task,
        result.receipt,
        index,
        artifact,
        selection.digest,
        false,
        result.request.input.id,
        artifacts.basis.operationDigest,
      );
      parsed.push(parseJUnit(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)));
    }
    const combined = mergeJUnit(parsed);
    if (
      combined.total - combined.skipped <= 0 ||
      canonical(storedSummary) !==
        canonical({
          total: combined.total,
          passed: combined.passed,
          failed: combined.failed,
          skipped: combined.skipped,
        })
    )
      throw new Error(
        'Automatic repair JUnit report is empty or differs from its recorded summary',
      );
  }
  const after = await selectedVerificationContext(root, task, selection);
  if (observedRepairDecision(after.verdict) !== 'failed')
    throw new Error('Failure evidence changed while preparing automatic continuation');
  return {
    previous,
    failure: {
      work,
      execution: { id: result.request.input.id, digest: result.requestDigest },
      verification: selection,
    },
  };
}
