import { z } from 'zod';
import {
  skillAttachmentsSchema,
  gitSkillSourceSchema,
  gitObjectIdSchema,
  gitSkillPathSchema,
} from './skill-bundle.js';

export const MAX_SOURCES = 64;

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const text = z
  .string()
  .min(1)
  .max(16384)
  .regex(/\S/, 'Blank text is not allowed')
  .refine((v) => !v.includes('\0'), 'NUL is not allowed');
const argument = z
  .string()
  .max(16384)
  .refine((v) => !v.includes('\0'), 'NUL is not allowed');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const relativePath = text.refine(
  (v) => !v.startsWith('/') && !/^[A-Za-z]:/.test(v),
  'Use a relative path',
);
export const focusSchema = z.enum(['discover', 'contract', 'build', 'verify', 'learn']);
const loopStopReasonSchema = z.enum([
  'continue',
  'fixed',
  'no-new-high-value-issue',
  'budget-exhausted',
  'needs-review',
  'blocked',
]);
// Read compatibility for saved version-2 checkpoints; no longer accepted on write.
const legacyLoopStateSchema = z.strictObject({
  iteration: z.number().int().positive(),
  hypothesis: text,
  mechanism: text,
  treatment: text,
  plannedChecks: z.array(text).default([]),
  observations: z.array(text).default([]),
  unknowns: z.array(text).default([]),
  nextAction: text,
  stopReason: loopStopReasonSchema.default('continue'),
});
export const fileRefSchema = z.strictObject({ source: id.optional(), path: relativePath });
export type FileRef = z.infer<typeof fileRefSchema>;
const observedTargetSchema = z.strictObject({
  identity: text,
  revision: text,
  environment: text.optional(),
  dataIdentity: text.optional(),
});
const resultSchema = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('exit-code') }),
  z.strictObject({
    format: z.literal('junit'),
    from: z.enum(['stdout', 'files']),
    paths: z.array(relativePath).default([]),
    minTests: z.number().int().min(1).default(1),
    expectedTests: z.array(text).default([]),
  }),
]);
export const sourceSchema = z.strictObject({
  id,
  name: text.max(160).optional(),
  path: text,
  inputs: z.array(relativePath).min(1),
  exclude: z.array(relativePath).default([]),
});
export const checkSchema = z.strictObject({
  id,
  source: id,
  description: text,
  command: z
    .array(argument)
    .min(1)
    .max(128)
    .refine((argv) => /\S/.test(argv[0] ?? ''), 'Command requires a nonblank executable'),
  cwd: relativePath.default('.'),
  timeoutMs: z.number().int().min(50).max(3600000).default(120000),
  sideEffects: z.enum(['local', 'external']).default('local'),
  // Mutable runtime state may be observed without being reusable on receipt replay.
  reuse: z.enum(['source-bound', 'run-only']).optional(),
  result: resultSchema,
});
export const reviewCheckInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  editId: id.nullable(),
  reason: text,
  check: checkSchema,
});
export const reviewCheckSaveSchema = reviewCheckInputSchema.extend({
  expectedPreviewDigest: digest,
});
export const verificationDefinitionSchema = z.strictObject({
  sources: z.array(sourceSchema).min(1).max(MAX_SOURCES),
  checks: z.array(checkSchema),
});
export type VerificationDefinition = z.infer<typeof verificationDefinitionSchema>;
const contextAnnotations = {
  // Absence preserves legacy objects and their saved binding identities.
  role: z.enum(['requirement', 'visual', 'reference', 'derived', 'method']).optional(),
  material: z.lazy(() => productMaterialProvenanceSchema).optional(),
  use: z.enum(['include', 'exclude']).optional(),
};
export const configSchema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1),
  name: id,
  displayName: text.max(160).optional(),
  context: z
    .array(
      z.strictObject({
        source: id.optional(),
        path: relativePath,
        description: text,
        ...contextAnnotations,
        when: z
          .array(z.enum(['always', 'discover', 'contract', 'build', 'verify', 'learn']))
          .min(1),
      }),
    )
    .default([]),
  sources: z.array(sourceSchema).min(1).max(MAX_SOURCES),
  checks: z.array(checkSchema).default([]),
});
const obligationBase = { id, description: text, claims: z.array(id).min(1) };
export const scenarioSchema = z.strictObject({
  id,
  title: text,
  surfaces: z
    .array(z.enum(['web', 'service', 'dynamic-client', 'ios', 'android']))
    .min(1)
    .max(5),
  entry: text,
  preconditions: z.array(text).max(128),
  steps: z.array(text).min(1).max(128),
  expected: z.array(text).min(1).max(128),
  recovery: text,
  // A declared target makes a consumer path connectable to a real host,
  // build, environment and fixture without claiming that any of them ran.
  // It is optional for backwards compatibility; the review UI reports the
  // missing target as an explicit readiness gap.
  target: z
    .strictObject({
      identity: text,
      revision: text,
      environment: text,
      dataIdentity: text,
    })
    .optional(),
  obligations: z.array(id).max(128),
});
export const workItemSchema = z.strictObject({
  id,
  title: text.max(1024),
  outcome: text.max(4096),
  sources: z.array(id).min(1).max(MAX_SOURCES),
  dependsOn: z.array(id).max(64),
  scenarios: z.array(id).max(128).optional(),
});
// Suggested data from an explicitly requested AI turn or a user-supplied artifact.
// Structural validity is not approval or a reviewed task/work-item graph.
export const workItemProposalSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-work-items'),
  taskId: id,
  basisDigest: digest,
  summary: text.max(4096),
  questions: z.array(text.max(4096)).max(32),
  workItems: z.array(workItemSchema).max(64),
});
export const taskRevisionIdSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
  );
export const workItemAdoptionReferenceSchema = z.strictObject({
  revision: taskRevisionIdSchema,
  digest,
});
export const workItemProposalOriginSchema = z.union([
  z.strictObject({ kind: z.literal('pasted') }),
  z.strictObject({
    kind: z.literal('native'),
    operation: z
      .string()
      .uuid()
      .regex(/^[a-f0-9-]+$/),
    requestDigest: digest,
    outputDigest: digest,
    messageId: z.string().min(1).max(128),
  }),
]);
// This is an immutable local record of a reviewed suggestion, not attestation of
// its author, execution, applicability, or delivery acceptance.
export const workItemProposalAdoptionSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-work-item-adoption'),
  taskId: id,
  proposal: workItemProposalSchema,
  rawReply: z
    .string()
    .min(1)
    .max(256 * 1024),
  origin: workItemProposalOriginSchema,
  adoptedWorkItems: z.array(workItemSchema).max(64),
  reason: text.max(4096),
  proposalDigest: digest,
  previewDigest: digest,
});
export type WorkItemAdoptionReference = z.infer<typeof workItemAdoptionReferenceSchema>;
export type WorkItemProposalAdoption = z.infer<typeof workItemProposalAdoptionSchema>;
export type WorkItemProposalOrigin = z.infer<typeof workItemProposalOriginSchema>;
export const workItemAdoptionRevisionSchema = z.strictObject({
  version: z.literal(2),
  taskId: id,
  revision: taskRevisionIdSchema,
  reason: text,
  previousContractDigest: digest,
  nextContractDigest: digest,
  nextDigest: digest,
  previous: z.unknown(),
  workItemAdoption: z.strictObject({
    digest,
    payload: workItemProposalAdoptionSchema,
  }),
});
export const investigationSelectionSchema = z.strictObject({
  id: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]+$/),
  digest,
});
export type InvestigationSelection = z.infer<typeof investigationSelectionSchema>;
// A reviewed, immutable pointer to one completed investigation report. This is
// deliberately separate from host-turn `previous`: it can cross sessions and
// browser pages, while remaining bound to the exact report bytes selected by
// the user. It never means that the report is still current or accepted.
export const investigationPreviousSchema = z.strictObject({
  operation: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]+$/),
  reportDigest: digest,
});
export type InvestigationPrevious = z.infer<typeof investigationPreviousSchema>;
// A requirement refinement may carry one exact report, independently from
// same-session continuation or an investigation's own previous-report link.
export const requirementInvestigationSchema = investigationPreviousSchema;
export type RequirementInvestigation = z.infer<typeof requirementInvestigationSchema>;
export const investigationCitationSchema = z.strictObject({
  source: id.optional(),
  // Original AI locators stay verbatim. Runtime resolution enforces the selected
  // source boundary for both portable relative paths and local absolute paths.
  path: text.max(4096),
  sha256: digest,
});
const investigationFindingBase = {
  questionIndex: z.number().int().min(0).max(31),
  answer: text.max(4096),
  impact: text.max(4096),
  citations: z.array(investigationCitationSchema).max(16),
};
const investigationScalarInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), label: text.max(512) }),
  z
    .strictObject({
      kind: z.literal('number'),
      label: text.max(512),
      unit: text.max(64).optional(),
      minimum: z.number().finite().optional(),
      maximum: z.number().finite().optional(),
      integer: z.boolean().optional(),
    })
    .superRefine((value, ctx) => {
      if (
        value.minimum !== undefined &&
        value.maximum !== undefined &&
        value.minimum > value.maximum
      )
        ctx.addIssue({
          code: 'custom',
          path: ['maximum'],
          message: 'Maximum must not be below minimum',
        });
    }),
]);
// Both decision shapes are strict. Adding scalar input never adds defaults or
// changes how existing option/recommendation archives are parsed or hashed.
export const investigationFindingSchema = z.union([
  z.strictObject({
    ...investigationFindingBase,
    classification: z.literal('fact'),
    citations: z.array(investigationCitationSchema).min(1).max(16),
  }),
  z.strictObject({
    ...investigationFindingBase,
    classification: z.literal('conflict'),
    citations: z.array(investigationCitationSchema).min(2).max(16),
  }),
  z.strictObject({ ...investigationFindingBase, classification: z.literal('follow-up') }),
  z.strictObject({
    ...investigationFindingBase,
    classification: z.literal('access'),
    action: text.max(4096),
  }),
  z
    .strictObject({
      ...investigationFindingBase,
      classification: z.literal('decision'),
      options: z
        .array(z.strictObject({ id, label: text.max(512), tradeoff: text.max(2048) }))
        .min(2)
        .max(8),
      recommendation: z.strictObject({ option: id, reason: text.max(4096) }),
    })
    .superRefine((value, ctx) => {
      if (new Set(value.options.map((option) => option.id)).size !== value.options.length)
        ctx.addIssue({
          code: 'custom',
          path: ['options'],
          message: 'Decision option IDs must be unique',
        });
      if (!value.options.some((option) => option.id === value.recommendation.option))
        ctx.addIssue({
          code: 'custom',
          path: ['recommendation'],
          message: 'Recommendation must select a declared option',
        });
    }),
  z.strictObject({
    ...investigationFindingBase,
    classification: z.literal('decision'),
    input: investigationScalarInputSchema,
  }),
]);
export const investigationReportSchema = z
  .strictObject({
    version: z.literal(1),
    kind: z.literal('clinx-investigation'),
    taskId: id,
    basisDigest: digest,
    summary: text.max(4096),
    findings: z.array(investigationFindingSchema).max(32),
  })
  .superRefine((value, ctx) => {
    if (
      new Set(value.findings.map((finding) => finding.questionIndex)).size !== value.findings.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['findings'],
        message: 'Each question must have exactly one finding',
      });
    for (const [index, finding] of value.findings.entries()) {
      const references = finding.citations.map((citation) =>
        JSON.stringify([citation.source ?? null, citation.path, citation.sha256]),
      );
      if (new Set(references).size !== references.length)
        ctx.addIssue({
          code: 'custom',
          path: ['findings', index, 'citations'],
          message: 'Citations within one finding must be distinct',
        });
    }
  });
export type InvestigationReport = z.infer<typeof investigationReportSchema>;
// Explicit, literal local reads are separate from historical investigation
// reports. These schemas add no fields or defaults to report/version 1.
const investigationReadQuestionIndices = z
  .array(z.number().int().min(0).max(31))
  .max(32)
  .refine((values) => new Set(values).size === values.length, 'Question indexes must be unique');
export const investigationReadPlanSchema = z
  .strictObject({
    version: z.literal(1),
    kind: z.literal('clinx-investigation-read-plan'),
    taskId: id,
    basisDigest: digest,
    investigation: investigationSelectionSchema,
    origin: investigationPreviousSchema,
    steps: z
      .array(
        z.strictObject({
          id,
          questionIndices: investigationReadQuestionIndices.refine(
            (values) => values.length > 0,
            'A read step must identify a question',
          ),
          read: z.strictObject({
            capability: z.literal('local-file'),
            source: id.optional(),
            path: relativePath.max(4096),
          }),
          requiresDecisions: investigationReadQuestionIndices,
          basis: z
            .array(investigationCitationSchema)
            .min(1)
            .max(16)
            .refine(
              (values) =>
                new Set(values.map((value) => JSON.stringify(value))).size === values.length,
              'Read-step citations must be unique',
            ),
          reason: text.max(4096),
          expectedEvidence: text.max(4096),
          stopWhen: text.max(4096),
        }),
      )
      .max(16),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.steps.map((step) => step.id)).size !== value.steps.length)
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'Read-step IDs must be unique' });
  });
export type InvestigationReadPlan = z.infer<typeof investigationReadPlanSchema>;
export const investigationReadRequestInputSchema = z.strictObject({
  id: investigationSelectionSchema.shape.id,
  delegation: investigationSelectionSchema.shape.id,
  plan: investigationReadPlanSchema,
  planDigest: digest,
  stepId: id,
  expectedTaskDigest: digest,
  decisionProvenance: investigationPreviousSchema.optional(),
  decisionRebind: z.strictObject({ sequence: z.number().int().min(1).max(2), digest }).optional(),
  maximumBytes: z
    .number()
    .int()
    .min(0)
    .max(256 * 1024),
});
export type InvestigationReadRequestInput = z.infer<typeof investigationReadRequestInputSchema>;
const investigationReadBindingSchema = z.strictObject({
  taskDigest: digest,
  configDigest: digest,
  sourceBindingDigest: digest,
  contextPolicyDigest: digest,
  targetBindingDigest: digest,
});
export const investigationReadRequestSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-investigation-read-request'),
  taskId: id,
  input: investigationReadRequestInputSchema,
  inputDigest: digest,
  createdAt: z.string().datetime(),
  binding: investigationReadBindingSchema,
});
export type InvestigationReadRequest = z.infer<typeof investigationReadRequestSchema>;
const investigationReadReceiptBase = {
  version: z.literal(1),
  kind: z.literal('clinx-investigation-read-receipt'),
  taskId: id,
  id: investigationSelectionSchema.shape.id,
  delegation: investigationSelectionSchema.shape.id,
  requestDigest: digest,
  planDigest: digest,
  stepId: id,
  binding: investigationReadBindingSchema,
  target: fileRefSchema,
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
};
export const investigationReadReceiptSchema = z.discriminatedUnion('state', [
  z.strictObject({
    ...investigationReadReceiptBase,
    state: z.literal('completed'),
    content: z.strictObject({
      path: z.literal('content.txt'),
      sha256: digest,
      bytes: z
        .number()
        .int()
        .min(0)
        .max(256 * 1024),
    }),
  }),
  z.strictObject({
    ...investigationReadReceiptBase,
    state: z.literal('failed'),
    phase: z.enum(['scope', 'basis', 'target', 'content', 'recheck', 'publish']),
    error: text.max(4096),
  }),
]);
export type InvestigationReadReceipt = z.infer<typeof investigationReadReceiptSchema>;
export const investigationDelegationInputSchema = z.strictObject({
  id: investigationSelectionSchema.shape.id,
  operation: investigationSelectionSchema.shape.id,
  expectedReportDigest: digest,
});
export interface InvestigationDelegationView {
  id: string;
  taskId: string;
  origin: InvestigationPrevious;
  state:
    | 'planning'
    | 'reading'
    | 'investigating'
    | 'waiting'
    | 'completed'
    | 'stopped'
    | 'unknown'
    | 'failed';
  activeOperation: string | null;
  activeOperationRequestReady?: boolean;
  decisionWait?: InvestigationPrevious & { questionIndices: number[] };
  latestReport: InvestigationPrevious | null;
  cycles: number;
  reads: number;
  bytes: number;
  stopReasons: string[];
  message: string;
  ownerPresent: boolean;
}
export type InvestigationDelegationReadiness = {
  claim: 'retained';
  prepared: 'missing' | 'available' | 'unavailable';
  request: 'missing' | 'available' | 'unavailable';
  acknowledgement: 'missing' | 'available' | 'unavailable';
  result: 'missing' | 'available' | 'unavailable';
};
export interface InvestigationDelegationOperationSummary {
  id: string;
  requestDigest: string | null;
  stage: 'plan' | 'analysis';
  predecessor: InvestigationPrevious;
  readiness: InvestigationDelegationReadiness;
  state: string | null;
  turn: string | null;
}
/** A task-level, read-only identity for one continuous investigation. This is
 * navigation evidence, never an execution or acceptance verdict. */
export interface InvestigationDelegationSummary {
  kind: 'investigation-delegation-summary';
  taskId: string;
  scope: 'current-owner' | 'last-owner' | 'single-archive' | 'none' | 'unavailable';
  advancing: boolean;
  decisionWait?: InvestigationPrevious & { questionIndices: number[] };
  state:
    | 'none'
    | 'planning'
    | 'reading'
    | 'investigating'
    | 'waiting'
    | 'completed'
    | 'stopped'
    | 'unknown'
    | 'failed'
    | 'unavailable';
  delegation: string | null;
  requestDigest: string | null;
  origin: InvestigationPrevious | null;
  latestReport: InvestigationPrevious | null;
  currentOperation: InvestigationDelegationOperationSummary | null;
  lastOperation: InvestigationDelegationOperationSummary | null;
  operations: InvestigationDelegationOperationSummary[];
  ownerPresent: boolean;
  observedAt: string;
  issue: string | null;
}
export interface InvestigationFollowUp {
  previous:
    | { status: 'none' }
    | { status: 'unavailable'; reference: InvestigationPrevious; issue: string }
    | { status: 'available'; reference: InvestigationPrevious };
  questions: Array<{
    identity: { reportDigest: string; questionIndex: number };
    classification: InvestigationReport['findings'][number]['classification'];
    next:
      'investigate' | 'recheck-evidence' | 'access' | 'conflict' | 'decision' | 'review-finding';
    citations: { current: number; changed: number; unavailable: number };
    comparison: null | {
      previousClassification: InvestigationReport['findings'][number]['classification'];
      classificationChanged: boolean;
      wordingChanged: boolean;
      citations: {
        added: InvestigationReport['findings'][number]['citations'];
        removed: InvestigationReport['findings'][number]['citations'];
        retained: InvestigationReport['findings'][number]['citations'];
      };
    };
  }>;
}
export const investigationChoiceSchema = z.union([
  z.strictObject({ questionIndex: z.number().int().min(0).max(31), option: id }),
  z.strictObject({
    questionIndex: z.number().int().min(0).max(31),
    value: z.union([z.number().finite(), text.max(1024)]),
  }),
]);
export type InvestigationChoice = z.infer<typeof investigationChoiceSchema>;
export const investigationDecisionInputSchema = z
  .strictObject({
    expectedReportDigest: digest,
    expectedConfigDigest: digest,
    expectedContractDigest: digest,
    choices: z.array(investigationChoiceSchema).min(1).max(32),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.choices.map((choice) => choice.questionIndex)).size !== value.choices.length)
      ctx.addIssue({
        code: 'custom',
        path: ['choices'],
        message: 'Choose each question at most once',
      });
  });
export const continuationPurposeSchema = z.enum(['work-items', 'investigate', 'requirement']);
export type ContinuationPurpose = z.infer<typeof continuationPurposeSchema>;
export const workItemSelectionSchema = z.strictObject({ id, declarationDigest: digest });
export type WorkItem = z.infer<typeof workItemSchema>;
export type WorkItemSelection = z.infer<typeof workItemSelectionSchema>;
export const taskRecoveryReferenceSchema = z.strictObject({
  submission: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  requestDigest: digest,
  historyDigest: digest,
  previousCheckpointSequence: z.number().int().min(0).max(99999999),
  records: z
    .array(
      z.strictObject({
        kind: z.enum([
          'observation',
          'native-work',
          'investigation',
          'feedback',
          'delivery',
          'inquiry',
          'repair',
        ]),
        path: text,
        sha256: digest,
      }),
    )
    .min(1)
    .max(7),
});
export const taskRecoveryInputSchema = z.strictObject({
  submission: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  expectedHistoryDigest: digest,
  expectedConfigDigest: digest,
  text,
  sources: z.array(id).min(1).max(MAX_SOURCES),
  locale: z.enum(['en', 'zh-CN']),
});
export const taskTeamScopeBindingSchema = z.strictObject({
  linkId: z.string().uuid(),
  teamId: z.string().uuid(),
  requirementId: id,
  contentRevision: z.number().int().positive(),
  contentDigest: digest,
  scopeText: text,
  acceptance: z
    .array(
      z.strictObject({
        id,
        text: text.max(2048),
        obligationId: id,
      }),
    )
    .max(128),
});
export const taskTeamScopeSchema = taskTeamScopeBindingSchema.extend({
  adoption: workItemAdoptionReferenceSchema,
});
export type TaskTeamScope = z.infer<typeof taskTeamScopeSchema>;

