import { randomUUID } from 'node:crypto';
import { boundedPath, canonical, readJson, sha256 } from './files.js';
import { openWorkspace } from './workspace.js';
import {
  readRequirementRevision,
  requirementAdoptionTask,
  requirementProposalDeclarations,
  reviseTask,
  taskPath,
} from './task.js';
import { readRequirementProposal } from './requirement-proposals.js';
import { readRequirementProposalSource } from './requirement-proposal-archive.js';
import {
  requirementAdoptionPreviewSchema,
  requirementAdoptionSaveSchema,
  requirementProposalAdoptionSchema,
  taskRevisionIdSchema,
  validateTask,
  type TaskContract,
} from './schema.js';

const reason = 'Adopt the reviewed requirement proposal while preserving existing task authority.';

function differences(previous: TaskContract, next: TaskContract) {
  const fields = [
    'title',
    'outcome',
    'scope',
    'invariants',
    'nonGoals',
    'defaultClaim',
    'claims',
    'obligations',
    'scenarios',
  ] as const;
  return fields
    .filter((field) => canonical(previous[field] ?? null) !== canonical(next[field] ?? null))
    .map((field) => ({ field, before: previous[field] ?? null, after: next[field] ?? null }));
}

async function prepare(root: string, taskId: string, value: unknown) {
  const input = requirementAdoptionPreviewSchema.parse(value),
    inspected = await readRequirementProposal(root, taskId, input.source);
  if (inspected.current !== 'current')
    throw new Error(
      inspected.issue ??
        'Requirement proposal is not current; investigate the current sources first',
    );
  if (inspected.proposal.questions.length)
    throw new Error(
      'This proposal still has unresolved questions. Continue system investigation and prepare an updated proposal before adoption; no answers were selected.',
    );
  const workspace = await openWorkspace(root),
    original = await readJson(
      await boundedPath(workspace.root, `${taskPath(taskId)}/contract.json`),
    ),
    previous = validateTask(original, workspace.config),
    configDigest = sha256(canonical(workspace.config)),
    contractDigest = sha256(canonical(original));
  if (previous.id !== taskId) throw new Error('Task ID does not match its directory');
  if (configDigest !== inspected.configDigest || contractDigest !== inspected.contractDigest)
    throw new Error(
      'Task or workspace changed during requirement preview; read the proposal again',
    );
  const adopted = requirementProposalDeclarations(inspected.proposal),
    candidate = validateTask(requirementAdoptionTask(previous, adopted), workspace.config),
    previewDigest = sha256(
      canonical({
        version: 1,
        taskId,
        input,
        proposalDigest: inspected.proposalDigest,
        configDigest,
        contractDigest,
        adopted,
        candidate,
        citations: inspected.citations,
        decisionReferences: inspected.decisionReferences,
      }),
    );
  return {
    input,
    inspected,
    workspace,
    previous,
    adopted,
    candidate,
    configDigest,
    contractDigest,
    previewDigest,
  };
}

/** Read-only semantic preview. The allocated locator has no on-disk reservation
 * until save; clients retain the returned exact input before their one write. */
export async function previewRequirementAdoption(root: string, taskId: string, value: unknown) {
  const p = await prepare(root, taskId, value),
    submission = taskRevisionIdSchema.parse(
      `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`,
    ),
    saveInput = requirementAdoptionSaveSchema.parse({
      ...p.input,
      submission,
      expectedProposalDigest: p.inspected.proposalDigest,
      expectedPreviewDigest: p.previewDigest,
    });
  return {
    taskId,
    input: p.input,
    submission,
    saveInput,
    requestDigest: sha256(canonical(saveInput)),
    proposalDigest: p.inspected.proposalDigest,
    previewDigest: p.previewDigest,
    configDigest: p.configDigest,
    contractDigest: p.contractDigest,
    changes: differences(p.previous, p.candidate),
    candidate: p.candidate,
    adopted: p.adopted,
    preserved: {
      mode: p.candidate.mode,
      authority: p.candidate.authority,
      sources: p.candidate.sources ?? null,
    },
    executed: false,
  };
}

