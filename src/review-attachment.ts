import { canonical, sha256 } from './files.js';
import { openWorkspace, taskSources } from './workspace.js';
import { readTask } from './task.js';
import { addEvidence, evidenceBinding, previewEvidence } from './evidence.js';
import { reviewAttachmentInputSchema, reviewAttachmentSaveSchema } from './schema.js';

export async function reviewAttachment(root: string, id: string) {
  const workspace = await openWorkspace(root);
  const { task, taskDigest } = await readTask(workspace, id);
  const captured = await evidenceBinding(workspace, id);
  if (captured.taskDigest !== taskDigest) throw new Error('Task changed since inspection; reload');
  return {
    task,
    sources: taskSources(workspace, task).map(({ id, path }) => ({ id, path })),
    bindingDigest: sha256(canonical(captured)),
    executed: false,
  };
}

export async function previewAttachment(root: string, id: string, value: unknown) {
  const input = reviewAttachmentInputSchema.parse(value);
  const preview = await previewEvidence(await openWorkspace(root), id, input.observation);
  if (input.expectedBindingDigest !== sha256(canonical(preview.capturedInputs)))
    throw new Error('Task or source inputs changed since inspection; reload before capture');
  return { ...preview, recordId: input.recordId };
}

export async function saveAttachment(root: string, id: string, value: unknown) {
  const { expectedPreviewDigest, ...input } = reviewAttachmentSaveSchema.parse(value);
  const preview = await previewAttachment(root, id, input);
  if (preview.digest !== expectedPreviewDigest)
    throw new Error('Observation draft or artifact bytes changed since preview; preview again');
  return addEvidence(await openWorkspace(root), id, input.observation, {
    recordId: input.recordId,
    expectedPreviewDigest,
  });
}
