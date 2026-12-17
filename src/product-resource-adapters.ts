import { z } from 'zod';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readJson,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { listProductResources, listProductProjectSummaries } from './product-catalog.js';
import { readResourceSource, requireActiveResource } from './product-resource-access.js';
import { exportProductResourceSkill } from './product-resource-skill.js';
import { projectResourceSkill } from './install.js';
import { openTeamClient } from './team-client.js';
import {
  workspaceDefinitionSchema,
  workspaceDefinitionInputSchema,
  productResourceQuerySchema,
  productResourceCaptureInputSchema,
  productResourcePageSchema,
  productProjectSummaryPageSchema,
  productProjectSummaryQuerySchema,
  type ProductResourceQuery,
} from './schema.js';
import { applyWorkspaceDefinition, previewWorkspaceDefinition } from './workspace-definition.js';
import { currentConfiguration } from './workspace-config.js';
import {
  existingMaterialRead,
  materialHash,
  materialId,
  ProductMaterialError,
  readProductMaterial,
  saveProductMaterial,
  type ProductMaterial,
} from './product-materials.js';

const resourceReadSchema = productResourceCaptureInputSchema;
async function resourceAt(root: string, connectionId: string | null, resourceId: string) {
  const source = await readResourceSource(root, connectionId, materialId.parse(resourceId));
  return { record: source.detail.resource, connection: source.connection };
}
const queryString = (value: object) => {
  const params = new URLSearchParams();
  for (const [key, item] of Object.entries(value))
    if (item !== undefined && item !== '') params.set(key, String(item));
  return params.toString();
};
export async function readMaterialResourceProjects(
  root: string,
  connectionId: string | null,
  value: z.input<typeof productProjectSummaryQuerySchema> = {},
) {
  const query = productProjectSummaryQuerySchema.parse(value);
  if (!connectionId)
    return {
      connectionId: null,
      teamName: null,
      ...(await listProductProjectSummaries(root, query)),
    };
  materialId.parse(connectionId);
  const client = await openTeamClient(root, connectionId);
  const page = productProjectSummaryPageSchema.parse(
    await client.get('/api/product/projects?' + queryString(query)),
  );
  return { connectionId, teamName: client.identity.workspace.name, ...page };
}
export async function readMaterialResourceDetail(
  root: string,
  connectionId: string | null,
  resourceId: string,
) {
  return (await readResourceSource(root, connectionId, materialId.parse(resourceId))).detail;
}
export async function readMaterialResourceCatalog(
  root: string,
  connectionId: string | null,
  value: ProductResourceQuery = {},
) {
  const query = productResourceQuerySchema.parse(value);
  if (!connectionId) {
    const [page, projects] = await Promise.all([
      listProductResources(root, query),
      listProductProjectSummaries(root),
    ]);
    if (page.revision !== projects.revision)
      throw new ProductMaterialError(
        'The resource directory changed while reading. Reload its first page.',
        409,
      );
    return {
      connectionId: null,
      teamName: null,
      revision: page.revision,
      resources: page.items,
      resourceCount: page.resourceCount,
      next: page.next,
      scanned: page.scanned,
      projects: projects.items,
      projectsNext: projects.next,
      projectCount: projects.projectCount,
    };
  }
  materialId.parse(connectionId);
  const client = await openTeamClient(root, connectionId);
  const [page, projects] = await Promise.all([
    client
      .get('/api/product/resources?' + queryString(query))
      .then((value) => productResourcePageSchema.parse(value)),
    client
      .get('/api/product/projects?limit=50')
      .then((value) => productProjectSummaryPageSchema.parse(value)),
  ]);
  if (page.revision !== projects.revision)
    throw new ProductMaterialError(
      'The team resource directory changed while reading. Reload its first page.',
      409,
    );
  return {
    connectionId,
    teamName: client.identity.workspace.name,
    revision: page.revision,
    resources: page.items,
    resourceCount: page.resourceCount,
    next: page.next,
    scanned: page.scanned,
    projects: projects.items,
    projectsNext: projects.next,
    projectCount: projects.projectCount,
  };
}
export async function exportResourceSkill(
  root: string,
  connectionId: string | null,
  resourceId: string,
  expectedRevision: number,
  expectedDigest: string,
) {
  const selected = await readMaterialResourceDetail(root, connectionId, resourceId);
  if (
    selected.resource.revision !== expectedRevision ||
    selected.digest !== materialHash.parse(expectedDigest)
  )
    throw new ProductMaterialError(
      'The resource changed. Read the exact Skill version again before exporting.',
      409,
    );
  if (selected.resource.status !== 'active')
    throw new ProductMaterialError(
      'Archived resources remain readable but cannot be newly exported.',
      409,
    );
  const { bytes, ...metadata } = exportProductResourceSkill(selected.resource, selected.digest);
  return { ...metadata, dataBase64: bytes.toString('base64') };
}
/** Read the current source twice on application: before taking the lock and
 * again while planning the exact write. Catalog bytes are never accepted from
 * the browser. The connection identity participates in the ownership record.
 */
