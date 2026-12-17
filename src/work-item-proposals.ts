import { z } from 'zod';
import { boundedPath, canonical, readJson, sha256 } from './files.js';
import { hostWorkIndex } from './host-work.js';
import { readHostTurn } from './host-turn-records.js';
import { taskHandoff } from './task-handoff.js';
import { taskPath } from './task.js';
import { openWorkspace, taskSources } from './workspace.js';
import { previewWorkItems, saveWorkItems } from './work-items.js';
import { parseWorkItemProposal } from './work-item-adoptions.js';
export { parseWorkItemProposal } from './work-item-adoptions.js';
import {
  validateTask,
  workItemProposalAdoptionSchema,
  workItemProposalSourceSchema,
  workItemProposalPreviewSchema,
  workItemProposalSaveSchema,
  type WorkItem,
} from './schema.js';

type Source = z.infer<typeof workItemProposalSourceSchema>;

export class WorkItemProposalNotRecordedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Work-item proposal was not saved', { cause });
    this.name = 'WorkItemProposalNotRecordedError';
  }
}

/** A malformed archived producer reply is distinct from an invalid HTTP selector. */
export class InvalidNativeWorkItemProposalError extends Error {
  constructor(
    message: string,
    readonly issues: { path: string; code: string }[] = [],
  ) {
    super(message);
    this.name = 'InvalidNativeWorkItemProposalError';
  }
}

const proposalFields = new Set([
  'version',
  'kind',
  'taskId',
  'basisDigest',
  'summary',
  'questions',
  'workItems',
  'id',
  'title',
  'outcome',
  'sources',
  'dependsOn',
  'scenarios',
]);
function proposalIssues(error: z.ZodError) {
  // Only schema field names and array positions are diagnostic data. Never
  // expose an arbitrary unknown key, model-supplied value or raw Zod message.
  return error.issues.slice(0, 12).map(({ path, code }) => ({
    path:
      path
        .map((part) =>
          typeof part === 'number' || (typeof part === 'string' && proposalFields.has(part))
            ? String(part)
            : '?',
        )
        .join('.') || '(proposal)',
    code,
  }));
}

async function loadProposal(root: string, task: string, source: Source) {
  if ('text' in source)
    return {
      proposal: parseWorkItemProposal(source.text),
      origin: { kind: 'pasted' as const },
      rawReply: source.text,
    };
  const record = await readHostTurn(root, task, source.operation);
  if (record.request.input.purpose !== 'work-items')
    throw new Error('This AI operation was not prepared to propose work items');
  if (record.state !== 'completed' || record.result?.state !== 'completed')
    throw new Error(
      'This AI operation has no confirmed completed reply; inspect the original work',
    );
  if (record.continuationIssue || record.outputIssue || !record.output || record.output.incomplete)
    throw new Error('The original AI reply or its context is incomplete or cannot be verified');
  const messages = record.output.messages.filter(
    (message) => message.phase === 'final_answer' && /clinx-work-items/.test(message.text),
  );
  if (messages.length !== 1 || messages[0]!.truncated)
    throw new InvalidNativeWorkItemProposalError(
      'The AI reply has no single complete final work-item proposal; inspect the original reply',
    );
  const message = messages[0]!;
  let proposal: ReturnType<typeof parseWorkItemProposal>;
  try {
    proposal = parseWorkItemProposal(message.text);
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new InvalidNativeWorkItemProposalError(
        'The saved AI reply does not match the work-item proposal format; nothing was adopted',
        proposalIssues(error),
      );
    if (error instanceof Error)
      throw new InvalidNativeWorkItemProposalError(
        'The saved AI reply is not a complete work-item proposal; inspect the original reply',
      );
    throw error;
  }
  if (proposal.basisDigest !== record.request.input.expectedDigest)
    throw new Error('The proposal does not match the context prepared for this AI operation');
  return {
    proposal,
    rawReply: message.text,
    origin: {
      kind: 'native' as const,
      operation: source.operation,
      requestDigest: sha256(canonical(record.request)),
      outputDigest: record.result!.outputDigest!,
      messageId: message.id,
    },
  };
}

/** Validate the exact original artifact without scanning today's projects or
 * promoting a historical suggestion into a current plan. */
export async function readWorkItemProposalSource(root: string, task: string, value: unknown) {
  const source = workItemProposalSourceSchema.parse(value),
    loaded = await loadProposal(root, task, source);
  if (loaded.proposal.taskId !== task)
    throw new Error('The work-item proposal belongs to another task');
  return {
    taskId: task,
    ...loaded,
    proposalDigest: sha256(canonical({ proposal: loaded.proposal, origin: loaded.origin })),
  };
}

async function definition(root: string, task: string) {
  const workspace = await openWorkspace(root),
    original = await readJson(await boundedPath(workspace.root, `${taskPath(task)}/contract.json`)),
    parsed = validateTask(original, workspace.config);
  if (parsed.id !== task) throw new Error('Task ID does not match its directory');
  return {
    task: parsed,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
    sources: taskSources(workspace, parsed).map(({ id }) => ({ id })),
  };
}
function changes(previous: WorkItem[], next: WorkItem[]) {
  return {
    added: next
      .filter((item) => !previous.some((old) => old.id === item.id))
      .map((item) => item.id),
    removed: previous
      .filter((item) => !next.some((newItem) => newItem.id === item.id))
      .map((item) => item.id),
    changed: next
      .filter((item) =>
        previous.some((old) => old.id === item.id && canonical(old) !== canonical(item)),
      )
      .map((item) => item.id),
    orderChanged:
      canonical(previous.map((item) => item.id)) !== canonical(next.map((item) => item.id)),
  };
}

