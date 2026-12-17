import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { TeamStoreError } from './team-errors.js';
import {
  boundedPath,
  canonical,
  compareText,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import {
  teamCandidateSaveSchema,
  teamAcceptanceItems,
  type TeamCandidateReview,
  teamDecisionSaveSchema,
  teamEventKindSchema,
  teamEventSchema,
  teamFeedbackSaveSchema,
  teamResponsibilitySaveSchema,
  teamFeedbackHandlingSaveSchema,
  teamIdSchema,
  teamMemberInputSchema,
  teamMemberViewSchema,
  teamMutationReceiptSchema,
  teamRequirementContentSchema,
  teamRequirementCreateSchema,
  teamRequirementRevisionSchema,
  teamRequirementViewSchema,
  teamWorkspaceSchema,
  teamWorkspaceSettingsSchema,
  teamWorkspaceUpdateSchema,
  teamActorSchema,
  teamUuidSchema,
  teamWorkQuerySchema,
  type TeamWorkQuery,
  type TeamWorkPage,
  type TeamActor,
  type TeamEvent,
  type TeamEventKind,
  type TeamEventView,
  type TeamMemberView,
  type TeamMutationReceipt,
  type TeamMutationResult,
  type TeamPage,
  type TeamRequirementView,
  type TeamRole,
  type TeamWorkspace,
  type TeamWorkspaceSettings,
  type TeamEventObservation,
  type TeamResponsibilityState,
  type TeamResponsibilityView,
  type TeamFeedbackHandlingView,
  type TeamFeedbackHandlingList,
  type TeamWorkView,
} from './schema.js';
import { matchesTeamWork, TEAM_WORK_SCAN_LIMIT } from './team-work-query.js';

import {
  selectedTeamPostgres,
  withTeamPostgres,
  readPostgresTeamRecord,
  createPostgresTeamRecord,
  replacePostgresTeamRecord,
  listPostgresTeamRecords,
  initializePostgresTeam,
  attachPostgresTeam,
} from './team-postgres.js';

const MAX_MEMBERS = 64;
const MAX_POSTGRES_REQUIREMENTS = 4096;
const HISTORY_SEGMENT_BYTES = 256 * 1024;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_STATE_BYTES = 128 * 1024;
const credentialPattern = /^[a-f0-9]{64}$/;
const memberRecordSchema = teamMemberViewSchema.extend({
  credentialDigest: z.string().regex(credentialPattern),
});
const workspaceHeadSchema = z.strictObject({
  requestId: teamUuidSchema,
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  workspaceDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
const workspaceRequestSchema = z.strictObject({
  format: z.literal(1),
  input: teamWorkspaceUpdateSchema,
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  baseDigest: z.string().regex(/^[a-f0-9]{64}$/),
  actor: teamActorSchema,
  workspace: teamWorkspaceSettingsSchema,
});
const workspaceCommitSchema = workspaceHeadSchema.extend({ format: z.literal(1) });
type WorkspaceRequest = z.infer<typeof workspaceRequestSchema>;
const MAX_WORKSPACE_REQUEST_BYTES = 256 * 1024;
const stateSchema = z.strictObject({
  format: z.literal(1),
  workspace: teamWorkspaceSchema,
  workspaceHead: workspaceHeadSchema.optional(),
  // Absence retains the original path-derived catalog. Never add this on read or reopen.
  catalogNamespace: z.literal('workspace-uuid-v1').optional(),
  members: z.array(memberRecordSchema).max(MAX_MEMBERS),
});
const recordSchema = z.strictObject({
  format: z.literal(1),
  requirement: teamRequirementViewSchema,
  events: z.array(teamEventSchema).min(1),
  receipts: z.array(teamMutationReceiptSchema).min(1),
});

const historyReferenceSchema = z
  .strictObject({
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    firstSequence: z.number().int().positive().safe(),
    lastSequence: z.number().int().positive().safe(),
  })
  .refine((value) => value.firstSequence <= value.lastSequence);
type HistoryReference = z.infer<typeof historyReferenceSchema>;
const historySegmentSchema = z.strictObject({
  format: z.literal(1),
  requirementId: teamIdSchema,
  previous: historyReferenceSchema.nullable(),
  events: z.array(teamEventSchema).min(1),
  receipts: z.array(teamMutationReceiptSchema).min(1),
});
type HistorySegment = z.infer<typeof historySegmentSchema>;
const segmentedRecordSchema = z.strictObject({
  format: z.literal(2),
  requirement: teamRequirementViewSchema,
  history: historyReferenceSchema,
});
const storedRecordSchema = z.union([recordSchema, segmentedRecordSchema]);
const listCursorSchema = z.strictObject({
  format: z.literal(1),
  workspaceId: z.string().uuid(),
  after: teamIdSchema,
});
const workCursorSchema = z.strictObject({
  format: z.literal(1),
  kind: z.literal('work'),
  workspaceId: teamUuidSchema,
  memberId: teamIdSchema,
  queryDigest: z.string().regex(/^[a-f0-9]{64}$/),
  after: teamIdSchema,
});
const workProjectScopeSchema = z.strictObject({
  id: z.union([teamUuidSchema, z.literal('unassigned')]),
  revision: z.number().int().nonnegative().safe(),
  workIds: z.array(teamIdSchema),
  exclude: z.boolean().default(false),
});
const eventCursorSchema = z.strictObject({
  format: z.literal(1),
  requirementId: teamIdSchema,
  kind: teamEventKindSchema.nullable(),
  order: z.enum(['asc', 'desc']),
  snapshot: z.number().int().min(1).safe(),
  contentRevision: z.number().int().min(1).safe(),
  position: z.number().int().min(1).safe(),
});
type State = z.infer<typeof stateSchema>;
type RecordFile = z.infer<typeof recordSchema>;
type Content = z.infer<typeof teamRequirementContentSchema>;

export { TeamStoreError } from './team-errors.js';

function fail(status: number, code: string, message: string): never {
  throw new TeamStoreError(status, code, message);
}
function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    fail(400, 'invalid_request', 'The request does not match the team protocol.');
  // Omitted optional properties have one representation for receipt digests.
  return JSON.parse(JSON.stringify(result.data)) as T;
}
function canonicalRequestId(value: string): string {
  return input(teamUuidSchema, value);
}
function corrupt(): never {
  return fail(500, 'invalid_store', 'The team store needs local inspection before use.');
}
function stored<T>(schema: z.ZodType<T>, bytes: Buffer): T {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    return corrupt();
  }
  const result = schema.safeParse(value);
  if (!result.success) return corrupt();
  return result.data;
}
function nodeCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}
function checkOwner(info: Stats): void {
  const uid = process.getuid?.();
  if ((info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid))
    fail(500, 'unsafe_directory', 'Use a private team data directory owned by this user.');
}
async function privateRoot(directory: string): Promise<string> {
  if (typeof directory !== 'string' || !directory.trim() || directory.includes('\0'))
    fail(400, 'invalid_request', 'A team data directory is required.');
  const path = resolve(directory);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink())
    fail(500, 'unsafe_directory', 'The team data directory must be a real directory.');
  checkOwner(info);
  return realpath(path);
}
async function privateDirectory(root: string, relative: string): Promise<string> {
  const path = await boundedPath(root, relative);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) return corrupt();
  checkOwner(info);
  return path;
}
async function createPrivate(root: string, relative: string, bytes: Buffer | string) {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return createPostgresTeamRecord(postgres, relative, bytes);
  await writeNew(await boundedPath(root, relative, true), bytes);
}
async function syncPrivateDirectory(root: string, relative: string) {
  if (await selectedTeamPostgres(root)) return;
  await syncDirectory(relative === '.' ? root : await privateDirectory(root, relative));
}
async function readPrivate(root: string, relative: string, maximum: number): Promise<Buffer> {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return readPostgresTeamRecord(root, postgres, relative, maximum);
  const path = await boundedPath(root, relative);
  const info = await lstat(path);
  // writeNew may leave a second private temporary name after an interrupted publication.
  if (!info.isFile() || info.isSymbolicLink()) return corrupt();
  checkOwner(info);
  return readBounded(path, maximum);
}
async function locked<T>(root: string, action: () => Promise<T>): Promise<T> {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return withTeamPostgres(root, postgres, action);
  try {
    await mkdir(await boundedPath(root, '.clinx', true), { mode: 0o700 });
  } catch (error) {
    if (nodeCode(error) !== 'EEXIST') throw error;
  }
  await privateDirectory(root, '.clinx');
  try {
    return await withLock(root, action);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Another clinx writer holds'))
      fail(423, 'busy', 'Another team writer is active. Read the request receipt before retrying.');
    throw error;
  }
}
async function replacePrivate(
  root: string,
  relative: string,
  previous: Buffer,
  value: unknown,
  maximum: number,
): Promise<void> {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  if (bytes.length > maximum)
    fail(413, 'too_large', 'The team record has reached its storage limit.');
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return replacePostgresTeamRecord(postgres, relative, previous, bytes);
  const path = await boundedPath(root, relative);
  const temporary = join(dirname(path), '.clinx-team-' + randomUUID() + '.tmp');
  await writeNew(temporary, bytes);
  try {
    if (!(await readPrivate(root, relative, maximum)).equals(previous))
      fail(409, 'conflict', 'The saved record changed. Reload it before making a new decision.');
    await rename(temporary, path);
    await syncDirectory(dirname(path));
  } finally {
    await unlink(temporary).catch((error: unknown) => {
      if (nodeCode(error) !== 'ENOENT') throw error;
    });
  }
}
async function readState(root: string): Promise<{ state: State; bytes: Buffer }> {
  const bytes = await readPrivate(root, 'team.json', MAX_STATE_BYTES);
  const state = stored(stateSchema, bytes);
  const postgres = await selectedTeamPostgres(root);
  if (
    postgres &&
    (state.workspace.id !== postgres.workspaceId || state.catalogNamespace !== 'workspace-uuid-v1')
  )
    return corrupt();
  if (
    new Set(state.members.map((member) => member.id.toLowerCase())).size !== state.members.length ||
    new Set(state.members.map((member) => member.credentialDigest)).size !== state.members.length
  )
    return corrupt();
  return { state, bytes };
}
function memberView(member: State['members'][number]): TeamMemberView {
  const { credentialDigest: _, ...view } = member;
  return view;
}
function authenticate(state: State, credential: string): TeamMemberView {
  if (typeof credential !== 'string' || !credentialPattern.test(credential))
    fail(401, 'unauthorized', 'A current member credential is required.');
  const given = Buffer.from(sha256(credential), 'hex');
  let found: TeamMemberView | undefined;
  // Compare all records; credentials and their digests are never returned in a read.
  for (const member of state.members) {
    const match = timingSafeEqual(given, Buffer.from(member.credentialDigest, 'hex'));
    if (match && member.status === 'active') found = memberView(member);
  }
  if (!found) fail(401, 'unauthorized', 'A current member credential is required.');
  return found;
}
function permitted(role: TeamRole, kind: TeamEventKind): boolean {
  return (
    role === 'maintainer' ||
    (role === 'contributor' &&
      (kind === 'created' ||
        kind === 'revised' ||
        kind === 'candidate' ||
        kind === 'feedback' ||
        kind === 'responsibility' ||
        kind === 'feedback-handling')) ||
    (role === 'reviewer' && (kind === 'decision' || kind === 'feedback'))
  );
}
function authorize(member: TeamMemberView, kind: TeamEventKind): void {
  if (!permitted(member.role, kind))
    fail(403, 'forbidden', 'This member role cannot perform this operation.');
}
async function identity(directory: string, credential: string) {
  const root = await privateRoot(directory);
  const { state } = await readState(root);
  return { root, state, member: authenticate(state, credential) };
}

