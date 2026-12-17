import { boundedPath, canonical, makePrivateDir, readJson, sha256, writeNew } from './files.js';
import { taskHandoffWithInspection } from './task-handoff.js';
import { readTaskDefinition, taskPath } from './task.js';
import { openWorkspace } from './workspace.js';
import { readWorkItemProposalSource } from './work-item-proposals.js';
import { readRequirementProposalSource } from './requirement-proposal-archive.js';
import {
  investigationInputPath as inputPath,
  readInvestigationInputRecord as inputRecord,
  investigationPreparation as preparation,
} from './investigation-inputs.js';
export { readInvestigationInput, readInvestigationPreparation } from './investigation-inputs.js';
import { readWorkItemAdoption } from './work-item-adoptions.js';
import { buildInvestigationFollowUp } from './investigation-followup.js';
import {
  assertInvestigationArchiveUnchanged,
  inspectInvestigationCitations,
  readInvestigationArchive,
  type InvestigationCitationState,
} from './investigation-archive.js';
import {
  investigationInputRecordSchema,
  investigationPrepareSchema,
  validateTask,
  type InvestigationInputRecord,
} from './schema.js';

const INPUT_BYTES = 1024 * 1024;
const CAPTURE_SCOPE_NOTE =
  'Only the original historical questions were saved. Current engineering context will be checked when preparing the AI investigation.';
/** Preserve original questions before investigation. This saves data only. Same
 * ID/request is idempotent; it never refreshes, adopts, or mutates its source. */
