import { canonical, sha256 } from './files.js';
import { readFeedback } from './feedback-store.js';
import { readNativeGoalResults } from './review-goal-results.js';
import { readCandidate } from './experience-candidates.js';
import { readCandidateObservation } from './candidate-observations.js';
import { nativeGoalFeedbackContinuationSchema } from './schema.js';

type SelectedBy = { turnId: string; turnDigest: string; reportDigest: string; messageId: string };

/** Resolve a human's explicit next delivery from intact, precisely selected
 * feedback and native originals. This never contacts or restarts a native goal. */
export async function validateNativeGoalFeedbackContinuation(
  root: string,
  task: string,
  value: unknown,
) {
  const reference = nativeGoalFeedbackContinuationSchema.parse(value);
  const inspect = async () => {
    const goal = await readNativeGoalResults(
      root,
      task,
      reference.delivery,
      // Old references retain their original 80-turn / 8 MiB bounded lookup.
      // New references identify one exact archived turn, regardless of task length.
      reference.originalTurn ? { turn: reference.originalTurn.turnId } : { limit: 80 },
    );
    if (
      reference.originalTurn &&
      (goal.turns.length !== 1 ||
        goal.turns[0]?.turnId !== reference.originalTurn.turnId ||
        goal.turns[0]?.digest !== reference.originalTurn.turnDigest)
    )
      throw new Error('The original native feedback turn or its exact bytes differ');
    const basis = goal.feedbackContinuationBasis;
    if (
      !basis ||
      basis.delivery !== reference.delivery ||
      basis.requestDigest !== reference.requestDigest ||
      basis.nativeRequestDigest !== reference.nativeRequestDigest ||
      basis.goalIdentityDigest !== reference.goalIdentityDigest ||
      !goal.threadId ||
      goal.state !== 'complete' ||
      !['idle', 'notLoaded'].includes(goal.threadState ?? '') ||
      goal.nativeIssue
    )
      throw new Error(
        'The original native delivery is not confirmed complete and inactive with these exact originals',
      );
    const feedback = await readFeedback(root, task, reference.feedback);
    if (
      feedback.integrity !== 'consistent' ||
      feedback.latest.sequence !== reference.selection.sequence ||
      feedback.digest !== reference.selection.digest
    )
      throw new Error(
        'The saved feedback version changed or its complete history cannot be verified',
      );
    if (!['open', 'investigating'].includes(feedback.recordedState))
      throw new Error(
        'Select a current open feedback version before starting its next improvement',
      );
    const origin = feedback.report.resultContext?.origin;
    if (!origin || !['observation', 'candidate'].includes(origin.kind))
      throw new Error('This feedback has no exact result selected by the original native delivery');
    const selectedBy: SelectedBy[] = [];
    if (origin.kind === 'observation') {
      for (const selection of goal.selectedResults) {
        const declared = selection.report.results.some(
          (item) => item.id === origin.id && item.sha256 === origin.sha256,
        );
        const row = selection.records.find(
          (item) => item.reference.id === origin.id && item.reference.sha256 === origin.sha256,
        );
        if (declared && row?.observation && row.integrity === 'intact')
          selectedBy.push({
            turnId: selection.origin.turnId,
            turnDigest: selection.origin.turnDigest,
            reportDigest: selection.reportDigest,
            messageId: selection.origin.messageId,
          });
      }
    } else if (origin.kind === 'candidate') {
      const candidate = await readCandidate(root, task, origin.id);
      if (
        candidate.state !== 'available' ||
        candidate.digest !== origin.digest ||
        !candidate.manifest
      )
        throw new Error('The feedback candidate or its original artifacts changed');
      const input = candidate.manifest.input,
        producer = input.producer;
      if (
        producer.kind !== 'native-goal' ||
        producer.id !== reference.delivery ||
        producer.requestDigest !== reference.nativeRequestDigest ||
        producer.threadId !== goal.threadId ||
        producer.goalIdentityDigest !== reference.goalIdentityDigest ||
        !input.components.some((component) => component.id === origin.component)
      )
        throw new Error('The feedback candidate component belongs to another native goal');
      if (origin.observation) {
        const observation = await readCandidateObservation(root, task, origin.observation.id);
        if (
          observation.state !== 'available' ||
          observation.digest !== origin.observation.digest ||
          !observation.manifest ||
          observation.manifest.input.candidate.id !== origin.id ||
          observation.manifest.input.candidate.digest !== origin.digest ||
          !observation.components.some((component) => component.id === origin.component)
        )
          throw new Error(
            'The feedback runtime observation differs from the selected candidate component',
          );
      }
      for (const selection of goal.selectedResults) {
        const declared = selection.report.candidates?.some(
          (item) =>
            item.id === origin.id &&
            item.digest === origin.digest &&
            (!origin.observation ||
              item.observations?.some(
                (observed) =>
                  observed.id === origin.observation!.id &&
                  observed.digest === origin.observation!.digest,
              )),
        );
        if (declared)
          selectedBy.push({
            turnId: selection.origin.turnId,
            turnDigest: selection.origin.turnDigest,
            reportDigest: selection.reportDigest,
            messageId: selection.origin.messageId,
          });
      }
    }
    if (!selectedBy.length)
      throw new Error(
        'The saved feedback does not name an intact result selected by this exact native delivery',
      );
    const ordered = [...new Map(selectedBy.map((item) => [canonical(item), item])).entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item);
    const context = {
      feedback: reference.feedback,
      feedbackSelection: reference.selection,
      original: {
        delivery: reference.delivery,
        requestDigest: reference.requestDigest,
        nativeRequestDigest: reference.nativeRequestDigest,
        goalIdentityDigest: reference.goalIdentityDigest,
        threadId: goal.threadId,
        ...(goal.source ? { source: goal.source } : {}),
      },
      origin,
      selectedBy: ordered,
    };
    return { ...context, digest: sha256(canonical(context)) };
  };
  const before = await inspect(),
    after = await inspect();
  if (before.digest !== after.digest)
    throw new Error('Native result or feedback identity changed during continuation review');
  return before;
}
