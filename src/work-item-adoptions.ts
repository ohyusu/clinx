import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { readHostTurn } from './host-turn-records.js';
import {
  parseTask,
  taskRevisionIdSchema,
  workItemAdoptionRevisionSchema,
  workItemProposalSchema,
  type WorkItemAdoptionReference,
  type WorkItemProposalAdoption,
} from './schema.js';

const MAX_TEXT_BYTES = 256 * 1024;

/** A proposal is untrusted structured text, never a command or a verified plan. */
export function parseWorkItemProposal(text: string) {
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES)
    throw new Error('The proposal reply exceeds the 256 KiB read limit');
  const trimmed = text.trim();
  let json = trimmed;
  if (!trimmed.startsWith('{')) {
    const blocks = [
      ...trimmed.matchAll(/^(`{3,})clinx-work-items[\t ]*\r?\n([\s\S]*?)^\1[\t ]*$/gm),
    ];
    const openings = [...trimmed.matchAll(/^`{3,}clinx-work-items[\t ]*$/gm)];
    if (blocks.length !== 1 || openings.length !== 1)
      throw new Error('Use exactly one complete clinx-work-items proposal block from the AI reply');
    json = blocks[0]![2]!;
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('The work-item proposal is not complete JSON; inspect the original AI reply');
  }
  return workItemProposalSchema.parse(value);
}

export interface WorkItemAdoptionRead {
  taskId: string;
  reference: WorkItemAdoptionReference | null;
  recordDigest: string | null;
  adoption: WorkItemProposalAdoption | null;
  declarationMatch: 'matches' | 'changed' | null;
  issues: { path: string; error: string }[];
}

/** Only an explicit contract reference identifies a current adoption. An exact
 * historical selection remains inspectable, but is never inferred as current.
 * This is local-file coherence, not attestation against a workspace writer. */
export async function readWorkItemAdoption(
  root: string,
  taskId: string,
  selection?: { revision: string },
): Promise<WorkItemAdoptionRead> {
  workItemProposalSchema.shape.taskId.parse(taskId);
  const selected = selection ? taskRevisionIdSchema.parse(selection.revision) : undefined;
  const result: WorkItemAdoptionRead = {
    taskId,
    reference: null,
    recordDigest: null,
    adoption: null,
    declarationMatch: null,
    issues: [],
  };
  const folder = `clinx/tasks/${taskId}`,
    contractPath = `${folder}/contract.json`;
  const issue = (path: string, error: unknown) => {
    result.issues.push({ path, error: String(error).slice(0, 2048) });
  };
  let original: Buffer, task: ReturnType<typeof parseTask>;
  try {
    original = await readBounded(await boundedPath(root, contractPath));
    task = parseTask(JSON.parse(original.toString('utf8')));
    if (task.id !== taskId) throw new Error('Task ID does not match its directory');
  } catch (error) {
    issue(contractPath, error);
    return result;
  }
  result.reference = task.workItemAdoption ?? null;
  const revision = selected ?? result.reference?.revision;
  if (!revision) return result;
  const recordPath = `${folder}/revisions/${revision}.json`;
  let recordBytes: Buffer | undefined;
  try {
    // Full archives are read exactly, with the existing 8 MiB file bound. They
    // never consume the 256 KiB task-history response budget as inline payloads.
    recordBytes = await readBounded(await boundedPath(root, recordPath));
    result.recordDigest = sha256(recordBytes);
    const record = workItemAdoptionRevisionSchema.parse(JSON.parse(recordBytes.toString('utf8')));
    const payload = record.workItemAdoption.payload;
    if (
      record.taskId !== taskId ||
      record.revision !== revision ||
      payload.taskId !== taskId ||
      payload.proposal.taskId !== taskId ||
      parseTask(record.previous).id !== taskId ||
      record.previousContractDigest !== sha256(canonical(record.previous)) ||
      record.workItemAdoption.digest !== sha256(canonical(payload)) ||
      payload.proposalDigest !==
        sha256(canonical({ proposal: payload.proposal, origin: payload.origin })) ||
      canonical(parseWorkItemProposal(payload.rawReply)) !== canonical(payload.proposal)
    )
      throw new Error('Work-item adoption identity, content or digest mismatch');
    // Validate the saved graph independently of today's workspace configuration.
    const previous = parseTask(record.previous),
      { workItems: _oldItems, ...retained } = previous;
    parseTask({
      ...retained,
      ...(payload.adoptedWorkItems.length ? { workItems: payload.adoptedWorkItems } : {}),
    });
    const reference = { revision, digest: record.workItemAdoption.digest };
    if (selected) result.reference = reference;
    if (
      task.workItemAdoption?.revision === revision &&
      task.workItemAdoption.digest !== reference.digest
    )
      throw new Error('The task adoption reference does not match its archive');
    const referenced =
      task.workItemAdoption?.revision === revision &&
      task.workItemAdoption.digest === reference.digest;
    if (!referenced)
      issue(
        recordPath,
        'This archived suggestion is not selected by the current task; adoption is not inferred.',
      );
    result.adoption = payload;
    result.declarationMatch =
      canonical(task.workItems ?? []) === canonical(payload.adoptedWorkItems)
        ? 'matches'
        : 'changed';
    if (payload.origin.kind === 'native') {
      const origin = payload.origin;
      try {
        const operation = await readHostTurn(root, taskId, origin.operation);
        const messages = operation.output?.messages.filter(
          (message) => message.phase === 'final_answer' && /clinx-work-items/.test(message.text),
        );
        if (
          operation.request.input.purpose !== 'work-items' ||
          operation.state !== 'completed' ||
          operation.result?.state !== 'completed' ||
          operation.continuationIssue ||
          operation.outputIssue ||
          operation.output?.incomplete ||
          sha256(canonical(operation.request)) !== origin.requestDigest ||
          operation.result?.outputDigest !== origin.outputDigest ||
          operation.request.input.expectedDigest !== payload.proposal.basisDigest ||
          messages?.length !== 1 ||
          messages[0]?.id !== origin.messageId ||
          messages[0]?.truncated ||
          messages[0]?.text !== payload.rawReply
        )
          throw new Error('The saved native source no longer matches the selected local operation');
      } catch (error) {
        issue(`.clinx/browser-host-operations/${taskId}/${origin.operation}`, error);
      }
    }
  } catch (error) {
    result.adoption = null;
    result.declarationMatch = null;
    issue(recordPath, error);
  }
  if (recordBytes) {
    try {
      if (!(await readBounded(await boundedPath(root, recordPath))).equals(recordBytes))
        throw new Error('The adoption archive changed during inspection; read again');
    } catch (error) {
      result.adoption = null;
      result.declarationMatch = null;
      issue(recordPath, error);
    }
  }
  try {
    if (!(await readBounded(await boundedPath(root, contractPath))).equals(original))
      throw new Error('Task declarations changed during adoption inspection; read again');
  } catch (error) {
    result.adoption = null;
    result.declarationMatch = null;
    issue(contractPath, error);
  }
  return result;
}
