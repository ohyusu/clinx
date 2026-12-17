import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { operationReferenceSchema, reviewExecutionRequestSchema } from './schema.js';

export async function inspectCheckReference(root: string, taskId: string, id: string) {
  // Validate identities before constructing paths; the task may since have changed.
  reviewExecutionRequestSchema.shape.taskId.parse(taskId);
  operationReferenceSchema.shape.id.parse(id);
  const bytes = await readBounded(
    await boundedPath(root, `.clinx/review-operations/${taskId}/${id}/request.json`),
    256 * 1024,
  );
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Invalid operation request JSON');
  }
  const request = reviewExecutionRequestSchema.parse(value);
  if (request.taskId !== taskId || request.input.id !== id)
    throw new Error('Operation request identity mismatch');
  if (request.input.scenario !== request.scenario?.id)
    throw new Error('Operation scenario identity mismatch');
  return {
    reference: operationReferenceSchema.parse({
      kind: 'check',
      id,
      requestDigest: sha256(canonical(request)),
    }),
    claim: request.input.claim,
    createdAt: request.createdAt,
    scenario: request.scenario ?? null,
  };
}

export async function validateOperationReference(root: string, taskId: string, value: unknown) {
  const expected = operationReferenceSchema.parse(value);
  const actual = await inspectCheckReference(root, taskId, expected.id);
  if (actual.reference.requestDigest !== expected.requestDigest)
    throw new Error('Operation request changed since inspection; inspect it again');
  return actual;
}
