import { readNativeGoalResults } from './review-goal-results.js';
import type { CandidateUiRecord, CandidateUiProjection } from './review-candidates-ui.js';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { candidateHistory, readCandidate } from './experience-candidates.js';
import { readCandidateObservation } from './candidate-observations.js';
import { readHostTurn } from './host-turn-records.js';
import { inspectHostTurn } from './review-host-turns.js';
import {
  parseDeliveryProgress,
  readDeliveryProgress,
  assertDeliveryProgressUnchanged,
} from './delivery-progress.js';
import { readDeliveryRounds } from './delivery-cycle.js';
import { deliveryStartRequestSchema } from './schema.js';

const uuid = z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/);
export const candidateResultSelectionSchema = z
  .strictObject({
    work: uuid.optional(),
    delivery: uuid.optional(),
    candidate: uuid.optional(),
    candidateDigest: digest.optional(),
    observation: uuid.optional(),
    observationDigest: digest.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.work && value.delivery)
      ctx.addIssue({
        code: 'custom',
        message: 'Choose exact legacy work or native delivery, not both',
      });
    if (
      Boolean(value.candidate) !== Boolean(value.candidateDigest) ||
      Boolean(value.observation) !== Boolean(value.observationDigest) ||
      (value.observation && !value.candidate)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Select an exact candidate and optional observation with their digests',
      });
  });
type Ref = { id: string; digest: string };
type Selection = z.infer<typeof candidateResultSelectionSchema>;
type Pinned = Ref & { observations?: Ref[] | undefined };

/** The completed reply chooses results. Timestamps, loose prose and current
 * source fingerprints do not choose or authenticate a delivered artifact. */
async function selectedByWork(root: string, task: string, operation: string) {
  const record = await readHostTurn(root, task, operation);
  const finals = record.output?.messages.filter((message) => message.phase === 'final_answer');
  if (!finals || finals.length !== 1 || finals[0]!.truncated) return null;
  let report;
  try {
    report = parseDeliveryProgress(finals[0]!.text);
  } catch {
    return null;
  }
  if (report.version !== 3 || !report.candidates?.length) return null;
  const progress = await readDeliveryProgress(root, task, { operation, delivery: report.delivery });
  const path = `.clinx/delivery-delegations/${task}/${report.delivery}/request.json`;
  const request = deliveryStartRequestSchema.parse(
    JSON.parse((await readBounded(await boundedPath(root, path), 256 * 1024)).toString('utf8')),
  );
  if (request.taskId !== task || request.input.id !== report.delivery)
    throw new Error('Selected delivery root identity differs');
  const rounds = await readDeliveryRounds(root, request),
    selected = rounds.find((round) => round.operation === operation);
  if (!selected) throw new Error('The selected work is not a registered round of this delivery');
  if (progress.report.version !== 3 || !progress.report.candidates?.length)
    throw new Error('Candidate selection changed during progress inspection');
  return {
    references: progress.report.candidates,
    progress,
    operations: new Set(
      rounds.filter((round) => round.round <= selected.round).map((round) => round.operation),
    ),
  };
}

async function selectedByGoal(
  root: string,
  task: string,
  delivery: string,
  supplied?: Awaited<ReturnType<typeof readNativeGoalResults>> | null,
) {
  if (supplied === null) throw new Error('Native delivery results were unavailable in this review');
  const view = supplied ?? (await readNativeGoalResults(root, task, delivery));
  if (view.taskId !== task || view.delivery !== delivery)
    throw new Error('Selected native delivery identity differs');
  const refs = new Map<string, Pinned>();
  for (const selection of view.selectedResults)
    for (const reference of selection.report.candidates ?? []) {
      const existing = refs.get(reference.id);
      if (existing && existing.digest !== reference.digest)
        throw new Error('Native replies select conflicting originals for one candidate');
      const observations = new Map((existing?.observations ?? []).map((item) => [item.id, item]));
      for (const observation of reference.observations ?? []) {
        const previous = observations.get(observation.id);
        if (previous && previous.digest !== observation.digest)
          throw new Error('Native replies select conflicting runtime observation originals');
        observations.set(observation.id, observation);
      }
      if (observations.size > 8 || (!existing && refs.size >= 8))
        throw new Error('Selected native candidate references exceed this bounded read');
      refs.set(reference.id, {
        id: reference.id,
        digest: reference.digest,
        ...(observations.size ? { observations: [...observations.values()] } : {}),
      });
    }
  return { view, references: [...refs.values()] };
}
function goalSelectionIdentity(view: Awaited<ReturnType<typeof readNativeGoalResults>>) {
  return canonical({
    taskId: view.taskId,
    delivery: view.delivery,
    requestDigest: view.requestDigest,
    nativeRequestDigest: view.nativeRequestDigest,
    threadId: view.threadId,
    goalIdentityDigest: view.goalIdentityDigest,
    reports: view.selectedResults.map((item) => ({
      origin: item.origin,
      reportDigest: item.reportDigest,
      report: item.report,
    })),
  });
}