/** Local administration only. This function is intentionally not exposed over HTTP. */
export async function initTeamStore(
  directory: string,
  value: { name: string },
): Promise<TeamWorkspace> {
  const name = input(teamWorkspaceSchema.pick({ name: true }), value).name;
  if (typeof directory !== 'string' || !directory.trim() || directory.includes('\0'))
    fail(400, 'invalid_request', 'A team data directory is required.');
  await mkdir(resolve(directory), { recursive: true, mode: 0o700 });
  const root = await privateRoot(directory);
  if (await selectedTeamPostgres(root))
    fail(409, 'conflict', 'This root is bound to PostgreSQL. Use the original database workspace.');
  return locked(root, async () => {
    try {
      const existing = await readState(root);
      if (existing.state.workspace.name !== name)
        fail(409, 'conflict', 'This directory already belongs to another named team workspace.');
      await privateDirectory(root, 'requirements');
      return existing.state.workspace;
    } catch (error) {
      if (nodeCode(error) !== 'ENOENT') throw error;
    }
    // A nonempty directory with no state is not silently adopted as a team store.
    const entries = await opendir(root);
    for await (const entry of entries) {
      if (entry.name !== '.clinx')
        fail(409, 'conflict', 'Initialize a new empty private team data directory.');
    }
    // Unlike catalog spaces, the attachment tree is not namespaced by workspace ID.
    // A replacement team must never inherit the previous team's files or receipts.
    try {
      await lstat(join(root, '.clinx', 'team-artifacts'));
      fail(409, 'conflict', 'Existing team artifacts require a separate new team directory.');
    } catch (error) {
      if (nodeCode(error) !== 'ENOENT') throw error;
    }
    const workspace = teamWorkspaceSchema.parse({
      id: randomUUID(),
      name,
      createdAt: new Date().toISOString(),
    });
    const state: State = {
      format: 1,
      workspace,
      catalogNamespace: 'workspace-uuid-v1',
      members: [],
    };
    await mkdir(await boundedPath(root, 'requirements', true), { mode: 0o700 });
    await writeNew(
      await boundedPath(root, 'team.json', true),
      JSON.stringify(state, null, 2) + '\n',
    );
    return workspace;
  });
}
/** Local operator selects an exact new database workspace; member APIs use
 * the same domain validators as the file store, without a filesystem replica. */
export async function initTeamPostgresStore(
  directory: string,
  workspaceId: string,
  value: { name: string },
) {
  workspaceId = input(teamUuidSchema, workspaceId);
  const name = input(teamWorkspaceSchema.pick({ name: true }), value).name;
  const workspace = teamWorkspaceSchema.parse({
    id: workspaceId,
    name,
    createdAt: new Date().toISOString(),
  });
  const state: State = { format: 1, workspace, catalogNamespace: 'workspace-uuid-v1', members: [] };
  await initializePostgresTeam(
    directory,
    workspaceId,
    new Map([['team.json', Buffer.from(JSON.stringify(state, null, 2) + '\n')]]),
  );
  return workspace;
}
export async function attachTeamPostgresStore(directory: string, workspaceId: string) {
  const binding = await attachPostgresTeam(directory, input(teamUuidSchema, workspaceId));
  const root = await privateRoot(directory);
  const { state } = await readState(root);
  if (state.workspace.id !== binding.workspaceId) return corrupt();
  return state.workspace;
}
export async function listTeamMembers(directory: string): Promise<TeamMemberView[]> {
  const root = await privateRoot(directory);
  return (await readState(root)).state.members.map(memberView);
}
export async function addTeamMember(
  directory: string,
  value: { id: string; name: string; role: TeamRole },
): Promise<{ member: TeamMemberView; credential: string }> {
  const given = input(teamMemberInputSchema, value);
  const root = await privateRoot(directory);
  return locked(root, async () => {
    const { state, bytes } = await readState(root);
    if (state.members.some((member) => member.id.toLowerCase() === given.id.toLowerCase()))
      fail(409, 'conflict', 'A member with this ID already exists; rotate or revoke that member.');
    if (state.members.length >= MAX_MEMBERS)
      fail(413, 'too_large', 'The team member limit has been reached.');
    const credential = randomBytes(32).toString('hex');
    const now = new Date().toISOString();
    const record = {
      ...given,
      status: 'active' as const,
      credentialVersion: 1,
      createdAt: now,
      updatedAt: now,
      credentialDigest: sha256(credential),
    };
    state.members.push(record);
    await replacePrivate(root, 'team.json', bytes, state, MAX_STATE_BYTES);
    return { member: memberView(record), credential };
  });
}
export async function rotateTeamMemberCredential(
  directory: string,
  id: string,
): Promise<{ member: TeamMemberView; credential: string }> {
  id = input(teamIdSchema, id);
  const root = await privateRoot(directory);
  return locked(root, async () => {
    const { state, bytes } = await readState(root);
    const member = state.members.find((item) => item.id === id);
    if (!member) fail(404, 'not_found', 'The member was not found.');
    if (member.status !== 'active')
      fail(409, 'conflict', 'A revoked member cannot be reactivated by rotating a credential.');
    const credential = randomBytes(32).toString('hex');
    member.credentialDigest = sha256(credential);
    member.credentialVersion++;
    member.updatedAt = new Date().toISOString();
    await replacePrivate(root, 'team.json', bytes, state, MAX_STATE_BYTES);
    return { member: memberView(member), credential };
  });
}
export async function revokeTeamMember(directory: string, id: string): Promise<TeamMemberView> {
  id = input(teamIdSchema, id);
  const root = await privateRoot(directory);
  return locked(root, async () => {
    const { state, bytes } = await readState(root);
    const member = state.members.find((item) => item.id === id);
    if (!member) fail(404, 'not_found', 'The member was not found.');
    if (member.status === 'active') {
      member.status = 'revoked';
      member.updatedAt = new Date().toISOString();
      await replacePrivate(root, 'team.json', bytes, state, MAX_STATE_BYTES);
    }
    return memberView(member);
  });
}

/** Remote administration rechecks the current maintainer under the team writer lock. */
export async function administerTeamMember(
  directory: string,
  credential: string,
  operation: 'create' | 'update' | 'rotate' | 'revoke',
  memberId: string | undefined,
  value: unknown,
): Promise<{ member: TeamMemberView; credential?: string }> {
  const root = await privateRoot(directory);
  return locked(root, async () => {
    const { state, bytes } = await readState(root);
    const actor = authenticate(state, credential);
    if (actor.role !== 'maintainer')
      fail(403, 'forbidden', 'Only a current team maintainer can manage members.');
    if (operation === 'create') {
      const given = input(teamMemberInputSchema, value);
      if (state.members.some((member) => member.id.toLowerCase() === given.id.toLowerCase()))
        fail(
          409,
          'conflict',
          'A member with this ID already exists. Inspect it before explicitly rotating its credential.',
        );
      if (state.members.length >= MAX_MEMBERS)
        fail(413, 'too_large', 'The team member limit has been reached.');
      const secret = randomBytes(32).toString('hex');
      const now = new Date().toISOString();
      const member = {
        ...given,
        status: 'active' as const,
        credentialVersion: 1,
        createdAt: now,
        updatedAt: now,
        credentialDigest: sha256(secret),
      };
      state.members.push(member);
      await replacePrivate(root, 'team.json', bytes, state, MAX_STATE_BYTES);
      return { member: memberView(member), credential: secret };
    }
    const id = input(teamIdSchema, memberId);
    const member = state.members.find((item) => item.id === id);
    if (!member) return fail(404, 'not_found', 'The member was not found.');
    const basic = z.strictObject({ expectedCredentialVersion: z.number().int().positive().safe() });
    const update =
      operation === 'update'
        ? input(
            basic
              .extend({
                expectedUpdatedAt: z.string().datetime(),
                name: teamMemberInputSchema.shape.name.optional(),
                role: teamMemberInputSchema.shape.role.optional(),
              })
              .refine((item) => item.name !== undefined || item.role !== undefined),
            value,
          )
        : undefined;
    const given = update ?? input(basic, value);
    if (member.credentialVersion !== given.expectedCredentialVersion)
      fail(
        409,
        'conflict',
        'The member credential changed. Inspect the current member before requesting another change.',
      );
    if (update && member.updatedAt !== update.expectedUpdatedAt)
      fail(
        409,
        'conflict',
        'This member changed since it was viewed. Compare the current role before saving.',
      );
    const demoting = update && update.role !== undefined && update.role !== 'maintainer';
    if (
      (operation === 'revoke' || demoting) &&
      member.status === 'active' &&
      member.role === 'maintainer' &&
      !state.members.some(
        (other) =>
          other.id !== member.id && other.status === 'active' && other.role === 'maintainer',
      )
    )
      fail(
        409,
        'last_maintainer',
        'Keep at least one active maintainer. Add another maintainer before changing this member.',
      );
    if (operation === 'revoke' && member.status === 'revoked')
      return { member: memberView(member) };
    if (member.status !== 'active')
      fail(
        409,
        'conflict',
        'A revoked member cannot be reactivated by editing or rotating a credential.',
      );
    let secret: string | undefined;
    if (operation === 'rotate') {
      secret = randomBytes(32).toString('hex');
      member.credentialDigest = sha256(secret);
      member.credentialVersion++;
    } else if (operation === 'revoke') member.status = 'revoked';
    else if (update) {
      if (update.name !== undefined) member.name = update.name;
      if (update.role !== undefined) member.role = update.role;
    }
    member.updatedAt = new Date(
      Math.max(Date.now(), Date.parse(member.updatedAt) + 1),
    ).toISOString();
    await replacePrivate(root, 'team.json', bytes, state, MAX_STATE_BYTES);
    return { member: memberView(member), ...(secret ? { credential: secret } : {}) };
  });
}

