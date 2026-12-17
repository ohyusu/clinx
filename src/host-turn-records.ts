import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { taskPath } from './task.js';
import { HOST_TURN_OUTPUT_BYTES, parseHostTurnResult } from './host-turn-output.js';
import { readHostApprovals } from './host-turn-approvals.js';
import { readHostTurnRecovery, hostTurnRecordDigest } from './host-turn-recovery.js';
import {
  hostTurnRequestSchema,
  hostTurnResultSchema,
  hostTurnAckSchema,
  hostTurnOutputSchema,
  type HostTurnOutput,
} from './schema.js';

/** Reads local operation records only. This module never connects to a host,
 * generates a task handoff, executes a turn, or opens a host-reported path. */
export const hostTurnNote =
  'This connection observes one explicitly selected native host. An unloaded existing session requires explicit permission to attach; attachment is not a work turn or proof of ownership. Other clients may race after inspection; native turn/start can steer an active turn. Use a session dedicated to this task and avoid simultaneous native input. A turn ending is not delivery acceptance. Missing/unknown results are never resubmitted. Closing review disconnects this client without stopping the host or automatically interrupting its turn.';
export function hostTurnPath(task: string, id: string) {
  taskPath(task);
  z.string()
    .uuid()
    .regex(/^[a-f0-9-]+$/)
    .parse(id);
  return `.clinx/browser-host-operations/${task}/${id}`;
}
async function read(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 256 * 1024)).toString('utf8'),
  ) as unknown;
}
export async function readHostTurn(root: string, task: string, id: string) {
  const path = hostTurnPath(task, id),
    request = hostTurnRequestSchema.parse(await read(root, `${path}/request.json`));
  if (request.taskId !== task || request.input.id !== id)
    throw new Error('Host turn request identity mismatch');
  const digest = sha256(canonical(request));
  let result: z.infer<typeof hostTurnResultSchema> | null = null,
    ack = null,
    continuationIssue: string | null = null,
    outputMetadataIssue: string | null = null,
    resultDigest: string | null = null;
  try {
    const original = await read(root, `${path}/result.json`);
    resultDigest = hostTurnRecordDigest(original);
    const parsed = parseHostTurnResult(original);
    result = parsed.result;
    outputMetadataIssue = parsed.outputIssue;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  try {
    ack = hostTurnAckSchema.parse(await read(root, `${path}/ack.json`));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  if (result && (result.requestDigest !== digest || result.id !== id || result.taskId !== task))
    throw new Error('Host turn result binding mismatch');
  if (ack && (ack.requestDigest !== digest || (result?.turn && result.turn !== ack.turn)))
    throw new Error('Host turn acknowledgement binding mismatch');
  try {
    if (
      sha256(await readBounded(await boundedPath(root, `${path}/continuation.md`), 256 * 1024)) !==
      request.continuationDigest
    )
      throw new Error('Continuation content changed');
  } catch (e) {
    continuationIssue = String(e);
  }
  let output: HostTurnOutput | null = null,
    outputIssue = outputMetadataIssue ?? result?.outputIssue ?? null;
  // An orphan output is not a committed archive. Never load it without a result
  // binding; output corruption does not invalidate the execution result.
  if (result?.outputDigest) {
    try {
      const bytes = await readBounded(
        await boundedPath(root, `${path}/output.json`),
        HOST_TURN_OUTPUT_BYTES,
      );
      if (sha256(bytes) !== result.outputDigest) throw new Error('Host output digest mismatch');
      const candidate = hostTurnOutputSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (
        candidate.id !== id ||
        candidate.taskId !== task ||
        candidate.requestDigest !== digest ||
        candidate.threadId !== request.input.session ||
        candidate.turnId !== result.turn
      )
        throw new Error('Host output identity mismatch');
      output = candidate;
    } catch (error) {
      outputIssue = `Host output unavailable: ${String(error)}`.slice(0, 8192);
    }
  }
  const recoveryBinding = {
    id,
    taskId: task,
    requestDigest: digest,
    ackDigest: hostTurnRecordDigest(ack),
    resultDigest,
    socket: request.socket,
    threadId: request.input.session,
    turnId: ack?.turn ?? result?.turn ?? null,
    cwd: request.cwd,
  };
  const recovery = await readHostTurnRecovery(root, path, recoveryBinding, result?.state ?? null);
  return {
    request,
    requestDigest: digest,
    result,
    recoveryBinding,
    ...recovery,
    turn: result?.turn ?? ack?.turn ?? null,
    state: recovery.nativeRecoveryIssue
      ? ('unknown' as const)
      : (recovery.nativeRecovery?.state ?? result?.state ?? 'unknown'),
    continuationIssue,
    output,
    outputIssue,
    outputSource: output ? ('archive' as const) : ('unavailable' as const),
    approvalHistory: await readHostApprovals(
      root,
      path,
      request,
      result?.turn ?? ack?.turn ?? null,
    ),
    note: hostTurnNote,
  };
}
