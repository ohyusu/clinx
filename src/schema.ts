import {
  scopeRule,
  limits,
  requestedResults,
  resultConflict,
  type WorkScope,
} from './context/scope.js';
import { validPatchBases } from './patch-check.js';
import { isReviewDiff } from './answer.js';
import { z } from 'zod';
import { decide, proposalFor, scopeFor } from './context/decision.js';
import { rehearsal } from './context/rehearsal.js';
import { bytesHash, digest } from './identity.js';

export const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
export const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const Text = z.string().trim().min(1).max(4000);
const Short = Text.max(240);
const Version = z.int().nonnegative();
const Positive = z.int().positive();
export const Role = z.enum(['owner', 'contributor', 'reviewer', 'verifier', 'reader']);
export type Role = z.infer<typeof Role>;
export const Principal = z.strictObject({
  project: Id,
  actor: Id,
  roles: z.array(Role).min(1).max(5),
  epoch: Positive,
  accessLimit: z.strictObject({ work: Id, expiresAt: Positive.max(8640000000000000) }).optional(),
  projectExpiresAt: Positive.max(8640000000000000).optional(),
});
export type Principal = z.infer<typeof Principal>;
// These are selected, user-attributed excerpts. Only a holder of the original
// bytes can check the claimed document digest and line locations.
const Excerpt = z
  .string()
  .min(1)
  .max(600)
  .refine(
    (v) =>
      v === v.trim() &&
      !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(v.replace(/\t/g, '')),
    'Expected one trimmed line',
  );
const BriefItem = z
  .strictObject({
    line: Positive.max(8000),
    quote: Excerpt,
    hash: Hash,
    occurrences: Positive.max(8000),
    kind: z.enum(['requirement', 'protect', 'question', 'context']),
    answer: Excerpt.optional(),
  })
  .superRefine((row, ctx) => {
    if (bytesHash(row.quote) !== row.hash)
      ctx.addIssue({ code: 'custom', message: 'Excerpt digest mismatch' });
    if ((row.kind === 'question') !== (row.answer !== undefined))
      ctx.addIssue({
        code: 'custom',
        message: 'Only a question takes a decision and it must be answered',
      });
  });
export const Brief = z
  .strictObject({
    digest: Hash,
    readAt: Positive.max(8640000000000000),
    bytes: Positive.max(512 * 1024),
    lines: Positive.max(8000),
    omitted: Version.max(8000),
    items: z.array(BriefItem).min(1).max(24),
  })
  .superRefine((v, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: 'custom', message });
    for (const item of v.items) {
      const siblings = v.items.filter((other) => other.quote === item.quote);
      if (
        siblings.length > item.occurrences ||
        item.occurrences > v.lines ||
        siblings.some((s) => s.occurrences !== item.occurrences)
      )
        error('Inconsistent number of occurrences');
    }
    if (!v.items.some((row) => row.kind !== 'context'))
      error('Select at least one requirement, protection or answered question');
    if (
      v.items.length + v.omitted > v.lines ||
      v.items.reduce((s, row) => s + Buffer.byteLength(row.quote), v.lines - 1) > v.bytes
    )
      error('Selected content exceeds the declared extent');
    if (v.items.some((row, i) => row.line > v.lines || (i > 0 && row.line <= v.items[i - 1]!.line)))
      error('Select each line once in source order');
  });
