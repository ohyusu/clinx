import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import { Check, Hash, Id, Role } from '../schema.js';
import type { Connection } from '../storage/database.js';
import { verifiedTrace } from '../feedback.js';
import { Proposal, RegressionInput } from './model.js';

type Rule = NonNullable<z.infer<typeof Proposal>['regression']>;
type Input = z.infer<typeof RegressionInput>;

// Keep the failing version, the actual retest and their actors' grant epochs
// together. A subsequent role change cannot make a withdrawn source live again.
async function origin(tx: Connection, project: string, rule: Rule) {
  const trace = await verifiedTrace(tx, project, rule);
  if (!trace || trace.issue.candidate === trace.last.r.candidate) return null;
  const { first, last, issue, witness } = trace;
  const fixed = issue.resolved!;
  const receipts = [first.r, witness, last.r];
  const members = await tx.rows(
    'SELECT actor,roles,epoch,active,limited_work,expires FROM cx_members WHERE project=$1 AND actor IN ($2,$3,$4) ORDER BY actor',
    project,
    issue.reporter,
    fixed.by,
    witness.actor,
  );
  if (receipts.some((r) => !members.some((m) => m.actor === r.actor && m.epoch === r.epoch)))
    return null;
  for (const member of members) {
    if (
      member.active !== 1 ||
      (member.limited_work !== null && member.limited_work !== rule.work) ||
      (member.expires !== null && Number(member.expires) <= Date.now())
    )
      return null;
    const grants = Role.array().parse(JSON.parse(String(member.roles)));
    if (!grants.some((r) => r === 'contributor' || r === 'reviewer' || r === 'verifier'))
      return null;
  }
  return {
    scope: project,
    originTask: digest({ project, work: rule.work, revision: issue.rev }),
    failure: digest({
      project,
      work: rule.work,
      issue,
      first,
      last,
      witness,
    }),
  };
}
export async function prepareRegression(tx: Connection, project: string, input: unknown) {
  const data: Input = RegressionInput.parse(input);
  const source = await origin(tx, project, data.regression);
  ensure(
    source,
    'REGRESSION_STALE',
    'Select verified feedback on a different candidate with current participants',
    409,
  );
  ensure(data.expires > Date.now(), 'EXPIRED', 'Choose a future expiry');
  return Proposal.parse({ ...data, ...source });
}
export async function currentOrigin(tx: Connection, project: string, p: z.infer<typeof Proposal>) {
  if (!p.regression) return true;
  const source = await origin(tx, project, p.regression);
  return (
    source !== null &&
    source.originTask === p.originTask &&
    source.scope === p.scope &&
    source.failure === p.failure
  );
}
export function matches(rule: Rule, goal: string) {
  const text = goal.normalize('NFKC').toLowerCase();
  function includes(term: string) {
    let from = 0;
    // Non-Latin terms may be embedded in continuous text. Avoid matching
    // short Latin words inside unrelated identifiers.
    const word = (c: string | undefined) => !!c && /[a-z0-9_]/.test(c);
    for (;;) {
      const i = text.indexOf(term, from);
      if (i < 0) return false;
      if (
        !(word(term[0]) && word(text[i - 1])) &&
        !(word(term.at(-1)) && word(text[i + term.length]))
      )
        return true;
      from = i + 1;
    }
  }
  return rule.terms.every(includes) && !rule.exclude.some(includes);
}
export const Suggestions = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: Id,
        resource: Id,
        revision: Hash,
        expires: z.int().positive(),
        matched: z.array(z.string()),
        check: Check,
      }),
    )
    .max(3),
  truncated: z.boolean(),
});
export function suggestion(p: z.infer<typeof Proposal>, hash: string) {
  const r = p.regression!;
  return {
    id: p.id,
    resource: p.resource,
    revision: p.revision,
    expires: p.expires,
    matched: r.terms,
    check: Check.parse({
      id: 'reg-' + hash.slice(0, 24),
      subject: r.subject,
      when: r.when,
      expect: r.expect,
      category: 'protect',
      method: 'review',
      source: 'Team regression / ' + p.resource + ' / ' + p.id,
      regression: { proposal: p.id, hash, revision: p.revision },
    }),
  };
}