/** Candidate metadata does not imply that an operation produced a usable proposal. */
export async function workItemProposalCandidates(root: string, task: string) {
  const index = await hostWorkIndex(root, task);
  return {
    taskId: task,
    candidates: index.records
      .filter((entry) => entry.kind === 'browser' && entry.purpose === 'work-items')
      .map((entry) => ({
        operation: entry.id,
        createdAt: entry.createdAt,
        state: entry.state,
      })),
    issues: index.issues,
    truncated: index.truncated,
  };
}

/** Read and compare only. Invalid graph semantics remain editable until preview. */
export async function readWorkItemProposal(root: string, task: string, value: unknown) {
  const {
    taskId: _sourceTask,
    proposalDigest: _sourceDigest,
    ...loaded
  } = await readWorkItemProposalSource(root, task, value);
  const before = await definition(root, task);
  let current = false,
    issue: string | null = null;
  try {
    const context = await taskHandoff(root, task, { purpose: 'work-items', locale: 'en' });
    current = context.digest === loaded.proposal.basisDigest;
    if (!current)
      issue =
        'The task context changed since this proposal was prepared. Keep your edits and request a new proposal against the current context.';
  } catch (error) {
    issue = 'The current proposal context could not be checked: ' + String(error).slice(0, 2048);
  }
  const after = await definition(root, task);
  if (before.configDigest !== after.configDigest || before.contractDigest !== after.contractDigest)
    throw new Error('Task declarations changed since proposal inspection started; reload');
  const existing = after.task.workItems ?? [];
  return {
    ...loaded,
    current,
    issue,
    configDigest: after.configDigest,
    contractDigest: after.contractDigest,
    existing,
    sources: after.sources,
    scenarios: (after.task.scenarios ?? []).map(({ id, title }) => ({ id, title })),
    changes: changes(existing, loaded.proposal.workItems),
    proposalDigest: sha256(canonical({ proposal: loaded.proposal, origin: loaded.origin })),
  };
}

async function prepare(root: string, task: string, value: unknown) {
  const input = workItemProposalPreviewSchema.parse(value),
    inspected = await readWorkItemProposal(root, task, input.source);
  if (!inspected.current)
    throw new Error(inspected.issue ?? 'Proposal context changed since preparation; inspect again');
  const definitionInput = {
    expectedConfigDigest: inspected.configDigest,
    expectedContractDigest: inspected.contractDigest,
    reason:
      input.reason +
      '\nReviewed proposal: ' +
      inspected.proposalDigest +
      (inspected.origin.kind === 'native'
        ? '\nLocal AI operation: ' +
          inspected.origin.operation +
          '; output: ' +
          inspected.origin.outputDigest
        : '\nSource: pasted reply; external authorship is unverified.'),
    workItems: input.workItems,
  };
  const preview = await previewWorkItems(root, task, definitionInput);
  return {
    input,
    inspected,
    definitionInput,
    definitionPreview: preview,
    previewDigest: sha256(
      canonical({
        input,
        proposalDigest: inspected.proposalDigest,
        definitionPreview: preview.digest,
      }),
    ),
  };
}
export async function previewWorkItemProposal(root: string, task: string, value: unknown) {
  const prepared = await prepare(root, task, value);
  return {
    input: prepared.input,
    proposalDigest: prepared.inspected.proposalDigest,
    previewDigest: prepared.previewDigest,
    changes: prepared.definitionPreview.changes,
    workItems: prepared.definitionPreview.workItems,
    executed: false,
  };
}
export async function saveWorkItemProposal(root: string, task: string, value: unknown) {
  let committing = false;
  try {
    const { expectedProposalDigest, expectedPreviewDigest, ...input } =
        workItemProposalSaveSchema.parse(value),
      prepared = await prepare(root, task, input);
    if (expectedProposalDigest !== prepared.inspected.proposalDigest)
      throw new Error(
        'The proposal source changed since inspection; review the original reply again',
      );
    if (expectedPreviewDigest !== prepared.previewDigest)
      throw new Error('The edited proposal changed since preview; inspect again before saving');
    // Saving only revises declarations. It never starts work, records handoffs, or
    // chooses acceptance. A lost acknowledgement is reconciled by reading the
    // current declarations; this endpoint does not replay an earlier submission.
    return await saveWorkItems(
      root,
      task,
      {
        ...prepared.definitionInput,
        expectedPreviewDigest: prepared.definitionPreview.digest,
      },
      {
        adoption: workItemProposalAdoptionSchema.parse({
          version: 1,
          kind: 'clinx-work-item-adoption',
          taskId: task,
          proposal: prepared.inspected.proposal,
          rawReply: prepared.inspected.rawReply,
          origin: prepared.inspected.origin,
          adoptedWorkItems: prepared.input.workItems,
          reason: prepared.input.reason,
          proposalDigest: expectedProposalDigest,
          previewDigest: expectedPreviewDigest,
        }),
        preCommitGuard: async () => {
          // The task writer owns its lock here, before creating staging files.
          // This catches changes while acquiring the lock, without pretending to
          // atomically lock unrelated editors or the entire source working tree.
          await taskHandoff(root, task, {
            purpose: 'work-items',
            expectedDigest: prepared.inspected.proposal.basisDigest,
          });
          const current = await loadProposal(root, task, input.source);
          if (
            sha256(canonical({ proposal: current.proposal, origin: current.origin })) !==
              expectedProposalDigest ||
            current.rawReply !== prepared.inspected.rawReply
          )
            throw new Error(
              'The proposal source changed since inspection; review the original reply again',
            );
          committing = true;
        },
      },
    );
  } catch (error) {
    if (!committing) throw new WorkItemProposalNotRecordedError(error);
    throw error;
  }
}
