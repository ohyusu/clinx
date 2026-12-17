import { evidenceIndex } from './evidence-store.js';
import { inspectCheckReference, validateOperationReference } from './operation-reference.js';

export async function executionObservations(root: string, taskId: string, id: string) {
  const operation = await inspectCheckReference(root, taskId, id);
  const index = await evidenceIndex(root, taskId);
  await validateOperationReference(root, taskId, operation.reference);
  const selected = index.records.filter((r) => r.observation.operation?.id === id);
  return {
    operation,
    linked: selected.filter(
      (r) => r.observation.operation?.requestDigest === operation.reference.requestDigest,
    ),
    changedRequest: selected.filter(
      (r) => r.observation.operation?.requestDigest !== operation.reference.requestDigest,
    ),
    unlinkedCount: index.records.filter((r) => !r.observation.operation).length,
    issues: index.issues,
    truncated: index.truncated,
    integrity: index.integrity,
    remoteState: index.remoteState,
    executed: false,
  };
}