function workspaceSettings(workspace: TeamWorkspace): TeamWorkspaceSettings {
  return teamWorkspaceSettingsSchema.parse({
    ...workspace,
    description: workspace.description ?? '',
    workingAgreement: workspace.workingAgreement ?? '',
    revision: workspace.revision ?? 1,
    updatedAt: workspace.updatedAt ?? workspace.createdAt,
  });
}
const workspaceRequestPath = (requestId: string) => 'workspace-requests/' + requestId + '.json';
const workspaceCommitPath = (requestId: string) =>
  'workspace-requests/' + requestId + '.committed.json';
function workspaceHead(request: WorkspaceRequest) {
  return {
    requestId: request.input.requestId,
    inputDigest: request.inputDigest,
    workspaceDigest: sha256(canonical(request.workspace)),
  };
}
async function workspaceRequest(
  root: string,
  state: State,
  requestId: string,
): Promise<WorkspaceRequest | null> {
  let bytes: Buffer;
  try {
    bytes = await readPrivate(root, workspaceRequestPath(requestId), MAX_WORKSPACE_REQUEST_BYTES);
  } catch (error) {
    if (nodeCode(error) === 'ENOENT') return null;
    throw error;
  }
  const request = stored(workspaceRequestSchema, bytes);
  if (
    request.input.requestId !== requestId ||
    request.inputDigest !== sha256(canonical(request.input)) ||
    request.workspace.id !== state.workspace.id ||
    request.workspace.createdAt !== state.workspace.createdAt ||
    request.workspace.revision !== request.input.expectedRevision + 1 ||
    Object.entries(request.input.changes).some(
      ([key, value]) => request.workspace[key as keyof TeamWorkspaceSettings] !== value,
    )
  )
    return corrupt();
  return request;
}
async function workspaceCommitted(
  root: string,
  state: State,
  request: WorkspaceRequest,
): Promise<boolean> {
  const expected = workspaceHead(request);
  if (state.workspaceHead?.requestId === expected.requestId) {
    if (
      canonical(state.workspaceHead) !== canonical(expected) ||
      canonical(workspaceSettings(state.workspace)) !== canonical(request.workspace)
    )
      return corrupt();
    return true;
  }
  try {
    const marker = stored(
      workspaceCommitSchema,
      await readPrivate(root, workspaceCommitPath(expected.requestId), 2048),
    );
    if (canonical(marker) !== canonical({ format: 1, ...expected })) return corrupt();
    return true;
  } catch (error) {
    if (nodeCode(error) === 'ENOENT') return false;
    throw error;
  }
}
async function ensureWorkspaceRequests(root: string): Promise<void> {
  if (await selectedTeamPostgres(root)) return;
  try {
    await mkdir(await boundedPath(root, 'workspace-requests', true), { mode: 0o700 });
  } catch (error) {
    if (nodeCode(error) !== 'EEXIST') throw error;
  }
  await privateDirectory(root, 'workspace-requests');
}
/** The atomic team head proves the latest save. Before replacing it, retain its
 * proof separately, so an older lost response can still be reconciled exactly. */
async function preserveWorkspaceReceipt(root: string, state: State): Promise<void> {
  if (!state.workspaceHead) return;
  const request = await workspaceRequest(root, state, state.workspaceHead.requestId);
  if (!request || !(await workspaceCommitted(root, state, request))) return corrupt();
  const marker = { format: 1 as const, ...workspaceHead(request) };
  try {
    const existing = stored(
      workspaceCommitSchema,
      await readPrivate(root, workspaceCommitPath(marker.requestId), 2048),
    );
    if (canonical(existing) !== canonical(marker)) return corrupt();
    return;
  } catch (error) {
    if (nodeCode(error) !== 'ENOENT') throw error;
  }
  await createPrivate(root, workspaceCommitPath(marker.requestId), JSON.stringify(marker) + '\n');
  await syncPrivateDirectory(root, 'workspace-requests');
}
export async function getTeamWorkspace(directory: string, credential: string) {
  const { root, state, member } = await identity(directory, credential);
  if (state.workspaceHead) {
    const current = await workspaceRequest(root, state, state.workspaceHead.requestId);
    if (!current || !(await workspaceCommitted(root, state, current))) return corrupt();
  }
  return {
    workspace: workspaceSettings(state.workspace),
    member,
    canManage: member.role === 'maintainer',
  };
}
export async function getTeamWorkspaceRequest(
  directory: string,
  credential: string,
  requestId: string,
) {
  requestId = input(teamUuidSchema, requestId);
  const { root, state } = await identity(directory, credential);
  const request = await workspaceRequest(root, state, requestId);
  if (!request) return fail(404, 'not_found', 'No team workspace request was saved with this ID.');
  return (await workspaceCommitted(root, state, request))
    ? { state: 'saved' as const, requestId, workspace: request.workspace }
    : { state: 'pending' as const, requestId };
}
export async function updateTeamWorkspace(directory: string, credential: string, value: unknown) {
  const root = await privateRoot(directory);
  return locked(root, async () => {
    const { state, bytes } = await readState(root);
    const member = authenticate(state, credential);
    if (member.role !== 'maintainer')
      fail(403, 'forbidden', 'Only a current team maintainer can change team settings.');
    const given = input(teamWorkspaceUpdateSchema, value);
    const inputDigest = sha256(canonical(given));
    let request = await workspaceRequest(root, state, given.requestId);
    if (request) {
      if (request.actor.id !== member.id || request.inputDigest !== inputDigest)
        fail(
          409,
          'request_conflict',
          'This request ID was used for different team settings or by another member.',
        );
      if (await workspaceCommitted(root, state, request))
        return { workspace: request.workspace, requestId: given.requestId, replayed: true };
    }
    const current = workspaceSettings(state.workspace);
    if (
      current.revision !== given.expectedRevision ||
      (request && request.baseDigest !== sha256(canonical(current)))
    )
      fail(409, 'conflict', 'Team settings changed. Review the current version before saving.');
    // Finish the preceding receipt before advancing the authoritative head.
    await preserveWorkspaceReceipt(root, state);
    if (!request) {
      request = workspaceRequestSchema.parse({
        format: 1,
        input: given,
        inputDigest,
        baseDigest: sha256(canonical(current)),
        actor: { id: member.id, name: member.name, role: member.role },
        workspace: {
          ...current,
          ...given.changes,
          revision: current.revision + 1,
          updatedAt: new Date(
            Math.max(Date.now(), Date.parse(current.updatedAt) + 1),
          ).toISOString(),
        },
      });
      const prepared = JSON.stringify(request) + '\n';
      if (Buffer.byteLength(prepared) > MAX_WORKSPACE_REQUEST_BYTES)
        fail(413, 'too_large', 'The team settings request exceeds its storage limit.');
      await ensureWorkspaceRequests(root);
      await createPrivate(root, workspaceRequestPath(given.requestId), prepared);
      await syncPrivateDirectory(root, 'workspace-requests');
      await syncPrivateDirectory(root, '.');
    }
    state.workspace = request.workspace;
    state.workspaceHead = workspaceHead(request);
    await replacePrivate(root, 'team.json', bytes, state, MAX_STATE_BYTES);
    return { workspace: request.workspace, requestId: given.requestId, replayed: false };
  });
}

export async function getTeamIdentity(directory: string, credential: string) {
  const { state, member } = await identity(directory, credential);
  return { workspace: state.workspace, member };
}

/** The server keeps storage routing out of the public member identity. */
export async function getTeamCatalogIdentity(directory: string, credential: string) {
  const { state, member } = await identity(directory, credential);
  return {
    identity: { workspace: state.workspace, member },
    catalogSpace:
      state.catalogNamespace === 'workspace-uuid-v1'
        ? state.workspace.id
        : sha256(directory).slice(0, 32),
  };
}

/** Local directory-owner recovery inspection. Never returns credential digests,
 * creates a member, repairs a receipt or makes a network request. */