const taskAgreementSchema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1),
  id,
  title: text,
  outcome: text,
  // Raw intake remains distinct from the reviewed task scope. Older tasks omit it.
  intake: z.strictObject({ text, state: z.enum(['needs-review', 'reviewed']) }).optional(),
  // A newly reviewed intake under the same task identity, never restored authority.
  recovery: taskRecoveryReferenceSchema.optional(),
  sources: z.array(id).min(1).max(MAX_SOURCES).optional(),
  scope: z.array(text).min(1),
  invariants: z.array(text).default([]),
  authority: z.array(text).default([]),
  decisions: z.array(z.strictObject({ question: text, choice: text, basis: text })).default([]),
  context: z.array(fileRefSchema.extend({ why: text, ...contextAnnotations })).default([]),
  mode: z.enum(['implementation', 'design', 'diagnosis', 'review']),
  nonGoals: z.array(text).default([]),
  // Omission preserves bindings for agreements created before scenario records.
  scenarios: z.array(scenarioSchema).min(1).max(128).optional(),
  workItems: z.array(workItemSchema).min(1).max(64).optional(),
  // The contract explicitly selects its saved provenance. Archive discovery
  // must never guess the latest revision after an interrupted write.
  workItemAdoption: workItemAdoptionReferenceSchema.optional(),
  requirementAdoption: workItemAdoptionReferenceSchema.optional(),
  // Exact explicit local-delivery consent, independent of AI requirement adoption.
  deliveryAuthorization: workItemAdoptionReferenceSchema.optional(),
  // Exact completion-standard save provenance; it is not an acceptance decision.
  completionPlanSave: workItemAdoptionReferenceSchema.optional(),
  // Explicit team source bindings reuse local obligations; absence preserves old contracts.
  teamScopes: z.array(taskTeamScopeSchema).max(32).optional(),
});
export const verificationPlanSchema = z.strictObject({
  defaultClaim: id,
  claims: z.array(id).min(1),
  obligations: z
    .array(
      z.union([
        z.strictObject({ ...obligationBase, checks: z.array(id).min(1) }),
        z.strictObject({ ...obligationBase, external: text }),
      ]),
    )
    .min(1),
});
export const requirementAgreementSchema = z.strictObject({
  title: text.max(1024),
  outcome: text.max(4096),
  scope: z.array(text.max(4096)).min(1).max(128),
  invariants: z.array(text.max(4096)).max(128),
  nonGoals: z.array(text.max(4096)).max(128),
});
export const requirementCitationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('intake'), sha256: digest }),
  investigationCitationSchema.extend({ kind: z.literal('file') }),
]);
export const requirementDecisionReferenceSchema = z.strictObject({
  // Exact local declaration identity; not authentication of organizational approval.
  basis: text,
  decisionDigest: digest,
});
export const requirementSupportSchema = z.strictObject({
  path: z
    .string()
    .regex(
      /^\/(?:agreement\/(?:title|outcome|(?:scope|invariants|nonGoals)(?:\/(?:0|[1-9][0-9]{0,2}))?)|verification\/(?:defaultClaim|(?:claims|obligations)(?:\/(?:0|[1-9][0-9]{0,2}))?)|scenarios(?:\/(?:0|[1-9][0-9]{0,2}))?)$/,
    ),
  citations: z.array(z.number().int().min(0).max(127)).max(128),
  decisions: z.array(z.number().int().min(0).max(31)).max(32),
});
export const requirementAdoptedSchema = z.strictObject({
  agreement: requirementAgreementSchema,
  verification: verificationPlanSchema
    .extend({
      claims: verificationPlanSchema.shape.claims.max(128),
      obligations: verificationPlanSchema.shape.obligations.max(128),
    })
    .optional(),
  scenarios: z.array(scenarioSchema).max(128).optional(),
});
export const requirementProposalSchema = requirementAdoptedSchema
  .extend({
    version: z.literal(1),
    kind: z.literal('clinx-requirement-proposal'),
    taskId: id,
    basisDigest: digest,
    summary: text.max(4096),
    questions: z.array(text.max(4096)).max(32),
    citations: z.array(requirementCitationSchema).min(1).max(128),
    decisionReferences: z.array(requirementDecisionReferenceSchema).max(32),
    supports: z.array(requirementSupportSchema).min(1).max(512),
  })
  .superRefine((value, ctx) => {
    const paths = new Set<string>();
    for (const [index, support] of value.supports.entries()) {
      if (paths.has(support.path))
        ctx.addIssue({
          code: 'custom',
          path: ['supports', index, 'path'],
          message: 'Support paths must be unique',
        });
      paths.add(support.path);
      const parts = support.path.slice(1).split('/');
      let target: unknown = value;
      for (const part of parts)
        target =
          target && typeof target === 'object'
            ? (target as Record<string, unknown>)[part]
            : undefined;
      if (target === undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['supports', index, 'path'],
          message: 'Support must identify a proposed field or item',
        });
      if (!support.citations.length && !support.decisions.length)
        ctx.addIssue({
          code: 'custom',
          path: ['supports', index],
          message: 'Each support needs an exact citation or recorded-decision reference',
        });
      for (const field of ['citations', 'decisions'] as const) {
        const references = support[field],
          limit = field === 'citations' ? value.citations.length : value.decisionReferences.length;
        if (
          new Set(references).size !== references.length ||
          references.some((item) => item >= limit)
        )
          ctx.addIssue({
            code: 'custom',
            path: ['supports', index, field],
            message: 'Support references must be unique and in range',
          });
      }
    }
    const required: Array<[string, unknown]> = [
      ...Object.entries(value.agreement).map(
        ([field, entry]) => [`/agreement/${field}`, entry] as [string, unknown],
      ),
      ...(value.verification
        ? Object.entries(value.verification).map(
            ([field, entry]) => [`/verification/${field}`, entry] as [string, unknown],
          )
        : []),
      ...(value.scenarios !== undefined
        ? [['/scenarios', value.scenarios] as [string, unknown]]
        : []),
    ];
    for (const [path, field] of required)
      if (
        !paths.has(path) &&
        !(
          Array.isArray(field) &&
          field.length > 0 &&
          field.every((_item, index) => paths.has(`${path}/${index}`))
        )
      )
        ctx.addIssue({
          code: 'custom',
          path: ['supports'],
          message: `Proposed field needs source coverage: ${path}`,
        });
    for (const field of ['citations', 'decisionReferences'] as const) {
      const keys = value[field].map((entry) => JSON.stringify(entry));
      if (new Set(keys).size !== keys.length)
        ctx.addIssue({ code: 'custom', path: [field], message: 'References must be distinct' });
    }
  });
export type RequirementProposal = z.infer<typeof requirementProposalSchema>;
export type RequirementCitation = z.infer<typeof requirementCitationSchema>;
export type RequirementCitationState = {
  citationIndex: number;
  citation: RequirementCitation;
  state: 'current' | 'changed' | 'unavailable';
  issue: string | null;
};
export type RequirementDecisionState = {
  referenceIndex: number;
  reference: RequirementProposal['decisionReferences'][number];
  state: 'current' | 'changed' | 'unavailable';
  issue: string | null;
};
export const requirementProposalSourceSchema = z.strictObject({
  operation: investigationSelectionSchema.shape.id,
});
export const requirementProposalOriginSchema = z.strictObject({
  kind: z.literal('native'),
  operation: investigationSelectionSchema.shape.id,
  requestDigest: digest,
  outputDigest: digest,
  continuationDigest: digest,
  messageId: z.string().min(1).max(128),
});
export const requirementAdoptionPreviewSchema = z.strictObject({
  source: requirementProposalSourceSchema,
});
export const requirementAdoptionSaveSchema = requirementAdoptionPreviewSchema.extend({
  submission: taskRevisionIdSchema,
  expectedProposalDigest: digest,
  expectedPreviewDigest: digest,
});
export const requirementProposalAdoptionSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-requirement-adoption'),
  taskId: id,
  submission: taskRevisionIdSchema,
  requestDigest: digest,
  source: requirementProposalSourceSchema,
  origin: requirementProposalOriginSchema,
  proposal: requirementProposalSchema,
  rawReply: z
    .string()
    .min(1)
    .max(256 * 1024),
  proposalDigest: digest,
  previewDigest: digest,
  adopted: requirementAdoptedSchema,
});
export type RequirementProposalAdoption = z.infer<typeof requirementProposalAdoptionSchema>;
export const requirementAdoptionReferenceSchema = workItemAdoptionReferenceSchema;
export type RequirementAdoptionReference = z.infer<typeof requirementAdoptionReferenceSchema>;
export const requirementAdoptionRevisionSchema = z.strictObject({
  version: z.literal(3),
  taskId: id,
  revision: taskRevisionIdSchema,
  reason: text,
  previousContractDigest: digest,
  nextContractDigest: digest,
  nextDigest: digest,
  previous: z.unknown(),
  requirementAdoption: z.strictObject({ digest, payload: requirementProposalAdoptionSchema }),
});

/** Native goal execution is a new explicit consent, never a default added to an
 * old bounded-cycle request. Omission leaves native host budget configuration intact. */
export const deliveryNativeGoalExecutionSchema = z.strictObject({
  kind: z.literal('native-goal'),
  tokenBudget: z.number().int().positive().safe().optional(),
});
export const deliveryAuthorizationPreviewInputSchema = z.strictObject({
  deliveryId: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  expectedConfigDigest: digest,
  expectedContractDigest: digest,
  intent: z.literal('local-delivery'),
  locale: z.enum(['en', 'zh-CN']),
  execution: deliveryNativeGoalExecutionSchema.optional(),
});
export const deliveryAuthorizationSaveInputSchema = deliveryAuthorizationPreviewInputSchema.extend({
  submission: taskRevisionIdSchema,
  expectedPreviewDigest: digest,
});
export const deliveryAuthorizationSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-delivery-authorization'),
  taskId: id,
  input: deliveryAuthorizationSaveInputSchema,
  requestDigest: digest,
});
export type DeliveryAuthorization = z.infer<typeof deliveryAuthorizationSchema>;
export const deliveryAuthorizationRevisionSchema = z.strictObject({
  version: z.literal(4),
  taskId: id,
  revision: taskRevisionIdSchema,
  reason: text,
  previousContractDigest: digest,
  nextContractDigest: digest,
  nextDigest: digest,
  previous: z.unknown(),
  deliveryAuthorization: z.strictObject({ digest, payload: deliveryAuthorizationSchema }),
});
export const reviewPlanInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  expectedContractDigest: digest,
  reason: text,
  plan: verificationPlanSchema,
});
export const reviewPlanSaveSchema = reviewPlanInputSchema.extend({ expectedPreviewDigest: digest });
export const reviewPlanRecordedSaveSchema = reviewPlanSaveSchema.extend({
  requestId: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  submission: taskRevisionIdSchema,
});
export type ReviewPlanSaveRequest = z.infer<typeof reviewPlanRecordedSaveSchema>;
export const reviewPlanSavePayloadSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-completion-plan-save'),
  taskId: id,
  requestDigest: digest,
  input: reviewPlanRecordedSaveSchema,
});
export type ReviewPlanSavePayload = z.infer<typeof reviewPlanSavePayloadSchema>;
export const reviewPlanSaveRevisionSchema = z.strictObject({
  version: z.literal(6),
  taskId: id,
  revision: taskRevisionIdSchema,
  reason: text,
  previousContractDigest: digest,
  nextContractDigest: digest,
  nextDigest: digest,
  previous: z.unknown(),
  completionPlanSave: z.strictObject({ digest, payload: reviewPlanSavePayloadSchema }),
});
const reviewPlanSaveRecordFields = {
  version: z.literal(1),
  taskId: id,
  input: reviewPlanRecordedSaveSchema,
  requestDigest: digest,
  recordedAt: z.string().datetime(),
  executed: z.literal(false),
};
export const reviewPlanSaveRecordSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...reviewPlanSaveRecordFields, state: z.literal('pending') }),
  z.strictObject({
    ...reviewPlanSaveRecordFields,
    state: z.literal('saved'),
    revision: taskRevisionIdSchema,
  }),
  z.strictObject({
    ...reviewPlanSaveRecordFields,
    state: z.literal('rejected'),
    issue: z.string().min(1).max(4096),
  }),
]);
export type ReviewPlanSaveRecord = z.infer<typeof reviewPlanSaveRecordSchema>;
export const reviewScenarioInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  expectedContractDigest: digest,
  reason: text,
  scenarios: z.array(scenarioSchema).max(128),
});
export const reviewScenarioSaveSchema = reviewScenarioInputSchema.extend({
  expectedPreviewDigest: digest,
});
export const reviewWorkItemsInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  expectedContractDigest: digest,
  reason: text,
  workItems: z.array(workItemSchema).max(64),
});
export const reviewWorkItemsSaveSchema = reviewWorkItemsInputSchema.extend({
  expectedPreviewDigest: digest,
});
export const taskSchema = z.union([
  taskAgreementSchema.extend(verificationPlanSchema.shape),
  taskAgreementSchema.extend({
    defaultClaim: z.never().optional(),
    claims: z.never().optional(),
    obligations: z.never().optional(),
  }),
]);
export const reviewTaskInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  expectedContractDigest: digest.nullable(),
  reason: text.optional(),
  confirmIntake: z.boolean().optional(),
  // A structured new requirement may retain the raw text entered before switching forms.
  originalRequest: text.optional(),
  edit: taskAgreementSchema
    .pick({
      id: true,
      title: true,
      outcome: true,
      mode: true,
      scope: true,
      invariants: true,
      authority: true,
      nonGoals: true,
    })
    .extend({
      sources: z.array(id).min(1).max(MAX_SOURCES),
      // Omission by older callers preserves saved references on revision.
      context: taskAgreementSchema.shape.context.removeDefault().optional(),
    }),
});
export const reviewTaskIntakeInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  expectedContractDigest: z.null(),
  intake: z.strictObject({
    id,
    text,
    sources: z.array(id).min(1).max(MAX_SOURCES),
    locale: z.enum(['en', 'zh-CN']),
  }),
});
const responsibilityLabel = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/u);
// Declared task coordination only: no identity, membership, permission or approval.
export const taskResponsibilitySchema = z.strictObject({
  owner: responsibilityLabel.optional(),
  reviewer: responsibilityLabel.optional(),
  recipient: responsibilityLabel.optional(),
});
const workItemProgressState = z.enum(['queued', 'active', 'blocked', 'handoff']);
const workItemHead = z.strictObject({
  id: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]+$/),
  digest,
});
export const workItemProgressInputSchema = z.strictObject({
  id: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]+$/),
  expectedHead: workItemHead.nullable(),
  expectedBasisDigest: digest,
  state: workItemProgressState,
  actor: responsibilityLabel,
  summary: text.max(4096),
  next: text.max(4096),
  blockers: z.array(text.max(2048)).max(64),
  responsibility: taskResponsibilitySchema.optional(),
});
const legacyWorkItemProgressBasisSchema = z.strictObject({
  taskId: id,
  item: workItemSchema,
  declarationDigest: digest,
  configDigest: digest,
  contractDigest: digest,
  taskDigest: digest.nullable(),
  sources: z
    .array(z.strictObject({ id, digest: digest.nullable(), issue: text.nullable() }))
    .max(MAX_SOURCES),
  dependencies: z
    .array(
      z.strictObject({
        id,
        declarationDigest: digest,
        head: workItemHead.nullable(),
        state: workItemProgressState.nullable(),
        applicability: z.enum(['current', 'stale', 'unknown']),
        ready: z.boolean(),
        issues: z.array(text).max(256),
      }),
    )
    .max(64),
  issues: z.array(text).max(256),
});
// No default marker: parsing a historical basis must preserve its exact
// comparison semantics. Full task digests remain audit fields in version 2.
export const workItemProgressBasisSchema = z.union([
  legacyWorkItemProgressBasisSchema,
  legacyWorkItemProgressBasisSchema.extend({
    bindingVersion: z.literal(2),
    sharedTaskDigest: digest.nullable(),
  }),
]);
export const workItemProgressRecordSchema = z.strictObject({
  version: z.literal(1),
  id: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]+$/),
  taskId: id,
  workItem: id,
  sequence: z.number().int().min(1).max(128),
  createdAt: z.string().datetime(),
  trust: z.literal('local-progress-not-attested'),
  previousDigest: digest.nullable(),
  input: workItemProgressInputSchema,
  basis: workItemProgressBasisSchema,
});
export type WorkItemProgressInput = z.infer<typeof workItemProgressInputSchema>;
export type WorkItemProgressBasis = z.infer<typeof workItemProgressBasisSchema>;
export type WorkItemProgressRecord = z.infer<typeof workItemProgressRecordSchema>;
export type WorkItemProgressNote = Pick<
  WorkItemProgressInput,
  'actor' | 'summary' | 'next' | 'blockers' | 'responsibility'
>;
export interface WorkItemReadiness {
  state: 'available' | 'waiting' | 'unknown';
  reasons: string[];
  blockedDependencies: string[];
}
export interface SelectedWorkItemContext {
  selection: WorkItemSelection;
  item: WorkItem;
  sourceIds: string[];
  contextSourceIds: string[];
  basis: WorkItemProgressBasis;
  basisDigest: string;
  progress: {
    head: { id: string; digest: string } | null;
    state: WorkItemProgressInput['state'] | null;
    applicability: 'current' | 'stale' | 'unknown';
    note: WorkItemProgressNote | null;
    recordPath: string | null;
  };
  dependencyHandoffs: {
    item: { id: string; title: string };
    head: { id: string; digest: string } | null;
    applicability: 'current' | 'stale' | 'unknown';
    state: WorkItemProgressInput['state'] | null;
    note: WorkItemProgressNote | null;
    recordPath: string | null;
    contentTruncated: boolean;
  }[];
  readiness: WorkItemReadiness;
}
export const checkpointInputSchema = z.strictObject({
  focus: focusSchema,
  state: z.enum(['active', 'blocked', 'handoff']),
  summary: text,
  next: text,
  blockers: z.array(text).default([]),
  // Omission preserves the latest readable assignment; {} explicitly clears it.
  responsibility: taskResponsibilitySchema.optional(),
});
export const reviewProgressSaveSchema = z.strictObject({
  expectedSequence: z.number().int().min(0).max(99999999),
  expectedPreviousDigest: digest.nullable(),
  expectedBindingDigest: digest,
  note: checkpointInputSchema,
});
export type ReviewProgressSave = z.infer<typeof reviewProgressSaveSchema>;
export const checkpointSchema = z.strictObject({
  version: z.literal(2),
  sequence: z.number().int().positive(),
  createdAt: z.string().datetime(),
  taskId: id,
  definitionDigest: digest,
  taskDigest: digest,
  sources: z.array(z.strictObject({ id, digest })).max(MAX_SOURCES),
  note: checkpointInputSchema.extend({ loop: legacyLoopStateSchema.optional() }),
});
// Queue labels describe saved handoffs or record readability, never live progress.
export const taskQueueStateSchema = z.enum([
  'active',
  'blocked',
  'handoff',
  'unknown',
  'attention',
]);
export type TaskQueueState = z.infer<typeof taskQueueStateSchema>;
// A read-only navigation hint. These records cannot replace a current contract,
// establish archive/artifact integrity, or restore execution authority.
export interface TaskHistoryRecovery {
  state: 'missing-contract' | 'unverified-history';
  records: {
    kind:
      | 'observation'
      | 'native-work'
      | 'investigation'
      | 'feedback'
      | 'delivery'
      | 'inquiry'
      | 'repair';
    path: string;
    sha256: string;
  }[];
  issues: { path: string; error: string }[];
  truncated: boolean;
}
export interface TaskSummary {
  id: string;
  title: string | null;
  mode: TaskContract['mode'] | null;
  checkpoint: {
    sequence: number;
    createdAt: string;
    focus: z.infer<typeof focusSchema>;
    state: z.infer<typeof checkpointInputSchema>['state'];
    summary: string;
    next: string;
    blockers: string[];
    shortened: boolean;
    blockersOmitted: number;
    responsibility?: z.infer<typeof taskResponsibilitySchema>;
  } | null;
  issues: { path: string; error: string }[];
  recovery?: TaskHistoryRecovery;
}
// An explicit link to a local check request, not a remote operation or idempotency key.
export const operationReferenceSchema = z.strictObject({
  kind: z.literal('check'),
  id: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  requestDigest: digest,
});
export const evidenceInputSchema = z.strictObject({
  // Optional navigation recorded with the observed target, not a live endpoint
  // check or a deployment binding. Absence preserves existing record identities.
  experience: z
    .strictObject({
      title: text.max(160),
      url: z
        .string()
        .min(1)
        .max(4096)
        .regex(/^[Hh][Tt][Tt][Pp][Ss]?:\/\//, 'Use HTTP(S)')
        .regex(
          /^[^\s\u0000-\u001f\u007f\\]+(?![\s\S])/,
          'Whitespace and backslashes are not allowed',
        )
        .refine((value) => {
          try {
            const url = new URL(value);
            return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
          } catch {
            return false;
          }
        }, 'Use a plain HTTP(S) URL without credentials, whitespace or backslashes'),
    })
    .optional(),
  assessment: z
    .strictObject({
      scope: z.enum([
        'source-method',
        'component',
        'integration',
        'browser',
        'native-host',
        'other',
        'unknown',
      ]),
      intents: z
        .array(
          z.enum([
            'characterization',
            'compatibility',
            'defensive',
            'acceptance',
            'diagnostic',
            'unknown',
          ]),
        )
        .min(1)
        .max(6)
        .refine((values) => new Set(values).size === values.length, 'Duplicate assessment intents')
        .refine(
          (values) => !values.includes('unknown') || values.length === 1,
          'Unknown intent cannot be combined with known intents',
        ),
      substitutes: z.array(text).max(32),
      unobserved: z.array(text).max(32),
    })
    .optional(),
  operation: operationReferenceSchema.optional(),
  scenario: id.optional(),
  obligations: z.array(id).min(1).max(128),
  observedAt: z.string().datetime(),
  observer: text,
  method: z.enum(['manual', 'tool']),
  target: observedTargetSchema,
  outcome: z.enum(['pass', 'fail', 'inconclusive']),
  summary: text,
  artifacts: z
    .array(fileRefSchema.extend({ description: text, expectedSha256: digest.optional() }))
    .min(1)
    .max(8),
  limitations: z.array(text).max(128).default([]),
});
export const reviewAttachmentInputSchema = z.strictObject({
  recordId: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  expectedBindingDigest: digest,
  observation: evidenceInputSchema,
});
export const reviewAttachmentSaveSchema = reviewAttachmentInputSchema.extend({
  expectedPreviewDigest: digest,
});
export const evidenceSchema = z.strictObject({
  version: z.literal(2),
  id: z.string().uuid(),
  taskId: id,
  createdAt: z.string().datetime(),
  trust: z.literal('local-attachment-not-attested'),
  capturedInputs: z.strictObject({
    definitionDigest: digest,
    taskDigest: digest,
    sources: z.array(z.strictObject({ id, digest })).max(MAX_SOURCES),
  }),
  observation: evidenceInputSchema.omit({ artifacts: true }),
  artifacts: z
    .array(
      z.strictObject({
        path: z.string().regex(/^artifacts\/[0-7]\.[a-zA-Z0-9]{1,12}$/),
        original: fileRefSchema,
        description: text,
        bytes: z
          .number()
          .int()
          .min(1)
          .max(8 * 1024 * 1024),
        sha256: digest,
        expectedSha256: digest.optional(),
      }),
    )
    .min(1)
    .max(8),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export type EvidenceInput = z.infer<typeof evidenceInputSchema>;
// Derived inspection details, never persisted as a new observation or verdict.
export type EvidenceBindingChange =
  | { kind: 'definition'; captured: string; current: string }
  | { kind: 'task'; captured: string; current: string }
  | { kind: 'source'; source: string; captured: string | null; current: string | null }
  | { kind: 'source-order'; captured: string[]; current: string[] };
// A bounded navigation projection. Reading metadata never checks archived bytes,
// current local applicability or a remote target.
export interface EvidenceIndex {
  records: {
    id: string;
    path: string;
    // Identity of the exact metadata bytes read, not an artifact integrity verdict.
    recordSha256: string;
    observation: Evidence['observation'];
  }[];
  issues: { path: string; error: string }[];
  truncated: boolean;
  integrity: 'not-checked';
  localBinding: 'not-checked';
  remoteState: 'not-checked';
  instruction: string;
}
// Navigation by recorded scenario identity, never execution coverage or verdicts.
// Literal metadata comparison only; neither target attestation nor applicability.
export interface ScenarioTargetComparison {
  observationId: string;
  state: 'same-recorded-values' | 'different-recorded-values' | 'incomplete';
  fields: {
    field: 'identity' | 'revision' | 'environment' | 'dataIdentity';
    declared: string | null;
    observed: string | null;
    state: 'same' | 'different' | 'missing-declaration' | 'missing-observation';
  }[];
}
export interface ScenarioObservationReview {
  task: { id: string; title: string };
  groups: {
    scenario: z.infer<typeof scenarioSchema>;
    linked: string[];
    targetComparisons: ScenarioTargetComparison[];
    candidates: string[];
  }[];
  unassigned: string[];
  formerScenarios: string[];
  index: EvidenceIndex;
  executed: false;
  applicability: 'not-checked';
}
export const feedbackReferenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('receipt'), path: relativePath, sha256: digest.optional() }),
  z.strictObject({
    kind: z.literal('observation'),
    id: z.string().uuid(),
    sha256: digest.optional(),
  }),
]);
export const workingChangeSelectionSchema = z
  .strictObject({
    operation: z
      .string()
      .uuid()
      .regex(/^[a-f0-9-]{36}$/),
    snapshot: digest.optional(),
    path: relativePath.optional(),
  })
  .refine(
    (value) => value.path === undefined || value.snapshot !== undefined,
    'Opening a file requires its observed snapshot',
  );
