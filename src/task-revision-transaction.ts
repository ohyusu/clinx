import { lstat, open, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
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
import { parseTask, taskRevisionIdSchema } from './schema.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const intentSchema = z.strictObject({
  version: z.literal(1),
  taskId: id,
  revision: taskRevisionIdSchema,
  before: digest,
  after: digest,
  history: digest,
  temporary: z.string().regex(/^\.contract-[a-f0-9-]{36}\.tmp$/),
  createdAt: z.string().datetime(),
});
type Intent = z.infer<typeof intentSchema>;
const observationSchema = z.strictObject({
  contract: digest.nullable(),
  archive: digest.nullable(),
  stagedContract: digest.nullable(),
  stagedHistory: digest.nullable(),
  state: z.enum([
    'replacement-observed',
    'original-observed',
    'unchanged',
    'changed',
    'missing',
    'inconsistent',
  ]),
});
type Observation = z.infer<typeof observationSchema>;
const receiptSchema = z.strictObject({
  version: z.literal(1),
  intent: intentSchema,
  intentDigest: digest,
  observation: observationSchema,
  recordedAt: z.string().datetime(),
});
const location = (task: string) => '.clinx/task-revisions/' + id.parse(task);
const taskDirectory = (task: string) => 'clinx/tasks/' + id.parse(task);
const active = (task: string) => location(task) + '/active.json';
const receiptPath = (task: string, revision: string) =>
  location(task) + '/' + taskRevisionIdSchema.parse(revision) + '.json';
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const invalid = () =>
  new Error(
    'Task revision transaction records are unavailable or inconsistent. Preserve the originals and inspect the task locally.',
  );

