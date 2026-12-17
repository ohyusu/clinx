import { ResolvedScope, matchesAnswer, SavedWork } from './schema.js';
import { z } from 'zod';
import { readReturn, returnKey, packageReturn } from './return.js';
import { digest, ensure, Fault } from './identity.js';
import {
  Answer,
  Candidate,
  Cell,
  Check,
  Command,
  Feedback,
  Finding,
  Hash,
  Id,
  Observation,
  Opinion,
  PreparedCommand,
  Text,
  Ticket,
} from './schema.js';
import { candidateId, goalId, matchesRetestBuild } from './verify.js';

const point = z.object({
  ...Cell.shape,
  criterion: Check,
  state: z.enum(['pass', 'fail', 'unknown', 'conflict']),
  facts: z.array(Finding).max(2048),
  cellEvidence: Hash.optional(),
});
const snapshot = z.object({
  work: SavedWork,
  scope: ResolvedScope,
  content: Candidate.nullable(),
  cells: z.array(point).min(1).max(256),
  issues: z.array(
    Feedback.extend({
      retest: z.object({
        state: z.string(),
        event: z.int().positive().optional(),
        candidate: Hash.nullable(),
        factIndex: z.int().nonnegative().optional(),
        finding: Hash.optional(),
      }),
    }),
  ),
  mayReview: z.boolean(),
  complete: z.boolean(),
  evidence: Hash,
});
const key = (v: z.infer<typeof Cell>) => v.combination + '/' + v.check;
const closeInput = z.strictObject({ issueId: Id, reason: Text, event: z.int().positive() });
type Action = 'reply' | 'deliver' | 'manual' | 'feedback' | 'close' | 'review';