export async function inspectTeamBackupIdentity(directory: string) {
  const root = await privateRoot(directory);
  const { state } = await readState(root);
  if (state.catalogNamespace !== 'workspace-uuid-v1')
    fail(
      409,
      'unsupported_backup',
      'The legacy path-derived catalog must be migrated explicitly before portable backup.',
    );
  return {
    teamId: state.workspace.id,
    members: state.members.length,
    workspaceRevision: state.workspace.revision ?? 1,
  };
}
export async function auditTeamBackupRecords(directory: string, files: readonly string[]) {
  const root = await privateRoot(directory);
  const { state } = await readState(root);
  const identity = await inspectTeamBackupIdentity(root);
  const ids = await requirementIds(root);
  let events = 0,
    receipts = 0;
  for (const id of ids) {
    const { record } = await readRecord(root, id);
    events += record.events.length;
    receipts += record.receipts.length;
  }
  for (const file of files) {
    const match = /^requirements\/\.segments\/([^/]+)\/([a-f0-9]{64})\.json$/.exec(file);
    if (!match) continue;
    const bytes = await readPrivate(root, file, MAX_RECORD_BYTES);
    if (
      sha256(bytes) !== match[2] ||
      stored(historySegmentSchema, bytes).requirementId !== match[1]
    )
      return corrupt();
  }
  const requests = files.filter((file) => /^workspace-requests\/[a-f0-9-]{36}\.json$/.test(file));
  const markers = new Set(files.filter((file) => file.endsWith('.committed.json')));
  const revisions = new Set<number>();
  let committed = 0,
    reserved = 0;
  for (const file of requests) {
    const id = file.slice('workspace-requests/'.length, -5);
    const request = await workspaceRequest(root, state, id);
    if (!request) return corrupt();
    const markerPath = workspaceCommitPath(id);
    if (markers.has(markerPath)) {
      const marker = stored(workspaceCommitSchema, await readPrivate(root, markerPath, 2048));
      if (canonical(marker) !== canonical({ format: 1, ...workspaceHead(request) }))
        return corrupt();
      markers.delete(markerPath);
    }
    if (await workspaceCommitted(root, state, request)) {
      if (
        request.workspace.revision > identity.workspaceRevision ||
        revisions.has(request.workspace.revision)
      )
        return corrupt();
      revisions.add(request.workspace.revision);
      committed++;
    } else reserved++;
  }
  if (
    markers.size ||
    committed !== identity.workspaceRevision - 1 ||
    (identity.workspaceRevision > 1 && !state.workspaceHead) ||
    (state.workspaceHead && !requests.includes(workspaceRequestPath(state.workspaceHead.requestId)))
  )
    return corrupt();
  return {
    ...identity,
    requirements: ids.length,
    events,
    receipts,
    workspaceRequests: { committed, reserved },
  };
}

function contentOf(requirement: TeamRequirementView): Content {
  return {
    title: requirement.title,
    outcome: requirement.outcome,
    acceptance: requirement.acceptance,
    // Historical content retains this field for exact validation; new writes use the catalog.
    ...(requirement.projectId ? { projectId: requirement.projectId } : {}),
    ...(requirement.externalRef ? { externalRef: requirement.externalRef } : {}),
    ...(requirement.businessSource ? { businessSource: requirement.businessSource } : {}),
  };
}
function candidateDigest(requirementId: string, candidate: unknown): string {
  return sha256(canonical({ requirementId, candidate }));
}
function subject(event: TeamEvent): string | undefined {
  if (event.kind === 'feedback-handling')
    return canonical({ kind: event.kind, feedback: event.data.feedback });
  if (event.kind !== 'decision') return undefined;
  const decision = event.data;
  return canonical({
    requirementRevision: decision.requirementRevision,
    subject:
      decision.kind === 'candidate'
        ? decision.candidate
        : decision.kind === 'acceptance'
          ? { candidate: decision.candidate, acceptanceId: decision.acceptanceId }
          : { questionId: decision.questionId },
    kind: decision.kind,
  });
}
function eventSelection(event: TeamEvent) {
  return { id: event.id, digest: sha256(canonical(event)) };
}
function businessSourceIdentity(source: NonNullable<Content['businessSource']>) {
  return canonical({ system: source.system, reference: source.reference, url: source.url });
}
function responsibleRole(role: TeamRole): boolean {
  return role === 'contributor' || role === 'maintainer';
}
function applyResponsibility(
  previous: TeamResponsibilityState,
  event: Extract<TeamEvent, { kind: 'responsibility' }>,
  reject: (message: string) => never,
): TeamResponsibilityState {
  const { data, actor } = event;
  const lastEvent = eventSelection(event);
  const ownerOrMaintainer = () => {
    if (!previous.owner || (actor.id !== previous.owner.id && actor.role !== 'maintainer'))
      reject('Only the current delivery owner or a maintainer may change this responsibility.');
  };
  if (!responsibleRole(actor.role)) reject('This member cannot take delivery responsibility.');
  if (data.action === 'claim') {
    if (previous.owner) reject('This work already has a delivery owner; use an accepted handoff.');
    return { owner: actor, pendingHandoff: null, lastEvent };
  }
  if (data.action === 'offer') {
    ownerOrMaintainer();
    if (previous.pendingHandoff) reject('Cancel or complete the existing handoff first.');
    if (
      canonical(data.from) !== canonical(previous.owner) ||
      !responsibleRole(data.to.role) ||
      data.to.id === previous.owner!.id
    )
      reject('The handoff must retain the current owner and name another eligible member.');
    return {
      owner: previous.owner,
      pendingHandoff: {
        ...lastEvent,
        from: data.from,
        to: data.to,
        reason: data.reason,
        createdAt: event.createdAt,
      },
      lastEvent,
    };
  }
  if (data.action === 'accept' || data.action === 'cancel') {
    const offer = previous.pendingHandoff;
    if (
      !offer ||
      data.offer.id !== offer.id ||
      data.offer.digest !== offer.digest ||
      previous.owner?.id !== offer.from.id
    )
      reject('The selected handoff is no longer the exact pending offer.');
    if (data.action === 'accept') {
      if (actor.id !== offer.to.id) reject('Only the target member may accept this handoff.');
      return { owner: actor, pendingHandoff: null, lastEvent };
    }
    ownerOrMaintainer();
    return { owner: previous.owner, pendingHandoff: null, lastEvent };
  }
  ownerOrMaintainer();
  return { owner: null, pendingHandoff: null, lastEvent };
}
function responsibilityOf(events: TeamEvent[]): TeamResponsibilityState {
  let state: TeamResponsibilityState = { owner: null, pendingHandoff: null, lastEvent: null };
  for (const event of events)
    if (event.kind === 'responsibility') state = applyResponsibility(state, event, () => corrupt());
  return state;
}
function actionableFeedback(event: TeamEvent): boolean {
  return (
    event.kind === 'feedback' ||
    (event.kind === 'decision' &&
      (event.data.kind === 'candidate' || event.data.kind === 'acceptance') &&
      event.data.verdict === 'needs-work')
  );
}
function sourceFeedback(events: TeamEvent[], selection: { id: string; digest: string }) {
  return events.find(
    (event) =>
      event.id === selection.id &&
      eventSelection(event).digest === selection.digest &&
      actionableFeedback(event),
  );
}
function supersedingEvent(events: TeamEvent[], event: TeamEvent) {
  const key = subject(event);
  return key === undefined
    ? undefined
    : [...events]
        .reverse()
        .find((other) => other.sequence > event.sequence && subject(other) === key);
}
function validateHandling(
  events: TeamEvent[],
  event: Extract<TeamEvent, { kind: 'feedback-handling' }>,
  contentRevision: number,
  reject: (message: string) => never,
  responsibility: TeamResponsibilityState = responsibilityOf(events),
): void {
  const source = sourceFeedback(events, event.data.feedback);
  if (!source || event.requirementRevision !== source.requirementRevision)
    reject(
      'Select an exact feedback event or candidate needs-work decision from this requirement.',
    );
  const owner = responsibility.owner;
  if (event.actor.role !== 'maintainer' && event.actor.id !== owner?.id)
    reject('Only the current delivery owner or a maintainer may report feedback handling.');
  if (
    event.data.state !== 'declined' &&
    (source.requirementRevision !== contentRevision || supersedingEvent(events, source))
  )
    reject('Historical or superseded feedback may only be explicitly declined.');
  if (event.data.candidate) {
    const selected = event.data.candidate;
    if (
      !events.some(
        (item) =>
          item.kind === 'candidate' &&
          item.requirementRevision === source.requirementRevision &&
          item.data.id === selected.id &&
          item.data.digest === selected.digest,
      )
    )
      reject('The handling candidate must match the exact feedback requirement version.');
  }
}

