import type { z } from 'zod';
import { runBounded } from '../runner.js';
import { HostProtocol } from './hosts.js';
import { executionStatus, Lease, readCodexReference } from './ledger.js';
import {
  executionBinding,
  directoryGrant,
  retainedTurnSchema,
  hash,
  previewExecution,
  requestIdentity,
  type ExecutionInput,
  type ExecutionResult,
} from './model.js';

export { executionHosts } from './hosts.js';
export {
  executionHistory,
  executionStatus,
  listExecutions,
  answerExecution,
  cancelExecution,
  releaseExecution,
} from './ledger.js';
export {
  executionInputSchema,
  executionSchemas,
  previewExecution,
  type ExecutionInput,
  type ExecutionResult,
  type ExecutionState,
  type ExecutionSummary,
} from './model.js';

export type ExecutionOptions = {
  signal?: AbortSignal;
  onProgress?: (record: ExecutionResult) => void;
  /** Synchronous check for revocation in the embedding authority. Failure stops this operation. */
  authorized?: () => boolean;
  /** An adapter can retain the resource quarantine when local exit does not settle a remote operation. */
  effectsUnconfirmed?: (result: Pick<ExecutionResult, 'state' | 'exitCode'>) => boolean;
};
export function bindingDigest(binding: ReturnType<typeof previewExecution>['binding']) {
  const { inputs: _, ...persistent } = binding;
  return hash(persistent);
}
export async function execute(
  scope: string,
  workId: string,
  input: ExecutionInput,
  approvedDigest: string,
  options: ExecutionOptions = {},
): Promise<ExecutionResult> {
  const { request, requestDigest } = requestIdentity(workId, input);
  const lease = new Lease(scope, workId, request, requestDigest, approvedDigest);
  try {
    const previous = lease.existing();
    if (previous) return previous;
    const preview = previewExecution(scope, workId, request);
    if (preview.digest !== approvedDigest)
      throw Error(
        'Request, working directory, executable or selected inputs changed. Review a new preview.',
      );
    const permitted = () => {
      if (request.expiresAt !== undefined && Date.now() >= request.expiresAt) return false;
      if (options.authorized && options.authorized() !== true) return false;
      if (!preview.additional) return true;
      try {
        return hash(directoryGrant(scope, request)) === hash(preview.additional);
      } catch {
        return false;
      }
    };
    if (!permitted()) throw Error('Execution authority expired or withdrawn');
    const retry = lease.reserve(preview.binding.cwd, bindingDigest(preview.binding));
    if (retry) return retry;
    const abort = new AbortController();
    const notify = (record: ExecutionResult) => {
      try {
        options.onProgress?.(structuredClone(record));
      } catch {
        /* Presentation cannot grant or revoke authority. */
      }
    };
    const protocol = new HostProtocol(
      { ...request, cwd: preview.binding.cwd },
      {
        progress: (...args) => notify(lease.progress(...args)),
        ask: (...args) => notify(lease.ask(...args)),
      },
    );
    let lost = false,
      answered: string | undefined;
    const check = () => {
      try {
        if (!permitted()) {
          abort.abort();
          return;
        }
        const current = lease.pulse();
        if (current.stopRequested) {
          abort.abort();
          return;
        }
        const question = current.question;
        if (question?.claimed && question.decision && answered !== question.digest) {
          answered = question.digest;
          protocol.answer(question.decision);
          notify(current);
        }
      } catch {
        lost = true;
        abort.abort();
      }
    };
    const signal = options.signal ? AbortSignal.any([abort.signal, options.signal]) : abort.signal;
    const timer = setInterval(check, 100);
    try {
      // No lock is retained across a process call. Recheck pinned files after reservation.
      let unchanged = false;
      try {
        unchanged = previewExecution(scope, workId, request).digest === approvedDigest;
      } catch {
        /* rejected below */
      }
      if (!unchanged)
        return lease.finish({
          exitCode: null,
          signal: null,
          state: 'failed',
          reason: 'Input changed before dispatch',
          stdout: '',
          stderr: '',
          bytes: 0,
        });
      check();
      const transport = protocol.transport();
      const raw = await runBounded({
        executable: preview.binding.executable,
        cwd: preview.binding.cwd,
        signal,
        timeoutMs: request.timeoutMs,
        env: {
          ...process.env,
          CLINX_WORK_ID: workId,
          CLINX_EXECUTION_ID: request.id,
          CLINX_RUN_KEY: approvedDigest,
        },
        maxOutputBytes: request.maxOutputBytes,
        ...transport,
        onStart(channel) {
          if (transport.onStart) transport.onStart(channel);
          else {
            notify(lease.progress('started'));
            if (request.stdin) channel.send(request.stdin);
            channel.end();
          }
        },
      });
      const outcome = protocol.result(raw);
      if (options.effectsUnconfirmed?.({ state: outcome.state, exitCode: outcome.exitCode })) {
        outcome.state = 'unknown';
        outcome.reason =
          'External effects are unresolved. Check the original operation before releasing resources.';
      }
      if (lost) {
        outcome.state = 'unknown';
        outcome.reason = 'Original execution lease or authority check lost';
      }
      const finished = lease.finish(outcome);
      notify(finished);
      return finished;
    } catch (error) {
      const current = executionStatus(scope, workId, request.id);
      if (current?.state === 'unknown') return current;
      lease.finish({
        exitCode: null,
        signal: null,
        state: 'unknown',
        reason: 'Dispatch or result persistence interrupted',
        stdout: '',
        stderr: '',
        bytes: 0,
      });
      throw error;
    } finally {
      clearInterval(timer);
    }
  } finally {
    lease.close();
  }
}

