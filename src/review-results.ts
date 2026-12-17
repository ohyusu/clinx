import { readNativeGoalResults } from './review-goal-results.js';
import { reviewCandidates } from './review-candidates.js';
import { reviewSelectedResults } from './review-selected-results.js';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { delivery } from './delivery.js';
import { requirementRows } from './review-overview.js';
import { groupScenarioObservations } from './review-scenario-observations.js';
import { reviewScenarios } from './review-scenarios.js';
import { reviewExecutions } from './review-execution.js';
import { reviewHostTurns } from './review-host-turns.js';
import { inspectReceiptArtifacts, receiptIndex } from './review-receipts.js';
import { fingerprintSources, openWorkspace } from './workspace.js';
import { taskBinding } from './task.js';
import { evidenceIndex } from './evidence-store.js';
import { feedbackIndex } from './feedback-store.js';
import { selectedVerificationContext } from './verification-context.js';
import { selectedWorkItemContext } from './work-items.js';
import { verificationWork } from './work-verification.js';
import {
  receiptSchema,
  scenarioSchema,
  type DeliverySnapshot,
  type ReceiptIndex,
  type ReceiptArtifacts,
  type ReviewExecutionIndex,
  type WorkItemSelection,
  type SelectedWorkItemContext,
} from './schema.js';

const operationId = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const selectionSchema = z
  .strictObject({
    work: operationId.optional(),
    delivery: operationId.optional(),
    goalCursor: z.string().min(1).max(2048).optional(),
    goalTurn: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional(),
    candidate: operationId.optional(),
    candidateDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    observation: operationId.optional(),
    observationDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    execution: operationId.optional(),
    receipt: z
      .string()
      .regex(/^\.clinx\/runs\/[a-f0-9-]{36}\/receipt\.json$/)
      .optional(),
    receiptDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    claim: scenarioSchema.shape.id.optional(),
    scenario: scenarioSchema.shape.id.optional(),
  })
  .superRefine((input, ctx) => {
    if ((input.goalCursor !== undefined || input.goalTurn !== undefined) && !input.delivery)
      ctx.addIssue({
        code: 'custom',
        message: 'A native results page or turn requires its exact delivery.',
      });
    if (input.goalCursor !== undefined && input.goalTurn !== undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'Choose one native results page or one exact turn.',
      });
    if (input.work && input.delivery)
      ctx.addIssue({
        code: 'custom',
        message: 'Choose either exact native delivery or legacy work, not both.',
      });
    if (input.execution && (input.receipt !== undefined || input.claim !== undefined))
      ctx.addIssue({
        code: 'custom',
        message:
          'An execution fixes its original receipt and claim; do not combine it with receipt or claim.',
      });
    if (input.receipt !== undefined && input.claim === undefined)
      ctx.addIssue({ code: 'custom', message: 'Select a claim explicitly with a receipt.' });
    if (input.receiptDigest && !input.receipt)
      ctx.addIssue({
        code: 'custom',
        message: 'An exact receipt digest requires its receipt path.',
      });
    if (
      Boolean(input.candidate) !== Boolean(input.candidateDigest) ||
      Boolean(input.observation) !== Boolean(input.observationDigest) ||
      (input.observation && !input.candidate)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Select exact candidate and optional observation identities with their digests.',
      });
  });

export interface ResultsServices {
  executions?: Pick<ReturnType<typeof reviewExecutions>, 'inspect'> &
    Partial<Pick<ReturnType<typeof reviewExecutions>, 'list'>>;
  hostTurns?: Pick<Awaited<ReturnType<typeof reviewHostTurns>>, 'inspect'>;
}
type Work = Awaited<ReturnType<Awaited<ReturnType<typeof reviewHostTurns>>['inspect']>>;
type Execution = Awaited<ReturnType<ReturnType<typeof reviewExecutions>['inspect']>>;
type ReceiptProof = Awaited<ReturnType<typeof readReceiptDetails>>;
type IssueScope =
  'work' | 'delivery' | 'execution' | 'receipt' | 'receipts' | 'selection' | 'recheck';
