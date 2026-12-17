import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { openWorkspace } from './workspace.js';
import { readTask, taskPath } from './task.js';
import {
  teamMemberViewSchema,
  teamEventViewSchema,
  teamMutationReceiptSchema,
  teamRequirementCreateSchema,
  teamRequirementRevisionSchema,
  teamRequirementViewSchema,
  teamShareAttemptSchema,
  teamShareInputSchema,
  teamShareRequestSchema,
  teamUpdatesSelectionSchema,
  teamUuidSchema,
  teamWorkspaceSchema,
  type TeamMutationReceipt,
  type TeamShareInput,
  type TeamShareRequest,
  type TeamEventView,
  type TeamRequirementView,
  type TeamUpdatesSelection,
} from './schema.js';

const MAX_JSON_BYTES = 1024 * 1024;
// A read of one bounded team record can include both current content and history.
const MAX_TEAM_VIEW_BYTES = 2 * 1024 * 1024;
// The durable request also contains identity, notes and formatted JSON around the payload.
const MAX_SAVED_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_CREDENTIAL_BYTES = 16 * 1024;
const TIMEOUT_MS = 15000;
const identitySchema = z.strictObject({
  workspace: teamWorkspaceSchema,
  member: teamMemberViewSchema,
});
const mutationResultSchema = z.strictObject({
  receipt: teamMutationReceiptSchema,
  replayed: z.boolean(),
});
type ShareSnapshot = Omit<TeamShareRequest, 'version' | 'kind' | 'createdAt' | 'previewDigest'>;
type ShareTarget = TeamShareRequest['target'];
type ShareObservation = 'response' | 'receipt-query';

export class TeamResponseError extends Error {
  constructor(
    readonly status: number | null,
    readonly rejected: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'TeamResponseError';
  }
}

export function originOf(value: string, allowLoopback: boolean): string {
  // Check the original authority too: URL normalization must not turn userinfo,
  // an empty query/fragment, backslashes or /a/.. into an approved bare origin.
  const authority = /^https?:\/\/([^/?#@]+)\/?$/i.exec(value)?.[1];
  if (!authority || value !== value.trim() || /[\s\\\u0000-\u001f\u007f]/.test(value))
    throw new Error(
      'Use a bare HTTPS team origin without a path, user information, query or fragment',
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid team origin');
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Use a bare HTTPS team origin without user information or a path');
  if (url.protocol === 'https:') return url.origin;
  const localAuthority = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(authority);
  if (url.protocol === 'http:' && allowLoopback && localAuthority) return url.origin;
  throw new Error(
    'Team publication requires HTTPS; explicit allowLoopback permits only local development HTTP',
  );
}

export async function readCredential(root: string, file: string): Promise<string> {
  const absolute = resolve(root, file);
  const path = await boundedPath(await realpath(dirname(absolute)), basename(absolute));
  const before = await lstat(path);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    (before.mode & 0o077) !== 0 ||
    (process.getuid !== undefined && before.uid !== process.getuid())
  )
    throw new Error('Use a private regular credential file owned by this user, with mode 0600');
  const bytes = await readBounded(path, MAX_CREDENTIAL_BYTES);
  const after = await lstat(path);
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.mode !== after.mode ||
    before.uid !== after.uid ||
    before.gid !== after.gid
  )
    throw new Error('Credential file changed while reading; inspect it locally');
  const decoded = bytes.toString('utf8');
  if (!Buffer.from(decoded, 'utf8').equals(bytes))
    throw new Error('Credential file must be valid UTF-8');
  let credential: unknown = decoded.trim();
  if (typeof credential === 'string' && credential.startsWith('{')) {
    try {
      const value: unknown = JSON.parse(credential);
      credential =
        value !== null && typeof value === 'object' && 'credential' in value
          ? value.credential
          : undefined;
    } catch {
      throw new Error('Credential JSON must contain the issued credential field');
    }
  }
  if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential))
    throw new Error('Use the issued team credential as plain text or add-member JSON');
  return credential;
}

