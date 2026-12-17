import type {
  DeliverySnapshot,
  RequirementRow,
  ReviewCapabilities,
  ReviewOverview,
} from './schema.js';

export function requirementRows(data: DeliverySnapshot): RequirementRow[] {
  return (data.task.obligations ?? []).map((condition) => {
    const selected = data.claim !== null && condition.claims.includes(data.claim);
    const assessment = selected ? data.obligations.find((o) => o.id === condition.id) : undefined;
    const runtime = data.receipt.verdict?.runtimeEvidence;
    const historicalRuntime =
      assessment?.disposition === 'unresolved' &&
      runtime?.state === 'historical' &&
      'checks' in condition &&
      condition.checks.some((id) => runtime.checks.includes(id));
    return {
      id: condition.id,
      description: condition.description,
      claims: condition.claims,
      checks: 'checks' in condition ? condition.checks : [],
      external: 'external' in condition ? condition.external : null,
      scenarios: (data.task.scenarios ?? [])
        .filter((scenario) => scenario.obligations.includes(condition.id))
        .map(({ id, title, surfaces }) => ({ id, title, surfaces })),
      selected,
      ...(historicalRuntime ? { historicalRuntime: true as const } : {}),
      disposition: assessment?.disposition ?? 'not-assessed',
      reason:
        assessment?.reason ??
        (selected
          ? 'No usable selected assessment.'
          : 'Outside the selected claim; not assessed in this view.'),
    };
  });
}

// Navigation facts derived from the same selected snapshot, never a completion
// score or a second acceptance protocol. Bounded indexes stay explicitly bounded.
export function reviewOverview(
  data: DeliverySnapshot,
  capabilities: ReviewCapabilities,
): ReviewOverview {
  const obligations = data.obligations;
  const feedback = data.feedback;
  const observations = data.evidence;
  const surfaces = { web: 0, service: 0, 'dynamic-client': 0, ios: 0, android: 0 };
  for (const scenario of data.task.scenarios ?? [])
    for (const surface of scenario.surfaces) surfaces[surface]++;
  const recordedActive = feedback.records.filter((r) =>
    ['open', 'investigating', 'awaiting-verification'].includes(r.recordedState),
  ).length;
  return {
    selectedClaim: data.claim,
    otherClaims: data.otherClaims,
    receiptState: data.receipt.state,
    decision: data.receipt.verdict?.decision ?? null,
    applicability: data.receipt.verdict?.applicability ?? null,
    plan: {
      claims: data.task.claims?.length ?? 0,
      conditions: data.task.obligations?.length ?? 0,
      selected: obligations.length,
      satisfied: obligations.filter((o) => o.disposition === 'satisfied').length,
      unsatisfied: obligations.filter((o) => o.disposition === 'unsatisfied').length,
      unresolved: obligations.filter((o) => o.disposition === 'unresolved').length,
      notAssessed: obligations.filter((o) => o.disposition === 'not-assessed').length,
    },
    scenarios: {
      declared: data.task.scenarios?.length ?? 0,
      unmapped: data.task.scenarios?.filter((s) => !s.obligations.length).length ?? 0,
      targeted: data.task.scenarios?.filter((s) => s.target !== undefined).length ?? 0,
      targetGaps: data.task.scenarios?.filter((s) => s.target === undefined).length ?? 0,
      surfaces,
    },
    observations: {
      listed: observations.records.length,
      failedAssertions: observations.records.filter((r) => r.observation.outcome === 'fail').length,
      issues: observations.issues.length,
      truncated: observations.truncated,
    },
    feedback: {
      listed: feedback.records.length,
      recordedActive,
      issues: feedback.issues.length,
      truncated: feedback.truncated,
    },
    changes: data.changes,
    suggested:
      data.changes.length > 0
        ? 'changes'
        : recordedActive || feedback.issues.length || feedback.truncated
          ? 'feedback'
          : !data.task.claims?.length
            ? 'plan'
            : data.receipt.state === 'not-selected'
              ? 'selection'
              : 'assessment',
    capabilities,
    requirements: requirementRows(data),
  };
}
