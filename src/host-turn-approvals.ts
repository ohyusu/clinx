import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, writeNew } from './files.js';
import {
  hostApprovalRequestSchema,
  type HostApprovalHistory,
  type HostApprovalHistoryEntry,
  type HostApprovalRequestRecord,
  type hostTurnRequestSchema,
} from './schema.js';

export const HOST_APPROVAL_LIMIT = 64;
const RECORD_BYTES = 16 * 1024;
type Request = z.infer<typeof hostTurnRequestSchema>;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const reservationSchema = z.strictObject({
  requestDigest: digest,
  request: z.string().min(1).max(256),
  turn: z.string().min(1).max(128),
  method: z.string(),
  decision: z.enum(['accept', 'decline', 'cancel']),
  createdAt: z.string().datetime(),
  approvalDigest: digest,
});
const sendSchema = z.strictObject({
  version: z.literal(1),
  requestDigest: digest,
  request: z.string().min(1).max(256),
  turn: z.string().min(1).max(128),
  approvalDigest: digest,
  replyDigest: digest,
  attemptedAt: z.string().datetime(),
});
const present = (value: unknown) => value !== undefined && value !== null;
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
function field(value: unknown): HostApprovalRequestRecord['command'] {
  return present(value)
    ? { state: 'omitted', digest: sha256(canonical(value)), reason: 'free-text-not-retained' }
    : { state: 'absent' };
}
function permissions(value: unknown): HostApprovalRequestRecord['permissions'] {
  const summary: HostApprovalRequestRecord['permissions'] = {
    status: present(value) ? 'interpreted' : 'absent',
    networkEnabled: null,
    readPathCount: null,
    writePathCount: null,
  };
  if (!present(value)) return summary;
  const parent = object(value);
  if (!parent) return { ...summary, status: 'uninterpreted' };
  const unknown = () => {
    summary.status = 'uninterpreted';
  };
  if (Object.keys(parent).some((key) => !['network', 'fileSystem'].includes(key))) unknown();
  if (present(parent.network)) {
    const network = object(parent.network);
    if (
      network &&
      typeof network.enabled === 'boolean' &&
      Object.keys(network).every((key) => key === 'enabled')
    )
      summary.networkEnabled = network.enabled;
    else unknown();
  }
  if (present(parent.fileSystem)) {
    const fs = object(parent.fileSystem);
    if (!fs) unknown();
    else {
      if (Object.keys(fs).some((key) => !['read', 'write'].includes(key))) unknown();
      for (const [key, target] of [
        ['read', 'readPathCount'],
        ['write', 'writePathCount'],
      ] as const) {
        const paths = fs[key];
        if (!present(paths)) continue;
        if (
          Array.isArray(paths) &&
          paths.length <= 65536 &&
          paths.every((path) => typeof path === 'string')
        )
          summary[target] = paths.length;
        else unknown();
      }
    }
  }
  return summary;
}

/** No raw command, reason, path, policy or arbitrary parameter is retained. The
 * protocol identities remain necessary to bind this observation to one request.
 * Digests are comparison aids, not encryption or a recoverable original. */
export function summarizeHostApproval(
  request: Request,
  turn: string,
  key: string,
  method: string,
  params: Record<string, unknown>,
): HostApprovalRequestRecord {
  if (params.threadId !== request.input.session || params.turnId !== turn)
    throw new Error('Approval request identity mismatch');
  const requestId: unknown = JSON.parse(key);
  if (
    !['string', 'number'].includes(typeof requestId) ||
    JSON.stringify(requestId) !== key ||
    String(requestId).length > 128
  )
    throw new Error('Approval request key is invalid');
  return hostApprovalRequestSchema.parse({
    version: 1,
    id: request.input.id,
    taskId: request.taskId,
    requestDigest: sha256(canonical(request)),
    threadId: request.input.session,
    turnId: turn,
    requestKey: key,
    itemId: params.itemId,
    method,
    recordedAt: new Date().toISOString(),
    paramsDigest: sha256(canonical(params)),
    replyScope: 'single-request',
    command: field(params.command),
    reason: field(params.reason),
    cwd: field(params.cwd),
    grantRoot: field(params.grantRoot),
    permissions: permissions(params.additionalPermissions),
    networkDestinationPresent: present(params.networkApprovalContext),
    futureRulesPresent:
      present(params.proposedExecpolicyAmendment) ||
      present(params.proposedNetworkPolicyAmendments),
    extraParameters: Object.keys(params).some(
      (key) =>
        ![
          'threadId',
          'turnId',
          'itemId',
          'command',
          'reason',
          'cwd',
          'grantRoot',
          'additionalPermissions',
          'networkApprovalContext',
          'proposedExecpolicyAmendment',
          'proposedNetworkPolicyAmendments',
        ].includes(key),
    ),
  });
}

