import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const turnId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const identitySchema = z.object({
  version: z.literal(1),
  id: z.string().uuid(),
  taskId: z.string(),
  requestDigest: digest,
  threadId: z.string().uuid(),
  goalIdentityDigest: digest,
});
export type GoalHistoryIdentity = z.infer<typeof identitySchema>;
export const nativeHistoryTurnSchema = z.looseObject({
  id: turnId,
  status: z.enum(['inProgress', 'completed', 'failed', 'interrupted']),
  items: z.array(z.unknown()),
  itemsView: z.enum(['notLoaded', 'summary', 'full']),
  error: z.unknown().nullable().optional(),
  completedAt: z.number().nonnegative().nullable().optional(),
});
export type NativeTurnCompletionEvidence = 'provisional' | 'terminal' | 'unverified';
/** Call only after the original turn and its request/goal binding have been verified. */
export function nativeTurnCompletionEvidence(
  turn: z.infer<typeof nativeHistoryTurnSchema>,
): NativeTurnCompletionEvidence {
  if (turn.completedAt === null || (turn.status === 'inProgress' && turn.completedAt === undefined))
    return 'provisional';
  if (
    typeof turn.completedAt === 'number' &&
    Number.isFinite(turn.completedAt) &&
    turn.completedAt >= 0 &&
    turn.status !== 'inProgress'
  )
    return 'terminal';
  return 'unverified';
}
const turnOriginalSchema = z.strictObject({
  ...identitySchema.shape,
  source: z.literal('native-goal-history'),
  observedAt: z.string().datetime(),
  turn: nativeHistoryTurnSchema,
});
export const historyTurnReferenceSchema = z.strictObject({
  turnId,
  file: z.string().regex(/^turns\/[a-zA-Z0-9_-]{1,128}-[a-f0-9]{64}\.json$/),
  digest,
  state: z.enum(['inProgress', 'completed', 'failed', 'interrupted']),
  itemsView: z.enum(['notLoaded', 'summary', 'full']),
});
export type GoalHistoryTurnReference = z.infer<typeof historyTurnReferenceSchema>;
const cursorText = z.string().min(1).max(4096);
const scanSchema = z.strictObject({
  cursor: cursorText.nullable(),
  anchor: digest.nullable(),
  seen: digest.nullable(),
});
export type GoalHistoryScan = z.infer<typeof scanSchema>;
export const hostGoalHistoryStateSchema = z.strictObject({
  version: z.literal(1),
  snapshot: digest,
  tail: scanSchema.nullable(),
  head: scanSchema.nullable(),
  queuedHead: z.strictObject({ anchor: digest.nullable() }).nullable(),
  latestSignature: digest,
  pageSize: z.number().int().min(1).max(10),
  automatic: z.boolean().default(true),
  historyFirst: z.boolean().default(false),
  needsLatest: z.boolean().default(false),
});
export type HostGoalHistoryState = z.infer<typeof hostGoalHistoryStateSchema>;

const turnEntry = z.strictObject({
  kind: z.literal('turn'),
  turnId,
  rawDigest: digest,
  reference: historyTurnReferenceSchema,
});
const gapEntry = z.strictObject({
  kind: z.literal('gap'),
  turnId,
  rawDigest: digest,
  state: z.enum(['inProgress', 'completed', 'failed', 'interrupted']),
  issue: z.string().min(1).max(1024),
});
const entrySchema = z.discriminatedUnion('kind', [turnEntry, gapEntry]);
export type GoalHistoryEntry = z.infer<typeof entrySchema>;
const valueSchema = z.union([entrySchema, z.strictObject({ kind: z.literal('cursor') })]);
type IndexValue = z.infer<typeof valueSchema>;
const nodeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...identitySchema.shape,
    kind: z.literal('leaf'),
    key: digest,
    value: valueSchema,
  }),
  z.strictObject({
    ...identitySchema.shape,
    kind: z.literal('branch'),
    children: z.record(z.string().regex(/^[a-f0-9]$/), digest),
  }),
]);
const snapshotSchema = z.strictObject({
  ...identitySchema.shape,
  index: digest.nullable(),
  count: z.number().int().nonnegative().safe(),
  gaps: z.number().int().nonnegative().safe(),
  primary: z.array(historyTurnReferenceSchema).max(10),
  historyComplete: z.boolean(),
  historyIssue: z.string().nullable(),
});
const pageCursorSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('goal-history'),
  requestDigest: digest,
  threadId: z.string().uuid(),
  goalIdentityDigest: digest,
  snapshotDigest: digest,
  primaryOffset: z.number().int().min(0).max(10),
  after: digest.nullable(),
  limit: z.number().int().min(1).max(80),
  turn: turnId.nullable(),
});
type PageCursor = z.infer<typeof pageCursorSchema>;
export type GoalHistoryPageOptions = { cursor?: string; turn?: string; limit?: number };
export type GoalHistoryPage = {
  turns: GoalHistoryTurnReference[];
  currentCursor: string;
  nextCursor: string | null;
  snapshotDigest: string;
  historyComplete: boolean;
  historyIssue: string | null;
};
export type GoalHistoryWork = {
  root: string;
  directory: string;
  identity: GoalHistoryIdentity;
  index: string | null;
  count: number;
  gaps: number;
  primary: GoalHistoryTurnReference[];
};