export function withoutCredential(value: unknown, credential: string): void {
  if (JSON.stringify(value).includes(credential))
    throw new Error(
      'Selected credential material must not appear in shared text or saved metadata',
    );
}

export async function remoteJson(
  origin: string,
  path: string,
  credential: string,
  payload?: unknown,
  maximumResponseBytes = MAX_JSON_BYTES,
): Promise<{ value: unknown; status: number }> {
  return remoteBody(
    origin,
    path,
    credential,
    payload === undefined ? undefined : JSON.stringify(payload),
    payload === undefined ? {} : { 'Content-Type': 'application/json' },
    maximumResponseBytes,
  );
}

/** Fixed artifact endpoint; callers never supply an arbitrary upload URL or headers. */
export async function remoteArtifactUpload(
  origin: string,
  requestId: string,
  credential: string,
  input: { name: string; mediaType: string; bytes: Buffer },
) {
  teamUuidSchema.parse(requestId);
  if (!Buffer.isBuffer(input.bytes) || input.bytes.length > 8 * 1024 * 1024)
    throw new Error('A shared artifact may be at most 8 MiB');
  if (input.bytes.includes(Buffer.from(credential, 'utf8')))
    throw new Error('Selected credential material cannot be included in a shared artifact');
  withoutCredential({ name: input.name, mediaType: input.mediaType }, credential);
  return remoteBody(origin, '/api/product/artifacts/' + requestId, credential, input.bytes, {
    'Content-Type': 'application/octet-stream',
    'X-Clinx-File-Name': encodeURIComponent(input.name),
    'X-Clinx-Media-Type': input.mediaType,
  });
}

async function remoteBody(
  origin: string,
  path: string,
  credential: string,
  body?: string | Buffer,
  headers: Record<string, string> = {},
  maximumResponseBytes = MAX_JSON_BYTES,
): Promise<{ value: unknown; status: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref();
  try {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        Authorization: 'Bearer ' + credential,
        Accept: 'application/json',
        Origin: origin,
        ...headers,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : new Uint8Array(body) }),
    });
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new TeamResponseError(
        response.status,
        false,
        'Team service did not return bounded JSON',
      );
    }
    const stated = response.headers.get('content-length');
    if (stated !== null && (!/^[0-9]+$/.test(stated) || Number(stated) > maximumResponseBytes)) {
      await response.body?.cancel();
      throw new TeamResponseError(
        response.status,
        false,
        'Team service response exceeds the JSON limit',
      );
    }
    const reader = response.body?.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    if (reader) {
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > maximumResponseBytes) {
            await reader.cancel();
            throw new TeamResponseError(
              response.status,
              false,
              'Team service response exceeds the JSON limit',
            );
          }
          chunks.push(Buffer.from(next.value));
        }
      } finally {
        reader.releaseLock();
      }
    }
    const bytes = Buffer.concat(chunks);
    const text = bytes.toString('utf8');
    let value: unknown;
    try {
      if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error();
      value = JSON.parse(text) as unknown;
    } catch {
      throw new TeamResponseError(
        response.status,
        false,
        'Team service response is not valid UTF-8 JSON',
      );
    }
    if (!response.ok) {
      // Never echo remote error bodies, credentials or transport exceptions into
      // local records. A rejection is an observed HTTP response, not a replay grant.
      const known = z
        .strictObject({
          error: z.strictObject({ code: z.string().max(64), message: z.string().max(4096) }),
        })
        .safeParse(value).success;
      throw new TeamResponseError(
        response.status,
        known && response.status >= 400 && response.status < 500,
        'Team service returned HTTP ' +
          response.status +
          '; no matching mutation receipt was confirmed',
      );
    }
    return { value, status: response.status };
  } catch (error) {
    if (error instanceof TeamResponseError) throw error;
    throw new TeamResponseError(
      null,
      false,
      'Team service response could not be established; inspect the original request receipt before any new submission',
    );
  } finally {
    clearTimeout(timer);
  }
}