export interface WorkingChangeEntry {
  path: string;
  kind: 'added' | 'deleted' | 'modified' | 'unavailable';
  beforeObject: string | null;
  currentDigest: string | null;
  beforeMode: string | null;
  currentMode: string | null;
  beforeBytes: number | null;
  currentBytes: number;
  issue: string | null;
}

export const codeReviewSelectionSchema = z.strictObject({
  operation: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]+$/),
  outputDigest: digest,
  itemId: text.max(128),
  changeIndex: z.number().int().min(0).max(63),
});
export const codeReviewOriginSchema = z.strictObject({
  selection: codeReviewSelectionSchema,
  path: text.max(4096),
  movePath: text.max(4096).nullable(),
  kind: z.enum(['add', 'delete', 'update']),
  status: z.enum(['inProgress', 'completed', 'failed', 'declined']),
  excerpt: z.string().max(8192),
  truncated: z.boolean(),
});
export const codeReviewSaveSchema = z.strictObject({
  id,
  selection: codeReviewSelectionSchema,
  observedTaskDigest: digest,
  reportedAt: z.string().datetime(),
  reporter: text.max(256),
  actual: text.max(8192),
  expected: text.max(8192),
});
export const resultFeedbackContextSchema = z.strictObject({
  origin: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('observation'), id: z.string().uuid(), sha256: digest }),
    z.strictObject({ kind: z.literal('scenario'), id, taskDigest: digest }),
    z.strictObject({
      kind: z.literal('candidate'),
      id: z.string().uuid(),
      digest,
      component: id,
      components: z.array(id).min(1).max(16).optional(),
      observation: z.strictObject({ id: z.string().uuid(), digest }).optional(),
    }),
    z.strictObject({
      kind: z.literal('code-review'),
      selection: codeReviewSelectionSchema,
      taskDigest: digest,
    }),
  ]),
  work: z.strictObject({ id: z.string().uuid(), digest }).optional(),
});
export const feedbackInputSchema = z.strictObject({
  id,
  title: text,
  scenario: id.optional(),
  reportedAt: z.string().datetime(),
  reporter: text,
  target: observedTargetSchema,
  observedTaskDigest: digest.nullable().default(null),
  expected: text,
  actual: text,
  steps: z.array(text).min(1).max(128),
  codeReview: codeReviewOriginSchema.optional(),
  resultContext: resultFeedbackContextSchema.optional(),
  teamSource: z.lazy(() => teamFeedbackSourceSchema).optional(),
  references: z.array(feedbackReferenceSchema).max(8).default([]),
});
export const feedbackStateSchema = z.enum([
  'open',
  'investigating',
  'awaiting-verification',
  'resolved',
  'dismissed',
]);
export const feedbackUpdateInputSchema = z.strictObject({
  expectedSequence: z.number().int().min(1).max(256),
  state: feedbackStateSchema,
  actor: text,
  summary: text,
  next: text.nullable().default(null),
  references: z.array(feedbackReferenceSchema).max(8).default([]),
});
export const feedbackEventSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  id,
  sequence: z.number().int().min(1).max(256),
  createdAt: z.string().datetime(),
  trust: z.literal('local-feedback-not-attested'),
  previousDigest: digest.nullable(),
  capturedInputs: z.strictObject({
    definitionDigest: digest,
    taskDigest: digest,
    sources: z.array(z.strictObject({ id, digest })).max(MAX_SOURCES),
  }),
  event: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('report'), report: feedbackInputSchema }),
    z.strictObject({ kind: z.literal('update'), update: feedbackUpdateInputSchema }),
  ]),
  links: z.array(z.strictObject({ reference: feedbackReferenceSchema, sha256: digest })).max(8),
});
/** Pins the latest event bytes the caller actually inspected. */
export const feedbackSelectionSchema = z.strictObject({
  sequence: z.number().int().min(1).max(256),
  digest,
});
/** One user-described issue, attached to the exact result they inspected. */
export const resultFeedbackInputSchema = resultFeedbackContextSchema.extend({
  id,
  reportedAt: z.string().datetime(),
  locale: z.enum(['en', 'zh-CN']).default('zh-CN'),
  actual: text.max(8192),
  expected: text.max(8192).optional(),
});
export type ResultFeedbackInput = z.infer<typeof resultFeedbackInputSchema>;
export type FeedbackSelection = z.infer<typeof feedbackSelectionSchema>;
export type FeedbackReport = z.infer<typeof feedbackInputSchema>;
export type FeedbackReference = z.infer<typeof feedbackReferenceSchema>;
export const feedbackReferenceKey = (reference: FeedbackReference) =>
  reference.kind === 'receipt' ? `receipt:${reference.path}` : `observation:${reference.id}`;
export type FeedbackEvent = z.infer<typeof feedbackEventSchema>;
export interface FeedbackIndex {
  records: {
    id: string;
    path: string;
    sequence: number;
    selection: FeedbackSelection;
    report: FeedbackReport;
    recordedState: z.infer<typeof feedbackStateSchema>;
    latest: FeedbackEvent;
  }[];
  issues: { path: string; error: string }[];
  truncated: boolean;
  integrity: 'not-checked';
  instruction: string;
}

// A local person's scoped review is separate from machine verdicts, feedback
// workflow state and release authority. Records never mutate their evidence.
const scenarioReviewUuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
export const scenarioReviewObservationSchema = z.strictObject({
  id: scenarioReviewUuid,
  sha256: digest,
});
export const scenarioReviewReceiptSchema = z.strictObject({
  path: z.string().regex(/^\.clinx\/runs\/[a-f0-9-]{36}\/receipt\.json$/),
  claim: id,
  sha256: digest,
});
const scenarioReviewHeadSchema = z.strictObject({ id: scenarioReviewUuid, digest });
export const scenarioReviewInputSchema = z.strictObject({
  id: scenarioReviewUuid,
  scenario: id,
  expectedBasisDigest: digest,
  expectedHead: scenarioReviewHeadSchema.nullable(),
  decision: z.enum(['accepted', 'needs-work', 'inconclusive']),
  actor: text.max(256),
  reason: text,
  observations: z.array(scenarioReviewObservationSchema).max(64),
  acknowledgedFailures: z.array(scenarioReviewObservationSchema).max(64),
  receipt: scenarioReviewReceiptSchema.optional(),
});
export const scenarioReviewSnapshotSchema = z.strictObject({
  taskId: id,
  scenario: scenarioSchema,
  inputs: z.strictObject({
    configDigest: digest,
    contractDigest: digest,
    taskDigest: digest.nullable(),
    definitionDigest: digest.nullable(),
    sources: z.array(z.strictObject({ id, digest })).max(MAX_SOURCES).nullable(),
  }),
  inventory: z.strictObject({
    evidenceDigest: digest,
    feedbackDigest: digest,
    evidenceComplete: z.boolean(),
    feedbackComplete: z.boolean(),
  }),
  observations: z
    .array(
      z.strictObject({
        id: scenarioReviewUuid,
        sha256: digest,
        outcome: z.enum(['pass', 'fail', 'inconclusive']),
        integrity: z.enum(['intact', 'invalid', 'not-checked']),
        localBinding: z.enum(['matches', 'changed', 'unknown']),
        targetMatches: z.boolean(),
        issues: z.array(text).max(128),
      }),
    )
    .max(64),
  feedback: z
    .array(
      z.strictObject({
        id,
        sequence: z.number().int().min(1).max(256),
        sha256: digest.nullable(),
        state: feedbackStateSchema,
        issues: z.array(text).max(128),
      }),
    )
    .max(64),
  receipt: z
    .strictObject({
      selection: scenarioReviewReceiptSchema,
      integrity: z.enum(['matches', 'invalid']),
      decision: z.enum(['supported', 'failed', 'unresolved']).nullable(),
      applicability: z.enum(['current', 'stale', 'unknown']).nullable(),
      issues: z.array(text).max(128),
    })
    .nullable(),
  issues: z.array(text).max(512),
  acceptedBlockers: z.array(text).max(512),
});
export const scenarioReviewRecordSchema = z.strictObject({
  version: z.literal(1),
  id: scenarioReviewUuid,
  taskId: id,
  scenario: id,
  sequence: z.number().int().min(1).max(256),
  createdAt: z.string().datetime(),
  trust: z.literal('local-review-not-attested'),
  previousDigest: digest.nullable(),
  input: scenarioReviewInputSchema,
  snapshot: scenarioReviewSnapshotSchema,
});
export type ScenarioReviewInput = z.infer<typeof scenarioReviewInputSchema>;
export type ScenarioReviewSnapshot = z.infer<typeof scenarioReviewSnapshotSchema>;
export type ScenarioReviewRecord = z.infer<typeof scenarioReviewRecordSchema>;

// Local, opt-in product-usage observations. These records intentionally contain
// only a bounded taxonomy and numeric timings. Callers must provide a digest when
// they want to associate an event with a task; raw task names, paths, prompts,
// host/session IDs and user identities are not accepted by this schema.
export const metricPhaseSchema = z.enum(['understand', 'operate', 'recover', 'review']);
export const metricSurfaceSchema = z.enum([
  'workbench',
  'task',
  'ai',
  'verification',
  'evidence',
  'feedback',
  'delivery',
  'cli',
  'other',
]);
export const metricOutcomeSchema = z.enum([
  'started',
  'completed',
  'failed',
  'cancelled',
  'unknown',
]);
const metricAction = z.enum([
  'view-opened',
  'detail-opened',
  'selection-changed',
  'context-copied',
  'request-submitted',
  'response-received',
  'retry-requested',
  'draft-restored',
  'review-submitted',
]);
export const metricEventInputSchema = z.strictObject({
  phase: metricPhaseSchema,
  surface: metricSurfaceSchema,
  action: metricAction,
  outcome: metricOutcomeSchema,
  durationMs: z.number().int().min(0).max(86_400_000).optional(),
  count: z.number().int().min(1).max(100_000).optional(),
  // A digest is deliberately opaque. It can group a task or a local UI session
  // without persisting the identifier that produced it.
  scopeDigest: digest.optional(),
  origin: z.enum(['ui', 'cli', 'derived']),
});
export type MetricEventInput = z.input<typeof metricEventInputSchema>;
export const metricEventSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().uuid(),
  recordedAt: z.string().datetime(),
  trust: z.literal('local-usage-observation-not-attested'),
  event: metricEventInputSchema,
});
export type MetricEvent = z.infer<typeof metricEventSchema>;
/** An optional private observation ledger consumes selected original archives.
 * Source identities are opaque digests; raw content is never a ledger field. */
export const activityConfigurationSchema = z.strictObject({
  enabled: z.boolean(),
  retentionDays: z.number().int().min(1).max(365).default(30),
  purge: z.boolean().default(false),
});
export const activityCaptureSchema = z.strictObject({
  taskId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/),
  kind: z.enum(['resource-decision', 'resource-review', 'native-skill-read']),
  recordId: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
});
export const activityFactSchema = z.strictObject({
  version: z.literal(1),
  taskDigest: digest,
  resourceDigest: digest,
  resourceKey: digest,
  revision: z.number().int().positive().safe(),
  snapshotDigest: digest,
  occurredAt: z.string().datetime().nullable(),
  sourceRecordedAt: z.string().datetime(),
  fact: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('resource-decision'),
      decision: z.enum(['adopted', 'rejected', 'removed']),
    }),
    z.strictObject({
      kind: z.literal('resource-review'),
      reportedUse: z.enum(['used', 'not-used', 'unknown']),
      assessment: z.enum(['helpful', 'needs-improvement', 'unknown']),
      evidenceRetained: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal('native-skill-read'),
      completedReadItems: z.number().int().min(0).max(256),
      coverage: z.enum(['matching-events-only', 'partial']),
    }),
  ]),
});
export type ActivityFact = z.infer<typeof activityFactSchema>;
export interface ActivityResourceSummary {
  resourceKey: string;
  resourceDigest: string;
  revision: number;
  adopted: number;
  rejected: number;
  removed: number;
  reviews: number;
  reportedUsed: number;
  reportedNotUsed: number;
  reportedUnknown: number;
  reportedHelpful: number;
  reportedNeedsImprovement: number;
  reviewsWithEvidenceReference: number;
  nativeReadObservations: number;
  completedReadItems: number | null;
  partialNativeObservations: number;
}
export interface ActivityReport {
  state: 'disabled' | 'enabled' | 'unavailable';
  retentionDays: number | null;
  selectedArchives: number | null;
  retainedFacts: number | null;
  expiredOrPurgedFacts: number | null;
  issues: number;
  truncated: boolean;
  coverage: 'selected-archives-only' | 'unknown';
  resources: ActivityResourceSummary[];
  causalImpact: 'not-established';
}
export interface MetricEventIndex {
  records: MetricEvent[];
  issues: number;
  truncated: boolean;
  inspected: number;
}
export type MetricPhase = z.infer<typeof metricPhaseSchema>;
export type MetricOutcome = z.infer<typeof metricOutcomeSchema>;
export interface MetricPhaseSummary {
  events: number;
  units: number;
  // Sum of explicitly reported intervals, not deduplicated human active time.
  recordedDurationSumMs: number | null;
  durationObservations: number;
  started: number;
  completed: number;
  failed: number;
  cancelled: number;
  unknown: number;
  measurement: 'observed' | 'not-observed';
}
export interface MetricOutcomeSummary {
  receipts: {
    runs: number;
    checks: number;
    pass: number;
    fail: number;
    inconclusive: number;
    // Union of recorded run intervals, excluding gaps and overlapping time.
    recordedBusyMs: number | null;
    durationObservations: number;
    issues: number;
    truncated: boolean;
    measurement: 'observed' | 'not-observed';
  };
  evidence: {
    records: number;
    pass: number;
    fail: number;
    inconclusive: number;
    issues: number;
    truncated: boolean;
    measurement: 'observed' | 'not-observed';
  };
  feedback: {
    reports: number;
    open: number;
    investigating: number;
    awaitingVerification: number;
    resolved: number;
    dismissed: number;
    issues: number;
    truncated: boolean;
    measurement: 'observed' | 'not-observed';
  };
}
export interface MetricNativeGoalSummary {
  source: 'historical-native-goal-observations';
  deliveries: number;
  observedGoals: number;
  unobservedDeliveries: number;
  recordedTokens: number | null;
  recordedTimeSeconds: number | null;
  issues: number;
  truncated: boolean;
  measurement: 'observed' | 'not-observed';
}
export interface MetricReport {
  version: 1;
  generatedAt: string;
  scopeDigest: string | null;
  window: { from: string | null; to: string | null };
  events: {
    total: number;
    issues: number;
    truncated: boolean;
    phases: Record<MetricPhase, MetricPhaseSummary>;
    measurement: 'observed' | 'not-observed';
  };
  outcomes: MetricOutcomeSummary | null;
  nativeGoals: MetricNativeGoalSummary | null;
  activity: ActivityReport;
  applicability: 'not-checked';
  artifactIntegrity: 'not-checked';
  limitations: string[];
}
export const testSummarySchema = z.strictObject({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
// Candidate selection records the caller's intended target, not an attestation
// that a project command actually exercised it.
const candidateUuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
export const experienceCandidateReferenceSchema = z.strictObject({ id: candidateUuid, digest });
export const candidateVerificationSelectionSchema = experienceCandidateReferenceSchema.extend({
  observation: experienceCandidateReferenceSchema.optional(),
});
export type CandidateVerificationSelection = z.infer<typeof candidateVerificationSelectionSchema>;
const receiptCandidateSchema = z.strictObject({
  selection: candidateVerificationSelectionSchema,
  archiveState: z.enum(['unchanged', 'unconfirmed']),
});
export interface ReceiptIndex {
  records: {
    path: string;
    runId: string;
    claim: string;
    startedAt: string;
    finishedAt: string;
    checks: number;
    candidate?: z.infer<typeof receiptCandidateSchema>;
    receiptDigest?: string;
  }[];
  issues: { path: string; error: string }[];
  truncated: boolean;
  inspected: number;
  taskDigest: string;
  applicability: 'not-checked';
}
export interface ReceiptArtifacts {
  path: string;
  runId: string;
  claim: string;
  receiptDigest: string;
  taskDigest: string;
  candidate?: z.infer<typeof receiptCandidateSchema>;
  basis?: {
    operation: string;
    operationDigest: string;
    currentTask: 'matches' | 'changed' | 'unavailable';
  };
  integrity: 'not-checked';
  applicability: 'not-checked';
  checks: (Pick<
    CheckReceipt,
    | 'id'
    | 'execution'
    | 'observation'
    | 'reason'
    | 'exitCode'
    | 'signal'
    | 'outputTruncated'
    | 'artifacts'
  > & {
    /** Navigation hint from the recorded single-report JUnit configuration, not integrity proof. */
    junitReportArtifact?: number;
  })[];
}
export const receiptSchema = z.strictObject({
  version: z.literal(2),
  protocolVersion: z.number().int().positive(),
  clinxVersion: text,
  runId: z.string().uuid(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  trust: z.literal('local-execution-not-attested'),
  definitionDigest: digest,
  definition: verificationDefinitionSchema,
  taskDigest: digest.nullable(),
  claim: text,
  candidate: receiptCandidateSchema.optional(),
  runtime: z.strictObject({ node: text, platform: text, arch: text }),
  sources: z
    .array(
      z.strictObject({
        id,
        before: digest,
        after: digest.nullable(),
        files: z.number().int().nonnegative(),
      }),
    )
    .max(MAX_SOURCES),
  checks: z.array(
    z.strictObject({
      id,
      execution: z.enum(['completed', 'failed-to-run', 'timed-out', 'interrupted', 'unknown']),
      exitCode: z.number().int().nullable(),
      signal: z.string().nullable(),
      durationMs: z.number().nonnegative(),
      candidateCaptureWindow: z
        .strictObject({ startedAt: z.string().datetime(), finishedAt: z.string().datetime() })
        .optional(),
      observation: z.enum(['pass', 'fail', 'inconclusive']),
      reason: z.string(),
      outputTruncated: z.boolean(),
      summary: testSummarySchema.nullable(),
      artifacts: z.array(z.strictObject({ path: relativePath, sha256: digest })),
    }),
  ),
});

// Bounded navigation over one complete archived report, not an acceptance verdict.
export const junitDiagnosticsSchema = z.strictObject({
  summary: testSummarySchema,
  cases: z
    .array(
      z.strictObject({
        id: z.string().max(1024),
        status: z.enum(['fail', 'skip']),
        detail: z.string().max(2000),
        truncated: z.boolean(),
      }),
    )
    .max(40),
  omittedFailed: z.number().int().nonnegative(),
  omittedSkipped: z.number().int().nonnegative(),
});
export type JUnitDiagnostics = z.infer<typeof junitDiagnosticsSchema>;

export const testComparisonSelectionSchema = z.strictObject({
  receipt: z.string().max(128),
  digest,
  check: z.number().int().min(0).max(999999),
  artifact: z.number().int().min(0).max(999999),
  operation: z.string().uuid().optional(),
  operationDigest: digest.optional(),
});
export type TestComparisonSelection = z.infer<typeof testComparisonSelectionSchema>;
export type TestTransition =
  'regressed' | 'improved' | 'skipped' | 'resumed' | 'added' | 'removed' | 'unchanged';
export interface TestComparison {
  left: {
    summary: z.infer<typeof testSummarySchema>;
    runId: string;
    reportDigest: string;
    receiptDigest: string;
    taskDigest: string | null;
    definitionDigest: string;
    exitCode: number | null;
  };
  right: TestComparison['left'];
  checkId: string;
  counts: Record<TestTransition, number>;
  cases: {
    id: string;
    identityDigest: string;
    shortened: boolean;
    before: 'pass' | 'fail' | 'skip' | null;
    after: 'pass' | 'fail' | 'skip' | null;
    transition: TestTransition;
  }[];
  omitted: number;
  differences: {
    task: boolean;
    definition: boolean;
    check: boolean;
    sources: boolean;
    unstableSources: string[];
  };
  applicability: 'not-checked';
}

export interface CompilerDiagnostic {
  file: string | null;
  line: number | null;
  column: number | null;
  code: string;
  message: string;
}
export interface DiagnosticComparison {
  parser: 'typescript-text-v1';
  left: Omit<TestComparison['left'], 'summary'> & {
    total: number;
    observation: CheckReceipt['observation'];
  };
  right: DiagnosticComparison['left'];
  checkId: string;
  counts: { added: number; removed: number; unchanged: number };
  rows: {
    identityDigest: string;
    file: string | null;
    code: string;
    message: string;
    shortened: boolean;
    before: number;
    after: number;
    transition: 'added' | 'removed' | 'increased' | 'decreased' | 'unchanged';
    locations: {
      left: { line: number | null; column: number | null }[];
      right: { line: number | null; column: number | null }[];
      omittedLeft: number;
      omittedRight: number;
    };
  }[];
  omitted: number;
  differences: TestComparison['differences'];
  applicability: 'not-checked';
}

export type WorkspaceConfig = z.infer<typeof configSchema>;
export type Check = z.infer<typeof checkSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type TaskContract = z.infer<typeof taskSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type CheckReceipt = Receipt['checks'][number];
// Detailed cases are transient parser input to assessment, not duplicated in receipts.
export type ParsedTests = z.infer<typeof testSummarySchema> & {
  tests: { id: string; status: 'pass' | 'fail' | 'skip'; fileLevel?: true }[];
};
export type Decision = 'supported' | 'failed' | 'unresolved';
export interface Verdict {
  claim: string;
  decision: Decision;
  applicability: 'current' | 'stale' | 'unknown';
  runtimeEvidence?: {
    state: 'observed-this-run' | 'historical';
    checks: string[];
    // Whether the archived run still matches its local inputs and artifacts.
    // This does not establish the present state of its runtime target.
    inputApplicability: Verdict['applicability'];
    observedDecision: Decision;
  };
  reasons: string[];
  checks: {
    id: string;
    execution: CheckReceipt['execution'] | 'not-recorded';
    observation: CheckReceipt['observation'];
    reason: string;
    candidateTarget?: { relation: 'recorded-match' | 'mismatch' | 'unknown'; reason: string };
    artifacts: string[];
  }[];
  obligations: {
    id: string;
    disposition: 'satisfied' | 'unsatisfied' | 'unresolved';
    reason: string;
  }[];
}

// A presentation of selected local records, not a new acceptance protocol.
export interface FeedbackHandoff {
  version: 1;
  generatedAt: string;
  workspace: string;
  taskId: string;
  feedbackId: string;
  taskFile: string;
  feedbackDirectory: string;
  sequence: number;
  latestEventSha256: string;
  content: 'inline' | 'locator-only';
  markdown: string;
}

export interface SelectedFeedbackContext {
  id: string;
  sequence: number;
  latestEventSha256: string;
  report: FeedbackReport;
  latest: FeedbackEvent;
  recordedState: z.infer<typeof feedbackStateSchema>;
  localBinding: 'matches' | 'changed' | 'unknown';
  reportBasis: string;
  reviewRequired: boolean;
  references: {
    reference: FeedbackReference;
    integrity: 'matches' | 'invalid';
    supportsResolution: boolean;
    reason: string;
    digest: string | null;
  }[];
  issues: string[];
  earlierEventsNotIncluded: number;
}

export interface DeliverySnapshot {
  version: 1;
  generatedAt: string;
  task: TaskContract;
  taskDigest: string | null;
  claim: string | null;
  otherClaims: string[];
  continuity: string;
  changes: string[];
  checkpoint: z.infer<typeof checkpointSchema> | null;
  receipt: {
    path: string | null;
    state: 'not-selected' | 'evaluated' | 'unreadable';
    verdict: Verdict | null;
    issue: string | null;
  };
  obligations: {
    id: string;
    description: string;
    kind: 'checks' | 'external';
    checks: string[];
    external: string | null;
    disposition: 'satisfied' | 'unsatisfied' | 'unresolved' | 'not-assessed';
    reason: string;
  }[];
  evidence: EvidenceIndex;
  feedback: FeedbackIndex;
  next: {
    kind: 'continuity' | 'verification' | 'external' | 'observation' | 'handoff' | 'feedback';
    description: string;
  }[];
  limits: string[];
}

// Local review presentation capabilities and snapshot-derived navigation facts.
export interface ReviewCapabilities {
  hostTurns?: boolean;
  workItems?: boolean;
  taskWrites: boolean;
  checks: boolean;
  attachments: boolean;
  feedback: boolean;
}
export interface ReviewOverview {
  selectedClaim: string | null;
  otherClaims: string[];
  receiptState: DeliverySnapshot['receipt']['state'];
  decision: Decision | null;
  applicability: Verdict['applicability'] | null;
  plan: {
    claims: number;
    conditions: number;
    selected: number;
    satisfied: number;
    unsatisfied: number;
    unresolved: number;
    notAssessed: number;
  };
  scenarios: {
    declared: number;
    unmapped: number;
    targeted: number;
    targetGaps: number;
    surfaces: {
      web: number;
      service: number;
      'dynamic-client': number;
      ios: number;
      android: number;
    };
  };
  observations: { listed: number; failedAssertions: number; issues: number; truncated: boolean };
  feedback: { listed: number; recordedActive: number; issues: number; truncated: boolean };
  changes: string[];
  suggested: 'changes' | 'feedback' | 'plan' | 'selection' | 'assessment';
  capabilities: ReviewCapabilities;
  requirements: RequirementRow[];
}

// Declared relationships plus the selected snapshot's assessment. No evidence
// discovery, cross-claim merging, or assertion-level coverage is implied.
export interface RequirementRow {
  id: string;
  description: string;
  claims: string[];
  checks: string[];
  external: string | null;
  scenarios: { id: string; title: string; surfaces: string[] }[];
  selected: boolean;
  disposition: DeliverySnapshot['obligations'][number]['disposition'];
  reason: string;
  historicalRuntime?: true;
}

export function unique(values: string[], label: string): void {
  if (new Set(values).size !== values.length) throw new Error(`Duplicate ${label}`);
}
export function validateConfig(value: unknown): WorkspaceConfig {
  const config = configSchema.parse(value);
  validateDefinition(config);
  for (const ref of config.context) {
    if (ref.source && !config.sources.some((s) => s.id === ref.source))
      throw new Error(`Unknown context source: ${ref.source}`);
  }
  return config;
}
export function validateDefinition(config: VerificationDefinition): void {
  unique(
    config.sources.map((s) => s.id),
    'source IDs',
  );
  unique(
    config.checks.map((c) => c.id.toLowerCase()),
    'check IDs (case-insensitive for portable artifact storage)',
  );
  for (const check of config.checks) {
    if (!config.sources.some((s) => s.id === check.source))
      throw new Error(`Unknown source: ${check.source}`);
    if (check.result.format === 'junit') {
      if (check.result.from === 'files' && check.result.paths.length === 0)
        throw new Error(`${check.id}: JUnit paths are required`);
      if (check.result.from === 'stdout' && check.result.paths.length > 0)
        throw new Error(`${check.id}: stdout JUnit cannot have paths`);
      unique(check.result.expectedTests, 'expected test IDs');
    }
  }
}
// Validate the contract itself independently of today's project configuration.
// Historical references may be obsolete; that must not prevent a valid revision.
export function parseTask(value: unknown): TaskContract {
  const task = taskSchema.parse(value);
  if (
    task.intake?.state === 'needs-review' &&
    task.mode !== 'design' &&
    !(task.mode === 'implementation' && task.deliveryAuthorization)
  )
    throw new Error('Review the original request and task scope before changing the work mode');
  if (task.sources) unique(task.sources, 'task source IDs');
  unique(
    task.context.map((ref) => JSON.stringify([ref.source ?? null, ref.path])),
    'task context references',
  );
  unique(
    (task.scenarios ?? []).map((scenario) => scenario.id),
    'scenario IDs',
  );
  for (const scenario of task.scenarios ?? []) {
    unique(scenario.surfaces, `${scenario.id}: scenario surfaces`);
    unique(scenario.obligations, `${scenario.id}: scenario obligation IDs`);
    for (const obligation of scenario.obligations)
      if (!task.obligations?.some((item) => item.id === obligation))
        throw new Error(`${scenario.id}: unknown scenario obligation: ${obligation}`);
  }
  unique(
    (task.workItems ?? []).map((item) => item.id.toLowerCase()),
    'work item IDs (case-insensitive)',
  );
  for (const item of task.workItems ?? []) {
    unique(item.sources, `${item.id}: work item sources`);
    unique(item.dependsOn, `${item.id}: work item dependencies`);
    unique(item.scenarios ?? [], `${item.id}: work item scenarios`);
    for (const source of item.sources)
      if (task.sources && !task.sources.includes(source))
        throw new Error(`${item.id}: source outside task sources: ${source}`);
    for (const dependency of item.dependsOn)
      if (dependency === item.id || !task.workItems?.some((other) => other.id === dependency))
        throw new Error(`${item.id}: unknown or self work item dependency: ${dependency}`);
    for (const scenario of item.scenarios ?? [])
      if (!task.scenarios?.some((other) => other.id === scenario))
        throw new Error(`${item.id}: unknown work item scenario: ${scenario}`);
  }
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (item: WorkItem) => {
    if (visiting.has(item.id)) throw new Error('Work item dependencies contain a cycle');
    if (visited.has(item.id)) return;
    visiting.add(item.id);
    for (const dependency of item.dependsOn)
      visit(task.workItems!.find((other) => other.id === dependency)!);
    visiting.delete(item.id);
    visited.add(item.id);
  };
  for (const item of task.workItems ?? []) visit(item);
  unique(
    (task.teamScopes ?? []).map((scope) => scope.teamId + '/' + scope.requirementId),
    'team requirement bindings',
  );
  const mappedObligations: string[] = [];
  for (const scope of task.teamScopes ?? []) {
    unique(
      scope.acceptance.map((item) => item.id),
      'team acceptance item IDs',
    );
    for (const item of scope.acceptance) {
      if (!task.obligations?.some((obligation) => obligation.id === item.obligationId))
        throw new Error('Team acceptance item refers to an unknown local obligation: ' + item.id);
      mappedObligations.push(item.obligationId);
    }
  }
  unique(mappedObligations, 'team acceptance obligation bindings');
  // Continuity-only agreements do not invent verification claims.
  if (!task.claims) return task;
  unique(task.claims, 'claim IDs');
  unique(
    task.obligations.map((o) => o.id),
    'obligation IDs',
  );
  if (!task.claims.includes(task.defaultClaim))
    throw new Error('defaultClaim must name a declared claim');
  for (const o of task.obligations) {
    unique(o.claims, 'obligation claim IDs');
    if (o.claims.some((c) => !task.claims.includes(c))) throw new Error(`${o.id}: unknown claim`);
    if ('checks' in o) {
      unique(o.checks, 'obligation check IDs');
    }
  }
  for (const claim of task.claims) {
    if (!task.obligations.some((o) => o.claims.includes(claim)))
      throw new Error(`${claim}: claim has no obligations`);
  }
  return task;
}
export function validateTask(value: unknown, config: WorkspaceConfig): TaskContract {
  const task = parseTask(value);
  const sources = task.sources ?? config.sources.map((s) => s.id);
  for (const source of sources) {
    if (!config.sources.some((s) => s.id === source))
      throw new Error(`Unknown task source: ${source}`);
  }
  for (const item of task.workItems ?? [])
    for (const source of item.sources)
      if (!sources.includes(source))
        throw new Error(`${item.id}: source outside task sources: ${source}`);
  for (const ref of task.context) {
    if (ref.source && !sources.includes(ref.source))
      throw new Error(`Context source outside task sources: ${ref.source}`);
  }
  for (const o of task.obligations ?? []) {
    if ('checks' in o && o.checks.some((c) => !config.checks.some((check) => check.id === c)))
      throw new Error(`${o.id}: unknown check`);
    if ('checks' in o) {
      for (const id of o.checks) {
        const check = config.checks.find((c) => c.id === id)!;
        if (!sources.includes(check.source))
          throw new Error(`${id}: check source outside task sources: ${check.source}`);
      }
    }
  }
  return task;
}

export const verificationSelectionSchema = z.strictObject({
  receipt: z.string().regex(/^\.clinx\/runs\/[a-f0-9-]{36}\/receipt\.json$/),
  claim: id,
  digest,
});
export type VerificationSelection = z.infer<typeof verificationSelectionSchema>;

export const workVerificationSelectionSchema = z.strictObject({
  id: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  digest,
});
export type WorkVerificationSelection = z.infer<typeof workVerificationSelectionSchema>;

// Local review operation records retain retry identity, not remote completion truth.
export const reviewExecutionInputSchema = z.strictObject({
  id: z.string().uuid(),
  claim: id,
  expectedDigest: digest,
  allowExternal: z.boolean(),
  scenario: id.optional(),
  verification: verificationSelectionSchema.optional(),
  work: workVerificationSelectionSchema.optional(),
  candidate: candidateVerificationSelectionSchema.optional(),
});
export const reviewExecutionRequestSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  input: reviewExecutionInputSchema,
  runId: z.string().uuid(),
  createdAt: z.string().datetime(),
  taskDigest: digest,
  definition: verificationDefinitionSchema,
  directories: z.array(z.strictObject({ check: id, cwd: text })),
  scenario: scenarioSchema.optional(),
});
export const reviewExecutionResultSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().uuid(),
  taskId: id,
  finishedAt: z.string().datetime(),
  state: z.enum(['finished', 'not-started', 'unknown']),
  error: z.string().max(8192).nullable(),
});