export type RetainedTurn = z.infer<typeof retainedTurnSchema>;

/** Only the trusted caller supplies the approved executable and directory.
 * Neither a host prompt nor the original input files are needed for a read. */
export async function inspectRetainedTurn(scope: string, ref: RetainedTurn, signal?: AbortSignal) {
  return inspect(scope, retainedTurnSchema.parse(ref), signal);
}

/** Query the original thread without submitting a turn. Never replace local evidence with this read. */
export async function inspectOriginalTurn(
  scope: string,
  workId: string,
  input: ExecutionInput,
  approvedDigest: string,
  options: Pick<ExecutionOptions, 'signal'> = {},
) {
  const { request, requestDigest } = requestIdentity(workId, input);
  if (request.host !== 'codex') throw Error('No original Codex turn reference to query');
  const { id, cwd, executable, timeoutMs, maxOutputBytes } = request;
  const { session, turn } = readCodexReference(scope, workId, id, approvedDigest, requestDigest);
  return inspect(
    scope,
    {
      workId,
      id,
      digest: approvedDigest,
      revision: request.targetRevision ?? null,
      session,
      turn,
      cwd,
      executable,
      timeoutMs,
      maxOutputBytes,
    },
    options.signal,
    requestDigest,
  );
}
async function inspect(
  scope: string,
  ref: Omit<RetainedTurn, 'revision'> & { revision: string | null },
  signal?: AbortSignal,
  requestDigest?: string,
) {
  const { workId, id, digest, session, turn } = ref;
  const verify = () => {
    const original = readCodexReference(scope, workId, id, digest, requestDigest);
    if (
      original.revision !== ref.revision ||
      original.session !== session ||
      original.turn !== turn
    )
      throw Error('Original turn reference changed');
    const binding = executionBinding(scope, {
      cwd: ref.cwd,
      executable: ref.executable,
      inputs: [],
    });
    if (original.binding !== bindingDigest(binding))
      throw Error('Original executable or working directory changed');
    return { binding, recorded: original.state };
  };
  const { binding, recorded } = verify();
  const host = new HostProtocol(
    { host: 'codex', cwd: binding.cwd, args: [] },
    {
      progress() {},
      ask() {
        throw Error('No approvals while reading history');
      },
    },
    { session, turn },
  );
  const raw = await runBounded({
    executable: binding.executable,
    cwd: binding.cwd,
    timeoutMs: Math.min(ref.timeoutMs, 15000),
    maxOutputBytes: ref.maxOutputBytes,
    ...(signal && { signal }),
    ...host.transport(),
  });
  const observed = host.result(raw);
  const read = observed.state === 'completed' ? host.readback() : undefined;
  verify();
  return {
    workId,
    id,
    session,
    turn,
    recorded,
    queryState: observed.state,
    hostState: read?.state ?? ('unknown' as const),
    latest: read?.latest ?? false,
    idle: read?.idle ?? false,
    reason: observed.reason,
  };
}
