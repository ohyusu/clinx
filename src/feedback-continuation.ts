import { feedbackInputSchema, feedbackSelectionSchema } from './schema.js';
import { readFeedback } from './feedback-store.js';
import { feedbackHandoff } from './feedback-handoff.js';
import { readCandidate } from './experience-candidates.js';
import { readNativeGoalResults } from './review-goal-results.js';
import { validateNativeGoalFeedbackContinuation } from './native-goal-feedback.js';

export const localFeedbackContinuationInputSchema = feedbackSelectionSchema.extend({
  id: feedbackInputSchema.shape.id,
});

/** Resolve one saved report without creating feedback, dispatching work, or
 * silently replacing its original result/Goal with a newer one. */
export async function feedbackContinuation(
  root: string,
  taskId: string,
  feedback: Awaited<ReturnType<typeof readFeedback>>,
  locale: 'en' | 'zh-CN' = 'zh-CN',
) {
  const selection = { sequence: feedback.latest.sequence, digest: feedback.digest };
  const handoff = await feedbackHandoff(root, taskId, feedback.id, {
    locale: locale,
    expectedSequence: selection.sequence,
    expectedDigest: selection.digest,
  });
  const common = { taskId: taskId, feedbackId: feedback.id, selection };
  if (!['open', 'investigating'].includes(feedback.recordedState))
    return {
      kind: 'feedback-handoff' as const,
      ...common,
      handoff,
      prepareFields: null,
      blockedReason:
        'The local feedback is no longer open; review its exact current state before further execution.',
    };
  const origin = feedback.report.resultContext?.origin;
  if (origin?.kind === 'candidate') {
    const selected = await readCandidate(root, taskId, origin.id);
    if (selected.state !== 'available' || selected.digest !== origin.digest || !selected.manifest)
      return {
        kind: 'feedback-handoff' as const,
        ...common,
        handoff,
        prepareFields: null,
        blockedReason:
          'The exact original candidate is unavailable; its execution context was not replaced.',
      };
    const producer = selected.manifest.input.producer;
    if (producer.kind === 'native-goal') {
      try {
        const goal = await readNativeGoalResults(root, taskId, producer.id, {
          turn: producer.turnId,
        });
        if (!goal.feedbackContinuationBasis)
          throw new Error('The native original is not complete and inactive');
        // Registration pins the producer's original (often in-progress) bytes.
        // Continuation pins the complete result declaration for that same exact
        // turn; a later observation has different bytes without changing attribution.
        const declared = goal.selectedResults.find(
          (result) =>
            result.origin.turnId === producer.turnId &&
            result.report.candidates?.some(
              (candidate) =>
                candidate.id === origin.id &&
                candidate.digest === origin.digest &&
                (!origin.observation ||
                  candidate.observations?.some(
                    (observation) =>
                      observation.id === origin.observation!.id &&
                      observation.digest === origin.observation!.digest,
                  )),
            ),
        );
        if (
          !declared ||
          !goal.turns.some(
            (turn) =>
              turn.turnId === declared.origin.turnId && turn.digest === declared.origin.turnDigest,
          )
        )
          throw new Error(
            'The exact producer turn has no complete declaration of this selected candidate',
          );
        const feedbackContinuation = {
          ...goal.feedbackContinuationBasis,
          originalTurn: { turnId: declared.origin.turnId, turnDigest: declared.origin.turnDigest },
          feedback: feedback.id,
          selection,
        };
        await validateNativeGoalFeedbackContinuation(root, taskId, feedbackContinuation);
        return {
          kind: 'native-goal-feedback' as const,
          ...common,
          preparation: {
            driver: 'native-goal' as const,
            locale: locale,
            feedbackContinuation,
          },
        };
      } catch {
        return {
          kind: 'feedback-handoff' as const,
          ...common,
          handoff,
          prepareFields: null,
          blockedReason:
            'The exact native Goal continuation is active, unknown or fails original-record validation. Inspect that original work before preparing another execution.',
        };
      }
    }
  }
  return {
    kind: 'feedback-handoff' as const,
    ...common,
    handoff,
    prepareFields: {
      focus: 'build' as const,
      feedback: feedback.id,
      feedbackSelection: selection,
      locale: locale,
    },
    blockedReason: null,
  };
}

export async function inspectFeedbackContinuation(
  root: string,
  taskId: string,
  value: unknown,
  locale: 'en' | 'zh-CN' = 'zh-CN',
) {
  const input = localFeedbackContinuationInputSchema.parse(value);
  const feedback = await readFeedback(root, taskId, input.id);
  if (feedback.latest.sequence !== input.sequence || feedback.digest !== input.digest)
    throw new Error(
      'The selected feedback changed; inspect its exact current revision before continuing.',
    );
  return {
    taskId,
    feedbackId: feedback.id,
    selection: { sequence: input.sequence, digest: input.digest },
    report: feedback.report,
    recordedState: feedback.recordedState,
    nextAction: await feedbackContinuation(root, taskId, feedback, locale),
    executed: false as const,
  };
}
