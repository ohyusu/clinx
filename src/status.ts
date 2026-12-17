import type { Goal, Principal, Work } from './schema.js';
import { Goal as GoalSchema, Hash } from './schema.js';
import { Suggestions } from './evaluation/regression.js';
import { ensure } from './identity.js';
import type { Assessment } from './inspect.js';
import { excerptChecks } from './context/requirements.js';
import { decide, type Choice } from './context/decision.js';
import type { Result } from './verify.js';

export function draftGoal(a: Assessment, u: Principal, personal: boolean, choice?: Choice): Goal {
  ensure(
    !choice || a.trial?.topic === choice.topic,
    'RULE_TOPIC',
    '该试算与目标不符，请先检查目标和适用的选项。',
  );
  const adoption = choice ? decide(choice) : undefined;
  // Keep all explicitly requested behavior in the draft, including the
  // counterexample that would disprove it. Excerpts remain authoritative.
  const mandatory = new Set(
    a.trial?.topic === 'allocation'
      ? ['booking-counterexample']
      : a.trial?.topic === 'filters'
        ? ['pagination-counterexample']
        : [],
  );
  const cited = a.brief ? excerptChecks(a.brief) : [];
  const direct = new Set(a.directCases ?? []);
  const examples = a.brief
    ? [
        ...a.cases.filter((c) => direct.has(c.id)),
        ...a.cases.filter((c) => !direct.has(c.id) && c.kind !== 'positive').slice(0, 6),
      ]
    : a.cases;
  const proposed = [
    ...cited,
    ...examples.map((c, i) => ({
      id: 'case-' + (i + 1),
      subject: 'experience',
      method: 'review',
      category:
        a.brief && !direct.has(c.id)
          ? 'explore'
          : c.kind === 'positive' || mandatory.has(c.id)
            ? 'required'
            : c.kind === 'neighbor' || c.id === 'booking-reply'
              ? 'protect'
              : 'explore',
      when: c.when,
      expect: c.expect,
      source: 'Proposed from the request. Confirm before adopting.',
    })),
    ...(adoption?.checks ?? []),
  ];
  return GoalSchema.parse({
    ...(adoption
      ? { decision: adoption.decision }
      : a.trial
        ? { pendingRule: { topic: a.trial.topic, question: a.trial.question } }
        : {}),
    ...(a.brief ? { brief: a.brief } : {}),
    detail: a.goal,
    ...(a.result ? { result: a.result } : {}),
    ...(a.goalSource === 'selection' && a.intent.scope.outcome === 'explanation'
      ? { limit: 'read' }
      : a.limit
        ? { limit: a.limit }
        : {}),
    title: [...a.goal].slice(0, 100).join(''),
    finish: a.intent.finish,
    restrictions: a.intent.restrictions,
    executor: u.actor,
    reviewer: personal ? u.actor : null,
    freshnessSeconds: 86400,
    independent: !personal,
    checks: proposed,
    combinations: [
      {
        id: 'primary',
        environment: 'local',
        consumer: 'user',
        data: 'personal-test',
        checks: proposed.map((c) => c.id),
      },
    ],
  });
}
export function addRegressions(goal: Goal, selected: string[], input: unknown): Goal {
  const { items } = Suggestions.parse(input);
  const picks = Hash.array()
    .min(1)
    .max(3)
    .parse(selected)
    .map((hash) => {
      const item = items.find((i) => i.check.regression?.hash === hash);
      ensure(
        item &&
          item.check.regression?.revision === item.revision &&
          item.check.regression.proposal === item.id &&
          item.check.category === 'protect' &&
          item.check.method === 'review' &&
          item.expires > Date.now(),
        'REGRESSION_STALE',
        'Run evaluate suggest again and check the exact proposal',
        409,
      );
      return item.check;
    });
  return GoalSchema.parse({
    ...goal,
    checks: [...goal.checks, ...picks],
    combinations: goal.combinations.map((c) => ({
      ...c,
      checks: [...c.checks, ...picks.map((p) => p.id)],
    })),
  });
}
export const guidance: Record<Result['action'], string> = {
  'lookup-original':
    'Inspect the original in-flight or interrupted operation. Do not send it again.',
  archived: 'Archived. Reopen deliberately to resume.',
  'read-answer': 'Read the submitted response and its limits. It is not an accepted build.',
  explain:
    'Return the evidence, counterevidence, uncertainties and a way to check the explanation. Do not repair.',
  'prepare-patch':
    'Return the baseline, diff and protected behavior. Explicitly mark checks as unrun.',
  deliver: 'Prepare a candidate from the intended sources and artifacts.',
  'investigate-conflict': 'Reproduce contradictory findings under controlled conditions.',
  'trace-both':
    'Check both results. The browser did not send the expected request and the paired direct check failed. Retest each path.',
  'trace-service': 'Check the actual service, its inputs and the order of operations.',
  'trace-response':
    'Check the response received by the browser against the declared service contract.',
  'trace-selection': 'Check where the page changed the selected filter.',
  'trace-outcome': 'Check which item the page opens after the verified request and rendered list.',
  'trace-render': 'Check how the page displays the verified response fields.',
  'check-page':
    'Compare the page with its expected behavior. No specific request failure has been established.',
  'trace-client': 'Inspect the browser request and the script actually loaded.',
  reproduce: 'Reproduce the failing behavior before changing the plan.',
  'finish-reading': 'Results incomplete. Recover missing observations before review.',
  'check-components': 'Check the routing and loaded components before modifying code.',
  'resolve-rule':
    'Revise the goal to choose a rule or dismiss the unrelated question before delegating or accepting.',
  'collect-evidence': 'Collect observations for the outstanding checks.',
  'retest-feedback': 'Retest and confirm the reported behavior.',
  'address-review': 'Address the reviewer’s concerns.',
  accepted: 'Accepted for this goal and version only.',
  'assign-review': 'An eligible reviewer can claim this work.',
  review: 'Review the current evidence and decide each item.',
  'await-review': 'Awaiting the assigned reviewer.',
};
export function ref(w: Work) {
  return { work: w.work, expected: w.seq, rev: w.rev, candidate: w.candidate, window: w.window };
}
