import type { ResultsReview } from './review-results.js';

/** Project an explicit selected work record into a navigation choice. This is
 * not authorization to resume: the work page rereads the pinned record before
 * preparing. A verification work digest is not a continuation basis. Embedded
 * in the browser; keep dependencies inside this function. */
export function resultContinuationState(data: Pick<ResultsReview, 'selection' | 'work'>) {
  const id = data.selection.work;
  if (!id) return { kind: 'new' as const };
  const work = data.work;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const basis = work?.continuationBasis;
  const recovery = work?.nativeRecovery;
  // The server validates the immutable native-history binding and includes it
  // in continuationBasis. The original result intentionally remains unknown or
  // absent; this navigation is not a replacement result or permission to run.
  const recovered = Boolean(
    work &&
    recovery &&
    (!work.result || work.result.state === 'unknown') &&
    recovery.id === id &&
    recovery.taskId === work.request.taskId &&
    recovery.requestDigest === work.requestDigest &&
    /^[0-9a-f]{64}$/.test(recovery.requestDigest) &&
    /^[0-9a-f]{64}$/.test(recovery.ackDigest) &&
    recovery.threadId === work.request.input.session &&
    recovery.turnId === work.turn &&
    recovery.cwd === work.request.cwd &&
    recovery.state === work.state &&
    ['completed', 'failed', 'interrupted'].includes(recovery.state) &&
    typeof recovery.errorPresent === 'boolean' &&
    (recovery.state !== 'completed' || recovery.errorPresent === false),
  );
  const confirmed = recovery
    ? recovered
    : work?.result?.id === id && work.result.state === work.state;
  if (
    uuid.test(id) &&
    work?.request.input.id === id &&
    confirmed &&
    !work.connected &&
    work.pending?.length === 0 &&
    !work.continuationIssue &&
    !work.outputIssue &&
    !work.nativeRecoveryIssue &&
    !work.previousOperation?.issue &&
    ['completed', 'failed', 'interrupted', 'not-started'].includes(work.state) &&
    uuid.test(work.request.input.session) &&
    basis?.id === id &&
    /^[0-9a-f]{64}$/.test(basis.digest)
  )
    return { kind: 'previous' as const, previous: { id: basis.id, digest: basis.digest } };
  return { kind: 'inspect' as const, id };
}

/** A reading guide for one result snapshot, never a second acceptance verdict.
 * Embedded in the browser as well; keep all dependencies inside this function. */
export function resultReviewState(
  data: Pick<
    ResultsReview,
    | 'selection'
    | 'delivery'
    | 'requirements'
    | 'receiptDetails'
    | 'receipts'
    | 'work'
    | 'workSelection'
    | 'execution'
  >,
) {
  const receipt = data.delivery.receipt;
  const verdict = receipt.verdict;
  const current =
    !!data.receiptDetails && receipt.state === 'evaluated' && verdict?.applicability === 'current';
  const selected = data.requirements.filter((row) => row.selected);
  const supported = current ? selected.filter((row) => row.disposition === 'satisfied').length : 0;
  const feedback = data.delivery.feedback;
  const active = feedback.records.filter((record) =>
    ['open', 'investigating', 'awaiting-verification'].includes(record.recordedState),
  );
  // Keep the choice explicit, but remove the search cost when the task has a
  // recorded run for the currently selected claim. Receipt discovery is only a
  // bounded metadata index, so this is a recommendation within the records we
  // actually read; it never establishes applicability or acceptance.
  const scope = data.selection.claim ?? data.delivery.task.defaultClaim ?? null;
  const indexedReceipts = data.receipts?.records ?? [];
  const matchingReceipts = scope ? indexedReceipts.filter((record) => record.claim === scope) : [];
  const recommendedReceipt =
    !data.selection.candidate &&
    !data.selection.receipt &&
    !data.selection.execution &&
    matchingReceipts.length
      ? {
          kind: 'receipt' as const,
          path: matchingReceipts[0]!.path,
          claim: matchingReceipts[0]!.claim,
          reason:
            matchingReceipts.length === 1 ? ('only-match' as const) : ('scope-match' as const),
          bounded: Boolean(data.receipts?.truncated || data.receipts?.issues.length),
        }
      : !data.selection.candidate &&
          !data.selection.receipt &&
          !data.selection.execution &&
          indexedReceipts.length &&
          scope
        ? { kind: 'next' as const, claim: scope }
        : null;
  const assessment =
    data.selection.execution && !data.execution
      ? 'unavailable'
      : !data.selection.receipt
        ? 'unselected'
        : !data.receiptDetails || receipt.state === 'unreadable'
          ? 'unavailable'
          : verdict?.applicability === 'stale'
            ? 'stale'
            : !current
              ? 'unknown'
              : verdict!.decision;
  // A separately selected execution remains useful even when it is not linked
  // to the selected AI work. Do not infer that relation from its task or time.
  const executionWorkRelation =
    !data.selection.work || !data.selection.execution
      ? ('not-selected' as const)
      : !data.execution || !data.workSelection || data.workSelection.id !== data.selection.work
        ? ('unavailable' as const)
        : data.execution.request.input.work?.id === data.workSelection.id &&
            data.execution.request.input.work.digest === data.workSelection.digest
          ? ('linked' as const)
          : ('separate' as const);
  const executionState = data.selection.execution ? data.execution?.state : undefined;
  let next:
    | 'work-input'
    | 'work-active'
    | 'work-unknown'
    | 'execution-active'
    | 'execution-unknown'
    | 'unavailable'
    | 'recheck'
    | 'feedback'
    | 'feedback-index'
    | 'checks-failed'
    | 'select-run'
    | 'check-plan'
    | 'conditions'
    | 'scope'
    | 'scenarios'
    | 'requirements';
  if (data.selection.work && data.work?.connected && data.work.pending.length) next = 'work-input';
  // Receipt assessment and execution state are different facts. A missing or
  // stale receipt must not suggest another run while the selected operation is
  // active or its outcome is unknown. Opening its record does not replay it.
  else if (
    executionState &&
    ['starting', 'running', 'finishing', 'cancelling'].includes(executionState)
  )
    next = 'execution-active';
  else if (executionState === 'unknown') next = 'execution-unknown';
  else if (data.selection.work && data.work?.connected) next = 'work-active';
  else if (data.selection.work && (!data.work || data.work.state === 'unknown'))
    next = 'work-unknown';
  else if (assessment === 'unavailable') next = 'unavailable';
  else if (assessment === 'stale' || assessment === 'unknown') next = 'recheck';
  else if (active.length) next = 'feedback';
  else if (assessment === 'failed') next = 'checks-failed';
  else if (feedback.truncated || feedback.issues.length) next = 'feedback-index';
  else if (assessment === 'unselected')
    next = data.receipts?.records.length ? 'select-run' : 'check-plan';
  else if (supported < selected.length || assessment === 'unresolved') next = 'conditions';
  else if (data.requirements.length > selected.length) next = 'scope';
  else next = data.delivery.task.scenarios?.length ? 'scenarios' : 'requirements';
  return {
    assessment,
    current,
    conditions: {
      total: data.requirements.length,
      selected: selected.length,
      supported,
      needsReview: selected.length - supported,
      outside: data.requirements.length - selected.length,
    },
    activeFeedback: active,
    feedbackIncomplete: feedback.truncated || feedback.issues.length > 0,
    recommendedReceipt,
    executionWorkRelation,
    next,
  };
}
