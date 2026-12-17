import { realpath, opendir } from 'node:fs/promises';
import { resolve } from 'node:path';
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
import {
  resourceCollectionSelectionSchema,
  resourceCollectionUseInputSchema,
  resourceCollectionApplyInputSchema,
  validateTask,
  type ResourceCollectionSelection,
  type ResourceCollectionUseInput,
} from './schema.js';
import { readResourceSource } from './product-resource-access.js';
import { prepareProductResource } from './product-resource-adapters.js';
import {
  adoptMaterialReferences,
  materialContentIdentity,
  materialTask,
  materialId,
  materialTaskId,
  materialHash,
  ProductMaterialError,
  readProductMaterial,
  saveProductMaterial,
} from './product-materials.js';
import { resolveContextPolicy, isContextExcluded } from './context-policy.js';
import { skillAttachmentManifest } from './skill-bundle.js';
import { reviseTask } from './task.js';

const directory = '.clinx/product-materials/collection-operations';
const conflict = (message: string): never => {
  throw new ProductMaterialError(message, 409);
};
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
function connectionBinding(source: Awaited<ReturnType<typeof readResourceSource>>) {
  return {
    digest: source.connection?.digest ?? null,
    teamId: source.connection?.target.teamId ?? null,
    memberId: source.connection?.target.memberId ?? null,
  };
}
async function collection(root: string, input: ResourceCollectionSelection) {
  const source = await readResourceSource(root, input.connectionId, input.collectionId);
  const value = source.detail.resource;
  if (
    value.type !== 'collection' ||
    !value.collectionMembers?.length ||
    value.status !== 'active' ||
    value.revision !== input.expectedRevision ||
    source.detail.digest !== input.expectedDigest
  )
    return conflict(
      'The selected collection is archived, changed or not a valid collection. Read the exact current version again.',
    );
  return { value, connection: connectionBinding(source) };
}
function allowedUse(resource: { type: string; content: string; status: string }, useAs: string) {
  return (
    resource.status === 'active' &&
    !['collection', 'workspace-definition'].includes(resource.type) &&
    (resource.type !== 'service' || useAs === 'reference') &&
    (useAs === 'reference' || Boolean(resource.content.trim()))
  );
}
export async function resolveResourceCollection(root: string, value: unknown) {
  const input = resourceCollectionSelectionSchema.parse(value),
    source = await collection(root, input);
  const members = [];
  for (const member of source.value.collectionMembers!) {
    try {
      const selected = await readResourceSource(root, input.connectionId, member.resourceId);
      if (!same(connectionBinding(selected), source.connection))
        return conflict('The collection connection changed.');
      const record = selected.detail.resource;
      const available = allowedUse(record, member.useAs);
      members.push({
        resourceId: member.resourceId,
        useAs: member.useAs,
        name: record.name,
        type: record.type,
        description: record.description.slice(0, 1024),
        revision: record.revision,
        digest: selected.detail.digest,
        status: record.status,
        hasContent: Boolean(record.content.trim()),
        available,
        issue: available ? null : 'Member is archived or cannot be used in the selected way.',
      });
    } catch (error) {
      // Provider failure is not a missing member assertion; expose an unavailable
      // choice, never silently substitute or drop the member.
      if (
        error instanceof ProductMaterialError &&
        error.message === 'The collection connection changed.'
      )
        throw error;
      members.push({
        resourceId: member.resourceId,
        useAs: member.useAs,
        name: null,
        type: null,
        description: null,
        revision: null,
        digest: null,
        status: 'unknown' as const,
        hasContent: false,
        available: false,
        issue: 'Member could not be read from the selected catalog.',
      });
    }
  }
  if (!same(await collection(root, input), source))
    return conflict('The collection or its connection changed during resolution.');
  return {
    selection: input,
    name: source.value.name,
    connection: source.connection,
    members,
    executed: false as const,
  };
}