function contentAtRevision(events: TeamEvent[], revision: number): Content {
  const event = events.find(
    (item) =>
      (item.kind === 'created' || item.kind === 'revised') && item.requirementRevision === revision,
  );
  if (!event || (event.kind !== 'created' && event.kind !== 'revised')) return corrupt();
  return event.data.content;
}
function validateCandidateEvidence(
  requirementId: string,
  events: TeamEvent[],
  candidate:
    | Extract<TeamEvent, { kind: 'candidate' }>['data']
    | z.infer<typeof teamCandidateSaveSchema>['candidate'],
  reject: (message: string) => never,
) {
  const evidence = candidate.evidence;
  if (!evidence) return;
  const content = contentAtRevision(events, candidate.requirementRevision);
  const items = teamAcceptanceItems({
    acceptance: content.acceptance,
    contentRevision: candidate.requirementRevision,
  });
  const sourceDigest = sha256(
    canonical({ ...content, id: requirementId, contentRevision: candidate.requirementRevision }),
  );
  if (
    evidence.contentDigest !== sourceDigest ||
    candidate.sourceRevision !== 'task-sha256:' + evidence.taskDigest ||
    canonical(evidence.items.map((item) => item.acceptanceId).sort()) !==
      canonical(items.map((item) => item.id).sort()) ||
    new Set(evidence.items.map((item) => item.obligationId)).size !== evidence.items.length ||
    (!evidence.verification && evidence.items.some((item) => item.disposition !== 'unresolved')) ||
    (evidence.verification?.applicability !== 'current' &&
      evidence.items.some((item) => item.disposition !== 'unresolved'))
  )
    reject(
      'Candidate evidence must match the exact requirement version and each declared acceptance item.',
    );
}
function candidateReview(
  record: RecordFile,
  candidate: Extract<TeamEvent, { kind: 'candidate' }>['data'],
): TeamCandidateReview {
  const content = contentAtRevision(record.events, candidate.requirementRevision);
  const items = teamAcceptanceItems({
    acceptance: content.acceptance,
    contentRevision: candidate.requirementRevision,
  }).map((item) => {
    const selected = [...record.events]
      .reverse()
      .find(
        (event) =>
          event.kind === 'decision' &&
          event.data.kind === 'acceptance' &&
          event.requirementRevision === candidate.requirementRevision &&
          event.data.candidate.id === candidate.id &&
          event.data.candidate.digest === candidate.digest &&
          event.data.acceptanceId === item.id,
      );
    const decision =
      selected?.kind === 'decision' && selected.data.kind === 'acceptance'
        ? {
            id: selected.id,
            digest: eventSelection(selected).digest,
            verdict: selected.data.verdict,
            reason: selected.data.reason,
            actor: selected.actor,
            createdAt: selected.createdAt,
          }
        : null;
    return { ...item, decision };
  });
  const overall = [...record.events]
    .reverse()
    .find(
      (event) =>
        event.kind === 'decision' &&
        event.data.kind === 'candidate' &&
        event.requirementRevision === candidate.requirementRevision &&
        event.data.candidate.id === candidate.id &&
        event.data.candidate.digest === candidate.digest,
    );
  const legacyVerdict =
    overall?.kind === 'decision' && overall.data.kind === 'candidate' ? overall.data.verdict : null;
  const acceptedCount = items.filter((item) => item.decision?.verdict === 'accepted').length;
  const pending = items.length
    ? items.some((item) => !item.decision || item.decision.verdict === 'inconclusive')
    : legacyVerdict === null || legacyVerdict === 'inconclusive';
  const state: TeamCandidateReview['state'] = !items.length
    ? (legacyVerdict ?? 'pending')
    : items.some((item) => item.decision?.verdict === 'needs-work')
      ? 'needs-work'
      : acceptedCount === items.length
        ? 'accepted'
        : items.some((item) => item.decision?.verdict === 'inconclusive')
          ? 'inconclusive'
          : 'pending';
  return {
    requirementRevision: candidate.requirementRevision,
    appliesToCurrentRequirement:
      candidate.requirementRevision === record.requirement.contentRevision,
    state,
    pending,
    acceptedCount,
    totalCount: items.length,
    items,
  };
}
function validateScope(
  events: TeamEvent[],
  event: TeamEvent,
  currentContent: number,
  responsibility: TeamResponsibilityState,
): TeamResponsibilityState {
  let next = responsibility;
  if (event.requirementRevision > currentContent) return corrupt();
  if (event.kind === 'responsibility') {
    if (event.requirementRevision !== currentContent) return corrupt();
    next = applyResponsibility(responsibility, event, () => corrupt());
  }
  if (event.kind === 'feedback-handling')
    validateHandling(events, event, currentContent, () => corrupt(), responsibility);
  if (event.kind === 'candidate') {
    if (events.some((other) => other.kind === 'candidate' && other.data.id === event.data.id))
      return corrupt();
    const { digest: savedDigest, trust: _, ...candidate } = event.data;
    if (
      event.requirementRevision !== candidate.requirementRevision ||
      !credentialPattern.test(savedDigest)
    )
      return corrupt();
  }
  if (event.kind === 'decision' || event.kind === 'feedback') {
    const data = event.data;
    if (event.requirementRevision !== data.requirementRevision) return corrupt();
    if ('candidate' in data && data.candidate) {
      const candidate = events.find(
        (other) =>
          other.kind === 'candidate' &&
          other.data.id === data.candidate!.id &&
          other.data.digest === data.candidate!.digest,
      );
      if (!candidate || candidate.requirementRevision !== data.requirementRevision)
        return corrupt();
    }
    if (event.kind === 'decision' && event.data.kind === 'acceptance') {
      const decision = event.data;
      const content = contentAtRevision(events, decision.requirementRevision);
      if (
        decision.requirementRevision !== currentContent ||
        !teamAcceptanceItems({
          acceptance: content.acceptance,
          contentRevision: decision.requirementRevision,
        }).some((item) => item.id === decision.acceptanceId)
      )
        return corrupt();
    }
    if (event.kind === 'decision' && event.data.kind === 'requirement') {
      const decision = event.data;
      const previous = events.find(
        (other) =>
          other.kind === 'decision' &&
          other.data.kind === 'requirement' &&
          other.requirementRevision === decision.requirementRevision &&
          other.data.questionId === decision.questionId,
      );
      if (
        previous?.kind === 'decision' &&
        previous.data.kind === 'requirement' &&
        previous.data.question !== decision.question
      )
        return corrupt();
    }
  }
  return next;
}
function validateRecord(record: RecordFile, id: string): void {
  if (
    record.requirement.id !== id ||
    record.requirement.revision !== record.events.length ||
    record.events.length !== record.receipts.length ||
    new Set(record.events.map((event) => event.id)).size !== record.events.length
  )
    return corrupt();
  let revision = 0;
  let content: Content | undefined;
  const prefix: TeamEvent[] = [];
  let responsibility: TeamResponsibilityState = {
    owner: null,
    pendingHandoff: null,
    lastEvent: null,
  };
  for (const [index, event] of record.events.entries()) {
    const receipt = record.receipts[index];
    if (
      event.sequence !== index + 1 ||
      !receipt ||
      receipt.requestId !== event.id ||
      receipt.eventId !== event.id ||
      receipt.revision !== event.sequence ||
      receipt.requirementId !== id ||
      receipt.operation !== event.kind ||
      receipt.actorId !== event.actor.id ||
      receipt.createdAt !== event.createdAt ||
      !permitted(event.actor.role, event.kind)
    )
      return corrupt();
    if (event.kind === 'created' || event.kind === 'revised') {
      if ((event.kind === 'created') !== (index === 0)) return corrupt();
      revision++;
      if (event.requirementRevision !== revision) return corrupt();
      if (
        content?.externalRef &&
        event.data.content.externalRef &&
        (content.externalRef.workspaceId !== event.data.content.externalRef.workspaceId ||
          content.externalRef.taskId !== event.data.content.externalRef.taskId)
      )
        return corrupt();
      if (content?.externalRef && !event.data.content.externalRef) return corrupt();
      if (
        content?.businessSource &&
        (!event.data.content.businessSource ||
          businessSourceIdentity(content.businessSource) !==
            businessSourceIdentity(event.data.content.businessSource))
      )
        return corrupt();
      content = event.data.content;
    } else {
      if (index === 0) return corrupt();
      responsibility = validateScope(prefix, event, revision, responsibility);
      if (event.kind === 'candidate') {
        const { digest: saved, trust: _, ...candidate } = event.data;
        if (saved !== candidateDigest(id, candidate)) return corrupt();
        validateCandidateEvidence(id, prefix, event.data, () => corrupt());
      }
    }
    prefix.push(event);
  }
  if (
    !content ||
    record.requirement.contentRevision !== revision ||
    canonical(content) !== canonical(contentOf(record.requirement)) ||
    record.requirement.createdAt !== record.events[0]?.createdAt ||
    record.requirement.updatedAt !== record.events.at(-1)?.createdAt
  )
    return corrupt();
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
async function ensureHistoryDirectory(root: string, relative: string): Promise<string> {
  const path = await boundedPath(root, relative, true);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (nodeCode(error) !== 'EEXIST') throw error;
  }
  return privateDirectory(root, relative);
}
function segmentPath(id: string, hash: string): string {
  return 'requirements/.segments/' + id + '/' + hash + '.json';
}
async function readHistory(
  root: string,
  packed: z.infer<typeof segmentedRecordSchema>,
): Promise<RecordFile> {
  if (!(await selectedTeamPostgres(root))) {
    try {
      await privateDirectory(root, 'requirements/.segments');
      await privateDirectory(root, 'requirements/.segments/' + packed.requirement.id);
    } catch {
      return corrupt();
    }
  }
  const segments: HistorySegment[] = [];
  let reference: HistoryReference | null = packed.history;
  let expectedLast = packed.requirement.revision;
  while (reference) {
    if (reference.lastSequence !== expectedLast) return corrupt();
    let bytes: Buffer;
    try {
      bytes = await readPrivate(
        root,
        segmentPath(packed.requirement.id, reference.hash),
        MAX_RECORD_BYTES,
      );
    } catch {
      return corrupt();
    }
    if (sha256(bytes) !== reference.hash) return corrupt();
    const segment = stored(historySegmentSchema, bytes);
    const first = segment.events[0]!.sequence;
    const last = segment.events.at(-1)!.sequence;
    if (
      segment.requirementId !== packed.requirement.id ||
      first !== reference.firstSequence ||
      last !== reference.lastSequence ||
      segment.events.length !== last - first + 1 ||
      segment.receipts.length !== segment.events.length ||
      (segment.previous?.lastSequence ?? 0) !== first - 1
    )
      return corrupt();
    segments.push(segment);
    expectedLast = first - 1;
    reference = segment.previous;
  }
  if (expectedLast !== 0) return corrupt();
  segments.reverse();
  return {
    format: 1,
    requirement: packed.requirement,
    events: segments.flatMap((segment) => segment.events),
    receipts: segments.flatMap((segment) => segment.receipts),
  };
}
async function segmentRecord(
  root: string,
  record: RecordFile,
  prior?: z.infer<typeof segmentedRecordSchema>,
): Promise<z.infer<typeof segmentedRecordSchema>> {
  if (!(await selectedTeamPostgres(root))) {
    await ensureHistoryDirectory(root, 'requirements/.segments');
    await ensureHistoryDirectory(root, 'requirements/.segments/' + record.requirement.id);
  }
  // Existing segments stay immutable and referenced. Only the new event is appended.
  let previous: HistoryReference | null = prior?.history ?? null;
  let events: TeamEvent[] = [];
  let receipts: TeamMutationReceipt[] = [];
  let size = 0;
  const flush = async () => {
    if (!events.length) return;
    const value: HistorySegment = {
      format: 1,
      requirementId: record.requirement.id,
      previous,
      events,
      receipts,
    };
    const bytes = Buffer.from(JSON.stringify(value) + '\n');
    if (bytes.length > MAX_RECORD_BYTES)
      fail(413, 'too_large', 'A single team history event exceeds its storage boundary.');
    const hash = sha256(bytes);
    const relative = segmentPath(record.requirement.id, hash);
    try {
      const existing = await readPrivate(root, relative, MAX_RECORD_BYTES);
      if (!existing.equals(bytes)) return corrupt();
    } catch (error) {
      if (nodeCode(error) !== 'ENOENT') throw error;
      await createPrivate(root, relative, bytes);
    }
    previous = { hash, firstSequence: events[0]!.sequence, lastSequence: events.at(-1)!.sequence };
    events = [];
    receipts = [];
    size = 0;
  };
  for (let index = prior?.requirement.revision ?? 0; index < record.events.length; index++) {
    const event = record.events[index]!,
      receipt = record.receipts[index]!;
    const pairSize =
      Buffer.byteLength(JSON.stringify(event)) + Buffer.byteLength(JSON.stringify(receipt)) + 2;
    if (events.length && size + pairSize > HISTORY_SEGMENT_BYTES) await flush();
    events.push(event);
    receipts.push(receipt);
    size += pairSize;
  }
  await flush();
  if (!previous) return corrupt();
  // Publish every directory entry before an atomic manifest can refer to it.
  await syncPrivateDirectory(root, 'requirements/.segments/' + record.requirement.id);
  await syncPrivateDirectory(root, 'requirements/.segments');
  await syncPrivateDirectory(root, 'requirements');
  return { format: 2, requirement: record.requirement, history: previous };
}
async function publishRecord(
  root: string,
  id: string,
  previous: Buffer | null,
  record: RecordFile,
) {
  const ordinary = Buffer.from(JSON.stringify(record, null, 2) + '\n');
  const saved = previous === null ? undefined : stored(storedRecordSchema, previous);
  const prior = saved?.format === 2 ? saved : undefined;
  const segmented = ordinary.length > HISTORY_SEGMENT_BYTES || prior !== undefined;
  const value = segmented ? await segmentRecord(root, record, prior) : record;
  const relative = 'requirements/' + id + '.json';
  if (previous !== null) {
    await replacePrivate(root, relative, previous, value, MAX_RECORD_BYTES);
    return;
  }
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  if (bytes.length > MAX_RECORD_BYTES)
    fail(413, 'too_large', 'The shared requirement is too large.');
  await createPrivate(root, relative, bytes);
  await syncPrivateDirectory(root, 'requirements');
}
async function readRecord(
  root: string,
  id: string,
): Promise<{ record: RecordFile; bytes: Buffer }> {
  if (!(await selectedTeamPostgres(root))) await privateDirectory(root, 'requirements');
  let bytes: Buffer;
  try {
    bytes = await readPrivate(root, 'requirements/' + id + '.json', MAX_RECORD_BYTES);
  } catch (error) {
    if (nodeCode(error) === 'ENOENT')
      fail(404, 'not_found', 'The shared requirement was not found.');
    throw error;
  }
  const packed = stored(storedRecordSchema, bytes);
  const record = packed.format === 2 ? await readHistory(root, packed) : packed;
  if (record.requirement.id !== id && record.requirement.id.toLowerCase() === id.toLowerCase())
    fail(404, 'not_found', 'The shared requirement was not found.');
  validateRecord(record, id);
  return { record, bytes };
}
async function requirementIds(root: string): Promise<string[]> {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) {
    const keys = await listPostgresTeamRecords(
      root,
      postgres,
      'requirements/',
      MAX_POSTGRES_REQUIREMENTS,
      true,
    );
    const ids = keys
      .filter((key) => !key.startsWith('requirements/.segments/'))
      .map((key) => key.slice('requirements/'.length, -5));
    if (
      ids.some((id) => !teamIdSchema.safeParse(id).success) ||
      new Set(ids.map((id) => id.toLowerCase())).size !== ids.length
    )
      return corrupt();
    return ids.sort(compareText);
  }
  const directory = await privateDirectory(root, 'requirements');
  const entries = await opendir(directory);
  const ids: string[] = [];
  for await (const entry of entries) {
    if (entry.name === '.segments') {
      await privateDirectory(root, 'requirements/.segments');
      continue;
    }
    if (/^\.clinx-(write|team)-[a-f0-9-]+\.tmp$/.test(entry.name)) continue;
    if (!entry.isFile() || !entry.name.endsWith('.json')) return corrupt();
    const id = entry.name.slice(0, -5);
    if (!teamIdSchema.safeParse(id).success) return corrupt();
    ids.push(id);
  }
  if (new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) return corrupt();
  return ids.sort(compareText);
}
function pageLimit(limit: number | undefined): number {
  const value = limit ?? 20;
  if (!Number.isSafeInteger(value) || value < 1 || value > 50)
    fail(400, 'invalid_request', 'Page limit must be an integer between 1 and 50.');
  return value;
}
function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function decodeCursor<T>(schema: z.ZodType<T>, cursor: string): T {
  if (cursor.length > 1024 || !/^[a-zA-Z0-9_-]+$/.test(cursor))
    fail(400, 'invalid_request', 'Invalid page cursor.');
  try {
    return input(schema, JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    return fail(400, 'invalid_request', 'Invalid page cursor.');
  }
}
function eventPage(
  record: RecordFile,
  options: { limit?: number; cursor?: string; kind?: TeamEventKind; order?: 'asc' | 'desc' },
): TeamPage<TeamEventView> {
  const limit = pageLimit(options.limit);
  const kind = options.kind === undefined ? null : input(teamEventKindSchema, options.kind);
  const order = options.order ?? 'asc';
  if (order !== 'asc' && order !== 'desc') fail(400, 'invalid_request', 'Invalid event order.');
  const cursor = options.cursor ? decodeCursor(eventCursorSchema, options.cursor) : undefined;
  if (
    cursor &&
    (cursor.requirementId !== record.requirement.id ||
      cursor.kind !== kind ||
      cursor.order !== order ||
      cursor.snapshot > record.requirement.revision ||
      cursor.position > cursor.snapshot)
  )
    fail(400, 'invalid_request', 'The page cursor belongs to a different event query.');
  if (cursor && cursor.contentRevision !== record.requirement.contentRevision)
    fail(409, 'conflict', 'The requirement content changed during paging. Reload the requirement.');
  const snapshot = cursor?.snapshot ?? record.requirement.revision;
  let selected = record.events.filter(
    (event) =>
      event.sequence <= snapshot &&
      (kind === null || event.kind === kind) &&
      (!cursor ||
        (order === 'asc' ? event.sequence > cursor.position : event.sequence < cursor.position)),
  );
  if (order === 'desc') selected = selected.reverse();
  const items = selected.slice(0, limit).map((event) => eventView(record, event));
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      selected.length > limit && last
        ? encodeCursor({
            format: 1,
            requirementId: record.requirement.id,
            kind,
            order,
            snapshot,
            contentRevision: record.requirement.contentRevision,
            position: last.sequence,
          })
        : null,
  };
}
/** Authenticated directory; local credential administration remains separate. */
export async function getTeamMemberDirectory(directory: string, credential: string) {
  const { state } = await identity(directory, credential);
  return { members: state.members.map(memberView) };
}
function eventView(record: RecordFile, event: TeamEvent): TeamEventView {
  return {
    ...event,
    appliesToCurrentRequirement: event.requirementRevision === record.requirement.contentRevision,
    supersededBy: supersedingEvent(record.events, event)?.id ?? null,
    ...(event.kind === 'candidate' ? { review: candidateReview(record, event.data) } : {}),
  };
}
export async function getTeamEvent(
  directory: string,
  credential: string,
  id: string,
  eventId: string,
): Promise<TeamEventObservation> {
  id = input(teamIdSchema, id);
  eventId = canonicalRequestId(eventId);
  const { root } = await identity(directory, credential);
  const { record } = await readRecord(root, id);
  const event = record.events.find((item) => item.id === eventId);
  if (!event) fail(404, 'not_found', 'The selected team event was not found.');
  return {
    requirementId: id,
    revision: record.requirement.revision,
    contentRevision: record.requirement.contentRevision,
    event: eventView(record, event),
    digest: eventSelection(event).digest,
  };
}
export async function getTeamCandidate(
  directory: string,
  credential: string,
  id: string,
  candidateId: string,
  digest?: string,
): Promise<TeamEventObservation> {
  id = input(teamIdSchema, id);
  candidateId = input(teamIdSchema, candidateId);
  if (digest !== undefined && !credentialPattern.test(digest))
    fail(400, 'invalid_request', 'Select one exact candidate digest.');
  const { root } = await identity(directory, credential);
  const { record } = await readRecord(root, id);
  const event = record.events.find(
    (item) => item.kind === 'candidate' && item.data.id === candidateId,
  );
  if (!event || event.kind !== 'candidate')
    fail(404, 'not_found', 'The selected candidate was not found.');
  if (digest !== undefined && event.data.digest !== digest)
    fail(409, 'conflict', 'The selected candidate digest differs from the immutable original.');
  return {
    requirementId: id,
    revision: record.requirement.revision,
    contentRevision: record.requirement.contentRevision,
    event: eventView(record, event),
    digest: eventSelection(event).digest,
  };
}

