import { randomUUID } from 'node:crypto';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { openWorkspace } from './workspace.js';
import {
  deliveryAuthorizedTask,
  deliveryAuthorizationPreviewDigest,
  readDeliveryAuthorizationRevision,
  reviseTask,
  taskPath,
} from './task.js';
import {
  deliveryAuthorizationPreviewInputSchema,
  deliveryAuthorizationSaveInputSchema,
  deliveryAuthorizationSchema,
  taskRevisionIdSchema,
  validateTask,
} from './schema.js';

async function prepare(root: string, taskId: string, value: unknown) {
  const input = deliveryAuthorizationSaveInputSchema.parse(value),
    workspace = await openWorkspace(root),
    raw = JSON.parse(
      (await readBounded(await boundedPath(root, `${taskPath(taskId)}/contract.json`))).toString(
        'utf8',
      ),
    ),
    previous = validateTask(raw, workspace.config),
    configDigest = sha256(canonical(workspace.config)),
    contractDigest = sha256(canonical(raw));
  if (
    previous.id !== taskId ||
    input.expectedConfigDigest !== configDigest ||
    input.expectedContractDigest !== contractDigest
  )
    throw new Error('Task or workspace changed since delivery authorization was prepared');
  const authorization = deliveryAuthorizationSchema.parse({
      version: 1,
      kind: 'clinx-delivery-authorization',
      taskId,
      input,
      requestDigest: sha256(canonical(input)),
    }),
    candidate = validateTask(deliveryAuthorizedTask(previous, authorization), workspace.config),
    previewDigest = deliveryAuthorizationPreviewDigest(previous, input);
  return {
    workspace,
    previous,
    candidate,
    authorization,
    previewDigest,
    configDigest,
    contractDigest,
  };
}

/** Declares the exact local engineering scope. Preview performs no host action. */
export async function previewDeliveryAuthorization(root: string, taskId: string, value: unknown) {
  const input = deliveryAuthorizationPreviewInputSchema.parse(value),
    submission = taskRevisionIdSchema.parse(
      `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`,
    ),
    provisional = { ...input, submission, expectedPreviewDigest: '0'.repeat(64) },
    p = await prepare(root, taskId, provisional),
    saveInput = { ...provisional, expectedPreviewDigest: p.previewDigest };
  return {
    taskId,
    saveInput,
    requestDigest: sha256(canonical(saveInput)),
    previewDigest: p.previewDigest,
    configDigest: p.configDigest,
    contractDigest: p.contractDigest,
    candidate: deliveryAuthorizedTask(p.previous, {
      ...p.authorization,
      input: saveInput,
      requestDigest: sha256(canonical(saveInput)),
    }),
    scope: 'local-engineering' as const,
    executed: false as const,
  };
}

export async function readDeliveryAuthorization(root: string, taskId: string, submission: string) {
  const view = await readDeliveryAuthorizationRevision(root, taskId, submission);
  return {
    ...view,
    taskId,
    submission,
    requestDigest: view.record?.deliveryAuthorization.payload.requestDigest ?? null,
    executed: false as const,
  };
}

/** The explicit write is a recoverable declaration, not execution, acceptance or
 * a native permission change. Only a separately held delegation may dispatch. */
export async function saveDeliveryAuthorization(
  root: string,
  taskId: string,
  value: unknown,
  controls: { beforeCommit?: () => Promise<void> } = {},
) {
  const input = deliveryAuthorizationSaveInputSchema.parse(value),
    requestDigest = sha256(canonical(input));
  const recover = async () => {
    const saved = await readDeliveryAuthorization(root, taskId, input.submission);
    if (saved.requestDigest !== null && saved.requestDigest !== requestDigest)
      throw new Error('Delivery authorization identity already exists with different content');
    return saved;
  };
  const existing = await recover();
  if (existing.state !== 'absent') return existing;
  try {
    const p = await prepare(root, taskId, input);
    if (p.previewDigest !== input.expectedPreviewDigest)
      throw new Error('Delivery authorization changed since preview');
    await reviseTask(
      p.workspace,
      taskId,
      p.candidate,
      'Explicitly authorize local engineering delivery while preserving original requirements and existing constraints.',
      {
        expectedConfigDigest: p.configDigest,
        expectedContractDigest: p.contractDigest,
        deliveryAuthorization: p.authorization,
        preCommitGuard: async () => {
          if ((await prepare(root, taskId, input)).previewDigest !== p.previewDigest)
            throw new Error('Delivery authorization changed before commit');
          await controls.beforeCommit?.();
        },
      },
    );
  } catch (error) {
    const recovered = await recover();
    if (recovered.state !== 'absent') return recovered;
    throw error;
  }
  return recover();
}