export type Brief = z.infer<typeof Brief>;
export function bindingFor(brief: Brief, row: Brief['items'][number]) {
  return { line: row.line, binding: digest({ document: brief.digest, ...row }) };
}
export const Check = z.strictObject({
  origin: z.strictObject({ line: Positive.max(8000), binding: Hash }).optional(),
  id: Id,
  subject: z.enum([
    'web',
    'api',
    'runtime',
    'device',
    'data',
    'regression',
    'experience',
    'source',
  ]),
  when: Text,
  expect: Text,
  method: z.enum(['automated', 'review']),
  category: z.enum(['required', 'protect', 'explore']),
  source: Short.optional(),
  regression: z.strictObject({ proposal: Id, hash: Hash, revision: Hash }).optional(),
});
export type Check = z.infer<typeof Check>;
export const Combination = z.strictObject({
  id: Id,
  environment: Short,
  consumer: Short,
  data: Short,
  checks: z.array(Id).min(1).max(80),
});
const distinct = (xs: string[]) => new Set(xs).size === xs.length;
const Topic = z.enum(['allocation', 'filters']);
const CustomLine = Text.max(600);
export const RuleChoice = z.strictObject({
  topic: Topic,
  path: Id,
  option: Id,
  custom: z
    .strictObject({
      when: CustomLine,
      expect: CustomLine,
      protectWhen: CustomLine,
      protectExpect: CustomLine,
    })
    .optional(),
});
export const RuleDecision = RuleChoice.extend({ question: Short, label: Short });
export const ScopeLimit = z.enum(limits);
export const RequestedResult = z.enum(requestedResults);
// Keep historical reads independent of the current intent interpreter. The
// immutable work record and the revision receipt carry the agreed result.
export const StoredGoal = z
  .strictObject({
    title: Short,
    detail: Text,
    limit: ScopeLimit.optional(),
    result: RequestedResult.optional(),
    decision: RuleDecision.optional(),
    pendingRule: z.strictObject({ topic: Topic, question: Short }).optional(),
    brief: Brief.optional(),
    finish: z.enum(['diagnosis', 'change', 'preview', 'release', 'improvement']),
    restrictions: z.array(Short).max(40),
    checks: z.array(Check).min(1).max(80),
    combinations: z.array(Combination).min(1).max(32),
    reviewer: Id.nullable(),
    executor: Id,
    freshnessSeconds: Positive.max(2592000),
    independent: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (!distinct(v.checks.map((c) => c.id)) || !distinct(v.combinations.map((c) => c.id)))
      problem('IDs must be unique within their collection');
    const ruleChecks = v.checks.filter((c) => c.id.startsWith('rule-'));
    if (v.decision) {
      try {
        const expected = decide(v.decision);
        if (
          v.pendingRule ||
          digest(expected.decision) !== digest(v.decision) ||
          ruleChecks.length !== expected.checks.length ||
          expected.checks.some((c) => {
            const actual = ruleChecks.find((row) => row.id === c.id);
            return !actual || digest(actual) !== digest(c);
          })
        )
          problem('采用的规则与检查不一致，请重新选择规则或明确移除选择。');
      } catch {
        problem('规则无效，请检查选项、路径与自定内容。');
      }
    } else if (ruleChecks.length) problem('Checks starting with rule- require an adopted rule');
    if (v.pendingRule && rehearsal(v.pendingRule.topic).question !== v.pendingRule.question)
      problem('Pending trial does not match the suggested question');
    const cited = new Set<number>();
    for (const check of v.checks) {
      const ref = check.origin;
      if (!ref) continue;
      const row = v.brief?.items.find((r) => r.line === ref.line);
      if (
        !v.brief ||
        !row ||
        row.kind === 'context' ||
        check.regression ||
        ref.binding !== bindingFor(v.brief, row).binding
      )
        problem(
          'An excerpt must refer to the selected requirement or decision on this document version',
        );
      else if (check.category !== (row.kind === 'protect' ? 'protect' : 'required'))
        problem('Preserve the selected requirement or protection when editing its check');
      else cited.add(ref.line);
    }
    if (v.brief?.items.some((r) => r.kind !== 'context' && !cited.has(r.line)))
      problem('Every adopted requirement or decision needs a linked check');
    const byId = new Map(v.checks.map((c) => [c.id, c]));
    const covered = new Set<string>();
    let cells = 0;
    for (const group of v.combinations) {
      if (!distinct(group.checks) || group.checks.some((id) => !byId.has(id)))
        problem('A combination contains duplicate or unknown checks');
      cells += group.checks.length;
      for (const id of group.checks) covered.add(id);
    }
    if (cells > 256) problem('At most 256 check combinations');
    if (v.checks.some((c) => !covered.has(c.id))) problem('Unassigned check');
    if (v.checks.every((c) => c.category === 'explore')) problem('Specify a mandatory check');
    if (v.independent && v.reviewer === v.executor)
      problem('The executor cannot be their own independent reviewer');
  });
