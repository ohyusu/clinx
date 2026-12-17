import type { ResultsReview } from './review-results.js';

/** Navigation from bounded recorded metadata, never applicability or acceptance.
 * Also embedded in the browser: keep runtime dependencies inside this function. */
export function scenarioReviewState(
  data: Pick<ResultsReview, 'delivery' | 'scenarios'>,
  scene: { id: string; target?: unknown },
  review?: { scenario: string; decision: string; applicability: string; recordId: string } | null,
) {
  const groups = data.scenarios?.groups ?? [];
  const matches = groups.filter((group) => group.scenario.id === scene.id);
  const group = matches[0];
  const index = data.scenarios?.index;
  const linked = [...new Set(group?.linked ?? [])];
  const comparisons = group?.targetComparisons ?? [];
  let incomplete = Boolean(
    matches.length !== 1 ||
    !index ||
    index.truncated ||
    index.issues.length ||
    linked.length !== group?.linked.length,
  );
  const records: NonNullable<typeof index>['records'] = [];
  const differences: string[] = [];
  const partialTargets: string[] = [];
  for (const id of linked) {
    const candidates = index?.records.filter((record) => record.id === id) ?? [];
    const record = candidates[0];
    if (candidates.length !== 1 || record?.observation.scenario !== scene.id) {
      incomplete = true;
      continue;
    }
    records.push(record);
    const matched = comparisons.filter((comparison) => comparison.observationId === id);
    const comparison = matched[0];
    if (matched.length !== 1 || !comparison) {
      incomplete = true;
      continue;
    }
    const fields = comparison.fields ?? [];
    if (
      fields.length !== 4 ||
      new Set(fields.map((field) => field.field)).size !== 4 ||
      (comparison.state === 'same-recorded-values' && fields.some((f) => f.state !== 'same'))
    )
      incomplete = true;
    if (comparison.state === 'different-recorded-values') differences.push(id);
    else if (comparison.state === 'incomplete') partialTargets.push(id);
    else if (comparison.state !== 'same-recorded-values') incomplete = true;
    if (!['pass', 'fail', 'inconclusive'].includes(record.observation.outcome)) incomplete = true;
  }
  // Orphaned records/comparisons cannot be treated as a complete linked view.
  if (
    comparisons.some((comparison) => !linked.includes(comparison.observationId)) ||
    index?.records.some(
      (record) => record.observation.scenario === scene.id && !linked.includes(record.id),
    )
  )
    incomplete = true;
  const feedback = data.delivery.feedback.records.find(
    (record) =>
      record.report.scenario === scene.id &&
      ['open', 'investigating', 'awaiting-verification'].includes(record.recordedState),
  );
  const failures = records.filter((record) => record.observation.outcome === 'fail');
  const inconclusive = records.find((record) => record.observation.outcome === 'inconclusive');
  // Only an explicitly recorded local review, independently checked against the
  // displayed result snapshot, can change navigation. Raw failures remain below.
  const reviewed =
    !incomplete &&
    !!scene.target &&
    !data.delivery.feedback.truncated &&
    !data.delivery.feedback.issues?.length &&
    !data.delivery.feedback.records.some(
      (r) =>
        !r.report.scenario &&
        ['open', 'investigating', 'awaiting-verification'].includes(r.recordedState),
    ) &&
    review?.scenario === scene.id &&
    review.applicability === 'current' &&
    review.decision === 'accepted' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(review.recordId);
  const reason = feedback
    ? 'active-feedback'
    : reviewed
      ? 'recorded-review'
      : failures.length
        ? 'recorded-failure'
        : differences.length
          ? 'target-different'
          : !scene.target
            ? 'target-missing'
            : partialTargets.length
              ? 'target-incomplete'
              : incomplete
                ? 'observation-incomplete'
                : inconclusive
                  ? 'observation-inconclusive'
                  : !records.length
                    ? 'unobserved'
                    : 'observed';
  return {
    key: feedback
      ? 'issue'
      : reason === 'target-missing'
        ? 'target'
        : reason === 'recorded-review'
          ? 'reviewed'
          : reason === 'observed'
            ? 'observed'
            : 'pending',
    reason,
    targetMissing: !scene.target,
    feedbackId: feedback?.id ?? null,
    observationId:
      reviewed && !feedback
        ? null
        : (failures[0]?.id ??
          differences[0] ??
          partialTargets[0] ??
          inconclusive?.id ??
          records[0]?.id ??
          null),
    incomplete,
    observations: records.length,
    recordedFailures: failures.length,
    targetDifferences: differences.length,
  };
}
