import { lstat } from 'node:fs/promises';
import { canonical, readBounded, sha256 } from './files.js';
import { readHostTurn } from './host-turn-records.js';
import { readInvestigationInput } from './investigation-inputs.js';
import { isContextExcluded, resolveContextPolicy } from './context-policy.js';
import { readTaskDefinition } from './task.js';
import { openWorkspace, resolveFileRef, taskSources, type Workspace } from './workspace.js';
import { validateTask } from './schema.js';
import {
  investigationPreviousSchema,
  investigationReportSchema,
  investigationSelectionSchema,
  type InvestigationPrevious,
  type InvestigationReport,
  type InvestigationSelection,
  type TaskContract,
} from './schema.js';

const REPORT_BYTES = 256 * 1024;

/** Parse exactly one complete native investigation reply. This parser is kept
 * below the handoff layer so validating a previous report cannot recursively
 * construct another task handoff or infer a latest operation. */
export function parseInvestigation(text: string): InvestigationReport {
  if (Buffer.byteLength(text) > REPORT_BYTES)
    throw new Error('Investigation report exceeds the 256 KiB read limit');
  const trimmed = text.trim();
  let json = trimmed;
  if (!trimmed.startsWith('{')) {
    const match = trimmed.match(/^(`{3,})clinx-investigation[\t ]*\r?\n([\s\S]*?)\r?\n\1$/);
    if (!match) throw new Error('Use one complete clinx-investigation final JSON block');
    json = match[2]!;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('The investigation report is not complete JSON');
  }
  return investigationReportSchema.parse(parsed);
}

/**
 * Read one exact, completed investigation archive. This deliberately performs
 * archive integrity checks only; it does not inspect current source bytes or
 * claim the old report remains applicable. Callers that need current citation
 * status can use the full investigation review after this read.
 */
export async function readInvestigationArchive(root: string, task: string, operation: string) {
  const recorded = await readHostTurn(root, task, operation),
    selector = recorded.request.input;
  if (selector.purpose !== 'investigate' || !selector.investigation)
    throw new Error('The selected operation is not an investigation');
  if (
    recorded.state !== 'completed' ||
    recorded.result?.state !== 'completed' ||
    recorded.continuationIssue ||
    recorded.outputIssue ||
    !recorded.output ||
    recorded.output.incomplete ||
    !recorded.result?.outputDigest
  )
    throw new Error(
      [
        'The selected investigation has no intact confirmed completed reply',
        recorded.continuationIssue,
        recorded.outputIssue,
      ]
        .filter(Boolean)
        .join(': ')
        .slice(0, 8192),
    );
  const messages = recorded.output.messages.filter((message) => message.phase === 'final_answer');
  if (messages.length !== 1 || messages[0]!.truncated)
    throw new Error('The selected investigation needs exactly one complete final answer');
  const message = messages[0]!,
    report = parseInvestigation(message.text),
    input = await readInvestigationInput(root, task, selector.investigation);
  if (report.taskId !== task || report.basisDigest !== selector.expectedDigest)
    throw new Error('Investigation report does not match its task or prepared context');
  if (
    report.findings.length !== input.questions.length ||
    input.questions.some(
      (_question, index) => !report.findings.some((finding) => finding.questionIndex === index),
    )
  )
    throw new Error('Investigation report must cover every original question exactly once');
  const requestDigest = sha256(canonical(recorded.request)),
    reportDigest = sha256(
      canonical({
        operation,
        report,
        input: input.selection,
        requestDigest,
        outputDigest: recorded.result.outputDigest,
        messageId: message.id,
      }),
    );
  return {
    operation,
    reportDigest,
    report,
    input,
    request: recorded.request,
    result: recorded.result,
    outputDigest: recorded.result.outputDigest,
    requestDigest,
    continuationDigest: recorded.request.continuationDigest,
    messageId: message.id,
  };
}

/** Re-read only the selected archive, never a prior pointer or current handoff. */
export async function assertInvestigationArchiveUnchanged(
  root: string,
  task: string,
  archive: Awaited<ReturnType<typeof readInvestigationArchive>>,
) {
  const after = await readHostTurn(root, task, archive.operation);
  if (
    sha256(canonical(after.request)) !== archive.requestDigest ||
    after.state !== 'completed' ||
    canonical(after.result) !== canonical(archive.result) ||
    after.outputIssue ||
    after.continuationIssue
  )
    throw new Error('The investigation archive changed during inspection');
  await readInvestigationInput(root, task, archive.input.selection);
}

export type InvestigationCitationState = {
  questionIndex: number;
  citation: InvestigationReport['findings'][number]['citations'][number];
  state: 'current' | 'changed' | 'unavailable';
  issue: string | null;
};

/** Shared bounded citation inspection for review and follow-up context. Cached
 * failures preserve their reason for every use of the same resolved file. */
export async function inspectInvestigationCitations(
  workspace: Workspace,
  task: TaskContract,
  report: InvestigationReport,
): Promise<InvestigationCitationState[]> {
  const policy = await resolveContextPolicy(workspace, task),
    sourceIds = new Set(taskSources(workspace, task).map((source) => source.id)),
    citations: InvestigationCitationState[] = [],
    files = new Map<string, { digest?: string; issue?: string }>();
  let bytes = 0,
    fileCount = 0;
  for (const finding of report.findings)
    for (const citation of finding.citations) {
      const checked: InvestigationCitationState = {
        questionIndex: finding.questionIndex,
        citation,
        state: 'unavailable',
        issue: null,
      };
      try {
        if (citation.source && !sourceIds.has(citation.source))
          throw new Error('Citation source is outside the current task');
        const path = await resolveFileRef(workspace, citation);
        if (isContextExcluded(policy, path))
          throw new Error('Citation is excluded by the current context policy');
        let captured = files.get(path);
        if (!captured) {
          captured = {};
          files.set(path, captured);
          try {
            if (fileCount >= 128) throw new Error('Citation inspection exceeded 128 unique files');
            fileCount++;
            const before = await lstat(path, { bigint: true });
            if (!before.isFile()) throw new Error('Citation is not a regular file');
            if (before.size > BigInt(32 * 1024 * 1024 - bytes))
              throw new Error('Citation inspection exceeded the 32 MiB total byte budget');
            const content = await readBounded(
                path,
                Math.min(8 * 1024 * 1024, 32 * 1024 * 1024 - bytes),
              ),
              after = await lstat(path, { bigint: true });
            bytes += content.length;
            if (
              before.dev !== after.dev ||
              before.ino !== after.ino ||
              before.mtimeNs !== after.mtimeNs ||
              before.ctimeNs !== after.ctimeNs ||
              before.size !== after.size
            )
              throw new Error('Citation bytes changed during inspection');
            captured.digest = sha256(content);
          } catch (error) {
            captured.issue = String(error).slice(0, 2048);
          }
        }
        if (!captured.digest) {
          checked.issue = captured.issue || 'Citation bytes unavailable';
        } else {
          checked.state = captured.digest === citation.sha256 ? 'current' : 'changed';
          if (checked.state === 'changed')
            checked.issue = 'Cited file bytes changed since the report';
        }
      } catch (error) {
        checked.issue = String(error).slice(0, 2048);
      }
      citations.push(checked);
    }
  return citations;
}

/**
 * Resolve an explicitly selected previous investigation. The operation and
 * report digest must both match; no ordering or question-text heuristic is
 * accepted. The selection is checked against the new investigation's exact
 * immutable input. No ancestor pointer is followed.
 */
export async function readInvestigationPrevious(
  root: string,
  task: string,
  selection: InvestigationSelection,
  previous: InvestigationPrevious,
) {
  const selected = investigationSelectionSchema.parse(selection),
    reference = investigationPreviousSchema.parse(previous),
    archive = await readInvestigationArchive(root, task, reference.operation);
  if (canonical(archive.input.selection) !== canonical(selected))
    throw new Error('Previous investigation belongs to a different original question set');
  if (archive.reportDigest !== reference.reportDigest)
    throw new Error('Previous investigation report digest does not match the selected archive');

  // A prior report stays historical. Independently inspect its cited bytes now,
  // then recheck declarations and the exact archive after those bounded reads.
  const workspace = await openWorkspace(root),
    originalTask = await readTaskDefinition(workspace, task),
    taskDefinition = validateTask(originalTask, workspace.config);
  if (taskDefinition.id !== task) throw new Error('Task ID does not match its directory');
  const citations = await inspectInvestigationCitations(workspace, taskDefinition, archive.report),
    afterWorkspace = await openWorkspace(root),
    afterTask = await readTaskDefinition(afterWorkspace, task);
  if (
    canonical(workspace.config) !== canonical(afterWorkspace.config) ||
    canonical(originalTask) !== canonical(afterTask)
  )
    throw new Error('Task declarations changed during investigation inspection');
  await assertInvestigationArchiveUnchanged(root, task, archive);
  return {
    selection: reference,
    operation: archive.operation,
    reportDigest: archive.reportDigest,
    input: archive.input.selection,
    recordPath: archive.input.recordPath,
    requestDigest: archive.requestDigest,
    outputDigest: archive.outputDigest,
    continuationDigest: archive.continuationDigest,
    messageId: archive.messageId,
    report: archive.report,
    citations,
  };
}
