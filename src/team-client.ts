import { lstat, opendir, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  compareText,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import {
  originOf,
  readCredential,
  remoteJson,
  remoteArtifactUpload,
  TeamResponseError,
  withoutCredential,
} from './team-share.js';
import {
  teamConnectionInputSchema,
  teamRemoteActionInputSchema,
  teamWorkspaceSchema,
  teamMemberViewSchema,
  teamRequirementViewSchema,
  teamEventSchema,
  teamEventViewSchema,
  teamEventObservationSchema,
  teamMutationReceiptSchema,
  teamUuidSchema,
  teamWorkViewSchema,
  teamWorkQuerySchema,
  teamWorkPageSchema,
  type TeamWorkQuery,
  teamResponsibilityViewSchema,
  teamFeedbackHandlingListSchema,
  teamIdSchema,
  type TeamMutationReceipt,
  type TeamRequirementView,
  type TeamEventView,
} from './schema.js';
import type { TeamLink } from './team-links.js';
import {
  matchesTeamWork,
  TEAM_LINKED_WORK_SCAN_LIMIT,
  TeamWorkQueryError,
} from './team-work-query.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const identitySchema = z.strictObject({
  workspace: teamWorkspaceSchema,
  member: teamMemberViewSchema,
});
const connectionSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('team-connection'),
  ...teamConnectionInputSchema.shape,
  target: z.strictObject({
    teamId: teamUuidSchema,
    memberId: teamIdSchema,
    credentialVersion: z.number().int().positive(),
  }),
  identity: identitySchema,
  createdAt: z.string().datetime(),
  previewDigest: hash,
});
export type TeamConnection = z.infer<typeof connectionSchema> & { digest: string };
export const TEAM_LOCAL_BYTES = 2 * 1024 * 1024;