async function optional(root: string, relative: string, metadata = false) {
  try {
    const file = await boundedPath(root, relative);
    if (metadata) {
      const info = await lstat(file);
      if (!info.isFile() || info.mode & 0o077 || (process.getuid && info.uid !== process.getuid()))
        throw invalid();
    }
    return await readBounded(file, metadata ? 16384 : undefined);
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
function decode<T>(schema: z.ZodType<T>, bytes: Buffer): T {
  try {
    const value = bytes.toString('utf8');
    if (!Buffer.from(value, 'utf8').equals(bytes)) throw invalid();
    return schema.parse(JSON.parse(value));
  } catch {
    throw invalid();
  }
}
export async function syncTaskRevisionDirectory(path: string) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function readIntent(root: string, task: string) {
  const bytes = await optional(root, active(task), true);
  if (!bytes) return null;
  const intent = decode(intentSchema, bytes);
  if (intent.taskId !== task) throw invalid();
  return { intent, bytes, intentDigest: sha256(bytes) };
}
function classify(
  intent: Intent,
  contract: string | null,
  archive: string | null,
  stagedContract: string | null,
  stagedHistory: string | null,
): Observation {
  const state =
    archive !== null && archive !== intent.history
      ? 'inconsistent'
      : contract === null
        ? 'missing'
        : contract === intent.before && contract === intent.after
          ? 'unchanged'
          : contract === intent.after
            ? archive === intent.history
              ? 'replacement-observed'
              : 'inconsistent'
            : contract === intent.before
              ? 'original-observed'
              : 'changed';
  return { contract, archive, stagedContract, stagedHistory, state };
}
async function readReceipt(root: string, task: string, revision: string) {
  const raw = await optional(root, receiptPath(task, revision), true);
  if (!raw) return null;
  const value = decode(receiptSchema, raw);
  if (
    value.intent.taskId !== task ||
    value.intent.revision !== revision ||
    value.intentDigest !== sha256(canonical(value.intent) + '\n') ||
    canonical(value.observation) !==
      canonical(
        classify(
          value.intent,
          value.observation.contract,
          value.observation.archive,
          value.observation.stagedContract,
          value.observation.stagedHistory,
        ),
      ) ||
    value.observation.state === 'inconsistent'
  )
    throw invalid();
  return { value, digest: sha256(raw) };
}
async function observe(root: string, intent: Intent): Promise<Observation> {
  const folder = taskDirectory(intent.taskId);
  const contract = await optional(root, folder + '/contract.json');
  if (contract) {
    try {
      if (parseTask(JSON.parse(contract.toString('utf8'))).id !== intent.taskId) throw invalid();
    } catch {
      throw invalid();
    }
  }
  const archive = await optional(root, folder + '/revisions/' + intent.revision + '.json');
  const stagedContract = await optional(root, folder + '/' + intent.temporary);
  const stagedHistory = await optional(root, folder + '/revisions/.' + intent.revision + '.tmp');
  return classify(
    intent,
    contract ? sha256(contract) : null,
    archive ? sha256(archive) : null,
    stagedContract ? sha256(stagedContract) : null,
    stagedHistory ? sha256(stagedHistory) : null,
  );
}

/** Participating writers use the portable contract as the only current Work
 * authority. The metadata is an intent fence, never a second contract store. */
export async function assertTaskRevisionSettled(root: string, task: string) {
  if (await readIntent(root, task))
    throw new Error(
      'A task revision transaction is unresolved. Run clinx task revision-recover ' +
        task +
        ' --json before changing this agreement.',
    );
}

/** Under the workspace lock, after staging and validation but before the first
 * history publication. The immutable intent is durable before replacing Work. */
export async function beginTaskRevision(
  root: string,
  task: string,
  revision: string,
  temporary: string,
  before: Buffer,
  replacement: string,
  history: string,
) {
  await assertTaskRevisionSettled(root, task);
  const intent = intentSchema.parse({
    version: 1,
    taskId: task,
    revision,
    before: sha256(before),
    after: sha256(replacement),
    history: sha256(history),
    temporary: basename(temporary),
    createdAt: new Date().toISOString(),
  });
  const directory = await makePrivateDir(root, location(task));
  for (const relative of ['.clinx/task-revisions', location(task)]) {
    const info = await lstat(await boundedPath(root, relative));
    if (
      !info.isDirectory() ||
      info.mode & 0o077 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw invalid();
  }
  if (await readReceipt(root, task, revision)) throw invalid();
  const raw = canonical(intent) + '\n';
  await writeNew(await boundedPath(root, active(task), true), raw);
  // Persist the new directory entries as well as the intent file.
  for (const dir of [
    directory,
    dirname(directory),
    dirname(dirname(directory)),
    await boundedPath(root, '.'),
  ])
    await syncTaskRevisionDirectory(dir);
  return intent;
}

async function snapshot(root: string, task: string) {
  const selected = await readIntent(root, task);
  if (!selected) return null;
  const { intent, bytes, intentDigest } = selected;
  const observation = await observe(root, intent);
  const receipt = await readReceipt(root, task, intent.revision);
  if (receipt && receipt.value.intentDigest !== intentDigest) throw invalid();
  if (!(await optional(root, active(task), true))?.equals(bytes)) throw invalid();
  if (canonical(observation) !== canonical(await observe(root, intent)))
    throw new Error('Task revision changed during inspection. Read again.');
  const summary = {
    taskId: task,
    revision: intent.revision,
    intentDigest,
    observation,
    receipt: receipt?.digest ?? null,
    stagedFiles: {
      contract: taskDirectory(task) + '/' + intent.temporary,
      history: taskDirectory(task) + '/revisions/.' + intent.revision + '.tmp',
    },
  };
  return {
    ...summary,
    intent,
    receiptRecord: receipt?.value ?? null,
    reviewDigest: sha256(canonical(summary)),
    canResolve: observation.state !== 'inconsistent',
  };
}
export async function previewTaskRevisionRecovery(root: string, task: string) {
  const current = await snapshot(root, task);
  if (!current) return { taskId: task, state: 'none' as const, canResolve: false };
  const { intent: _intent, receiptRecord: _receipt, ...view } = current;
  return { state: 'pending' as const, ...view };
}

/** Commit observation is historical only. It cannot restore the contract,
 * reconstruct authorization, or establish that commands ran. */
export async function inspectTaskRevisionReceipt(root: string, task: string, revision: string) {
  const receipt = await readReceipt(root, task, revision);
  return receipt
    ? { state: 'recorded' as const, receipt: receipt.value, receiptDigest: receipt.digest }
    : { state: 'absent' as const, taskId: task, revision };
}

async function settle(root: string, current: NonNullable<Awaited<ReturnType<typeof snapshot>>>) {
  if (!current.canResolve) throw invalid();
  const { taskId, revision, intent, intentDigest, observation, reviewDigest } = current;
  // This function is called under the existing participating-writer lock.
  // Recheck the exact original and observation before publishing a receipt.
  if ((await snapshot(root, taskId))?.reviewDigest !== reviewDigest)
    throw new Error('Task revision recovery basis changed. Read again.');
  const dir = await boundedPath(root, location(taskId));
  if (!current.receiptRecord) {
    // Ensure the actual contract and history directory entries have reached
    // the filesystem before recording a terminal local observation.
    // Persist directory entries including removals. A missing task directory
    // is a valid observation, not permission to recreate its files.
    for (const relative of [
      taskDirectory(taskId) + '/revisions',
      taskDirectory(taskId),
      'clinx/tasks',
      'clinx',
      '.',
    ]) {
      try {
        await syncTaskRevisionDirectory(await boundedPath(root, relative));
      } catch (error) {
        if (!absent(error)) throw error;
      }
    }
    if ((await snapshot(root, taskId))?.reviewDigest !== reviewDigest)
      throw new Error('Task revision recovery basis changed. Read again.');
    const receipt = receiptSchema.parse({
      version: 1,
      intent,
      intentDigest,
      observation,
      recordedAt: new Date().toISOString(),
    });
    await writeNew(
      await boundedPath(root, receiptPath(taskId, revision), true),
      canonical(receipt) + '\n',
    );
  }
  await syncTaskRevisionDirectory(dir);
  const selected = await readIntent(root, taskId);
  const retained = await readReceipt(root, taskId, revision);
  if (selected?.intentDigest !== intentDigest || retained?.value.intentDigest !== intentDigest)
    throw invalid();
  if (canonical(await observe(root, intent)) !== canonical(observation))
    throw new Error('Task revision changed during closure; the original intent remains retained.');
  // Only remove this exact intent after its immutable receipt is durable.
  await unlink(await boundedPath(root, active(taskId)));
  await syncTaskRevisionDirectory(dir);
  return inspectTaskRevisionReceipt(root, taskId, revision);
}

/** Handled outcomes can be observed without replay. A genuine crash leaves
 * the durable fence for explicit recovery; contradictory originals stay fenced. */
export async function finishTaskRevision(root: string, intent: Intent) {
  const current = await snapshot(root, intent.taskId);
  if (!current || canonical(current.intent) !== canonical(intent)) throw invalid();
  if (!current.canResolve || ['changed', 'missing'].includes(current.observation.state))
    throw new Error(
      'Task revision outcome needs explicit inspection; the original intent was retained.',
    );
  return settle(root, current);
}
export async function applyTaskRevisionRecovery(
  root: string,
  task: string,
  expectedDigest: string,
) {
  digest.parse(expectedDigest);
  return withLock(root, async () => {
    const current = await snapshot(root, task);
    if (!current || current.reviewDigest !== expectedDigest)
      throw new Error('Task revision recovery basis changed. Read again.');
    // Explicitly close only the observed transaction. Never write a contract,
    // rerun a guard, or replay a native action, even when the old bytes remain.
    return settle(root, current);
  });
}