export const Goal = StoredGoal.superRefine((v, ctx) => {
  const problem = (message: string) => ctx.addIssue({ code: 'custom', message });
  const conflict = resultConflict(v);
  if (conflict) problem(conflict);
  const scope = scopeFor({ detail: v.detail, limit: v.limit, result: v.result });
  if (scope.outcome === 'patch' && !['diagnosis', 'change'].includes(v.finish))
    problem('仅准备补丁时不可选择自动预览或发布。');
  if (scope.outcome === 'explanation' && v.finish !== 'diagnosis')
    problem('目标明确要求只读。请保持调查范围或修订原始目标。');
  const topic = v.decision?.topic ?? v.pendingRule?.topic;
  if (topic && (scopeFor(v).outcome !== 'delivery' || proposalFor(v.detail) !== topic))
    problem('这道试算已不适用。请移除旧选择或排除问题，并重新核对验收项。');
});
export type Goal = z.infer<typeof Goal>;
export const ResolvedScope = z.union([
  z.strictObject({
    outcome: z.literal('explanation'),
    edit: z.literal('none'),
    run: z.enum(['none', 'local-tests', 'reproduce']),
  }),
  z.strictObject({
    outcome: z.literal('patch'),
    edit: z.literal('workspace'),
    run: z.literal('none'),
  }),
  z.strictObject({
    outcome: z.literal('patch'),
    edit: z.literal('proposal'),
    run: z.literal('none'),
    explain: z.literal(true).optional(),
  }),
  z.strictObject({
    outcome: z.literal('delivery'),
    edit: z.literal('workspace'),
    run: z.literal('verify'),
  }),
]);
export const Agreement = z.strictObject({
  rev: Positive,
  event: Positive,
  rule: z.string().regex(/^scope-v[1-9][0-9]{0,6}$/),
  source: Hash,
  scope: ResolvedScope,
  seal: Hash,
});
export type Agreement = z.infer<typeof Agreement>;
export function agree(
  project: string,
  work: string,
  rev: number,
  event: number,
  goal: Goal,
): Agreement {
  const data = {
    rev,
    event,
    rule: scopeRule,
    source: digest(goal),
    scope: ResolvedScope.parse(scopeFor(goal)),
  };
  return { ...data, seal: digest({ project, work, ...data }) };
}
// A content check is not proof of authority. Only the workspace creates the
// agreement, with a durable receipt in the same transaction as open or revise.
export function boundAgreement(
  project: string,
  work: string,
  goal: Goal,
  rev: number,
  event: number,
  a: Agreement,
) {
  const { seal, ...data } = a;
  const s = a.scope;
  if (goal.result === 'both' && !(s.outcome === 'patch' && s.edit === 'proposal' && s.explain))
    return false;
  if (goal.result === 'patch' && !(s.outcome === 'patch' && s.edit === 'proposal' && !s.explain))
    return false;
  if (goal.result === 'explanation' && s.outcome !== 'explanation') return false;
  if (goal.finish === 'diagnosis' && s.outcome !== 'explanation') return false;
  if (goal.limit === 'read' && (s.edit !== 'none' || s.run !== 'none')) return false;
  if (goal.limit === 'tests' && (s.edit !== 'none' || s.run === 'reproduce')) return false;
  if (
    (goal.limit === 'patch' || goal.limit === 'patch-text') &&
    (s.run !== 'none' || (goal.limit === 'patch-text' && s.edit === 'workspace'))
  )
    return false;
  return (
    a.rev === rev &&
    a.event === event &&
    a.source === digest(goal) &&
    seal === digest({ project, work, ...data })
  );
}
export const Component = z.strictObject({ id: Id, source: Hash, artifact: Hash, recipe: Hash });
export type Component = z.infer<typeof Component>;
export const Candidate = z
  .strictObject({
    label: Short,
    components: z.array(Component).min(1).max(64),
    configuration: Hash,
    summary: Text,
    preview: z
      .string()
      .url()
      .max(1500)
      .refine((v) => {
        try {
          const u = new URL(v);
          return (
            !u.username &&
            !u.password &&
            !u.search &&
            !u.hash &&
            (u.protocol === 'https:' ||
              (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
          );
        } catch {
          return false;
        }
      })
      .optional(),
  })
  .refine((c) => distinct(c.components.map((x) => x.id)), 'Duplicate component');
export type Candidate = z.infer<typeof Candidate>;
export const Cell = z.strictObject({ combination: Id, check: Id });
// A projection of one reviewed browser observation. Query values, new keys,
// response bodies and DOM values must stay outside the work history.
const ParameterName = z.string().regex(/^(?:[A-Za-z_][A-Za-z0-9_.-]{0,47}|#[1-9][0-9]{0,2})$/);
const ValueKind = z.enum(['null', 'boolean', 'number', 'string', 'array', 'object', 'missing']);
export const ConsumerTrace = z.strictObject({
  selection: z.enum(['retained', 'changed', 'unavailable', 'unchecked']),
  requireSelection: z.literal(true).optional(),
  request: z.enum(['matched', 'different', 'absent', 'ambiguous', 'unknown']),
  missing: z.array(ParameterName).max(8),
  changed: z.array(ParameterName).max(8),
  extra: z.int().nonnegative(),
  status: z.int().min(100).max(599).nullable(),
  response: z.enum(['matched', 'different', 'unknown', 'unchecked']),
  responseIssue: z
    .union([
      z.literal('invalid-json'),
      z
        .strictObject({
          index: Positive.max(50),
          field: z
            .string()
            .regex(/^[a-zA-Z0-9_.-]{1,80}$/)
            .optional(),
          expected: ValueKind,
          received: ValueKind,
          length: z.enum(['longer', 'shorter']).optional(),
        })
        .refine(
          (issue) =>
            issue.length === undefined ||
            (issue.expected === 'array' && issue.received === 'array'),
          'Only arrays have a length mismatch',
        ),
    ])
    .optional(),
  render: z.enum(['matched', 'different', 'unknown']),
  renderIssue: Positive.max(50).optional(),
  outcome: z.enum(['matched', 'different', 'skipped', 'unknown']).optional(),
  direct: Id.optional(),
});
export type ConsumerTrace = z.infer<typeof ConsumerTrace>;
export const Observation = z.strictObject({
  ...Cell.shape,
  consumer: ConsumerTrace.optional(),
  operator: z.enum(['human', 'assisted', 'agent']).optional(),
  outcome: z.enum(['pass', 'fail', 'unknown']),
  actual: Text,
  reference: Hash,
  observedAt: Positive,
  route: Short,
  loaded: z.array(z.strictObject({ id: Id, artifact: Hash })).max(64),
});
export type Observation = z.infer<typeof Observation>;
export const Finding = z
  .strictObject({
    ...Observation.shape,
    producer: Id,
    method: z.enum(['note', 'automated', 'review']),
    event: Positive,
    rev: Positive,
    candidate: Hash,
    window: Positive,
    policy: Hash,
  })
  .refine(
    (f) => !f.consumer || f.method === 'automated',
    'Only automated checks can record browser details',
  )
  .refine(
    (f) => f.operator === undefined || f.method === 'review',
    'Only a review can carry a declared operator',
  );
export type Finding = z.infer<typeof Finding>;
export const Opinion = z.strictObject({
  ...Cell.shape,
  cellEvidence: Hash.optional(),
  stance: z.enum(['accept', 'reject']),
  reason: Text,
});
export type Opinion = z.infer<typeof Opinion>;
const replayLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      (line) =>
        line.trim().length > 0 &&
        line === line.trim() &&
        !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029\u200b\ufeff]/u.test(line),
      'Use one trimmed line of visible text',
    );
export const Reproduction = z.strictObject({
  before: replayLine(600),
  steps: z.array(replayLine(240)).min(1).max(8),
  after: replayLine(600),
});
export type Reproduction = z.infer<typeof Reproduction>;
const Witness = z.strictObject({ event: Positive, finding: Hash });
// Only a short, reviewed series of named actions on an identified standalone
// delivery. Never turn prose, coordinates or arbitrary selectors into actions.
export const SceneControl = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('button'), name: replayLine(160) }),
  z
    .strictObject({
      kind: z.literal('select'),
      name: replayLine(72),
      selected: replayLine(72),
      option: replayLine(72),
    })
    .refine((s) => s.selected !== s.option, 'Select a different option'),
  z.strictObject({ kind: z.literal('checkbox'), name: replayLine(160), checked: z.boolean() }),
]);
export type SceneControl = z.infer<typeof SceneControl>;
export const SceneSize = z.strictObject({
  width: z.int().min(320).max(1440),
  height: z.int().min(320).max(1200),
});
export const ReviewScene = SceneSize.extend({
  event: Positive,
  component: Id,
  artifact: Hash,
  actions: z.array(SceneControl).min(1).max(8),
});
export function sceneStep(c: SceneControl) {
  if (c.kind === 'select')
    return '「' + c.name + '」从「' + c.selected + '」改为「' + c.option + '」';
  return (c.kind === 'button' ? '点击' : c.checked ? '取消勾选' : '勾选') + '「' + c.name + '」';
}
const ReportSteps = Reproduction.extend({ scene: ReviewScene.optional() }).refine(
  (r) =>
    !r.scene ||
    (r.scene.actions.length === r.steps.length &&
      r.scene.actions.every((a, i) => sceneStep(a) === r.steps[i])),
  'Review the exact sequence of named actions before reporting',
);
export const Ticket = z.strictObject({
  ...Cell.shape,
  description: Text,
  reproduction: ReportSteps.optional(),
});
const base = { requestId: Id, work: Id, expected: Version };
const submit = { ...base, rev: Positive, candidate: Hash, window: Positive };
export const artifactMaxBytes = 8 * 1024 * 1024;
export const ArtifactFormat = z.enum(['html', 'text', 'png', 'pdf', 'binary']);
export type ArtifactFormat = z.infer<typeof ArtifactFormat>;
const artifactShape = {
  component: Id,
  artifact: Hash,
  size: Positive.max(artifactMaxBytes),
  format: ArtifactFormat,
  expiresAt: Positive.max(8640000000000000),
  recipient: Id.nullable(),
};
export const ArtifactInfo = z.strictObject({
  ...artifactShape,
  project: Id,
  work: Id,
  rev: Positive,
  candidate: Hash,
  seq: Positive,
  publisher: Id,
  status: z.enum(['available', 'expired', 'inactive']),
});
export type ArtifactInfo = z.infer<typeof ArtifactInfo>;
export const ArtifactData = z.strictObject({
  info: ArtifactInfo,
  content: z
    .string()
    .min(4)
    .max(4 * Math.ceil(artifactMaxBytes / 3)),
});
export type ArtifactData = z.infer<typeof ArtifactData>;
// A response is an authored document. It neither runs a patch nor proves
// anything about an observed build. Diff bytes must survive JSON unchanged.
const Explanation = z.strictObject({
  kind: z.literal('explanation'),
  summary: Text,
  evidence: Text,
  counterevidence: Text,
  unknowns: Text,
  recheck: Text,
});
export const Answer = z.discriminatedUnion('kind', [
  Explanation,
  z
    .strictObject({
      kind: z.literal('patch'),
      explanation: Explanation.optional(),
      summary: Text,
      baseline: Text,
      diff: z
        .string()
        .min(1)
        .max(32768)
        .refine(
          isReviewDiff,
          'Expected a unified text diff with a complete hunk and at least one change',
        ),
      bases: z
        .array(z.strictObject({ path: z.string().min(1).max(1024), sha256: Hash }))
        .min(1)
        .max(32)
        .optional(),
      protected: Text,
      unverified: Text,
    })
    .refine(
      validPatchBases,
      'Supply exactly one original file fingerprint per supported path in diff order',
    ),
]);
export type Answer = z.infer<typeof Answer>;