export interface ReviewExecutionIndex {
  records: {
    id: string;
    claim: string;
    scenario: string | null;
    runId: string;
    createdAt: string;
    state: string;
    observation: 'live' | 'recorded';
    work?: WorkVerificationSelection;
  }[];
  issues: { path: string; error: string }[];
  inspected: number;
  truncated: boolean;
  observedAt: string;
  receiptIntegrity: 'not-checked';
  applicability: 'not-checked';
}

export interface SelectedVerificationContext {
  selection: VerificationSelection;
  recorded: ReceiptArtifacts;
  verdict: Verdict;
}

const hostOperationId = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]+$/);
export const workItemProposalSourceSchema = z.union([
  z.strictObject({ operation: hostOperationId }),
  z.strictObject({
    text: z
      .string()
      .min(1)
      .max(256 * 1024),
  }),
]);
export const investigationPrepareSchema = z.union([
  z.strictObject({
    id: hostOperationId,
    source: workItemProposalSourceSchema,
    expectedProposalDigest: digest,
  }),
  z.strictObject({ id: hostOperationId, adoption: workItemAdoptionReferenceSchema }),
  z.strictObject({
    id: hostOperationId,
    requirement: requirementProposalSourceSchema,
    expectedProposalDigest: digest,
  }),
]);
export type InvestigationPrepare = z.infer<typeof investigationPrepareSchema>;
export const investigationInputRecordSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-investigation-input'),
  taskId: id,
  id: hostOperationId,
  createdAt: z.string().datetime(),
  request: investigationPrepareSchema,
  requestDigest: digest,
  proposal: z.union([workItemProposalSchema, requirementProposalSchema]),
  rawReply: z
    .string()
    .min(1)
    .max(256 * 1024),
  origin: z.union([workItemProposalOriginSchema, requirementProposalOriginSchema]),
  proposalDigest: digest,
  // Older captures retain their true/false value; null means not checked here.
  sourceCurrent: z.boolean().nullable(),
  sourceIssue: z.string().max(4096).nullable(),
});
export type InvestigationInputRecord = z.infer<typeof investigationInputRecordSchema>;
export const workItemProposalPreviewSchema = z.strictObject({
  source: workItemProposalSourceSchema,
  workItems: z.array(workItemSchema).max(64),
  reason: text.max(4096),
});
export const workItemProposalSaveSchema = workItemProposalPreviewSchema.extend({
  expectedProposalDigest: digest,
  expectedPreviewDigest: digest,
});
// Omitted purpose/focus stay omitted when old archives are parsed. The prepare
// boundaries normalize only a new, explicit proposal request to contract focus.
function proposalPurposeConstraints(
  value: {
    purpose?: ContinuationPurpose | undefined;
    focus?: string | undefined;
    feedback?: string | undefined;
    feedbackSelection?: FeedbackSelection | undefined;
    scenario?: string | undefined;
    workItem?: unknown;
    verification?: unknown;
    investigation?: InvestigationSelection | undefined;
    investigationPrevious?: InvestigationPrevious | undefined;
    requirementInvestigation?: RequirementInvestigation | undefined;
  },
  ctx: z.RefinementCtx,
) {
  if (value.feedbackSelection !== undefined && value.feedback === undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['feedbackSelection'],
      message: 'Feedback selection requires a feedback ID',
    });
  if (value.purpose !== 'investigate' && value.investigation !== undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['investigation'],
      message: 'Investigation input requires investigate purpose',
    });
  if (value.investigationPrevious !== undefined && value.purpose !== 'investigate')
    ctx.addIssue({
      code: 'custom',
      path: ['investigationPrevious'],
      message: 'Investigation previous report requires investigate purpose',
    });
  if (value.requirementInvestigation !== undefined && value.purpose !== 'requirement')
    ctx.addIssue({
      code: 'custom',
      path: ['requirementInvestigation'],
      message: 'Requirement investigation evidence requires requirement purpose',
    });
  if (!value.purpose) return;
  const requiredFocus = value.purpose === 'investigate' ? 'discover' : 'contract';
  if (value.purpose === 'investigate' && !value.investigation)
    ctx.addIssue({
      code: 'custom',
      path: ['investigation'],
      message: 'Investigate purpose requires an immutable investigation input',
    });
  if (value.focus !== undefined && value.focus !== requiredFocus)
    ctx.addIssue({
      code: 'custom',
      path: ['focus'],
      message:
        value.purpose === 'investigate'
          ? 'Investigations require discover focus'
          : value.purpose === 'requirement'
            ? 'Requirement proposals require contract focus'
            : 'Work-item proposals require contract focus',
    });
  for (const key of [
    'feedback',
    'feedbackSelection',
    'scenario',
    'workItem',
    'verification',
  ] as const)
    if (value[key] !== undefined)
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message:
          value.purpose === 'investigate'
            ? 'Investigations require task-level context without other selections'
            : value.purpose === 'requirement'
              ? 'Requirement proposals require task-level context without other selections'
              : 'Work-item proposals require task-level context without other selections',
      });
}
export const hostContinuationInputSchema = z
  .strictObject({
    id: hostOperationId,
    host: z.enum(['codex', 'claude']),
    session: hostOperationId,
    source: id.optional(),
    expectedDigest: digest,
    launchDigest: digest.optional(),
    focus: focusSchema.optional(),
    purpose: continuationPurposeSchema.optional(),
    investigation: investigationSelectionSchema.optional(),
    investigationPrevious: investigationPreviousSchema.optional(),
    requirementInvestigation: requirementInvestigationSchema.optional(),
    feedback: id.optional(),
    feedbackSelection: feedbackSelectionSchema.optional(),
    scenario: id.optional(),
    workItem: workItemSelectionSchema.optional(),
    verification: verificationSelectionSchema.optional(),
    locale: z.enum(['en', 'zh-CN']).default('en'),
  })
  .superRefine(proposalPurposeConstraints);
export const hostContinuationRequestSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  input: hostContinuationInputSchema,
  createdAt: z.string().datetime(),
  cwd: text,
  continuationDigest: digest,
});
export const hostContinuationResultSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  id: hostOperationId,
  requestDigest: digest,
  finishedAt: z.string().datetime(),
  state: z.enum(['exited', 'not-started', 'unknown']),
  exitCode: z.number().int().min(0).max(255).nullable(),
  signal: z.string().max(64).nullable(),
  error: z.string().max(8192).nullable(),
});
export type HostContinuationInput = z.infer<typeof hostContinuationInputSchema>;

export const hostSessionsInputSchema = z.strictObject({
  host: z.enum(['codex', 'claude']),
  source: id.optional(),
  cursor: z.string().min(1).max(4096).optional(),
});
export const hostSessionCreateInputSchema = z.strictObject({
  id: hostOperationId,
  source: id.optional(),
  expectedDigest: digest,
});
export const hostSessionCreateRequestSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  input: hostSessionCreateInputSchema,
  cwd: text,
  endpoint: text,
  createdAt: z.string().datetime(),
});
export const hostSessionCreateResultSchema = z
  .strictObject({
    version: z.literal(1),
    taskId: id,
    id: hostOperationId,
    requestDigest: digest,
    state: z.enum(['created', 'not-created', 'unknown']),
    dispatch: z.enum(['not-sent', 'attempted']).optional(),
    session: hostOperationId.nullable(),
    finishedAt: z.string().datetime(),
    error: z.string().max(8192).nullable(),
  })
  .refine(
    (value) => value.state !== 'created' || (value.session !== null && value.error === null),
    {
      message: 'A created session requires its identity and no error',
    },
  )
  .refine(
    (value) =>
      value.state === 'not-created'
        ? value.dispatch === 'not-sent' && value.session === null && value.error !== null
        : value.dispatch !== 'not-sent',
    { message: 'Only a confirmed pre-dispatch failure may be retried as not-created' },
  );
export interface HostSessionPage {
  host: 'codex' | 'claude';
  directory: string;
  observedAt: string;
  sessions: {
    id: string;
    title: string;
    cwd: string;
    updatedAt: number;
    status: string;
    selectable: boolean;
  }[];
  nextCursor: string | null;
  note: string;
}

export interface SelectedScenarioContext {
  scenario: z.infer<typeof scenarioSchema>;
  observationIds: string[];
  candidateObservationIds: string[];
  feedbackIds: string[];
  mappedCheckIds: string[];
}
export type MaterialLocator = { source?: string; path: string };
export type MaterialIssue = {
  code: string;
  document?: MaterialLocator;
  asset?: number;
  message: string;
};
export type MaterialAssetState =
  | 'local-bytes'
  | 'missing'
  | 'excluded'
  | 'outside-root'
  | 'remote-unread'
  | 'inline-unreviewed'
  | 'unsupported'
  | 'unreadable'
  | 'budget-exceeded';
export type MaterialAsset = {
  ordinal: number;
  kind: 'image' | 'attachment' | 'reference';
  locatorDigest: string;
  state: MaterialAssetState;
  location?: MaterialLocator;
  protocol?: string;
  host?: string;
  sha256?: string;
  bytes?: number;
};
export type MaterialDocument = {
  locator: MaterialLocator;
  origins: ('task' | 'workspace')[];
  roles: string[];
  state: 'local-bytes' | 'missing' | 'unreadable' | 'budget-exceeded';
  sha256?: string;
  bytes?: number;
  parser: 'gfm-html-static-v1' | 'not-supported' | 'not-run';
  assets: MaterialAsset[];
};
export type MaterialInspection = {
  version: 1;
  governed: boolean;
  documents: MaterialDocument[];
  excluded: (
    | (TaskContract['context'][number] & { origin: 'task' })
    | (WorkspaceConfig['context'][number] & { origin: 'workspace' })
  )[];
  issues: MaterialIssue[];
  truncated: boolean;
  semanticReview: 'not-performed';
  coverage: {
    scope: 'direct-static-links-only';
    documents: number;
    assets: number;
    bytes: number;
    omittedReferences: number;
  };
  digest: string;
};

// Read-only navigation to existing, project-owned entrypoints. These are not
// adopted requirement materials, installed skills, source inputs or authority.
export interface EngineeringNavigation {
  roots: {
    source: string | null;
    directory: string;
    entries: { path: string; kind: 'guide' | 'catalog' | 'skills-directory'; sha256?: string }[];
    issues: { path: string; reason: string }[];
  }[];
  truncated: boolean;
}

export interface TaskHandoff {
  version: 1;
  workspace: string;
  taskId: string;
  taskFile: string;
  focus: string;
  purpose?: ContinuationPurpose;
  investigation?: InvestigationSelection;
  investigationPrevious?: InvestigationPrevious;
  requirementInvestigation?: RequirementInvestigation;
  investigationFile?: string;
  digest: string;
  generatedAt: string;
  selectedFeedback?: { id: string; sequence: number; latestEventSha256: string };
  selectedScenario?: { id: string };
  selectedWorkItem?: WorkItemSelection;
  selectedVerification?: VerificationSelection;
  content: 'inline' | 'locator-only';
  // Bounded display facts from the same checked snapshot; not the copied context.
  summary?: {
    focus: string;
    outcome: string;
    next: string | null;
    inputsChanged: boolean;
  };
  snapshot: {
    workspace: string;
    task: TaskContract;
    taskDigest: string | null;
    focus: string;
    purpose?: ContinuationPurpose;
    investigation?: InvestigationSelection;
    investigationPrevious?: InvestigationPrevious;
    requirementInvestigation?: RequirementInvestigation;
    selectedInvestigation?: {
      selection: InvestigationSelection;
      recordPath: string;
      questions: string[];
      summary: string;
      proposalBasisDigest: string;
      sourceCurrent: boolean | null;
      sourceIssue: string | null;
    };
    previousInvestigation?: {
      selection: InvestigationPrevious;
      operation: string;
      reportDigest: string;
      input: InvestigationSelection;
      recordPath: string;
      requestDigest: string;
      outputDigest: string;
      continuationDigest: string;
      messageId: string;
      report: InvestigationReport;
      citations: {
        questionIndex: number;
        citation: InvestigationReport['findings'][number]['citations'][number];
        state: 'current' | 'changed' | 'unavailable';
        issue: string | null;
      }[];
    };
    selectedRequirementInvestigation?: {
      selection: RequirementInvestigation;
      operation: string;
      reportDigest: string;
      input: InvestigationSelection;
      recordPath: string;
      requestDigest: string;
      outputDigest: string;
      continuationDigest: string;
      messageId: string;
      report: InvestigationReport;
      citations: {
        questionIndex: number;
        citation: InvestigationReport['findings'][number]['citations'][number];
        state: 'current' | 'changed' | 'unavailable';
        issue: string | null;
      }[];
      questionSource: {
        inputPath: string;
        proposalDigest: string;
        operation: string;
        questions: string[];
      };
    };
    continuity: string;
    checkpoint: z.infer<typeof checkpointSchema> | null;
    changes: string[];
    sources: (Source & { resolvedRoot: string | null; issue: string | null })[];
    engineeringNavigation?: EngineeringNavigation;
    inputs: { id: string; digest: string; files: number }[] | null;
    references: (WorkspaceConfig['context'][number] & {
      available: boolean;
      sha256?: string;
      error?: string;
    })[];
    checks: Check[];
    evidence: EvidenceIndex;
    feedback: FeedbackIndex;
    selectedFeedback?: SelectedFeedbackContext;
    selectedScenario?: SelectedScenarioContext;
    selectedWorkItem?: SelectedWorkItemContext;
    selectedVerification?: SelectedVerificationContext;
    materials?: MaterialInspection;
    contextPolicy?: { version: 1; digest: string; excluded: MaterialInspection['excluded'] };
    workItemAdoption?: {
      reference: WorkItemAdoptionReference;
      recordPath: string;
      recordDigest: string | null;
      adoptionDigest: string | null;
      declarationMatch: 'matches' | 'changed' | null;
      issues: { path: string; error: string }[];
      content: {
        proposal: Pick<WorkItemProposalAdoption['proposal'], 'summary' | 'questions' | 'workItems'>;
        adoptedWorkItems: WorkItem[];
        reason: string;
        origin: WorkItemProposalOrigin;
      } | null;
      contentTruncated: boolean;
    };
  } | null;
  markdown: string;
}