async function targetOf(origin: string, credential: string): Promise<ShareTarget> {
  const response = await remoteJson(origin, '/api/team/me', credential);
  const result = identitySchema.safeParse(response.value);
  if (!result.success || result.data.member.status !== 'active')
    throw new Error('Team service did not establish a current member identity');
  const target = {
    origin,
    teamId: result.data.workspace.id,
    memberId: result.data.member.id,
    credentialVersion: result.data.member.credentialVersion,
  };
  withoutCredential(target, credential);
  return target;
}
function inputDigest(
  operation: TeamShareRequest['operation'],
  requirementId: string,
  payload: unknown,
) {
  return sha256(canonical({ operation, requirementId, input: payload }));
}
function snapshotOf(request: TeamShareRequest): ShareSnapshot {
  const {
    version: _version,
    kind: _kind,
    createdAt: _createdAt,
    previewDigest: _digest,
    ...snapshot
  } = request;
  return snapshot;
}
function location(taskId: string, requestId: string) {
  taskPath(taskId);
  return '.clinx/team-shares/' + taskId + '/' + requestId;
}
function receiptPath(request: TeamShareRequest) {
  return '/api/team/requirements/' + request.requirementId + '/requests/' + request.requestId;
}

async function prepare(root: string, taskId: string, value: unknown) {
  taskPath(taskId);
  const input = teamShareInputSchema.parse(value);
  const origin = originOf(input.origin, input.allowLoopback);
  const workspace = await openWorkspace(root);
  const { task, taskDigest } = await readTask(workspace, taskId);
  const requirementId = input.requirementId ?? taskId;
  const operation =
    input.expectedRevision === undefined ? ('created' as const) : ('revised' as const);
  const content = {
    title: task.title,
    outcome: task.outcome,
    acceptance: (task.obligations ?? []).map((obligation) => obligation.description),
    externalRef: { workspaceId: workspace.config.name, taskId, taskDigest },
  };
  const rawPayload =
    operation === 'created'
      ? { requestId: input.requestId, requirement: { id: requirementId, ...content } }
      : {
          requestId: input.requestId,
          expectedRevision: input.expectedRevision,
          content,
          reason: input.reason ?? 'Explicitly publish the current local task version',
        };
  const parsed = (
    operation === 'created' ? teamRequirementCreateSchema : teamRequirementRevisionSchema
  ).safeParse(rawPayload);
  if (!parsed.success)
    throw new Error(
      'Current task exceeds team publication limits; review these fields: ' +
        [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))]
          .slice(0, 8)
          .join(', '),
    );
  const payload = JSON.parse(JSON.stringify(parsed.data)) as TeamShareRequest['payload'];
  if (Buffer.byteLength(JSON.stringify(payload)) > MAX_JSON_BYTES)
    throw new Error('Shared requirement exceeds the team request limit');
  const credential = await readCredential(workspace.root, input.credentialFile);
  withoutCredential(payload, credential);
  const target = await targetOf(origin, credential);
  const snapshot: ShareSnapshot = {
    requestId: input.requestId,
    taskId,
    workspaceId: workspace.config.name,
    requirementId,
    operation,
    target,
    configDigest: sha256(canonical(workspace.config)),
    taskDigest,
    payload,
    inputDigest: inputDigest(operation, requirementId, payload),
    ...(input.reason === undefined ? {} : { note: input.reason }),
  };
  withoutCredential(snapshot, credential);
  return {
    root: workspace.root,
    input,
    credential,
    snapshot,
    preview: {
      ...snapshot,
      digest: sha256(canonical(snapshot)),
      executed: false as const,
      acceptance: 'not-assessed' as const,
    },
  };
}

