import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { parseWorkItemProposal } from './work-item-adoptions.js';
import { parseRequirementProposal } from './requirement-proposal-archive.js';
import {
  investigationInputRecordSchema,
  investigationSelectionSchema,
  type InvestigationSelection,
} from './schema.js';

// Bounded immutable input reading only. No current handoff, project scan, model
// dispatch or task declaration mutation is reachable from this module's calls.
const INPUT_BYTES = 1024 * 1024;
export function investigationInputPath(task: string, id: string) {
  investigationInputRecordSchema.shape.taskId.parse(task);
  investigationSelectionSchema.shape.id.parse(id);
  return `.clinx/investigations/${task}/inputs/${id}.json`;
}
export async function readInvestigationInputRecord(root: string, task: string, id: string) {
  const path = await boundedPath(root, investigationInputPath(task, id)),
    bytes = await readBounded(path, INPUT_BYTES),
    record = investigationInputRecordSchema.parse(JSON.parse(bytes.toString('utf8'))),
    requirement = 'requirement' in record.request;
  if (
    (record.proposal.kind === 'clinx-requirement-proposal') !== requirement ||
    (requirement &&
      (record.origin.kind !== 'native' || !('continuationDigest' in record.origin))) ||
    (!requirement && 'continuationDigest' in record.origin)
  )
    throw new Error('Investigation input proposal kind does not match its source');
  const parsed = requirement
    ? parseRequirementProposal(record.rawReply)
    : parseWorkItemProposal(record.rawReply);
  if (
    record.id !== id ||
    record.taskId !== task ||
    record.request.id !== id ||
    record.proposal.taskId !== task ||
    record.requestDigest !== sha256(canonical(record.request)) ||
    record.proposalDigest !==
      sha256(canonical({ proposal: record.proposal, origin: record.origin })) ||
    canonical(parsed) !== canonical(record.proposal)
  )
    throw new Error('Investigation input identity, original text or digest mismatch');
  if ('requirement' in record.request) {
    if (
      record.request.expectedProposalDigest !== record.proposalDigest ||
      record.origin.kind !== 'native' ||
      record.request.requirement.operation !== record.origin.operation
    )
      throw new Error('Investigation input requirement source binding mismatch');
  } else if ('source' in record.request) {
    const source = record.request.source;
    if (
      record.request.expectedProposalDigest !== record.proposalDigest ||
      ('text' in source && (source.text !== record.rawReply || record.origin.kind !== 'pasted')) ||
      ('operation' in source &&
        (record.origin.kind !== 'native' || source.operation !== record.origin.operation))
    )
      throw new Error('Investigation input source binding mismatch');
  }
  if (!record.proposal.questions.length) throw new Error('Investigation input has no questions');
  if (!(await readBounded(path, INPUT_BYTES)).equals(bytes))
    throw new Error('Investigation input changed during inspection');
  return { record, selection: { id, digest: sha256(canonical(record)) } };
}
export function investigationPreparation(
  value: Awaited<ReturnType<typeof readInvestigationInputRecord>>,
) {
  const { record, selection } = value;
  return {
    selection,
    request: record.request,
    requestDigest: record.requestDigest,
    taskId: record.taskId,
    questionsCount: record.proposal.questions.length,
    sourceCurrent: record.sourceCurrent,
    sourceIssue: record.sourceIssue,
    executed: false as const,
  };
}

/** Recover only this explicit ID; never infer the latest input or resubmit it. */
export async function readInvestigationPreparation(root: string, task: string, id: string) {
  return investigationPreparation(await readInvestigationInputRecord(root, task, id));
}

/** Exact original input; its sourceCurrent describes preparation time only. */
export async function readInvestigationInput(
  root: string,
  task: string,
  value: InvestigationSelection,
) {
  const selection = investigationSelectionSchema.parse(value),
    saved = await readInvestigationInputRecord(root, task, selection.id);
  if (saved.selection.digest !== selection.digest)
    throw new Error('Investigation input changed since selection');
  return {
    ...saved.record,
    selection,
    questions: saved.record.proposal.questions,
    recordPath: investigationInputPath(task, selection.id),
  };
}
