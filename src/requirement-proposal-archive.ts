import { canonical, sha256 } from './files.js';
import { readHostTurn } from './host-turn-records.js';
import {
  requirementProposalSchema,
  requirementProposalSourceSchema,
  type RequirementProposal,
} from './schema.js';

const PROPOSAL_BYTES = 256 * 1024;

/** Strict original-data parser below the handoff/investigation-input layers.
 * It does not infer a proposal from prose or discard extra final answers. */
export function parseRequirementProposal(text: string): RequirementProposal {
  if (Buffer.byteLength(text) > PROPOSAL_BYTES)
    throw new Error('Requirement proposal exceeds the 256 KiB read limit');
  const trimmed = text.trim();
  let json = trimmed;
  if (!trimmed.startsWith('{')) {
    const match = trimmed.match(/^(`{3,})clinx-requirement-proposal[\t ]*\r?\n([\s\S]*?)\r?\n\1$/);
    if (!match) throw new Error('Use one complete clinx-requirement-proposal final JSON block');
    json = match[2]!;
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('The requirement proposal is not complete JSON');
  }
  return requirementProposalSchema.parse(value);
}

/** Archive integrity only. The selected original remains historical until its
 * current task, source bytes and saved decisions are independently inspected. */
export async function readRequirementProposalSource(root: string, task: string, value: unknown) {
  const source = requirementProposalSourceSchema.parse(value),
    record = await readHostTurn(root, task, source.operation),
    input = record.request.input;
  if (input.purpose !== 'requirement')
    throw new Error('The selected operation was not prepared to understand the requirement');
  if (
    record.state !== 'completed' ||
    record.result?.state !== 'completed' ||
    record.continuationIssue ||
    record.outputIssue ||
    !record.output ||
    record.output.incomplete ||
    !record.result?.outputDigest
  )
    throw new Error('The requirement operation has no intact confirmed completed reply');
  const messages = record.output.messages.filter((message) => message.phase === 'final_answer');
  if (messages.length !== 1 || messages[0]!.truncated)
    throw new Error('The requirement proposal needs exactly one complete final answer');
  const message = messages[0]!,
    proposal = parseRequirementProposal(message.text);
  if (proposal.taskId !== task || proposal.basisDigest !== input.expectedDigest)
    throw new Error('The requirement proposal does not match its task or prepared context');
  const origin = {
    kind: 'native' as const,
    operation: source.operation,
    requestDigest: sha256(canonical(record.request)),
    outputDigest: record.result.outputDigest,
    continuationDigest: record.request.continuationDigest,
    messageId: message.id,
  };
  return {
    taskId: task,
    operation: source.operation,
    proposal,
    rawReply: message.text,
    origin,
    proposalDigest: sha256(canonical({ proposal, origin })),
    request: record.request,
    result: record.result,
  };
}

export async function assertRequirementProposalUnchanged(
  root: string,
  task: string,
  original: Awaited<ReturnType<typeof readRequirementProposalSource>>,
) {
  const after = await readRequirementProposalSource(root, task, {
    operation: original.operation,
  });
  if (
    after.proposalDigest !== original.proposalDigest ||
    after.rawReply !== original.rawReply ||
    canonical(after.result) !== canonical(original.result)
  )
    throw new Error('The requirement proposal archive changed during inspection');
}
