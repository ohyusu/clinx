import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { canonical, sha256 } from './files.js';
import { hostSourceBinding } from './host-sessions.js';
import { previewReviewExecution, type reviewExecutions } from './review-execution.js';
import { delivery } from './delivery.js';
import { verificationWork } from './work-verification.js';
import {
  feedbackRepairVerificationSelectionSchema,
  hostTurnRequestSchema,
  reviewExecutionInputSchema,
  type DeliverySnapshot,
  type FeedbackRepairRequest,
  type FeedbackRepairVerificationSelection,
} from './schema.js';

type Executions = ReturnType<typeof reviewExecutions>;
type HostTurnRequest = z.infer<typeof hostTurnRequestSchema>;
export type RepairVerificationConnection = {
  enabled: () => boolean;
  executions: () => Executions;
};
type Binding = { version: 1; repair: string; requestDigest: string };
const base = {
  version: z.literal(1),
  repair: z.string().uuid(),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
};
const requestSchema = z.strictObject({
  ...base,
  selection: feedbackRepairVerificationSelectionSchema,
  input: reviewExecutionInputSchema,
  createdAt: z.string().datetime(),
});
const refusalSchema = z.strictObject({
  ...base,
  issue: z.string().min(1).max(4096),
  createdAt: z.string().datetime(),
});
export type RepairVerificationLive = {
  active: boolean;
  stage: 'waiting' | 'preparing' | 'running';
  execution: string | null;
  cancelled: boolean;
  controller?: AbortController;
};
export type RepairVerificationView = {
  state:
    | 'not-selected'
    | 'waiting'
    | 'preparing'
    | 'running'
    | 'cancelling'
    | 'finished'
    | 'not-started'
    | 'unknown';
  issue: string | null;
  execution: string | null;
  work: { id: string; digest: string } | null;
  result: Awaited<ReturnType<Executions['inspect']>> | null;
  delivery: Pick<DeliverySnapshot, 'receipt' | 'obligations'> | null;
};
export const candidateRepairVerificationReason =
  'Candidate feedback requires an explicitly selected successor and its actual runtime evidence; repair can continue without automatic task-level verification.';

const warning =
  'These registered trusted project commands run as local processes with this server’s OS permissions, not in the AI host sandbox. Selection authorizes this exact local check scope once after repair. Scenario selection does not reduce the claim’s check set. External checks are excluded.';

/** Explicit local-runner authority is separate from the original native AI policy.
 * The scope keeps definitions and real directories while allowing source edits. */
export async function repairVerificationScope(
  root: string,
  task: string,
  original: { continuationBasis: { id: string; digest: string } | null; request: HostTurnRequest },
  scenario?: string,
  selection?: FeedbackRepairVerificationSelection,
) {
  const preview = await previewReviewExecution(root, task, selection?.claim, scenario),
    sourceBindingDigest = await hostSourceBinding(root, task);
  if (!preview.plan.checks.length)
    throw new Error('No registered checks are available for this claim');
  if (preview.plan.checks.some((check) => check.sideEffects !== 'local'))
    throw new Error(
      'This claim includes external checks; automatic local repair verification is unavailable',
    );
  const scopeDigest = sha256(
    canonical({
      taskDigest: preview.taskDigest,
      plan: preview.plan,
      directories: preview.directories,
      sourceBindingDigest,
      original: original.continuationBasis,
      policyDigest: original.request.policyDigest ?? null,
      executionBoundary: 'local-process',
    }),
  );
  const current = feedbackRepairVerificationSelectionSchema.parse({
    version: 1,
    executionBoundary: 'local-process',
    claim: preview.plan.claim,
    ...(scenario ? { scenario } : {}),
    scopeDigest,
  });
  if (selection && canonical(selection) !== canonical(current))
    throw new Error(
      'Selected local check scope, task, source binding or authority changed; review it again',
    );
  return {
    selection: current,
    checks: preview.plan.checks.map((check) => ({
      ...check,
      cwd: preview.directories.find((entry) => entry.check === check.id)!.cwd,
    })),
    preview,
  };
}