type HistoricalScenario = {
  source: 'execution' | 'work';
  id: string;
  declaration: z.infer<typeof scenarioSchema> | null;
  current: 'same' | 'changed' | 'missing' | 'not-recorded';
};

async function readReceiptDetails(root: string, taskId: string, path: string, execution?: string) {
  const details = await inspectReceiptArtifacts(root, taskId, path, execution);
  const bytes = await readBounded(await boundedPath(root, path), 256 * 1024);
  if (sha256(bytes) !== details.receiptDigest)
    throw new Error('Selected receipt changed during metadata inspection; reload');
  const receipt = receiptSchema.parse(JSON.parse(bytes.toString('utf8')));
  return {
    ...details,
    recordedSources: receipt.sources,
    checks: details.checks.map((check) => ({
      ...check,
      summary: receipt.checks.find((item) => item.id === check.id)!.summary,
    })),
  };
}

function unassessed(
  snapshot: DeliverySnapshot,
  claim: string | null,
  receipt: string | null,
  issue: string,
) {
  snapshot.claim = claim;
  snapshot.otherClaims = (snapshot.task.claims ?? []).filter((value) => value !== claim);
  snapshot.receipt = {
    path: receipt,
    state: receipt ? 'unreadable' : 'not-selected',
    verdict: null,
    issue,
  };
  snapshot.obligations = (snapshot.task.obligations ?? [])
    .filter((condition) => claim !== null && condition.claims.includes(claim))
    .map((condition) => ({
      id: condition.id,
      description: condition.description,
      kind: 'checks' in condition ? ('checks' as const) : ('external' as const),
      checks: 'checks' in condition ? condition.checks : [],
      external: 'external' in condition ? condition.external : null,
      disposition: 'not-assessed' as const,
      reason: issue,
    }));
  snapshot.next = snapshot.next.filter(
    (entry) => !['verification', 'external'].includes(entry.kind),
  );
  snapshot.next.push({ kind: 'verification', description: issue });
}

/** Explicit work links may select their latest recorded check attempt. Mere
 * timing, AI prose and unrelated receipt history never establish this link. */