export async function getTeamResponsibility(
  directory: string,
  credential: string,
  id: string,
): Promise<TeamResponsibilityView> {
  id = input(teamIdSchema, id);
  const { root } = await identity(directory, credential);
  const { record } = await readRecord(root, id);
  // This projection describes delivery responsibility, never the state of a process.
  return {
    requirementId: id,
    revision: record.requirement.revision,
    contentRevision: record.requirement.contentRevision,
    responsibility: responsibilityOf(record.events),
  };
}
function handlingItems(record: RecordFile): TeamFeedbackHandlingView[] {
  const latest = new Map<string, Extract<TeamEvent, { kind: 'feedback-handling' }>>();
  for (const event of record.events)
    if (event.kind === 'feedback-handling') latest.set(canonical(event.data.feedback), event);
  return [...latest.values()]
    .sort((a, b) => b.sequence - a.sequence)
    .map((event) => ({
      ...event.data,
      actor: event.actor,
      createdAt: event.createdAt,
      event: eventSelection(event),
      requirementRevision: event.requirementRevision,
      appliesToCurrentRequirement: event.requirementRevision === record.requirement.contentRevision,
    }));
}
export async function getTeamFeedbackHandling(
  directory: string,
  credential: string,
  id: string,
): Promise<TeamFeedbackHandlingList> {
  id = input(teamIdSchema, id);
  const { root } = await identity(directory, credential);
  const { record } = await readRecord(root, id);
  return {
    requirementId: id,
    revision: record.requirement.revision,
    contentRevision: record.requirement.contentRevision,
    items: handlingItems(record),
  };
}
function workView(record: RecordFile): TeamWorkView {
  const handling = new Map(
    handlingItems(record).map((item) => [canonical(item.feedback), item.state]),
  );
  const current = record.events.filter(
    (event) => event.requirementRevision === record.requirement.contentRevision,
  );
  const openFeedbackCount = current.filter((event) => {
    if (!actionableFeedback(event) || supersedingEvent(record.events, event)) return false;
    const state = handling.get(canonical(eventSelection(event)));
    return state !== 'addressed' && state !== 'declined';
  }).length;
  // The newest delivered candidate on the current revision is what "this
  // requirement's delivery" means; older candidates are history.
  const latestCandidate = [...current]
    .reverse()
    .find(
      (event): event is Extract<TeamEvent, { kind: 'candidate' }> => event.kind === 'candidate',
    );
  const review = latestCandidate ? candidateReview(record, latestCandidate.data) : null;
  // Older candidate reviews remain available as history, without keeping the current delivery queued.
  const pendingCandidateCount = review?.pending ? 1 : 0;
  return {
    requirement: record.requirement,
    // The validated first event records the creator independently of ownership.
    createdBy: record.events[0]!.actor,
    responsibility: responsibilityOf(record.events),
    summary: {
      openFeedbackCount,
      pendingCandidateCount,
      delivery: review
        ? {
            candidateId: latestCandidate!.data.id,
            state: review.state,
            acceptedCount: review.acceptedCount,
            totalCount: review.totalCount,
          }
        : null,
    },
  };
}
/** Project membership is resolved by the authenticated product layer. */
export type TeamWorkProjectScope = {
  id: string;
  revision: number;
  workIds: string[];
  exclude?: boolean;
};