export const workspaceSetupInputSchema = configSchema.pick({
  name: true,
  displayName: true,
  sources: true,
});
export const workspaceInputsInputSchema = z.strictObject({ path: text.max(4096) });
export const workspaceSetupSaveSchema = z.strictObject({
  setup: workspaceSetupInputSchema,
  expectedDigest: digest,
});
export const sourceLocationInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  source: id,
  path: text,
  reason: text,
});
export const sourceLocationSaveSchema = sourceLocationInputSchema.extend({
  expectedPreviewDigest: digest,
});
export const sourceRegistrationInputSchema = z.strictObject({
  expectedConfigDigest: digest,
  source: sourceSchema,
  reason: text,
});
export const sourceRegistrationSaveSchema = sourceRegistrationInputSchema.extend({
  expectedPreviewDigest: digest,
});

// A portable definition reuses configuration semantics but never carries checkout paths.
// Applying it still requires explicit local bindings and review of the resulting config.
export const workspaceDefinitionSchema = configSchema
  .omit({ $schema: true, sources: true })
  .extend({
    sources: z
      .array(sourceSchema.omit({ path: true }))
      .min(1)
      .max(MAX_SOURCES),
  });
export const workspaceDefinitionBindingSchema = z.strictObject({
  source: id,
  path: text.max(4096),
});
export const workspaceDefinitionInputSchema = z.strictObject({
  definition: workspaceDefinitionSchema,
  bindings: z.array(workspaceDefinitionBindingSchema).min(1).max(MAX_SOURCES),
  expectedConfigDigest: digest.nullable(),
  reason: text,
});
export const workspaceDefinitionApplySchema = workspaceDefinitionInputSchema.extend({
  expectedPreviewDigest: digest,
});
export type WorkspaceDefinition = z.infer<typeof workspaceDefinitionSchema>;
export type WorkspaceDefinitionInput = z.infer<typeof workspaceDefinitionInputSchema>;

export const hostConnectionInputSchema = z.strictObject({
  id: hostOperationId,
  socket: z.string().min(1).max(4096),
  allowCreate: z.boolean(),
  expectedInstanceId: hostOperationId.optional(),
});
export const hostLocalStartInputSchema = z.strictObject({
  id: hostOperationId,
  expectedInstanceId: hostOperationId.optional(),
});
// Reopening creates another authenticated HTTP view of the same in-process
// owner. It is neither native execution nor recovery of an exited owner.
export const reviewInterfaceReopenInputSchema = z.strictObject({ id: hostOperationId });
export const reviewInterfaceReopenResultSchema = z.strictObject({
  id: hostOperationId,
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/#token=[a-f0-9]{64}$/),
  taskId: id.nullable(),
});
export interface HostLocalStartAttempt {
  id: string;
  state: 'starting' | 'connected' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  issue: string | null;
}
export interface HostLocalStartRefusal {
  id: string;
  state: 'not-started';
  issue: string;
}
export interface HostConnectionAttempt {
  input: z.infer<typeof hostConnectionInputSchema>;
  state: 'checking' | 'checked' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  issue: string | null;
}

export const nativeSkillSelectionSchema = z.strictObject({
  snapshotId: hostOperationId,
  contentDigest: digest,
});
export const nativeSkillSelectionsSchema = z
  .array(nativeSkillSelectionSchema)
  .min(1)
  .max(8)
  .refine(
    (items) => new Set(items.map((item) => item.snapshotId)).size === items.length,
    'Select each exact Skill snapshot only once',
  );
export const nativeSkillBindingSchema = nativeSkillSelectionSchema.extend({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  path: text,
  resourceId: hostOperationId,
  revision: z.number().int().positive().safe(),
  resourceDigest: digest,
  connectionDigest: digest.nullable(),
  imageDigest: digest,
});
export type NativeSkillSelection = z.infer<typeof nativeSkillSelectionSchema>;
export type NativeSkillBinding = z.infer<typeof nativeSkillBindingSchema>;
// Host-reported command classification, not invocation, file-byte attestation,
// model behavior, or causal evidence. No command, output, or host path is stored.
export const nativeSkillReadObservationSchema = z.strictObject({
  version: z.literal(1),
  id: hostOperationId,
  taskId: id,
  requestDigest: digest,
  resultDigest: digest,
  turnId: z.string().min(1).max(128),
  recordedAt: z.string().datetime(),
  coverage: z.enum(['matching-events-only', 'partial']),
  source: z.literal('native-command-read-classification'),
  skills: z
    .array(
      nativeSkillBindingSchema
        .pick({
          snapshotId: true,
          contentDigest: true,
          resourceId: true,
          revision: true,
          resourceDigest: true,
          imageDigest: true,
        })
        .extend({
          completedReadItems: z.number().int().min(0).max(256),
        }),
    )
    .min(1)
    .max(8),
});
export type NativeSkillReadObservation = z.infer<typeof nativeSkillReadObservationSchema>;
export const nativeSkillReadObservationEnvelopeSchema = z.strictObject({
  observation: nativeSkillReadObservationSchema,
  recordDigest: digest,
});
export const nativeSkillReadRemovalSchema = z.strictObject({ digest });

export const hostTurnPreviewInputSchema = z
  .strictObject({
    session: hostOperationId,
    // Explicit continuity, bound to a reviewed local predecessor, never inferred
    // from session membership or operation ordering.
    previous: z.strictObject({ id: hostOperationId, digest }).optional(),
    allowLoad: z.literal(true).optional(),
    instruction: text.max(8192).optional(),
    skills: nativeSkillSelectionsSchema.optional(),
    // Opt-in metadata-only observation of selected Skill entry read classifications.
    observeSkillReads: z.literal(true).optional(),
    source: id.optional(),
    focus: focusSchema.optional(),
    purpose: continuationPurposeSchema.optional(),
    investigation: investigationSelectionSchema.optional(),
    investigationPrevious: investigationPreviousSchema.optional(),
    requirementInvestigation: requirementInvestigationSchema.optional(),
    feedback: id.optional(),
    feedbackSelection: feedbackSelectionSchema.optional(),
    scenario: id.optional(),
    workItem: workItemSelectionSchema.optional(),
    verification: verificationSelectionSchema.optional(),
    locale: z.enum(['en', 'zh-CN']).default('en'),
  })
  .superRefine(proposalPurposeConstraints)
  .superRefine((value, ctx) => {
    if (value.observeSkillReads && !value.skills)
      ctx.addIssue({
        code: 'custom',
        path: ['observeSkillReads'],
        message: 'Read observation requires explicitly selected native Skills.',
      });
    if (value.skills && value.purpose)
      ctx.addIssue({
        code: 'custom',
        path: ['skills'],
        message: 'Explicit native Skills are only supported for a manually reviewed ordinary turn.',
      });
  });
export const hostTurnInputSchema = hostTurnPreviewInputSchema.safeExtend({
  id: hostOperationId,
  expectedDigest: digest,
  nativeDigest: digest,
});
export const deliveryContinuationSchema = z.strictObject({
  delivery: hostOperationId,
  requestDigest: digest,
  operation: hostOperationId,
  digest,
});
export const deliveryStartInputSchema = z
  .strictObject({
    version: z.literal(1),
    kind: z.literal('clinx-delivery-start'),
    id: hostOperationId,
    expectedPreview: hostTurnInputSchema,
    authorization: deliveryAuthorizationSaveInputSchema,
    // A server-checked completed predecessor supplies context, never authority.
    continuation: deliveryContinuationSchema.optional(),
    // New explicit starts may authorize bounded continuation. Its absence keeps
    // every historical request a single native turn.
    policy: z
      .strictObject({ version: z.literal(1), maxRounds: z.number().int().min(2).max(3) })
      .optional(),
  })
  .superRefine((value, ctx) => {
    const p = value.expectedPreview;
    if (
      value.authorization.deliveryId !== value.id ||
      value.authorization.execution !== undefined ||
      p.focus !== 'build' ||
      (p.previous
        ? !value.continuation ||
          p.previous.id !== value.continuation.operation ||
          p.previous.digest !== value.continuation.digest
        : value.continuation !== undefined) ||
      [p.purpose, p.feedback, p.scenario, p.workItem, p.verification].some((v) => v !== undefined)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['expectedPreview'],
        message: 'Delivery requires its own exact initial task-level build preview and consent',
      });
  });
export type DeliveryStartInput = z.infer<typeof deliveryStartInputSchema>;
export const deliveryStartRequestSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  input: deliveryStartInputSchema,
  operation: hostOperationId,
  native: z.unknown(),
  policyDigest: digest,
  checkout: z.unknown(),
  cwd: text,
  socket: z.strictObject({ path: text, dev: z.number(), ino: z.number(), uid: z.number() }),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type DeliveryStartRequest = z.infer<typeof deliveryStartRequestSchema>;
/** An explicit repair uses a completed goal and exact saved feedback as context,
 * never as authority to resume or replay the original goal. */
export const nativeGoalFeedbackContinuationSchema = z.strictObject({
  delivery: hostOperationId,
  requestDigest: digest,
  nativeRequestDigest: digest,
  goalIdentityDigest: digest,
  originalTurn: z
    .strictObject({
      turnId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
      turnDigest: digest,
    })
    .optional(),
  feedback: id,
  selection: feedbackSelectionSchema,
});
export type NativeGoalFeedbackContinuation = z.infer<typeof nativeGoalFeedbackContinuationSchema>;
/** A new delivery may carry the exact settled native attempt as context. It
 * never reopens that goal or infers that its external effects should be replayed. */
export const nativeGoalContinuationSchema = z.strictObject({
  delivery: hostOperationId,
  requestDigest: digest,
  nativeRequestDigest: digest.optional(),
  goalIdentityDigest: digest.optional(),
});
export type NativeGoalContinuation = z.infer<typeof nativeGoalContinuationSchema>;
/** New continuous delivery never upgrades a version-one consent or native turn. */
export const deliveryNativeGoalPreviewInputSchema = z.strictObject({
  driver: z.literal('native-goal'),
  requestId: hostOperationId.optional(),
  source: id.optional(),
  workItem: workItemSelectionSchema.optional(),
  locale: z.enum(['en', 'zh-CN']).default('en'),
  instruction: text.max(8192).optional(),
  tokenBudget: z.number().int().positive().safe().optional(),
  feedbackContinuation: nativeGoalFeedbackContinuationSchema.optional(),
  continuation: nativeGoalContinuationSchema.optional(),
});
export const deliveryNativeGoalStartInputSchema = z
  .strictObject({
    version: z.literal(2),
    kind: z.literal('clinx-delivery-start'),
    id: hostOperationId,
    selection: deliveryNativeGoalPreviewInputSchema,
    authorization: deliveryAuthorizationSaveInputSchema,
    expectedDigest: digest,
    expectedTaskDigest: digest,
    expectedSourceBindingDigest: digest,
    // Exact task-adopted saved resource bytes; no native Skill execution claim.
    resourceContextDigest: digest.optional(),
    feedbackContextDigest: digest.optional(),
    continuationContextDigest: digest.optional(),
    cwd: text,
  })
  .superRefine((value, ctx) => {
    const execution = value.authorization.execution;
    if (
      value.authorization.deliveryId !== value.id ||
      (value.selection.requestId !== undefined && value.selection.requestId !== value.id) ||
      value.authorization.locale !== value.selection.locale ||
      execution?.kind !== 'native-goal' ||
      execution.tokenBudget !== value.selection.tokenBudget ||
      Boolean(value.selection.feedbackContinuation) !== Boolean(value.feedbackContextDigest) ||
      Boolean(value.selection.continuation) !== Boolean(value.continuationContextDigest) ||
      value.selection.feedbackContinuation?.delivery === value.id ||
      value.selection.continuation?.delivery === value.id
    )
      ctx.addIssue({
        code: 'custom',
        path: ['authorization'],
        message: 'Native delivery requires its exact explicit execution consent',
      });
  });
export type DeliveryNativeGoalStartInput = z.infer<typeof deliveryNativeGoalStartInputSchema>;
export const deliveryNativeGoalRequestSchema = z.strictObject({
  version: z.literal(2),
  driver: z.literal('native-goal'),
  taskId: id,
  input: deliveryNativeGoalStartInputSchema,
  cwd: text,
  sourceBindingDigest: digest,
  createdAt: z.string().datetime(),
});
export type DeliveryNativeGoalRequest = z.infer<typeof deliveryNativeGoalRequestSchema>;
export const deliveryAnyStartInputSchema = z.union([
  deliveryStartInputSchema,
  deliveryNativeGoalStartInputSchema,
]);
export const deliveryAnyRequestSchema = z.union([
  deliveryStartRequestSchema,
  deliveryNativeGoalRequestSchema,
]);

export const nativeGoalSnapshotSchema = z.strictObject({
  threadId: z.string().min(1).max(128),
  objective: z
    .string()
    .min(1)
    .refine(
      (value) => Array.from(value).length <= 4000,
      'Native goal objective exceeds 4000 characters',
    ),
  status: z.enum(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']),
  tokenBudget: z.number().int().nonnegative().safe().nullable(),
  tokensUsed: z.number().int().nonnegative().safe(),
  timeUsedSeconds: z.number().nonnegative(),
  createdAt: z.number().int().nonnegative().safe(),
  updatedAt: z.number().int().nonnegative().safe(),
});
export type NativeGoalSnapshot = z.infer<typeof nativeGoalSnapshotSchema>;
export const hostGoalPrepareInputSchema = z.strictObject({
  id: hostOperationId,
  source: id.optional(),
  locale: z.enum(['en', 'zh-CN']),
  objective: z
    .string()
    .min(1)
    .refine(
      (value) => Array.from(value).length <= 4000,
      'Native goal objective exceeds 4000 characters',
    ),
  handoff: z
    .string()
    .min(1)
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= 1024 * 1024,
      'Native goal handoff exceeds 1 MiB',
    ),
  contextDigest: digest,
  taskDigest: digest,
  tokenBudget: z.number().int().positive().safe().optional(),
});
export type HostGoalPrepareInput = z.infer<typeof hostGoalPrepareInputSchema>;
export const hostGoalStartInputSchema = z.strictObject({
  id: hostOperationId,
  requestDigest: digest,
  policyDigest: digest,
});
export const hostGoalControlInputSchema = z.strictObject({
  id: hostOperationId,
  requestDigest: digest,
  goalIdentityDigest: digest,
});

export const nativeDeliverySteerInputSchema = z.strictObject({
  submissionId: hostOperationId,
  requestDigest: digest,
  goalIdentityDigest: digest,
  expectedTurnId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  text: z
    .string()
    .min(1)
    .max(8192)
    .refine((value) => !!value.trim() && !value.includes('\0')),
});
export type NativeDeliverySteerInput = z.infer<typeof nativeDeliverySteerInputSchema>;

const deliveryProgressFields = {
  version: z.literal(1),
  kind: z.literal('clinx-delivery-progress'),
  taskId: id,
  delivery: hostOperationId,
  operation: hostOperationId,
  basisDigest: digest,
  disposition: z.enum(['continue', 'review', 'blocked']),
  summary: z.string().trim().min(1).max(4096),
  remaining: z.array(z.string().trim().min(1).max(2048)).max(16),
  blockers: z
    .array(
      z.strictObject({
        kind: z.enum(['decision', 'access', 'conflict', 'unknown']),
        description: z.string().trim().min(1).max(2048),
      }),
    )
    .max(16),
  independent: z.literal(true).optional(),
  verification: z.strictObject({ execution: hostOperationId, requestDigest: digest }).optional(),
};
const deliveryDecisionQuestionFields = {
  id,
  question: text.max(4096),
  impact: text.max(4096),
  citations: z.array(investigationCitationSchema).max(16),
};
export const deliveryDecisionQuestionSchema = z.union([
  z
    .strictObject({
      ...deliveryDecisionQuestionFields,
      options: z
        .array(z.strictObject({ id, label: text.max(512), tradeoff: text.max(2048) }))
        .min(2)
        .max(8),
      recommendation: z.strictObject({ option: id, reason: text.max(4096) }).optional(),
    })
    .superRefine((value, ctx) => {
      if (
        new Set(value.options.map((option) => option.id)).size !== value.options.length ||
        (value.recommendation &&
          !value.options.some((option) => option.id === value.recommendation!.option))
      )
        ctx.addIssue({
          code: 'custom',
          message:
            'Decision options must be unique and any recommendation must select a declared option',
        });
    }),
  z.strictObject({ ...deliveryDecisionQuestionFields, input: investigationScalarInputSchema }),
]);
export type DeliveryDecisionQuestion = z.infer<typeof deliveryDecisionQuestionSchema>;
const deliveryProgressV1Schema = z.strictObject(deliveryProgressFields);
// Exact local observation selection, not proof that a turn produced an artifact,
// that its URL still serves the observed version, or that delivery is accepted.
export const deliveryResultReferenceSchema = z.strictObject({
  id: hostOperationId,
  sha256: digest,
});
export type DeliveryResultReference = z.infer<typeof deliveryResultReferenceSchema>;
export interface DeliveryResultView {
  reference: DeliveryResultReference;
  observation: Evidence['observation'] | null;
  integrity: 'intact' | 'invalid' | 'not-checked';
  localBinding: 'matches' | 'changed' | 'unknown';
  remoteState: 'not-checked';
  issues: string[];
}
export interface DeliveryResultsView {
  operation: string;
  progressDigest: string;
  records: DeliveryResultView[];
  meaning: 'agent-selected-observations';
  businessAcceptance: 'not-evaluated';
}
const deliveryProgressV2Schema = z.strictObject({
  ...deliveryProgressFields,
  version: z.literal(2),
  results: z
    .array(deliveryResultReferenceSchema)
    .max(8)
    .refine(
      (values) => new Set(values.map((value) => value.id)).size === values.length,
      'Result observation identities must be unique',
    )
    .optional(),
  blockers: z
    .array(
      z.union([
        z.strictObject({
          kind: z.literal('decision'),
          description: z.string().trim().min(1).max(2048),
          decision: deliveryDecisionQuestionSchema,
        }),
        z.strictObject({
          kind: z.enum(['access', 'conflict', 'unknown']),
          description: z.string().trim().min(1).max(2048),
        }),
      ]),
    )
    .max(16),
});
export const deliveryCandidateReferenceSchema = z.strictObject({
  id: hostOperationId,
  digest,
  observations: z
    .array(z.strictObject({ id: hostOperationId, digest }))
    .max(8)
    .refine(
      (values) => new Set(values.map((value) => value.id)).size === values.length,
      'Candidate observation identities must be unique',
    )
    .optional(),
});
const deliveryProgressV3Schema = deliveryProgressV2Schema.extend({
  version: z.literal(3),
  candidates: z
    .array(deliveryCandidateReferenceSchema)
    .max(8)
    .refine(
      (values) => new Set(values.map((value) => value.id)).size === values.length,
      'Candidate identities must be unique',
    )
    .optional(),
});
export const deliveryProgressSchema = z
  .union([deliveryProgressV1Schema, deliveryProgressV2Schema, deliveryProgressV3Schema])
  .superRefine((value, ctx) => {
    if (
      (value.disposition === 'continue' &&
        (!value.remaining.length ||
          (value.blockers.length &&
            (!value.independent || value.blockers.some((x) => x.kind === 'unknown'))))) ||
      (value.disposition === 'blocked' && !value.blockers.length) ||
      (value.disposition === 'review' && (value.remaining.length || value.blockers.length))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Progress disposition must agree with remaining work and unresolved blockers',
      });
    if (value.version !== 1) {
      const questions = value.blockers.flatMap((blocker) =>
        blocker.kind === 'decision' ? [blocker.decision.id] : [],
      );
      if (
        new Set(questions).size !== questions.length ||
        questions.length > 8 ||
        (questions.length > 0 && !value.remaining.length)
      )
        ctx.addIssue({
          code: 'custom',
          message:
            'Typed business questions require unique identities and explicit remaining engineering work',
        });
    }
  });
export type DeliveryProgress = z.infer<typeof deliveryProgressSchema>;
export const deliveryDecisionInputSchema = z
  .strictObject({
    version: z.literal(1),
    id: hostOperationId,
    delivery: hostOperationId,
    requestDigest: digest,
    operation: hostOperationId,
    progressDigest: digest,
    expectedBasisDigest: digest,
    expectedConfigDigest: digest,
    expectedContractDigest: digest,
    choices: z
      .array(
        z.union([
          z.strictObject({ questionId: id, option: id }),
          z.strictObject({ questionId: id, value: z.union([text.max(1024), z.number().finite()]) }),
        ]),
      )
      .min(1)
      .max(8),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.choices.map((choice) => choice.questionId)).size !== value.choices.length)
      ctx.addIssue({
        code: 'custom',
        path: ['choices'],
        message: 'Provide one explicit answer per question',
      });
  });
export type DeliveryDecisionInput = z.infer<typeof deliveryDecisionInputSchema>;
/** A read-only answer projection, not authorization to resume its old owner.
 * `current` compares only the saved task contract. A new explicit preview must
 * independently bind present sources, configuration and native permissions. */
export interface DeliveryDecisionResolution {
  state: 'saved';
  operation: string;
  progressDigest: string;
  basisDigest: string;
  reference: { id: string; digest: string };
  current: boolean;
  issue: string | null;
}
/** An explicit bounded inquiry owns this exact already-reviewed first preview.
 * Saving a requirement or preparing a native turn never creates this intent. */
export const requirementInquiryInputSchema = z
  .strictObject({
    version: z.literal(1),
    kind: z.literal('clinx-requirement-inquiry'),
    id: hostOperationId,
    expectedPreview: hostTurnInputSchema,
  })
  .superRefine((value, ctx) => {
    const input = value.expectedPreview;
    if (input.purpose !== 'requirement' || input.previous || input.requirementInvestigation)
      ctx.addIssue({
        code: 'custom',
        path: ['expectedPreview'],
        message: 'An inquiry starts from an exact initial requirement preview',
      });
  });
