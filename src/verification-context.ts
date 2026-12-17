import { inspectReceiptArtifacts } from './review-receipts.js';
import { openWorkspace } from './workspace.js';
import { reconcile } from './verify.js';
import { verificationSelectionSchema, type SelectedVerificationContext } from './schema.js';

/** Carry the exact reviewed run, never infer a run from timestamps or AI state. */
export async function selectedVerificationContext(
  root: string,
  task: string,
  value: unknown,
): Promise<SelectedVerificationContext> {
  const selection = verificationSelectionSchema.parse(value);
  const recorded = await inspectReceiptArtifacts(root, task, selection.receipt);
  if (recorded.receiptDigest !== selection.digest)
    throw new Error('Selected verification changed; return to results and review it again');
  if (recorded.claim !== selection.claim)
    throw new Error('Selected verification claim does not match its receipt');
  const verdict = await reconcile(
    await openWorkspace(root),
    task,
    selection.receipt,
    selection.claim,
  );
  const after = await inspectReceiptArtifacts(root, task, selection.receipt);
  if (after.receiptDigest !== selection.digest)
    throw new Error('Selected verification changed during context preparation; review it again');
  return { selection, recorded, verdict };
}