/** Each row is one validated record snapshot, not a global transaction or live runtime view. */
export async function listTeamWork(
  directory: string,
  credential: string,
  value: TeamWorkQuery = {},
  projectScope?: TeamWorkProjectScope,
): Promise<TeamWorkPage> {
  const options = input(teamWorkQuerySchema, value);
  const scope = projectScope ? input(workProjectScopeSchema, projectScope) : undefined;
  if (options.project !== scope?.id || (scope && (scope.id === 'unassigned') !== scope.exclude))
    fail(400, 'invalid_request', 'Resolve the requested project before listing its work.');
  const { root, state, member } = await identity(directory, credential);
  const scopeIds = scope ? [...new Set(scope.workIds)].sort(compareText) : [];
  const queryDigest = sha256(
    canonical({
      q: options.q,
      view: options.view,
      project: scope
        ? { id: scope.id, revision: scope.revision, membership: sha256(canonical(scopeIds)) }
        : null,
    }),
  );
  const cursor = options.cursor ? decodeCursor(workCursorSchema, options.cursor) : undefined;
  if (
    cursor &&
    (cursor.workspaceId !== state.workspace.id ||
      cursor.memberId !== member.id ||
      cursor.queryDigest !== queryDigest)
  )
    fail(
      409,
      'query_changed',
      'The team, member, project or filters changed. Reload the first page.',
    );
  const members = new Set(scopeIds);
  const allIds =
    scope && !scope.exclude
      ? scopeIds
      : (await requirementIds(root)).filter((id) => !scope || !members.has(id));
  const ids = allIds.filter((id) => !cursor || compareText(id, cursor.after) > 0);
  const items: TeamWorkView[] = [];
  let scanned = 0;
  let after: string | undefined;
  for (const id of ids.slice(0, TEAM_WORK_SCAN_LIMIT)) {
    const row = workView((await readRecord(root, id)).record);
    scanned++;
    after = id;
    if (matchesTeamWork(row, options, member.id)) items.push(row);
    if (items.length >= options.limit) break;
  }
  const complete = scanned === ids.length;
  return {
    items,
    nextCursor:
      !complete && after
        ? encodeCursor({
            format: 1,
            kind: 'work',
            workspaceId: state.workspace.id,
            memberId: member.id,
            queryDigest,
            after,
          })
        : null,
    coverage: { scanned, complete },
  };
}

export async function getTeamWork(
  directory: string,
  credential: string,
  id: string,
): Promise<TeamWorkView> {
  id = input(teamIdSchema, id);
  const { root } = await identity(directory, credential);
  return workView((await readRecord(root, id)).record);
}

export async function listTeamRequirements(
  directory: string,
  credential: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<TeamPage<TeamRequirementView>> {
  const limit = pageLimit(options.limit);
  const { root, state } = await identity(directory, credential);
  const cursor = options.cursor ? decodeCursor(listCursorSchema, options.cursor) : undefined;
  if (cursor && cursor.workspaceId !== state.workspace.id)
    fail(400, 'invalid_request', 'The page cursor belongs to a different team workspace.');
  // Requirement inventory is an ID-ordered current listing; event pages are snapshots.
  const ids = (await requirementIds(root)).filter(
    (id) => !cursor || compareText(id, cursor.after) > 0,
  );
  const items: TeamRequirementView[] = [];
  for (const id of ids.slice(0, limit)) items.push((await readRecord(root, id)).record.requirement);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      ids.length > limit && last
        ? encodeCursor({ format: 1, workspaceId: state.workspace.id, after: last.id })
        : null,
  };
}
export async function getTeamRequirement(directory: string, credential: string, id: string) {
  id = input(teamIdSchema, id);
  const { root } = await identity(directory, credential);
  const { record } = await readRecord(root, id);
  return { requirement: record.requirement, events: eventPage(record, {}) };
}
export async function listTeamEvents(
  directory: string,
  credential: string,
  id: string,
  options: { limit?: number; cursor?: string; kind?: TeamEventKind; order?: 'asc' | 'desc' } = {},
): Promise<TeamPage<TeamEventView>> {
  id = input(teamIdSchema, id);
  const { root } = await identity(directory, credential);
  return eventPage((await readRecord(root, id)).record, options);
}
export async function getTeamRequestReceipt(
  directory: string,
  credential: string,
  id: string,
  requestId: string,
): Promise<TeamMutationReceipt> {
  id = input(teamIdSchema, id);
  requestId = canonicalRequestId(requestId);
  const { root } = await identity(directory, credential);
  const receipt = (await readRecord(root, id)).record.receipts.find(
    (item) => item.requestId === requestId,
  );
  if (!receipt)
    fail(
      404,
      'not_found',
      'No receipt was observed for this request. Its execution is not inferred.',
    );
  return receipt;
}

