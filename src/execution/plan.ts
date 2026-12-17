import { execute, type ExecutionOptions } from './index.js';
import { executionPlanSchema, hash, previewExecution, type ExecutionResult } from './model.js';

export function previewPlan(scope: string, workId: string, input: unknown) {
  const { steps, parallelism } = executionPlanSchema.parse(input);
  const ids = new Set(steps.map((s) => s.request.id));
  if (
    ids.size !== steps.length ||
    steps.some(
      (s) => s.after.some((id) => !ids.has(id)) || new Set(s.after).size !== s.after.length,
    )
  )
    throw Error('Choose distinct operation IDs and known, unique prerequisites');
  const ready = new Set<string>();
  while (ready.size < steps.length) {
    const prior = ready.size;
    for (const step of steps)
      if (step.after.every((id) => ready.has(id))) ready.add(step.request.id);
    if (ready.size === prior) throw Error('Cyclic execution prerequisites');
  }
  const planned = steps.map((s) => ({
    ...previewExecution(scope, workId, s.request),
    after: s.after,
  }));
  const digest = hash({ workId, parallelism, steps: planned.map((s) => [s.digest, s.after]) });
  return { workId, parallelism, steps: planned, digest };
}

export async function executePlan(
  scope: string,
  workId: string,
  input: unknown,
  approval: string,
  options: ExecutionOptions = {},
) {
  const plan = previewPlan(scope, workId, input);
  if (plan.digest !== approval) throw Error('Plan changed after review');
  const pending = new Map(plan.steps.map((s) => [s.request.id, s]));
  const results = new Map<string, ExecutionResult>();
  const blocked: { id: string; reason: string }[] = [];
  while (pending.size) {
    if (options.signal?.aborted) break;
    const eligible = [...pending.values()].filter((s) =>
      s.after.every((id) => results.get(id)?.state === 'completed'),
    );
    if (!eligible.length) break;
    const batch = eligible.slice(0, plan.parallelism);
    const settled = await Promise.allSettled(
      batch.map((s) => execute(scope, workId, s.request, s.digest, options)),
    );
    let advanced = false;
    for (const [index, outcome] of settled.entries()) {
      const id = batch[index]!.request.id;
      if (outcome.status === 'fulfilled' && outcome.value.state === 'conflict') continue;
      advanced = true;
      pending.delete(id);
      if (outcome.status === 'fulfilled') results.set(id, outcome.value);
      else
        blocked.push({
          id,
          reason:
            outcome.reason instanceof Error ? outcome.reason.message : 'Execution unavailable',
        });
    }
    // Contention within this batch is retried only after other work finishes.
    // External contention is returned without an unbounded wait or a replay.
    if (!advanced) {
      for (const step of batch) {
        pending.delete(step.request.id);
        blocked.push({
          id: step.request.id,
          reason: 'Unreleased resources. Resolve the original operation first.',
        });
      }
    }
  }
  for (const id of pending.keys())
    blocked.push({ id, reason: options.signal?.aborted ? 'Stopped' : 'Prerequisite incomplete' });
  return {
    workId,
    digest: plan.digest,
    results: [...results.values()],
    blocked,
    processesCompleted:
      !blocked.length && [...results.values()].every((r) => r.state === 'completed'),
  };
}
