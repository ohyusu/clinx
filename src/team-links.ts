import { z } from 'zod';
import { canonical, sha256, withLock } from './files.js';
import { addTask, readTask, taskBinding, taskPath } from './task.js';
import { openWorkspace, taskSources } from './workspace.js';
import {
  teamLinkInputSchema,
  teamUuidSchema,
  teamRequirementViewSchema,
  taskSchema,
  validateTask,
} from './schema.js';
import {
  listTeamLocal,
  openTeamClient,
  optionalTeamLocal,
  readTeamLocal,
  teamRequirementContentDigest,
  writeTeamLocal,
} from './team-client.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const bindingSchema = z.strictObject({
  workspaceId: z.string(),
  configDigest: hash,
  taskDigest: hash,
});
const requestSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('team-link'),
  id: teamUuidSchema,
  taskId: z.string(),
  connectionId: teamUuidSchema,
  requirementId: z.string(),
  connectionDigest: hash,
  mode: z.enum(['existing', 'create']),
  input: teamLinkInputSchema,
  remote: z.strictObject({
    requirement: teamRequirementViewSchema,
    digest: hash,
    teamId: teamUuidSchema,
    memberId: z.string(),
  }),
  local: bindingSchema,
  task: taskSchema,
  sourceScopes: z.array(
    z.strictObject({
      id: z.string(),
      path: z.string(),
      inputs: z.array(z.string()),
      exclude: z.array(z.string()),
    }),
  ),
  previewDigest: hash,
  createdAt: z.string().datetime(),
});
const completionSchema = z.strictObject({
  version: z.literal(1),
  id: teamUuidSchema,
  requestDigest: hash,
  local: bindingSchema,
});
type LinkRequest = z.infer<typeof requestSchema>;
export type TeamLink = LinkRequest & { state: 'saved' | 'pending'; digest: string };
const requestPath = (id: string) => `.clinx/team-links/${teamUuidSchema.parse(id)}/request.json`;
const completionPath = (id: string) => `.clinx/team-links/${teamUuidSchema.parse(id)}/record.json`;