async function readRequest(root: string, taskId: string, requestId: string) {
  const path = location(taskId, requestId) + '/request.json';
  let value: unknown;
  try {
    value = JSON.parse(
      (await readBounded(await boundedPath(root, path), MAX_SAVED_REQUEST_BYTES)).toString('utf8'),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Saved team share request needs local inspection: ' + path);
  }
  const parsed = teamShareRequestSchema.safeParse(value);
  if (!parsed.success) throw new Error('Saved team share request has invalid metadata: ' + path);
  const request = parsed.data;
  const content =
    'requirement' in request.payload ? request.payload.requirement : request.payload.content;
  if (
    request.requestId !== requestId ||
    request.taskId !== taskId ||
    request.payload.requestId !== requestId ||
    (request.operation === 'created') !== 'requirement' in request.payload ||
    ('requirement' in request.payload &&
      request.payload.requirement.id !== request.requirementId) ||
    content.externalRef?.workspaceId !== request.workspaceId ||
    content.externalRef?.taskId !== taskId ||
    content.externalRef?.taskDigest !== request.taskDigest ||
    request.inputDigest !==
      inputDigest(request.operation, request.requirementId, request.payload) ||
    request.previewDigest !== sha256(canonical(snapshotOf(request)))
  )
    throw new Error('Saved team share request identity mismatch: ' + path);
  return request;
}
function matchReceipt(request: TeamShareRequest, value: unknown): TeamMutationReceipt {
  const parsed = teamMutationReceiptSchema.safeParse(value);
  if (!parsed.success) throw new Error('Team receipt does not match the saved request');
  const receipt = parsed.data;
  const revision = 'expectedRevision' in request.payload ? request.payload.expectedRevision + 1 : 1;
  if (
    receipt.requestId !== request.requestId ||
    receipt.requirementId !== request.requirementId ||
    receipt.operation !== request.operation ||
    receipt.actorId !== request.target.memberId ||
    receipt.inputDigest !== request.inputDigest ||
    receipt.eventId !== request.requestId ||
    receipt.revision !== revision
  )
    throw new Error('Team receipt does not match the saved request');
  return receipt;
}
async function storeReceipt(root: string, request: TeamShareRequest, receipt: TeamMutationReceipt) {
  return withLock(root, async () => {
    const current = await readRequest(root, request.taskId, request.requestId);
    if (current === null || canonical(current) !== canonical(request))
      throw new Error('Saved team share request changed before receipt recording');
    const path = location(request.taskId, request.requestId) + '/receipt.json';
    try {
      const retained = matchReceipt(
        request,
        JSON.parse(
          (await readBounded(await boundedPath(root, path), MAX_CREDENTIAL_BYTES)).toString('utf8'),
        ),
      );
      if (canonical(retained) !== canonical(receipt))
        throw new Error('Retained team receipt differs from the service response');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await writeNew(await boundedPath(root, path, true), JSON.stringify(receipt, null, 2) + '\n');
    }
  });
}
function outcome(
  request: TeamShareRequest,
  observation: ShareObservation,
  receipt: TeamMutationReceipt | null,
  issue: string | null,
  state: 'confirmed' | 'rejected' | 'unknown' = receipt === null ? 'unknown' : 'confirmed',
) {
  return {
    state,
    requestId: request.requestId,
    taskId: request.taskId,
    requirementId: request.requirementId,
    target: request.target,
    requestPath: location(request.taskId, request.requestId) + '/request.json',
    receipt,
    issue,
    observation,
    executed: false as const,
    acceptance: 'not-assessed' as const,
  };
}
async function reconcile(root: string, request: TeamShareRequest, credential: string) {
  try {
    const response = await remoteJson(request.target.origin, receiptPath(request), credential);
    const receipt = matchReceipt(request, response.value);
    withoutCredential(receipt, credential);
    await storeReceipt(root, request, receipt);
    return outcome(request, 'receipt-query', receipt, null);
  } catch (error) {
    const issue =
      error instanceof TeamResponseError && error.status === 404
        ? 'No receipt is visible for the original request. This does not establish non-execution or authorize another POST'
        : 'The original request receipt could not be confirmed. Keep its saved identity and inspect team share-status';
    return outcome(request, 'receipt-query', null, issue);
  }
}

export async function previewTeamShare(root: string, taskId: string, value: unknown) {
  return (await prepare(root, taskId, value)).preview;
}

export async function shareTeamRequirement(
  root: string,
  taskId: string,
  value: unknown,
  expectedPreviewDigest: string,
) {
  if (!/^[a-f0-9]{64}$/.test(expectedPreviewDigest))
    throw new Error('A reviewed team share preview digest is required');
  const input = teamShareInputSchema.parse(value);
  root = await realpath(root);
  const prior = await readRequest(root, taskId, input.requestId);
  let before: Awaited<ReturnType<typeof prepare>>;
  try {
    before = await prepare(root, taskId, value);
  } catch (error) {
    if (prior !== null)
      throw new Error(
        'Current local state cannot reproduce the saved share; use team share-status for its original request',
      );
    throw error;
  }
  if (before.preview.digest !== expectedPreviewDigest)
    throw new Error(
      'Local task, configuration or team identity changed since preview; preview again or inspect team share-status',
    );
  const reservation = await withLock(before.root, async () => {
    const current = await prepare(before.root, taskId, value);
    if (current.preview.digest !== expectedPreviewDigest)
      throw new Error(
        'Local task, configuration or team identity changed since preview; preview again',
      );
    const existing = await readRequest(current.root, taskId, current.input.requestId);
    if (existing !== null) {
      withoutCredential(existing, current.credential);
      if (
        existing.previewDigest !== expectedPreviewDigest ||
        canonical(snapshotOf(existing)) !== canonical(current.snapshot)
      )
        throw new Error(
          'Request ID already belongs to different content; use team share-status for its original request',
        );
      return {
        root: current.root,
        request: existing,
        credential: current.credential,
        created: false,
      };
    }
    const request = teamShareRequestSchema.parse({
      version: 1,
      kind: 'team-requirement-share',
      ...current.snapshot,
      previewDigest: current.preview.digest,
      createdAt: new Date().toISOString(),
    });
    withoutCredential(request, current.credential);
    const serializedRequest = JSON.stringify(request, null, 2) + '\n';
    if (Buffer.byteLength(serializedRequest) > MAX_SAVED_REQUEST_BYTES)
      throw new Error('Saved team share request exceeds the local record limit');
    // Check the complete durable representation before creating its directory or submitting.
    const path = location(taskId, request.requestId);
    await makePrivateDir(current.root, path);
    await writeNew(
      await boundedPath(current.root, path + '/request.json', true),
      serializedRequest,
    );
    return { root: current.root, request, credential: current.credential, created: true };
  });
  const { request, credential } = reservation;
  if (!reservation.created) return reconcile(reservation.root, request, credential);
  // Only the invocation that created the immutable request may submit once.
  // A crash before or after fetch leaves an unknown; it never grants a replay.
  try {
    const path =
      request.operation === 'created'
        ? '/api/team/requirements'
        : '/api/team/requirements/' + request.requirementId + '/revisions';
    const response = await remoteJson(request.target.origin, path, credential, request.payload);
    const parsed = mutationResultSchema.safeParse(response.value);
    if (!parsed.success) throw new Error('Team service returned no validated mutation receipt');
    const receipt = matchReceipt(request, parsed.data.receipt);
    withoutCredential(receipt, credential);
    await storeReceipt(reservation.root, request, receipt);
    return outcome(request, 'response', receipt, null);
  } catch (error) {
    const rejected = error instanceof TeamResponseError && error.rejected;
    const issue =
      error instanceof TeamResponseError
        ? error.message
        : 'The submitted request has no durably confirmed matching receipt; use team share-status';
    const attempt = teamShareAttemptSchema.parse({
      version: 1,
      requestId: request.requestId,
      taskId,
      finishedAt: new Date().toISOString(),
      state: rejected ? 'rejected' : 'unknown',
      status: error instanceof TeamResponseError ? error.status : null,
      issue,
    });
    withoutCredential(attempt, credential);
    try {
      await withLock(reservation.root, async () => {
        const retained = await readRequest(reservation.root, taskId, request.requestId);
        if (retained === null || canonical(retained) !== canonical(request))
          throw new Error('Saved team share request changed before attempt recording');
        await writeNew(
          await boundedPath(
            reservation.root,
            location(taskId, request.requestId) + '/attempt.json',
            true,
          ),
          JSON.stringify(attempt, null, 2) + '\n',
        );
      });
    } catch {
      return outcome(
        request,
        'response',
        null,
        'Submission was attempted but its local observation could not be saved; use team share-status',
      );
    }
    return outcome(request, 'response', null, issue, rejected ? 'rejected' : 'unknown');
  }
}

async function pinnedShareIdentity(root: string, taskId: string, value: unknown) {
  taskPath(taskId);
  const input: TeamShareInput = teamShareInputSchema.parse(value);
  const origin = originOf(input.origin, input.allowLoopback);
  root = await realpath(root);
  const request = await readRequest(root, taskId, input.requestId);
  if (request === null)
    throw new Error('No saved team share request exists for this task and request ID');
  if (
    request.target.origin !== origin ||
    (input.requirementId !== undefined && request.requirementId !== input.requirementId)
  )
    throw new Error(
      'Team share observation must retain the original origin and requirement identity',
    );
  const credential = await readCredential(root, input.credentialFile);
  withoutCredential(request, credential);
  const target = await targetOf(origin, credential);
  // A rotated credential can observe the same pinned request without restoring
  // submission authority or changing its original member and target team.
  if (target.teamId !== request.target.teamId || target.memberId !== request.target.memberId)
    throw new Error('Team share observation cannot change the original team or member identity');
  return { root, request, credential };
}

/** Query a pinned historical request even after its local task/materials change. */
export async function inspectTeamShare(root: string, taskId: string, value: unknown) {
  const identity = await pinnedShareIdentity(root, taskId, value);
  return reconcile(identity.root, identity.request, identity.credential);
}

function sharedText(content: {
  title: string;
  outcome: string;
  acceptance: Array<string | { id: string; text: string }>;
}) {
  return {
    title: content.title,
    outcome: content.outcome,
    acceptance: content.acceptance.map((item) => (typeof item === 'string' ? item : item.text)),
  };
}
function submittedContent(request: TeamShareRequest) {
  if ('requirement' in request.payload) {
    const { id: _id, ...content } = request.payload.requirement;
    return content;
  }
  return request.payload.content;
}
function observedEvents(
  value: unknown,
  requirement: TeamRequirementView,
  selection: TeamUpdatesSelection,
) {
  const page = z
    .strictObject({
      items: z.array(z.unknown()).max(50),
      nextCursor: z.string().min(1).max(1024).nullable(),
    })
    .safeParse(value);
  if (!page.success || page.data.items.length > selection.limit)
    throw new Error('Team service returned an invalid bounded event page');
  if (
    (!page.data.items.length && page.data.nextCursor !== null) ||
    (selection.after !== undefined && page.data.nextCursor === selection.after)
  )
    throw new Error('Team event page does not advance its cursor');
  const events: TeamEventView[] = [];
  const ids = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  for (const item of page.data.items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item))
      throw new Error('Team service returned an invalid event observation');
    const event = teamEventViewSchema.safeParse(item);
    if (!event.success) throw new Error('Team service returned an invalid event observation');
    const observed: TeamEventView = event.data;
    if (
      ids.has(observed.id) ||
      (Number.isFinite(previous) && observed.sequence !== previous - 1) ||
      observed.sequence > requirement.revision ||
      observed.requirementRevision > requirement.contentRevision ||
      observed.appliesToCurrentRequirement !==
        (observed.requirementRevision === requirement.contentRevision) ||
      observed.supersededBy === observed.id
    )
      throw new Error(
        'Shared requirement changed or event identity is inconsistent; read team updates again without a cursor',
      );
    if (observed.kind === 'created' || observed.kind === 'revised') {
      const reference = observed.data.content.externalRef;
      if (
        reference &&
        (reference.workspaceId !== requirement.externalRef!.workspaceId ||
          reference.taskId !== requirement.externalRef!.taskId)
      )
        throw new Error('Shared event history names a different external task binding');
    }
    ids.add(observed.id);
    previous = observed.sequence;
    events.push(observed);
  }
  if (selection.after === undefined && events[0]?.sequence !== requirement.revision)
    throw new Error(
      'Shared requirement changed during observation; read team updates again without a cursor',
    );
  const last = events.at(-1);
  if (
    last &&
    ((page.data.nextCursor === null && last.sequence !== 1) ||
      (page.data.nextCursor !== null && last.sequence === 1))
  )
    throw new Error('Team event page does not identify a complete or advancing history');
  return { events, nextAfter: page.data.nextCursor };
}