/** Exact recovery only. Missing files do not prove a write was never attempted,
 * and a history file alone never proves contract replacement. */
export async function readRequirementSubmission(root: string, taskId: string, value: string) {
  const submission = taskRevisionIdSchema.parse(value);
  let requestDigest: string | null = null;
  try {
    const local = await readRequirementRevision(root, taskId, submission),
      adoption = local.record?.requirementAdoption.payload ?? null;
    requestDigest = adoption?.requestDigest ?? null;
    if (adoption) {
      const source = await readRequirementProposalSource(root, taskId, adoption.source);
      if (
        source.proposalDigest !== adoption.proposalDigest ||
        canonical(source.proposal) !== canonical(adoption.proposal) ||
        canonical(source.origin) !== canonical(adoption.origin) ||
        source.rawReply !== adoption.rawReply
      )
        throw new Error(
          'The original requirement proposal no longer matches this submission archive',
        );
      const after = await readRequirementRevision(root, taskId, submission);
      if (
        after.state !== local.state ||
        after.contractDigest !== local.contractDigest ||
        canonical(after.record) !== canonical(local.record)
      )
        throw new Error('Requirement submission changed during recovery; read it again');
    }
    return {
      taskId,
      submission,
      state: local.state,
      saved: local.state === 'saved',
      requestDigest,
      adoption,
      reference: local.record
        ? { revision: submission, digest: local.record.requirementAdoption.digest }
        : null,
      contractDigest: local.contractDigest,
      issue: local.issue,
      executed: false,
    };
  } catch (error) {
    return {
      taskId,
      submission,
      state: 'unavailable' as const,
      saved: false,
      requestDigest,
      adoption: null,
      reference: null,
      contractDigest: null,
      issue: String(error).slice(0, 2048),
      executed: false,
    };
  }
}

/** This is one declaration transaction, never an implementation or acceptance
 * action. Existing submission evidence is recovered without reapplying a plan. */
export async function saveRequirementAdoption(root: string, taskId: string, value: unknown) {
  const input = requirementAdoptionSaveSchema.parse(value),
    requestDigest = sha256(canonical(input));
  const recover = async () => {
    const saved = await readRequirementSubmission(root, taskId, input.submission);
    if (saved.requestDigest !== null && saved.requestDigest !== requestDigest)
      throw new Error('Requirement submission identity already exists with different content');
    return saved;
  };
  const existing = await recover();
  if (existing.state !== 'absent') return existing;
  try {
    const p = await prepare(root, taskId, { source: input.source });
    if (p.inspected.proposalDigest !== input.expectedProposalDigest)
      throw new Error(
        'Requirement proposal changed since inspection; read its original source again',
      );
    if (p.previewDigest !== input.expectedPreviewDigest)
      throw new Error(
        'Requirement adoption changed since preview; inspect the current proposal again',
      );
    const adoption = requirementProposalAdoptionSchema.parse({
      version: 1,
      kind: 'clinx-requirement-adoption',
      taskId,
      submission: input.submission,
      requestDigest,
      source: input.source,
      origin: p.inspected.origin,
      proposal: p.inspected.proposal,
      rawReply: p.inspected.rawReply,
      proposalDigest: input.expectedProposalDigest,
      previewDigest: input.expectedPreviewDigest,
      adopted: p.adopted,
    });
    await reviseTask(p.workspace, taskId, p.candidate, reason, {
      expectedConfigDigest: p.configDigest,
      expectedContractDigest: p.contractDigest,
      requirementAdoption: adoption,
      preCommitGuard: async () => {
        const current = await prepare(root, taskId, { source: input.source });
        if (
          current.previewDigest !== p.previewDigest ||
          current.inspected.rawReply !== p.inspected.rawReply
        )
          throw new Error(
            'Requirement proposal or its sources changed before commit; no adoption was applied',
          );
      },
    });
  } catch (error) {
    // A lost response or competing identical save may already have published
    // this exact locator. Inspection is safe; a second contract write is not.
    const recovered = await recover();
    if (recovered.state !== 'absent') return recovered;
    throw error;
  }
  return recover();
}