export async function prepareInvestigation(root: string, task: string, value: unknown) {
  const request = investigationPrepareSchema.parse(value),
    requestDigest = sha256(canonical(request));
  try {
    const existing = await inputRecord(root, task, request.id);
    if (existing.record.requestDigest !== requestDigest)
      throw new Error('Investigation input ID already exists with different request');
    return preparation(existing);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // Resolve the real task even when the source itself is a historical suggestion.
  const workspace = await openWorkspace(root),
    currentTask = validateTask(await readTaskDefinition(workspace, task), workspace.config);
  if (currentTask.id !== task) throw new Error('Task ID does not match its directory');
  let loaded: Pick<
    InvestigationInputRecord,
    'proposal' | 'rawReply' | 'origin' | 'proposalDigest' | 'sourceCurrent' | 'sourceIssue'
  >;
  if ('requirement' in request) {
    const inspected = await readRequirementProposalSource(root, task, request.requirement);
    if (inspected.proposalDigest !== request.expectedProposalDigest)
      throw new Error(
        'Requirement proposal source changed since inspection; inspect the original questions again',
      );
    loaded = {
      proposal: inspected.proposal,
      rawReply: inspected.rawReply,
      origin: inspected.origin,
      proposalDigest: inspected.proposalDigest,
      sourceCurrent: null,
      sourceIssue: CAPTURE_SCOPE_NOTE,
    };
  } else if ('source' in request) {
    const inspected = await readWorkItemProposalSource(root, task, request.source);
    if (inspected.proposalDigest !== request.expectedProposalDigest)
      throw new Error(
        'Proposal source changed since inspection; inspect the original questions again',
      );
    loaded = {
      proposal: inspected.proposal,
      rawReply: inspected.rawReply,
      origin: inspected.origin,
      proposalDigest: inspected.proposalDigest,
      sourceCurrent: null,
      sourceIssue: CAPTURE_SCOPE_NOTE,
    };
  } else {
    const inspected = await readWorkItemAdoption(root, task, {
      revision: request.adoption.revision,
    });
    if (
      !inspected.adoption ||
      !inspected.reference ||
      canonical(inspected.reference) !== canonical(request.adoption)
    )
      throw new Error('The selected adoption archive is unavailable or does not match its digest');
    const payload = inspected.adoption;
    const sourceIssue = [CAPTURE_SCOPE_NOTE, ...inspected.issues.map((issue) => issue.error)]
      .join('\n')
      .slice(0, 4096);
    loaded = {
      proposal: payload.proposal,
      rawReply: payload.rawReply,
      origin: payload.origin,
      proposalDigest: payload.proposalDigest,
      sourceCurrent: null,
      sourceIssue,
    };
  }
  if (!loaded.proposal.questions.length)
    throw new Error('This proposal has no questions to investigate');
  const record = investigationInputRecordSchema.parse({
    version: 1,
    kind: 'clinx-investigation-input',
    taskId: task,
    id: request.id,
    request,
    requestDigest,
    createdAt: new Date().toISOString(),
    ...loaded,
  });
  const bytes = `${JSON.stringify(record, null, 2)}\n`;
  if (Buffer.byteLength(bytes) > INPUT_BYTES)
    throw new Error('Investigation input exceeds the 1 MiB archive limit');
  await makePrivateDir(workspace.root, `.clinx/investigations/${task}/inputs`);
  try {
    await writeNew(await boundedPath(workspace.root, inputPath(task, request.id), true), bytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const saved = await inputRecord(workspace.root, task, request.id);
  if (saved.record.requestDigest !== requestDigest)
    throw new Error('Investigation input ID already exists with different request');
  return preparation(saved);
}

export { parseInvestigation } from './investigation-archive.js';

async function definition(root: string, task: string) {
  const workspace = await openWorkspace(root),
    original = await readJson(await boundedPath(workspace.root, `${taskPath(task)}/contract.json`)),
    contract = validateTask(original, workspace.config);
  if (contract.id !== task) throw new Error('Task ID does not match its directory');
  return {
    workspace,
    task: contract,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
  };
}
export type { InvestigationCitationState } from './investigation-archive.js';

/** Read one intact native answer and independently check the cited local bytes.
 * Hash matching is local coherence, never semantic truth or acceptance. */
export async function readInvestigation(root: string, task: string, operation: string) {
  const archive = await readInvestigationArchive(root, task, operation),
    { report, reportDigest, input } = archive,
    selector = archive.request.input;
  let current: 'current' | 'changed' | 'unavailable' = 'current',
    issue: string | null = null;
  let configDigest: string | null = null,
    contractDigest: string | null = null;
  let citations: InvestigationCitationState[] = [];
  let previous: Awaited<ReturnType<typeof taskHandoffWithInspection>>['previousInvestigation'];
  try {
    const before = await definition(root, task);
    configDigest = before.configDigest;
    contractDigest = before.contractDigest;
    citations = await inspectInvestigationCitations(before.workspace, before.task, report);
    const inspected = await taskHandoffWithInspection(root, task, {
      purpose: 'investigate',
      investigation: input.selection,
      ...(selector.investigationPrevious
        ? { investigationPrevious: selector.investigationPrevious }
        : {}),
      locale: 'en',
    });
    if (inspected.handoff.digest !== report.basisDigest) {
      current = 'changed';
      issue = 'The task or engineering context changed since this investigation was prepared';
    }
    const after = await definition(root, task);
    if (
      before.configDigest !== after.configDigest ||
      before.contractDigest !== after.contractDigest
    )
      throw new Error('Task declarations changed during investigation inspection');
    previous = inspected.previousInvestigation;
  } catch (error) {
    current = 'unavailable';
    issue = String(error).slice(0, 4096);
  }
  if (
    citations.length !==
    report.findings.reduce((count, finding) => count + finding.citations.length, 0)
  ) {
    for (const finding of report.findings)
      for (const citation of finding.citations)
        if (
          !citations.some(
            (item) =>
              item.questionIndex === finding.questionIndex &&
              canonical(item.citation) === canonical(citation),
          )
        )
          citations.push({
            questionIndex: finding.questionIndex,
            citation,
            state: 'unavailable',
            issue: 'The current context could not be read to check this citation',
          });
  }
  await assertInvestigationArchiveUnchanged(root, task, archive);
  return {
    taskId: task,
    operation,
    report,
    reportDigest,
    input: {
      selection: input.selection,
      questions: input.questions,
      proposal: input.proposal,
      origin: input.origin,
      sourceCurrent: input.sourceCurrent,
      sourceIssue: input.sourceIssue,
      recordPath: input.recordPath,
    },
    current,
    issue,
    citations,
    followUp: buildInvestigationFollowUp({
      report,
      reportDigest,
      input: input.selection,
      citations,
      ...(selector.investigationPrevious
        ? { previousReference: selector.investigationPrevious }
        : {}),
      ...(previous ? { previous } : {}),
      ...(current === 'unavailable' && issue ? { previousIssue: issue } : {}),
    }),
    configDigest,
    contractDigest,
  };
}