function replay(
  record: RecordFile,
  requestId: string,
  actorId: string,
  inputDigest: string,
): TeamMutationResult | undefined {
  const receipt = record.receipts.find((item) => item.requestId === requestId);
  if (!receipt) return undefined;
  if (receipt.actorId !== actorId || receipt.inputDigest !== inputDigest)
    fail(
      409,
      'request_id_conflict',
      'The request ID is already bound to a different member or input.',
    );
  return { receipt, replayed: true };
}
function actorOf(member: TeamMemberView): TeamActor {
  return { id: member.id, name: member.name, role: member.role };
}
function receiptOf(id: string, event: TeamEvent, digest: string): TeamMutationReceipt {
  return {
    requestId: event.id,
    requirementId: id,
    operation: event.kind,
    actorId: event.actor.id,
    inputDigest: digest,
    revision: event.sequence,
    eventId: event.id,
    createdAt: event.createdAt,
  };
}
export async function createTeamRequirement(
  directory: string,
  credential: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamRequirementCreateSchema, value);
  canonicalRequestId(given.requestId);
  const root = await privateRoot(directory);
  return locked(root, async () => {
    const { state } = await readState(root);
    const member = authenticate(state, credential);
    authorize(member, 'created');
    const id = given.requirement.id;
    const digest = sha256(canonical({ operation: 'created', requirementId: id, input: given }));
    const ids = await requirementIds(root);
    if (ids.some((other) => other.toLowerCase() === id.toLowerCase())) {
      if (!ids.includes(id)) fail(409, 'conflict', 'A requirement with this ID already exists.');
      const existing = (await readRecord(root, id)).record;
      const result = replay(existing, given.requestId, member.id, digest);
      if (result) return result;
      fail(409, 'conflict', 'A requirement with this ID already exists.');
    }
    // Do not commit a head that makes the next inventory scan or replay fail.
    if (ids.length >= MAX_POSTGRES_REQUIREMENTS && (await selectedTeamPostgres(root)))
      fail(413, 'too_large', 'The PostgreSQL team requirement limit has been reached.');
    if (given.requirement.projectId !== undefined)
      fail(
        400,
        'invalid_request',
        'Project membership is managed through the product catalog. Omit projectId from requirement content.',
      );
    const now = new Date().toISOString();
    const { id: _, ...content } = given.requirement;
    const event: TeamEvent = {
      id: given.requestId,
      kind: 'created',
      sequence: 1,
      requirementRevision: 1,
      actor: actorOf(member),
      createdAt: now,
      data: { content, reason: 'Initial shared requirement' },
    };
    const receipt = receiptOf(id, event, digest);
    const record: RecordFile = {
      format: 1,
      requirement: {
        ...given.requirement,
        revision: 1,
        contentRevision: 1,
        createdAt: now,
        updatedAt: now,
      },
      events: [event],
      receipts: [receipt],
    };
    validateRecord(record, id);
    await publishRecord(root, id, null, record);
    return { receipt, replayed: false };
  });
}
async function mutate(
  directory: string,
  credential: string,
  id: string,
  kind: Exclude<TeamEventKind, 'created'>,
  given: { requestId: string; expectedRevision: number },
  make: (
    record: RecordFile,
    base: {
      id: string;
      sequence: number;
      actor: TeamActor;
      createdAt: string;
    },
    members: TeamMemberView[],
  ) => TeamEvent,
): Promise<TeamMutationResult> {
  id = input(teamIdSchema, id);
  canonicalRequestId(given.requestId);
  const root = await privateRoot(directory);
  return locked(root, async () => {
    // Both authorization and CAS are evaluated under the same file lock as rotation/revocation.
    const { state } = await readState(root);
    const member = authenticate(state, credential);
    authorize(member, kind);
    const { record, bytes } = await readRecord(root, id);
    const digest = sha256(canonical({ operation: kind, requirementId: id, input: given }));
    const retried = replay(record, given.requestId, member.id, digest);
    if (retried) return retried;
    if (record.requirement.revision !== given.expectedRevision)
      fail(
        409,
        'conflict',
        'The shared requirement changed. Reload it before making a new decision.',
      );
    const event = make(
      record,
      {
        id: given.requestId,
        sequence: record.requirement.revision + 1,
        actor: actorOf(member),
        createdAt: new Date().toISOString(),
      },
      state.members.map(memberView),
    );
    const receipt = receiptOf(id, event, digest);
    record.events.push(event);
    record.receipts.push(receipt);
    record.requirement.revision = event.sequence;
    record.requirement.updatedAt = event.createdAt;
    validateRecord(record, id);
    await publishRecord(root, id, bytes, record);
    return { receipt, replayed: false };
  });
}
function checkRevision(record: RecordFile, requirementRevision: number): void {
  if (requirementRevision > record.requirement.contentRevision)
    fail(409, 'conflict', 'The referenced requirement content revision does not exist.');
}
function checkCandidate(
  record: RecordFile,
  requirementRevision: number,
  selection: { id: string; digest: string },
): void {
  const event = record.events.find(
    (item) =>
      item.kind === 'candidate' &&
      item.data.id === selection.id &&
      item.data.digest === selection.digest,
  );
  if (!event || event.requirementRevision !== requirementRevision)
    fail(409, 'conflict', 'The candidate and its exact requirement revision do not match.');
}
export async function reviseTeamRequirement(
  directory: string,
  credential: string,
  id: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamRequirementRevisionSchema, value);
  return mutate(directory, credential, id, 'revised', given, (record, base) => {
    if (given.content.projectId !== undefined)
      fail(
        400,
        'invalid_request',
        'Project membership is managed through the product catalog. Omit projectId from requirement content.',
      );
    if (
      record.requirement.acceptance.some((item) => typeof item !== 'string') &&
      given.content.acceptance.some((item) => typeof item === 'string')
    )
      fail(
        409,
        'conflict',
        'Acceptance item identities cannot be removed. Edit the stable items in the product requirement form.',
      );
    const previous = record.requirement.externalRef;
    const content: Content = {
      ...given.content,
      ...(!given.content.externalRef && previous ? { externalRef: previous } : {}),
      ...(!given.content.businessSource && record.requirement.businessSource
        ? { businessSource: record.requirement.businessSource }
        : {}),
    };
    if (
      previous &&
      content.externalRef &&
      (previous.workspaceId !== content.externalRef.workspaceId ||
        previous.taskId !== content.externalRef.taskId)
    )
      fail(409, 'conflict', 'A shared requirement cannot be rebound to another workspace or task.');
    if (
      record.requirement.businessSource &&
      content.businessSource &&
      businessSourceIdentity(record.requirement.businessSource) !==
        businessSourceIdentity(content.businessSource)
    )
      fail(409, 'conflict', 'The authoritative business source identity cannot be rebound.');
    // Replace the current content without carrying an old project field into this revision.
    // Earlier events and receipts remain unchanged; catalog membership is independent.
    const { projectId: _, ...requirement } = record.requirement;
    record.requirement = {
      ...requirement,
      ...content,
      contentRevision: record.requirement.contentRevision + 1,
    };
    return {
      ...base,
      kind: 'revised',
      requirementRevision: record.requirement.contentRevision,
      data: { content, reason: given.reason },
    };
  });
}
export async function addTeamCandidate(
  directory: string,
  credential: string,
  id: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamCandidateSaveSchema, value);
  return mutate(directory, credential, id, 'candidate', given, (record, base) => {
    checkRevision(record, given.candidate.requirementRevision);
    validateCandidateEvidence(record.requirement.id, record.events, given.candidate, (message) =>
      fail(409, 'conflict', message),
    );
    if (
      record.events.some(
        (event) => event.kind === 'candidate' && event.data.id === given.candidate.id,
      )
    )
      fail(
        409,
        'conflict',
        'A candidate ID is immutable; publish a new ID for changed content or URL.',
      );
    return {
      ...base,
      kind: 'candidate',
      requirementRevision: given.candidate.requirementRevision,
      data: {
        ...given.candidate,
        digest: candidateDigest(record.requirement.id, given.candidate),
        trust: 'member-supplied-reference',
      },
    };
  });
}
export async function addTeamDecision(
  directory: string,
  credential: string,
  id: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamDecisionSaveSchema, value);
  return mutate(directory, credential, id, 'decision', given, (record, base) => {
    const decision = given.decision;
    checkRevision(record, decision.requirementRevision);
    if (decision.kind !== 'requirement') {
      checkCandidate(record, decision.requirementRevision, decision.candidate);
      if (
        decision.kind === 'acceptance' &&
        (decision.requirementRevision !== record.requirement.contentRevision ||
          !teamAcceptanceItems(record.requirement).some(
            (item) => item.id === decision.acceptanceId,
          ))
      )
        fail(
          409,
          'conflict',
          'Select an acceptance item and candidate from the current requirement version.',
        );
    } else {
      const previous = record.events.find(
        (event) =>
          event.kind === 'decision' &&
          event.data.kind === 'requirement' &&
          event.requirementRevision === decision.requirementRevision &&
          event.data.questionId === decision.questionId,
      );
      if (
        previous?.kind === 'decision' &&
        previous.data.kind === 'requirement' &&
        previous.data.question !== decision.question
      )
        fail(
          409,
          'conflict',
          'A question ID cannot be reused for a different question within the same content revision.',
        );
    }
    return {
      ...base,
      kind: 'decision',
      requirementRevision: decision.requirementRevision,
      data: decision,
    };
  });
}

/** Changes responsibility only. It does not stop, resume or replace any execution. */
export async function changeTeamResponsibility(
  directory: string,
  credential: string,
  id: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamResponsibilitySaveSchema, value);
  return mutate(directory, credential, id, 'responsibility', given, (record, base, members) => {
    const current = responsibilityOf(record.events);
    let data: Extract<TeamEvent, { kind: 'responsibility' }>['data'];
    if (given.responsibility.action === 'offer') {
      const owner = current.owner;
      if (!owner) fail(409, 'conflict', 'There is no delivery owner to hand off this work.');
      if (base.actor.id !== owner.id && base.actor.role !== 'maintainer')
        fail(
          403,
          'forbidden',
          'Only the current delivery owner or a maintainer may offer a handoff.',
        );
      const targetId = given.responsibility.toMemberId;
      const target = members.find((member) => member.id === targetId);
      if (!target || target.status !== 'active' || !responsibleRole(target.role))
        fail(409, 'conflict', 'The handoff target must be an active contributor or maintainer.');
      data = {
        action: 'offer',
        from: owner,
        to: actorOf(target),
        reason: given.responsibility.reason,
      };
    } else {
      data = given.responsibility;
      if (data.action === 'accept' && base.actor.id !== current.pendingHandoff?.to.id)
        fail(403, 'forbidden', 'Only the target member may accept this handoff.');
      if (
        (data.action === 'release' || data.action === 'cancel') &&
        base.actor.id !== current.owner?.id &&
        base.actor.role !== 'maintainer'
      )
        fail(
          403,
          'forbidden',
          'Only the current delivery owner or a maintainer may release or cancel.',
        );
    }
    const event: Extract<TeamEvent, { kind: 'responsibility' }> = {
      ...base,
      kind: 'responsibility',
      requirementRevision: record.requirement.contentRevision,
      data,
    };
    applyResponsibility(current, event, (message) => fail(409, 'conflict', message));
    return event;
  });
}
/** Member handling statements remain distinct from test observations and acceptance. */
export async function addTeamFeedbackHandling(
  directory: string,
  credential: string,
  id: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamFeedbackHandlingSaveSchema, value);
  return mutate(directory, credential, id, 'feedback-handling', given, (record, base) => {
    if (
      base.actor.role !== 'maintainer' &&
      responsibilityOf(record.events).owner?.id !== base.actor.id
    )
      fail(
        403,
        'forbidden',
        'Only the current delivery owner or a maintainer may report handling.',
      );
    const source = sourceFeedback(record.events, given.handling.feedback);
    if (!source)
      fail(409, 'conflict', 'Select an exact feedback event or candidate needs-work decision.');
    const event: Extract<TeamEvent, { kind: 'feedback-handling' }> = {
      ...base,
      kind: 'feedback-handling',
      requirementRevision: source.requirementRevision,
      data: given.handling,
    };
    validateHandling(record.events, event, record.requirement.contentRevision, (message) =>
      fail(409, 'conflict', message),
    );
    return event;
  });
}
export async function addTeamFeedback(
  directory: string,
  credential: string,
  id: string,
  value: unknown,
): Promise<TeamMutationResult> {
  const given = input(teamFeedbackSaveSchema, value);
  return mutate(directory, credential, id, 'feedback', given, (record, base) => {
    checkRevision(record, given.feedback.requirementRevision);
    if (given.feedback.candidate)
      checkCandidate(record, given.feedback.requirementRevision, given.feedback.candidate);
    return {
      ...base,
      kind: 'feedback',
      requirementRevision: given.feedback.requirementRevision,
      data: given.feedback,
    };
  });
}