export function matchesAnswer(scope: WorkScope, answer: Answer) {
  if (scope.outcome === 'patch' && answer.kind === 'patch')
    return Boolean(scope.explain) === Boolean(answer.explanation);
  return scope.outcome === 'explanation' && answer.kind === 'explanation';
}
const commandModel = (goal: typeof StoredGoal) =>
  z.discriminatedUnion('type', [
    z.strictObject({
      ...submit,
      ...artifactShape,
      type: z.literal('attach'),
      delivery: Candidate.optional(),
      project: Id,
      publisher: Id,
      publisherEpoch: Positive,
      recipientEpoch: Positive.nullable(),
    }),
    z.strictObject({
      ...submit,
      type: z.literal('detach'),
      event: Positive,
      component: Id,
      artifact: Hash,
      reason: Text,
    }),
    z.strictObject({
      ...base,
      type: z.literal('open'),
      expected: z.literal(0),
      goal,
      content: Candidate.optional(),
    }),
    z.strictObject({ ...base, type: z.literal('revise'), goal, reason: Text }),
    z.strictObject({ ...base, type: z.literal('reply'), rev: Positive, answer: Answer }),
    z.strictObject({ ...base, type: z.literal('claim') }),
    z.strictObject({ ...base, type: z.literal('assign'), reviewer: Id.nullable(), reason: Text }),
    z.strictObject({
      ...base,
      type: z.literal('deliver'),
      rev: Positive,
      content: Candidate,
      returnRef: z.strictObject({ key: Hash, digest: Hash }).optional(),
    }),
    z.strictObject({
      ...submit,
      type: z.literal('restart'),
      reason: Text,
      preview: Candidate.shape.preview.nullable(),
    }),
    z.strictObject({ ...submit, type: z.literal('reserve'), operation: Id, approval: Hash }),
    z.strictObject({
      ...submit,
      type: z.literal('reconcile'),
      operation: Id,
      confirmedStopped: z.literal(true),
      reason: Text,
    }),
    z.strictObject({
      ...submit,
      type: z.literal('record'),
      items: z.array(Observation).min(1).max(256),
    }),
    z.strictObject({ ...submit, type: z.literal('feedback'), issue: Ticket }),
    z.strictObject({
      ...submit,
      type: z.literal('withdraw'),
      issueId: Id,
      evidence: Hash,
      reason: Text,
    }),
    z.strictObject({
      ...submit,
      type: z.literal('close'),
      issueId: Id,
      confirmed: Witness.optional(),
      evidence: Hash,
      reason: Text,
    }),
    z.strictObject({
      ...submit,
      type: z.literal('review'),
      opinions: z.array(Opinion).min(1).max(256),
      evidence: Hash,
    }),
    z.strictObject({ ...base, type: z.literal('archive'), reason: Text }),
    z.strictObject({ ...base, type: z.literal('reopen'), reason: Text }),
  ]);