// Work only from the view the person inspected. Never refresh evidence under
// an existing decision, submit on their behalf or invent observed facts.
export function prepareCommand(
  from: unknown,
  requestId: string,
  operation: Action,
  data: unknown,
  project?: string,
) {
  const view = snapshot.parse(from);
  ensure(
    digest(view.scope) === digest(view.work.agreement.scope),
    'SCOPE',
    'The result scope does not match the saved revision',
  );
  const { work: w, content, cells, issues, evidence } = view;
  ensure(!project || w.project === project, 'SCOPE', 'Use a view of the selected project');
  ensure(
    !w.archived && !w.pending,
    'UNAVAILABLE',
    'Reopen the work or reconcile the pending operation first',
  );
  ensure(
    (content ? candidateId(content) : null) === w.candidate,
    'MISMATCH',
    'Candidate does not match the work',
  );
  const base = { work: w.work, requestId, expected: w.seq, rev: w.rev };
  const via = operation === 'manual' ? 'manual' : 'apply';
  const prepare = (command: Command) => {
    const proposal = PreparedCommand.parse({ project: w.project, via, command });
    ensure(
      Buffer.byteLength(JSON.stringify(proposal)) <= 2 * 1024 * 1024,
      'SIZE',
      'Reduce the size of the proposed command',
    );
    return proposal;
  };
  const scope = w.agreement.scope;
  if (operation === 'reply') {
    const answer = Answer.parse(data);
    ensure(
      !w.candidate && !w.goal.pendingRule && matchesAnswer(scope, answer),
      'FINISH',
      scope.outcome === 'patch' && scope.edit === 'proposal' && scope.explain
        ? '本次需同时交回完整的解释和补丁文本。'
        : 'Choose an answer matching the current request',
    );
    return prepare({ ...base, type: 'reply', answer });
  }
  if (operation === 'deliver') {
    ensure(scope.outcome === 'delivery', 'FINISH', 'Return an answer, not a candidate');
    const bound = data && typeof data === 'object' && 'kind' in data;
    const candidate = bound ? readReturn(w, data) : Candidate.parse(data);
    ensure(
      candidateId(candidate) !== w.candidate,
      'SAME_CONTENT',
      'The current version already contains this build',
    );
    const key = bound ? returnKey(w) : null;
    return prepare({
      ...base,
      type: 'deliver',
      content: candidate,
      ...(key ? { returnRef: { key, digest: packageReturn(key, candidate).digest } } : {}),
    });
  }
  ensure(w.candidate && content, 'UNAVAILABLE', 'Deliver a version first');
  const target = { ...base, candidate: w.candidate, window: w.window };
  const indexed = new Map(cells.map((c) => [key(c), c]));
  const expected = w.goal.combinations.flatMap((g) => g.checks.map((id) => g.id + '/' + id));
  ensure(
    indexed.size === cells.length &&
      expected.length === cells.length &&
      expected.every((k) => indexed.has(k)),
    'SCOPE',
    'Read the complete check list for this work',
  );
  const lookup = (ref: z.infer<typeof Cell>) => {
    const row = indexed.get(key(ref)),
      criterion = w.goal.checks.find((c) => c.id === ref.check);
    ensure(
      row && criterion && digest(criterion) === digest(row.criterion),
      'SCOPE',
      'Use a check and combination from this version',
    );
    return row;
  };
  if (operation === 'manual') {
    const parsed = z
      .array(Observation)
      .min(1)
      .max(256)
      .safeParse(Array.isArray(data) ? data : [data]);
    if (!parsed.success) {
      const issue = parsed.error.issues.find((i) => i.path[1] === 'loaded');
      if (issue) {
        const [row, , index] = issue.path;
        const field =
          'Observation ' +
          (Number(row) + 1) +
          ' loaded' +
          (typeof index === 'number' ? '[' + index + ']' : '');
        throw new Fault(
          'INVALID',
          field +
            ' is invalid. The loaded array takes up to 64 entries shaped as {id, artifact}. Use id for the component ID and artifact for the SHA-256 of the bytes actually loaded (64 lowercase hex characters). Use [] only if no loaded identity is known. See docs/work.md.',
        );
      }
      throw parsed.error;
    }
    const items = parsed.data;
    for (const item of items) {
      ensure(!item.consumer, 'METHOD', 'Manual checks cannot supply browser details');
      ensure(
        lookup(item).criterion.method === 'review',
        'METHOD',
        'Manual observations require a declared review check',
      );
      ensure(
        item.observedAt >= w.windowOpened,
        'WINDOW',
        'Repeat the check in this observation window',
      );
      // A mismatch is valuable evidence. Preserve the supplied identities so
      // the workspace can exclude it visibly, never fill in a missing digest.
    }
    return prepare({ ...target, type: 'record', items });
  }
  if (operation === 'feedback') {
    const issue = Ticket.parse(data);
    lookup(issue);
    return prepare({ ...target, type: 'feedback', issue });
  }
  if (operation === 'close') {
    const { issueId, event, reason } = closeInput.parse(data);
    const issue = issues.find((q) => q.id === issueId);
    ensure(issue && !issue.resolved, 'ISSUE', 'Select one unresolved report');
    const row = lookup(issue),
      t = issue.retest;
    const fact = t.factIndex === undefined ? undefined : row.facts[t.factIndex];
    ensure(
      view.complete &&
        t.state === 'ready' &&
        t.event === event &&
        t.candidate === w.candidate &&
        row.state === 'pass' &&
        fact &&
        fact.event === event &&
        event > issue.opened &&
        event <= w.seq &&
        fact.observedAt > issue.openedAt &&
        fact.observedAt >= w.windowOpened &&
        fact.window === w.window &&
        fact.rev === w.rev &&
        fact.candidate === w.candidate &&
        fact.policy === goalId(w) &&
        fact.method === row.criterion.method &&
        key(fact) === key(row) &&
        fact.outcome === 'pass' &&
        matchesRetestBuild(issue, fact, content) &&
        t.finding &&
        digest(fact) === t.finding,
      'RETEST',
      'Check the exact passing observation in the latest view before confirming',
    );
    return prepare({
      ...target,
      type: 'close',
      issueId,
      evidence,
      confirmed: { event, finding: t.finding },
      reason,
    });
  }
  ensure(
    operation === 'review' && view.mayReview,
    'ASSIGNMENT',
    'Use a view from the assigned reviewer',
  );
  const choices = z
    .array(Opinion.omit({ cellEvidence: true }))
    .min(1)
    .max(256)
    .parse(data);
  ensure(
    new Set(choices.map(key)).size === choices.length,
    'DUPLICATE',
    'Choose each review item once',
  );
  const opinions = choices.map((choice) => {
    const row = lookup(choice);
    if (choice.stance === 'accept')
      ensure(
        view.complete && row.state === 'pass' && !issues.some((q) => !q.resolved),
        'MISSING_EVIDENCE',
        'Check for missing observations and outstanding reports',
      );
    if (row.criterion.category === 'explore')
      return { ...choice, cellEvidence: Hash.parse(row.cellEvidence) };
    return choice;
  });
  return prepare({ ...target, type: 'review', opinions, evidence });
}

// Only unwrap a proposal for its original project and route. The authority
// still validates the command and evidence in the same transaction as before.
export function submission(input: unknown, project: string, via: PreparedCommand['via']) {
  if (!input || typeof input !== 'object' || !('command' in input)) return Command.parse(input);
  const proposal = PreparedCommand.parse(input);
  ensure(proposal.project === project, 'SCOPE', 'This proposal belongs to a different project');
  ensure(proposal.via === via, 'METHOD', 'Submit this proposal with clinx ' + proposal.via);
  return proposal.command;
}