/** Explicit external observations only: no local or shared records are modified. */
export async function inspectTeamUpdates(
  root: string,
  taskId: string,
  value: unknown,
  selected: unknown = {},
) {
  const selection = teamUpdatesSelectionSchema.parse(selected);
  const { request, credential } = await pinnedShareIdentity(root, taskId, value);
  const endpoint = '/api/team/requirements/' + request.requirementId;
  const response = await remoteJson(
    request.target.origin,
    endpoint,
    credential,
    undefined,
    MAX_TEAM_VIEW_BYTES,
  );
  const current = z
    .strictObject({
      requirement: teamRequirementViewSchema,
      events: z.unknown(),
    })
    .safeParse(response.value);
  if (!current.success) throw new Error('Team service returned an invalid shared requirement');
  const requirement = current.data.requirement;
  if (
    requirement.id !== request.requirementId ||
    requirement.externalRef?.workspaceId !== request.workspaceId ||
    requirement.externalRef?.taskId !== request.taskId ||
    requirement.contentRevision > requirement.revision
  )
    throw new Error('Shared requirement does not retain the original external task binding');
  const query = new URLSearchParams({
    limit: String(selection.limit),
    order: 'desc',
    ...(selection.after === undefined ? {} : { cursor: selection.after }),
  });
  const page = await remoteJson(
    request.target.origin,
    endpoint + '/events?' + query,
    credential,
    undefined,
    MAX_TEAM_VIEW_BYTES,
  );
  const { events, nextAfter } = observedEvents(page.value, requirement, selection);
  const submitted = submittedContent(request);
  const result = {
    requestId: request.requestId,
    taskId: request.taskId,
    requirementId: request.requirementId,
    target: request.target,
    requirement,
    submitted: {
      preparedAt: request.createdAt,
      taskDigest: request.taskDigest,
      content: submitted,
    },
    comparison: {
      content:
        canonical(sharedText(requirement)) === canonical(sharedText(submitted))
          ? ('matches' as const)
          : ('changed' as const),
      taskDigest:
        requirement.externalRef!.taskDigest === undefined
          ? ('unavailable' as const)
          : requirement.externalRef!.taskDigest === request.taskDigest
            ? ('matches' as const)
            : ('changed' as const),
    },
    events,
    eventsPartial: selection.after !== undefined || nextAfter !== null,
    nextAfter,
    selection: { limit: selection.limit, after: selection.after ?? null, order: 'desc' as const },
    observation: 'team-service' as const,
    observedAt: new Date().toISOString(),
    publicationReceipt: 'not-checked' as const,
    localApplicability: 'not-assessed' as const,
    executed: false as const,
    acceptance: 'not-assessed' as const,
    limits:
      'External member observations compared with the saved submission, not the current local task. ' +
      'No local revision, feedback adoption, execution authority or acceptance follows automatically. ' +
      'Use team share-status to reconcile the original publication receipt.',
  };
  withoutCredential(result, credential);
  return result;
}
