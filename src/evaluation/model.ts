import { z } from 'zod';
import { Id, Hash, Check } from '../schema.js';
import { digest } from '../identity.js';

const unit = z.strictObject({
  id: Id,
  cluster: Id,
  scenario: z.string().regex(/^S(?:0[1-9]|1[0-8])$/),
  task: Hash,
  oracle: Hash,
  difficulty: z.enum(['low', 'medium', 'high']),
  cache: z.enum(['cold', 'warm']),
});
const arm = z.strictObject({ id: Id, version: Hash, model: Id, permission: Hash, budget: Hash });
export const Study = z
  .strictObject({
    id: Id,
    phase: z.enum(['fixture', 'pilot', 'field', 'holdout']),
    comparison: z.enum(['matched', 'system', 'ablation']),
    judges: z.array(Id).min(1).max(16).optional(),
    audience: Id,
    seed: Hash,
    currency: z.string().regex(/^[A-Z]{3}$/),
    windowDays: z.int().min(1).max(365),
    timeoutSeconds: z
      .int()
      .min(1)
      .max(30 * 86400),
    minClusters: z.int().min(2).max(10000),
    minimumGain: z.number().min(0).max(1),
    baseline: Id,
    arms: z.array(arm).min(2).max(4),
    units: z.array(unit).min(1).max(2000),
  })
  .superRefine((s, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (
      new Set(s.arms.map((a) => a.id)).size !== s.arms.length ||
      !s.arms.some((a) => a.id === s.baseline)
    )
      issue('Distinct arms and a registered baseline are required');
    if (new Set(s.units.map((t) => t.id)).size !== s.units.length)
      issue('Use distinct unit identifiers');
    if (
      (s.phase !== 'fixture' && !s.judges) ||
      (s.judges && new Set(s.judges).size !== s.judges.length)
    )
      issue('Pre-register distinct independent judges');
    const byTask = new Map<string, string>();
    for (const t of s.units) {
      if (byTask.has(t.task) && byTask.get(t.task) !== t.cluster)
        issue('Repeated tasks must share one cluster');
      byTask.set(t.task, t.cluster);
    }
    const prior = s.arms[0]!;
    if (s.arms.some((a) => a.budget !== prior.budget)) issue('A comparison needs a common budget');
    if (
      s.comparison !== 'system' &&
      s.arms.some((a) => a.model !== prior.model || a.permission !== prior.permission)
    )
      issue('Matched comparisons need the same model and permissions');
  });
export type Study = z.infer<typeof Study>;
const count = z.int().min(0).max(1_000_000_000);
const money = z.int().min(0).max(100_000_000_000).nullable();
const time = z.int().min(1).max(8_640_000_000_000_000);
export const Measurement = z
  .strictObject({
    study: Id,
    registration: Hash,
    unit: Id,
    arm: Id,
    task: Hash,
    oracle: Hash,
    version: Hash,
    executor: Id,
    proof: Hash,
    assignedAt: time,
    finishedAt: time.nullable(),
    followedUntil: time.nullable(),
    outcome: z.enum([
      'pass',
      'fail',
      'timeout',
      'unknown',
      'skipped',
      'lost',
      'takeover',
      'incomparable',
    ]),
    firstPass: z.boolean(),
    accepted: z.boolean(),
    claimedComplete: z.boolean(),
    leaked: z.boolean(),
    adjacentRegression: z.boolean(),
    severe: z.boolean(),
    rework: z.boolean(),
    exception: z.boolean(),
    activeSeconds: count.nullable(),
    waitingSeconds: count.nullable(),
    extraActions: count.nullable(),
    usage: z.enum(['used', 'rejected', 'misapplied', 'not-suggested', 'unobserved']),
    currency: z.string().regex(/^[A-Z]{3}$/),
    cost: z.strictObject({
      people: money,
      model: money,
      tools: money,
      maintenance: money,
      recovery: money,
    }),
  })
  .superRefine((v, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (v.finishedAt !== null && v.finishedAt < v.assignedAt)
      issue('Completion precedes assignment');
    if (v.followedUntil !== null && (v.finishedAt === null || v.followedUntil < v.finishedAt))
      issue('Invalid observation window');
    if (v.outcome === 'pass' && v.finishedAt === null)
      issue('A passing record needs completion time');
    if (v.firstPass && v.outcome !== 'pass') issue('First-pass success requires a passing outcome');
  });
export type Measurement = z.infer<typeof Measurement>;
export type Row = { measurement: Measurement; judge: string };
const phrase = z
  .string()
  .trim()
  .normalize('NFKC')
  .toLowerCase()
  .min(2)
  .max(64)
  .refine(
    (s) => /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(s) && !/[\p{C}]/u.test(s),
    'Use a specific phrase',
  );
const visible = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((v) => !/[\p{C}]/u.test(v), 'Use plain text');
const Regression = z
  .strictObject({
    work: Id,
    issue: Id,
    subject: Check.shape.subject,
    terms: z.array(phrase).min(1).max(6),
    exclude: z.array(phrase).max(6),
    when: visible,
    expect: visible,
  })
  .refine(
    (v) => new Set([...v.terms, ...v.exclude]).size === v.terms.length + v.exclude.length,
    'Avoid repeated or conflicting terms',
  );
const ProposalFields = z.strictObject({
  id: Id,
  resource: Id,
  revision: Hash,
  original: Hash,
  failure: Hash,
  protection: Hash,
  irrelevant: Hash,
  originCluster: Id,
  originTask: Hash,
  scope: Id,
  expires: time,
  reason: z.string().trim().min(1).max(400),
  regression: Regression.optional(),
});
export const RegressionInput = ProposalFields.omit({
  scope: true,
  originTask: true,
  failure: true,
}).extend({ regression: Regression });
export const Proposal = ProposalFields.refine(
  (v) => v.revision !== v.original && new Set([v.failure, v.protection, v.irrelevant]).size === 3,
  'Provide a changed resource and distinct failed, protected and unrelated examples',
);
export const Review = z
  .strictObject({
    id: Id,
    proposal: Hash,
    decision: z.enum(['approve', 'reject']),
    privacyReviewed: z.literal(true),
    regressionProof: Hash,
    protectionProof: Hash,
    unrelatedProof: Hash,
  })
  .refine(
    (v) => new Set([v.regressionProof, v.protectionProof, v.unrelatedProof]).size === 3,
    'Use distinct review evidence',
  );
export const Posttest = z.strictObject({
  id: Id,
  proposal: Hash,
  study: Id,
  registration: Hash,
  arm: Id,
});
export const Withdrawal = z.strictObject({
  id: Id,
  proposal: Hash,
  reason: z.string().trim().min(1).max(400),
});
export function allocations(study: Study) {
  return study.units.map((unit) => ({
    unit: unit.id,
    order: study.arms
      .map((a) => a.id)
      .sort((a, b) =>
        digest([study.seed, unit.id, a]).localeCompare(digest([study.seed, unit.id, b])),
      ),
  }));
}
export const evaluationSchemas = {
  EvaluationStudy: Study,
  EvaluationMeasurement: Measurement,
  RegressionInput,
  ImprovementProposal: Proposal,
  ImprovementReview: Review,
  ImprovementPosttest: Posttest,
  ImprovementWithdrawal: Withdrawal,
};
