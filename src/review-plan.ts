import {
  boundedPath,
  canonical,
  makePrivateDir,
  readJson,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { openWorkspace } from './workspace.js';
import { reviseTask, taskPath, readCompletionPlanRevision } from './task.js';
import {
  parseTask,
  reviewPlanInputSchema,
  reviewPlanSaveSchema,
  reviewPlanRecordedSaveSchema,
  reviewPlanSaveRecordSchema,
  reviewPlanSavePayloadSchema,
  validateTask,
  type ReviewPlanSaveRequest,
  type ReviewPlanSaveRecord,
} from './schema.js';

async function current(root: string, id: string) {
  const workspace = await openWorkspace(root);
  const original = await readJson(
    await boundedPath(workspace.root, `${taskPath(id)}/contract.json`),
  );
  const task = parseTask(original);
  if (task.id !== id) throw new Error('Task ID does not match its directory');
  return {
    workspace,
    task,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
  };
}

export async function reviewPlan(root: string, id: string) {
  const state = await current(root, id);
  const sources = state.task.sources ?? state.workspace.config.sources.map((source) => source.id);
  return {
    task: state.task,
    configDigest: state.configDigest,
    contractDigest: state.contractDigest,
    sources,
    checks: state.workspace.config.checks.map((check) => ({
      ...check,
      inTaskScope: sources.includes(check.source),
    })),
    executed: false,
  };
}

async function prepare(root: string, id: string, value: unknown) {
  const input = reviewPlanInputSchema.parse(value);
  const state = await current(root, id);
  if (input.expectedConfigDigest !== state.configDigest)
    throw new Error('Workspace configuration changed since inspection; reload before saving');
  if (input.expectedContractDigest !== state.contractDigest)
    throw new Error('Task agreement changed since inspection; reload before saving');
  // References, scenarios, scope and authority remain on their existing owners.
  // validateTask also rejects removing obligations still used by a scenario.
  const next = validateTask({ ...state.task, ...input.plan }, state.workspace.config);
  const ids = new Set(
    input.plan.obligations.flatMap((item) => ('checks' in item ? item.checks : [])),
  );
  const preview = {
    plan: input.plan,
    checks: state.workspace.config.checks.filter((check) => ids.has(check.id)),
    digest: sha256(canonical(input)),
    executed: false,
  };
  return { input, state, next, preview };
}

export async function previewReviewPlan(root: string, id: string, value: unknown) {
  return (await prepare(root, id, value)).preview;
}

async function preparedSave(root: string, id: string, value: unknown) {
  const { expectedPreviewDigest, ...valueInput } = reviewPlanSaveSchema.parse(value);
  const prepared = await prepare(root, id, valueInput);
  if (expectedPreviewDigest !== prepared.preview.digest)
    throw new Error('Plan changed since inspection; preview the current draft before saving');
  return prepared;
}

export async function saveReviewPlan(root: string, id: string, value: unknown) {
  const { input, state, next } = await preparedSave(root, id, value);
  return reviseTask(state.workspace, id, next, input.reason, {
    expectedConfigDigest: input.expectedConfigDigest,
    expectedContractDigest: input.expectedContractDigest,
  });
}

type PlanSaveInspection = {
  state: ReviewPlanSaveRecord['state'] | 'absent';
  record: ReviewPlanSaveRecord | null;
  canSeal: boolean;
  executed: false;
};

function planSaveDirectory(id: string) {
  return taskPath(id) + '/plan-saves';
}

async function savedPlanRecord(
  root: string,
  id: string,
  requestId: string,
  pending: boolean,
): Promise<ReviewPlanSaveRecord | null> {
  const path = planSaveDirectory(id) + '/' + requestId + (pending ? '.pending.json' : '.json');
  try {
    const record = reviewPlanSaveRecordSchema.parse(await readJson(await boundedPath(root, path)));
    if (
      record.taskId !== id ||
      record.input.requestId !== requestId ||
      record.requestDigest !== sha256(canonical(record.input)) ||
      (pending ? record.state !== 'pending' : record.state === 'pending')
    )
      throw new Error('Saved completion-standard request identity or digest does not match.');
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** A pending reservation is not a successful save. Reading never replays it. */
export async function readReviewPlanSave(
  root: string,
  id: string,
  value: string,
): Promise<PlanSaveInspection> {
  const requestId = reviewPlanRecordedSaveSchema.shape.requestId.parse(value);
  const [record, pending] = await Promise.all([
    savedPlanRecord(root, id, requestId, false),
    savedPlanRecord(root, id, requestId, true),
  ]);
  if (record && pending && canonical(record.input) !== canonical(pending.input))
    throw new Error('Completion-standard receipt differs from its reserved request.');
  if (record) {
    if (record.state === 'saved' && record.revision !== record.input.submission)
      throw new Error('Completion-standard receipt names another transaction.');
    return { state: record.state, record, canSeal: false, executed: false };
  }
  if (!pending) return { state: 'absent', record: null, canSeal: false, executed: false };
  const transaction = await readCompletionPlanRevision(root, id, pending.input.submission);
  if (
    transaction.record &&
    canonical(transaction.record.completionPlanSave.payload) !==
      canonical(planSavePayload(id, pending.input))
  )
    throw new Error('Completion-standard transaction belongs to another original request.');
  if (transaction.state === 'saved') {
    const recovered = reviewPlanSaveRecordSchema.parse({
      ...pending,
      state: 'saved',
      revision: transaction.revision,
    });
    return { state: 'saved', record: recovered, canSeal: false, executed: false };
  }
  return {
    state: 'pending',
    record: pending,
    canSeal: transaction.canSeal,
    executed: false,
  };
}

function planSavePayload(id: string, input: ReviewPlanSaveRequest) {
  return reviewPlanSavePayloadSchema.parse({
    version: 1,
    kind: 'clinx-completion-plan-save',
    taskId: id,
    requestDigest: sha256(canonical(input)),
    input,
  });
}

function samePlanRequest(record: ReviewPlanSaveRecord, input: ReviewPlanSaveRequest) {
  if (canonical(record.input) !== canonical(input))
    throw new Error('This completion-standard request ID already belongs to different input.');
}

async function publishPlanOutcome(root: string, id: string, record: ReviewPlanSaveRecord) {
  await writeNew(
    await boundedPath(root, planSaveDirectory(id) + '/' + record.input.requestId + '.json', true),
    JSON.stringify(record) + '\n',
  );
  return { state: record.state, record, canSeal: false, executed: false as const };
}

async function finishPlanSave(root: string, id: string, record: ReviewPlanSaveRecord) {
  return withLock(root, async () => {
    const final = await savedPlanRecord(root, id, record.input.requestId, false);
    const pending = await savedPlanRecord(root, id, record.input.requestId, true);
    if (!pending) throw new Error('The original completion-standard reservation is unavailable.');
    samePlanRequest(pending, record.input);
    if (final) {
      samePlanRequest(final, record.input);
      return readReviewPlanSave(root, id, record.input.requestId);
    }
    const transaction = await readCompletionPlanRevision(root, id, record.input.submission);
    if (
      transaction.record &&
      canonical(transaction.record.completionPlanSave.payload) !==
        canonical(planSavePayload(id, record.input))
    )
      throw new Error('Completion-standard transaction differs from its exact request.');
    if (
      (record.state === 'saved' && transaction.state !== 'saved') ||
      (record.state === 'rejected' && transaction.state !== 'absent')
    )
      throw new Error('Completion-standard outcome is not confirmed by its original transaction.');
    return publishPlanOutcome(root, id, record);
  });
}

/** Explicitly close a request with no preparation, or an exact prepared archive
 * whose original contract is still selected. The archive remains evidence, not
 * success. This same workspace lock excludes a writer already committing, and
 * the writer's guard prevents a not-yet-started original request from committing. */
export async function sealReviewPlanSave(root: string, id: string, value: unknown) {
  const input = reviewPlanRecordedSaveSchema.parse(value);
  return withLock(root, async () => {
    const inspected = await readReviewPlanSave(root, id, input.requestId);
    if (!inspected.record)
      throw new Error('Read the original completion-standard request before closing it.');
    samePlanRequest(inspected.record, input);
    if (inspected.state === 'saved' || inspected.state === 'rejected') return inspected;
    if (!inspected.canSeal)
      throw new Error(
        'This completion-standard commit remains unconfirmed and cannot be closed or replayed.',
      );
    const rejected = reviewPlanSaveRecordSchema.parse({
      ...inspected.record,
      state: 'rejected',
      issue:
        'The uncommitted original request was explicitly closed. Late commits are blocked; draft input may be reviewed again.',
      recordedAt: new Date().toISOString(),
    });
    return publishPlanOutcome(root, id, rejected);
  });
}

/** Only the caller that reserves this exact request may attempt a revision.
 * An ambiguous commit stays pending; identical current content is never proof. */
export async function saveRecordedReviewPlan(root: string, id: string, value: unknown) {
  const input = reviewPlanRecordedSaveSchema.parse(value);
  const requestDigest = sha256(canonical(input));
  await current(root, id);
  const reserved = await withLock(root, async () => {
    const existing = await readReviewPlanSave(root, id, input.requestId);
    if (existing.record) {
      samePlanRequest(existing.record, input);
      return false;
    }
    const pending = reviewPlanSaveRecordSchema.parse({
      version: 1,
      taskId: id,
      input,
      requestDigest,
      state: 'pending',
      recordedAt: new Date().toISOString(),
      executed: false,
    });
    await makePrivateDir(root, planSaveDirectory(id));
    await writeNew(
      await boundedPath(
        root,
        planSaveDirectory(id) + '/' + input.requestId + '.pending.json',
        true,
      ),
      JSON.stringify(pending) + '\n',
    );
    return true;
  });
  if (!reserved) return readReviewPlanSave(root, id, input.requestId);

  let commitPossible = false;
  try {
    const { requestId: _requestId, submission: _submission, ...planInput } = input;
    const prepared = await preparedSave(root, id, planInput);
    const result = await reviseTask(
      prepared.state.workspace,
      id,
      prepared.next,
      prepared.input.reason,
      {
        expectedConfigDigest: prepared.input.expectedConfigDigest,
        expectedContractDigest: prepared.input.expectedContractDigest,
        completionPlanSave: planSavePayload(id, input),
        preCommitGuard: async () => {
          const pending = await savedPlanRecord(root, id, input.requestId, true);
          const final = await savedPlanRecord(root, id, input.requestId, false);
          if (!pending)
            throw new Error('The original completion-standard reservation is unavailable.');
          samePlanRequest(pending, input);
          if (final) {
            samePlanRequest(final, input);
            throw new Error(
              'The original completion-standard request was closed or already settled.',
            );
          }
          // Under the same lock used by explicit closing, before any staging.
          commitPossible = true;
        },
      },
    );
    const receipt = reviewPlanSaveRecordSchema.parse({
      version: 1,
      taskId: id,
      input,
      requestDigest,
      state: 'saved',
      revision: result.revision,
      recordedAt: new Date().toISOString(),
      executed: false,
    });
    return await finishPlanSave(root, id, receipt);
  } catch (error) {
    if (commitPossible) throw error;
    const receipt = reviewPlanSaveRecordSchema.parse({
      version: 1,
      taskId: id,
      input,
      requestDigest,
      state: 'rejected',
      issue: (error instanceof Error
        ? error.message
        : 'The completion standards were not saved.'
      ).slice(0, 4096),
      recordedAt: new Date().toISOString(),
      executed: false,
    });
    return finishPlanSave(root, id, receipt);
  }
}