async function plan(root: string, input: ResourceCollectionUseInput) {
  root = await realpath(root);
  const source = await collection(root, input.selection);
  const task = await materialTask(root, input.taskId);
  const policy = await resolveContextPolicy(task.workspace, task.task, {
    sourceScope: 'references',
  });
  const prepared = [];
  for (const item of input.members) {
    const member = source.value.collectionMembers!.find((x) => x.resourceId === item.resourceId);
    if (!member || member.useAs !== item.useAs)
      return conflict('Selected resource or intended use does not match the reviewed collection.');
    const read = await prepareProductResource(root, {
      id: item.snapshotId,
      taskId: input.taskId,
      resourceId: item.resourceId,
      connectionId: input.selection.connectionId,
      expectedRevision: item.expectedRevision,
      expectedDigest: item.expectedDigest,
    });
    const origin = read.material.origin;
    if (
      origin.kind !== 'resource' ||
      !same(
        { digest: origin.connectionDigest, teamId: origin.teamId, memberId: origin.memberId },
        source.connection,
      ) ||
      !allowedUse(
        {
          type: origin.resourceType,
          status: origin.resourceStatus,
          content: read.material.content,
        },
        item.useAs,
      )
    )
      return conflict('A selected member no longer supports this collection or use.');
    const record = { ...read.material, contentDigest: materialContentIdentity(read.material) };
    if (
      isContextExcluded(policy, resolve(root, directory)) ||
      isContextExcluded(
        policy,
        resolve(root, '.clinx/product-materials/content', record.sourceKey, record.id + '.md'),
      ) ||
      isContextExcluded(
        policy,
        resolve(root, '.clinx/product-materials/snapshots', record.id + '.json'),
      )
    )
      return conflict(
        'The current task context excludes a selected collection material or operation record.',
      );
    // Bind the original collection operation in the snapshot request identity.
    prepared.push({
      record,
      useAs: item.useAs,
      why: record.title + ' · collection ' + source.value.name,
      request: {
        kind: 'collection-member',
        operation: input.id,
        selection: input.selection,
        member: item,
      },
      attachments: skillAttachmentManifest(record.skillFiles ?? []),
    });
  }
  if (new Set(prepared.map((item) => item.record.sourceKey)).size !== prepared.length)
    return conflict('Selected collection members have ambiguous source identities.');
  const adopted = adoptMaterialReferences(task.task, prepared);
  const next = validateTask(
    {
      ...task.task,
      sources: task.task.sources ?? task.workspace.config.sources.map((s) => s.id),
      context: adopted.context,
    },
    task.workspace.config,
  );
  const current = await materialTask(root, input.taskId);
  if (
    current.configDigest !== task.configDigest ||
    current.contractDigest !== task.contractDigest ||
    !same(await collection(root, input.selection), source)
  )
    return conflict('The task, collection or configuration changed during preparation.');
  const members = prepared.map(({ record, useAs, attachments }) => ({
    snapshotId: record.id,
    contentDigest: record.contentDigest,
    sourceKey: record.sourceKey,
    useAs,
    origin: record.origin,
    materialPath: '.clinx/product-materials/content/' + record.sourceKey + '/' + record.id + '.md',
    attachments,
  }));
  if (sha256(canonical(next)) === task.contractDigest)
    return conflict('The selected collection would not create a distinct reviewed adoption.');
  const binding = {
    workspaceRoot: root,
    input,
    collectionName: source.value.name,
    connection: source.connection,
    expectedConfigDigest: task.configDigest,
    expectedContractDigest: task.contractDigest,
    nextContractDigest: sha256(canonical(next)),
    members,
    replaced: adopted.replaced.map((ref) => ({
      path: ref.path,
      use: ref.use ?? 'include',
      role: ref.role ?? 'reference',
    })),
  };
  return {
    binding,
    previewDigest: sha256(canonical(binding)),
    prepared,
    next,
    workspace: task.workspace,
  };
}
export async function previewResourceCollectionUse(root: string, value: unknown) {
  const result = await plan(root, resourceCollectionUseInputSchema.parse(value));
  return {
    ...result.binding,
    previewDigest: result.previewDigest,
    applied: false as const,
    executed: false as const,
    // Actual selected body, never raw attachment payloads in a batch preview.
    contents: result.prepared.map((item) => ({
      snapshotId: item.record.id,
      content: item.record.content,
    })),
  };
}

