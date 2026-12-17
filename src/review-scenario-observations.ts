import { evidenceIndex } from './evidence-store.js';
import { reviewScenarios } from './review-scenarios.js';
import type {
  EvidenceIndex,
  ScenarioObservationReview,
  ScenarioTargetComparison,
  TaskContract,
} from './schema.js';

function compareTarget(
  scenario: NonNullable<TaskContract['scenarios']>[number],
  record: EvidenceIndex['records'][number],
): ScenarioTargetComparison {
  const fields: ScenarioTargetComparison['fields'] = (
    ['identity', 'revision', 'environment', 'dataIdentity'] as const
  ).map((field) => {
    const declared = scenario.target?.[field] ?? null;
    const observed = record.observation.target[field] ?? null;
    return {
      field,
      declared,
      observed,
      state:
        declared === null
          ? 'missing-declaration'
          : observed === null
            ? 'missing-observation'
            : declared === observed
              ? 'same'
              : 'different',
    };
  });
  return {
    observationId: record.id,
    // A known difference remains visible even when other context is missing.
    state: fields.some((f) => f.state === 'different')
      ? 'different-recorded-values'
      : fields.some((f) => f.state !== 'same')
        ? 'incomplete'
        : 'same-recorded-values',
    fields,
  };
}

export function groupScenarioObservations(
  task: TaskContract,
  index: EvidenceIndex,
): ScenarioObservationReview {
  const scenarios = task.scenarios ?? [];
  return {
    task: { id: task.id, title: task.title },
    groups: scenarios.map((scenario) => ({
      scenario,
      linked: index.records.filter((r) => r.observation.scenario === scenario.id).map((r) => r.id),
      targetComparisons: index.records
        .filter((r) => r.observation.scenario === scenario.id)
        .map((r) => compareTarget(scenario, r)),
      // A shared condition is only a discovery hint. Never backfill a scenario,
      // relabel a former scenario, or turn an unassigned pass into coverage.
      candidates: index.records
        .filter(
          (r) =>
            !r.observation.scenario &&
            r.observation.obligations.some((id) => scenario.obligations.includes(id)),
        )
        .map((r) => r.id),
    })),
    unassigned: index.records.filter((r) => !r.observation.scenario).map((r) => r.id),
    formerScenarios: index.records
      .filter(
        (r) => r.observation.scenario && !scenarios.some((s) => s.id === r.observation.scenario),
      )
      .map((r) => r.id),
    index,
    executed: false,
    applicability: 'not-checked',
  };
}

export async function reviewScenarioObservations(root: string, id: string) {
  const before = await reviewScenarios(root, id);
  const index = await evidenceIndex(root, id);
  const after = await reviewScenarios(root, id);
  if (before.contractDigest !== after.contractDigest || before.configDigest !== after.configDigest)
    throw new Error('Task changed during scenario observation discovery; reload');
  return groupScenarioObservations(before.task, index);
}