export type RequirementInquiryInput = z.infer<typeof requirementInquiryInputSchema>;
export const requirementInquiryHandoffSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-requirement-inquiry-handoff'),
  taskId: id,
  inquiry: hostOperationId,
  requestDigest: digest,
  initialOperation: hostOperationId,
  investigation: investigationSelectionSchema,
  origin: investigationPreviousSchema,
  delegation: hostOperationId,
  policyDigest: digest,
  startedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  precedingNativeTurns: z.literal(2),
  maximumNativeTurns: z.literal(6),
});
export type RequirementInquiryHandoff = z.infer<typeof requirementInquiryHandoffSchema>;
export interface RequirementInquiryView {
  kind: 'requirement-inquiry';
  id: string;
  taskId: string;
  inputDigest: string;
  expectedPreviewDigest: string;
  initialOperation: string;
  /** Only retained and validated prelude requests; a reserved operation has no
   * member entry until its exact native request is available. */
  preludeOperations?: {
    id: string;
    stage: 'requirement' | 'investigate';
    requestDigest: string;
  }[];
  state:
    | 'understanding'
    | 'investigating'
    | 'delegated'
    | 'waiting'
    | 'completed'
    | 'stopped'
    | 'unknown'
    | 'failed';
  ownerPresent: boolean;
  advancing: boolean;
  currentOperation: {
    id: string;
    stage: 'requirement' | 'investigate' | 'plan' | 'analysis';
    requestReady: boolean;
    state: string | null;
  } | null;
  requirement: { operation: string; proposalDigest: string } | null;
  investigation: InvestigationSelection | null;
  latestReport: InvestigationPrevious | null;
  delegation: { id: string; requestDigest: string; origin: InvestigationPrevious } | null;
  budget: {
    nativeTurnsUsed: number;
    nativeTurnsLimit: 6;
    reads: number;
    bytes: number;
    expiresAt: string;
  };
  message: string;
  issue: string | null;
}
export interface RequirementInquirySummary {
  requirementInquiry: RequirementInquiryView | null;
  requirementInquiryIssue: string | null;
}
export const hostTurnReplySchema = z.strictObject({
  request: z.string().min(1).max(256),
  turn: z.string().min(1).max(128),
  decision: z.enum(['accept', 'decline', 'cancel']).optional(),
  answers: z.record(z.string().min(1).max(128), z.string().min(1).max(8192)).optional(),
});
/** The native Goal reply must bind the exact displayed host request, not
 * merely a request ID that the host may reuse. */
export const nativeGoalReplySchema = hostTurnReplySchema.extend({
  requestDigest: digest,
  basisDigest: digest,
});
export const hostCheckoutSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('unavailable') }),
  z.strictObject({
    state: z.literal('observed'),
    root: text,
    gitDirectory: text,
    branch: text.nullable(),
    commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  }),
]);
export const MAX_HOST_USER_REQUEST_SOURCES = 32;
export const hostInheritedUserRequestsSchema = z.strictObject({
  version: z.literal(1),
  sources: z
    .array(z.strictObject({ operation: hostOperationId, requestDigest: digest }))
    .max(MAX_HOST_USER_REQUEST_SOURCES),
});
export type HostInheritedUserRequests = z.infer<typeof hostInheritedUserRequestsSchema>;
export const hostTurnRequestSchema = z
  .strictObject({
    version: z.literal(1),
    taskId: id,
    input: hostTurnInputSchema,
    createdAt: z.string().datetime(),
    cwd: text,
    checkout: hostCheckoutSchema.optional(),
    taskDigest: digest.optional(),
    // Independent reviewed authority/source baselines. Unlike nativeDigest these
    // exclude Git commit changes; legacy archives retain their original bytes.
    policyDigest: digest.optional(),
    sourceBindingDigest: digest.optional(),
    // Server-derived references to earlier user requests, not new instructions.
    // Missing means a legacy record; an empty list is an explicitly resolved root.
    inheritedUserRequests: hostInheritedUserRequestsSchema.optional(),
    // Requested native inputs, not evidence of a model loading or using them.
    nativeSkills: z.array(nativeSkillBindingSchema).min(1).max(8).optional(),
    continuationDigest: digest,
    socket: z.strictObject({ path: text, dev: z.number(), ino: z.number(), uid: z.number() }),
  })
  .superRefine((value, ctx) => {
    const selected = value.input.skills,
      bindings = value.nativeSkills;
    if (
      (selected === undefined) !== (bindings === undefined) ||
      (selected &&
        bindings &&
        (selected.length !== bindings.length ||
          selected.some(
            (item, index) =>
              item.snapshotId !== bindings[index]?.snapshotId ||
              item.contentDigest !== bindings[index]?.contentDigest,
          ) ||
          new Set(bindings.map((item) => item.name)).size !== bindings.length))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['nativeSkills'],
        message: 'Native Skill request does not match its exact reviewed selections.',
      });
  });
export const feedbackRepairVerificationSelectionSchema = z.strictObject({
  version: z.literal(1),
  // Separate, explicit authority for trusted local project commands. This is
  // not inherited from the native AI session or enforced by its sandbox.
  executionBoundary: z.literal('local-process'),
  claim: id,
  scenario: id.optional(),
  scopeDigest: digest,
});
export type FeedbackRepairVerificationSelection = z.infer<
  typeof feedbackRepairVerificationSelectionSchema
>;
export const feedbackRepairPolicySchema = z.strictObject({
  version: z.literal(1),
  // Total repair/check rounds, including the initial round. Absence never
  // upgrades an older one-shot repair to automatic continuation.
  maxRounds: z.number().int().min(2).max(3),
  maxDurationMs: z.number().int().min(1000).max(1800000),
});
export const feedbackRepairInputSchema = z
  .strictObject({
    version: z.literal(1),
    id: hostOperationId,
    input: resultFeedbackInputSchema,
    verification: feedbackRepairVerificationSelectionSchema.optional(),
    repairPolicy: feedbackRepairPolicySchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.repairPolicy && !value.verification)
      ctx.addIssue({
        code: 'custom',
        path: ['repairPolicy'],
        message: 'Bounded repair continuation requires an exact local verification selection',
      });
  });
export const feedbackRepairRequestSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  input: feedbackRepairInputSchema,
  createdAt: z.string().datetime(),
  operation: hostOperationId,
  report: feedbackInputSchema,
  origin: z.strictObject({ id: hostOperationId, digest }).nullable(),
  originalIssue: text.nullable(),
});
export type FeedbackRepairInput = z.infer<typeof feedbackRepairInputSchema>;
export type FeedbackRepairRequest = z.infer<typeof feedbackRepairRequestSchema>;
export const requirementInquiryRequestSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-requirement-inquiry-request'),
  taskId: id,
  input: requirementInquiryInputSchema,
  scope: z.literal('understand-and-investigate'),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  taskDigest: digest,
  sourceDigest: digest,
  native: z.unknown(),
  policyDigest: digest,
  cwd: text,
  checkout: hostCheckoutSchema,
  socket: hostTurnRequestSchema.shape.socket,
  investigationInput: hostOperationId,
  investigationOperation: hostOperationId,
  delegation: hostOperationId,
  limits: z.strictObject({
    nativeTurns: z.literal(6),
    milliseconds: z.literal(900000),
    reads: z.literal(16),
    bytes: z.literal(2097152),
  }),
});
export type RequirementInquiryRequest = z.infer<typeof requirementInquiryRequestSchema>;
export const hostTurnResultSchema = z.strictObject({
  version: z.literal(1),
  id: hostOperationId,
  taskId: id,
  requestDigest: digest,
  finishedAt: z.string().datetime(),
  state: z.enum(['completed', 'failed', 'interrupted', 'not-started', 'unknown']),
  turn: z.string().min(1).max(128).nullable(),
  error: z.string().max(8192).nullable(),
  refusal: z.enum(['record', 'source', 'context', 'previous', 'host', 'checkout']).optional(),
  outputDigest: digest.optional(),
  outputIssue: z.string().max(8192).optional(),
});
// A bounded observation from the selected host turn, not a local change verification.
export const hostTurnOutputSchema = z.strictObject({
  version: z.literal(1),
  id: hostOperationId,
  taskId: id,
  requestDigest: digest,
  threadId: hostOperationId,
  turnId: z.string().min(1).max(128),
  recordedAt: z.string().datetime(),
  messages: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        text: z.string().max(64 * 1024),
        phase: z.enum(['commentary', 'final_answer']).nullable(),
        truncated: z.boolean(),
      }),
    )
    .max(64),
  fileChanges: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        status: z.enum(['inProgress', 'completed', 'failed', 'declined']),
        changes: z
          .array(
            z.strictObject({
              path: z.string().min(1).max(4096),
              kind: z.enum(['add', 'delete', 'update']),
              movePath: z.string().min(1).max(4096).nullable(),
              diff: z.string().max(64 * 1024),
              truncated: z.boolean(),
            }),
          )
          .max(64),
      }),
    )
    .max(32),
  diff: z.strictObject({ text: z.string().max(64 * 1024), truncated: z.boolean() }).nullable(),
  incomplete: z.boolean(),
});
export type HostTurnOutput = z.infer<typeof hostTurnOutputSchema>;
export const hostTurnAckSchema = z.strictObject({
  requestDigest: digest,
  turn: z.string().min(1).max(128),
});
export type HostTurnInput = z.infer<typeof hostTurnInputSchema>;

// A retained, exact native-history observation. It never changes the original
// request/acknowledgement/result, authorizes more work, or proves acceptance.
export const hostTurnRecoveryInputSchema = z.strictObject({
  requestDigest: digest,
  turn: z.string().min(1).max(128),
});
export const hostTurnRecoverySchema = z
  .strictObject({
    version: z.literal(1),
    id: hostOperationId,
    taskId: id,
    requestDigest: digest,
    ackDigest: digest,
    resultDigest: digest.nullable(),
    socket: hostTurnRequestSchema.shape.socket,
    threadId: hostOperationId,
    turnId: z.string().min(1).max(128),
    cwd: text,
    state: z.enum(['completed', 'failed', 'interrupted']),
    errorPresent: z.boolean(),
    observedAt: z.string().datetime(),
  })
  .refine((value) => value.state !== 'completed' || !value.errorPresent, {
    message: 'Completed native history cannot include an execution error',
  });
export type HostTurnRecovery = z.infer<typeof hostTurnRecoverySchema>;

// Approval archives deliberately omit all free text. Digests identify original
// host values for later comparison; they cannot reconstruct the approved scope.
export const hostApprovalFieldSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('absent') }),
  z.strictObject({
    state: z.literal('omitted'),
    digest,
    reason: z.literal('free-text-not-retained'),
  }),
]);
export const hostApprovalRequestSchema = z.strictObject({
  version: z.literal(1),
  id: hostOperationId,
  taskId: id,
  requestDigest: digest,
  threadId: hostOperationId,
  turnId: z.string().min(1).max(128),
  requestKey: z.string().min(1).max(256),
  itemId: z.string().min(1).max(128),
  method: z.enum(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']),
  recordedAt: z.string().datetime(),
  paramsDigest: digest,
  replyScope: z.literal('single-request'),
  command: hostApprovalFieldSchema,
  reason: hostApprovalFieldSchema,
  cwd: hostApprovalFieldSchema,
  grantRoot: hostApprovalFieldSchema,
  permissions: z.strictObject({
    status: z.enum(['absent', 'interpreted', 'uninterpreted']),
    networkEnabled: z.boolean().nullable(),
    readPathCount: z.number().int().min(0).max(65536).nullable(),
    writePathCount: z.number().int().min(0).max(65536).nullable(),
  }),
  networkDestinationPresent: z.boolean(),
  futureRulesPresent: z.boolean(),
  extraParameters: z.boolean(),
});
export type HostApprovalRequestRecord = z.infer<typeof hostApprovalRequestSchema>;
export interface HostApprovalHistoryEntry {
  request: HostApprovalRequestRecord;
  reply: {
    state: 'not-recorded' | 'reserved' | 'send-attempted' | 'unavailable';
    decision: 'accept' | 'decline' | 'cancel' | null;
    reservedAt: string | null;
    attemptedAt: string | null;
    issue: string | null;
  };
  hostApplied: 'unknown';
}
export interface HostApprovalHistory {
  status: 'available' | 'missing' | 'unavailable';
  entries: HostApprovalHistoryEntry[];
  issue: string | null;
}

export interface HostWorkActivity {
  id: string;
  requestDigest: string;
  state: string;
  turn: string | null;
  connected: boolean;
  pendingRequests: number;
}
export interface InvestigationSummary {
  kind: 'investigation-summary';
  taskId: string;
  state: 'available' | 'none' | 'unavailable';
  sourceReview: 'not-performed';
  operation?: string;
  createdAt?: string;
  finishedAt?: string;
  questions?: number;
  choiceState?: 'none' | 'partial' | 'recorded' | 'conflict' | 'unavailable';
  issue: string | null;
}
export interface HostWorkIndex {
  records: (HostWorkActivity & {
    kind: 'browser' | 'terminal';
    host: 'codex' | 'claude';
    session: string;
    source: string | null;
    feedback: string | null;
    workItem?: WorkItemSelection | null;
    purpose?: ContinuationPurpose;
    instructionPreview: string | null;
    delegation?: {
      id: string;
      requestDigest: string;
      stage: 'plan' | 'analysis';
      predecessor: InvestigationPrevious;
    };
    inquiry?: {
      id: string;
      inputDigest: string;
      stage: 'requirement' | 'investigate' | 'plan' | 'analysis';
    };
    createdAt: string;
    exitCode: number | null;
    observation: 'recorded' | 'live';
    nativeRecovery?: Pick<HostTurnRecovery, 'state' | 'observedAt'>;
    nativeRecoveryIssue?: string;
  })[];
  issues: { path: string; error: string }[];
  truncated: boolean;
  inspected: number;
  observedAt: string;
  archiveIntegrity: 'not-checked';
  nativeHistory: 'not-checked' | 'retained-reconciliation';
  investigationDelegation?: InvestigationDelegationSummary;
  requirementInquiry?: RequirementInquiryView | null;
  requirementInquiryIssue?: string | null;
  investigationSummary?: InvestigationSummary;
}

// Candidate archives preserve declared build relationships and original bytes.
// They neither authenticate a build platform nor establish runtime or acceptance.
const candidateUrl = evidenceInputSchema.shape.experience.unwrap().shape.url;
/** Agent-selected material and candidate references from a real native goal turn.
 * Origin, execution state, and acceptance are established separately by readers. */
export const goalResultsSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-goal-results'),
  taskId: z.string().min(1).max(96),
  delivery: candidateUuid,
  summary: z.string().trim().min(1).max(4096),
  results: z
    .array(deliveryResultReferenceSchema)
    .max(8)
    .refine(
      (values) => new Set(values.map((value) => value.id)).size === values.length,
      'Select each original observation once',
    ),
  candidates: z
    .array(deliveryCandidateReferenceSchema)
    .max(8)
    .refine(
      (values) => new Set(values.map((value) => value.id)).size === values.length,
      'Candidate identities must be unique',
    )
    .optional(),
});
export type GoalResults = z.infer<typeof goalResultsSchema>;

export const experienceCandidateInputSchema = z
  .strictObject({
    version: z.literal(1),
    id: candidateUuid,
    title: text.max(160),
    producer: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('work'), id: candidateUuid, requestDigest: digest }),
      // A real native goal turn, never a synthetic legacy turn/start producer.
      // requestDigest identifies the native request; turnDigest pins original bytes.
      z.strictObject({
        kind: z.literal('native-goal'),
        id: candidateUuid,
        requestDigest: digest,
        threadId: candidateUuid,
        goalIdentityDigest: digest,
        turnId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
        turnFile: z.string().regex(/^turns\/[A-Za-z0-9_-]{1,128}-[a-f0-9]{64}\.json$/),
        turnDigest: digest,
      }),
      z.strictObject({
        kind: z.literal('external'),
        identity: text.max(512),
        description: text.max(2048),
      }),
    ]),
    components: z
      .array(
        z.strictObject({
          id,
          title: text.max(160),
          summary: text.max(2048).optional(),
          build: z.strictObject({
            identity: text.max(512),
            inputs: z
              .array(
                z.strictObject({
                  source: id,
                  scope: text.max(2048),
                  files: z
                    .array(
                      z.strictObject({
                        path: relativePath,
                        sha256: digest,
                        executable: z.boolean().optional(),
                      }),
                    )
                    .min(1)
                    .max(512),
                }),
              )
              .min(1)
              .max(MAX_SOURCES),
            configuration: z
              .array(
                z.strictObject({
                  name: text.max(160),
                  identity: text.max(512),
                  sha256: digest.optional(),
                }),
              )
              .max(64),
            records: z.array(id).min(1).max(16),
          }),
          artifacts: z.array(id).min(1).max(32),
          dependsOn: z.array(id).max(15),
        }),
      )
      .min(1)
      .max(16),
    artifacts: z
      .array(
        z.discriminatedUnion('kind', [
          z.strictObject({ id, kind: z.literal('local'), original: id }),
          z.strictObject({
            id,
            kind: z.literal('remote'),
            namespace: text.max(160),
            identity: text.max(512),
            sha256: digest.optional(),
          }),
        ]),
      )
      .min(1)
      .max(32),
    entries: z
      .array(
        z.discriminatedUnion('kind', [
          z.strictObject({
            id,
            title: text.max(160),
            kind: z.enum(['web', 'download']),
            url: candidateUrl,
            components: z.array(id).min(1).max(16),
          }),
          z.strictObject({
            id,
            title: text.max(160),
            kind: z.literal('device'),
            locator: text.max(2048),
            components: z.array(id).min(1).max(16),
          }),
        ]),
      )
      .max(16),
    originals: z
      .array(
        fileRefSchema.extend({
          id,
          description: text.max(2048),
          expectedSha256: digest.optional(),
        }),
      )
      .min(1)
      .max(16),
    predecessor: experienceCandidateReferenceSchema.optional(),
    limitations: z.array(text.max(2048)).max(64),
  })
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    const distinct = (values: string[], label: string) => {
      if (new Set(values).size !== values.length) fail(`Duplicate candidate ${label}`);
    };
    const components = new Set(value.components.map((item) => item.id));
    const artifacts = new Set(value.artifacts.map((item) => item.id));
    const originals = new Set(value.originals.map((item) => item.id));
    distinct([...value.components.map((item) => item.id)], 'components');
    distinct([...value.artifacts.map((item) => item.id)], 'artifacts');
    distinct([...value.originals.map((item) => item.id)], 'originals');
    distinct(
      value.entries.map((item) => item.id),
      'entries',
    );
    let fileCount = 0;
    for (const component of value.components) {
      distinct(component.artifacts, 'component artifacts');
      distinct(component.dependsOn, 'component dependencies');
      distinct(component.build.records, 'build records');
      distinct(
        component.build.inputs.map((input) => input.source),
        'build sources',
      );
      distinct(
        component.build.configuration.map((item) => item.name),
        'build configuration',
      );
      for (const dependency of component.dependsOn)
        if (dependency === component.id || !components.has(dependency))
          fail('Invalid component dependency');
      for (const artifact of component.artifacts)
        if (!artifacts.has(artifact)) fail('Unknown component artifact');
      for (const original of component.build.records)
        if (!originals.has(original)) fail('Unknown build original');
      for (const input of component.build.inputs) {
        fileCount += input.files.length;
        distinct(
          input.files.map((file) => file.path),
          'build input paths',
        );
      }
    }
    if (fileCount > 512) fail('Candidate build declarations exceed 512 files');
    for (const artifact of value.artifacts) {
      if (artifact.kind === 'local' && !originals.has(artifact.original))
        fail('Unknown artifact original');
      if (!value.components.some((component) => component.artifacts.includes(artifact.id)))
        fail('Unassigned candidate artifact');
    }
    for (const entry of value.entries) {
      distinct(entry.components, 'entry components');
      for (const component of entry.components)
        if (!components.has(component)) fail('Unknown entry component');
    }
    if (value.predecessor?.id === value.id) fail('A candidate cannot be its own predecessor');
  });
export type ExperienceCandidateInput = z.infer<typeof experienceCandidateInputSchema>;
export const experienceCandidateSchema = z.strictObject({
  version: z.literal(1),
  id: candidateUuid,
  taskId: id,
  createdAt: z.string().datetime(),
  trust: z.literal('local-registration-not-attested'),
  input: experienceCandidateInputSchema,
  inputDigest: digest,
  capturedInputs: z.strictObject({
    definitionDigest: digest,
    configDigest: digest,
    contextPolicyDigest: digest,
    taskDigest: digest,
    sources: z.array(z.strictObject({ id, digest })).max(MAX_SOURCES),
  }),
  // A copy of the confirmed request preserves historical attribution even when
  // the current work journal later becomes unavailable. It adds no authority.
  work: z.strictObject({ request: hostTurnRequestSchema, turn: text.max(128) }).optional(),
  originals: z
    .array(
      z.strictObject({
        id,
        path: z.string().regex(/^originals\/(?:[0-9]|1[0-5])\.bin$/),
        original: fileRefSchema,
        description: text.max(2048),
        bytes: z
          .number()
          .int()
          .min(1)
          .max(8 * 1024 * 1024),
        sha256: digest,
        expectedSha256: digest.optional(),
      }),
    )
    .min(1)
    .max(16),
  totalBytes: z
    .number()
    .int()
    .min(1)
    .max(16 * 1024 * 1024),
  previewDigest: digest,
});
export type ExperienceCandidate = z.infer<typeof experienceCandidateSchema>;

// HTTP observation inputs identify captured originals and extraction locations.
// Matching and freshness are derived by the reader, never supplied as verdicts.
const candidateCaptureSelectorSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    record: z.number().int().min(0).max(31),
    kind: z.literal('header'),
    name: z.string().regex(/^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/),
  }),
  z.strictObject({
    record: z.number().int().min(0).max(31),
    kind: z.literal('json-pointer'),
    pointer: z
      .string()
      .max(2048)
      .refine((value) => value === '' || value.startsWith('/')),
  }),
]);
const candidateCaptureSequenceSchema = z.strictObject({
  before: candidateCaptureSelectorSchema,
  after: candidateCaptureSelectorSchema,
  consumer: candidateCaptureSelectorSchema,
});
export const candidateObservationInputSchema = z.strictObject({
  version: z.literal(1),
  id: candidateUuid,
  candidate: experienceCandidateReferenceSchema,
  observer: z.strictObject({ id, version: text.max(160) }),
  entry: id,
  capture: fileRefSchema.extend({ expectedSha256: digest }),
  maxAgeSeconds: z.number().int().min(1).max(300).default(300),
  components: z
    .array(
      z.strictObject({
        id,
        instance: candidateCaptureSequenceSchema,
        artifacts: z
          .array(
            z.discriminatedUnion('kind', [
              z.strictObject({
                artifact: id,
                kind: z.literal('body'),
                record: z.number().int().min(0).max(31),
              }),
              candidateCaptureSequenceSchema.extend({ artifact: id, kind: z.literal('identity') }),
            ]),
          )
          .min(1)
          .max(32),
      }),
    )
    .min(1)
    .max(16),
  routing: candidateCaptureSequenceSchema.extend({
    records: z.array(candidateCaptureSelectorSchema).max(32),
  }),
});
export type CandidateObservationInput = z.infer<typeof candidateObservationInputSchema>;
export const candidateHttpCaptureSchema = z.strictObject({
  version: z.literal(1),
  records: z
    .array(
      z.strictObject({
        url: candidateUrl,
        startedAt: z.string().datetime(),
        finishedAt: z.string().datetime(),
        status: z.number().int().min(100).max(599),
        headers: z
          .record(
            z.string().regex(/^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/),
            z
              .string()
              .max(4096)
              .refine((value) => !/[\r\n\0]/.test(value)),
          )
          .refine((value) => Object.keys(value).length <= 64),
        body: z.string().max(2796204),
        sha256: digest,
      }),
    )
    .max(32),
});
export type CandidateHttpCapture = z.infer<typeof candidateHttpCaptureSchema>;
export const candidateObservationSchema = z.strictObject({
  version: z.literal(1),
  id: candidateUuid,
  taskId: id,
  createdAt: z.string().datetime(),
  trust: z.literal('local-capture-not-attested'),
  input: candidateObservationInputSchema,
  inputDigest: digest,
  capturedInputs: z.strictObject({
    taskDigest: digest,
    definitionDigest: digest,
    policyDigest: digest,
    sources: z.array(z.strictObject({ id, digest })).max(MAX_SOURCES),
  }),
  capture: z.strictObject({
    path: z.literal('capture.json'),
    original: fileRefSchema,
    bytes: z
      .number()
      .int()
      .min(1)
      .max(8 * 1024 * 1024),
    sha256: digest,
  }),
  previewDigest: digest,
});
export type CandidateObservation = z.infer<typeof candidateObservationSchema>;

