import { opendir } from 'node:fs/promises';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { parseTask, taskRevisionIdSchema, type TaskContract } from './schema.js';
import { inspectTaskRevisionReceipt } from './task-revision-transaction.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const uuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const workId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const source = z.strictObject({
  kind: z.enum(['investigation', 'delivery']),
  operation: uuid,
  reportDigest: digest,
});
export const workDecisionTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('manual') }),
  z.strictObject({
    kind: z.enum(['investigation', 'delivery']),
    ownerId: uuid,
    authorityRef: digest,
    hostId: z.literal('codex'),
    sessionId: uuid,
    bindingDigest: digest,
    basisDigest: digest,
    expiresAt: z.string().datetime(),
  }),
]);
export type WorkDecisionTarget = z.infer<typeof workDecisionTargetSchema>;
const selectionSchema = z.strictObject({
  source,
  decisionId: digest,
  basisDigest: digest,
  target: workDecisionTargetSchema,
});
type Selection = z.infer<typeof selectionSchema>;
type Entry = TaskContract['decisions'][number];
export type WorkDecisionCommit = Selection & { entries: Entry[] };
const coreSchema = selectionSchema.extend({
  version: z.literal(1),
  workId,
  revision: taskRevisionIdSchema,
  beforeContractDigest: digest,
  afterContractDigest: digest,
  afterBytesDigest: digest,
  nextTaskDigest: digest,
  payloadDigest: digest,
});
const intentSchema = coreSchema.extend({ id: digest });
export type WorkDecisionIntent = z.infer<typeof intentSchema>;
const MAX_RECORDS = 128;
const MAX_BYTES = 1024 * 1024;
const MAX_HISTORY_BYTES = 16 * MAX_BYTES;
const issue = () =>
  new Error(
    'The original Work decision intent or its commit receipt is unavailable or inconsistent.',
  );
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
function prefix(task: string) {
  return 'clinx/tasks/' + workId.parse(task) + '/revisions/';
}

/** Stable identity of an explicit business answer, independent of the
 * current owner or whether an earlier HTTP response was delivered. */
export function workDecisionId(task: string, origin: z.infer<typeof source>, input: unknown) {
  return sha256(canonical({ workId: task, source: source.parse(origin), input }));
}

/** The current portable agreement is still the sole Work authority. This
 * intent is embedded in the revision history covered by its original
 * transaction receipt, not an independently writable decision database. */
