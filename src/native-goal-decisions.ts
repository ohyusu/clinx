import { lstat, open, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, writeNew } from './files.js';
import {
  goalRecordBinding,
  hostGoalPath,
  type HostGoalRequestRecord,
} from './host-goal-records.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = {
  id: z.string().uuid(),
  taskId: z.string(),
  requestDigest: digest,
  threadId: z.string().uuid(),
  turnId: z.string().min(1).max(128),
  request: z.string().min(1).max(256),
  method: z.enum([
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/tool/requestUserInput',
  ]),
  paramsDigest: digest,
};
const pendingSchema = z.strictObject({
  version: z.literal(1),
  ...identity,
  observedAt: z.string().datetime(),
});
const decision = z.enum(['accept', 'decline', 'cancel', 'answers']);
const legacySchema = z.strictObject({
  version: z.literal(1),
  ...identity,
  decision,
  attemptedAt: z.string().datetime(),
});
const decisionSchema = z.strictObject({
  version: z.literal(2),
  ...identity,
  decision,
  createdAt: z.string().datetime(),
  intent: z.strictObject({
    id: digest,
    basisDigest: digest,
    pendingDigest: digest,
    payloadDigest: digest.nullable(),
  }),
});
const claimSchema = z.strictObject({
  version: z.literal(1),
  intentId: digest,
  decisionDigest: digest,
  attemptedAt: z.string().datetime(),
});
type PendingIdentity = { request: string; turn: string; method: string; paramsDigest: string };
type Binding = z.infer<typeof pendingSchema>;
type Decision = z.infer<typeof decisionSchema>;
type NativeDecisionView = {
  request: string;
  turn: string;
  basisDigest: string;
  intentId: string | null;
  decision: z.infer<typeof decision>;
  savedAt: string;
  notification: 'not-attempted' | 'send-attempted' | 'legacy-unconfirmed';
  localClaim: 'none' | 'claimed' | 'unknown';
  nativeClaim: 'unknown';
  execution: 'not-observed';
};
const MAX_RECORD = 16 * 1024;
const LIMIT = 64;
const DIRECTORY_LIMIT = 2048;
const noRecord = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const invalid = () =>
  new Error(
    'The original native decision or continuation record is unavailable or changed; no reply was sent.',
  );

function binding(request: HostGoalRequestRecord, threadId: string, pending: PendingIdentity) {
  return {
    ...goalRecordBinding(request),
    threadId,
    turnId: pending.turn,
    request: pending.request,
    method: pending.method,
    paramsDigest: pending.paramsDigest,
  };
}
/** Binds the complete displayed request including method, exact parameters,
 * original native Goal request/authority and target thread. */