// Shared collaboration records. The service records member decisions; execution
// and verification remain on their original hosts.
export const teamUuidSchema = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase(), 'Use a canonical lowercase UUID');
export const teamRoleSchema = z.enum(['maintainer', 'contributor', 'reviewer', 'viewer']);
export type TeamRole = z.infer<typeof teamRoleSchema>;
export const teamIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const teamText = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const teamLabel = teamText(256).refine((value) => !/[\r\n]/.test(value));
const teamWorkspaceText = (maximum: number) =>
  z
    .string()
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const teamDescription = teamWorkspaceText(8192);
const teamWorkingAgreement = teamWorkspaceText(16384);
const teamWorkspaceRevision = z.number().int().positive().safe();
export const teamWorkspaceSchema = z.strictObject({
  id: teamUuidSchema,
  name: teamLabel,
  createdAt: z.string().datetime(),
  // Stored connection identities are hashed after parsing. Keep absent legacy
  // fields absent; only the settings view supplies defaults.
  description: teamDescription.optional(),
  workingAgreement: teamWorkingAgreement.optional(),
  revision: teamWorkspaceRevision.optional(),
  updatedAt: z.string().datetime().optional(),
});
export type TeamWorkspace = z.infer<typeof teamWorkspaceSchema>;

export const teamBackupAuditSchema = z.strictObject({
  team: z.strictObject({
    teamId: teamUuidSchema,
    members: z.number().int().nonnegative(),
    workspaceRevision: z.number().int().positive(),
    requirements: z.number().int().nonnegative(),
    events: z.number().int().nonnegative(),
    receipts: z.number().int().nonnegative(),
    workspaceRequests: z.strictObject({
      committed: z.number().int().nonnegative(),
      reserved: z.number().int().nonnegative(),
    }),
  }),
  catalog: z.strictObject({
    revision: z.number().int().nonnegative(),
    projects: z.number().int().nonnegative(),
    resources: z.number().int().nonnegative(),
    committed: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
    contributions: z.strictObject({
      pending: z.number().int().nonnegative(),
      reserved: z.number().int().nonnegative(),
      accepted: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
    }),
  }),
  artifacts: z.strictObject({
    published: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
    blobs: z.number().int().nonnegative(),
  }),
});
const teamBackupFileSchema = z.strictObject({
  path: z.string().max(512),
  size: z
    .number()
    .int()
    .min(0)
    .max(8 * 1024 * 1024),
  sha256: digest,
});
export const teamBackupManifestSchema = z.strictObject({
  format: z.literal(1),
  teamId: teamUuidSchema,
  createdAt: z.string().datetime(),
  directories: z.array(z.string().max(512)).max(8192),
  files: z.array(teamBackupFileSchema).min(1).max(4096),
  totalBytes: z
    .number()
    .int()
    .min(0)
    .max(256 * 1024 * 1024),
  audit: teamBackupAuditSchema,
});
export const teamBackupEnvelopeSchema = z.strictObject({
  manifest: teamBackupManifestSchema,
  digest: digest,
});

// Catalog resources describe shared content or an explicit portable definition.
// Their intended use is chosen separately for each work; it grants no execution authority.
export const PRODUCT_RESOURCE_CONTENT_BYTES = 48 * 1024;
export const productResourceTypeSchema = z.enum([
  'knowledge',
  'skill',
  'service',
  'workspace-definition',
  'collection',
]);
export const productResourceUseSchema = z.enum(['reference', 'requirement', 'method']);
export const productCatalogActorSchema = z.strictObject({
  id: teamIdSchema,
  name: teamLabel,
  role: teamRoleSchema,
});
const resourceText = (maximum: number) =>
  z
    .string()
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const resourceUrl = resourceText(4096).refine((value) => {
  if (value === '') return true;
  try {
    const parsed = new URL(value);
    return (
      /^https?:\/\//.test(value) &&
      !/[\s\\\u0000-\u001f\u007f]/.test(value) &&
      ['http:', 'https:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      !/^https?:\/\/[^/?#]*@/i.test(value)
    );
  } catch {
    return false;
  }
}, 'Use an HTTP(S) reference without credentials');
const resourceTag = resourceText(32)
  .trim()
  .min(1)
  .refine((value) => !/[\r\n]/.test(value));
const resourceTags = z
  .array(resourceTag)
  .max(12)
  .refine(
    (values) => new Set(values.map((value) => value.toLocaleLowerCase())).size === values.length,
    'Remove duplicate tags',
  );
const resourceProjectIds = z
  .array(teamUuidSchema)
  .max(128)
  .refine(
    (values) => new Set(values).size === values.length,
    'Remove duplicate project identities',
  );
const resourceSkillName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .nullable();
export const resourceCollectionMembersSchema = z
  .array(
    z.strictObject({
      resourceId: teamUuidSchema,
      useAs: productResourceUseSchema,
    }),
  )
  .min(1)
  .max(16)
  .refine(
    (items) => new Set(items.map((item) => item.resourceId)).size === items.length,
    'Collection members must be distinct',
  );
export type ResourceCollectionMember = z.infer<typeof resourceCollectionMembersSchema>[number];
const resourceEditableFields = {
  type: productResourceTypeSchema,
  name: teamLabel,
  description: resourceText(8192),
  owner: resourceText(256),
  content: resourceText(PRODUCT_RESOURCE_CONTENT_BYTES).refine(
    (value) => Buffer.byteLength(value, 'utf8') <= PRODUCT_RESOURCE_CONTENT_BYTES,
    'Resource content exceeds 48 KiB',
  ),
  url: resourceUrl,
  projectIds: resourceProjectIds,
  defaultUse: productResourceUseSchema,
  tags: resourceTags,
  ownerMemberId: teamIdSchema.nullable(),
  reviewDueAt: z.string().datetime({ offset: true }).nullable(),
  skillName: resourceSkillName,
  skillFiles: skillAttachmentsSchema.optional(),
  collectionMembers: resourceCollectionMembersSchema.optional(),
};
export const productResourceFieldsSchema = z.strictObject({
  ...resourceEditableFields,
  description: resourceEditableFields.description.default(''),
  owner: resourceEditableFields.owner.default(''),
  content: resourceEditableFields.content.default(''),
  url: resourceEditableFields.url.default(''),
  projectIds: resourceEditableFields.projectIds.default([]),
  defaultUse: resourceEditableFields.defaultUse.default('reference'),
  tags: resourceEditableFields.tags.default([]),
  ownerMemberId: resourceEditableFields.ownerMemberId.default(null),
  reviewDueAt: resourceEditableFields.reviewDueAt.default(null),
  skillName: resourceEditableFields.skillName.default(null),
});
export const productResourceSchema = productResourceFieldsSchema.extend({
  gitSkillSource: gitSkillSourceSchema.optional(),
  id: teamUuidSchema,
  status: z.enum(['active', 'archived']),
  revision: z.number().int().positive().safe(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  createdBy: productCatalogActorSchema,
  updatedBy: productCatalogActorSchema,
});
export type ProductResource = z.infer<typeof productResourceSchema>;
export const productResourceCreateSchema = z.strictObject({
  requestId: teamUuidSchema,
  resource: productResourceFieldsSchema,
});
export const productResourcePatchSchema = z.strictObject({
  requestId: teamUuidSchema,
  expectedRevision: z.number().int().positive().safe(),
  changes: z
    .strictObject(resourceEditableFields)
    .partial()
    .extend({
      status: z.enum(['active', 'archived']).optional(),
    })
    .refine((value) => Object.keys(value).length > 0, 'Provide at least one changed field'),
});
export const gitSkillImportInputSchema = z.strictObject({
  requestId: teamUuidSchema,
  repository: resourceText(4096).min(1),
  commit: gitObjectIdSchema,
  path: gitSkillPathSchema,
  title: teamLabel.optional(),
  url: resourceUrl.optional(),
  target: z
    .strictObject({
      resourceId: teamUuidSchema,
      expectedRevision: z.number().int().positive().safe(),
      expectedDigest: digest,
    })
    .optional(),
});
export const gitSkillImportApplySchema = gitSkillImportInputSchema.extend({
  previewDigest: digest,
});
export type GitSkillImportInput = z.infer<typeof gitSkillImportInputSchema>;
export const productResourceSummarySchema = productResourceSchema
  .omit({ content: true, skillFiles: true, gitSkillSource: true })
  .extend({
    digest,
    contentBytes: z.number().int().nonnegative().safe(),
    hasContent: z.boolean(),
    canEdit: z.boolean(),
  });
export type ProductResourceSummary = z.infer<typeof productResourceSummarySchema>;
export const productResourceDetailSchema = z.strictObject({
  resource: productResourceSchema,
  digest,
  capabilities: z.strictObject({ canEdit: z.boolean(), canExportSkill: z.boolean() }),
});
export const productResourcePageSchema = z.strictObject({
  revision: z.number().int().nonnegative().safe(),
  items: z.array(productResourceSummarySchema).max(50),
  resourceCount: z.number().int().nonnegative().safe(),
  next: z.string().max(2048).nullable(),
  scanned: z.number().int().nonnegative().max(200),
});
export const productProjectSummaryPageSchema = z.strictObject({
  revision: z.number().int().nonnegative().safe(),
  items: z
    .array(
      z.strictObject({
        id: teamUuidSchema,
        name: teamLabel,
        status: z.enum(['active', 'archived']),
      }),
    )
    .max(50),
  projectCount: z.number().int().nonnegative().safe(),
  next: z.string().max(2048).nullable(),
});
export const productProjectSummaryQuerySchema = z.strictObject({
  limit: z.number().int().min(1).max(50).default(50),
  after: z.string().min(1).max(2048).optional(),
});
export const productResourceQuerySchema = z.strictObject({
  q: resourceText(160).trim().default(''),
  type: productResourceTypeSchema.optional(),
  use: productResourceUseSchema.optional(),
  tag: resourceTag.optional(),
  project: z.union([teamUuidSchema, z.literal('common')]).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  limit: z.number().int().min(1).max(50).default(20),
  after: z.string().min(1).max(2048).optional(),
});
export type ProductResourceQuery = z.input<typeof productResourceQuerySchema>;
export const productMaterialOriginSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('github-issue'),
    url: z.string().max(2048),
    repository: z.string().max(240),
    number: z.number().int().positive().safe(),
    updatedAt: z.string().datetime(),
    state: z.enum(['open', 'closed']),
    author: z.string().max(100),
  }),
  z.strictObject({
    kind: z.literal('resource'),
    resourceId: teamUuidSchema,
    revision: z.number().int().positive().safe(),
    resourceDigest: digest,
    resourceType: productResourceTypeSchema,
    resourceStatus: z.enum(['active', 'archived']),
    connectionId: teamUuidSchema.nullable(),
    connectionDigest: digest.nullable(),
    teamId: teamUuidSchema.nullable(),
    memberId: teamIdSchema.nullable(),
    url: resourceUrl,
    name: teamLabel,
    description: resourceEditableFields.description,
    owner: resourceEditableFields.owner,
    ownerMemberId: resourceEditableFields.ownerMemberId,
    createdBy: productCatalogActorSchema,
    defaultUse: productResourceUseSchema,
    tags: resourceTags,
    projectIds: resourceProjectIds,
    reviewDueAt: resourceEditableFields.reviewDueAt,
    skillName: resourceSkillName,
    gitSkillSource: gitSkillSourceSchema.optional(),
  }),
]);
export const productMaterialSnapshotSchema = z.strictObject({
  version: z.literal(1),
  id: teamUuidSchema,
  taskId: teamIdSchema.nullable(),
  createdAt: z.string().datetime(),
  sourceKey: digest,
  requestDigest: digest,
  contentDigest: digest,
  title: z.string().min(1).max(512),
  content: resourceText(96 * 1024).refine((value) => Buffer.byteLength(value) <= 96 * 1024),
  skillFiles: skillAttachmentsSchema.optional(),
  origin: productMaterialOriginSchema,
});
export const productMaterialProvenanceSchema = z.strictObject({
  snapshotId: teamUuidSchema,
  contentDigest: digest,
  source: productMaterialOriginSchema,
});
export const productResourceCaptureInputSchema = z.strictObject({
  id: teamUuidSchema,
  taskId: teamIdSchema.nullable().default(null),
  resourceId: teamUuidSchema,
  connectionId: teamUuidSchema.nullable().default(null),
  expectedRevision: z.number().int().positive().safe(),
  expectedDigest: digest,
});
/** Explicit retrospective reports are not telemetry, native invocation receipts
 * or measured improvements. Keep them private in the adopting workspace. */
export const resourceReviewInputSchema = z
  .strictObject({
    id: teamUuidSchema,
    taskId: teamIdSchema,
    snapshotId: teamUuidSchema,
    contentDigest: digest,
    reportedUse: z.enum(['used', 'not-used', 'unknown']),
    assessment: z.enum(['helpful', 'needs-improvement', 'unknown']),
    note: resourceText(4096).trim().min(1),
    improvement: resourceText(4096).trim().optional(),
    evidence: z.strictObject({ runId: teamUuidSchema, receiptDigest: digest }).optional(),
  })
  .refine(
    (value) => value.reportedUse === 'used' || value.assessment === 'unknown',
    'Only reported use can have a reported assessment',
  );
export const resourceReviewApplySchema = z.strictObject({
  review: resourceReviewInputSchema,
  previewDigest: digest,
});
export const resourceImprovementInputSchema = z.strictObject({
  requestId: teamUuidSchema,
  taskId: teamIdSchema,
  reviewId: teamUuidSchema,
  reviewDigest: digest,
  resourceId: teamUuidSchema,
  expectedRevision: z.number().int().positive().safe(),
  expectedDigest: digest,
  content: resourceEditableFields.content.refine(
    (value) => Boolean(value.trim()),
    'Review nonempty replacement content',
  ),
});
export const resourceImprovementApplySchema = resourceImprovementInputSchema.extend({
  previewDigest: digest,
});
export type ResourceReviewInput = z.infer<typeof resourceReviewInputSchema>;
export type ResourceImprovementInput = z.infer<typeof resourceImprovementInputSchema>;
// Team contributions contain only explicitly shared content. Task IDs, local
// receipts, private retrospective fields and connector metadata are not wire fields.
export const teamResourceContributionInputSchema = z.strictObject({
  id: teamUuidSchema,
  resourceId: teamUuidSchema,
  expectedRevision: z.number().int().positive().safe(),
  expectedDigest: digest,
  summary: resourceText(4096).trim().min(1),
  content: resourceEditableFields.content.refine(
    (value) => Boolean(value.trim()),
    'Review nonempty candidate content',
  ),
});
export const teamResourceContributionSchema = z.strictObject({
  version: z.literal(1),
  teamId: teamUuidSchema,
  input: teamResourceContributionInputSchema,
  author: productCatalogActorSchema,
  createdAt: z.string().datetime(),
});
export const teamResourceContributionEnvelopeSchema = z.strictObject({
  proposal: teamResourceContributionSchema,
  digest,
});
export const teamResourceContributionDecisionSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('accept'), proposalDigest: digest }),
  z.strictObject({
    decision: z.literal('reject'),
    proposalDigest: digest,
    reason: resourceText(4096).trim().min(1),
  }),
]);
export const teamResourceContributionViewSchema = teamResourceContributionEnvelopeSchema.extend({
  state: z.enum(['pending', 'reserved', 'accepted', 'rejected']),
  stale: z.boolean(),
  canDecide: z.boolean(),
  accepted: z
    .strictObject({
      requestId: teamUuidSchema,
      resourceId: teamUuidSchema,
      revision: z.number().int().positive().safe(),
      digest,
      actor: productCatalogActorSchema,
    })
    .nullable(),
  rejected: z
    .strictObject({
      actor: productCatalogActorSchema,
      createdAt: z.string().datetime(),
      reason: resourceText(4096),
    })
    .nullable(),
});
export const teamResourceContributionLocalInputSchema = z.strictObject({
  taskId: teamIdSchema,
  reviewId: teamUuidSchema,
  reviewDigest: digest,
  contribution: teamResourceContributionInputSchema,
});
export const teamResourceContributionLocalApplySchema =
  teamResourceContributionLocalInputSchema.extend({ previewDigest: digest });
export type TeamResourceContributionInput = z.infer<typeof teamResourceContributionInputSchema>;
export type TeamResourceContributionLocalInput = z.infer<
  typeof teamResourceContributionLocalInputSchema
>;

export const resourceCollectionSelectionSchema = z.strictObject({
  connectionId: teamUuidSchema.nullable().default(null),
  collectionId: teamUuidSchema,
  expectedRevision: z.number().int().positive().safe(),
  expectedDigest: digest,
});
export const resourceCollectionUseInputSchema = z.strictObject({
  id: teamUuidSchema,
  taskId: teamIdSchema,
  selection: resourceCollectionSelectionSchema,
  members: z
    .array(
      z.strictObject({
        snapshotId: teamUuidSchema,
        resourceId: teamUuidSchema,
        expectedRevision: z.number().int().positive().safe(),
        expectedDigest: digest,
        useAs: productResourceUseSchema,
      }),
    )
    .min(1)
    .max(16)
    .refine(
      (items) =>
        new Set(items.map((item) => item.resourceId)).size === items.length &&
        new Set(items.map((item) => item.snapshotId)).size === items.length,
      'Select distinct resources and snapshot IDs',
    ),
  reason: z.string().trim().min(1).max(2048),
});
export const resourceCollectionApplyInputSchema = resourceCollectionUseInputSchema.extend({
  expectedPreviewDigest: digest,
});
export type ResourceCollectionSelection = z.infer<typeof resourceCollectionSelectionSchema>;
export type ResourceCollectionUseInput = z.infer<typeof resourceCollectionUseInputSchema>;
export const productMaterialPreviewInputSchema = z.strictObject({
  taskId: teamIdSchema,
  useAs: productResourceUseSchema,
  decision: z.enum(['adopt', 'remove']).default('adopt'),
});
export const productMaterialDecisionSchema = z.strictObject({
  id: teamUuidSchema,
  taskId: teamIdSchema,
  snapshotId: teamUuidSchema,
  decision: z.enum(['adopt', 'reject', 'remove']),
  useAs: productResourceUseSchema,
  reason: z.string().trim().min(1).max(2048),
  expectedPreviewDigest: digest.optional(),
});
export const productMaterialReceiptSchema = z.strictObject({
  version: z.literal(1),
  input: productMaterialDecisionSchema,
  createdAt: z.string().datetime(),
  state: z.enum(['adopted', 'rejected', 'removed']),
  snapshotDigest: digest,
  source: productMaterialOriginSchema,
  materialPath: z.string(),
  revision: z.string().nullable(),
  recovered: z.boolean(),
  executed: z.literal(false),
});