function directory(identity: GoalHistoryIdentity) {
  return join('.clinx', 'delivery-delegations', identity.taskId, identity.id, 'native', 'history');
}
function assertIdentity(value: GoalHistoryIdentity, identity: GoalHistoryIdentity) {
  if (canonical(identitySchema.parse(value)) !== canonical(identitySchema.parse(identity)))
    throw new Error('Native history belongs to another request, thread or goal');
}
async function readObject(root: string, identity: GoalHistoryIdentity, key: string) {
  digest.parse(key);
  const bytes = await readBounded(
    await boundedPath(root, join(directory(identity), 'objects', key + '.json')),
    128 * 1024,
  );
  if (sha256(bytes) !== key) throw new Error('Native history index original changed');
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  assertIdentity(identitySchema.parse(value), identity);
  return value;
}
async function writeObject(root: string, identity: GoalHistoryIdentity, value: unknown) {
  const bytes = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(bytes) > 128 * 1024)
    throw new Error('Native history index page is too large');
  const key = sha256(bytes),
    path = join(directory(identity), 'objects');
  await makePrivateDir(root, path);
  try {
    await writeNew(await boundedPath(root, join(path, key + '.json'), true), bytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    await readObject(root, identity, key);
  }
  return key;
}
async function readNode(root: string, identity: GoalHistoryIdentity, pointer: string) {
  return nodeSchema.parse(await readObject(root, identity, pointer));
}
async function findValue(
  root: string,
  identity: GoalHistoryIdentity,
  pointer: string | null,
  key: string,
): Promise<IndexValue | null> {
  let depth = 0;
  while (pointer) {
    const node = await readNode(root, identity, pointer);
    if (node.kind === 'leaf') return node.key === key ? node.value : null;
    if (depth >= 64) throw new Error('Native history index repeats a branch');
    pointer = node.children[key[depth++]!] ?? null;
  }
  return null;
}
async function putValue(
  root: string,
  identity: GoalHistoryIdentity,
  pointer: string | null,
  key: string,
  value: IndexValue,
  depth = 0,
): Promise<string> {
  const leaf = () => writeObject(root, identity, { ...identity, kind: 'leaf', key, value });
  if (!pointer) return leaf();
  const node = await readNode(root, identity, pointer);
  if (node.kind === 'leaf') {
    if (node.key === key) return canonical(node.value) === canonical(value) ? pointer : leaf();
    if (depth >= 64) throw new Error('Native history index keys conflict');
    const priorDigit = node.key[depth]!,
      digit = key[depth]!;
    const children: Record<string, string> = {};
    if (priorDigit === digit)
      children[digit] = await putValue(root, identity, pointer, key, value, depth + 1);
    else {
      children[priorDigit] = pointer;
      children[digit] = await leaf();
    }
    return writeObject(root, identity, { ...identity, kind: 'branch', children });
  }
  if (depth >= 64) throw new Error('Native history index repeats a branch');
  const digit = key[depth]!;
  const child = await putValue(root, identity, node.children[digit] ?? null, key, value, depth + 1);
  if (child === node.children[digit]) return pointer;
  return writeObject(root, identity, {
    ...identity,
    kind: 'branch',
    children: { ...node.children, [digit]: child },
  });
}
export async function openGoalHistory(
  root: string,
  value: GoalHistoryIdentity,
  snapshotDigest?: string,
): Promise<GoalHistoryWork> {
  const identity = identitySchema.parse(value);
  const snapshot = snapshotDigest
    ? snapshotSchema.parse(await readObject(root, identity, snapshotDigest))
    : null;
  return {
    root,
    directory: directory(identity),
    identity,
    index: snapshot?.index ?? null,
    count: snapshot?.count ?? 0,
    gaps: snapshot?.gaps ?? 0,
    primary: snapshot?.primary ?? [],
  };
}
export async function goalHistoryEntry(
  work: GoalHistoryWork,
  id: string,
  index: string | null = work.index,
): Promise<GoalHistoryEntry | null> {
  turnId.parse(id);
  const value = await findValue(work.root, work.identity, index, sha256(id));
  if (!value) return null;
  const entry = entrySchema.parse(value);
  if (entry.turnId !== id || (entry.kind === 'turn' && entry.reference.turnId !== id))
    throw new Error('Native history turn identity changed');
  return entry;
}
/** A status label alone cannot seal a native startup snapshot. Read the exact
 * original before allowing replacement or treating it as a stable page anchor. */