export async function archiveHostApproval(
  root: string,
  directory: string,
  request: Request,
  turn: string,
  key: string,
  method: string,
  params: Record<string, unknown>,
) {
  const record = summarizeHostApproval(request, turn, key, method, params),
    bytes = JSON.stringify(record, null, 2) + '\n';
  if (Buffer.byteLength(bytes) > RECORD_BYTES) throw new Error('Approval archive exceeds limit');
  await writeNew(
    await boundedPath(root, join(directory, `approval-${sha256(key)}.json`), true),
    bytes,
  );
  return { record, digest: sha256(bytes) };
}
export async function assertHostApprovalUnchanged(
  root: string,
  directory: string,
  key: string,
  expected: string,
) {
  const bytes = await readBounded(
    await boundedPath(root, join(directory, `approval-${sha256(key)}.json`)),
    RECORD_BYTES,
  );
  if (sha256(bytes) !== expected) throw new Error('Approval request archive changed');
}
export async function recordHostApprovalSend(
  root: string,
  directory: string,
  value: z.infer<typeof sendSchema>,
) {
  const record = sendSchema.parse(value);
  await writeNew(
    await boundedPath(root, join(directory, `approval-send-${sha256(record.request)}.json`), true),
    JSON.stringify(record) + '\n',
  );
}
async function optionalBytes(root: string, file: string) {
  try {
    return await readBounded(await boundedPath(root, file), RECORD_BYTES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
function unavailable(): HostApprovalHistory {
  // Do not echo arbitrary JSON diagnostics or filenames into this secondary
  // archive view. The original host remains the source for omitted content.
  return {
    status: 'unavailable',
    entries: [],
    issue: 'Approval history is incomplete, changed, unreadable or exceeds its read limit.',
  };
}
/** A bounded read of this operation only. Missing summaries never get rebuilt
 * from old replies, native output or another operation. No host connection. */
export async function readHostApprovals(
  root: string,
  directory: string,
  request: Request,
  turn: string | null,
): Promise<HostApprovalHistory> {
  try {
    const names: string[] = [],
      sends: string[] = [];
    let entries = 0;
    for await (const entry of await opendir(await boundedPath(root, directory))) {
      if (++entries > 512) return unavailable();
      if (/^approval-[a-f0-9]{64}\.json$/.test(entry.name)) names.push(entry.name);
      else if (/^approval-send-[a-f0-9]{64}\.json$/.test(entry.name)) sends.push(entry.name);
      else if (entry.name.startsWith('approval-')) return unavailable();
      if (names.length > HOST_APPROVAL_LIMIT || sends.length > HOST_APPROVAL_LIMIT)
        return unavailable();
    }
    if (sends.some((name) => !names.includes(name.replace('approval-send-', 'approval-'))))
      return unavailable();
    if (!names.length)
      return {
        status: 'missing',
        entries: [],
        issue:
          'No approval request summaries were retained. This does not establish that no approvals occurred.',
      };
    const result: HostApprovalHistoryEntry[] = [],
      requestDigest = sha256(canonical(request));
    for (const name of names.sort()) {
      const bytes = await readBounded(await boundedPath(root, join(directory, name)), RECORD_BYTES),
        record = hostApprovalRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (
        record.id !== request.input.id ||
        record.taskId !== request.taskId ||
        record.requestDigest !== requestDigest ||
        record.threadId !== request.input.session ||
        record.turnId !== turn ||
        name !== `approval-${sha256(record.requestKey)}.json`
      )
        return unavailable();
      const key: unknown = JSON.parse(record.requestKey);
      if (!['number', 'string'].includes(typeof key) || JSON.stringify(key) !== record.requestKey)
        return unavailable();
      const item: HostApprovalHistoryEntry = {
        request: record,
        reply: {
          state: 'not-recorded',
          decision: null,
          reservedAt: null,
          attemptedAt: null,
          issue: null,
        },
        hostApplied: 'unknown',
      };
      try {
        const replyBytes = await optionalBytes(
          root,
          join(directory, `reply-${sha256(record.requestKey)}.json`),
        );
        const sendBytes = await optionalBytes(
          root,
          join(directory, `approval-send-${sha256(record.requestKey)}.json`),
        );
        if (sendBytes && !replyBytes) throw new Error('Orphan send record');
        if (replyBytes) {
          const reply = reservationSchema.parse(JSON.parse(replyBytes.toString('utf8')));
          if (
            reply.requestDigest !== requestDigest ||
            reply.request !== record.requestKey ||
            reply.turn !== record.turnId ||
            reply.method !== record.method ||
            reply.approvalDigest !== sha256(bytes)
          )
            throw new Error('Reply binding mismatch');
          item.reply = {
            state: 'reserved',
            decision: reply.decision,
            reservedAt: reply.createdAt,
            attemptedAt: null,
            issue: null,
          };
          if (sendBytes) {
            const sent = sendSchema.parse(JSON.parse(sendBytes.toString('utf8')));
            if (
              sent.requestDigest !== requestDigest ||
              sent.request !== record.requestKey ||
              sent.turn !== record.turnId ||
              sent.approvalDigest !== sha256(bytes) ||
              sent.replyDigest !== sha256(replyBytes)
            )
              throw new Error('Send binding mismatch');
            item.reply.state = 'send-attempted';
            item.reply.attemptedAt = sent.attemptedAt;
          }
        }
      } catch {
        item.reply = {
          state: 'unavailable',
          decision: null,
          reservedAt: null,
          attemptedAt: null,
          issue: 'The saved reply or send attempt is unreadable or does not match this request.',
        };
      }
      result.push(item);
    }
    result.sort((left, right) => left.request.recordedAt.localeCompare(right.request.recordedAt));
    return { status: 'available', entries: result, issue: null };
  } catch {
    return unavailable();
  }
}