export const Command = commandModel(Goal);
export const RecordedCommand = commandModel(StoredGoal);
export type Command = z.infer<typeof Command>;
export const Work = z.strictObject({
  project: Id,
  work: Id,
  createdBy: Id,
  goal: StoredGoal,
  agreement: Agreement,
  rev: Positive,
  seq: Positive,
  window: Positive,
  assigned: Id.nullable(),
  assignment: Positive,
  candidate: Hash.nullable(),
  author: Id.nullable(),
  archived: z.boolean(),
  updatedAt: Positive,
  windowOpened: Positive,
  reply: z.strictObject({ event: Positive, by: Id, at: Positive, digest: Hash }).optional(),
  previewUpdate: z
    .strictObject({ url: Candidate.shape.preview.unwrap().nullable(), by: Id, event: Positive })
    .optional(),
  pending: z
    .strictObject({ id: Id, actor: Id, epoch: Positive, approval: Hash, at: Positive })
    .nullable(),
});
export type Work = z.infer<typeof Work>;
export const boundWork = (w: Work) =>
  !!w.agreement &&
  w.agreement.event <= w.seq &&
  w.rev <= w.agreement.event &&
  (w.rev === 1 ? w.agreement.event === 1 : w.agreement.event > 1) &&
  boundAgreement(w.project, w.work, w.goal, w.rev, w.agreement.event, w.agreement);
