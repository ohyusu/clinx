import { link, lstat, opendir, realpath, rename, unlink } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { evidenceIndex, validateEvidenceRecord } from './evidence-store.js';
import { feedbackIndex, validateFeedbackEvent } from './feedback-store.js';
import { continuationFocus } from './task-focus.js';
import { inspectMaterials } from './materials.js';
import { resolveContextPolicy } from './context-policy.js';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  readJson,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import {
  openWorkspace,
  fingerprintSources,
  resolveFileRef,
  definitionDigest,
  taskSources,
  type Workspace,
} from './workspace.js';
import {
  checkpointInputSchema,
  checkpointSchema,
  reviewProgressSaveSchema,
  type ReviewProgressSave,
  taskQueueStateSchema,
  type TaskQueueState,
  type TaskSummary,
  type TaskHistoryRecovery,
  evidenceSchema,
  hostTurnRequestSchema,
  investigationInputRecordSchema,
  deliveryAnyRequestSchema,
  requirementInquiryRequestSchema,
  feedbackRepairRequestSchema,
  focusSchema,
  parseTask,
  validateTask,
  workItemAdoptionRevisionSchema,
  workItemProposalAdoptionSchema,
  type WorkItemProposalAdoption,
  requirementAdoptionRevisionSchema,
  teamAcceptanceItems,
  teamScopeAdoptionSchema,
  teamScopeAdoptionRevisionSchema,
  type TeamScopeAdoption,
  deliveryAuthorizationRevisionSchema,
  deliveryAuthorizationSchema,
  type DeliveryAuthorization,
  reviewPlanSavePayloadSchema,
  reviewPlanSaveRevisionSchema,
  type ReviewPlanSavePayload,
  requirementProposalAdoptionSchema,
  taskRevisionIdSchema,
  type RequirementProposalAdoption,
  type TaskContract,
} from './schema.js';
import {
  assertTaskRevisionSettled,
  beginTaskRevision,
  finishTaskRevision,
  previewTaskRevisionRecovery,
  syncTaskRevisionDirectory,
} from './task-revision-transaction.js';
import { createWorkDecisionIntent, type WorkDecisionCommit } from './work-decision-intent.js';
export function taskPath(id: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id)) throw new Error('Invalid task ID');
  return `clinx/tasks/${id}`;
}
export async function taskBinding(p: Workspace, task: TaskContract) {
  const policy = await resolveContextPolicy(p, task);
  if (policy.enabled) {
    const references = [];
    for (const [origin, refs] of [
      ['task', policy.taskContext],
      ['workspace', policy.workspaceContext],
    ] as const)
      for (const ref of refs) {
        const file = await resolveFileRef(p, ref);
        references.push({ origin, ...ref, digest: sha256(await readBounded(file)) });
      }
    const materials = await inspectMaterials(p, task, { policy });
    return sha256(
      canonical({
        version: 2,
        task,
        contextPolicy: policy.digest,
        references,
        materials: materials.digest,
      }),
    );
  }
  const references = [];
  for (const ref of task.context) {
    const file = await resolveFileRef(p, ref);
    references.push({ ...ref, digest: sha256(await readBounded(file)) });
  }
  return sha256(canonical({ task, references }));
}
export async function readTaskDefinition(p: Workspace, id: string) {
  const task = parseTask(
    await readJson(await boundedPath(p.root, `${taskPath(id)}/contract.json`)),
  );
  if (task.id !== id) throw new Error('Task ID does not match its directory');
  return task;
}
export async function readTask(p: Workspace, id: string) {
  const task = validateTask(await readTaskDefinition(p, id), p.config);
  return { task, taskDigest: await taskBinding(p, task) };
}
type RecordIssue = { path: string; error: string };
export async function readCheckpoint(root: string, id: string) {
  const location = `${taskPath(id)}/checkpoints`;
  let recoveryBoundary = 0;
  const recoveryFields: { recoveryBoundary?: number } = {};
  try {
    const task = parseTask(
      await readJson(await boundedPath(root, `${taskPath(id)}/contract.json`)),
    );
    if (task.id !== id) throw new Error('Task ID does not match its directory');
    recoveryBoundary = task.recovery?.previousCheckpointSequence ?? 0;
    if (task.recovery) recoveryFields.recoveryBoundary = recoveryBoundary;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const empty = {
    checkpoint: null,
    sequence: recoveryBoundary,
    ...recoveryFields,
    issues: [] as RecordIssue[],
  };
  let name: string | undefined;
  try {
    const directory = await opendir(await boundedPath(root, location));
    for await (const entry of directory)
      if (/^\d{8}\.json$/.test(entry.name) && (name === undefined || entry.name > name))
        name = entry.name;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty;
    throw error;
  }
  if (!name) return empty;
  const path = `${location}/${name}`;
  const sequence = Number(name.slice(0, 8));
  if (sequence <= recoveryBoundary) return empty;
  try {
    const checkpoint = checkpointSchema.parse(await readJson(await boundedPath(root, path)));
    if (checkpoint.taskId !== id || checkpoint.sequence !== sequence)
      throw new Error('Checkpoint identity mismatch');
    return { checkpoint, sequence, ...recoveryFields, issues: [] as RecordIssue[] };
  } catch (error) {
    // Preserve the damaged record and its sequence. Never silently fall back to an
    // older note or overwrite it when an explicit, newly reviewed handoff is saved.
    return {
      checkpoint: null,
      sequence,
      ...recoveryFields,
      issues: [{ path, error: String(error) }],
    };
  }
}
export async function context(p: Workspace, id: string, focus?: string) {
  p = await openWorkspace(p.root);
  const task = await readTaskDefinition(p, id);
  const { checkpoint, issues } = await readCheckpoint(p.root, id);
  const changes = issues.map((issue) => `Checkpoint unavailable: ${issue.path}: ${issue.error}`);
  let taskDigest: string | null = null;
  try {
    validateTask(task, p.config);
    taskDigest = await taskBinding(p, task);
  } catch (error) {
    changes.push(`Cannot establish task context inputs: ${String(error)}`);
  }
  let current: Awaited<ReturnType<typeof fingerprintSources>> | null = null;
  try {
    validateTask(task, p.config);
    current = await fingerprintSources(p, task);
  } catch (error) {
    changes.push(`Cannot establish current source inputs: ${String(error)}`);
  }
  if (checkpoint) {
    if (checkpoint.definitionDigest !== definitionDigest(p, task))
      changes.push('Task source or check definitions changed');
    if (checkpoint.taskDigest !== taskDigest) changes.push('Contract or referenced design changed');
    if (
      current &&
      canonical(checkpoint.sources) !== canonical(current.map(({ id, digest }) => ({ id, digest })))
    )
      changes.push('Declared source inputs changed');
  }
  const selectedFocus = focusSchema.parse(
    focus ?? continuationFocus(task.mode, checkpoint?.note.focus),
  );
  const sourceIds = new Set(taskSources(p, task).map((source) => source.id));
  const index = [];
  let contextReferences = p.config.context;
  try {
    contextReferences = (await resolveContextPolicy(p, task)).workspaceContext;
  } catch (error) {
    contextReferences = [];
    changes.push(`Cannot establish governed context references: ${String(error)}`);
  }
  for (const item of contextReferences.filter(
    (c) =>
      (!c.source || sourceIds.has(c.source)) &&
      (c.when.includes('always') || c.when.includes(selectedFocus)),
  )) {
    try {
      const file = await resolveFileRef(p, item);
      index.push({ ...item, available: true, sha256: sha256(await readBounded(file)) });
    } catch (error) {
      index.push({ ...item, available: false, error: String(error) });
    }
  }
  return {
    task,
    taskDigest,
    focus: selectedFocus,
    checkpoint,
    continuity: changes.length
      ? 'reconcile-required'
      : checkpoint
        ? 'inputs-match'
        : 'no-checkpoint',
    changes,
    index,
    evidence: await evidenceIndex(p.root, id),
    feedback: await feedbackIndex(p.root, id),
    instruction:
      'Read the selected references and current code before acting. Checkpoint text is a handoff note, not proof, authority, or a command to replay. Inputs matching does not validate remote state.',
  };
}
export type PageOptions = { limit?: number; after?: string };
const PAGE_BYTES = 256 * 1024;

function pageCursor(name: string) {
  return /^[a-zA-Z0-9._-]+$/.test(name) ? name : `~${Buffer.from(name).toString('base64url')}`;
}

export function validatePageOptions(options: PageOptions) {
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new Error('Page limit must be 1..200');
  let after = options.after;
  if (after?.startsWith('~')) {
    const encoded = after.slice(1);
    after = Buffer.from(encoded, 'base64url').toString('utf8');
    if (!encoded || Buffer.from(after).toString('base64url') !== encoded || after.includes('/'))
      throw new Error('Invalid page cursor; copy the returned nextAfter value');
  } else if (after !== undefined && (!after.trim() || /[/\\\u0000-\u001f]/.test(after)))
    throw new Error('Invalid page cursor; copy the returned nextAfter value');
  return { limit, after };
}

// Keep only a page of names in memory, even in long-lived workspaces. Cursors are
// exclusive lexical names, not offsets; concurrent edits are not a snapshot.
async function recordPage(
  root: string,
  path: string,
  options: PageOptions,
  accept: (entry: Dirent) => boolean,
) {
  const { limit, after } = validatePageOptions(options);
  const names: string[] = [];
  try {
    const directory = await opendir(await boundedPath(root, path));
    for await (const entry of directory) {
      if (!accept(entry) || (after !== undefined && entry.name <= after)) continue;
      names.push(entry.name);
      names.sort();
      if (names.length > limit + 1) names.pop();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return { names: names.slice(0, limit), more: names.length > limit };
}

const historyRoots = [
  ['observation', '.clinx/evidence'],
  ['native-work', '.clinx/browser-host-operations'],
  ['investigation', '.clinx/investigations'],
  ['feedback', '.clinx/feedback'],
  ['delivery', '.clinx/delivery-delegations'],
  ['inquiry', '.clinx/requirement-inquiries'],
  ['repair', '.clinx/feedback-repairs'],
] as const;
const historyBudget = () => ({ bytes: 4 * 1024 * 1024, records: 256 });
type HistoryBudget = ReturnType<typeof historyBudget>;

// Only known task-grouped archives contribute candidate IDs. The directory name
// is never enough to identify a saved task: readTaskSummary checks a typed record.
async function taskRecordPage(root: string, options: PageOptions) {
  const { limit } = validatePageOptions(options);
  const current = await recordPage(
    root,
    'clinx/tasks',
    { ...options, limit: limit + (limit < 200 ? 1 : 0) },
    (entry) => entry.isDirectory() || entry.isSymbolicLink(),
  );
  const names = new Set(current.names);
  const currentNames = new Set(current.names);
  const issues: RecordIssue[] = [];
  let more = current.more;
  for (const [, path] of historyRoots) {
    try {
      const page = await recordPage(
        root,
        path,
        { ...options, limit: limit + (limit < 200 ? 1 : 0) },
        (entry) =>
          (entry.isDirectory() || entry.isSymbolicLink()) &&
          /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(entry.name),
      );
      for (const name of page.names) names.add(name);
      more ||= page.more;
    } catch {
      issues.push({ path, error: 'Saved history directory could not be inspected safely.' });
    }
  }
  const sorted = [...names].sort();
  return {
    names: sorted.slice(0, limit),
    currentNames,
    more: more || sorted.length > limit,
    issues,
  };
}

async function inspectTaskHistory(root: string, id: string, budget: HistoryBudget) {
  const result: TaskHistoryRecovery = {
    state: 'unverified-history',
    records: [],
    issues: [],
    truncated: false,
  };
  for (const [kind, base] of historyRoots) {
    const directory = `${base}/${id}${kind === 'investigation' ? '/inputs' : ''}`;
    let page;
    try {
      page = await recordPage(root, directory, { limit: 16 }, (entry) =>
        kind === 'investigation'
          ? entry.name.endsWith('.json')
          : entry.isDirectory() || entry.isSymbolicLink(),
      );
    } catch {
      result.issues.push({
        path: directory,
        error: 'Saved history directory could not be inspected safely.',
      });
      continue;
    }
    result.truncated ||= page.more;
    for (const name of page.names) {
      if (budget.records === 0 || budget.bytes === 0) {
        result.truncated = true;
        break;
      }
      const recordId = kind === 'investigation' ? name.slice(0, -5) : name;
      const path = `${directory}/${name}${kind === 'investigation' ? '' : kind === 'observation' ? '/record.json' : kind === 'feedback' ? '/00000001.json' : '/request.json'}`;
      budget.records--;
      try {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(recordId))
          throw new Error('Invalid record identity');
        const bytes = await readBounded(
          await boundedPath(root, path),
          Math.min(256 * 1024, budget.bytes),
        );
        budget.bytes -= bytes.length;
        const value: unknown = JSON.parse(bytes.toString('utf8'));
        if (kind === 'observation')
          validateEvidenceRecord(evidenceSchema.parse(value), id, recordId);
        else if (kind === 'feedback') validateFeedbackEvent(value, id, recordId, 1);
        else if (kind === 'investigation') {
          const record = investigationInputRecordSchema.parse(value);
          if (
            record.taskId !== id ||
            record.id !== recordId ||
            record.request.id !== recordId ||
            record.proposal.taskId !== id ||
            record.requestDigest !== sha256(canonical(record.request)) ||
            record.proposalDigest !==
              sha256(canonical({ proposal: record.proposal, origin: record.origin }))
          )
            throw new Error('Investigation identity mismatch');
        } else {
          const record =
            kind === 'native-work'
              ? hostTurnRequestSchema.parse(value)
              : kind === 'delivery'
                ? deliveryAnyRequestSchema.parse(value)
                : kind === 'inquiry'
                  ? requirementInquiryRequestSchema.parse(value)
                  : feedbackRepairRequestSchema.parse(value);
          if (record.taskId !== id || record.input.id !== recordId)
            throw new Error('Request identity mismatch');
        }
        result.records.push({ kind, path, sha256: sha256(bytes) });
        // One exact metadata example identifies this archive kind; this is not
        // an inventory or a claim that the remaining records are intact.
        break;
      } catch {
        result.issues.push({
          path,
          error:
            'Saved record is unreadable, exceeds the inspection limit, or does not match its task identity.',
        });
      }
    }
  }
  if (result.records.length) result.state = 'missing-contract';
  return result;
}

export async function taskSummary(root: string, id: string): Promise<TaskSummary> {
  return (await readTaskSummary(root, id)).summary;
}

// Search the full note while returning bounded excerpts to list consumers. Never
// replace unreadable newest notes with an older, apparently healthy checkpoint.
async function readTaskSummary(
  root: string,
  id: string,
  budget: HistoryBudget = historyBudget(),
): Promise<{
  summary: TaskSummary;
  searchText: string;
}> {
  let missing = false;
  try {
    let input: unknown;
    try {
      input = await readJson(await boundedPath(root, `${taskPath(id)}/contract.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        missing = true;
        throw new Error(
          'No CLI contract is available. This may be a notes-only task or a missing record. Read the task documents; recover the expected contract if CLI records were intended. Do not create a placeholder contract to clear this diagnostic.',
        );
      }
      throw error;
    }
    const task = parseTask(input);
    if (task.id !== id) throw new Error('Task ID does not match its directory');
    const { checkpoint, issues } = await readCheckpoint(root, id);
    const note = checkpoint?.note;
    let shortened = false;
    const excerpt = (value: string) => {
      if (value.length <= 320) return value;
      shortened = true;
      const end = /[\uD800-\uDBFF]/.test(value[319]!) ? 319 : 320;
      return value.slice(0, end) + '…';
    };
    const preview = note
      ? {
          summary: excerpt(note.summary),
          next: excerpt(note.next),
          blockers: note.blockers.slice(0, 3).map(excerpt),
        }
      : null;
    const summary: TaskSummary = {
      id,
      title: task.title,
      mode: task.mode,
      checkpoint: checkpoint
        ? {
            sequence: checkpoint.sequence,
            createdAt: checkpoint.createdAt,
            focus: checkpoint.note.focus,
            state: checkpoint.note.state,
            ...preview!,
            shortened,
            blockersOmitted: Math.max(0, checkpoint.note.blockers.length - 3),
            ...(note?.responsibility === undefined ? {} : { responsibility: note.responsibility }),
          }
        : null,
      issues: issues.map((issue) => ({ ...issue, error: issue.error.slice(0, 2048) })),
    };
    const labels: Record<string, string> = {
      implementation: '实施',
      design: '设计',
      diagnosis: '诊断',
      review: '审阅',
      active: '进行中',
      blocked: '受阻',
      handoff: '待交接',
    };
    return {
      summary,
      searchText: [
        id,
        task.title,
        task.mode,
        labels[task.mode],
        note?.focus,
        note?.state,
        note ? labels[note.state] : '',
        note?.summary,
        note?.next,
        ...(note?.blockers ?? []),
        ...Object.values(note?.responsibility ?? {}),
      ]
        .filter(Boolean)
        .join('\n'),
    };
  } catch (error) {
    const recovery = missing ? await inspectTaskHistory(root, id, budget) : undefined;
    const foundHistory =
      recovery && (recovery.records.length || recovery.issues.length || recovery.truncated);
    return {
      searchText: foundHistory ? `${id} recovery needs attention 需要恢复 历史记录` : id,
      summary: {
        id,
        title: null,
        mode: null,
        checkpoint: null,
        issues: [
          {
            path: `clinx/tasks/${id}/contract.json`,
            error: foundHistory
              ? 'Current task contract is missing. Inspect saved history and establish a reviewed current version before starting new work. History does not restore authority.'
              : String(error).slice(0, 2048),
          },
        ],
        ...(foundHistory ? { recovery } : {}),
      },
    };
  }
}

/** Fix the task identities before reading an overview. New tasks cannot extend
 * this scan, and records are read in bounded pages without inspecting sources or
 * live execution. The identity list is a navigation snapshot, not an atomic
 * snapshot of every task's contents. */
export async function* taskSummaryPages(root: string) {
  root = await realpath(root);
  const names = new Set<string>();
  const currentNames = new Set<string>();
  const issues: RecordIssue[] = [];
  for (const path of ['clinx/tasks', ...historyRoots.map(([, path]) => path)]) {
    try {
      const directory = await opendir(await boundedPath(root, path));
      for await (const entry of directory) {
        if (!(entry.isDirectory() || entry.isSymbolicLink())) continue;
        if (path !== 'clinx/tasks' && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(entry.name))
          continue;
        names.add(entry.name);
        if (path === 'clinx/tasks') currentNames.add(entry.name);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        issues.push({ path, error: 'Saved task directory could not be inspected safely.' });
    }
  }
  const ordered = [...names].sort();
  for (let offset = 0; offset < Math.max(ordered.length, 1); offset += 200) {
    const tasks: TaskSummary[] = [];
    const budget = historyBudget();
    for (const id of ordered.slice(offset, offset + 200)) {
      const item = (await readTaskSummary(root, id, budget)).summary;
      if (!currentNames.has(id) && !item.recovery && item.title === null) continue;
      tasks.push(item);
    }
    yield { tasks, issues: offset === 0 ? issues : [] };
  }
}

export async function listTasks(root: string, options: PageOptions = {}) {
  root = await realpath(root);
  const page = await taskRecordPage(root, options);
  const tasks: TaskSummary[] = [];
  const budget = historyBudget();
  let bytes = 2;
  let consumed = options.after ?? null;
  for (const id of page.names) {
    const item = (await readTaskSummary(root, id, budget)).summary;
    // Empty archive directories do not establish a saved requirement.
    if (!page.currentNames.has(id) && !item.recovery && item.title === null) {
      consumed = pageCursor(id);
      continue;
    }
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (tasks.length && bytes + size > PAGE_BYTES)
      return { tasks, nextAfter: consumed, ...(page.issues.length ? { issues: page.issues } : {}) };
    tasks.push(item);
    consumed = pageCursor(id);
    bytes += size;
  }
  return {
    tasks,
    nextAfter: page.more ? consumed : null,
    ...(page.issues.length ? { issues: page.issues } : {}),
  };
}

// Search recorded summaries, not source contents or live execution state. A
// response consumes at most 200 names; callers can continue from the last
// consumed name even when none matched. Directory edits are not a snapshot.
export async function searchTasks(
  root: string,
  query: string,
  options: PageOptions & { state?: TaskQueueState } = {},
) {
  const state = options.state === undefined ? undefined : taskQueueStateSchema.parse(options.state);
  if (typeof query !== 'string' || query.length > 200 || /[\u0000-\u001f\u007f]/.test(query))
    throw new Error('Search text must be at most 200 characters without control characters');
  query = query.trim();
  if (!query && state === undefined) throw new Error('Enter search text');
  const { limit } = validatePageOptions(options);
  root = await realpath(root);
  const page = await taskRecordPage(root, { ...options, limit: 200 });
  const budget = historyBudget();
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const searchState = state === undefined ? {} : { state };
  const tasks: Awaited<ReturnType<typeof taskSummary>>[] = [];
  const issues: { id: string; error: string }[] = [];
  let scanned = 0,
    unreadable = 0,
    bytes = 2,
    consumed = options.after ?? null;
  for (const id of page.names) {
    const { summary: item, searchText } = await readTaskSummary(root, id, budget);
    if (!page.currentNames.has(id) && !item.recovery && item.title === null) {
      consumed = pageCursor(id);
      scanned++;
      continue;
    }
    const rowState = item.issues.length ? 'attention' : (item.checkpoint?.state ?? 'unknown');
    const text = normalize(searchText);
    const matches =
      (state === undefined || state === rowState) && terms.every((term) => text.includes(term));
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (matches && tasks.length && bytes + size > PAGE_BYTES)
      return {
        tasks,
        nextAfter: consumed,
        search: { query, ...searchState, scanned, unreadable, issues },
        ...(page.issues.length ? { issues: page.issues } : {}),
      };
    consumed = pageCursor(id);
    scanned++;
    if (item.issues.length) {
      unreadable++;
      if (issues.length < 10)
        issues.push({
          id,
          error: item.issues
            .map((issue) => issue.error)
            .join('\n')
            .slice(0, 2048),
        });
    }
    if (matches) {
      tasks.push(item);
      bytes += size;
    }
    if (tasks.length === limit) break;
  }
  return {
    tasks,
    nextAfter: scanned < page.names.length || page.more ? consumed : null,
    search: { query, ...searchState, scanned, unreadable, issues },
    ...(page.issues.length ? { issues: page.issues } : {}),
  };
}

export async function showTask(root: string, id: string, options: PageOptions = {}) {
  validatePageOptions(options);
  root = await realpath(root);
  const task = parseTask(await readJson(await boundedPath(root, `${taskPath(id)}/contract.json`)));
  if (task.id !== id) throw new Error('Task ID does not match its directory');
  const { checkpoint, issues } = await readCheckpoint(root, id);
  const revisions: unknown[] = [];
  let nextAfter: string | null = null;
  try {
    const directory = `${taskPath(id)}/revisions`;
    const page = await recordPage(root, directory, options, (e) => e.name.endsWith('.json'));
    let bytes = 0;
    let consumed = options.after ?? null;
    for (const name of page.names) {
      const path = `${directory}/${name}`;
      try {
        const saved = await readJson(await boundedPath(root, path));
        // Full adoption payloads have an exact locator. Returning them (and the
        // previous contract) inline would exhaust the bounded history page and
        // hide the very record needed to recover an adopted suggestion.
        const revision =
          saved && typeof saved === 'object' && 'version' in saved && saved.version === 2
            ? (() => {
                const record = workItemAdoptionRevisionSchema.parse(saved);
                if (
                  record.taskId !== id ||
                  `${record.revision}.json` !== name ||
                  record.workItemAdoption.digest !==
                    sha256(canonical(record.workItemAdoption.payload))
                )
                  throw new Error('Work-item adoption revision identity or digest mismatch');
                return {
                  version: record.version,
                  taskId: record.taskId,
                  revision: record.revision,
                  reason: record.reason,
                  previousContractDigest: record.previousContractDigest,
                  nextContractDigest: record.nextContractDigest,
                  nextDigest: record.nextDigest,
                  content: 'locator-only',
                  recordPath: path,
                  workItemAdoption: {
                    digest: record.workItemAdoption.digest,
                    proposalDigest: record.workItemAdoption.payload.proposalDigest,
                    previewDigest: record.workItemAdoption.payload.previewDigest,
                    workItems: record.workItemAdoption.payload.adoptedWorkItems.length,
                    questions: record.workItemAdoption.payload.proposal.questions.length,
                  },
                };
              })()
            : saved && typeof saved === 'object' && 'version' in saved && saved.version === 3
              ? (() => {
                  const record = requirementAdoptionRevisionSchema.parse(saved);
                  if (
                    record.taskId !== id ||
                    `${record.revision}.json` !== name ||
                    record.requirementAdoption.digest !==
                      sha256(canonical(record.requirementAdoption.payload))
                  )
                    throw new Error('Requirement adoption revision identity or digest mismatch');
                  return {
                    version: record.version,
                    taskId: record.taskId,
                    revision: record.revision,
                    reason: record.reason,
                    previousContractDigest: record.previousContractDigest,
                    nextContractDigest: record.nextContractDigest,
                    nextDigest: record.nextDigest,
                    content: 'locator-only',
                    recordPath: path,
                    requirementAdoption: {
                      digest: record.requirementAdoption.digest,
                      proposalDigest: record.requirementAdoption.payload.proposalDigest,
                      previewDigest: record.requirementAdoption.payload.previewDigest,
                      requestDigest: record.requirementAdoption.payload.requestDigest,
                      questions: record.requirementAdoption.payload.proposal.questions.length,
                    },
                  };
                })()
              : saved && typeof saved === 'object' && 'version' in saved && saved.version === 4
                ? (() => {
                    const record = deliveryAuthorizationRevisionSchema.parse(saved);
                    if (
                      record.taskId !== id ||
                      `${record.revision}.json` !== name ||
                      record.deliveryAuthorization.digest !==
                        sha256(canonical(record.deliveryAuthorization.payload))
                    )
                      throw new Error(
                        'Delivery authorization revision identity or digest mismatch',
                      );
                    return {
                      version: record.version,
                      taskId: id,
                      revision: record.revision,
                      reason: record.reason,
                      previousContractDigest: record.previousContractDigest,
                      nextContractDigest: record.nextContractDigest,
                      nextDigest: record.nextDigest,
                      content: 'locator-only',
                      recordPath: path,
                      deliveryAuthorization: {
                        digest: record.deliveryAuthorization.digest,
                        deliveryId: record.deliveryAuthorization.payload.input.deliveryId,
                        requestDigest: record.deliveryAuthorization.payload.requestDigest,
                        scope: 'local-engineering',
                      },
                    };
                  })()
                : saved;
        const size = Buffer.byteLength(JSON.stringify(revision));
        if (size > PAGE_BYTES)
          throw new Error(
            'Revision exceeds the 256 KiB history page budget; inspect this saved file directly',
          );
        if (bytes + size > PAGE_BYTES) {
          nextAfter = consumed;
          break;
        }
        revisions.push(revision);
        bytes += size;
      } catch (error) {
        issues.push({ path, error: String(error) });
      }
      consumed = pageCursor(name);
    }
    if (nextAfter === null && page.more) nextAfter = consumed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      issues.push({ path: `${taskPath(id)}/revisions`, error: String(error) });
  }
  let revisionTransaction;
  try {
    const pending = await previewTaskRevisionRecovery(root, id);
    if (pending.state === 'pending') revisionTransaction = pending;
  } catch {
    issues.push({
      path: '.clinx/task-revisions/' + id,
      error: 'Task revision transaction records require inspection.',
    });
  }
  return {
    task,
    revisions,
    nextAfter,
    checkpoint,
    issues,
    ...(revisionTransaction ? { revisionTransaction } : {}),
  };
}

export async function addTask(
  p: Workspace,
  input: unknown,
  options: {
    expectedConfigDigest?: string;
    identicalRetry?: boolean;
  } = {},
) {
  p = await openWorkspace(p.root);
  const initial = validateTask(input, p.config);
  if (
    options.expectedConfigDigest !== undefined &&
    options.expectedConfigDigest !== sha256(canonical(p.config))
  )
    throw new Error('Workspace configuration changed since inspection; reload before saving');
  await taskBinding(p, initial);
  return withLock(p.root, async () => {
    p = await openWorkspace(p.root);
    if (
      options.expectedConfigDigest !== undefined &&
      options.expectedConfigDigest !== sha256(canonical(p.config))
    )
      throw new Error('Workspace configuration changed since inspection; reload before saving');
    const parsed = validateTask(input, p.config);
    // Resolve the shorthand once; later sources do not widen this task.
    const task = parsed.sources
      ? parsed
      : { ...parsed, sources: p.config.sources.map((s) => s.id) };
    await taskBinding(p, task);
    const path = `${taskPath(task.id)}/contract.json`;
    if (options.identicalRetry) {
      try {
        const existing = parseTask(await readJson(await boundedPath(p.root, path)));
        if (canonical(existing) !== canonical(task))
          throw new Error(
            'Task ID already exists with different content; inspect it before choosing another ID',
          );
        return { task: task.id, path, alreadyRecorded: true };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    await assertTaskRevisionSettled(p.root, task.id);
    const dir = await makePrivateDir(p.root, taskPath(task.id));
    await writeNew(join(dir, 'contract.json'), `${JSON.stringify(task, null, 2)}\n`);
    await syncTaskRevisionDirectory(dir);
    await syncTaskRevisionDirectory(await boundedPath(p.root, 'clinx/tasks'));
    await syncTaskRevisionDirectory(await boundedPath(p.root, 'clinx'));
    await syncTaskRevisionDirectory(p.root);
    return { task: task.id, path };
  });
}

/** Apply only the proposal's declaration whitelist. Existing authority, source
 * scope, decisions and original intake bytes remain owned by the task. */
export function requirementProposalDeclarations(
  proposal: RequirementProposalAdoption['proposal'],
): RequirementProposalAdoption['adopted'] {
  return {
    agreement: proposal.agreement,
    ...(proposal.verification ? { verification: proposal.verification } : {}),
    ...(proposal.scenarios !== undefined ? { scenarios: proposal.scenarios } : {}),
  };
}

export function requirementAdoptionTask(
  previous: TaskContract,
  adopted: RequirementProposalAdoption['adopted'],
) {
  const { scenarios: previousScenarios, ...retained } = previous;
  const scenarios = adopted.scenarios ?? previousScenarios;
  return parseTask({
    ...retained,
    ...adopted.agreement,
    ...(adopted.verification ?? {}),
    ...(scenarios?.length ? { scenarios } : {}),
    ...(previous.intake ? { intake: { ...previous.intake, state: 'reviewed' } } : {}),
  });
}

/** Explicit local implementation consent never supplies business answers or
 * changes source, material, authority or requirement-review declarations. */
export function deliveryAuthorizedTask(previous: TaskContract, value: DeliveryAuthorization) {
  const authorization = deliveryAuthorizationSchema.parse(value);
  if (authorization.taskId !== previous.id)
    throw new Error('Delivery authorization belongs to another task');
  if (!['design', 'implementation'].includes(previous.mode))
    throw new Error(
      'Diagnosis and review tasks require an explicit scope revision before delivery',
    );
  const generatedScopes = [
    '梳理原始需求，提出可审阅的改动范围、待澄清问题与验收草案。',
    'Clarify the original request and propose scope, open questions and acceptance criteria for review.',
  ];
  const generated =
    previous.intake?.state === 'needs-review' &&
    previous.scope.length === 1 &&
    generatedScopes.includes(previous.scope[0]!);
  return parseTask({
    ...previous,
    mode: 'implementation',
    deliveryAuthorization: {
      revision: authorization.input.submission,
      digest: sha256(canonical(authorization)),
    },
    ...(generated
      ? {
          scope: [
            authorization.input.locale === 'zh-CN'
              ? '围绕原始需求，在声明工程与现有权限内完成调查、实现、相关检查、失败修复和成果整理；业务歧义需明确决定。'
              : 'Investigate and deliver the original request in the declared projects within existing permissions, including implementation, relevant checks, supported repairs and result handoff; obtain explicit decisions for business ambiguities.',
          ],
        }
      : {}),
  });
}

export function deliveryAuthorizationPreviewDigest(
  previous: TaskContract,
  value: DeliveryAuthorization['input'],
) {
  const { expectedPreviewDigest: _preview, submission: _submission, ...input } = value;
  const { deliveryAuthorization: _authorization, ...candidate } = deliveryAuthorizedTask(previous, {
    version: 1,
    kind: 'clinx-delivery-authorization',
    taskId: previous.id,
    input: value,
    requestDigest: sha256(canonical(value)),
  });
  return sha256(
    canonical({
      version: 1,
      kind: 'clinx-delivery-authorization-preview',
      taskId: previous.id,
      input,
      candidate,
    }),
  );
}

/** Read an exact consent transaction. Unknown commits are never applied again. */
export async function readDeliveryAuthorizationRevision(root: string, id: string, value: string) {
  const revision = taskRevisionIdSchema.parse(value),
    directory = taskPath(id),
    contractPath = await boundedPath(root, `${directory}/contract.json`),
    original = await readBounded(contractPath),
    raw = JSON.parse(original.toString('utf8')),
    current = parseTask(raw);
  if (current.id !== id) throw new Error('Task ID does not match its directory');
  const archivePath = `${directory}/revisions/${revision}.json`;
  let bytes: Buffer;
  try {
    bytes = await readBounded(await boundedPath(root, archivePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    let staged = false;
    try {
      await lstat(await boundedPath(root, `${directory}/revisions/.${revision}.tmp`));
      staged = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (!(await readBounded(contractPath)).equals(original))
      throw new Error('Task changed during delivery authorization inspection');
    const unknown = staged || current.deliveryAuthorization?.revision === revision;
    return {
      state: unknown ? ('unknown' as const) : ('absent' as const),
      revision,
      record: null,
      contract: current,
      contractDigest: sha256(canonical(raw)),
      issue: unknown
        ? 'Delivery authorization commit is unconfirmed; inspect without replaying.'
        : null,
    };
  }
  const record = deliveryAuthorizationRevisionSchema.parse(JSON.parse(bytes.toString('utf8'))),
    payload = record.deliveryAuthorization.payload,
    previous = parseTask(record.previous),
    reference = { revision, digest: record.deliveryAuthorization.digest },
    expected = { ...deliveryAuthorizedTask(previous, payload), deliveryAuthorization: reference };
  if (
    record.taskId !== id ||
    record.revision !== revision ||
    payload.taskId !== id ||
    previous.id !== id ||
    payload.input.submission !== revision ||
    payload.requestDigest !== sha256(canonical(payload.input)) ||
    payload.input.expectedPreviewDigest !==
      deliveryAuthorizationPreviewDigest(previous, payload.input) ||
    payload.input.expectedContractDigest !== sha256(canonical(record.previous)) ||
    record.previousContractDigest !== payload.input.expectedContractDigest ||
    reference.digest !== sha256(canonical(payload)) ||
    record.nextContractDigest !== sha256(canonical(expected))
  )
    throw new Error('Delivery authorization identity, declarations or digest mismatch');
  if (
    current.deliveryAuthorization?.revision === revision &&
    current.deliveryAuthorization.digest !== reference.digest
  )
    throw new Error('Delivery authorization pointer does not match its archive');
  const contractDigest = sha256(canonical(raw)),
    state =
      current.deliveryAuthorization?.revision === revision
        ? contractDigest === record.nextContractDigest
          ? ('saved' as const)
          : ('changed' as const)
        : ('unknown' as const);
  if (
    !(await readBounded(contractPath)).equals(original) ||
    !(await readBounded(await boundedPath(root, archivePath))).equals(bytes)
  )
    throw new Error('Delivery authorization or task changed during inspection');
  return {
    state,
    revision,
    record,
    contract: current,
    contractDigest,
    issue:
      state === 'saved'
        ? null
        : 'Current task no longer exactly selects this saved authorization; no consent is replayed.',
  };
}

function requirementRequestDigest(payload: RequirementProposalAdoption) {
  return sha256(
    canonical({
      source: payload.source,
      submission: payload.submission,
      expectedProposalDigest: payload.proposalDigest,
      expectedPreviewDigest: payload.previewDigest,
    }),
  );
}

/** Exact local commit evidence, not applicability or remote authorship. A staged
 * or published revision alone is never proof that contract replacement happened. */
export async function readRequirementRevision(root: string, id: string, submission: string) {
  const revision = taskRevisionIdSchema.parse(submission),
    directory = taskPath(id),
    contractPath = `${directory}/contract.json`,
    archivePath = `${directory}/revisions/${revision}.json`,
    original = await readBounded(await boundedPath(root, contractPath)),
    currentRaw: unknown = JSON.parse(original.toString('utf8')),
    current = parseTask(currentRaw);
  if (current.id !== id) throw new Error('Task ID does not match its directory');
  let bytes: Buffer;
  try {
    bytes = await readBounded(await boundedPath(root, archivePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    let staged = false;
    try {
      await lstat(await boundedPath(root, `${directory}/revisions/.${revision}.tmp`));
      staged = true;
    } catch (stageError) {
      if ((stageError as NodeJS.ErrnoException).code !== 'ENOENT') throw stageError;
    }
    if (!(await readBounded(await boundedPath(root, contractPath))).equals(original))
      throw new Error('Task changed during requirement submission inspection; read again');
    return {
      state:
        staged || current.requirementAdoption?.revision === revision
          ? ('unknown' as const)
          : ('absent' as const),
      revision,
      record: null,
      contract: current,
      contractDigest: sha256(canonical(currentRaw)),
      issue: staged
        ? 'This submission has a staged revision; its outcome is unknown. It will not be replayed.'
        : current.requirementAdoption?.revision === revision
          ? 'The selected requirement adoption archive is missing; its outcome cannot be confirmed.'
          : null,
    };
  }
  const record = requirementAdoptionRevisionSchema.parse(JSON.parse(bytes.toString('utf8'))),
    payload = record.requirementAdoption.payload,
    previous = parseTask(record.previous),
    reference = { revision, digest: record.requirementAdoption.digest },
    expected = {
      ...requirementAdoptionTask(previous, payload.adopted),
      requirementAdoption: reference,
    };
  if (
    record.taskId !== id ||
    record.revision !== revision ||
    previous.id !== id ||
    payload.taskId !== id ||
    payload.submission !== revision ||
    payload.proposal.taskId !== id ||
    payload.source.operation !== payload.origin.operation ||
    payload.requestDigest !== requirementRequestDigest(payload) ||
    canonical(payload.adopted) !== canonical(requirementProposalDeclarations(payload.proposal)) ||
    record.previousContractDigest !== sha256(canonical(record.previous)) ||
    reference.digest !== sha256(canonical(payload)) ||
    payload.proposalDigest !==
      sha256(canonical({ proposal: payload.proposal, origin: payload.origin })) ||
    record.nextContractDigest !== sha256(canonical(expected))
  )
    throw new Error('Requirement adoption identity, declarations or digest mismatch');
  if (
    current.requirementAdoption?.revision === revision &&
    current.requirementAdoption.digest !== reference.digest
  )
    throw new Error('Current requirement adoption pointer does not match its archive');
  const selected = current.requirementAdoption?.revision === revision,
    contractDigest = sha256(canonical(currentRaw)),
    state = selected
      ? contractDigest === record.nextContractDigest
        ? ('saved' as const)
        : ('changed' as const)
      : ('unknown' as const);
  if (
    !(await readBounded(await boundedPath(root, archivePath))).equals(bytes) ||
    !(await readBounded(await boundedPath(root, contractPath))).equals(original)
  )
    throw new Error('Requirement submission or task changed during inspection; read again');
  return {
    state,
    revision,
    record,
    contract: current,
    contractDigest,
    issue:
      state === 'saved'
        ? null
        : state === 'changed'
          ? 'Current declarations differ from this adopted result; the current task is preserved.'
          : 'This archive is not selected by the current task; its commit is unconfirmed and will not be replayed.',
  };
}

export function teamScopeAdoptionTask(
  previous: TaskContract,
  value: TeamScopeAdoption,
): TaskContract {
  const payload = teamScopeAdoptionSchema.parse(value);
  const {
    revision: _revision,
    createdAt: _created,
    updatedAt: _updated,
    ...source
  } = payload.source;
  const expectedItems = teamAcceptanceItems(payload.source);
  if (
    payload.taskId !== previous.id ||
    payload.requestDigest !== sha256(canonical(payload.input)) ||
    payload.binding.linkId !== payload.input.linkId ||
    payload.binding.teamId !== payload.connection.teamId ||
    payload.binding.requirementId !== payload.source.id ||
    payload.binding.contentRevision !== payload.source.contentRevision ||
    payload.binding.contentDigest !== sha256(canonical(source)) ||
    payload.binding.contentDigest !== payload.input.expectedRequirementDigest ||
    canonical(payload.binding.acceptance.map(({ id, text }) => ({ id, text }))) !==
      canonical(expectedItems) ||
    canonical(payload.adopted.agreement.invariants) !== canonical(previous.invariants) ||
    canonical(payload.adopted.agreement.nonGoals) !== canonical(previous.nonGoals)
  )
    throw new Error(
      'Team scope adoption does not match its exact source, mapping, or preserved declarations',
    );
  const {
    defaultClaim: _claim,
    claims: _claims,
    obligations: _obligations,
    scenarios: _scenarios,
    ...retained
  } = previous;
  const scope = {
    ...payload.binding,
    adoption: { revision: payload.input.submission, digest: sha256(canonical(payload)) },
  };
  const teamScopes = [
    ...(previous.teamScopes ?? []).filter(
      (item) => item.teamId !== scope.teamId || item.requirementId !== scope.requirementId,
    ),
    scope,
  ];
  return parseTask({
    ...retained,
    ...payload.adopted.agreement,
    ...(payload.adopted.verification ?? {}),
    ...(payload.adopted.scenarios?.length ? { scenarios: payload.adopted.scenarios } : {}),
    teamScopes,
  });
}

/** Observe the exact team-scope commit. A retained archive without the selected
 * contract pointer remains unknown and is never an instruction to replay it. */
export async function readTeamScopeRevision(root: string, id: string, submission: string) {
  const revision = taskRevisionIdSchema.parse(submission);
  const directory = taskPath(id);
  const contractPath = await boundedPath(root, directory + '/contract.json');
  const original = await readBounded(contractPath);
  const currentRaw: unknown = JSON.parse(original.toString('utf8'));
  const current = parseTask(currentRaw);
  if (current.id !== id) throw new Error('Task ID does not match its directory');
  const selected = current.teamScopes?.find((scope) => scope.adoption.revision === revision);
  const contractDigest = sha256(canonical(currentRaw));
  const archive = directory + '/revisions/' + revision + '.json';
  let bytes: Buffer;
  try {
    bytes = await readBounded(await boundedPath(root, archive));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    let staged = false;
    try {
      await lstat(await boundedPath(root, directory + '/revisions/.' + revision + '.tmp'));
      staged = true;
    } catch (stageError) {
      if ((stageError as NodeJS.ErrnoException).code !== 'ENOENT') throw stageError;
    }
    if (!(await readBounded(contractPath)).equals(original))
      throw new Error('Task changed during scope adoption inspection; read again');
    return {
      state: selected || staged ? ('unknown' as const) : ('absent' as const),
      revision,
      record: null,
      contract: current,
      contractDigest,
      issue:
        selected || staged
          ? 'Scope adoption commit is unconfirmed; inspect the original request without replaying.'
          : null,
    };
  }
  const record = teamScopeAdoptionRevisionSchema.parse(JSON.parse(bytes.toString('utf8')));
  const payload = record.teamScopeAdoption.payload;
  const previous = parseTask(record.previous);
  const expected = teamScopeAdoptionTask(previous, payload);
  const payloadDigest = sha256(canonical(payload));
  if (
    record.taskId !== id ||
    record.revision !== revision ||
    payload.taskId !== id ||
    payload.input.submission !== revision ||
    record.teamScopeAdoption.digest !== payloadDigest ||
    record.previousContractDigest !== sha256(canonical(record.previous)) ||
    record.nextContractDigest !== sha256(canonical(expected)) ||
    (selected && selected.adoption.digest !== payloadDigest)
  )
    throw new Error('Team scope adoption archive or selected pointer differs from its original');
  const state = selected
    ? contractDigest === record.nextContractDigest
      ? ('saved' as const)
      : ('changed' as const)
    : ('unknown' as const);
  if (
    !(await readBounded(await boundedPath(root, archive))).equals(bytes) ||
    !(await readBounded(contractPath)).equals(original)
  )
    throw new Error('Task or scope adoption changed during inspection; read again');
  return {
    state,
    revision,
    record,
    contract: current,
    contractDigest,
    issue:
      state === 'saved'
        ? null
        : state === 'changed'
          ? 'The source adoption is retained; later local declarations remain unchanged by inspection.'
          : 'This archive is not selected by the current task; its commit is unconfirmed and will not be replayed.',
  };
}

function completionPlanTask(previous: TaskContract, payload: ReviewPlanSavePayload): TaskContract {
  return parseTask({
    ...previous,
    ...payload.input.plan,
    completionPlanSave: {
      revision: payload.input.submission,
      digest: sha256(canonical(payload)),
    },
  });
}

/** Commit proof comes from the selected contract pointer, or its exact chain of
 * subsequent plan revisions. A prepared archive alone is never a commit. */
export async function readCompletionPlanRevision(root: string, id: string, submission: string) {
  const revision = taskRevisionIdSchema.parse(submission);
  const directory = taskPath(id);
  const contractPath = await boundedPath(root, directory + '/contract.json');
  const before = await readBounded(contractPath);
  const current = parseTask(JSON.parse(before.toString('utf8')));
  if (current.id !== id) throw new Error('Task ID does not match its directory');
  const archives = new Map<string, Buffer>();
  const archive = async (selected: string) => {
    const path = directory + '/revisions/' + selected + '.json';
    let bytes: Buffer;
    try {
      bytes = await readBounded(await boundedPath(root, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const record = reviewPlanSaveRevisionSchema.parse(JSON.parse(bytes.toString('utf8')));
    const payload = record.completionPlanSave.payload;
    const previous = parseTask(record.previous);
    const {
      requestId: _request,
      submission: _submission,
      expectedPreviewDigest,
      ...previewInput
    } = payload.input;
    if (
      record.taskId !== id ||
      previous.id !== id ||
      record.revision !== selected ||
      payload.taskId !== id ||
      payload.input.submission !== selected ||
      payload.requestDigest !== sha256(canonical(payload.input)) ||
      payload.input.expectedPreviewDigest !== sha256(canonical(previewInput)) ||
      record.reason !== payload.input.reason ||
      record.completionPlanSave.digest !== sha256(canonical(payload)) ||
      record.previousContractDigest !== sha256(canonical(record.previous)) ||
      payload.input.expectedContractDigest !== record.previousContractDigest ||
      record.nextContractDigest !== sha256(canonical(completionPlanTask(previous, payload)))
    )
      throw new Error('Completion-standard revision differs from its exact saved request');
    archives.set(path, bytes);
    return record;
  };
  const record = await archive(revision);
  let pointer = current.completionPlanSave;
  let selected = false,
    incomplete = false,
    depth = 0;
  const visited = new Set<string>();
  while (pointer) {
    if (visited.has(pointer.revision) || depth++ >= 128) {
      incomplete = true;
      break;
    }
    visited.add(pointer.revision);
    if (pointer.revision === revision) {
      if (record && pointer.digest !== record.completionPlanSave.digest)
        throw new Error('Completion-standard contract pointer differs from its archive');
      selected = true;
      break;
    }
    const later = await archive(pointer.revision);
    if (!later) {
      incomplete = true;
      break;
    }
    if (pointer.digest !== later.completionPlanSave.digest)
      throw new Error('Subsequent completion-standard pointer differs from its archive');
    pointer = parseTask(later.previous).completionPlanSave;
  }
  let staged = false;
  try {
    await lstat(await boundedPath(root, directory + '/revisions/.' + revision + '.tmp'));
    staged = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!(await readBounded(contractPath)).equals(before))
    throw new Error('Task changed during completion-standard inspection; read again');
  for (const [path, bytes] of archives)
    if (!(await readBounded(await boundedPath(root, path))).equals(bytes))
      throw new Error('Completion-standard revision changed during inspection; read again');
  return {
    state:
      record && selected
        ? ('saved' as const)
        : !record && !selected && !staged && !incomplete
          ? ('absent' as const)
          : ('unknown' as const),
    revision,
    record,
    // Advisory only: explicit closing must repeat this inspection under the
    // workspace write lock. An exact prepared archive with the original raw
    // contract still selected is uncommitted, not successful; retain the archive.
    canSeal:
      !selected &&
      !incomplete &&
      ((!record && !staged) ||
        (record !== null &&
          sha256(canonical(JSON.parse(before.toString('utf8')))) ===
            record.previousContractDigest)),
    commitProof:
      record && selected ? (depth === 1 ? 'current-contract' : 'subsequent-plan-revision') : null,
    issue: record && selected ? null : 'Original completion-standard commit is not confirmed.',
  };
}

export async function reviseTask(
  p: Workspace,
  id: string,
  input: unknown,
  reason: string,
  options: {
    expectedConfigDigest?: string;
    expectedContractDigest?: string;
    // Internal read-only validation for a caller's additional context binding.
    // Runs under the existing write lock; it must not acquire another write lock.
    preCommitGuard?: () => void | Promise<void>;
    // Internal transaction data; HTTP callers cannot supply an archive payload.
    adoption?: WorkItemProposalAdoption;
    requirementAdoption?: RequirementProposalAdoption;
    teamScopeAdoption?: TeamScopeAdoption;
    deliveryAuthorization?: DeliveryAuthorization;
    completionPlanSave?: ReviewPlanSavePayload;
    businessDecision?: WorkDecisionCommit;
  } = {},
) {
  if (!reason.trim()) throw new Error('Revision reason is required');
  return withLock(p.root, async () => {
    if (
      [
        options.adoption,
        options.requirementAdoption,
        options.teamScopeAdoption,
        options.deliveryAuthorization,
        options.completionPlanSave,
        options.businessDecision,
      ].filter(Boolean).length > 1
    )
      throw new Error('One revision cannot adopt two different proposal kinds');
    const completionPlanSave = options.completionPlanSave
      ? reviewPlanSavePayloadSchema.parse(options.completionPlanSave)
      : null;
    if (completionPlanSave) {
      const existing = await readCompletionPlanRevision(
        p.root,
        id,
        completionPlanSave.input.submission,
      );
      if (
        existing.record &&
        canonical(existing.record.completionPlanSave.payload) !== canonical(completionPlanSave)
      )
        throw new Error('Completion-standard submission belongs to different original input');
      if (existing.state === 'saved')
        return {
          task: id,
          revision: existing.revision,
          alreadyRecorded: true,
          effect: 'Exact completion-standard transaction already committed; no save replayed.',
        };
      if (existing.state !== 'absent')
        throw new Error('Completion-standard commit is unconfirmed; inspect its original request.');
      if (
        !options.expectedConfigDigest ||
        !options.expectedContractDigest ||
        !options.preCommitGuard
      )
        throw new Error(
          'Completion-standard save requires exact declaration CAS and a locked guard',
        );
    }
    const deliveryAuthorization = options.deliveryAuthorization
      ? deliveryAuthorizationSchema.parse(options.deliveryAuthorization)
      : null;
    if (deliveryAuthorization) {
      const existing = await readDeliveryAuthorizationRevision(
        p.root,
        id,
        deliveryAuthorization.input.submission,
      );
      if (
        existing.record &&
        canonical(existing.record.deliveryAuthorization.payload) !==
          canonical(deliveryAuthorization)
      )
        throw new Error('Delivery authorization identity already exists with different content');
      if (existing.state === 'saved')
        return {
          task: id,
          revision: existing.revision,
          deliveryAuthorization: existing.contract.deliveryAuthorization!,
          alreadyRecorded: true,
          effect: 'Exact delivery authorization already recorded; no write or execution replayed.',
        };
      if (existing.state !== 'absent')
        throw new Error(existing.issue ?? 'Delivery authorization commit is unconfirmed');
      if (
        !options.expectedConfigDigest ||
        !options.expectedContractDigest ||
        !options.preCommitGuard
      )
        throw new Error('Delivery authorization requires exact declaration CAS and a locked guard');
    }
    const requirementAdoption = options.requirementAdoption
      ? requirementProposalAdoptionSchema.parse(options.requirementAdoption)
      : null;
    if (requirementAdoption) {
      const existing = await readRequirementRevision(p.root, id, requirementAdoption.submission);
      if (
        existing.record &&
        canonical(existing.record.requirementAdoption.payload) !== canonical(requirementAdoption)
      )
        throw new Error('Requirement submission identity already exists with different content');
      if (existing.state === 'saved')
        return {
          task: id,
          revision: existing.revision,
          requirementAdoption: existing.contract.requirementAdoption!,
          alreadyRecorded: true,
          effect: 'The exact requirement submission is already recorded. No change was replayed.',
        };
      if (existing.state !== 'absent')
        throw new Error(
          existing.issue ??
            'Requirement submission outcome is unconfirmed; read it without replaying',
        );
      if (
        !options.expectedConfigDigest ||
        !options.expectedContractDigest ||
        !options.preCommitGuard
      )
        throw new Error(
          'A new requirement adoption requires declaration CAS and a locked source guard',
        );
    }
    const scopeAdoption = options.teamScopeAdoption
      ? teamScopeAdoptionSchema.parse(options.teamScopeAdoption)
      : null;
    if (scopeAdoption) {
      const existing = await readTeamScopeRevision(p.root, id, scopeAdoption.input.submission);
      if (
        existing.record &&
        canonical(existing.record.teamScopeAdoption.payload) !== canonical(scopeAdoption)
      )
        throw new Error('Team scope submission already belongs to different content');
      if (existing.state === 'saved')
        return {
          task: id,
          revision: existing.revision,
          alreadyRecorded: true,
          effect: 'Exact team scope adoption already recorded; no write or execution replayed.',
        };
      if (existing.state !== 'absent')
        throw new Error(
          existing.issue ?? 'Team scope commit is unconfirmed; inspect it without replaying.',
        );
      if (
        !options.expectedConfigDigest ||
        !options.expectedContractDigest ||
        !options.preCommitGuard
      )
        throw new Error('Team scope adoption requires declaration CAS and a locked source guard');
    }
    await assertTaskRevisionSettled(p.root, id);
    p = await openWorkspace(p.root);
    if (
      options.expectedConfigDigest !== undefined &&
      options.expectedConfigDigest !== sha256(canonical(p.config))
    )
      throw new Error('Workspace configuration changed since inspection; reload before saving');
    const parsed = validateTask(input, p.config);
    let task =
      parsed.sources ||
      requirementAdoption ||
      scopeAdoption ||
      deliveryAuthorization ||
      completionPlanSave
        ? parsed
        : { ...parsed, sources: p.config.sources.map((s) => s.id) };
    if (task.id !== id) throw new Error('Revision cannot change task ID');
    const contractFile = await boundedPath(p.root, `${taskPath(id)}/contract.json`);
    const previousBytes = await readBounded(contractFile);
    let previous: unknown;
    try {
      previous = JSON.parse(previousBytes.toString('utf8'));
    } catch {
      throw new SyntaxError(`Invalid JSON in ${contractFile}; inspect the file locally`);
    }
    if (parseTask(previous).id !== id) throw new Error('Task ID does not match its directory');
    if (
      options.expectedContractDigest !== undefined &&
      options.expectedContractDigest !== sha256(canonical(previous))
    )
      throw new Error('Task agreement changed since inspection; reload before saving');
    if (options.preCommitGuard) {
      // Check after acquiring the participating-writer lock and the original CAS,
      // before staging creates files/directories that declared source inputs may
      // include. This closes a pre-lock context race, not the remaining interval
      // against external worktree writers; no filesystem-wide atomicity is implied.
      await options.preCommitGuard();
      if (
        options.expectedConfigDigest !== undefined &&
        options.expectedConfigDigest !== sha256(canonical((await openWorkspace(p.root)).config))
      )
        throw new Error('Workspace configuration changed since inspection; reload before saving');
    }
    const revision =
      completionPlanSave?.input.submission ??
      scopeAdoption?.input.submission ??
      deliveryAuthorization?.input.submission ??
      requirementAdoption?.submission ??
      `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`;
    const adoption = options.adoption
      ? workItemProposalAdoptionSchema.parse(options.adoption)
      : null;
    if (adoption) {
      if (
        adoption.taskId !== id ||
        adoption.proposal.taskId !== id ||
        canonical(adoption.adoptedWorkItems) !== canonical(task.workItems ?? []) ||
        adoption.proposalDigest !==
          sha256(canonical({ proposal: adoption.proposal, origin: adoption.origin }))
      )
        throw new Error('Work-item adoption does not match the reviewed task declarations');
      task = {
        ...task,
        workItemAdoption: { revision, digest: sha256(canonical(adoption)) },
      };
    }
    if (requirementAdoption) {
      if (
        requirementAdoption.taskId !== id ||
        requirementAdoption.proposal.taskId !== id ||
        requirementAdoption.proposal.questions.length > 0 ||
        requirementAdoption.source.operation !== requirementAdoption.origin.operation ||
        requirementAdoption.requestDigest !== requirementRequestDigest(requirementAdoption) ||
        requirementAdoption.proposalDigest !==
          sha256(
            canonical({
              proposal: requirementAdoption.proposal,
              origin: requirementAdoption.origin,
            }),
          ) ||
        canonical(requirementAdoption.adopted) !==
          canonical(requirementProposalDeclarations(requirementAdoption.proposal)) ||
        canonical(task) !==
          canonical(requirementAdoptionTask(parseTask(previous), requirementAdoption.adopted))
      )
        throw new Error(
          'Requirement adoption does not match the reviewed declarations or preserved task authority',
        );
      task = {
        ...task,
        requirementAdoption: { revision, digest: sha256(canonical(requirementAdoption)) },
      };
    }
    if (scopeAdoption) {
      if (
        scopeAdoption.input.expectedConfigDigest !== options.expectedConfigDigest ||
        scopeAdoption.input.expectedContractDigest !== sha256(canonical(previous)) ||
        canonical(task) !== canonical(teamScopeAdoptionTask(parseTask(previous), scopeAdoption))
      )
        throw new Error(
          'Team scope adoption differs from the reviewed changes or preserved local authority',
        );
    }
    if (deliveryAuthorization) {
      if (
        deliveryAuthorization.taskId !== id ||
        deliveryAuthorization.requestDigest !== sha256(canonical(deliveryAuthorization.input)) ||
        deliveryAuthorization.input.expectedPreviewDigest !==
          deliveryAuthorizationPreviewDigest(parseTask(previous), deliveryAuthorization.input) ||
        deliveryAuthorization.input.expectedConfigDigest !== options.expectedConfigDigest ||
        deliveryAuthorization.input.expectedContractDigest !== sha256(canonical(previous)) ||
        canonical(task) !==
          canonical(deliveryAuthorizedTask(parseTask(previous), deliveryAuthorization))
      )
        throw new Error(
          'Delivery authorization does not match explicit consent or preserved task declarations',
        );
      task = {
        ...task,
        deliveryAuthorization: { revision, digest: sha256(canonical(deliveryAuthorization)) },
      };
    }
    if (completionPlanSave) {
      const payload = completionPlanSave;
      const expected = completionPlanTask(parseTask(previous), payload);
      const { completionPlanSave: _incomingPointer, ...incoming } = task;
      const { completionPlanSave: _expectedPointer, ...declarations } = expected;
      const {
        requestId: _request,
        submission: _submission,
        expectedPreviewDigest,
        ...previewInput
      } = payload.input;
      if (
        payload.taskId !== id ||
        payload.requestDigest !== sha256(canonical(payload.input)) ||
        payload.input.reason !== reason ||
        payload.input.expectedConfigDigest !== options.expectedConfigDigest ||
        payload.input.expectedContractDigest !== sha256(canonical(previous)) ||
        expectedPreviewDigest !== sha256(canonical(previewInput)) ||
        canonical(incoming) !== canonical(declarations)
      )
        throw new Error(
          'Completion-standard save differs from the exact plan or preserved task declarations',
        );
      task = validateTask(expected, p.config);
    }
    const nextDigest = await taskBinding(p, task);
    const temporary = await boundedPath(
      p.root,
      `${taskPath(id)}/.contract-${randomUUID()}.tmp`,
      true,
    );
    const replacement = `${JSON.stringify(task, null, 2)}\n`;
    const decisionContinuation = options.businessDecision
      ? (() => {
          if (
            !options.expectedConfigDigest ||
            !options.expectedContractDigest ||
            !options.preCommitGuard
          )
            throw new Error(
              'A business decision requires exact declaration CAS and a locked source guard',
            );
          return createWorkDecisionIntent(
            id,
            revision,
            previous,
            task,
            replacement,
            nextDigest,
            p.config.sources.map((source) => source.id),
            options.businessDecision,
          );
        })()
      : null;
    const history = JSON.stringify(
      {
        version: completionPlanSave
          ? 6
          : scopeAdoption
            ? 5
            : deliveryAuthorization
              ? 4
              : requirementAdoption
                ? 3
                : adoption
                  ? 2
                  : 1,
        ...(completionPlanSave
          ? {
              taskId: id,
              revision,
              nextContractDigest: sha256(canonical(task)),
              completionPlanSave: {
                digest: task.completionPlanSave!.digest,
                payload: completionPlanSave,
              },
            }
          : {}),
        ...(scopeAdoption
          ? {
              taskId: id,
              revision,
              nextContractDigest: sha256(canonical(task)),
              teamScopeAdoption: {
                digest: sha256(canonical(scopeAdoption)),
                payload: scopeAdoption,
              },
            }
          : {}),
        ...(deliveryAuthorization
          ? {
              taskId: id,
              revision,
              nextContractDigest: sha256(canonical(task)),
              deliveryAuthorization: {
                digest: task.deliveryAuthorization!.digest,
                payload: deliveryAuthorization,
              },
            }
          : {}),
        ...(requirementAdoption
          ? {
              taskId: id,
              revision,
              nextContractDigest: sha256(canonical(task)),
              requirementAdoption: {
                digest: task.requirementAdoption!.digest,
                payload: requirementAdoption,
              },
            }
          : {}),
        ...(adoption
          ? {
              taskId: id,
              revision,
              nextContractDigest: sha256(canonical(task)),
              workItemAdoption: { digest: task.workItemAdoption!.digest, payload: adoption },
            }
          : {}),
        reason,
        ...(decisionContinuation ? { decisionContinuation } : {}),
        // Preserve original JSON, without reconstructing lost reference bytes.
        previousContractDigest: sha256(canonical(previous)),
        nextDigest,
        previous,
      },
      null,
      2,
    );
    const revisions = await makePrivateDir(p.root, `${taskPath(id)}/revisions`);
    const historyFile = join(revisions, `${revision}.json`);
    const stagedHistory = join(revisions, `.${revision}.tmp`);
    let intent: Awaited<ReturnType<typeof beginTaskRevision>> | undefined;
    let published = false;
    let replaced = false;
    let failure: unknown;
    let historyIdentity: Awaited<ReturnType<typeof lstat>> | undefined;
    let temporaryIdentity: Awaited<ReturnType<typeof lstat>> | undefined;
    let temporaryOwned = false,
      stagedOwned = false;
    try {
      await writeNew(temporary, replacement);
      temporaryOwned = true;
      temporaryIdentity = await lstat(temporary);
      await writeNew(stagedHistory, history);
      stagedOwned = true;
      historyIdentity = await lstat(stagedHistory);
      // This detects edits before the comparison, not edits between comparison
      // and rename. The workspace lock coordinates only participating writers.
      if (!(await readBounded(contractFile)).equals(previousBytes))
        throw new Error(
          'Task contract changed during revision; the external edit was preserved. Inspect and retry from the current contract.',
        );
      intent = await beginTaskRevision(
        p.root,
        id,
        revision,
        temporary,
        previousBytes,
        replacement,
        history,
      );
      // The journal is durable before publication. A crash leaves a fence, not
      // a license to reconstruct or resubmit a reviewed decision.
      await link(stagedHistory, historyFile);
      published = true;
      await syncTaskRevisionDirectory(revisions);
      const stagedReplacement = await lstat(temporary);
      const archived = await lstat(historyFile);
      if (
        !temporaryIdentity ||
        stagedReplacement.dev !== temporaryIdentity.dev ||
        stagedReplacement.ino !== temporaryIdentity.ino ||
        archived.dev !== historyIdentity.dev ||
        archived.ino !== historyIdentity.ino ||
        !(await readBounded(temporary)).equals(Buffer.from(replacement)) ||
        !(await readBounded(historyFile)).equals(Buffer.from(history)) ||
        !(await readBounded(contractFile)).equals(previousBytes)
      )
        throw new Error(
          'Task contract or revision archive changed before publication; preserved originals.',
        );
      await rename(temporary, contractFile);
      replaced = true; // Sole current Work commit point.
      await syncTaskRevisionDirectory(await boundedPath(p.root, taskPath(id)));
    } catch (error) {
      failure = error;
    }
    const cleanupErrors: string[] = [];
    if (
      published &&
      !replaced &&
      !requirementAdoption &&
      !scopeAdoption &&
      !deliveryAuthorization &&
      !completionPlanSave
    ) {
      try {
        // I/O errors can leave rename's outcome uncertain. Never discard the
        // archive unless the original contract is still observable unchanged.
        if (
          (failure as NodeJS.ErrnoException)?.code === 'EIO' ||
          !(await readBounded(contractFile)).equals(previousBytes)
        )
          throw new Error(`Replacement outcome uncertain; revision retained: ${historyFile}`);
        const current = await lstat(historyFile);
        if (
          current.dev !== historyIdentity!.dev ||
          current.ino !== historyIdentity!.ino ||
          !(await readBounded(historyFile)).equals(Buffer.from(history))
        )
          throw new Error(`Changed revision record retained: ${historyFile}`);
        await unlink(historyFile);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cleanupErrors.push(String(error));
      }
    }
    for (const path of [
      ...(temporaryOwned ? [temporary] : []),
      ...(stagedOwned ? [stagedHistory] : []),
    ]) {
      try {
        const current = await lstat(path);
        const expected = path === temporary ? temporaryIdentity : historyIdentity;
        if (!expected || current.dev !== expected.dev || current.ino !== expected.ino)
          throw new Error('Changed staging identity retained');
        const exact = (await readBounded(path)).equals(
          Buffer.from(path === temporary ? replacement : history),
        );
        if (!exact) {
          // An edited hardlink may be removed only when its same inode is
          // still present at the published archive; preserve unique bytes.
          const archive = path === stagedHistory && published ? await lstat(historyFile) : null;
          if (!archive || archive.dev !== current.dev || archive.ino !== current.ino)
            throw new Error('Changed staging bytes retained');
        }
        await unlink(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          cleanupErrors.push(`${path}: ${String(error)}`);
      }
    }
    if (intent) {
      try {
        await finishTaskRevision(p.root, intent);
      } catch (error) {
        cleanupErrors.push('Task revision transaction retained: ' + String(error));
      }
    }
    if (cleanupErrors.length)
      throw new Error(
        `${failure ? String(failure) : 'Contract replaced'}; revision cleanup incomplete: ${cleanupErrors.join('; ')}. Inspect the contract and revision files before retrying.`,
        { cause: failure },
      );
    if (failure) throw failure;
    return {
      task: id,
      revision,
      ...(adoption ? { workItemAdoption: task.workItemAdoption! } : {}),
      ...(requirementAdoption ? { requirementAdoption: task.requirementAdoption! } : {}),
      ...(deliveryAuthorization ? { deliveryAuthorization: task.deliveryAuthorization! } : {}),
      effect:
        'Previous contract preserved. Checkpoints and receipts with a different binding require reconciliation. No code or commands replayed.',
    };
  });
}
function checkpointBinding(value: {
  definitionDigest: string;
  taskDigest: string;
  sources: { id: string; digest: string }[];
}) {
  return sha256(
    canonical({
      definitionDigest: value.definitionDigest,
      taskDigest: value.taskDigest,
      sources: value.sources,
    }),
  );
}

export async function reviewTaskProgress(root: string, id: string) {
  const p = await openWorkspace(root);
  const { task, taskDigest } = await readTask(p, id);
  const previous = await readCheckpoint(p.root, id);
  if (previous.issues.length)
    throw new Error(
      'Latest progress record is unreadable; preserve it and repair it before editing progress',
    );
  return {
    task: { id: task.id, title: task.title, mode: task.mode },
    checkpoint: previous.checkpoint,
    expectedSequence: previous.sequence,
    expectedPreviousDigest: previous.checkpoint ? sha256(canonical(previous.checkpoint)) : null,
    expectedBindingDigest: checkpointBinding({
      definitionDigest: definitionDigest(p, task),
      taskDigest,
      sources: (await fingerprintSources(p, task)).map(({ id, digest }) => ({ id, digest })),
    }),
  };
}

export async function saveTaskProgress(root: string, id: string, input: unknown) {
  const parsed = reviewProgressSaveSchema.parse(input);
  return checkpoint(await openWorkspace(root), id, parsed.note, parsed);
}

export async function checkpoint(
  p: Workspace,
  id: string,
  input: unknown,
  expected?: Omit<ReviewProgressSave, 'note'>,
) {
  p = await openWorkspace(p.root);
  const parsedNote = checkpointInputSchema.parse(input);
  if (parsedNote.state === 'blocked' && parsedNote.blockers.length === 0)
    throw new Error('Blocked checkpoint requires a concrete blocker');
  return withLock(p.root, async () => {
    p = await openWorkspace(p.root);
    const previous = await readCheckpoint(p.root, id);
    const inheritResponsibility = (prior: typeof previous.checkpoint) =>
      parsedNote.responsibility === undefined && prior?.note.responsibility !== undefined
        ? { ...parsedNote, responsibility: prior.note.responsibility }
        : parsedNote;
    const note = inheritResponsibility(previous.checkpoint);
    let retryNote: typeof note | undefined = note;
    if (
      expected &&
      previous.sequence === expected.expectedSequence + 1 &&
      parsedNote.responsibility === undefined
    ) {
      // A retry that omitted coordination must inherit from its original editing
      // basis, not from a competing writer's newer assignment.
      retryNote = undefined;
      if (
        expected.expectedSequence === (previous.recoveryBoundary ?? 0) &&
        expected.expectedPreviousDigest === null
      )
        retryNote = parsedNote;
      else if (expected.expectedSequence > 0) {
        try {
          const original = checkpointSchema.parse(
            await readJson(
              await boundedPath(
                p.root,
                `${taskPath(id)}/checkpoints/${String(expected.expectedSequence).padStart(8, '0')}.json`,
              ),
            ),
          );
          if (
            original.taskId === id &&
            original.sequence === expected.expectedSequence &&
            sha256(canonical(original)) === expected.expectedPreviousDigest
          )
            retryNote = inheritResponsibility(original);
        } catch {
          /* Missing or changed original basis cannot acknowledge a retry. */
        }
      }
    }
    // A lost response may be retried with precisely the original basis and note.
    // Acknowledge its effect without another append or claiming who authored it.
    if (
      expected &&
      previous.checkpoint &&
      previous.sequence === expected.expectedSequence + 1 &&
      checkpointBinding(previous.checkpoint) === expected.expectedBindingDigest &&
      retryNote !== undefined &&
      canonical(previous.checkpoint.note) === canonical(retryNote)
    ) {
      return {
        path: `${taskPath(id)}/checkpoints/${String(previous.sequence).padStart(8, '0')}.json`,
        checkpoint: previous.checkpoint,
        previousCheckpointIssues: previous.issues,
        alreadyRecorded: true,
      };
    }
    if (
      expected &&
      (previous.issues.length ||
        previous.sequence !== expected.expectedSequence ||
        (previous.checkpoint ? sha256(canonical(previous.checkpoint)) : null) !==
          expected.expectedPreviousDigest)
    )
      throw new Error(
        'Task progress changed since editing began; read the latest progress and keep your draft',
      );
    const { task, taskDigest } = await readTask(p, id);
    const record = checkpointSchema.parse({
      version: 2,
      sequence: previous.sequence + 1,
      createdAt: new Date().toISOString(),
      taskId: id,
      definitionDigest: definitionDigest(p, task),
      taskDigest,
      sources: (await fingerprintSources(p, task)).map(({ id, digest }) => ({ id, digest })),
      note,
    });
    if (expected && checkpointBinding(record) !== expected.expectedBindingDigest)
      throw new Error(
        'Task inputs changed since editing began; review the current inputs and keep your draft',
      );
    if (record.sequence > 99999999) throw new Error('Checkpoint sequence exhausted');
    const dir = await makePrivateDir(p.root, `${taskPath(id)}/checkpoints`);
    const name = `${String(record.sequence).padStart(8, '0')}.json`;
    await writeNew(join(dir, name), `${JSON.stringify(record, null, 2)}\n`);
    return {
      path: `${taskPath(id)}/checkpoints/${name}`,
      checkpoint: record,
      previousCheckpointIssues: previous.issues,
      ...(expected ? { alreadyRecorded: false } : {}),
    };
  });
}