export async function reviewResults(
  root: string,
  taskId: string,
  value: unknown = {},
  services: ResultsServices = {},
) {
  const input = selectionSchema.parse(value),
    before = await reviewScenarios(root, taskId);
  const issues: { scope: IssueScope; message: string }[] = [];
  const issue = (scope: IssueScope, error: unknown) => {
    const message = String(error).slice(0, 2048);
    issues.push({ scope, message });
    return message;
  };
  const executionService = services.executions ?? reviewExecutions(root);
  let work: Work | null = null,
    execution: Execution | null = null,
    hostService: ResultsServices['hostTurns'],
    proof: ReceiptProof | null = null,
    selectedReceipt = input.receipt ?? null,
    selectedClaim = input.claim ?? null,
    selectedExecution = input.execution,
    claimSource: 'explicit' | 'execution' | 'work' | 'task-default' | null = input.claim
      ? 'explicit'
      : null,
    selectionIssue: string | null = null;
  // A selected candidate is not a synonym for the latest task-level check.
  // Keep historical receipt navigation, but only bind exact explicit selections.
  const belongsToCandidate = (record: { candidate?: ReceiptArtifacts['candidate'] }) => {
    const target = record.candidate?.selection;
    return (
      !input.candidate ||
      (target?.id === input.candidate &&
        target.digest === input.candidateDigest &&
        (!input.observation ||
          (target.observation?.id === input.observation &&
            target.observation.digest === input.observationDigest)))
    );
  };
  let workChecks: {
    records: ReviewExecutionIndex['records'];
    selected: string | null;
    automatic: boolean;
    issue: string | null;
  } | null = null;
  let workCheckIdentity: string | null = null;
  const checkIndexIdentity = (index: ReviewExecutionIndex) =>
    canonical({
      records: index.records.filter((record) => record.work?.id === input.work),
      issues: index.issues,
      truncated: index.truncated,
    });
  if (input.work) {
    try {
      hostService = services.hostTurns ?? (await reviewHostTurns(root));
      work = await hostService.inspect(taskId, input.work);
    } catch (error) {
      issue('work', error);
    }
  }
  if (
    input.work &&
    work?.request.taskDigest &&
    work.turn &&
    work.state !== 'not-started' &&
    !work.continuationIssue
  ) {
    workChecks = { records: [], selected: null, automatic: false, issue: null };
    try {
      const index = await (executionService.list?.(taskId) ?? reviewExecutions(root).list(taskId));
      workCheckIdentity = checkIndexIdentity(index);
      const requestDigest = sha256(canonical(work.request));
      const candidates = index.records.filter((record) => record.work?.id === input.work);
      workChecks.records = candidates.filter((record) => record.work?.digest === requestDigest);
      if (index.truncated || index.issues.length || candidates.length !== workChecks.records.length)
        throw new Error(
          'Associated check history is incomplete or inconsistent; inspect the attempts explicitly',
        );
      const eligible = workChecks.records.filter(
        (record) => input.claim === undefined || record.claim === input.claim,
      );
      if (!input.candidate && !input.execution && !input.receipt && eligible.length) {
        if (eligible.length > 1 && eligible[0]!.createdAt === eligible[1]!.createdAt)
          throw new Error(
            'Associated check attempts have ambiguous start ordering; select one explicitly',
          );
        selectedExecution = eligible[0]!.id;
        workChecks.automatic = true;
      }
      workChecks.selected = selectedExecution ?? null;
    } catch (error) {
      workChecks.issue = String(error).slice(0, 2048);
    }
  }
  if (selectedExecution) {
    try {
      execution = await executionService.inspect(taskId, selectedExecution);
      if (
        workChecks?.automatic &&
        (execution.request.input.work?.id !== input.work ||
          execution.request.input.work?.digest !== sha256(canonical(work!.request)))
      )
        throw new Error('Associated check request no longer matches this AI work');
      selectedReceipt = `.clinx/runs/${execution.request.runId}/receipt.json`;
      selectedClaim = execution.request.input.claim;
      claimSource = workChecks?.automatic ? 'work' : 'execution';
    } catch (error) {
      execution = null;
      selectionIssue = issue('execution', error);
    }
  }
  if (selectedClaim === null && !selectedExecution) {
    selectedClaim = before.task.defaultClaim ?? null;
    claimSource = selectedClaim === null ? null : 'task-default';
  }
  if (selectedClaim !== null && !before.task.claims?.includes(selectedClaim))
    selectionIssue = issue(
      'selection',
      `Selected claim is not declared by the current task: ${selectedClaim}`,
    );
  if (selectedReceipt) {
    try {
      proof = await readReceiptDetails(root, taskId, selectedReceipt, selectedExecution);
      if (input.receiptDigest && proof.receiptDigest !== input.receiptDigest)
        throw new Error('Selected verification receipt changed; review its original bytes again');
      if (!belongsToCandidate(proof))
        throw new Error(
          'Receipt is not bound to the selected candidate or observation; inspect it separately as a task-level record',
        );
      if (proof.claim !== selectedClaim)
        throw new Error('Selected receipt was produced for a different claim');
      if (execution)
        execution = {
          ...execution,
          checks: proof.checks.map(
            ({ id, execution, observation, reason, exitCode, signal, summary }) => ({
              id,
              execution,
              observation,
              reason,
              exitCode,
              signal,
              summary,
            }),
          ),
          receiptAvailable: true,
          receiptDigest: proof.receiptDigest,
          receiptIssue: null,
        };
    } catch (error) {
      proof = null;
      selectionIssue = issue('receipt', error);
      if (execution)
        execution = {
          ...execution,
          checks: null,
          receiptAvailable: false,
          receiptDigest: null,
          receiptIssue: selectionIssue,
        };
    }
  }
  const snapshot = (
    await delivery(root, taskId, {
      ...(selectedClaim !== null && before.task.claims?.includes(selectedClaim)
        ? { claim: selectedClaim }
        : {}),
      ...(proof && !selectionIssue ? { receipt: selectedReceipt! } : {}),
    })
  ).delivery;
  if (selectionIssue) unassessed(snapshot, selectedClaim, selectedReceipt, selectionIssue);

  let receipts: ReceiptIndex | null = null;
  try {
    receipts = await receiptIndex(root, taskId);
    if (input.candidate) receipts.records = receipts.records.filter(belongsToCandidate);
  } catch (error) {
    issue('receipts', error);
  }

  // This relationship is recorded by the explicitly requested execution, never
  // inferred from timestamps, file names, or an AI turn finishing nearby.
  const originalSelection = execution?.request.input.verification;
  let recheck = null;
  if (originalSelection) {
    try {
      const original = await selectedVerificationContext(root, taskId, originalSelection);
      recheck = { selection: originalSelection, original, issue: null };
    } catch (error) {
      recheck = { selection: originalSelection, original: null, issue: issue('recheck', error) };
    }
  }

  // Re-read selected immutable request/receipt identities after the potentially
  // expensive applicability assessment. Output failure affects only its panel.
  if (input.work && work && hostService) {
    try {
      const after = await hostService.inspect(taskId, input.work);
      if (canonical(after.request) !== canonical(work.request))
        throw new Error('Selected AI operation changed during result review; reload');
      work = after;
    } catch (error) {
      work = null;
      issue('work', error);
    }
  }
  if (workChecks?.automatic) {
    try {
      if (!work || work.continuationIssue)
        throw new Error('Original AI work is no longer readable');
      const now = await (executionService.list?.(taskId) ?? reviewExecutions(root).list(taskId));
      if (checkIndexIdentity(now) !== workCheckIdentity)
        throw new Error('Associated check history changed during review; refresh the result');
    } catch (error) {
      workChecks.issue = issue('execution', error);
      proof = null;
      selectionIssue = workChecks.issue;
      unassessed(snapshot, selectedClaim, selectedReceipt, selectionIssue);
    }
  }
  if (selectedExecution && execution) {
    try {
      const after = await executionService.inspect(taskId, selectedExecution);
      if (canonical(after.request) !== canonical(execution.request))
        throw new Error('Selected check operation changed during result review; reload');
      // The proof below, rather than the lightweight operation reader, owns
      // whether its recorded checks are safe to display with this selection.
      execution = {
        ...after,
        checks: execution.checks,
        receiptAvailable: execution.receiptAvailable,
        receiptDigest: execution.receiptDigest,
        receiptIssue: execution.receiptIssue,
      };
    } catch (error) {
      execution = null;
      proof = null;
      selectionIssue = issue('execution', error);
      unassessed(snapshot, selectedClaim, selectedReceipt, selectionIssue);
    }
  }
  if (proof) {
    try {
      const after = await readReceiptDetails(root, taskId, selectedReceipt!, selectedExecution);
      if (
        after.receiptDigest !== proof.receiptDigest ||
        after.basis?.operationDigest !== proof.basis?.operationDigest
      )
        throw new Error('Selected receipt or check operation changed during result review; reload');
    } catch (error) {
      proof = null;
      selectionIssue = issue('receipt', error);
      unassessed(snapshot, selectedClaim, selectedReceipt, selectionIssue);
      if (execution)
        execution = {
          ...execution,
          checks: null,
          receiptAvailable: false,
          receiptDigest: null,
          receiptIssue: selectionIssue,
        };
    }
  }
  // A run-only observation can make the overall verdict unknown while an
  // independently source-bound obligation still has current support. Protect
  // that support against the same concurrent source changes.
  if (
    proof &&
    (snapshot.receipt.verdict?.applicability === 'current' ||
      snapshot.receipt.verdict?.obligations.some((item) => item.disposition !== 'unresolved'))
  ) {
    try {
      const current = await fingerprintSources(await openWorkspace(root), snapshot.task);
      if (
        canonical(current.map(({ id, digest }) => ({ id, digest }))) !==
        canonical(
          [...proof.recordedSources]
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map(({ id, after }) => ({ id, digest: after })),
        )
      )
        throw new Error('Declared source inputs changed during result review; reload');
    } catch (error) {
      selectionIssue = issue('receipt', error);
      unassessed(snapshot, selectedClaim, selectedReceipt, selectionIssue);
    }
  }
  const after = await reviewScenarios(root, taskId);
  if (
    before.configDigest !== after.configDigest ||
    before.contractDigest !== after.contractDigest ||
    canonical(snapshot.task) !== canonical(before.task)
  )
    throw new Error('Task or workspace configuration changed during result review; reload');
  let currentTaskDigest: string | null = null;
  try {
    currentTaskDigest = await taskBinding(await openWorkspace(root), after.task);
  } catch {
    /* The existing snapshot exposes unavailable local context explicitly. */
  }
  if (currentTaskDigest !== snapshot.taskDigest)
    throw new Error('Task reference inputs changed during result review; reload');

  // The bounded indexes were read before receipt reconciliation and operation
  // inspection. Do not present later work facts beside an earlier observation
  // or feedback state when those inspected records changed during aggregation.
  // This compares the same bounded projections; it is not a complete-history or
  // filesystem-transaction guarantee, and each index keeps its truncation flag.
  const [currentEvidence, currentFeedback] = await Promise.all([
    evidenceIndex(root, taskId),
    feedbackIndex(root, taskId),
  ]);
  const indexIdentity = (index: typeof currentEvidence | typeof currentFeedback) =>
    canonical({
      ...index,
      issues: [...index.issues].sort((a, b) =>
        a.path < b.path
          ? -1
          : a.path > b.path
            ? 1
            : a.error < b.error
              ? -1
              : a.error > b.error
                ? 1
                : 0,
      ),
    });
  if (
    indexIdentity(currentEvidence) !== indexIdentity(snapshot.evidence) ||
    indexIdentity(currentFeedback) !== indexIdentity(snapshot.feedback)
  )
    throw new Error('Observation or feedback records changed during result review; reload');

  let historicalScenario: HistoricalScenario | null = null;
  if (execution?.request.input.scenario) {
    const declaration = execution.request.scenario ?? null,
      current = snapshot.task.scenarios?.find(
        (item) => item.id === execution!.request.input.scenario,
      );
    historicalScenario = {
      source: 'execution',
      id: execution.request.input.scenario,
      declaration,
      current: !current
        ? 'missing'
        : declaration === null
          ? 'not-recorded'
          : canonical(current) === canonical(declaration)
            ? 'same'
            : 'changed',
    };
  } else if (work?.request.input.scenario) {
    historicalScenario = {
      source: 'work',
      id: work.request.input.scenario,
      declaration: null,
      current: snapshot.task.scenarios?.some((item) => item.id === work!.request.input.scenario)
        ? 'not-recorded'
        : 'missing',
    };
  }
  const scenario = input.scenario ?? historicalScenario?.id ?? null;
  if (input.scenario && !snapshot.task.scenarios?.some((item) => item.id === input.scenario))
    issue('selection', `Selected scenario is not declared by the current task: ${input.scenario}`);
  const scenarioFeedback = {
    groups: (snapshot.task.scenarios ?? []).map((item) => ({
      scenario: item.id,
      linked: snapshot.feedback.records
        .filter((record) => record.report.scenario === item.id)
        .map((record) => record.id),
    })),
    unassigned: snapshot.feedback.records
      .filter((record) => !record.report.scenario)
      .map((record) => record.id),
    formerScenarios: snapshot.feedback.records
      .filter(
        (record) =>
          record.report.scenario &&
          !snapshot.task.scenarios?.some((item) => item.id === record.report.scenario),
      )
      .map((record) => record.id),
  };
  const receiptDetails = proof
    ? (({ recordedSources: _sources, ...details }) => details)(proof)
    : null;
  let selectedWorkItem: {
    selection: WorkItemSelection;
    source: 'work' | 'execution';
    context: SelectedWorkItemContext | null;
    issue: string | null;
  } | null = null;
  // Only the explicitly selected original request establishes an association.
  // A separately selected execution must not silently label an unassociated AI
  // turn, nor may a changed declaration erase the historical item identity.
  let itemSelection = input.work ? work?.request.input.workItem : undefined;
  if (!input.work && execution?.request.input.work) {
    try {
      itemSelection = (await verificationWork(root, taskId, execution.request.input.work)).record
        .request.input.workItem;
    } catch (error) {
      issue('execution', error);
    }
  }
  if (itemSelection) {
    selectedWorkItem = {
      selection: itemSelection,
      source: input.work ? 'work' : 'execution',
      context: null,
      issue: null,
    };
    try {
      selectedWorkItem.context = await selectedWorkItemContext(root, taskId, itemSelection);
    } catch (error) {
      selectedWorkItem.issue = issue('selection', error);
    }
  }
  const selectedDelivery = work ? await reviewSelectedResults(root, taskId, work) : null;
  let nativeGoal: Awaited<ReturnType<typeof readNativeGoalResults>> | null = null;
  if (input.delivery) {
    try {
      nativeGoal = await readNativeGoalResults(root, taskId, input.delivery, {
        ...(input.goalCursor ? { cursor: input.goalCursor } : {}),
        ...(input.goalTurn ? { turn: input.goalTurn } : {}),
      });
    } catch (error) {
      issue('delivery', error);
    }
  }
  const candidates = await reviewCandidates(
    root,
    taskId,
    {
      ...(input.work ? { work: input.work } : {}),
      ...(input.delivery ? { delivery: input.delivery } : {}),
      ...(input.candidate ? { candidate: input.candidate } : {}),
      ...(input.candidateDigest ? { candidateDigest: input.candidateDigest } : {}),
      ...(input.observation ? { observation: input.observation } : {}),
      ...(input.observationDigest ? { observationDigest: input.observationDigest } : {}),
    },
    nativeGoal,
  );
  return {
    version: 1 as const,
    generatedAt: new Date().toISOString(),
    executed: false as const,
    selection: {
      work: input.work ?? null,
      delivery: input.delivery ?? null,
      goalCursor: input.goalCursor ?? null,
      goalTurn: input.goalTurn ?? null,
      candidate: input.candidate ?? null,
      candidateDigest: input.candidateDigest ?? null,
      observation: input.observation ?? null,
      observationDigest: input.observationDigest ?? null,
      execution: selectedExecution ?? null,
      receipt: selectedReceipt,
      ...(input.receiptDigest ? { receiptDigest: input.receiptDigest } : {}),
      claim: selectedClaim,
      claimSource,
      scenario,
      scenarioSource: input.scenario ? ('explicit' as const) : (historicalScenario?.source ?? null),
    },
    bindings: {
      configDigest: before.configDigest,
      contractDigest: before.contractDigest,
      evidenceDigest: sha256(canonical(snapshot.evidence)),
      feedbackDigest: sha256(canonical(snapshot.feedback)),
      taskDigest: snapshot.taskDigest,
    },
    delivery: snapshot,
    candidates,
    selectedDelivery,
    nativeGoal,
    requirements: requirementRows(snapshot),
    scenarios: groupScenarioObservations(snapshot.task, snapshot.evidence),
    scenarioFeedback,
    work,
    selectedWorkItem,
    workSelection:
      work?.request.taskDigest &&
      work.turn &&
      work.state !== 'not-started' &&
      !work.continuationIssue
        ? { id: work.request.input.id, digest: sha256(canonical(work.request)) }
        : null,
    execution,
    receiptDetails,
    receipts,
    issues,
    historicalScenario,
    recheck: execution ? recheck : null,
    workChecks,
  };
}
export type ResultsReview = Awaited<ReturnType<typeof reviewResults>>;