export function createWorkDecisionIntent(
  task: string,
  revision: string,
  before: unknown,
  after: TaskContract,
  replacement: string,
  nextTaskDigest: string,
  configuredSources: string[],
  commit: WorkDecisionCommit,
) {
  const { entries, ...selected } = commit;
  const selection = selectionSchema.parse(selected);
  const previous = parseTask(before);
  if (
    !entries.length ||
    previous.id !== task ||
    after.id !== task ||
    canonical(after) !==
      canonical({
        ...previous,
        sources: previous.sources ?? configuredSources,
        decisions: [...previous.decisions, ...entries],
      })
  )
    throw new Error('A business decision revision may only append its exact reviewed answers.');
  if (
    selection.target.kind !== 'manual' &&
    (selection.target.kind !== selection.source.kind ||
      selection.target.basisDigest !== selection.basisDigest)
  )
    throw new Error('The decision target differs from its reviewed basis.');
  const core = coreSchema.parse({
    ...selection,
    version: 1,
    workId: task,
    revision,
    beforeContractDigest: sha256(canonical(before)),
    afterContractDigest: sha256(canonical(after)),
    afterBytesDigest: sha256(replacement),
    nextTaskDigest,
    payloadDigest: sha256(canonical(entries)),
  });
  return intentSchema.parse({ ...core, id: sha256(canonical(core)) });
}
function validateIntent(task: string, revision: string, value: unknown) {
  const { id, ...core } = intentSchema.parse(value);
  if (
    id !== sha256(canonical(core)) ||
    core.workId !== task ||
    core.revision !== revision ||
    (core.target.kind !== 'manual' &&
      (core.target.kind !== core.source.kind || core.target.basisDigest !== core.basisDigest))
  )
    throw issue();
  return { ...core, id };
}
async function archive(root: string, path: string) {
  const bytes = await readBounded(await boundedPath(root, path), MAX_BYTES);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw issue();
  const value = JSON.parse(text) as Record<string, unknown>;
  return { bytes, value };
}
async function committed(
  root: string,
  task: string,
  revision: string,
  original: Awaited<ReturnType<typeof archive>>,
) {
  const receipt = await inspectTaskRevisionReceipt(root, task, revision);
  if (!Object.hasOwn(original.value, 'decisionContinuation')) {
    // A historical archive with no intent is not a new intent. Nor may an
    // altered archive with a retained transaction receipt downgrade itself.
    if (receipt.state === 'recorded' && receipt.receipt.intent.history !== sha256(original.bytes))
      throw issue();
    return null;
  }
  const intent = validateIntent(task, revision, original.value.decisionContinuation);
  if (
    original.value.version !== 1 ||
    original.value.previousContractDigest !== intent.beforeContractDigest ||
    sha256(canonical(original.value.previous)) !== intent.beforeContractDigest ||
    original.value.nextDigest !== intent.nextTaskDigest ||
    receipt.state !== 'recorded' ||
    receipt.receipt.observation.state !== 'replacement-observed' ||
    receipt.receipt.intent.history !== sha256(original.bytes) ||
    receipt.receipt.intent.after !== intent.afterBytesDigest ||
    receipt.receipt.observation.archive !== receipt.receipt.intent.history ||
    receipt.receipt.observation.contract !== intent.afterBytesDigest
  )
    throw issue();
  const current = await archive(root, prefix(task) + revision + '.json');
  if (!current.bytes.equals(original.bytes)) throw issue();
  return { intent, reference: { id: intent.id, revision, digest: sha256(original.bytes) } };
}
export type CommittedWorkDecision = NonNullable<Awaited<ReturnType<typeof committed>>>;
export async function readWorkDecisionIntent(root: string, task: string, revision: string) {
  taskRevisionIdSchema.parse(revision);
  try {
    const original = await archive(root, prefix(task) + revision + '.json');
    return await committed(root, task, revision, original);
  } catch {
    throw issue();
  }
}
/** Read the exact original only. Do not choose the newest decision or
 * reconstruct an outbox for an older revision that never had one. */
export async function findWorkDecisionIntent(
  root: string,
  task: string,
  selection: { source: z.infer<typeof source>; decisionId?: string; payloadDigest?: string },
) {
  const matches: CommittedWorkDecision[] = [];
  let count = 0,
    total = 0;
  const folder = prefix(task).slice(0, -1);
  let entries;
  try {
    entries = await opendir(await boundedPath(root, folder));
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
  for await (const entry of entries) {
    if (++count > MAX_RECORDS) throw issue();
    if (!entry.name.endsWith('.json')) continue;
    const revision = entry.name.slice(0, -5);
    if (!taskRevisionIdSchema.safeParse(revision).success) continue;
    if (!entry.isFile()) throw issue();
    const original = await archive(root, folder + '/' + entry.name);
    total += original.bytes.length;
    if (total > MAX_HISTORY_BYTES) throw issue();
    if (!Object.hasOwn(original.value, 'decisionContinuation')) continue;
    const candidate = validateIntent(task, revision, original.value.decisionContinuation);
    if (
      canonical(candidate.source) !== canonical(selection.source) ||
      (selection.decisionId !== undefined && candidate.decisionId !== selection.decisionId) ||
      (selection.payloadDigest !== undefined && candidate.payloadDigest !== selection.payloadDigest)
    )
      continue;
    const result = await committed(root, task, revision, original);
    if (result) matches.push(result);
  }
  if (matches.length > 1) throw issue();
  return matches[0] ?? null;
}