export function nativeReplyBasis(
  request: HostGoalRequestRecord,
  threadId: string,
  pending: PendingIdentity,
) {
  return sha256(canonical(binding(request, threadId, pending)));
}
function key(pending: PendingIdentity) {
  // Same locator as the original pending/reply archives. Method differences
  // cannot reuse an archive because the complete binding must also agree.
  return sha256(
    canonical({ request: pending.request, turn: pending.turn, paramsDigest: pending.paramsDigest }),
  );
}
const locator = (prefix: string, id: string) => prefix + '-' + id + '.json';
const selection = (value: Binding | Decision | z.infer<typeof legacySchema>): PendingIdentity => ({
  request: value.request,
  turn: value.turnId,
  method: value.method,
  paramsDigest: value.paramsDigest,
});
async function bytes(root: string, path: string) {
  try {
    const file = await boundedPath(root, path);
    const info = await lstat(file);
    if (!info.isFile() || info.mode & 0o077 || (process.getuid && info.uid !== process.getuid()))
      throw invalid();
    return await readBounded(file, MAX_RECORD);
  } catch (error) {
    if (noRecord(error)) return null;
    throw invalid();
  }
}
async function publish(root: string, directory: string, name: string, value: unknown) {
  const target = await boundedPath(root, join(directory, name), true);
  const raw = Buffer.from(JSON.stringify(value) + '\n');
  if (raw.length > MAX_RECORD) throw invalid();
  await writeNew(target, raw);
  // The file was fsynced before publication by writeNew. Make its directory
  // entry durable before any external effect is permitted.
  const handle = await open(await boundedPath(root, directory), 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!(await bytes(root, join(directory, name)))?.equals(raw)) throw invalid();
  return sha256(raw);
}
function stored<T>(schema: z.ZodType<T>, raw: Buffer): T {
  try {
    const text = raw.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(raw)) throw invalid();
    return schema.parse(JSON.parse(text));
  } catch {
    throw invalid();
  }
}
async function originalPending(
  root: string,
  directory: string,
  expected: ReturnType<typeof binding>,
  id: string,
) {
  const raw = await bytes(root, join(directory, locator('pending', id)));
  if (!raw) throw invalid();
  const { observedAt: _, ...actual } = stored(pendingSchema, raw);
  if (canonical(actual) !== canonical(expected)) throw invalid();
  return sha256(raw);
}
function verifyDecisionKind(value: { method: string; decision: z.infer<typeof decision> }) {
  if ((value.method === 'item/tool/requestUserInput') !== (value.decision === 'answers'))
    throw invalid();
}
export async function readNativeReply(
  root: string,
  request: HostGoalRequestRecord,
  threadId: string,
  pending: PendingIdentity,
): Promise<NativeDecisionView | null> {
  const directory = hostGoalPath(request.taskId, request.id),
    id = key(pending);
  const raw = await bytes(root, join(directory, locator('reply', id)));
  const claim = await bytes(root, join(directory, locator('dispatch-reply', id)));
  if (!raw) {
    if (claim) throw invalid();
    return null;
  }
  const expected = binding(request, threadId, pending),
    basisDigest = nativeReplyBasis(request, threadId, pending);
  const record = stored(z.union([legacySchema, decisionSchema]), raw);
  const common = {
    request: record.request,
    turn: record.turnId,
    basisDigest,
    decision: record.decision,
    nativeClaim: 'unknown' as const,
    execution: 'not-observed' as const,
  };
  verifyDecisionKind(record);
  const { version: _, ...expectedIdentity } = expected;
  if (record.version === 1) {
    const { version: __, decision: ___, attemptedAt, ...actual } = record;
    if (claim || canonical(actual) !== canonical(expectedIdentity)) throw invalid();
    await originalPending(root, directory, expected, id);
    return {
      ...common,
      intentId: null,
      savedAt: attemptedAt,
      notification: 'legacy-unconfirmed',
      localClaim: 'unknown',
    };
  }
  const { version: __, decision: ___, createdAt, intent, ...actual } = record;
  if (
    canonical(actual) !== canonical(expectedIdentity) ||
    intent.basisDigest !== basisDigest ||
    intent.id !== sha256(canonical({ kind: 'native-goal-reply', basisDigest })) ||
    intent.payloadDigest !==
      (record.decision === 'answers' ? null : sha256(canonical({ decision: record.decision })))
  )
    throw invalid();
  if (intent.pendingDigest !== (await originalPending(root, directory, expected, id)))
    throw invalid();
  if (claim) {
    const parsed = stored(claimSchema, claim);
    if (parsed.intentId !== intent.id || parsed.decisionDigest !== sha256(raw)) throw invalid();
  }
  return {
    ...common,
    intentId: intent.id,
    savedAt: createdAt,
    notification: claim ? 'send-attempted' : 'not-attempted',
    localClaim: claim ? 'claimed' : 'none',
  };
}

/** Decision and continuation intent are one immutable atomic publication.
 * The target and authority are derived from the original native request,
 * never chosen by a browser. Free-text answers are deliberately not retained. */
export async function saveNativeReply(
  root: string,
  request: HostGoalRequestRecord,
  threadId: string,
  pending: PendingIdentity,
  value: z.infer<typeof decision>,
  pendingDigest: string,
) {
  const directory = hostGoalPath(request.taskId, request.id),
    id = key(pending);
  if (await readNativeReply(root, request, threadId, pending))
    throw new Error(
      'The original native reply is already recorded or unconfirmed; it will not be sent again.',
    );
  const expected = binding(request, threadId, pending),
    basisDigest = nativeReplyBasis(request, threadId, pending);
  if ((await originalPending(root, directory, expected, id)) !== pendingDigest) throw invalid();
  const record = decisionSchema.parse({
    ...expected,
    version: 2,
    decision: value,
    createdAt: new Date().toISOString(),
    intent: {
      id: sha256(canonical({ kind: 'native-goal-reply', basisDigest })),
      basisDigest,
      pendingDigest,
      payloadDigest: value === 'answers' ? null : sha256(canonical({ decision: value })),
    },
  });
  verifyDecisionKind(record);
  const decisionDigest = await publish(root, directory, locator('reply', id), record);
  return { id, record, decisionDigest };
}
/** A local dispatcher may claim this exact intent once, before any send.
 * A successful local claim never establishes provider acceptance/claim. */