export function repairVerification(
  root: string,
  connection: RepairVerificationConnection | undefined,
  read: (path: string) => Promise<unknown | undefined>,
  publish: (path: string, value: unknown) => Promise<void>,
) {
  const enabled = () => connection?.enabled() === true;
  async function availability(
    task: string,
    original: Parameters<typeof repairVerificationScope>[2],
    scenario?: string,
  ) {
    try {
      if (!enabled())
        throw new Error('This workbench has not enabled trusted local check execution');
      const scope = await repairVerificationScope(root, task, original, scenario);
      return {
        available: true,
        reason: null,
        selection: scope.selection,
        checks: scope.checks,
        warning,
      };
    } catch (error) {
      return {
        available: false,
        reason: String(error).slice(0, 4096),
        selection: null,
        checks: [],
        warning,
      };
    }
  }
  async function inspect(
    task: string,
    request: FeedbackRepairRequest,
    requestDigest: string,
    path: string,
    live: RepairVerificationLive | undefined,
    nativeState: string,
    operation: { request: HostTurnRequest } | null,
    evaluateDelivery = true,
    operationId = request.operation,
  ): Promise<RepairVerificationView> {
    const view: RepairVerificationView = {
      state: 'not-selected',
      issue: null,
      execution: null,
      work: null,
      result: null,
      delivery: null,
    };
    if (!request.input.verification) return view;
    view.state = live?.active
      ? live.stage
      : nativeState === 'not-started'
        ? 'not-started'
        : 'unknown';
    const requestValue = await read(`${path}/verification.json`),
      refusalValue = await read(`${path}/verification-refusal.json`);
    const bound = <T extends { repair: string; requestDigest: string }>(value: T) => {
      if (value.repair !== request.input.id || value.requestDigest !== requestDigest)
        throw new Error('Repair verification archive binding mismatch');
      return value;
    };
    if (refusalValue !== undefined) {
      const refusal = bound(refusalSchema.parse(refusalValue));
      view.state = 'not-started';
      view.issue = refusal.issue;
    }
    if (requestValue === undefined) return view;
    const saved = bound(requestSchema.parse(requestValue));
    if (
      canonical(saved.selection) !== canonical(request.input.verification) ||
      saved.input.allowExternal ||
      saved.input.claim !== saved.selection.claim ||
      saved.input.scenario !== saved.selection.scenario ||
      saved.input.work?.id !== operationId ||
      !operation ||
      saved.input.work.digest !== sha256(canonical(operation.request))
    )
      throw new Error('Repair verification scope or work identity mismatch');
    view.execution = saved.input.id;
    view.work = saved.input.work ?? null;
    try {
      if (!connection) throw new Error('Local check record reader is unavailable');
      const execution = await connection.executions().inspect(task, saved.input.id);
      if (canonical(execution.request.input) !== canonical(saved.input))
        throw new Error('Repair verification operation differs from its saved exact input');
      view.result = execution;
      view.state =
        execution.state === 'cancelling'
          ? 'cancelling'
          : execution.cancellable ||
              execution.state === 'running' ||
              execution.state === 'finishing'
            ? 'running'
            : execution.state === 'finished'
              ? 'finished'
              : execution.state === 'not-started'
                ? 'not-started'
                : live?.active && live.stage === 'running' && !execution.result
                  ? 'running'
                  : 'unknown';
      view.issue = execution.receiptIssue ?? execution.result?.error ?? null;
      if (execution.receiptAvailable && evaluateDelivery) {
        const snapshot = (
          await delivery(root, task, { receipt: execution.receipt, claim: saved.input.claim })
        ).delivery;
        view.delivery = { receipt: snapshot.receipt, obligations: snapshot.obligations };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        view.state = 'unknown';
        view.issue = String(error).slice(0, 4096);
      } else if (!live?.active && refusalValue === undefined) {
        view.state = 'unknown';
        view.issue =
          'The saved verification intent has no confirmed execution record; it will not be replayed';
      }
    }
    return view;
  }
  async function run(
    task: string,
    request: FeedbackRepairRequest,
    bound: Binding,
    path: string,
    live: RepairVerificationLive,
    assertCurrent: () => Promise<Parameters<typeof repairVerificationScope>[2]>,
    repaired: () => Promise<{ request: HostTurnRequest; state: string; connected: boolean }>,
    operationId = request.operation,
  ) {
    if (!request.input.verification) return;
    live.controller ??= new AbortController();
    if (live.cancelled) live.controller.abort();
    let sending = false;
    try {
      live.stage = 'preparing';
      // A retained older repair intent cannot authorize an unbound successor check.
      if (request.input.input.origin.kind === 'candidate')
        throw new Error(candidateRepairVerificationReason);
      if (!enabled())
        throw new Error('Trusted local check execution is unavailable or the workbench stopped');
      const original = await assertCurrent();
      const operation = await repaired();
      if (
        operation.state !== 'completed' ||
        operation.connected ||
        operation.request.input.id !== operationId
      )
        throw new Error('The exact repair has not completed; no local checks were started');
      const scope = await repairVerificationScope(
        root,
        task,
        original,
        request.input.verification.scenario,
        request.input.verification,
      );
      const work = { id: operationId, digest: sha256(canonical(operation.request)) };
      await verificationWork(root, task, work, scope.preview.taskDigest);
      const input = reviewExecutionInputSchema.parse({
        id: randomUUID(),
        claim: scope.preview.plan.claim,
        expectedDigest: sha256(canonical({ plan: scope.preview.digest, work })),
        allowExternal: false,
        ...(request.input.verification.scenario
          ? { scenario: request.input.verification.scenario }
          : {}),
        work,
      });
      await assertCurrent();
      if (!enabled())
        throw new Error('Trusted local check execution is unavailable or the workbench stopped');
      // Archive identity before calling start. Missing/unknown results after that
      // boundary never grant a retry, even when a service restarts.
      await publish(
        `${path}/verification.json`,
        requestSchema.parse({
          ...bound,
          selection: request.input.verification,
          input,
          createdAt: new Date().toISOString(),
        }),
      );
      live.execution = input.id;
      await assertCurrent();
      if (!enabled())
        throw new Error('Trusted local check execution is unavailable or the workbench stopped');
      const final = await repaired();
      if (
        final.state !== 'completed' ||
        final.connected ||
        canonical(final.request) !== canonical(operation.request)
      )
        throw new Error('The exact completed repair changed before local verification');
      await assertCurrent();
      if (!enabled() || live.cancelled)
        throw new Error('Trusted local check execution was stopped before verification');
      live.stage = 'running';
      sending = true;
      await connection!.executions().start(task, input, {
        signal: live.controller.signal,
        beforeRun: async () => {
          const current = await assertCurrent();
          if (!enabled() || live.cancelled)
            throw new Error('Trusted local check execution was stopped before verification');
          const completed = await repaired();
          if (
            completed.state !== 'completed' ||
            completed.connected ||
            canonical(completed.request) !== canonical(operation.request)
          )
            throw new Error('The exact completed repair changed before local verification');
          await repairVerificationScope(
            root,
            task,
            current,
            request.input.verification!.scenario,
            request.input.verification,
          );
        },
      });
      await connection!.executions().wait(task, input.id);
    } catch (error) {
      if (!sending)
        await publish(
          `${path}/verification-refusal.json`,
          refusalSchema.parse({
            ...bound,
            issue: String(error).slice(0, 4096),
            createdAt: new Date().toISOString(),
          }),
        );
      else throw error;
    } finally {
      live.active = false;
    }
  }
  async function cancel(task: string, live: RepairVerificationLive | undefined) {
    if (!live) return;
    live.cancelled = true;
    live.controller?.abort();
    if (!live.execution || !connection) return;
    try {
      await connection.executions().cancel(task, live.execution);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return { availability, inspect, run, cancel, enabled };
}