async function readRequest(root: string, id: string) {
  const record = await readTeamLocal(root, requestPath(id), requestSchema);
  const { version: _v, kind: _k, previewDigest, createdAt: _c, ...prepared } = record;
  if (
    record.id !== id ||
    record.taskId !== record.input.taskId ||
    record.connectionId !== record.input.connectionId ||
    record.requirementId !== record.input.requirementId ||
    record.mode !== record.input.mode ||
    record.remote.requirement.id !== record.requirementId ||
    record.remote.digest !== teamRequirementContentDigest(record.remote.requirement) ||
    record.task.id !== record.taskId ||
    sha256(canonical(prepared)) !== previewDigest
  )
    throw new Error('The saved local link has a different task, work version or reviewed input');
  return record;
}
export async function readTeamLink(root: string, id: string): Promise<TeamLink> {
  const record = await readRequest(root, id);
  const completion = await optionalTeamLocal(root, completionPath(id), completionSchema);
  const digest = sha256(canonical(record));
  if (
    completion &&
    (completion.id !== id ||
      completion.requestDigest !== digest ||
      canonical(completion.local) !== canonical(record.local))
  )
    throw new Error('The saved link completion differs from its original local binding');
  return { ...record, state: completion ? 'saved' : 'pending', digest };
}
export async function listTeamLinks(root: string, taskId?: string) {
  const result = await listTeamLocal(root, '.clinx/team-links', (id) => readTeamLink(root, id));
  return {
    ...result,
    records:
      taskId === undefined
        ? result.records
        : result.records.filter((record) => record.taskId === taskId),
  };
}
export async function previewTeamLink(root: string, value: unknown) {
  const input = teamLinkInputSchema.parse(value);
  if (input.mode === 'create' && !input.sources)
    throw new Error('Explicitly select declared workspace sources before creating a local task');
  const workspace = await openWorkspace(root);
  const client = await openTeamClient(workspace.root, input.connectionId);
  const remote = z
    .strictObject({ requirement: teamRequirementViewSchema, events: z.unknown() })
    .parse(await client.get('/api/team/requirements/' + input.requirementId));
  if (remote.requirement.id !== input.requirementId)
    throw new Error('The team work identity differs');
  let task;
  let taskDigest: string;
  if (input.mode === 'existing') {
    const current = await readTask(workspace, input.taskId);
    task = current.task;
    taskDigest = current.taskDigest;
    if (
      input.sources &&
      canonical([...input.sources].sort()) !==
        canonical(
          taskSources(workspace, task)
            .map((row) => row.id)
            .sort(),
        )
    )
      throw new Error(
        'An existing task retains its declared sources; linking does not edit the task',
      );
  } else {
    if (
      await optionalTeamLocal(workspace.root, `${taskPath(input.taskId)}/contract.json`, taskSchema)
    )
      throw new Error(
        'This local task already exists; select existing-task mode or choose another task ID',
      );
    task = validateTask(
      {
        version: 1,
        id: input.taskId,
        title: remote.requirement.title,
        outcome: remote.requirement.outcome,
        intake: {
          text: JSON.stringify({
            origin: client.record.origin,
            teamId: client.identity.workspace.id,
            requirementId: remote.requirement.id,
            contentRevision: remote.requirement.contentRevision,
            linkId: input.id,
            note: 'The saved team link retains the complete source requirement and acceptance text. Review local scope and authority before execution.',
          }),
          state: 'needs-review',
        },
        sources: input.sources,
        scope: [remote.requirement.outcome],
        invariants: [],
        authority: [],
        decisions: [],
        context: [],
        mode: 'design',
        nonGoals: [],
      },
      workspace.config,
    );
    taskDigest = await taskBinding(workspace, task);
  }
  const sourceScopes = taskSources(workspace, task).map(({ id, path, inputs, exclude }) => ({
    id,
    path,
    inputs,
    exclude,
  }));
  const record = {
    id: input.id,
    taskId: input.taskId,
    connectionId: input.connectionId,
    requirementId: input.requirementId,
    connectionDigest: client.record.digest,
    mode: input.mode,
    input,
    remote: {
      requirement: remote.requirement,
      digest: teamRequirementContentDigest(remote.requirement),
      teamId: client.identity.workspace.id,
      memberId: client.identity.member.id,
    },
    local: {
      workspaceId: workspace.config.name,
      configDigest: sha256(canonical(workspace.config)),
      taskDigest,
    },
    task,
    sourceScopes,
  };
  client.guard(record);
  return {
    input,
    digest: sha256(canonical(record)),
    record,
    task,
    sourceScopes,
    executed: false as const,
  };
}
async function completeLink(root: string, record: LinkRequest) {
  let workspace = await openWorkspace(root);
  if (sha256(canonical(workspace.config)) !== record.local.configDigest)
    throw new Error('Local workspace configuration changed before linking completed');
  if (record.mode === 'create')
    await addTask(workspace, record.task, {
      expectedConfigDigest: record.local.configDigest,
      identicalRetry: true,
    });
  await withLock(workspace.root, async () => {
    workspace = await openWorkspace(workspace.root);
    const current = await readTask(workspace, record.taskId);
    if (
      sha256(canonical(workspace.config)) !== record.local.configDigest ||
      current.taskDigest !== record.local.taskDigest ||
      canonical(current.task) !== canonical(record.task)
    )
      throw new Error('The local task changed before its team association completed');
    const completion = {
      version: 1,
      id: record.id,
      requestDigest: sha256(canonical(record)),
      local: record.local,
    };
    const existing = await optionalTeamLocal(root, completionPath(record.id), completionSchema);
    if (existing) {
      if (canonical(existing) !== canonical(completion))
        throw new Error('A different local link completion is already retained');
      return;
    }
    await writeTeamLocal(root, completionPath(record.id), completion);
  });
}
export async function saveTeamLink(root: string, value: unknown, expectedPreviewDigest: string) {
  hash.parse(expectedPreviewDigest);
  const input = teamLinkInputSchema.parse(value);
  const existing = await optionalTeamLocal(root, requestPath(input.id), requestSchema);
  if (existing) {
    const record = await readRequest(root, input.id);
    if (
      record.previewDigest !== expectedPreviewDigest ||
      canonical(record.input) !== canonical(input)
    )
      throw new Error('Link ID already belongs to a different reviewed association');
    const saved = await readTeamLink(root, input.id);
    if (saved.state === 'pending') await completeLink(root, record);
    return {
      state: 'saved' as const,
      record: await readTeamLink(root, input.id),
      alreadyRecorded: true,
      executed: false as const,
    };
  }
  const prepared = await previewTeamLink(root, input);
  if (prepared.digest !== expectedPreviewDigest)
    throw new Error('The team work or local task changed since link preview');
  await withLock(root, async () => {
    const workspace = await openWorkspace(root);
    if (sha256(canonical(workspace.config)) !== prepared.record.local.configDigest)
      throw new Error('Local configuration changed before link reservation');
    if (input.mode === 'existing') {
      if ((await readTask(workspace, input.taskId)).taskDigest !== prepared.record.local.taskDigest)
        throw new Error('Local task changed before link reservation');
    } else if (await optionalTeamLocal(root, `${taskPath(input.taskId)}/contract.json`, taskSchema))
      throw new Error('A task with this identity appeared before the link was saved');
    const concurrent = await optionalTeamLocal(root, requestPath(input.id), requestSchema);
    if (concurrent) {
      if (concurrent.previewDigest !== expectedPreviewDigest)
        throw new Error('A different link already uses this ID');
      return;
    }
    await writeTeamLocal(
      root,
      requestPath(input.id),
      requestSchema.parse({
        version: 1,
        kind: 'team-link',
        ...prepared.record,
        previewDigest: prepared.digest,
        createdAt: new Date().toISOString(),
      }),
    );
  });
  await completeLink(root, await readRequest(root, input.id));
  return {
    state: 'saved' as const,
    record: await readTeamLink(root, input.id),
    alreadyRecorded: false,
    executed: false as const,
  };
}

/** Explicit recovery completes only this reserved local association. */
export async function resumeTeamLink(
  root: string,
  id: string,
  expectedDigest: string,
  expectedTaskId?: string,
) {
  hash.parse(expectedDigest);
  const saved = await readTeamLink(root, id);
  if (
    saved.digest !== expectedDigest ||
    (expectedTaskId !== undefined && saved.taskId !== expectedTaskId)
  )
    throw new Error('The selected original link or its task scope differs');
  if (saved.state === 'pending') await completeLink(root, await readRequest(root, id));
  return {
    state: 'saved' as const,
    record: await readTeamLink(root, id),
    alreadyRecorded: saved.state === 'saved',
    executed: false as const,
  };
}
