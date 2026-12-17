import { canonical, sha256 } from './files.js';
import { readProductResourceDetail } from './product-catalog.js';
import { openTeamClient } from './team-client.js';
import { TeamStoreError } from './team-store.js';
import { productResourceDetailSchema, productMaterialOriginSchema } from './schema.js';
import type { z } from 'zod';

export async function readResourceSource(
  root: string,
  connectionId: string | null,
  resourceId: string,
) {
  if (!connectionId)
    return { detail: await readProductResourceDetail(root, resourceId), connection: null };
  const client = await openTeamClient(root, connectionId);
  const detail = productResourceDetailSchema.parse(
    await client.get('/api/product/resources/' + resourceId),
  );
  client.guard(detail);
  if (detail.resource.id !== resourceId || sha256(canonical(detail.resource)) !== detail.digest)
    throw new TeamStoreError(
      409,
      'invalid_binding',
      'The team returned a different resource version.',
    );
  return { detail, connection: client.record };
}

export async function requireActiveResource(
  root: string,
  origin: z.infer<typeof productMaterialOriginSchema>,
) {
  if (origin.kind !== 'resource') return null;
  const current = await readResourceSource(root, origin.connectionId, origin.resourceId);
  if (
    (current.connection?.digest ?? null) !== origin.connectionDigest ||
    (current.connection?.target.teamId ?? null) !== origin.teamId ||
    (current.connection?.target.memberId ?? null) !== origin.memberId
  )
    throw new TeamStoreError(
      409,
      'invalid_binding',
      'The saved resource belongs to a different team connection. Read the intended source again.',
    );
  if (current.detail.resource.status !== 'active')
    throw new TeamStoreError(
      409,
      'archived',
      'This resource is archived. Existing adopted versions remain readable, but it cannot be newly used.',
    );
  return {
    id: current.detail.resource.id,
    revision: current.detail.resource.revision,
    digest: current.detail.digest,
    status: current.detail.resource.status,
    reviewDueAt: current.detail.resource.reviewDueAt,
  };
}