export const teamWorkspaceSettingsSchema = teamWorkspaceSchema.extend({
  description: teamDescription,
  workingAgreement: teamWorkingAgreement,
  revision: teamWorkspaceRevision,
  updatedAt: z.string().datetime(),
});
export type TeamWorkspaceSettings = z.infer<typeof teamWorkspaceSettingsSchema>;
export const teamWorkspaceUpdateSchema = z.strictObject({
  requestId: teamUuidSchema,
  expectedRevision: teamWorkspaceRevision,
  changes: z
    .strictObject({
      name: teamLabel.optional(),
      description: teamDescription.optional(),
      workingAgreement: teamWorkingAgreement.optional(),
    })
    .refine((value) => Object.keys(value).length > 0, 'Specify at least one workspace change'),
});
export const teamMemberInputSchema = z.strictObject({
  id: teamIdSchema,
  name: teamLabel,
  role: teamRoleSchema,
});
export const teamMemberViewSchema = teamMemberInputSchema.extend({
  status: z.enum(['active', 'revoked']),
  credentialVersion: z.number().int().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TeamMemberView = z.infer<typeof teamMemberViewSchema>;
export const teamActorSchema = teamMemberInputSchema;
export type TeamActor = z.infer<typeof teamActorSchema>;
export const teamExternalReferenceSchema = z.strictObject({
  workspaceId: teamIdSchema,
  taskId: teamIdSchema,
  taskDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
// This is a member-recorded reference to the authoritative business system.
// The team service does not fetch the URL or infer that its content is current.
export const teamBusinessSourceSchema = z.strictObject({
  system: teamLabel,
  reference: teamText(2048),
  url: z
    .string()
    .max(4096)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          /^https?:\/\//.test(value) &&
          !/[\s\\\u0000-\u001f\u007f]/.test(value) &&
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password &&
          !/^https?:\/\/[^/?#]*@/i.test(value)
        );
      } catch {
        return false;
      }
    }, 'Use an HTTP(S) source reference without user information')
    .optional(),
  observedVersion: teamText(512).optional(),
});
export type TeamBusinessSource = z.infer<typeof teamBusinessSourceSchema>;
export const teamAcceptanceItemSchema = z.strictObject({ id: teamIdSchema, text: teamText(2048) });
export type TeamAcceptanceItem = z.infer<typeof teamAcceptanceItemSchema>;
const teamAcceptanceSchema = z.union([
  z.array(teamText(2048)).max(128),
  z
    .array(teamAcceptanceItemSchema)
    .max(128)
    .superRefine((items, ctx) => {
      if (new Set(items.map((item) => item.id)).size !== items.length)
        ctx.addIssue({ code: 'custom', message: 'Acceptance item IDs must be unique.' });
    }),
]);
export const teamRequirementContentSchema = z.strictObject({
  title: teamLabel,
  outcome: teamText(16384),
  acceptance: teamAcceptanceSchema.default([]),
  // Retained to read historical content and replay its exact saved requests.
  // New writes reject this field; project membership belongs to the product catalog.
  projectId: teamIdSchema.optional(),
  externalRef: teamExternalReferenceSchema.optional(),
  businessSource: teamBusinessSourceSchema.optional(),
});
export const teamRequirementInputSchema = teamRequirementContentSchema.extend({ id: teamIdSchema });
export const teamRequirementViewSchema = teamRequirementInputSchema.extend({
  revision: z.number().int().min(1),
  contentRevision: z.number().int().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TeamRequirementView = z.infer<typeof teamRequirementViewSchema>;
export const teamScopeAdoptionInputSchema = z.strictObject({
  id: teamUuidSchema,
  submission: taskRevisionIdSchema,
  linkId: teamUuidSchema,
  expectedConfigDigest: digest,
  expectedContractDigest: digest,
  expectedRequirementDigest: digest,
});
export const teamScopeAdoptionSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-team-scope-adoption'),
  taskId: teamIdSchema,
  input: teamScopeAdoptionInputSchema,
  requestDigest: digest,
  previewDigest: digest,
  source: teamRequirementViewSchema,
  binding: taskTeamScopeBindingSchema,
  connection: z.strictObject({
    id: teamUuidSchema,
    digest,
    linkDigest: digest,
    teamId: teamUuidSchema,
    memberId: teamIdSchema,
  }),
  adopted: requirementAdoptedSchema,
});
export type TeamScopeAdoption = z.infer<typeof teamScopeAdoptionSchema>;
export const teamScopeAdoptionRevisionSchema = z.strictObject({
  version: z.literal(5),
  taskId: teamIdSchema,
  revision: taskRevisionIdSchema,
  reason: text,
  previousContractDigest: digest,
  nextContractDigest: digest,
  nextDigest: digest,
  previous: z.unknown(),
  teamScopeAdoption: z.strictObject({ digest, payload: teamScopeAdoptionSchema }),
});

/** Normalization is a view operation. Never replace saved event bytes or a
 * historical candidate's content before validating its original digest. */
export function teamAcceptanceItems(
  value: Pick<TeamRequirementView, 'acceptance' | 'contentRevision'>,
): TeamAcceptanceItem[] {
  return value.acceptance.map((item, index) =>
    typeof item === 'string'
      ? { id: `legacy-r${value.contentRevision}-i${index + 1}`, text: item }
      : item,
  );
}

export const teamCandidateSelectionSchema = z.strictObject({
  id: teamIdSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export const teamCandidateEvidenceSchema = z.strictObject({
  contentDigest: digest,
  taskDigest: digest,
  adoption: workItemAdoptionReferenceSchema,
  items: z
    .array(
      z.strictObject({
        acceptanceId: teamIdSchema,
        obligationId: teamIdSchema,
        disposition: z.enum(['satisfied', 'unsatisfied', 'unresolved']),
        reason: teamText(4096),
      }),
    )
    .max(128),
  verification: z
    .strictObject({
      receiptDigest: digest,
      claim: teamIdSchema,
      applicability: z.enum(['current', 'stale', 'unknown']),
      startedAt: z.string().datetime().optional(),
      finishedAt: z.string().datetime().optional(),
    })
    .optional(),
});
const teamCandidateBaseInputSchema = z.strictObject({
  id: teamIdSchema,
  requirementRevision: z.number().int().min(1),
  sourceRevision: teamText(512),
  artifactRevision: teamText(512),
  url: z
    .string()
    .max(4096)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          /^https?:\/\//.test(value) &&
          !/[\s\\\u0000-\u001f\u007f]/.test(value) &&
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password &&
          !/^https?:\/\/[^/?#]*@/i.test(value)
        );
      } catch {
        return false;
      }
    }, 'Use an HTTP(S) URL without user information'),
  summary: teamText(4096),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  evidence: teamCandidateEvidenceSchema.optional(),
});
export const teamCandidateCompositionSchema = z
  .strictObject({
    candidate: z.strictObject({ id: candidateUuid, digest }),
    components: z
      .array(
        z.strictObject({
          id: teamIdSchema,
          title: teamText(1024),
          dependsOn: z.array(teamIdSchema).max(16),
          artifacts: z.array(teamIdSchema).min(1).max(32),
        }),
      )
      .min(1)
      .max(16),
    artifacts: z
      .array(
        z.strictObject({
          id: teamIdSchema,
          teamArtifactId: teamUuidSchema,
          name: teamText(240),
          mediaType: teamText(128),
          size: z
            .number()
            .int()
            .min(0)
            .max(8 * 1024 * 1024),
          sha256: digest,
          url: teamCandidateBaseInputSchema.shape.url,
          componentIds: z.array(teamIdSchema).min(1).max(16),
        }),
      )
      .min(1)
      .max(16),
  })
  .superRefine((value, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    const components = new Map(value.components.map((item) => [item.id, item]));
    const artifacts = new Map(value.artifacts.map((item) => [item.id, item]));
    if (
      components.size !== value.components.length ||
      artifacts.size !== value.artifacts.length ||
      new Set(value.artifacts.map((item) => item.teamArtifactId)).size !== value.artifacts.length
    )
      issue(
        'Composition component, original artifact and team artifact identities must be unique.',
      );
    for (const component of value.components) {
      if (
        new Set(component.dependsOn).size !== component.dependsOn.length ||
        new Set(component.artifacts).size !== component.artifacts.length ||
        component.dependsOn.some((id) => id === component.id || !components.has(id))
      )
        issue('Every component dependency must be included exactly once in the same composition.');
      for (const id of component.artifacts)
        if (!artifacts.get(id)?.componentIds.includes(component.id))
          issue('A component artifact must name the same component in its fixed file reference.');
    }
    for (const artifact of value.artifacts) {
      if (new Set(artifact.componentIds).size !== artifact.componentIds.length)
        issue('An artifact cannot repeat a component identity.');
      for (const id of artifact.componentIds)
        if (!components.get(id)?.artifacts.includes(artifact.id))
          issue('An artifact references a component that does not declare that file.');
    }
    const visiting = new Set<string>(),
      visited = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id)) {
        issue('Composition dependencies contain a cycle.');
        return;
      }
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dependency of components.get(id)?.dependsOn ?? []) visit(dependency);
      visiting.delete(id);
      visited.add(id);
    };
    for (const id of components.keys()) visit(id);
  });
export type TeamCandidateComposition = z.infer<typeof teamCandidateCompositionSchema>;
export const teamCandidateReferenceInputSchema = teamCandidateBaseInputSchema.extend({
  composition: teamCandidateCompositionSchema.optional(),
});
export const teamCandidateReferenceSchema = teamCandidateReferenceInputSchema.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  trust: z.literal('member-supplied-reference'),
});
export type TeamCandidateReference = z.infer<typeof teamCandidateReferenceSchema>;
export const teamDecisionInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('requirement'),
    requirementRevision: z.number().int().min(1),
    questionId: teamIdSchema,
    question: teamText(2048),
    answer: teamText(4096),
    reason: teamText(4096),
  }),
  z.strictObject({
    kind: z.literal('candidate'),
    requirementRevision: z.number().int().min(1),
    candidate: teamCandidateSelectionSchema,
    verdict: z.enum(['accepted', 'needs-work', 'inconclusive']),
    reason: teamText(4096),
  }),
  z.strictObject({
    kind: z.literal('acceptance'),
    requirementRevision: z.number().int().min(1),
    candidate: teamCandidateSelectionSchema,
    acceptanceId: teamIdSchema,
    verdict: z.enum(['accepted', 'needs-work', 'inconclusive']),
    reason: teamText(4096),
  }),
]);
export const teamFeedbackInputSchema = z.strictObject({
  requirementRevision: z.number().int().min(1),
  candidate: teamCandidateSelectionSchema.optional(),
  text: teamText(8192),
});
export const teamEventSelectionSchema = z.strictObject({
  id: teamUuidSchema,
  digest,
});
export type TeamEventSelection = z.infer<typeof teamEventSelectionSchema>;
export const teamResponsibilityInputSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('claim'), reason: teamText(4096) }),
  z.strictObject({
    action: z.literal('offer'),
    toMemberId: teamIdSchema,
    reason: teamText(4096),
  }),
  z.strictObject({
    action: z.literal('accept'),
    offer: teamEventSelectionSchema,
    reason: teamText(4096),
  }),
  z.strictObject({
    action: z.literal('cancel'),
    offer: teamEventSelectionSchema,
    reason: teamText(4096),
  }),
  z.strictObject({ action: z.literal('release'), reason: teamText(4096) }),
]);
export type TeamResponsibilityInput = z.infer<typeof teamResponsibilityInputSchema>;
const teamResponsibilityDataSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('claim'), reason: teamText(4096) }),
  z.strictObject({
    action: z.literal('offer'),
    from: teamActorSchema,
    to: teamActorSchema,
    reason: teamText(4096),
  }),
  z.strictObject({
    action: z.literal('accept'),
    offer: teamEventSelectionSchema,
    reason: teamText(4096),
  }),
  z.strictObject({
    action: z.literal('cancel'),
    offer: teamEventSelectionSchema,
    reason: teamText(4096),
  }),
  z.strictObject({ action: z.literal('release'), reason: teamText(4096) }),
]);
export const teamResponsibilityStateSchema = z.strictObject({
  owner: teamActorSchema.nullable(),
  pendingHandoff: z
    .strictObject({
      id: teamUuidSchema,
      digest,
      from: teamActorSchema,
      to: teamActorSchema,
      reason: teamText(4096),
      createdAt: z.string().datetime(),
    })
    .nullable(),
  lastEvent: teamEventSelectionSchema.nullable(),
});
export type TeamResponsibilityState = z.infer<typeof teamResponsibilityStateSchema>;
export const teamResponsibilityViewSchema = z.strictObject({
  requirementId: teamIdSchema,
  revision: z.number().int().min(1),
  contentRevision: z.number().int().min(1),
  responsibility: teamResponsibilityStateSchema,
});
export type TeamResponsibilityView = z.infer<typeof teamResponsibilityViewSchema>;
export const teamFeedbackHandlingInputSchema = z
  .strictObject({
    feedback: teamEventSelectionSchema,
    state: z.enum(['received', 'working', 'addressed', 'declined']),
    summary: teamText(4096),
    candidate: teamCandidateSelectionSchema.optional(),
  })
  .superRefine((value, context) => {
    if (value.state === 'addressed' && value.candidate === undefined)
      context.addIssue({
        code: 'custom',
        path: ['candidate'],
        message: 'Addressed feedback requires an exact candidate reference',
      });
  });
export type TeamFeedbackHandlingInput = z.infer<typeof teamFeedbackHandlingInputSchema>;
const teamMutation = z.strictObject({
  requestId: teamUuidSchema,
  expectedRevision: z.number().int().min(1),
});
export const teamRequirementCreateSchema = z.strictObject({
  requestId: teamUuidSchema,
  requirement: teamRequirementInputSchema,
});
export const teamRequirementRevisionSchema = teamMutation.extend({
  content: teamRequirementContentSchema,
  reason: teamText(4096),
});
export const teamCandidateSaveSchema = teamMutation.extend({
  candidate: teamCandidateReferenceInputSchema,
});
export const teamDecisionSaveSchema = teamMutation.extend({ decision: teamDecisionInputSchema });
export const teamFeedbackSaveSchema = teamMutation.extend({ feedback: teamFeedbackInputSchema });
export const teamResponsibilitySaveSchema = teamMutation.extend({
  responsibility: teamResponsibilityInputSchema,
});
export type TeamResponsibilitySave = z.infer<typeof teamResponsibilitySaveSchema>;
export const teamFeedbackHandlingSaveSchema = teamMutation.extend({
  handling: teamFeedbackHandlingInputSchema,
});
export type TeamFeedbackHandlingSave = z.infer<typeof teamFeedbackHandlingSaveSchema>;
export const teamEventKindSchema = z.enum([
  'created',
  'revised',
  'candidate',
  'decision',
  'feedback',
  'responsibility',
  'feedback-handling',
]);
export type TeamEventKind = z.infer<typeof teamEventKindSchema>;
const teamEventBase = z.strictObject({
  id: teamUuidSchema,
  sequence: z.number().int().min(1),
  requirementRevision: z.number().int().min(1),
  actor: teamActorSchema,
  createdAt: z.string().datetime(),
});
const teamContentChangeSchema = z.strictObject({
  content: teamRequirementContentSchema,
  reason: teamText(4096),
});
export const teamEventSchema = z.discriminatedUnion('kind', [
  teamEventBase.extend({ kind: z.literal('created'), data: teamContentChangeSchema }),
  teamEventBase.extend({ kind: z.literal('revised'), data: teamContentChangeSchema }),
  teamEventBase.extend({ kind: z.literal('candidate'), data: teamCandidateReferenceSchema }),
  teamEventBase.extend({ kind: z.literal('decision'), data: teamDecisionInputSchema }),
  teamEventBase.extend({ kind: z.literal('feedback'), data: teamFeedbackInputSchema }),
  teamEventBase.extend({ kind: z.literal('responsibility'), data: teamResponsibilityDataSchema }),
  teamEventBase.extend({
    kind: z.literal('feedback-handling'),
    data: teamFeedbackHandlingInputSchema,
  }),
]);
export type TeamEvent = z.infer<typeof teamEventSchema>;
export const teamCandidateReviewSchema = z.strictObject({
  requirementRevision: z.number().int().positive(),
  appliesToCurrentRequirement: z.boolean(),
  state: z.enum(['pending', 'accepted', 'needs-work', 'inconclusive']),
  pending: z.boolean(),
  acceptedCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  items: z
    .array(
      z.strictObject({
        id: teamIdSchema,
        text: teamText(2048),
        decision: z
          .strictObject({
            id: teamUuidSchema,
            digest,
            verdict: z.enum(['accepted', 'needs-work', 'inconclusive']),
            reason: teamText(4096),
            actor: teamActorSchema,
            createdAt: z.string().datetime(),
          })
          .nullable(),
      }),
    )
    .max(128),
});
export type TeamCandidateReview = z.infer<typeof teamCandidateReviewSchema>;

const teamEventAnnotations = {
  appliesToCurrentRequirement: z.boolean(),
  supersededBy: teamUuidSchema.nullable(),
};
export const teamEventViewSchema = z.discriminatedUnion('kind', [
  teamEventBase.extend({
    kind: z.literal('created'),
    data: teamContentChangeSchema,
    ...teamEventAnnotations,
  }),
  teamEventBase.extend({
    kind: z.literal('revised'),
    data: teamContentChangeSchema,
    ...teamEventAnnotations,
  }),
  teamEventBase.extend({
    kind: z.literal('candidate'),
    data: teamCandidateReferenceSchema,
    review: teamCandidateReviewSchema.optional(),
    ...teamEventAnnotations,
  }),
  teamEventBase.extend({
    kind: z.literal('decision'),
    data: teamDecisionInputSchema,
    ...teamEventAnnotations,
  }),
  teamEventBase.extend({
    kind: z.literal('feedback'),
    data: teamFeedbackInputSchema,
    ...teamEventAnnotations,
  }),
  teamEventBase.extend({
    kind: z.literal('responsibility'),
    data: teamResponsibilityDataSchema,
    ...teamEventAnnotations,
  }),
  teamEventBase.extend({
    kind: z.literal('feedback-handling'),
    data: teamFeedbackHandlingInputSchema,
    ...teamEventAnnotations,
  }),
]);
export type TeamEventView = z.infer<typeof teamEventViewSchema>;
export const teamEventObservationSchema = z.strictObject({
  requirementId: teamIdSchema,
  revision: z.number().int().min(1),
  contentRevision: z.number().int().min(1),
  event: teamEventViewSchema,
  digest,
});
export type TeamEventObservation = z.infer<typeof teamEventObservationSchema>;
export const teamFeedbackHandlingViewSchema = z.strictObject({
  feedback: teamEventSelectionSchema,
  state: z.enum(['received', 'working', 'addressed', 'declined']),
  summary: teamText(4096),
  candidate: teamCandidateSelectionSchema.optional(),
  actor: teamActorSchema,
  createdAt: z.string().datetime(),
  event: teamEventSelectionSchema,
  requirementRevision: z.number().int().min(1),
  appliesToCurrentRequirement: z.boolean(),
});
export type TeamFeedbackHandlingView = z.infer<typeof teamFeedbackHandlingViewSchema>;
export const teamFeedbackHandlingListSchema = z.strictObject({
  requirementId: teamIdSchema,
  revision: z.number().int().min(1),
  contentRevision: z.number().int().min(1),
  items: z.array(teamFeedbackHandlingViewSchema),
});
export type TeamFeedbackHandlingList = z.infer<typeof teamFeedbackHandlingListSchema>;
export const teamWorkViewSchema = z.strictObject({
  requirement: teamRequirementViewSchema,
  createdBy: teamActorSchema,
  responsibility: teamResponsibilityStateSchema,
  summary: z.strictObject({
    openFeedbackCount: z.number().int().nonnegative(),
    /** The latest candidate drives the review queue; older decisions remain history. */
    pendingCandidateCount: z.number().int().nonnegative(),
    /** Acceptance progress of the newest candidate on the current revision.
     *
     * Without this the list could not tell "nobody has delivered" apart from
     * "every criterion was confirmed", so a finished requirement looked idle.
     */
    delivery: z
      .strictObject({
        candidateId: teamIdSchema,
        state: z.enum(['pending', 'accepted', 'needs-work', 'inconclusive']),
        acceptedCount: z.number().int().nonnegative(),
        totalCount: z.number().int().nonnegative(),
      })
      .nullable(),
  }),
});
export type TeamWorkView = z.infer<typeof teamWorkViewSchema>;

export const teamWorkQuerySchema = z.strictObject({
  q: z
    .string()
    .max(200)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
    .transform((value) =>
      [...new Set(value.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean))]
        .sort()
        .join(' '),
    )
    .pipe(z.string().max(200))
    .default(''),
  view: z.enum(['all', 'mine', 'created', 'unclaimed', 'review', 'feedback']).default('all'),
  project: z.union([teamUuidSchema, z.literal('unassigned')]).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(1024).optional(),
});
export type TeamWorkQuery = z.input<typeof teamWorkQuerySchema>;
export type NormalizedTeamWorkQuery = z.output<typeof teamWorkQuerySchema>;
export const teamWorkPageSchema = z
  .strictObject({
    items: z.array(teamWorkViewSchema).max(50),
    nextCursor: z.string().min(1).max(1024).nullable(),
    coverage: z.strictObject({
      scanned: z.number().int().min(0).max(200),
      complete: z.boolean(),
    }),
  })
  .refine(
    (page) =>
      page.coverage.scanned >= page.items.length &&
      page.coverage.complete === (page.nextCursor === null) &&
      (page.coverage.complete || page.coverage.scanned > 0),
    'Work page coverage must agree with its rows and make progress before continuing.',
  );
export type TeamWorkPage = z.infer<typeof teamWorkPageSchema>;

export const teamMutationReceiptSchema = z.strictObject({
  requestId: teamUuidSchema,
  requirementId: teamIdSchema,
  operation: teamEventKindSchema,
  actorId: teamIdSchema,
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().min(1),
  eventId: teamUuidSchema,
  createdAt: z.string().datetime(),
});
export type TeamMutationReceipt = z.infer<typeof teamMutationReceiptSchema>;
export type TeamMutationResult = { receipt: TeamMutationReceipt; replayed: boolean };
export interface TeamPage<T> {
  items: T[];
  nextCursor: string | null;
}

// Explicit local-to-team publication; credentials are inputs, never saved fields.
export const teamShareInputSchema = z.strictObject({
  origin: text.max(2048),
  credentialFile: text.max(4096),
  requestId: teamUuidSchema,
  requirementId: teamIdSchema.optional(),
  expectedRevision: z.number().int().min(1).safe().optional(),
  reason: teamText(4096).optional(),
  allowLoopback: z.boolean().default(false),
});
export type TeamShareInput = z.infer<typeof teamShareInputSchema>;
export const teamShareTargetSchema = z.strictObject({
  origin: text.max(2048),
  teamId: teamUuidSchema,
  memberId: teamIdSchema,
  credentialVersion: z.number().int().min(1).safe(),
});
export const teamShareRequestSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('team-requirement-share'),
  requestId: teamUuidSchema,
  taskId: id,
  workspaceId: id,
  requirementId: teamIdSchema,
  operation: z.enum(['created', 'revised']),
  target: teamShareTargetSchema,
  configDigest: digest,
  taskDigest: digest,
  previewDigest: digest,
  inputDigest: digest,
  payload: z.union([teamRequirementCreateSchema, teamRequirementRevisionSchema]),
  note: teamText(4096).optional(),
  createdAt: z.string().datetime(),
});
export type TeamShareRequest = z.infer<typeof teamShareRequestSchema>;
export const teamShareAttemptSchema = z.strictObject({
  version: z.literal(1),
  requestId: teamUuidSchema,
  taskId: id,
  finishedAt: z.string().datetime(),
  state: z.enum(['rejected', 'unknown']),
  status: z.number().int().min(100).max(599).nullable(),
  issue: text.max(4096),
});

export const teamUpdatesSelectionSchema = z.strictObject({
  limit: z.number().int().min(1).max(50).default(20),
  after: z.string().min(1).max(1024).optional(),
});
export type TeamUpdatesSelection = z.infer<typeof teamUpdatesSelectionSchema>;
// A saved source identifies an observed team event, not proof of its assertions.
export const teamFeedbackSourceSchema = z.strictObject({
  version: z.literal(1),
  origin: text.max(2048),
  teamId: teamUuidSchema,
  requirementId: teamIdSchema,
  requirementRevision: z.number().int().min(1),
  event: teamEventSelectionSchema,
  actor: teamActorSchema,
  candidate: teamCandidateSelectionSchema.optional(),
});
export type TeamFeedbackSource = z.infer<typeof teamFeedbackSourceSchema>;
export const teamConnectionInputSchema = z.strictObject({
  id: teamUuidSchema,
  name: teamLabel,
  origin: text.max(2048),
  credentialFile: text.max(4096),
  allowLoopback: z.boolean().default(false),
});
export type TeamConnectionInput = z.infer<typeof teamConnectionInputSchema>;
export const teamLinkInputSchema = z.strictObject({
  id: teamUuidSchema,
  connectionId: teamUuidSchema,
  requirementId: teamIdSchema,
  taskId: id,
  mode: z.enum(['existing', 'create']),
  sources: z.array(id).min(1).max(MAX_SOURCES).optional(),
});
export type TeamLinkInput = z.infer<typeof teamLinkInputSchema>;
export const teamCandidatePublicationInputSchema = z.strictObject({
  requestId: teamUuidSchema,
  linkId: teamUuidSchema,
  candidate: z.strictObject({
    id: candidateUuid,
    digest,
    component: id,
    components: z.array(id).min(1).max(16).optional(),
    observation: z.strictObject({ id: candidateUuid, digest }).optional(),
  }),
  url: teamCandidateReferenceInputSchema.shape.url,
  verification: verificationSelectionSchema.optional(),
  composition: teamCandidateCompositionSchema.optional(),
  summary: teamText(4096).optional(),
});
export type TeamCandidatePublicationInput = z.infer<typeof teamCandidatePublicationInputSchema>;
export const teamFeedbackAdoptionInputSchema = z.strictObject({
  id: teamUuidSchema,
  linkId: teamUuidSchema,
  event: teamEventSelectionSchema,
  locale: z.enum(['en', 'zh-CN']).default('zh-CN'),
});
export type TeamFeedbackAdoptionInput = z.infer<typeof teamFeedbackAdoptionInputSchema>;
const teamRemoteActionBase = {
  requestId: teamUuidSchema,
  connectionId: teamUuidSchema,
  requirementId: teamIdSchema,
};
export const teamRemoteActionInputSchema = z.discriminatedUnion('operation', [
  z.strictObject({
    ...teamRemoteActionBase,
    operation: z.literal('responsibility'),
    data: teamResponsibilityInputSchema,
  }),
  z.strictObject({
    ...teamRemoteActionBase,
    operation: z.literal('feedback-handling'),
    data: teamFeedbackHandlingInputSchema,
  }),
]);
export type TeamRemoteActionInput = z.infer<typeof teamRemoteActionInputSchema>;