/** These helpers store private metadata only. Credential contents never enter a record. */
export async function readTeamLocal<T>(
  root: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const bytes = await readBounded(await boundedPath(root, path), TEAM_LOCAL_BYTES);
  try {
    return schema.parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    throw new Error(
      'The saved team record is invalid; preserve it and inspect its original identity',
    );
  }
}
export async function optionalTeamLocal<T>(
  root: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    return await readTeamLocal(root, path, schema);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export async function writeTeamLocal(root: string, path: string, value: unknown): Promise<void> {
  const bytes = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(bytes) > TEAM_LOCAL_BYTES)
    throw new Error('Team metadata exceeds the local record limit');
  await makePrivateDir(root, dirname(path));
  await writeNew(await boundedPath(root, path, true), bytes);
}
export async function listTeamLocal<T>(
  root: string,
  path: string,
  read: (id: string) => Promise<T>,
) {
  const result = {
    records: [] as T[],
    issues: [] as { id: string; message: string }[],
    truncated: false,
  };
  try {
    for await (const entry of await opendir(await boundedPath(root, path))) {
      const id = entry.name.replace(/\.json$/, '');
      try {
        teamUuidSchema.parse(id);
        result.records.push(await read(id));
      } catch {
        result.issues.push({
          id,
          message: 'Saved team metadata is invalid or unavailable; it was not treated as absent',
        });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return result;
}
const connectionPath = (id: string) => `.clinx/team-connections/${teamUuidSchema.parse(id)}.json`;
export async function readTeamConnection(root: string, id: string): Promise<TeamConnection> {
  const record = await readTeamLocal(root, connectionPath(id), connectionSchema);
  const { version: _v, kind: _k, createdAt: _c, previewDigest, ...prepared } = record;
  if (sha256(canonical(prepared)) !== previewDigest)
    throw new Error(
      'The saved origin, credential reference or identity differs from the reviewed connection',
    );
  if (
    record.id !== id ||
    record.target.teamId !== record.identity.workspace.id ||
    record.target.memberId !== record.identity.member.id
  )
    throw new Error('The saved team connection has a different identity');
  if (originOf(record.origin, record.allowLoopback) !== record.origin)
    throw new Error('The saved team origin changed');
  return { ...record, digest: sha256(canonical(record)) };
}
export async function listTeamConnections(root: string) {
  return listTeamLocal(root, '.clinx/team-connections', (id) => readTeamConnection(root, id));
}
async function connectionPreview(root: string, value: unknown) {
  const path = resolve(root);
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.mode & 0o022 ||
    (process.getuid && info.uid !== process.getuid())
  )
    throw new Error(
      'Use an owned local directory without group or public write access for team connections',
    );
  const localRoot = await realpath(path);
  const parsed = teamConnectionInputSchema.parse(value);
  const input = {
    ...parsed,
    origin: originOf(parsed.origin, parsed.allowLoopback),
    credentialFile: resolve(localRoot, parsed.credentialFile),
  };
  const credential = await readCredential(localRoot, input.credentialFile);
  const identity = identitySchema.parse(
    (await remoteJson(input.origin, '/api/team/me', credential)).value,
  );
  if (identity.member.status !== 'active')
    throw new Error('The selected team member is not active');
  const record = {
    ...input,
    target: {
      teamId: identity.workspace.id,
      memberId: identity.member.id,
      credentialVersion: identity.member.credentialVersion,
    },
    identity,
  };
  withoutCredential(record, credential);
  return { input, record, digest: sha256(canonical(record)), executed: false as const };
}
export async function previewTeamConnection(root: string, value: unknown) {
  return connectionPreview(root, value);
}
export async function saveTeamConnection(
  root: string,
  value: unknown,
  expectedPreviewDigest: string,
) {
  hash.parse(expectedPreviewDigest);
  const given = teamConnectionInputSchema.parse(value);
  const existing = await optionalTeamLocal(root, connectionPath(given.id), connectionSchema);
  if (existing) {
    const normalized = {
      ...given,
      origin: originOf(given.origin, given.allowLoopback),
      credentialFile: resolve(root, given.credentialFile),
    };
    const {
      version: _v,
      kind: _k,
      target: _t,
      identity: _i,
      createdAt: _c,
      previewDigest: _p,
      ...savedInput
    } = existing;
    if (
      existing.previewDigest !== expectedPreviewDigest ||
      canonical(savedInput) !== canonical(normalized)
    )
      throw new Error('Connection ID already records a different reviewed connection');
    return {
      state: 'saved' as const,
      record: await readTeamConnection(root, given.id),
      alreadyRecorded: true,
      executed: false as const,
    };
  }
  const prepared = await connectionPreview(root, value);
  if (prepared.digest !== expectedPreviewDigest)
    throw new Error('Team identity or connection changed since preview');
  await withLock(root, async () => {
    const current = await optionalTeamLocal(root, connectionPath(given.id), connectionSchema);
    if (current) {
      if (current.previewDigest !== expectedPreviewDigest)
        throw new Error('Connection was saved with different input');
      return;
    }
    await writeTeamLocal(
      root,
      connectionPath(given.id),
      connectionSchema.parse({
        version: 1,
        kind: 'team-connection',
        ...prepared.record,
        createdAt: new Date().toISOString(),
        previewDigest: prepared.digest,
      }),
    );
  });
  return {
    state: 'saved' as const,
    record: await readTeamConnection(root, given.id),
    alreadyRecorded: false,
    executed: false as const,
  };
}

/** Secrets stay in this closure. Re-read current credentials and identity for each operation. */
export async function openTeamClient(root: string, id: string) {
  const record = await readTeamConnection(root, id);
  const credential = await readCredential(root, record.credentialFile);
  const identity = identitySchema.parse(
    (await remoteJson(record.origin, '/api/team/me', credential)).value,
  );
  withoutCredential(identity, credential);
  if (
    identity.member.status !== 'active' ||
    identity.workspace.id !== record.target.teamId ||
    identity.member.id !== record.target.memberId
  )
    throw new Error('Credential identity differs from the explicitly saved team connection');
  return {
    record,
    identity,
    guard(value: unknown) {
      withoutCredential(value, credential);
    },
    async get(path: string, maximum = TEAM_LOCAL_BYTES) {
      const productRead =
        path === '/api/product/catalog' ||
        path === '/api/product/resources' ||
        path.startsWith('/api/product/resources?') ||
        path === '/api/product/projects' ||
        path.startsWith('/api/product/projects?') ||
        /^\/api\/product\/projects\/[a-f0-9-]{36}\/work$/.test(path) ||
        /^\/api\/product\/resources\/[a-f0-9-]{36}$/.test(path) ||
        /^\/api\/product\/resources\/[a-f0-9-]{36}\/contributions(?:\/[a-f0-9-]{36})?$/.test(path);
      if ((!path.startsWith('/api/team/') && !productRead) || /[\r\n\\#]/.test(path))
        throw new Error('Invalid team API path');
      const response = await remoteJson(record.origin, path, credential, undefined, maximum);
      withoutCredential(response.value, credential);
      return response.value;
    },
    async uploadArtifact(
      requestId: string,
      input: { name: string; mediaType: string; bytes: Buffer },
    ) {
      teamUuidSchema.parse(requestId);
      const response = await remoteArtifactUpload(record.origin, requestId, credential, input);
      withoutCredential(response.value, credential);
      return response.value;
    },
    async artifactReceipt(requestId: string) {
      teamUuidSchema.parse(requestId);
      const response = await remoteJson(
        record.origin,
        '/api/product/artifacts/requests/' + requestId,
        credential,
      );
      withoutCredential(response.value, credential);
      return response.value;
    },
    async post(path: string, payload: unknown) {
      if (
        (!path.startsWith('/api/team/') &&
          !/^\/api\/product\/resources\/[a-f0-9-]{36}\/contributions$/.test(path)) ||
        /[\r\n\\#]/.test(path)
      )
        throw new Error('Invalid team API path');
      withoutCredential(payload, credential);
      if (Buffer.byteLength(JSON.stringify(payload)) > 1024 * 1024)
        throw new Error('Team request exceeds the HTTP body limit');
      const response = await remoteJson(record.origin, path, credential, payload);
      withoutCredential(response.value, credential);
      return response.value;
    },
  };
}
export type TeamClient = Awaited<ReturnType<typeof openTeamClient>>;
export function teamRequirementContentDigest(value: TeamRequirementView) {
  const { revision: _r, createdAt: _c, updatedAt: _u, ...content } = value;
  return sha256(canonical(content));
}
export function parseTeamEventView(value: unknown): TeamEventView {
  return teamEventViewSchema.parse(value);
}
export function rawTeamEvent(value: TeamEventView) {
  const { appliesToCurrentRequirement: _a, supersededBy: _s, ...event } = value;
  if (event.kind === 'candidate') {
    const { review: _review, ...raw } = event;
    return teamEventSchema.parse(raw);
  }
  return teamEventSchema.parse(event);
}
export async function listRemoteTeamWork(
  root: string,
  connectionId: string,
  selection: TeamWorkQuery = {},
) {
  const options = teamWorkQuerySchema.parse(selection);
  const client = await openTeamClient(root, connectionId);
  const query = new URLSearchParams({
    limit: String(options.limit),
    ...(options.cursor ? { cursor: options.cursor } : {}),
    ...(options.q ? { q: options.q } : {}),
    ...(options.view !== 'all' ? { view: options.view } : {}),
    ...(options.project ? { project: options.project } : {}),
  });
  const parsed = teamWorkPageSchema.safeParse(await client.get('/api/team/work?' + query));
  if (!parsed.success)
    throw new TeamWorkQueryError(502, 'The team returned an invalid work page or coverage.');
  const value = parsed.data;
  return {
    records: value.items,
    issues: [],
    truncated: value.nextCursor !== null,
    nextCursor: value.nextCursor,
    coverage: value.coverage,
    identity: client.identity,
    connectionId,
    executed: false as const,
  };
}
const linkedWorkCursorSchema = z.strictObject({
  format: z.literal(1),
  kind: z.literal('linked-work'),
  connectionId: teamUuidSchema,
  connectionDigest: hash,
  workspaceId: teamUuidSchema,
  memberId: teamIdSchema,
  queryDigest: hash,
  after: teamIdSchema,
});

async function remoteWorkProjectScope(client: TeamClient, project: string | undefined) {
  if (!project) return undefined;
  if (project === 'unassigned') {
    const parsed = z
      .object({
        revision: z.number().int().nonnegative().safe(),
        projects: z.array(z.object({ workIds: z.array(teamIdSchema) })),
      })
      .safeParse(await client.get('/api/product/catalog'));
    if (!parsed.success)
      throw new TeamWorkQueryError(502, 'The team returned an invalid project catalog.');
    return {
      id: project,
      revision: parsed.data.revision,
      workIds: [...new Set(parsed.data.projects.flatMap((record) => record.workIds))].sort(
        compareText,
      ),
      exclude: true,
    };
  }
  const parsed = z
    .strictObject({
      projectId: teamUuidSchema,
      revision: z.number().int().positive().safe(),
      workIds: z.array(teamIdSchema),
    })
    .safeParse(await client.get('/api/product/projects/' + project + '/work'));
  if (!parsed.success || parsed.data.projectId !== project)
    throw new TeamWorkQueryError(502, 'The team returned an invalid or different project.');
  return {
    id: project,
    revision: parsed.data.revision,
    workIds: [...new Set(parsed.data.workIds)].sort(compareText),
    exclude: false,
  };
}

/** Read the exact saved associations; never page through unrelated team requirements. */
export async function listRemoteLinkedTeamWork(
  root: string,
  connectionId: string,
  references: readonly TeamLink[],
  selection: Pick<TeamWorkQuery, 'q' | 'cursor' | 'limit' | 'project'> = {},
) {
  const options = teamWorkQuerySchema
    .pick({ q: true, cursor: true, limit: true, project: true })
    .parse(selection);
  const client = await openTeamClient(root, connectionId);
  for (const reference of references)
    if (
      reference.state !== 'saved' ||
      reference.connectionId !== connectionId ||
      reference.connectionDigest !== client.record.digest ||
      reference.remote.teamId !== client.identity.workspace.id ||
      reference.remote.memberId !== client.identity.member.id
    )
      throw new TeamWorkQueryError(
        409,
        'A saved local association belongs to a different team connection. Review the association.',
      );
  const selected = [...references]
    .sort((a, b) => compareText(a.id, b.id))
    .map((reference) => ({
      id: reference.id,
      digest: reference.digest,
      requirementId: teamIdSchema.parse(reference.requirementId),
    }));
  const project = await remoteWorkProjectScope(client, options.project);
  const queryDigest = sha256(
    canonical({
      q: options.q,
      view: 'linked',
      references: selected,
      project: project
        ? {
            id: project.id,
            revision: project.revision,
            membership: sha256(canonical(project.workIds)),
          }
        : null,
    }),
  );
  let cursor: z.infer<typeof linkedWorkCursorSchema> | undefined;
  if (options.cursor) {
    try {
      if (!/^[a-zA-Z0-9_-]+$/.test(options.cursor)) throw new Error('Invalid cursor');
      cursor = linkedWorkCursorSchema.parse(
        JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8')),
      );
    } catch {
      throw new TeamWorkQueryError(400, 'Invalid local association page cursor.');
    }
    if (
      cursor.connectionId !== connectionId ||
      cursor.connectionDigest !== client.record.digest ||
      cursor.workspaceId !== client.identity.workspace.id ||
      cursor.memberId !== client.identity.member.id ||
      cursor.queryDigest !== queryDigest
    )
      throw new TeamWorkQueryError(
        409,
        'The team connection, member, local associations, project or filters changed. Reload the first page.',
      );
  }
  const membership = new Set(project?.workIds);
  const ids = [...new Set(selected.map((reference) => reference.requirementId))]
    .sort(compareText)
    .filter((id) => !project || (project.exclude ? !membership.has(id) : membership.has(id)))
    .filter((id) => !cursor || compareText(id, cursor.after) > 0);
  const records: z.infer<typeof teamWorkViewSchema>[] = [];
  let scanned = 0;
  let after: string | undefined;
  for (const id of ids.slice(0, TEAM_LINKED_WORK_SCAN_LIMIT)) {
    const response = await client.get('/api/team/requirements/' + encodeURIComponent(id) + '/work');
    const parsed = teamWorkViewSchema.safeParse(response);
    if (!parsed.success || parsed.data.requirement.id !== id)
      throw new TeamWorkQueryError(502, 'The team returned an invalid or different work record.');
    const row = parsed.data;
    scanned++;
    after = id;
    if (matchesTeamWork(row, { q: options.q, view: 'all' }, client.identity.member.id))
      records.push(row);
    if (records.length >= options.limit) break;
  }
  const complete = scanned === ids.length;
  const nextCursor =
    !complete && after
      ? Buffer.from(
          JSON.stringify({
            format: 1,
            kind: 'linked-work',
            connectionId,
            connectionDigest: client.record.digest,
            workspaceId: client.identity.workspace.id,
            memberId: client.identity.member.id,
            queryDigest,
            after,
          }),
        ).toString('base64url')
      : null;
  return {
    records,
    issues: [],
    truncated: !complete,
    nextCursor,
    coverage: { scanned, complete },
    identity: client.identity,
    connectionId,
    executed: false as const,
  };
}
export async function listRemoteTeamMembers(root: string, connectionId: string) {
  const client = await openTeamClient(root, connectionId);
  const value = z
    .strictObject({ members: z.array(teamMemberViewSchema).max(64) })
    .parse(await client.get('/api/team/members'));
  return { ...value, identity: client.identity, connectionId, executed: false as const };
}
export async function inspectRemoteTeamRequirement(
  root: string,
  connectionId: string,
  requirementId: string,
  selection: { limit?: number; cursor?: string } = {},
) {
  teamIdSchema.parse(requirementId);
  const options = z
    .strictObject({
      limit: z.number().int().min(1).max(50).optional(),
      cursor: z.string().min(1).max(1024).optional(),
    })
    .parse(selection);
  const client = await openTeamClient(root, connectionId);
  const endpoint = '/api/team/requirements/' + requirementId;
  const data = z
    .strictObject({ requirement: teamRequirementViewSchema, events: z.unknown() })
    .parse(await client.get(endpoint));
  if (data.requirement.id !== requirementId) throw new Error('Team requirement identity differs');
  const query = new URLSearchParams({
    ...(options.limit ? { limit: String(options.limit) } : {}),
    ...(options.cursor ? { cursor: options.cursor } : {}),
    order: 'desc',
  });
  const page = z
    .strictObject({ items: z.array(z.unknown()).max(50), nextCursor: z.string().nullable() })
    .parse(await client.get(endpoint + '/events?' + query));
  const events = { items: page.items.map(parseTeamEventView), nextCursor: page.nextCursor };
  const responsibility = teamResponsibilityViewSchema.parse(
    await client.get(endpoint + '/responsibility'),
  );
  const feedbackHandling = teamFeedbackHandlingListSchema.parse(
    await client.get(endpoint + '/feedback-handling'),
  );
  for (const observed of [responsibility, feedbackHandling])
    if (
      observed.requirementId !== requirementId ||
      observed.revision !== data.requirement.revision ||
      observed.contentRevision !== data.requirement.contentRevision
    )
      throw new Error(
        'The shared work changed during observation; refresh instead of combining different versions',
      );
  for (const event of events.items)
    if (
      event.sequence > data.requirement.revision ||
      event.appliesToCurrentRequirement !==
        (event.requirementRevision === data.requirement.contentRevision)
    )
      throw new Error('The shared event page has inconsistent requirement scope');
  const after = z
    .strictObject({ requirement: teamRequirementViewSchema, events: z.unknown() })
    .parse(await client.get(endpoint));
  if (canonical(after.requirement) !== canonical(data.requirement))
    throw new Error('The shared work changed while reading its event page; refresh the snapshot');
  return {
    connectionId,
    identity: client.identity,
    requirement: data.requirement,
    events,
    responsibility,
    feedbackHandling,
    executed: false as const,
  };
}
export async function inspectRemoteTeamEvent(
  root: string,
  connectionId: string,
  requirementId: string,
  eventId: string,
) {
  teamIdSchema.parse(requirementId);
  teamUuidSchema.parse(eventId);
  const client = await openTeamClient(root, connectionId);
  const observed = teamEventObservationSchema.parse(
    await client.get(`/api/team/requirements/${requirementId}/events/${eventId}`),
  );
  if (
    observed.requirementId !== requirementId ||
    observed.event.id !== eventId ||
    sha256(canonical(rawTeamEvent(observed.event))) !== observed.digest
  )
    throw new Error('The selected shared event or its digest differs');
  return observed;
}

/** Read one immutable candidate, including its full-history review projection. */
export async function inspectRemoteTeamCandidate(
  root: string,
  connectionId: string,
  requirementId: string,
  candidateId: string,
  digest?: string,
) {
  teamIdSchema.parse(requirementId);
  teamIdSchema.parse(candidateId);
  if (digest !== undefined) hash.parse(digest);
  const client = await openTeamClient(root, connectionId);
  const observed = teamEventObservationSchema.parse(
    await client.get(
      '/api/team/requirements/' +
        requirementId +
        '/candidates/' +
        candidateId +
        (digest === undefined ? '' : '?digest=' + digest),
    ),
  );
  if (
    observed.requirementId !== requirementId ||
    observed.event.kind !== 'candidate' ||
    observed.event.data.id !== candidateId ||
    (digest !== undefined && observed.event.data.digest !== digest) ||
    sha256(canonical(rawTeamEvent(observed.event))) !== observed.digest
  )
    throw new Error('The selected team candidate or original event digest differs.');
  const { digest: recordedDigest, trust: _trust, ...candidate } = observed.event.data;
  if (recordedDigest !== sha256(canonical({ requirementId, candidate })))
    throw new Error('The selected team candidate bytes differ from its immutable identity.');
  return observed;
}

const writeSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('team-remote-write'),
  requestId: teamUuidSchema,
  connectionId: teamUuidSchema,
  connectionDigest: hash,
  requirementId: teamIdSchema,
  taskId: z.string().optional(),
  operation: z.enum(['candidate', 'responsibility', 'feedback-handling']),
  target: z.strictObject({ origin: z.string(), teamId: teamUuidSchema, memberId: teamIdSchema }),
  input: z.unknown(),
  payload: z.record(z.string(), z.unknown()),
  context: z.unknown(),
  inputDigest: hash,
  previewDigest: hash,
  createdAt: z.string().datetime(),
});
export type TeamRemoteWrite = z.infer<typeof writeSchema>;
const attemptSchema = z.strictObject({
  state: z.enum(['unknown', 'rejected']),
  issue: z.string().max(4096),
  requestDigest: hash,
});
const requestPath = (id: string) => `.clinx/team-requests/${teamUuidSchema.parse(id)}/request.json`;
const receiptPath = (id: string) => `.clinx/team-requests/${teamUuidSchema.parse(id)}/receipt.json`;
const attemptPath = (id: string) => `.clinx/team-requests/${teamUuidSchema.parse(id)}/attempt.json`;
function writeEndpoint(record: TeamRemoteWrite) {
  const suffix = record.operation === 'candidate' ? 'candidates' : record.operation;
  return `/api/team/requirements/${record.requirementId}/${suffix}`;
}
export function remoteWritePreview(
  input: unknown,
  spec: Omit<
    TeamRemoteWrite,
    'version' | 'kind' | 'previewDigest' | 'createdAt' | 'input' | 'inputDigest'
  >,
) {
  const inputDigest = sha256(
    canonical({
      operation: spec.operation,
      requirementId: spec.requirementId,
      input: spec.payload,
    }),
  );
  const record = { ...spec, input, inputDigest };
  return { input, record, digest: sha256(canonical(record)), executed: false as const };
}
export async function readTeamRemoteWrite(root: string, requestId: string) {
  const record = await readTeamLocal(root, requestPath(requestId), writeSchema);
  const { version: _v, kind: _k, createdAt: _c, previewDigest, ...prepared } = record;
  if (
    record.requestId !== requestId ||
    sha256(canonical(prepared)) !== previewDigest ||
    record.payload.requestId !== requestId ||
    record.inputDigest !==
      sha256(
        canonical({
          operation: record.operation,
          requirementId: record.requirementId,
          input: record.payload,
        }),
      )
  )
    throw new Error('The saved team request has changed or has a different binding');
  return record;
}
function matchedReceipt(record: TeamRemoteWrite, value: unknown): TeamMutationReceipt {
  const receipt = teamMutationReceiptSchema.parse(value);
  if (
    receipt.requestId !== record.requestId ||
    receipt.requirementId !== record.requirementId ||
    receipt.operation !== record.operation ||
    receipt.actorId !== record.target.memberId ||
    receipt.inputDigest !== record.inputDigest ||
    receipt.eventId !== record.requestId ||
    receipt.revision !== Number(record.payload.expectedRevision) + 1
  )
    throw new Error('The team receipt does not match this exact member, request and input');
  return receipt;
}
async function retainReceipt(root: string, record: TeamRemoteWrite, receipt: TeamMutationReceipt) {
  await withLock(root, async () => {
    const existing = await optionalTeamLocal(
      root,
      receiptPath(record.requestId),
      teamMutationReceiptSchema,
    );
    if (existing) {
      if (canonical(existing) !== canonical(receipt))
        throw new Error('A different team receipt is already retained');
      return;
    }
    await writeTeamLocal(root, receiptPath(record.requestId), receipt);
  });
}
function outcome(
  record: TeamRemoteWrite,
  state: 'confirmed' | 'rejected' | 'unknown',
  receipt: TeamMutationReceipt | null,
  issue: string | null,
) {
  return {
    state,
    requestId: record.requestId,
    taskId: record.taskId ?? null,
    record,
    receipt,
    issue,
    executed: false as const,
    acceptance: 'not-assessed' as const,
  };
}
export async function readTeamRemoteWriteStatus(root: string, requestId: string) {
  const record = await readTeamRemoteWrite(root, requestId);
  const saved = await optionalTeamLocal(root, receiptPath(requestId), teamMutationReceiptSchema);
  if (saved) return outcome(record, 'confirmed', matchedReceipt(record, saved), null);
  const attempt = await optionalTeamLocal(root, attemptPath(requestId), attemptSchema);
  if (attempt && attempt.requestDigest !== sha256(canonical(record)))
    throw new Error('Team submission attempt belongs to a different request');
  return outcome(
    record,
    attempt?.state ?? 'unknown',
    null,
    attempt?.issue ??
      'No exact receipt is retained; read the original receipt without resubmitting.',
  );
}
export async function inspectTeamRemoteWrite(root: string, requestId: string) {
  const record = await readTeamRemoteWrite(root, requestId);
  const saved = await optionalTeamLocal(root, receiptPath(requestId), teamMutationReceiptSchema);
  if (saved) return outcome(record, 'confirmed', matchedReceipt(record, saved), null);
  const attempt = await optionalTeamLocal(root, attemptPath(requestId), attemptSchema);
  if (attempt && attempt.requestDigest !== sha256(canonical(record)))
    throw new Error('Team submission attempt belongs to a different request');
  try {
    const client = await openTeamClient(root, record.connectionId);
    if (
      client.record.digest !== record.connectionDigest ||
      client.record.origin !== record.target.origin ||
      client.identity.workspace.id !== record.target.teamId ||
      client.identity.member.id !== record.target.memberId
    )
      throw new Error('Team request identity changed');
    const value = await client.get(
      `/api/team/requirements/${record.requirementId}/requests/${requestId}`,
    );
    const receipt = matchedReceipt(record, value);
    await retainReceipt(root, record, receipt);
    return outcome(record, 'confirmed', receipt, null);
  } catch {
    return outcome(
      record,
      attempt?.state === 'rejected' ? 'rejected' : 'unknown',
      null,
      attempt?.issue ??
        'No matching team receipt is confirmed. The original request is retained and is not resent.',
    );
  }
}
export async function submitTeamRemoteWrite(
  root: string,
  preview: ReturnType<typeof remoteWritePreview>,
  expectedDigest: string,
  beforePost?: () => Promise<void>,
) {
  hash.parse(expectedDigest);
  if (preview.digest !== expectedDigest)
    throw new Error('The team submission changed since preview');
  const requestId = preview.record.requestId;
  let dispatchedByThisCall = false;
  await withLock(root, async () => {
    const existing = await optionalTeamLocal(root, requestPath(requestId), writeSchema);
    if (existing) {
      if (
        existing.previewDigest !== expectedDigest ||
        canonical(existing.input) !== canonical(preview.input)
      )
        throw new Error('Request ID already belongs to another reviewed team submission');
      return;
    }
    const client = await openTeamClient(root, preview.record.connectionId);
    client.guard(preview.record);
    if (
      client.record.digest !== preview.record.connectionDigest ||
      client.identity.workspace.id !== preview.record.target.teamId ||
      client.identity.member.id !== preview.record.target.memberId
    )
      throw new Error('The selected team identity changed before reservation');
    const record = writeSchema.parse({
      version: 1,
      kind: 'team-remote-write',
      ...preview.record,
      previewDigest: expectedDigest,
      createdAt: new Date().toISOString(),
    });
    await writeTeamLocal(root, requestPath(requestId), record);
    dispatchedByThisCall = true;
  });
  if (!dispatchedByThisCall) return inspectTeamRemoteWrite(root, requestId);
  const record = await readTeamRemoteWrite(root, requestId);
  try {
    if (beforePost) await beforePost();
    const client = await openTeamClient(root, record.connectionId);
    if (client.record.digest !== record.connectionDigest)
      throw new Error('The team connection changed after reservation');
    const value = z
      .strictObject({ receipt: teamMutationReceiptSchema, replayed: z.boolean() })
      .parse(await client.post(writeEndpoint(record), record.payload));
    const receipt = matchedReceipt(record, value.receipt);
    await retainReceipt(root, record, receipt);
    return outcome(record, 'confirmed', receipt, null);
  } catch (error) {
    const attempt = {
      state:
        error instanceof TeamResponseError && error.rejected
          ? ('rejected' as const)
          : ('unknown' as const),
      issue:
        error instanceof TeamResponseError
          ? error.message
          : 'Team submission or receipt retention is unconfirmed; inspect the original receipt without replay.',
      requestDigest: sha256(canonical(record)),
    };
    try {
      await writeTeamLocal(root, attemptPath(requestId), attempt);
    } catch {
      /* The request remains authoritative even when an observation cannot be retained. */
    }
    return outcome(record, attempt.state, null, attempt.issue);
  }
}
export async function listTeamRemoteWrites(root: string) {
  return listTeamLocal(root, '.clinx/team-requests', (id) => readTeamRemoteWrite(root, id));
}

export async function previewTeamAction(root: string, value: unknown) {
  const input = teamRemoteActionInputSchema.parse(value);
  const client = await openTeamClient(root, input.connectionId);
  const remote = z
    .strictObject({ requirement: teamRequirementViewSchema, events: z.unknown() })
    .parse(await client.get('/api/team/requirements/' + input.requirementId));
  if (remote.requirement.id !== input.requirementId)
    throw new Error('Remote work identity differs');
  const payload = {
    requestId: input.requestId,
    expectedRevision: remote.requirement.revision,
    ...(input.operation === 'responsibility'
      ? { responsibility: input.data }
      : { handling: input.data }),
  };
  const preview = remoteWritePreview(input, {
    requestId: input.requestId,
    connectionId: input.connectionId,
    connectionDigest: client.record.digest,
    requirementId: input.requirementId,
    operation: input.operation,
    target: {
      origin: client.record.origin,
      teamId: client.identity.workspace.id,
      memberId: client.identity.member.id,
    },
    payload,
    context: { requirement: remote.requirement, identity: client.identity },
  });
  client.guard(preview);
  return preview;
}
export async function submitTeamAction(root: string, value: unknown, expectedDigest: string) {
  const input = teamRemoteActionInputSchema.parse(value);
  const saved = await optionalTeamLocal(root, requestPath(input.requestId), writeSchema);
  if (saved) {
    if (saved.previewDigest !== expectedDigest || canonical(saved.input) !== canonical(input))
      throw new Error('Action ID already belongs to different input');
    return inspectTeamRemoteWrite(root, input.requestId);
  }
  return submitTeamRemoteWrite(root, await previewTeamAction(root, input), expectedDigest);
}
export async function inspectTeamAction(
  root: string,
  requestId: string,
  scope: { connectionId?: string; requirementId?: string } = {},
) {
  const record = await readTeamRemoteWrite(root, requestId);
  if (!['responsibility', 'feedback-handling'].includes(record.operation))
    throw new Error('This request is not a shared action');
  if (
    (scope.connectionId !== undefined && scope.connectionId !== record.connectionId) ||
    (scope.requirementId !== undefined && scope.requirementId !== record.requirementId)
  )
    throw new Error('This team action belongs to another selected work item');
  return inspectTeamRemoteWrite(root, requestId);
}