export const SavedWork = Work.refine(boundWork, 'The work and its saved agreement do not match');
export const Feedback = z.strictObject({
  ...Ticket.shape,
  id: Id,
  reporter: Id,
  candidate: Hash,
  rev: Positive,
  opened: Positive,
  openedAt: Positive,
  resolved: z
    .strictObject({
      kind: z.enum(['verified', 'withdrawn']),
      by: Id,
      on: Hash,
      reason: Text,
      event: Positive,
    })
    .nullable(),
});
export type Feedback = z.infer<typeof Feedback>;
export const Receipt = z
  .strictObject({
    requestId: Id,
    work: Id,
    actor: Id,
    epoch: Positive,
    retest: Witness.optional(),
    agreement: Agreement.optional(),
    seq: Positive,
    rev: Positive,
    candidate: Hash.nullable(),
    window: Positive,
    at: Positive,
    type: Id,
  })
  .refine(
    (r) => (r.type === 'close' ? !!r.retest && r.retest.event < r.seq : !r.retest),
    'Only a verified closure carries an earlier retest',
  )
  .refine(
    (r) =>
      r.type === 'open' || r.type === 'revise'
        ? !!r.agreement && r.agreement.rev === r.rev && r.agreement.event === r.seq
        : !r.agreement,
    'Only opening and revising a goal establishes its agreement',
  );