export async function projectCatalogSkill(root: string, value: unknown, apply = false) {
  const input = z
    .strictObject({
      connectionId: materialId.nullable(),
      resourceId: materialId,
      revision: z.number().int().positive().safe(),
      digest: materialHash,
      previewDigest: materialHash.optional(),
    })
    .parse(value);
  if (apply !== (input.previewDigest !== undefined))
    throw new ProductMaterialError('Apply requires the exact reviewed preview digest.');
  return projectResourceSkill(
    root,
    async () => {
      const selected = await readResourceSource(root, input.connectionId, input.resourceId);
      if (
        selected.detail.resource.status !== 'active' ||
        selected.detail.resource.revision !== input.revision ||
        selected.detail.digest !== input.digest
      )
        throw new ProductMaterialError(
          'The active Skill version changed. Read the source and preview again.',
          409,
        );
      return {
        resource: selected.detail.resource,
        digest: selected.detail.digest,
        connectionDigest: selected.connection?.digest ?? null,
      };
    },
    input.previewDigest,
  );
}

export async function exportMaterialSkill(root: string, snapshotId: string) {
  const snapshot = await readProductMaterial(root, snapshotId);
  if (snapshot.origin.kind !== 'resource' || snapshot.origin.resourceType !== 'skill')
    throw new ProductMaterialError('Only a saved Skill version can be exported.');
  await requireActiveResource(root, snapshot.origin);
  const result = exportProductResourceSkill(
    {
      id: snapshot.origin.resourceId,
      revision: snapshot.origin.revision,
      type: snapshot.origin.resourceType,
      skillName: snapshot.origin.skillName,
      ...(snapshot.origin.gitSkillSource ? { gitSkillSource: snapshot.origin.gitSkillSource } : {}),
      description: snapshot.origin.description,
      content: snapshot.content,
      ...(snapshot.skillFiles === undefined ? {} : { skillFiles: snapshot.skillFiles }),
    },
    snapshot.origin.resourceDigest,
  );
  const { bytes, ...metadata } = result;
  return { ...metadata, dataBase64: bytes.toString('base64') };
}
export async function prepareProductResource(root: string, value: unknown) {
  const input = resourceReadSchema.parse(value);
  const { id: _readId, ...selection } = input;
  const request = { kind: 'resource', ...selection };
  const { record, connection } = await resourceAt(root, input.connectionId, input.resourceId);
  if (record.type === 'collection')
    throw new ProductMaterialError(
      'A collection must be expanded into explicitly selected member resources.',
      400,
    );
  const digest = sha256(canonical(record));
  if (record.status !== 'active')
    throw new ProductMaterialError(
      'This resource is archived. Existing saved versions remain readable, but it cannot be newly used.',
      409,
    );
  if (record.revision !== input.expectedRevision || digest !== input.expectedDigest)
    throw new ProductMaterialError(
      'This resource changed since you opened it. Reload its exact version before saving.',
      409,
    );
  const origin = {
    kind: 'resource' as const,
    resourceId: record.id,
    revision: record.revision,
    resourceDigest: digest,
    resourceType: record.type,
    resourceStatus: record.status,
    connectionId: input.connectionId,
    connectionDigest: connection?.digest ?? null,
    teamId: connection?.target.teamId ?? null,
    memberId: connection?.target.memberId ?? null,
    url: record.url,
    name: record.name,
    description: record.description,
    owner: record.owner,
    ownerMemberId: record.ownerMemberId,
    createdBy: record.createdBy,
    defaultUse: record.defaultUse,
    tags: record.tags,
    projectIds: record.projectIds,
    reviewDueAt: record.reviewDueAt,
    skillName: record.skillName,
    ...(record.gitSkillSource ? { gitSkillSource: record.gitSkillSource } : {}),
  };
  const sourceKey = sha256(
    canonical({
      kind: 'resource',
      resourceId: record.id,
      teamId: origin.teamId,
    }),
  );
  return {
    material: {
      id: input.id,
      taskId: input.taskId,
      sourceKey,
      title: record.name,
      content: record.content,
      ...(record.skillFiles === undefined ? {} : { skillFiles: record.skillFiles }),
      origin,
    },
    request,
  };
}
export async function captureProductResource(root: string, value: unknown) {
  const input = resourceReadSchema.parse(value);
  const { id: _readId, ...selection } = input;
  const request = { kind: 'resource', ...selection };
  const existing = await existingMaterialRead(root, input.id, request);
  if (existing) return existing;
  const prepared = await prepareProductResource(root, input);
  return saveProductMaterial(root, prepared.material, prepared.request);
}
export function resourceWorkspaceDefinition(record: ProductMaterial) {
  if (record.origin.kind !== 'resource' || record.origin.resourceType !== 'workspace-definition')
    throw new ProductMaterialError(
      'Only an explicitly declared workspace-definition resource can provide project configuration.',
    );
  let value: unknown;
  try {
    value = JSON.parse(record.content);
  } catch {
    throw new ProductMaterialError(
      'This resource is not portable workspace definition JSON. It can still be used as work material.',
    );
  }
  if (value && typeof value === 'object' && 'definition' in value) value = value.definition;
  const parsed = workspaceDefinitionSchema.safeParse(value);
  if (!parsed.success)
    throw new ProductMaterialError(
      'This resource does not contain a valid portable workspace definition. Local checkout paths must be bound separately.',
    );
  return parsed.data;
}
async function assertCurrentResource(root: string, record: ProductMaterial) {
  if (record.origin.kind !== 'resource')
    throw new ProductMaterialError('Expected a resource snapshot.');
  const origin = record.origin;
  const current = await resourceAt(root, origin.connectionId, origin.resourceId);
  if (
    current.record.revision !== origin.revision ||
    sha256(canonical(current.record)) !== origin.resourceDigest ||
    (current.connection?.digest ?? null) !== origin.connectionDigest
  )
    throw new ProductMaterialError(
      'The resource or team connection changed after this version was saved. Read and review its new version before applying configuration.',
      409,
    );
  if (current.record.status !== 'active')
    throw new ProductMaterialError(
      'This resource is archived. It can be read as saved material but cannot replace project configuration.',
      409,
    );
}
const workspaceInput = z.strictObject({
  bindings: workspaceDefinitionInputSchema.shape.bindings,
  expectedConfigDigest: materialHash.nullable(),
  reason: z.string().trim().min(1).max(2048),
});
export async function previewResourceWorkspace(root: string, snapshotId: string, value: unknown) {
  const input = workspaceInput.parse(value);
  const record = await readProductMaterial(root, snapshotId);
  const definition = resourceWorkspaceDefinition(record);
  await assertCurrentResource(root, record);
  const preview = await previewWorkspaceDefinition(root, { ...input, definition });
  const binding = {
    snapshotId,
    snapshotDigest: record.contentDigest,
    input,
    workspacePreviewDigest: preview.digest,
  };
  return {
    ...preview,
    resourcePreviewDigest: sha256(canonical(binding)),
    input,
    resource: {
      id: record.id,
      title: record.title,
      origin: record.origin,
      digest: record.contentDigest,
    },
    replacesWholeConfiguration: true,
    executed: false,
  };
}
const workspaceSave = workspaceInput.extend({
  id: materialId,
  expectedPreviewDigest: materialHash,
});
const workspaceJournalSchema = z.strictObject({
  version: z.literal(1),
  id: materialId,
  snapshotId: materialId,
  requestDigest: materialHash,
  nextConfigDigest: materialHash,
  previousConfigDigest: materialHash.nullable(),
  input: workspaceSave,
});
const workspaceReceiptSchema = z.strictObject({
  version: z.literal(1),
  id: materialId,
  snapshotId: materialId,
  requestDigest: materialHash,
  resourceDigest: materialHash,
  configDigest: materialHash,
  createdAt: z.string().datetime(),
  recovered: z.boolean(),
  executed: z.literal(false),
});
const workspaceDirectory = '.clinx/product-materials/workspace';
export async function readResourceWorkspaceDecision(root: string, id: string) {
  materialId.parse(id);
  try {
    const receipt = workspaceReceiptSchema.parse(
      await readJson(await boundedPath(root, workspaceDirectory + '/' + id + '.json')),
    );
    if (receipt.id !== id)
      throw new ProductMaterialError('Resource application receipt identity mismatch.', 409);
    return { state: 'saved' as const, receipt };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try {
    const journal = workspaceJournalSchema.parse(
      await readJson(await boundedPath(root, workspaceDirectory + '/' + id + '.pending.json')),
    );
    if (journal.id !== id)
      throw new ProductMaterialError('Resource application journal identity mismatch.', 409);
    let currentDigest: string | null = null;
    try {
      currentDigest = (await currentConfiguration(root)).digest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return {
      state:
        currentDigest === journal.nextConfigDigest
          ? ('applied-unconfirmed' as const)
          : ('unconfirmed' as const),
      receipt: null,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { state: 'absent' as const, receipt: null };
  }
}
export async function applyResourceWorkspace(root: string, snapshotId: string, value: unknown) {
  const input = workspaceSave.parse(value);
  const requestDigest = sha256(canonical({ snapshotId, input }));
  const previous = await readResourceWorkspaceDecision(root, input.id);
  if (previous.receipt) {
    if (previous.receipt.requestDigest !== requestDigest)
      throw new ProductMaterialError(
        'This configuration decision ID belongs to another request.',
        409,
      );
    return previous.receipt;
  }
  const record = await readProductMaterial(root, snapshotId);
  let journal: z.infer<typeof workspaceJournalSchema> | null = null;
  try {
    journal = workspaceJournalSchema.parse(
      await readJson(
        await boundedPath(root, workspaceDirectory + '/' + input.id + '.pending.json'),
      ),
    );
    if (journal.requestDigest !== requestDigest)
      throw new ProductMaterialError('Pending configuration decision has different content.', 409);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const finish = async (configDigest: string, recovered: boolean) => {
    const receipt = workspaceReceiptSchema.parse({
      version: 1,
      id: input.id,
      snapshotId,
      requestDigest,
      resourceDigest: record.contentDigest,
      configDigest,
      createdAt: new Date().toISOString(),
      recovered,
      executed: false,
    });
    return withLock(root, async () => {
      const existing = await readResourceWorkspaceDecision(root, input.id);
      if (existing.receipt) {
        if (existing.receipt.requestDigest !== requestDigest)
          throw new ProductMaterialError('Configuration decision ID conflict.', 409);
        return existing.receipt;
      }
      await makePrivateDir(root, workspaceDirectory);
      await writeNew(
        await boundedPath(root, workspaceDirectory + '/' + input.id + '.json', true),
        JSON.stringify(receipt) + '\n',
      );
      return receipt;
    });
  };
  if (journal) {
    let digest: string | null = null;
    try {
      digest = (await currentConfiguration(root)).digest;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (digest === journal.nextConfigDigest) return finish(digest, true);
    if (digest !== journal.previousConfigDigest)
      throw new ProductMaterialError(
        'The prior configuration replacement is unconfirmed and configuration changed. Inspect its history before proceeding.',
        409,
      );
  }
  const { id: _id, expectedPreviewDigest: _digest, ...prepared } = input;
  const preview = await previewResourceWorkspace(root, snapshotId, prepared);
  if (preview.resourcePreviewDigest !== input.expectedPreviewDigest)
    throw new ProductMaterialError(
      'Resource, local files, or configuration changed. Review a new whole-configuration preview.',
      409,
    );
  const planned =
    journal ??
    workspaceJournalSchema.parse({
      version: 1,
      id: input.id,
      snapshotId,
      requestDigest,
      nextConfigDigest: preview.plannedConfiguration.digest,
      previousConfigDigest: input.expectedConfigDigest,
      input,
    });
  if (!journal)
    await withLock(root, async () => {
      await makePrivateDir(root, workspaceDirectory);
      const path = await boundedPath(
        root,
        workspaceDirectory + '/' + input.id + '.pending.json',
        true,
      );
      try {
        await writeNew(path, JSON.stringify(planned) + '\n');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (canonical(await readJson(path)) !== canonical(planned))
          throw new ProductMaterialError('Configuration decision ID conflict.', 409);
      }
    });
  const applied = await applyWorkspaceDefinition(
    root,
    {
      ...prepared,
      definition: resourceWorkspaceDefinition(record),
      expectedPreviewDigest: preview.digest,
    },
    { preCommitGuard: () => assertCurrentResource(root, record) },
  );
  return finish(applied.configDigest, false);
}