export async function reviewCandidates(
  root: string,
  task: string,
  value: Selection,
  nativeGoal?: Awaited<ReturnType<typeof readNativeGoalResults>> | null,
): Promise<CandidateUiProjection> {
  const input = candidateResultSelectionSchema.parse(value);
  const selection: { kind: 'explicit' | 'delivery' | 'none'; candidate?: Ref; issue?: string } = {
    kind: input.candidate ? 'explicit' : 'none',
  };
  const issues: string[] = [];
  let refs: Pinned[] = [],
    selected: Awaited<ReturnType<typeof selectedByWork>> = null,
    selectedGoal: Awaited<ReturnType<typeof selectedByGoal>> | null = null;
  if (input.delivery) {
    try {
      selectedGoal = await selectedByGoal(root, task, input.delivery, nativeGoal);
    } catch (error) {
      selection.issue = String(error).slice(0, 2048);
      issues.push(selection.issue);
    }
  }
  if (input.candidate) {
    selection.candidate = { id: input.candidate, digest: input.candidateDigest! };
    refs = [
      {
        ...selection.candidate,
        ...(input.observation
          ? { observations: [{ id: input.observation, digest: input.observationDigest! }] }
          : {}),
      },
    ];
  } else if (input.work) {
    try {
      selected = await selectedByWork(root, task, input.work);
      if (selected) {
        refs = selected.references;
        selection.kind = 'delivery';
        if (refs.length === 1) selection.candidate = { id: refs[0]!.id, digest: refs[0]!.digest };
      }
    } catch (error) {
      selection.issue = String(error).slice(0, 2048);
      issues.push(selection.issue);
    }
  }
  if (input.delivery && !input.candidate && selectedGoal) {
    refs = selectedGoal.references;
    if (refs.length) {
      selection.kind = 'delivery';
      if (refs.length === 1) selection.candidate = { id: refs[0]!.id, digest: refs[0]!.digest };
    }
  }
  if (input.delivery && !selectedGoal) refs = [];
  const records: CandidateUiRecord[] = [];
  for (const reference of refs) {
    try {
      const candidate = await readCandidate(root, task, reference.id);
      if (
        candidate.state !== 'available' ||
        !candidate.manifest ||
        candidate.digest !== reference.digest
      )
        throw new Error(
          'The selected candidate or its original artifacts are unavailable or changed',
        );
      const manifest = candidate.manifest,
        declaration = manifest.input;
      if (
        selectedGoal &&
        (declaration.producer.kind !== 'native-goal' ||
          declaration.producer.id !== selectedGoal.view.delivery ||
          declaration.producer.requestDigest !== selectedGoal.view.nativeRequestDigest ||
          declaration.producer.threadId !== selectedGoal.view.threadId ||
          declaration.producer.goalIdentityDigest !== selectedGoal.view.goalIdentityDigest)
      )
        throw new Error('The selected candidate is not attributed to this exact native goal');
      if (
        selected &&
        (declaration.producer.kind !== 'work' || !selected.operations.has(declaration.producer.id))
      )
        throw new Error(
          'The selected candidate is not attributed to this delivery or an earlier registered round',
        );
      let work: Ref | undefined;
      const recordIssues: string[] = [];
      if (declaration.producer.kind === 'work') {
        try {
          const original = await inspectHostTurn(root, task, declaration.producer.id);
          if (sha256(canonical(original.request)) !== declaration.producer.requestDigest)
            throw new Error('The candidate producer request changed');
          if (original.continuationBasis && !original.previousOperation?.issue)
            work = original.continuationBasis;
        } catch (error) {
          recordIssues.push(String(error).slice(0, 2048));
        }
      }
      const observations: Awaited<ReturnType<typeof readCandidateObservation>>[] = [];
      for (const ref of reference.observations ?? []) {
        try {
          const observed = await readCandidateObservation(root, task, ref.id);
          if (
            observed.state !== 'available' ||
            observed.digest !== ref.digest ||
            !observed.manifest ||
            canonical(observed.manifest.input.candidate) !==
              canonical({ id: reference.id, digest: reference.digest })
          )
            throw new Error(
              'The selected runtime observation is unavailable, changed or belongs to another candidate',
            );
          observations.push(observed);
        } catch (error) {
          recordIssues.push(String(error).slice(0, 2048));
        }
      }
      for (let index = observations.length - 1; index >= 0; index--) {
        const observation = observations[index]!;
        const after = await readCandidateObservation(root, task, observation.id);
        if (after.state !== 'available' || after.digest !== observation.digest) {
          observations.splice(index, 1);
          recordIssues.push(
            'Selected runtime observation changed during inspection; its runtime relation is unknown.',
          );
        } else observations[index] = after;
      }
      const components = declaration.components.map((component) => {
        const matched = observations.filter((observation) =>
          observation.components.some((row) => row.id === component.id),
        );
        const observation = matched.length === 1 ? matched[0] : undefined;
        const observedComponent = observation?.components.find((row) => row.id === component.id);
        const runtime = {
          relation: observedComponent?.relation ?? ('unknown' as const),
          freshness: observation?.freshness ?? ('unknown' as const),
          ...(observation?.observedAt ? { observedAt: observation.observedAt } : {}),
          ...(observation?.expiresAt ? { expiresAt: observation.expiresAt } : {}),
          reason:
            matched.length > 1
              ? 'Multiple runtime records cover this component; no record was chosen by recency.'
              : observedComponent
                ? observedComponent.issues.join('\n')
                : 'No intact runtime observation was selected for this component.',
          ...(observation?.reference ? { reference: observation.reference } : {}),
        };
        return {
          id: component.id,
          title: component.title,
          scope: component.summary ?? '',
          entries: declaration.entries.filter((entry) => entry.components.includes(component.id)),
          runtime,
          feedback: {
            origin: {
              kind: 'candidate' as const,
              id: reference.id,
              digest: reference.digest,
              component: component.id,
              ...(runtime.reference ? { observation: runtime.reference } : {}),
            },
            ...(work ? { work } : {}),
          },
          details: {
            build: component.build,
            artifacts: component.artifacts,
            dependsOn: component.dependsOn,
            coverage: observedComponent?.coverage ?? 'incomplete',
            historicalRelation: observedComponent?.historicalRelation ?? 'unknown',
          },
        };
      });
      const after = await readCandidate(root, task, reference.id);
      if (after.state !== 'available' || after.digest !== reference.digest)
        throw new Error('Candidate changed during result inspection');
      records.push({
        reference: { id: reference.id, digest: reference.digest },
        title: declaration.title,
        components,
        details: {
          producer: declaration.producer,
          predecessor: declaration.predecessor,
          limitations: declaration.limitations,
          createdAt: manifest.createdAt,
          trust: manifest.trust,
          acceptance: 'not-assessed',
        },
        issues: recordIssues,
      });
    } catch (error) {
      issues.push(`${reference.id}: ${String(error).slice(0, 2048)}`);
    }
  }
  if (selected) {
    try {
      await assertDeliveryProgressUnchanged(root, task, selected.progress);
    } catch (error) {
      records.length = 0;
      issues.push(String(error).slice(0, 2048));
    }
  }
  if (selectedGoal) {
    try {
      const after = await readNativeGoalResults(
        root,
        task,
        selectedGoal.view.delivery,
        selectedGoal.view.page ? { cursor: selectedGoal.view.page.cursor } : {},
      );
      if (goalSelectionIdentity(after) !== goalSelectionIdentity(selectedGoal.view))
        throw new Error('Native goal candidate selection changed during inspection; refresh');
    } catch (error) {
      records.length = 0;
      selection.issue = String(error).slice(0, 2048);
      issues.push(selection.issue);
    }
  }
  // Saved candidates are navigable independently of a native work report. They
  // do not enter the selected, artifact-checked result collection until chosen.
  const history = input.work || input.delivery ? undefined : await candidateHistory(root, task);
  if (history) issues.push(...history.issues.map((issue) => `${issue.path}: ${issue.error}`));
  return {
    selection,
    records,
    ...(history ? { history: history.records } : {}),
    issues,
    truncated: history?.truncated ?? false,
  };
}
