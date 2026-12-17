import {
  boundedPath,
  canonical,
  readBounded,
  readJson,
  sha256,
  sourceRoots,
  withLock,
  makePrivateDir,
  writeNew,
} from './files.js';
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { openWorkspace } from './workspace.js';
import { readCheckpoint, taskPath, taskSummary, taskBinding } from './task.js';
import { parseTask, validateTask, taskRecoveryInputSchema, type TaskContract } from './schema.js';
import type { z } from 'zod';

import {
  assertTaskRevisionSettled,
  syncTaskRevisionDirectory,
} from './task-revision-transaction.js';

type Input = z.infer<typeof taskRecoveryInputSchema>;

async function currentTask(root: string, id: string) {
  try {
    const task = parseTask(
      await readJson(await boundedPath(root, `${taskPath(id)}/contract.json`)),
    );
    if (task.id !== id) throw new Error('Task ID does not match its directory');
    return task;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function historySnapshot(root: string, id: string) {
  const summary = await taskSummary(root, id);
  if (!summary.recovery || summary.title !== null)
    throw new Error(
      'No matching missing requirement was found; read the current requirement again',
    );
  const checkpoint = await readCheckpoint(root, id);
  const history = summary.recovery;
  return {
    history,
    checkpointSequence: checkpoint.sequence,
    historyDigest: sha256(canonical({ history, checkpointSequence: checkpoint.sequence })),
  };
}

export async function reviewTaskRecovery(root: string, id: string) {
  taskPath(id);
  let current;
  try {
    current = await currentTask(root, id);
  } catch {
    return {
      taskId: id,
      state: 'invalid' as const,
      issue: 'The current requirement is unreadable. It will not be replaced from history.',
      summaries: [],
    };
  }
  if (current)
    return {
      taskId: id,
      state: 'present' as const,
      current: { title: current.title },
      summaries: [],
    };
  let snapshot;
  try {
    snapshot = await historySnapshot(root, id);
  } catch {
    return {
      taskId: id,
      state: 'unverified' as const,
      issue: 'No matching saved requirement history was established.',
      summaries: [],
    };
  }
  const summaries: { kind: string; path: string; text: string }[] = [];
  for (const record of snapshot.history.records) {
    try {
      const bytes = await readBounded(await boundedPath(root, record.path), 256 * 1024);
      if (sha256(bytes) !== record.sha256) throw new Error('History changed during inspection');
      const data = JSON.parse(bytes.toString('utf8'));
      const text =
        record.kind === 'observation'
          ? data.observation.summary
          : record.kind === 'investigation'
            ? data.proposal.summary
            : data.createdAt;
      if (typeof text === 'string')
        summaries.push({ kind: record.kind, path: record.path, text: text.slice(0, 4096) });
    } catch {
      // A changing sample must invalidate the whole preparation, not publish an
      // apparently safe action alongside unbound historical content.
      return {
        taskId: id,
        state: 'unverified' as const,
        issue: 'Saved history changed or became unavailable. Read it again.',
        summaries: [],
      };
    }
  }
  let workspace: {
    state: 'ready' | 'unavailable';
    configDigest?: string;
    sources?: { id: string; path: string }[];
    issue?: string;
  };
  try {
    const p = await openWorkspace(root);
    await sourceRoots(p.root, p.config);
    workspace = {
      state: 'ready',
      configDigest: sha256(canonical(p.config)),
      sources: p.config.sources.map(({ id, path }) => ({ id, path })),
    };
  } catch {
    workspace = {
      state: 'unavailable',
      issue: 'Connect or repair the current project configuration before saving this requirement.',
    };
  }
  if (await currentTask(root, id))
    return {
      taskId: id,
      state: 'present' as const,
      issue: 'The current requirement appeared during inspection. Read it again.',
      summaries: [],
    };
  const after = await historySnapshot(root, id);
  if (after.historyDigest !== snapshot.historyDigest)
    throw new Error('Saved history changed during inspection; read again');
  return {
    taskId: id,
    state:
      snapshot.history.state === 'missing-contract'
        ? ('missing' as const)
        : ('unverified' as const),
    ...snapshot,
    workspace,
    summaries,
  };
}

function recoveredTask(id: string, input: Input, recovery: NonNullable<TaskContract['recovery']>) {
  const title = Array.from(
    (input.text.trim().split(/[\r\n\u2028\u2029]/, 1)[0] ?? '').replace(/\s+/g, ' '),
  )
    .slice(0, 80)
    .join('');
  return parseTask({
    version: 1,
    id,
    title,
    outcome: input.text,
    intake: { text: input.text, state: 'needs-review' },
    mode: 'design',
    sources: input.sources,
    recovery,
    scope: [
      input.locale === 'zh-CN'
        ? '梳理原始需求，提出可审阅的改动范围、待澄清问题与验收草案。'
        : 'Clarify the original request and propose scope, open questions and acceptance criteria for review.',
    ],
  });
}

/** Re-establish intent only. Historical authority, outcomes, source paths and
 * decisions are never copied into a new contract. Publication is create-only. */
export class TaskRecoveryNotRecorded extends Error {
  constructor(
    message: string,
    public readonly taskId: string,
    public readonly input: Input,
  ) {
    super(message);
  }
}

export async function saveTaskRecovery(root: string, id: string, value: unknown) {
  const input = taskRecoveryInputSchema.parse(value);
  taskPath(id);
  return withLock(root, () => saveRecovery(root, id, input));
}

async function saveRecovery(root: string, id: string, input: Input) {
  taskPath(id);
  const requestDigest = sha256(canonical({ taskId: id, input }));
  const archivePath = `.clinx/task-recoveries/${id}/${input.submission}`;
  let attempted = false;
  try {
    await lstat(await boundedPath(root, archivePath));
    attempted = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const existing = await currentTask(root, id);
  if (existing) {
    if (
      existing.recovery?.submission !== input.submission ||
      existing.recovery.requestDigest !== requestDigest
    )
      throw new Error('A current requirement already exists; open it instead of replacing it');
    if (canonical(existing) !== canonical(recoveredTask(id, input, existing.recovery)))
      throw new Error(
        'This recovery was recorded, but the requirement has since changed; open its current version',
      );
    const original = await readJson(await boundedPath(root, `${archivePath}/request.json`));
    if (
      canonical(original) !==
      canonical({ version: 1, taskId: id, input, recovery: existing.recovery })
    )
      throw new Error(
        'The original recovery submission is unavailable or changed; no save will be replayed',
      );
    return { task: id, id, path: `${taskPath(id)}/contract.json`, alreadyRecorded: true };
  }
  await assertTaskRevisionSettled(root, id);
  if (attempted)
    throw new Error('This recovery submission has an unconfirmed outcome; it will not be replayed');
  const snapshot = await historySnapshot(root, id);
  if (snapshot.history.state !== 'missing-contract' || !snapshot.history.records.length)
    throw new Error(
      'Matching historical identity is required before re-establishing this requirement',
    );
  if (snapshot.historyDigest !== input.expectedHistoryDigest)
    throw new TaskRecoveryNotRecorded(
      'Saved history changed since inspection; read it again and keep your draft',
      id,
      input,
    );
  const recovery = {
    submission: input.submission,
    requestDigest,
    historyDigest: snapshot.historyDigest,
    previousCheckpointSequence: snapshot.checkpointSequence,
    records: snapshot.history.records,
  };
  const workspace = await openWorkspace(root);
  if (sha256(canonical(workspace.config)) !== input.expectedConfigDigest)
    throw new TaskRecoveryNotRecorded(
      'Workspace configuration changed since inspection; read it again and keep your draft',
      id,
      input,
    );
  await sourceRoots(workspace.root, workspace.config);
  const task = validateTask(recoveredTask(id, input, recovery), workspace.config);
  await taskBinding(workspace, task);
  if (await currentTask(root, id)) throw new Error('The requirement changed during recovery');
  const after = await historySnapshot(root, id);
  if (
    after.historyDigest !== input.expectedHistoryDigest ||
    sha256(canonical((await openWorkspace(root)).config)) !== input.expectedConfigDigest
  )
    throw new TaskRecoveryNotRecorded(
      'Saved history or configuration changed during recovery; read again',
      id,
      input,
    );
  // Record intent before publication. Even a partial directory prevents a retry
  // from rebuilding a missing contract after an interrupted or deleted result.
  const archive = await makePrivateDir(root, archivePath);
  await writeNew(
    join(archive, 'request.json'),
    JSON.stringify({ version: 1, taskId: id, input, recovery }, null, 2) + '\n',
  );
  await syncTaskRevisionDirectory(archive);
  await syncTaskRevisionDirectory(await boundedPath(root, '.clinx/task-recoveries/' + id));
  await syncTaskRevisionDirectory(await boundedPath(root, '.clinx/task-recoveries'));
  await syncTaskRevisionDirectory(await boundedPath(root, '.clinx'));
  await syncTaskRevisionDirectory(await boundedPath(root, '.'));
  const directory = await makePrivateDir(root, taskPath(id));
  await writeNew(join(directory, 'contract.json'), JSON.stringify(task, null, 2) + '\n');
  await syncTaskRevisionDirectory(directory);
  await syncTaskRevisionDirectory(await boundedPath(root, 'clinx/tasks'));
  await syncTaskRevisionDirectory(await boundedPath(root, 'clinx'));
  await syncTaskRevisionDirectory(await boundedPath(root, '.'));
  return { task: id, id, path: `${taskPath(id)}/contract.json` };
}