export type Receipt = z.infer<typeof Receipt>;

export function matchesHistory(
  project: string,
  work: string,
  seq: number,
  command: Command,
  receipt: Receipt,
) {
  if (
    receipt.seq !== seq ||
    receipt.work !== work ||
    command.work !== work ||
    command.requestId !== receipt.requestId ||
    command.type !== receipt.type ||
    command.expected !== seq - 1
  )
    return false;
  if (command.type !== 'open' && command.type !== 'revise') return true;
  return (
    !!receipt.agreement &&
    (command.type === 'open' ? receipt.rev === 1 && seq === 1 : receipt.rev > 1) &&
    boundAgreement(project, work, command.goal, receipt.rev, seq, receipt.agreement)
  );
}
export const FeedbackHistory = z
  .strictObject({
    project: Id,
    work: Id,
    issue: Feedback,
    criterion: Check,
    group: Combination,
    observation: Finding,
    closure: Receipt,
  })
  .refine(
    ({ work, issue, criterion, group, observation, closure }) =>
      issue.resolved?.kind === 'verified' &&
      issue.resolved.by === closure.actor &&
      issue.resolved.event === closure.seq &&
      issue.resolved.on === closure.candidate &&
      closure.work === work &&
      closure.type === 'close' &&
      closure.retest?.event === observation.event &&
      closure.retest.finding === digest(observation) &&
      observation.candidate === closure.candidate &&
      observation.rev === closure.rev &&
      observation.window === closure.window &&
      observation.check === issue.check &&
      observation.combination === issue.combination &&
      observation.event > issue.opened &&
      observation.observedAt > issue.openedAt &&
      observation.outcome === 'pass' &&
      observation.method === criterion.method &&
      group.id === issue.combination &&
      group.checks.includes(criterion.id) &&
      criterion.id === issue.check,
    'Retest history does not match its receipt or reported scope',
  );
export type FeedbackHistory = z.infer<typeof FeedbackHistory>;
export const PreparedCommand = z
  .strictObject({
    project: Id,
    via: z.enum(['manual', 'apply']),
    command: Command,
  })
  .refine(
    ({ command, via }) =>
      via === 'manual'
        ? command.type === 'record'
        : ['feedback', 'close', 'review', 'deliver', 'reply'].includes(command.type),
    'This operation requires a different submission command',
  );
export type PreparedCommand = z.infer<typeof PreparedCommand>;
export const publicSchemas = {
  Agreement,
  Answer,
  ArtifactInfo,
  ArtifactData,
  PreparedCommand,
  Ticket,
  Opinion,
  FeedbackHistory,
  Reproduction,
  Brief,
  Goal,
  Command,
  Candidate,
  Observation,
  Receipt,
  Feedback,
  Work,
  Principal,
};