export async function claimNativeReply(
  root: string,
  request: HostGoalRequestRecord,
  threadId: string,
  pending: PendingIdentity,
  saved: Awaited<ReturnType<typeof saveNativeReply>>,
) {
  const directory = hostGoalPath(request.taskId, request.id),
    id = key(pending);
  const view = await readNativeReply(root, request, threadId, pending);
  const raw = await bytes(root, join(directory, locator('reply', id)));
  if (
    id !== saved.id ||
    !view ||
    view.notification !== 'not-attempted' ||
    view.intentId !== saved.record.intent.id ||
    !raw ||
    sha256(raw) !== saved.decisionDigest
  )
    throw invalid();
  return publish(
    root,
    directory,
    locator('dispatch-reply', id),
    claimSchema.parse({
      version: 1,
      intentId: saved.record.intent.id,
      decisionDigest: saved.decisionDigest,
      attemptedAt: new Date().toISOString(),
    }),
  );
}

/** Revalidate the exact durable claim after the final authority check and
 * before the first external send. A lost or changed archive is not permission
 * to send again. */
export async function assertNativeReplyClaim(
  root: string,
  request: HostGoalRequestRecord,
  threadId: string,
  pending: PendingIdentity,
  saved: Awaited<ReturnType<typeof saveNativeReply>>,
  claimDigest: string,
) {
  const directory = hostGoalPath(request.taskId, request.id),
    id = key(pending);
  const view = await readNativeReply(root, request, threadId, pending);
  const raw = await bytes(root, join(directory, locator('reply', id)));
  const claim = await bytes(root, join(directory, locator('dispatch-reply', id)));
  if (
    id !== saved.id ||
    view?.notification !== 'send-attempted' ||
    view.intentId !== saved.record.intent.id ||
    !raw ||
    sha256(raw) !== saved.decisionDigest ||
    !claim ||
    sha256(claim) !== claimDigest
  )
    throw invalid();
}

/** Read-only history for a disconnected observer as well as a live one. A
 * local reply record cannot prove that the native host received or executed it. */
export async function readNativeReplyHistory(
  root: string,
  request: HostGoalRequestRecord,
  threadId: string | null,
) {
  const entries: NativeDecisionView[] = [];
  let issues = 0,
    truncated = false;
  if (!threadId) return { entries, issues, truncated };
  const directory = hostGoalPath(request.taskId, request.id);
  let inspected = 0;
  try {
    const files = await opendir(await boundedPath(root, directory));
    for await (const file of files) {
      if (inspected++ >= DIRECTORY_LIMIT) {
        truncated = true;
        break;
      }
      if (!/^(?:dispatch-)?reply-[a-f0-9]{64}\.json$/.test(file.name)) continue;
      if (entries.length + issues >= LIMIT) {
        truncated = true;
        break;
      }
      if (file.name.startsWith('dispatch-')) {
        try {
          if (
            !file.isFile() ||
            !(await bytes(root, join(directory, file.name.slice('dispatch-'.length))))
          )
            issues++;
        } catch {
          issues++;
        }
        continue;
      }

      try {
        if (!file.isFile()) throw invalid();
        const raw = await bytes(root, join(directory, file.name));
        if (!raw) throw invalid();
        const record = stored(z.union([legacySchema, decisionSchema]), raw);
        const pending = selection(record);
        if (locator('reply', key(pending)) !== file.name) throw invalid();
        const view = await readNativeReply(root, request, threadId, pending);
        if (!view) throw invalid();
        entries.push(view);
      } catch {
        issues++;
      }
    }
  } catch {
    issues++;
  }
  entries.sort(
    (a, b) => a.savedAt.localeCompare(b.savedAt) || a.basisDigest.localeCompare(b.basisDigest),
  );
  return { entries, issues, truncated };
}