const storedMember = z.strictObject({
  snapshotId: materialId,
  contentDigest: materialHash,
  requestDigest: materialHash,
});
const journalSchema = z.strictObject({
  version: z.literal(1),
  root: z.string(),
  input: resourceCollectionApplyInputSchema,
  createdAt: z.string().datetime(),
  collectionName: z.string().min(1).max(160),
  before: materialHash,
  after: materialHash,
  configDigest: materialHash,
  members: z.array(storedMember).min(1).max(16),
});
const envelopeSchema = z.strictObject({ journal: journalSchema, digest: materialHash });
type Journal = z.infer<typeof journalSchema>;
const receiptSchema = z.strictObject({
  version: z.literal(1),
  id: materialId,
  taskId: z.string(),
  journalDigest: materialHash,
  state: z.literal('adopted'),
  revision: z.string().nullable(),
  snapshotIds: z.array(materialId).min(1).max(16),
  recovered: z.boolean(),
  executed: z.literal(false),
});
const path = (id: string, kind: 'pending' | 'receipts') =>
  directory + '/' + kind + '/' + materialId.parse(id) + '.json';
async function readJournal(root: string, id: string) {
  try {
    const envelope = envelopeSchema.parse(
      await readJson(await boundedPath(root, path(id, 'pending'))),
    );
    if (
      envelope.journal.root !== root ||
      envelope.journal.input.id !== id ||
      envelope.digest !== sha256(canonical(envelope.journal))
    )
      return conflict('Collection operation journal identity changed.');
    if (
      !same(
        envelope.journal.members.map((m) => m.snapshotId),
        envelope.journal.input.members.map((m) => m.snapshotId),
      )
    )
      return conflict('Collection operation snapshot identities changed.');
    return envelope;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
async function readReceipt(
  root: string,
  id: string,
  envelope: NonNullable<Awaited<ReturnType<typeof readJournal>>>,
) {
  try {
    const saved = receiptSchema.parse(
      await readJson(await boundedPath(root, path(id, 'receipts'))),
    );
    if (
      saved.id !== id ||
      saved.taskId !== envelope.journal.input.taskId ||
      saved.journalDigest !== envelope.digest ||
      !same(
        saved.snapshotIds,
        envelope.journal.members.map((m) => m.snapshotId),
      )
    )
      return conflict('Collection receipt identity changed.');
    return saved;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
async function verifySnapshots(root: string, journal: Journal, createdAt?: string) {
  for (const item of journal.members) {
    const record = await readProductMaterial(root, item.snapshotId);
    if (
      record.taskId !== journal.input.taskId ||
      record.contentDigest !== item.contentDigest ||
      record.requestDigest !== item.requestDigest ||
      (createdAt !== undefined && record.createdAt !== createdAt)
    )
      return conflict(
        'Saved collection member bytes or request identity do not match the operation.',
      );
  }
}
const taskIndex = (task: string) => directory + '/tasks/' + materialTaskId.parse(task);
const pointerSchema = z.strictObject({
  id: materialId,
  createdAt: z.string().datetime(),
  journalDigest: materialHash,
});
async function indexOperation(
  root: string,
  envelope: NonNullable<Awaited<ReturnType<typeof readJournal>>>,
) {
  const journal = envelope.journal,
    scope = taskIndex(journal.input.taskId);
  const pointer = pointerSchema.parse({
    id: journal.input.id,
    createdAt: journal.createdAt,
    journalDigest: envelope.digest,
  });
  await makePrivateDir(root, scope);
  const file = await boundedPath(root, scope + '/' + pointer.id + '.json', true);
  try {
    await writeNew(file, JSON.stringify(pointer) + '\n');
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
      !same(pointerSchema.parse(await readJson(file)), pointer)
    )
      return conflict('Collection history pointer differs from the original operation.');
  }
}
export async function listResourceCollectionHistory(root: string, taskId: string) {
  root = await realpath(root);
  materialTaskId.parse(taskId);
  const scope = taskIndex(taskId);
  const pointers: z.infer<typeof pointerSchema>[] = [];
  let dir;
  try {
    dir = await opendir(await boundedPath(root, scope));
  } catch (error) {
    if (missing(error)) return { items: [], truncated: false, issueCount: 0 };
    throw error;
  }
  let scanned = 0,
    issueCount = 0,
    truncated = false;
  for await (const entry of dir) {
    if (++scanned > 10000) {
      truncated = true;
      break;
    }
    if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) {
      issueCount++;
      continue;
    }
    try {
      const pointer = pointerSchema.parse(
        await readJson(await boundedPath(root, scope + '/' + entry.name)),
      );
      if (pointer.id + '.json' !== entry.name) throw new Error('identity');
      pointers.push(pointer);
    } catch {
      issueCount++;
    }
  }
  pointers.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const items = [];
  for (const pointer of pointers.slice(0, 20)) {
    try {
      const envelope = await readJournal(root, pointer.id);
      if (
        !envelope ||
        envelope.digest !== pointer.journalDigest ||
        envelope.journal.createdAt !== pointer.createdAt ||
        envelope.journal.input.taskId !== taskId
      )
        throw new Error('identity');
      const observed = await readResourceCollectionDecision(root, pointer.id);
      if (observed.state === 'absent') throw new Error('identity');
      items.push({
        id: pointer.id,
        createdAt: pointer.createdAt,
        collectionName: envelope.journal.collectionName,
        memberCount: envelope.journal.members.length,
        state: observed.state,
        ...('observed' in observed ? { observed: observed.observed } : {}),
        executed: false,
      });
    } catch {
      issueCount++;
    }
  }
  return {
    items,
    truncated: truncated || pointers.length > items.length + issueCount || pointers.length > 20,
    issueCount,
  };
}
export async function readResourceCollectionDecision(root: string, id: string) {
  root = await realpath(root);
  const envelope = await readJournal(root, id);
  if (!envelope) {
    try {
      await readJson(await boundedPath(root, path(id, 'receipts')));
      return conflict(
        'Collection receipt exists without its original journal. Preserve the record.',
      );
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return { state: 'absent' as const, receipt: null };
  }
  const receipt = await readReceipt(root, id, envelope);
  if (receipt) {
    await verifySnapshots(root, envelope.journal, envelope.journal.createdAt);
    return { state: 'saved' as const, receipt };
  }
  // Read-only observation: never writes a receipt, retries, or infers a
  // missing original operation from a later unrelated contract.
  const current = await materialTask(root, envelope.journal.input.taskId);
  const observed =
    current.contractDigest === envelope.journal.after
      ? 'after'
      : current.contractDigest === envelope.journal.before &&
          current.configDigest === envelope.journal.configDigest
        ? 'before'
        : 'changed';
  return {
    state: 'unconfirmed' as const,
    receipt: null,
    observed,
    original: envelope.journal.input,
  };
}
async function finish(
  root: string,
  envelope: NonNullable<Awaited<ReturnType<typeof readJournal>>>,
  revision: string | null,
  recovered: boolean,
) {
  return withLock(root, async () => {
    const existing = await readReceipt(root, envelope.journal.input.id, envelope);
    if (existing) return existing;
    await verifySnapshots(root, envelope.journal, envelope.journal.createdAt);
    const current = await materialTask(root, envelope.journal.input.taskId);
    if (current.contractDigest !== envelope.journal.after)
      return conflict(
        'The task no longer matches the original collection operation. Inspect the retained journal and revision history.',
      );
    const receipt = receiptSchema.parse({
      version: 1,
      id: envelope.journal.input.id,
      taskId: envelope.journal.input.taskId,
      journalDigest: envelope.digest,
      state: 'adopted',
      revision,
      snapshotIds: envelope.journal.members.map((m) => m.snapshotId),
      recovered,
      executed: false,
    });
    await makePrivateDir(root, directory + '/receipts');
    await writeNew(
      await boundedPath(root, path(receipt.id, 'receipts'), true),
      JSON.stringify(receipt) + '\n',
    );
    return receipt;
  });
}
export async function applyResourceCollectionUse(root: string, value: unknown) {
  root = await realpath(root);
  const given = resourceCollectionApplyInputSchema.parse(value);
  const { expectedPreviewDigest, ...input } = given;
  let envelope = await readJournal(root, input.id);
  if (!envelope) await readResourceCollectionDecision(root, input.id);
  if (envelope) {
    if (!same(envelope.journal.input, given))
      return conflict('Collection operation ID belongs to different reviewed input.');
    const original = envelope;
    await withLock(root, () => indexOperation(root, original));
    const receipt = await readReceipt(root, input.id, envelope);
    if (receipt) {
      await verifySnapshots(root, envelope.journal, envelope.journal.createdAt);
      return receipt;
    }
    const current = await materialTask(root, input.taskId);
    if (current.contractDigest === envelope.journal.after)
      return finish(root, envelope, null, true);
    if (
      current.contractDigest !== envelope.journal.before ||
      current.configDigest !== envelope.journal.configDigest
    )
      return conflict(
        'Original collection outcome is unconfirmed and the task changed. Inspect history before another adoption.',
      );
  }
  const result = await plan(root, input);
  if (result.previewDigest !== expectedPreviewDigest)
    return conflict('Collection, selected versions or task changed. Review a new preview.');
  const members = result.prepared.map((item) => ({
    snapshotId: item.record.id,
    contentDigest: item.record.contentDigest,
    requestDigest: sha256(canonical(item.request)),
  }));
  const binding = {
    before: result.binding.expectedContractDigest,
    after: result.binding.nextContractDigest,
    configDigest: result.binding.expectedConfigDigest,
    members,
  };
  if (!envelope) {
    envelope = await withLock(root, async () => {
      const old = await readJournal(root, input.id);
      if (old) return old;
      const current = await materialTask(root, input.taskId);
      if (
        current.contractDigest !== binding.before ||
        current.configDigest !== binding.configDigest
      )
        return conflict('Task changed before the collection reservation.');
      const journal = journalSchema.parse({
        version: 1,
        root,
        input: given,
        createdAt: new Date().toISOString(),
        collectionName: result.binding.collectionName,
        ...binding,
      });
      const saved = { journal, digest: sha256(canonical(journal)) };
      await makePrivateDir(root, directory + '/pending');
      await writeNew(
        await boundedPath(root, path(input.id, 'pending'), true),
        JSON.stringify(saved) + '\n',
      );
      await indexOperation(root, saved);
      return saved;
    });
  }
  if (
    !same(envelope.journal.input, given) ||
    envelope.journal.before !== binding.before ||
    envelope.journal.after !== binding.after ||
    envelope.journal.configDigest !== binding.configDigest ||
    !same(envelope.journal.members, members)
  )
    return conflict('Original collection reservation differs from this reviewed operation.');
  const exact = envelope;
  await withLock(root, () => indexOperation(root, exact));
  // Snapshots are durable reads, not adoption. If any capture fails, the
  // original task contract has not been edited. A retry uses the same IDs.
  for (const item of result.prepared) {
    const { contentDigest, ...record } = item.record;
    const saved = await saveProductMaterial(root, record, item.request, exact.journal.createdAt);
    if (saved.contentDigest !== contentDigest || saved.createdAt !== exact.journal.createdAt)
      return conflict('A saved member differs from the reserved collection read.');
  }
  let revision: string;
  try {
    const committed = await reviseTask(result.workspace, input.taskId, result.next, input.reason, {
      expectedConfigDigest: binding.configDigest,
      expectedContractDigest: binding.before,
      preCommitGuard: async () => {
        const actual = await plan(root, input);
        if (actual.previewDigest !== expectedPreviewDigest)
          return conflict('Collection member or task context changed before adoption.');
        await verifySnapshots(root, exact.journal, exact.journal.createdAt);
      },
    });
    revision = committed.revision;
  } catch (error) {
    const current = await materialTask(root, input.taskId);
    if (current.contractDigest === binding.after) return finish(root, exact, null, true);
    throw error;
  }
  return finish(root, exact, revision, false);
}