export async function goalHistoryEntryEvidence(
  work: GoalHistoryWork,
  value: GoalHistoryEntry,
): Promise<NativeTurnCompletionEvidence> {
  const entry = entrySchema.parse(value);
  // A gap has no complete original from which to establish provisional status.
  if (entry.kind === 'gap') return 'unverified';
  const reference = entry.reference;
  const bytes = await readBounded(
    await boundedPath(work.root, join(directory(work.identity), '..', reference.file)),
    1024 * 1024,
  );
  if (sha256(bytes) !== reference.digest) throw new Error('Native history turn original changed');
  const original = turnOriginalSchema.parse(JSON.parse(bytes.toString('utf8')));
  assertIdentity(original, work.identity);
  if (
    original.turn.id !== entry.turnId ||
    original.turn.id !== reference.turnId ||
    original.turn.status !== reference.state ||
    original.turn.itemsView !== reference.itemsView ||
    sha256(canonical(original.turn)) !== entry.rawDigest
  )
    throw new Error('Native history turn original belongs to another turn or state');
  return nativeTurnCompletionEvidence(original.turn);
}
export async function retainGoalHistoryEntry(work: GoalHistoryWork, value: GoalHistoryEntry) {
  const entry = entrySchema.parse(value);
  const previous = await goalHistoryEntry(work, entry.turnId);
  if (
    previous &&
    previous.rawDigest !== entry.rawDigest &&
    (await goalHistoryEntryEvidence(work, previous)) !== 'provisional'
  )
    throw new Error('A confirmed terminal native turn changed; its original was retained');
  if (previous && canonical(previous) === canonical(entry)) return;
  work.index = await putValue(work.root, work.identity, work.index, sha256(entry.turnId), entry);
  if (!previous) work.count++;
  if (previous?.kind === 'gap') work.gaps--;
  if (entry.kind === 'gap') work.gaps++;
}
export async function goalHistoryCursorSeen(
  work: GoalHistoryWork,
  seen: string | null,
  cursor: string,
) {
  return (await findValue(work.root, work.identity, seen, sha256(cursor))) !== null;
}
export async function rememberGoalHistoryCursor(
  work: GoalHistoryWork,
  seen: string | null,
  cursor: string,
) {
  return putValue(work.root, work.identity, seen, sha256(cursor), { kind: 'cursor' });
}
export async function saveGoalHistorySnapshot(
  work: GoalHistoryWork,
  value: {
    primary: GoalHistoryTurnReference[];
    historyComplete: boolean;
    historyIssue: string | null;
  },
) {
  const snapshot = snapshotSchema.parse({
    ...work.identity,
    index: work.index,
    count: work.count,
    gaps: work.gaps,
    ...value,
    historyComplete: value.historyComplete && work.gaps === 0,
  });
  return writeObject(work.root, work.identity, snapshot);
}
export function encodeGoalHistoryCursor(value: unknown) {
  return Buffer.from(JSON.stringify(pageCursorSchema.parse(value))).toString('base64url');
}
export function decodeGoalHistoryCursor(value: string) {
  if (!value || value.length > 2048 || !/^[a-zA-Z0-9_-]+$/.test(value))
    throw new Error('Native history cursor is invalid');
  return pageCursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
}
async function* leaves(
  root: string,
  identity: GoalHistoryIdentity,
  pointer: string | null,
  after: string | null,
  prefix = '',
): AsyncGenerator<{ key: string; value: IndexValue }> {
  if (!pointer) return;
  if (prefix.length > 64) throw new Error('Native history index repeats a branch');
  if (after && prefix + 'f'.repeat(64 - prefix.length) <= after) return;
  const node = await readNode(root, identity, pointer);
  if (node.kind === 'leaf') {
    if (!node.key.startsWith(prefix)) throw new Error('Native history index path changed');
    if (!after || node.key > after) yield { key: node.key, value: node.value };
    return;
  }
  for (const digit of Object.keys(node.children).sort())
    yield* leaves(root, identity, node.children[digit]!, after, prefix + digit);
}
export async function readGoalHistoryPage(
  root: string,
  identity: GoalHistoryIdentity,
  currentSnapshot: string,
  options: GoalHistoryPageOptions = {},
): Promise<GoalHistoryPage> {
  if (options.cursor && options.turn)
    throw new Error('Choose a native history page or one exact turn');
  let cursor: PageCursor;
  if (options.cursor) cursor = decodeGoalHistoryCursor(options.cursor);
  else
    cursor = pageCursorSchema.parse({
      version: 1,
      kind: 'goal-history',
      requestDigest: identity.requestDigest,
      threadId: identity.threadId,
      goalIdentityDigest: identity.goalIdentityDigest,
      snapshotDigest: currentSnapshot,
      primaryOffset: 0,
      after: null,
      limit: options.limit ?? 8,
      turn: options.turn ?? null,
    });
  if (
    cursor.requestDigest !== identity.requestDigest ||
    cursor.threadId !== identity.threadId ||
    cursor.goalIdentityDigest !== identity.goalIdentityDigest
  )
    throw new Error('Native history cursor belongs to another request, thread or goal');
  if (options.limit !== undefined && options.limit !== cursor.limit)
    throw new Error('Native history cursor page size changed');
  const snapshot = snapshotSchema.parse(await readObject(root, identity, cursor.snapshotDigest));
  const currentCursor = encodeGoalHistoryCursor(cursor);
  const turns: GoalHistoryTurnReference[] = [];
  let issue = snapshot.historyIssue,
    nextCursor: string | null = null;
  if (cursor.turn) {
    const value = await findValue(root, identity, snapshot.index, sha256(cursor.turn));
    if (!value)
      throw new Error('The exact native turn has not been archived in this history snapshot');
    const entry = entrySchema.parse(value);
    if (entry.turnId !== cursor.turn) throw new Error('Native history turn identity changed');
    if (entry.kind === 'turn') turns.push(entry.reference);
    else issue = entry.issue;
  } else {
    let primaryOffset = cursor.primaryOffset;
    while (primaryOffset < snapshot.primary.length && turns.length < cursor.limit)
      turns.push(snapshot.primary[primaryOffset++]!);
    if (primaryOffset < snapshot.primary.length) {
      nextCursor = encodeGoalHistoryCursor({ ...cursor, primaryOffset });
    } else {
      const primary = new Set(snapshot.primary.map((item) => item.turnId));
      let after = cursor.after,
        scanned = 0,
        exhausted = true;
      for await (const item of leaves(root, identity, snapshot.index, after)) {
        const entry = entrySchema.parse(item.value);
        if (sha256(entry.turnId) !== item.key) throw new Error('Native history index key changed');
        if (turns.length >= cursor.limit || scanned >= cursor.limit * 4) {
          exhausted = false;
          break;
        }
        after = item.key;
        scanned++;
        if (primary.has(entry.turnId)) continue;
        if (entry.kind === 'turn') turns.push(entry.reference);
      }
      if (!exhausted) nextCursor = encodeGoalHistoryCursor({ ...cursor, primaryOffset, after });
    }
  }
  return {
    turns,
    currentCursor,
    nextCursor,
    snapshotDigest: cursor.snapshotDigest,
    historyComplete: snapshot.historyComplete,
    historyIssue: issue,
  };
}
