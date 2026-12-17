import { nativeGoalDeliveries } from './delivery-native-goal.js';
import type { reviewHostGoals } from './review-host-goals.js';
import { randomUUID } from 'node:crypto';
import { opendir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import {
  previewDeliveryAuthorization,
  readDeliveryAuthorization,
  saveDeliveryAuthorization,
} from './delivery-authorization.js';
import {
  deliveryStartInputSchema,
  deliveryStartRequestSchema,
  deliveryContinuationSchema,
  hostCheckoutSchema,
  hostTurnInputSchema,
  type DeliveryStartRequest,
  type DeliveryProgress,
  type DeliveryDecisionResolution,
  deliveryDecisionInputSchema,
  parseTask,
} from './schema.js';
import { assertDeliveryMandate } from './task-handoff.js';
import {
  captureDeliveryDecisionBasis,
  reviewDeliveryDecisions,
  saveDeliveryDecisions,
  readDeliveryDecisionSubmission,
  assertDeliveryDecisionCurrent,
  readDeliveryDecisionRebind,
  deliveryDecisionTarget,
} from './delivery-decisions.js';
import {
  deliveryAuthorizedTask,
  readDeliveryAuthorizationRevision,
  readTaskDefinition,
  taskPath,
} from './task.js';
import { openWorkspace } from './workspace.js';
import { taskHandoff } from './task-handoff.js';
import {
  readDeliveryProgress,
  assertDeliveryProgressUnchanged,
  inspectDeliveryResults,
} from './delivery-progress.js';
import {
  readDeliveryRounds,
  appendDeliveryRound,
  deliveryRoundPath,
  validateDeliveryProgressVerification,
  type DeliveryRound,
} from './delivery-cycle.js';
import { hostPolicyDigest, type reviewHostTurns } from './review-host-turns.js';

type Turns = Awaited<ReturnType<typeof reviewHostTurns>>;
type Lease = ReturnType<Turns['acquireDelegation']>;
const uuid = z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/);
const stateSchema = z.enum([
  'authorizing',
  'preparing',
  'running',
  'awaiting-decision',
  'awaiting-review',
  'stopped',
  'unknown',
  'failed',
]);
const eventSchema = z.strictObject({
  version: z.literal(1),
  id: uuid,
  requestDigest: digest,
  sequence: z.number().int().min(1).max(16),
  previousDigest: digest.nullable(),
  recordedAt: z.string().datetime(),
  state: stateSchema,
  message: z.string().max(4096),
  round: z.number().int().min(1).max(3).optional(),
  operation: uuid.optional(),
  decisionRequest: z
    .strictObject({ operation: uuid, progressDigest: digest, basisDigest: digest })
    .optional(),
});
type Event = z.infer<typeof eventSchema>;
const preparedSchema = z.strictObject({
  requestDigest: digest,
  input: hostTurnInputSchema,
  continuationDigest: digest,
  taskDigest: digest,
  sourceBindingDigest: digest,
  checkout: z.unknown().optional(),
});
type Run = {
  request: DeliveryStartRequest;
  round: DeliveryRound;
  digest: string;
  event: Event | null;
  lease: Lease;
  turns: Turns;
  abort: AbortController;
  journal: Promise<void>;
  worker?: Promise<void>;
  finished?: true;
  interrupting?: Promise<void>;
  dispatchAttempt?: string;
  decisionReferences: { id: string; digest: string }[];
  decisionRequest?: { operation: string; progressDigest: string; basisDigest: string };
  decisionAnswer?: { id: string; digest: string };
  priorDecision?: { id: string; digest: string };
  answerQueue: Promise<void>;
  wake?: () => void;
  priorProgress?: Awaited<ReturnType<typeof readDeliveryProgress>>;
};
export const deliveryDelegationDurationMs = 20 * 60 * 1000;
const activeStates = new Set(['authorizing', 'preparing', 'running', 'awaiting-decision']);
function directory(task: string, id: string) {
  taskPath(task);
  uuid.parse(id);
  return `.clinx/delivery-delegations/${task}/${id}`;
}
async function json(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 1024 * 1024)).toString('utf8'),
  ) as unknown;
}
async function publish(root: string, path: string, value: unknown) {
  await makePrivateDir(root, dirname(path));
  const bytes = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(bytes) > 1024 * 1024)
    throw new Error('Delivery archive exceeds its size limit');
  const file = await boundedPath(root, path, true);
  await writeNew(file, bytes);
  if (!(await readBounded(file, 1024 * 1024)).equals(Buffer.from(bytes)))
    throw new Error('Delivery archive changed while publishing');
}
function writable(value: unknown) {
  const sandbox =
    value && typeof value === 'object' ? (value as Record<string, unknown>).sandbox : null;
  return (
    sandbox === 'workspace-write' ||
    sandbox === 'danger-full-access' ||
    Boolean(
      sandbox &&
      typeof sandbox === 'object' &&
      !Array.isArray(sandbox) &&
      ['workspaceWrite', 'dangerFullAccess'].includes(
        String((sandbox as Record<string, unknown>).type),
      ),
    )
  );
}

/** Terminal execution facts require an exact persisted result or a separately
 * validated native-history proof. Neither supplies missing output or progress,
 * adopts an owner, or authorizes another dispatch. */
function confirmedNativeOutcome(operation: Awaited<ReturnType<Turns['inspect']>> | null) {
  if (!operation || operation.continuationIssue || operation.nativeRecoveryIssue) return null;
  const recovery = operation.nativeRecovery;
  if (recovery)
    return !operation.connected &&
      operation.state === recovery.state &&
      operation.turn === recovery.turnId &&
      recovery.id === operation.request.input.id &&
      recovery.taskId === operation.request.taskId &&
      recovery.threadId === operation.request.input.session &&
      recovery.requestDigest === sha256(canonical(operation.request)) &&
      (recovery.state !== 'completed' || !recovery.errorPresent)
      ? recovery.state
      : null;
  if (!operation.result || operation.state !== operation.result.state) return null;
  const result = operation.result;
  if (result.state === 'not-started') return result.turn === null ? result.state : null;
  if (!result.turn) return null;
  if (result.state === 'completed') return result.error === null ? result.state : null;
  return result.state === 'failed' || result.state === 'interrupted' ? result.state : null;
}

function sameDeliveryCheckout(original: unknown, current: unknown) {
  const a = original as Record<string, unknown> | null,
    b = current as Record<string, unknown> | null;
  return (
    a?.state === 'observed' &&
    b?.state === 'observed' &&
    a.root === b.root &&
    a.gitDirectory === b.gitDirectory &&
    a.branch === b.branch
  );
}

/** One explicit engineering mandate reuses the existing native host. Native
 * tools perform the engineering work; this owner pins consent and lifecycle. */
export function deliveryDelegations(
  root: string,
  connection: {
    turns: () => Turns;
    goals?: () => Awaited<ReturnType<typeof reviewHostGoals>>;
    enabled: () => boolean;
    taskWrites: () => boolean;
  },
) {
  const runs = new Map<string, Run>();
  let closed = false,
    starting = false;
  let startSettled: Promise<void> = Promise.resolve();
  const native = connection.goals
    ? nativeGoalDeliveries(root, {
        goals: connection.goals,
        enabled: connection.enabled,
        taskWrites: connection.taskWrites,
        acquire: (id) => connection.turns().acquireDelegation(id),
      })
    : null;
  function nativeDriver() {
    if (!native) throw new Error('Native continuous delivery is unavailable on this connection');
    return native;
  }
  async function isNative(task: string, id: string) {
    if (!native) return false;
    const value = (await json(root, `${directory(task, id)}/request.json`)) as {
      version?: unknown;
      driver?: unknown;
    };
    return value?.version === 2 && value.driver === 'native-goal';
  }

  async function archive(task: string, id: string) {
    const path = directory(task, id),
      request = deliveryStartRequestSchema.parse(await json(root, `${path}/request.json`)),
      requestDigest = sha256(canonical(request));
    if (
      request.taskId !== task ||
      request.input.id !== id ||
      !writable(request.native) ||
      request.policyDigest !== hostPolicyDigest(request.native) ||
      Date.parse(request.expiresAt) - Date.parse(request.createdAt) !==
        deliveryDelegationDurationMs ||
      new Set([id, request.operation, request.input.expectedPreview.id]).size !== 3
    )
      throw new Error('Delivery request identity, native policy or budget mismatch');
    const names: string[] = [];
    try {
      for await (const entry of await opendir(await boundedPath(root, `${path}/events`))) {
        if (/^\.clinx-write-[a-f0-9-]+\.tmp$/.test(entry.name)) continue;
        names.push(entry.name);
        if (names.length > 16) throw new Error('Delivery journal exceeds its bound');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    names.sort();
    let event: Event | null = null;
    for (const [index, name] of names.entries()) {
      if (name !== `${String(index + 1).padStart(3, '0')}.json`)
        throw new Error('Delivery journal is incomplete');
      const next = eventSchema.parse(await json(root, `${path}/events/${name}`));
      if (
        next.id !== id ||
        next.requestDigest !== requestDigest ||
        next.sequence !== index + 1 ||
        next.previousDigest !== (event ? sha256(canonical(event)) : null)
      )
        throw new Error('Delivery event identity or chain mismatch');
      event = next;
    }
    const rounds = await readDeliveryRounds(root, request);
    if (
      event?.round &&
      (event.round > rounds.length || event.operation !== rounds[event.round - 1]!.operation)
    )
      throw new Error('Delivery event does not match its recorded engineering round');
    return { request, requestDigest, event, rounds };
  }
  async function record(run: Run, state: Event['state'], message: string) {
    const write = run.journal.then(async () => {
      const event = eventSchema.parse({
        version: 1,
        id: run.request.input.id,
        requestDigest: run.digest,
        sequence: (run.event?.sequence ?? 0) + 1,
        previousDigest: run.event ? sha256(canonical(run.event)) : null,
        recordedAt: new Date().toISOString(),
        state,
        message: message.slice(0, 4096),
        round: run.round.round,
        operation: run.round.operation,
        ...(run.decisionRequest ? { decisionRequest: run.decisionRequest } : {}),
      });
      await publish(
        root,
        `${directory(run.request.taskId, event.id)}/events/${String(event.sequence).padStart(3, '0')}.json`,
        event,
      );
      run.event = event;
    });
    run.journal = write.catch(() => {});
    await write;
  }
  function active(run: Run) {
    if (
      closed ||
      !connection.enabled() ||
      !connection.taskWrites() ||
      run.abort.signal.aborted ||
      Date.now() >= Date.parse(run.request.expiresAt)
    )
      throw new Error('Delivery was stopped, expired or its capabilities were withdrawn');
  }
  // Revocation must be observed while the native turn is running, not only at
  // its next send boundary. This reads the current authority envelope without
  // treating legitimate source/context-byte changes or check output as revoked
  // permission. Full task, material and evidence applicability stays in guard().
  async function liveAuthority(run: Run) {
    active(run);
    const workspace = await openWorkspace(root),
      auth = await readDeliveryAuthorization(
        root,
        run.request.taskId,
        run.request.input.authorization.submission,
      );
    if (
      sha256(canonical(workspace.config)) !==
        run.request.input.authorization.expectedConfigDigest ||
      !auth.record ||
      auth.requestDigest !== sha256(canonical(run.request.input.authorization))
    )
      throw new Error('The running delivery authority or workspace can no longer be verified');
    const original = deliveryAuthorizedTask(
        parseTask(auth.record.previous),
        auth.record.deliveryAuthorization.payload,
      ),
      scope = (task: ReturnType<typeof parseTask>) => ({
        mode: task.mode,
        scope: task.scope,
        invariants: task.invariants,
        authority: task.authority,
        nonGoals: task.nonGoals,
        sources: task.sources ?? workspace.config.sources.map((source) => source.id),
        context: task.context,
        deliveryAuthorization: task.deliveryAuthorization ?? null,
      });
    if (canonical(scope(auth.contract)) !== canonical(scope(original)))
      throw new Error('The running delivery authority or declared engineering scope changed');
    active(run);
  }
  async function guard(run: Run, verifyPrior = true) {
    active(run);
    const workspace = await openWorkspace(root);
    if (
      sha256(canonical(workspace.config)) !== run.request.input.authorization.expectedConfigDigest
    )
      throw new Error('Workspace configuration changed since delivery consent');
    const auth = await readDeliveryAuthorization(
      root,
      run.request.taskId,
      run.request.input.authorization.submission,
    );
    if (
      (!run.decisionReferences.length && auth.state !== 'saved') ||
      auth.requestDigest !== sha256(canonical(run.request.input.authorization))
    )
      throw new Error('The exact delivery consent or task changed before dispatch');
    if (!auth.record) throw new Error('Original delivery consent is unavailable');
    await assertDeliveryMandate(root, run.request.taskId, {
      id: run.request.input.id,
      authorization: {
        revision: run.request.input.authorization.submission,
        digest: auth.record.deliveryAuthorization.digest,
      },
      expiresAt: run.request.expiresAt,
      decisions: run.decisionReferences,
    });
    if (run.round.round === 1 && run.request.input.continuation)
      // The new consent legitimately replaces the task's authorization pointer.
      // Only this already-validated owner may compare its exact pre-consent task
      // with the predecessor's answer. Public reads and starts get no override.
      await continuationSource(
        run.request.taskId,
        run.request.input.continuation,
        auth.record.previous,
      );
    if (verifyPrior && run.priorProgress) {
      await assertDeliveryProgressUnchanged(root, run.request.taskId, run.priorProgress);
      if (run.priorDecision)
        await assertDeliveryDecisionCurrent(
          root,
          run.request.taskId,
          run.request.input.id,
          run.priorDecision,
        );
      else await validateDeliveryProgressVerification(root, run.request.taskId, run.priorProgress);
    }
    active(run);
  }
  async function worker(run: Run) {
    const task = run.request.taskId;
    const timer = setTimeout(
      () => {
        run.abort.abort();
        void interrupt(run).catch(() => {});
      },
      Math.max(1, Date.parse(run.request.expiresAt) - Date.now()),
    );
    timer.unref();
    try {
      active(run);
      const auth = await saveDeliveryAuthorization(root, task, run.request.input.authorization, {
        beforeCommit: async () => {
          active(run);
          const input = run.request.input.expectedPreview;
          const handoff = await taskHandoff(root, task, { locale: input.locale, focus: 'build' });
          if (handoff.digest !== input.expectedDigest)
            throw new Error('Original delivery context changed before consent was recorded');
          active(run);
        },
      });
      if (auth.state !== 'saved')
        throw new Error(auth.issue ?? 'Delivery consent commit is unconfirmed');
      const initial = run.request.input.expectedPreview;
      for (;;) {
        await guard(run);
        await record(
          run,
          'preparing',
          'Preparing the next exact engineering work within the same delivery mandate.',
        );
        const prepared = await run.lease.prepare(
          task,
          {
            session: initial.session,
            ...(initial.source ? { source: initial.source } : {}),
            ...(initial.allowLoad ? { allowLoad: true } : {}),
            locale: initial.locale,
            focus: 'build',
            ...(run.round.previous ? { previous: run.round.previous } : {}),
            ...(run.round.round === 1 && initial.instruction
              ? { instruction: initial.instruction }
              : {}),
          },
          run.round.operation,
          {
            delivery: {
              id: run.request.input.id,
              authorization: auth.contract.deliveryAuthorization!,
              expiresAt: run.request.expiresAt,
              ...(run.decisionReferences.length ? { decisions: run.decisionReferences } : {}),
              ...(run.request.input.policy
                ? {
                    progress: {
                      round: run.round.round,
                      maxRounds: run.request.input.policy.maxRounds,
                    },
                  }
                : {}),
            },
          },
        );
        const sameCheckout =
          run.round.round === 1
            ? canonical(prepared.checkout) === canonical(run.request.checkout)
            : sameDeliveryCheckout(run.request.checkout, prepared.checkout);
        // An unavailable current read is not proof of a changed branch. Keep the
        // same fail-closed authority checks, but retain the actual reason.
        const originalCheckout = hostCheckoutSchema.safeParse(run.request.checkout);
        const refusal =
          prepared.cwd !== run.request.cwd
            ? 'Native working directory changed'
            : !sameCheckout
              ? prepared.checkout.state === 'unavailable'
                ? `Current checkout metadata unavailable (${prepared.checkoutIssue ?? 'unconfirmed'})`
                : !originalCheckout.success || originalCheckout.data.state === 'unavailable'
                  ? 'Original checkout metadata was unavailable or invalid; continuity is unconfirmed'
                  : 'Native checkout identity changed'
              : canonical(prepared.socket) !== canonical(run.request.socket)
                ? 'Native socket identity changed'
                : hostPolicyDigest(prepared.native) !== run.request.policyDigest
                  ? 'Native execution policy changed'
                  : null;
        if (refusal) throw new Error(refusal + '; no delivery turn was sent');
        await publish(
          root,
          `${deliveryRoundPath(directory(task, run.request.input.id), run.round.round)}/prepared.json`,
          {
            requestDigest: run.digest,
            input: prepared.input,
            continuationDigest: sha256(prepared.markdown),
            taskDigest: prepared.taskDigest,
            sourceBindingDigest: prepared.sourceBindingDigest,
            checkout: prepared.checkout,
          },
        );
        await guard(run);
        let current = await run.lease.start(task, prepared.input, {
          signal: run.abort.signal,
          beforeSend: async () => {
            await guard(run);
            // A missing child archive cannot later erase this send-boundary
            // attempt. An intact not-started result can still prove refusal.
            run.dispatchAttempt = run.round.operation;
          },
        });
        await record(
          run,
          'running',
          'The delegated native work is being observed; engineering and business results remain separate.',
        );
        while (current.connected && !current.result) {
          let authorityIssue: string | null = null;
          try {
            await liveAuthority(run);
          } catch (error) {
            run.abort.abort();
            authorityIssue = String(error).slice(0, 2048);
          }
          if (
            closed ||
            !connection.enabled() ||
            !connection.taskWrites() ||
            run.abort.signal.aborted ||
            Date.now() >= Date.parse(run.request.expiresAt)
          ) {
            run.abort.abort();
            await interrupt(run);
            current = await run.turns.inspect(task, run.round.operation);
            if (current.connected && !current.result) {
              await record(
                run,
                'unknown',
                `${authorityIssue ? authorityIssue + '. ' : ''}Stopping was requested, but native completion is unconfirmed. No later work will be dispatched.`,
              );
              return;
            }
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 250);
            timer.unref();
          });
          current = await run.turns.inspect(task, run.round.operation);
        }
        if (run.abort.signal.aborted || current.state !== 'completed') {
          await record(
            run,
            current.state === 'unknown'
              ? 'unknown'
              : run.abort.signal.aborted || current.state === 'interrupted'
                ? 'stopped'
                : 'failed',
            current.error ??
              'Native work stopped or could not be confirmed. No later work will be dispatched.',
          );
          return;
        }
        if (!run.request.input.policy) {
          await record(
            run,
            'awaiting-review',
            'Native work ended. Review the actual changes, checks and remaining gaps; no acceptance is inferred.',
          );
          return;
        }
        let progress: Awaited<ReturnType<typeof readDeliveryProgress>>;
        try {
          progress = await readDeliveryProgress(root, task, {
            operation: run.round.operation,
            delivery: run.request.input.id,
          });
        } catch (error) {
          await record(
            run,
            'awaiting-review',
            `Native work ended, but no complete exact progress declaration is available. Inspect actual results; no continuation or acceptance is inferred. ${String(error)}`,
          );
          return;
        }
        let decision: { id: string; digest: string } | undefined;
        if (
          progress.report.version !== 1 &&
          progress.report.disposition === 'blocked' &&
          progress.report.blockers.some((blocker) => blocker.kind === 'decision')
        ) {
          await validateDeliveryProgressVerification(root, task, progress);
          const retained = await captureDeliveryDecisionBasis(root, task, {
            delivery: run.request.input.id,
            requestDigest: run.digest,
            operation: run.round.operation,
            progressDigest: progress.progressDigest,
          });
          run.decisionRequest = retained.reference;
          if (
            progress.report.blockers.every((blocker) => blocker.kind === 'decision') &&
            run.round.round < run.request.input.policy.maxRounds
          ) {
            await record(
              run,
              'awaiting-decision',
              'An explicit business answer is needed. The same delivery is retained within its original budget and authority.',
            );
            while (!run.decisionAnswer) {
              // An explicit answer commits the task before publishing its rebind.
              // Serialize this observation with that same answer queue so a valid
              // in-flight decision cannot look like partially revoked authority.
              const checked = run.answerQueue.then(async () => {
                if (!run.decisionAnswer) await liveAuthority(run);
              });
              run.answerQueue = checked.catch(() => {});
              try {
                await checked;
              } catch (error) {
                run.abort.abort();
                throw error;
              }
              await new Promise<void>((resolve) => {
                const finish = () => {
                  clearTimeout(timer);
                  if (run.wake === finish) delete run.wake;
                  resolve();
                };
                const timer = setTimeout(finish, 250);
                timer.unref();
                run.wake = finish;
              });
            }
            decision = run.decisionAnswer;
          }
        }
        if (progress.report.disposition !== 'continue' && !decision) {
          await record(
            run,
            'awaiting-review',
            progress.report.disposition === 'blocked'
              ? 'The agent reports a remaining decision, access gap, conflict or unknown outcome. Inspect the original progress and actual results; no further round was sent.'
              : 'The agent requests review. Inspect actual checks, usable versions and remaining coverage; this is not business acceptance.',
          );
          return;
        }
        if (run.round.round >= run.request.input.policy.maxRounds) {
          await record(
            run,
            'awaiting-review',
            'The authorized engineering-round limit was reached with unfinished work. Retain the actual results and remaining work; completion is not inferred.',
          );
          return;
        }
        await guard(run, false);
        // Business answers intentionally change the task's meaning. The old
        // check stays historical; the next work must verify the updated task.
        if (!decision) await validateDeliveryProgressVerification(root, task, progress);
        await assertDeliveryProgressUnchanged(root, task, progress);
        const next = await appendDeliveryRound(root, run.request, run.round, progress, decision);
        run.round = next;
        run.priorProgress = progress;
        if (decision) run.priorDecision = decision;
        else delete run.priorDecision;
        delete run.decisionRequest;
        delete run.decisionAnswer;
      }
    } catch (error) {
      let dispatched = run.dispatchAttempt === run.round.operation;
      let confirmed: ReturnType<typeof confirmedNativeOutcome> = null;
      try {
        const work = await run.turns.inspect(task, run.round.operation);
        dispatched = work.state !== 'not-started';
        confirmed = confirmedNativeOutcome(work);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') dispatched = true;
      }
      const stopping =
        run.abort.signal.aborted ||
        closed ||
        !connection.enabled() ||
        !connection.taskWrites() ||
        Date.now() >= Date.parse(run.request.expiresAt);
      await record(
        run,
        dispatched && !confirmed
          ? 'unknown'
          : confirmed === 'interrupted'
            ? 'stopped'
            : confirmed === 'failed'
              ? 'failed'
              : stopping
                ? 'stopped'
                : 'failed',
        String(error),
      );
    } finally {
      clearTimeout(timer);
      run.finished = true;
      run.lease.release();
    }
  }
  async function interrupt(run: Run) {
    if (run.interrupting) return run.interrupting;
    const pending = (async () => {
      try {
        const work = await run.turns.inspect(run.request.taskId, run.round.operation);
        if (work.connected && work.turn && !work.interruptSent)
          await run.turns.interrupt(run.request.taskId, run.round.operation, { turn: work.turn });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    })();
    run.interrupting = pending;
    try {
      await pending;
    } finally {
      if (run.interrupting === pending) delete run.interrupting;
    }
  }
  async function resolvedDecision(
    task: string,
    id: string,
    requestDigest: string,
    selection: NonNullable<Event['decisionRequest']>,
    authorizedPrevious?: unknown,
  ): Promise<DeliveryDecisionResolution | null> {
    const view = await reviewDeliveryDecisions(root, task, {
      delivery: id,
      requestDigest,
      ...selection,
    });
    if (view.state !== 'saved' || !view.reference) return null;
    const record = await readDeliveryDecisionRebind(root, task, id, view.reference);
    if (
      record.input.requestDigest !== requestDigest ||
      record.input.operation !== selection.operation ||
      record.input.progressDigest !== selection.progressDigest ||
      record.input.expectedBasisDigest !== selection.basisDigest
    )
      throw new Error('Saved delivery answers do not match this exact question');
    // Historical answer persistence is independent from current applicability.
    // A fresh explicit preview binds current sources and permissions; this only
    // checks that the task still contains the exact saved decision revision.
    let current = false,
      issue: string | null = null;
    try {
      current =
        canonical(
          parseTask(authorizedPrevious ?? (await json(root, `${taskPath(task)}/contract.json`))),
        ) === canonical(parseTask(record.afterContract));
      if (!current)
        issue = 'The task changed after these answers were saved; review its current decisions';
    } catch (error) {
      issue = String(error).slice(0, 2048);
    }
    return {
      state: 'saved' as const,
      ...selection,
      reference: record.reference,
      current,
      issue,
    };
  }
  async function inspect(
    task: string,
    id: string,
    includeResults = true,
    authorizedPrevious?: unknown,
  ) {
    let saved = await archive(task, id);
    const run = runs.get(id);
    // The worker can publish its terminal event and release ownership while an
    // earlier archive read is still in flight. Re-read once after that observed
    // finish; independently confirmed child outcomes remain recoverable even
    // when the delivery owner never published its own terminal event.
    if (
      run?.finished &&
      run.digest === saved.requestDigest &&
      (!saved.event || activeStates.has(saved.event.state))
    ) {
      const settled = await archive(task, id);
      if (settled.requestDigest !== saved.requestDigest)
        throw new Error('Delivery request changed during terminal inspection');
      saved = settled;
    }
    const owns = Boolean(
        run &&
        !run.finished &&
        run.digest === saved.requestDigest &&
        activeStates.has(run.event?.state ?? 'authorizing'),
      ),
      event = saved.event,
      round = saved.rounds.at(-1)!,
      eventRound = event?.round ?? 1,
      preparingRound = eventRound < round.round;
    let operation: Awaited<ReturnType<Turns['inspect']>> | null = null,
      issue: string | null = null,
      prepared: z.infer<typeof preparedSchema> | null = null;
    try {
      prepared = preparedSchema.parse(
        await json(root, `${deliveryRoundPath(directory(task, id), round.round)}/prepared.json`),
      );
      const initial = saved.request.input.expectedPreview,
        child = prepared.input;
      if (
        prepared.requestDigest !== saved.requestDigest ||
        child.id !== round.operation ||
        child.session !== initial.session ||
        child.source !== initial.source ||
        child.locale !== initial.locale ||
        child.instruction !== (round.round === 1 ? initial.instruction : undefined) ||
        child.allowLoad !== initial.allowLoad ||
        child.focus !== 'build' ||
        child.purpose ||
        canonical(child.previous ?? null) !== canonical(round.previous) ||
        child.feedback ||
        child.feedbackSelection ||
        child.scenario ||
        child.workItem ||
        child.verification ||
        child.investigation ||
        child.investigationPrevious ||
        child.requirementInvestigation
      )
        throw new Error('Prepared delivery work does not belong to this exact mandate');
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        (!preparingRound &&
          event &&
          ['running', 'awaiting-review', 'awaiting-decision'].includes(event.state))
      )
        issue = String(error);
    }
    try {
      // Preparing is published before its child. If it was absent in this
      // observation, do not splice a newly published child into the older read.
      if (
        !prepared &&
        !issue &&
        owns &&
        (preparingRound || ['authorizing', 'preparing'].includes(event?.state ?? 'authorizing'))
      ) {
        operation = null;
      } else {
        operation = await connection.turns().inspect(task, round.operation);
        const child = operation.request;
        if (
          !prepared ||
          canonical(child.input) !== canonical(prepared.input) ||
          child.cwd !== saved.request.cwd ||
          canonical(child.checkout) !== canonical(prepared.checkout ?? saved.request.checkout) ||
          child.policyDigest !== saved.request.policyDigest ||
          canonical(child.socket) !== canonical(saved.request.socket) ||
          child.taskDigest !== prepared.taskDigest ||
          child.sourceBindingDigest !== prepared.sourceBindingDigest ||
          child.continuationDigest !== prepared.continuationDigest
        )
          throw new Error('Delivery child identity, context or continuation cannot be verified');
        if (operation.continuationIssue) {
          if (
            owns &&
            (preparingRound || ['authorizing', 'preparing'].includes(event?.state ?? 'authorizing'))
          )
            operation = null;
          else throw new Error('Delivery continuation is unavailable or changed');
        }
        if (
          !preparingRound &&
          ['awaiting-review', 'awaiting-decision'].includes(event?.state ?? '') &&
          confirmedNativeOutcome(operation) !== 'completed'
        )
          throw new Error('The delegated native completion cannot be verified');
      }
    } catch (error) {
      operation = null;
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        (!preparingRound &&
          event &&
          ['running', 'awaiting-review', 'awaiting-decision'].includes(event.state))
      )
        issue = issue ?? String(error);
    }
    let progress: DeliveryProgress | null = null,
      progressDigest: string | null = null,
      progressIssue: string | null = null,
      selectedResults: Awaited<ReturnType<typeof inspectDeliveryResults>> = null,
      resultsIssue: string | null = null;
    if (saved.request.input.policy && operation?.state === 'completed') {
      try {
        const read = await readDeliveryProgress(root, task, {
          operation: round.operation,
          delivery: id,
        });
        progress = read.report;
        progressDigest = read.progressDigest;
        // Result presentation is separate from scheduling and execution truth.
        // Never inspect archived artifact bytes on a still-advancing owner.
        if (includeResults && !owns && !issue) {
          try {
            selectedResults = await inspectDeliveryResults(root, task, read);
          } catch (error) {
            resultsIssue = String(error).slice(0, 4096);
          }
        }
      } catch (error) {
        progressIssue = String(error).slice(0, 4096);
      }
    }
    let decisionResolution: Awaited<ReturnType<typeof resolvedDecision>> = null;
    if (
      !issue &&
      !owns &&
      !preparingRound &&
      operation?.state === 'completed' &&
      event?.decisionRequest?.operation === round.operation &&
      event.decisionRequest.progressDigest === progressDigest
    ) {
      try {
        decisionResolution = await resolvedDecision(
          task,
          id,
          saved.requestDigest,
          event.decisionRequest,
          authorizedPrevious,
        );
      } catch {
        // Partial or unverifiable submissions never become a resolved question.
        // The exact questions/submission endpoint retains its recovery detail.
      }
    }
    // Recover execution facts from the exact latest child, not from an earlier
    // completed round or an unconfirmed acknowledgement. This is a read-only
    // projection: it does not claim ownership, append an event, resume a turn,
    // renew authority, or infer business acceptance.
    const ownerMissing = !owns && (!event || activeStates.has(event.state)),
      confirmedState =
        !issue &&
        !owns &&
        (ownerMissing || (event?.state === 'unknown' && operation?.nativeRecovery)) &&
        !preparingRound &&
        event?.state !== 'awaiting-decision'
          ? confirmedNativeOutcome(operation)
          : null;
    let recovery = confirmedState
      ? {
          kind: operation!.nativeRecovery
            ? ('confirmed-native-history' as const)
            : ('confirmed-child-outcome' as const),
          operation: round.operation,
          nativeState: confirmedState,
          recordedState: event?.state ?? null,
          requestDigest: sha256(canonical(operation!.request)),
          resultDigest: operation!.result ? sha256(canonical(operation!.result)) : null,
          ...(operation!.nativeRecovery
            ? { nativeRecoveryDigest: sha256(canonical(operation!.nativeRecovery)) }
            : {}),
        }
      : null;
    // An explicit new start may carry a confirmed predecessor. This selector is
    // only context: it neither resumes this owner nor renews its mandate.
    let continuation =
      !issue &&
      !owns &&
      !preparingRound &&
      (recovery?.nativeState === 'completed' ||
        ['awaiting-review', 'stopped', 'failed'].includes(event?.state ?? '') ||
        (event?.state === 'awaiting-decision' &&
          decisionResolution?.current &&
          progress?.disposition === 'blocked' &&
          progress.blockers.length > 0 &&
          progress.blockers.every((blocker) => blocker.kind === 'decision'))) &&
      operation !== null &&
      confirmedNativeOutcome(operation) === 'completed' &&
      !operation.connected &&
      operation.pending.length === 0 &&
      !operation.continuationIssue &&
      !operation.outputIssue &&
      !operation.previousOperation?.issue &&
      operation.continuationBasis?.id === round.operation &&
      !progress?.blockers.some((blocker) => blocker.kind === 'unknown')
        ? {
            delivery: id,
            requestDigest: saved.requestDigest,
            operation: round.operation,
            digest: operation.continuationBasis.digest,
          }
        : null;
    if (recovery || continuation || selectedResults || decisionResolution) {
      try {
        // One final fence covers both projections. A successor or a changed
        // journal must invalidate every conclusion based on the older child.
        const current = await archive(task, id);
        if (
          current.requestDigest !== saved.requestDigest ||
          canonical(current.rounds) !== canonical(saved.rounds) ||
          canonical(current.event) !== canonical(saved.event)
        )
          throw new Error('Delivery archive changed during recovery; read the current operation');
        if (
          decisionResolution &&
          canonical(
            await resolvedDecision(
              task,
              id,
              saved.requestDigest,
              event!.decisionRequest!,
              authorizedPrevious,
            ),
          ) !== canonical(decisionResolution)
        )
          throw new Error('Saved delivery answers changed during recovery; read the current task');
      } catch (error) {
        issue = String(error);
        recovery = null;
        continuation = null;
        decisionResolution = null;
        selectedResults = null;
        resultsIssue =
          'Delivery changed while inspecting its selected results; refresh the original delivery';
      }
    }
    return {
      kind: 'delivery-delegation' as const,
      taskId: task,
      id,
      requestDigest: saved.requestDigest,
      inputDigest: sha256(canonical(saved.request.input)),
      state: recovery
        ? recovery.nativeState === 'completed'
          ? ('awaiting-review' as const)
          : recovery.nativeState === 'interrupted'
            ? ('stopped' as const)
            : ('failed' as const)
        : issue ||
            (!owns &&
              (!event ||
                preparingRound ||
                (activeStates.has(event.state) && event.state !== 'awaiting-decision')))
          ? ('unknown' as const)
          : preparingRound
            ? ('preparing' as const)
            : (event?.state ?? 'unknown'),
      ...(recovery ? { recovery } : {}),
      continuation,
      ...(decisionResolution ? { decisionResolution } : {}),
      ownerPresent: owns,
      advancing: !issue && owns && !run!.abort.signal.aborted,
      operation: round.operation,
      firstOperation: saved.request.operation,
      rounds: saved.rounds.map((item) => ({
        round: item.round,
        operation: item.operation,
        ...(item.intentId ? { intentId: item.intentId } : {}),
      })),
      budget: {
        roundsUsed: saved.rounds.length,
        roundsLimit: saved.request.input.policy?.maxRounds ?? 1,
        expiresAt: saved.request.expiresAt,
      },
      operationReady: operation !== null,
      nativeState: operation?.state ?? null,
      progress: progress
        ? {
            disposition: progress.disposition,
            summary: progress.summary,
            remaining: progress.remaining,
            blockers: progress.blockers.map(({ kind, description }) => ({ kind, description })),
            ...(progress.independent ? { independent: true } : {}),
          }
        : null,
      progressDigest,
      progressIssue,
      selectedResults: issue ? null : selectedResults,
      resultsPendingInspection:
        !includeResults &&
        !owns &&
        !issue &&
        progress !== null &&
        progress.version !== 1 &&
        Boolean(progress.results?.length),
      resultsIssue,
      ...(event?.decisionRequest ? { decisionRequest: event.decisionRequest } : {}),
      pendingRequests: operation?.pending.length ?? 0,
      message: issue
        ? `The exact delivery archive cannot be verified. Inspect the retained identity without replaying: ${issue}`
        : recovery?.kind === 'confirmed-native-history'
          ? `The exact native operation is confirmed ${recovery.nativeState} by native-history reconciliation. Review retained output, current checks and remaining work; missing progress stays unavailable. This read neither resumes work nor accepts delivery.`
          : recovery
            ? recovery.nativeState === 'completed'
              ? 'The exact native operation is confirmed complete, but the delivery owner did not retain its final progress. Review the saved result and remaining work; this read neither resumes work nor accepts delivery.'
              : recovery.nativeState === 'not-started'
                ? 'The exact native operation is confirmed not started, but the delivery owner did not retain its final progress. Inspect the saved refusal; this read does not dispatch or replay work.'
                : `The exact native operation is confirmed ${recovery.nativeState}, but the delivery owner did not retain its final progress. Review the saved outcome and any effects; this read does not resume or replay work.`
            : ownerMissing
              ? 'The original owner is unavailable. This record is read only; no work is resumed or replayed.'
              : (event?.message ?? ''),
      authorization: { revision: saved.request.input.authorization.submission },
      expiresAt: saved.request.expiresAt,
      issue,
    };
  }
  async function continuationSource(
    task: string,
    selection: z.infer<typeof deliveryContinuationSchema>,
    authorizedPrevious?: unknown,
  ) {
    const selected = deliveryContinuationSchema.parse(selection),
      view = await inspect(task, selected.delivery, false, authorizedPrevious);
    if (canonical(view.continuation) !== canonical(selected))
      throw new Error('The exact completed delivery predecessor is unavailable or changed');
    const child = await connection.turns().inspect(task, selected.operation);
    if (
      child.continuationBasis?.id !== selected.operation ||
      child.continuationBasis.digest !== selected.digest ||
      confirmedNativeOutcome(child) !== 'completed' ||
      child.connected ||
      child.pending.length ||
      child.continuationIssue ||
      child.outputIssue ||
      child.previousOperation?.issue
    )
      throw new Error('The selected delivery child cannot supply confirmed continuation');
    const current = await inspect(task, selected.delivery, false, authorizedPrevious);
    if (canonical(current.continuation) !== canonical(selected))
      throw new Error('The completed delivery predecessor changed during preparation');
    return child.request.input;
  }
  async function prepare(task: string, value: unknown) {
    const selection =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    if (
      selection.driver === 'native-goal' ||
      (!('session' in selection) && !('continuation' in selection))
    )
      return nativeDriver().prepare(task, { driver: 'native-goal', ...selection });

    if (closed || !connection.enabled() || !connection.taskWrites())
      throw new Error('Delivery requires task writes and an enabled native host');
    const legacySelection = z
        .union([
          z.strictObject({
            session: uuid,
            source: z.string().optional(),
            allowLoad: z.literal(true).optional(),
            locale: z.enum(['en', 'zh-CN']),
            instruction: z.string().max(8192).optional(),
          }),
          z.strictObject({
            continuation: deliveryContinuationSchema,
            allowLoad: z.literal(true).optional(),
            instruction: z.string().max(8192).optional(),
          }),
        ])
        .parse(value),
      continuation = 'continuation' in legacySelection ? legacySelection.continuation : undefined,
      previous = continuation ? await continuationSource(task, continuation) : null,
      selected = previous
        ? {
            session: previous.session,
            ...(previous.source ? { source: previous.source } : {}),
            locale: previous.locale,
            ...(legacySelection.allowLoad ? { allowLoad: true as const } : {}),
            ...(legacySelection.instruction ? { instruction: legacySelection.instruction } : {}),
            previous: { id: continuation!.operation, digest: continuation!.digest },
          }
        : (legacySelection as Exclude<typeof legacySelection, { continuation: unknown }>),
      id = randomUUID(),
      workspace = await openWorkspace(root),
      raw = await json(root, `${taskPath(task)}/contract.json`),
      authorization = await previewDeliveryAuthorization(root, task, {
        deliveryId: id,
        intent: 'local-delivery',
        locale: selected.locale,
        expectedConfigDigest: sha256(canonical(workspace.config)),
        expectedContractDigest: sha256(canonical(raw)),
      }),
      native = await connection.turns().prepare(task, { ...selected, focus: 'build' });
    if (continuation) await continuationSource(task, continuation);
    if (!writable(native.native))
      throw new Error(
        'The selected native session does not expose an existing writable policy; its permissions were not changed',
      );
    return {
      ...native,
      delivery: {
        input: deliveryStartInputSchema.parse({
          version: 1,
          kind: 'clinx-delivery-start',
          id,
          expectedPreview: native.input,
          authorization: authorization.saveInput,
          ...(continuation ? { continuation } : {}),
          policy: { version: 1, maxRounds: 3 },
        }),
        candidate: authorization.candidate,
        durationMs: deliveryDelegationDurationMs,
        scope: 'local-engineering' as const,
      },
    };
  }
  async function start(task: string, value: unknown) {
    if (value && typeof value === 'object' && (value as { version?: unknown }).version === 2)
      return nativeDriver().start(task, value);

    const input = deliveryStartInputSchema.parse(value);
    let reserved = false;
    try {
      await json(root, `${directory(task, input.id)}/request.json`);
      reserved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (reserved) {
      const prior = await archive(task, input.id);
      if (canonical(prior.request.input) !== canonical(input))
        throw new Error('Delivery ID already exists with different content');
      return inspect(task, input.id);
    }
    if (closed || starting || !connection.enabled() || !connection.taskWrites())
      throw new Error('Delivery is unavailable or another start is being recorded');
    starting = true;
    let settleStart!: () => void;
    startSettled = new Promise<void>((resolve) => {
      settleStart = resolve;
    });
    let adopted: ReturnType<Turns['acquirePreparedDelegation']> | undefined;
    let owned: Run | undefined;
    try {
      if (input.continuation) await continuationSource(task, input.continuation);
      adopted = connection.turns().acquirePreparedDelegation(input.id, task, input.expectedPreview);
      if (!writable(adopted.preview.native))
        throw new Error('Delivery requires an existing writable native policy');
      const createdAt = new Date().toISOString(),
        request = deliveryStartRequestSchema.parse({
          version: 1,
          taskId: task,
          input,
          operation: randomUUID(),
          native: adopted.preview.native,
          policyDigest: hostPolicyDigest(adopted.preview.native),
          checkout: adopted.preview.checkout,
          cwd: adopted.preview.cwd,
          socket: adopted.preview.socket,
          createdAt,
          expiresAt: new Date(Date.parse(createdAt) + deliveryDelegationDurationMs).toISOString(),
        });
      await publish(root, `${directory(task, input.id)}/request.json`, request);
      const run: Run = {
        request,
        round: (await readDeliveryRounds(root, request))[0]!,
        digest: sha256(canonical(request)),
        event: null,
        lease: adopted.lease,
        turns: connection.turns(),
        abort: new AbortController(),
        journal: Promise.resolve(),
        answerQueue: Promise.resolve(),
        decisionReferences: [],
      };
      runs.set(input.id, run);
      owned = run;
      await record(
        run,
        'authorizing',
        'Recording the explicit local delivery mandate. No native work has been sent.',
      );
      run.worker = worker(run);
      void run.worker.catch(() => {});
      return inspect(task, input.id);
    } catch (error) {
      if (!owned?.worker) {
        owned?.abort.abort();
        if (owned) owned.finished = true;
        adopted?.lease.release();
      }
      throw error;
    } finally {
      starting = false;
      settleStart();
    }
  }
  async function cancel(task: string, id: string, value: unknown) {
    if (await isNative(task, id)) return nativeDriver().cancel(task, id, value);

    const input = z.strictObject({ requestDigest: digest }).parse(value),
      saved = await archive(task, id);
    if (input.requestDigest !== saved.requestDigest)
      throw new Error('Cancellation does not match the exact delivery request');
    const run = runs.get(id);
    if (run && run.request.taskId === task && activeStates.has(run.event?.state ?? 'authorizing')) {
      run.abort.abort();
      await interrupt(run);
    }
    return inspect(task, id);
  }
  async function decisions(task: string, id: string, submission?: string) {
    if (submission)
      return {
        ...(await readDeliveryDecisionSubmission(root, task, id, submission)),
        writable: connection.taskWrites(),
      };
    const saved = await archive(task, id),
      selection = saved.event?.decisionRequest;
    if (!selection)
      return {
        kind: 'delivery-decisions' as const,
        taskId: task,
        delivery: id,
        requestDigest: saved.requestDigest,
        state: 'unavailable' as const,
        questions: [],
        issue: 'This delivery has no retained typed business question.',
        writable: connection.taskWrites(),
      };
    return {
      ...(await reviewDeliveryDecisions(root, task, {
        delivery: id,
        requestDigest: saved.requestDigest,
        ...selection,
      })),
      writable: connection.taskWrites(),
    };
  }
  async function answerDecisions(task: string, id: string, value: unknown) {
    if (!connection.taskWrites()) throw new Error('Task decision writes are disabled');
    const input = deliveryDecisionInputSchema.parse(value),
      saved = await archive(task, id);
    if (input.delivery !== id || input.requestDigest !== saved.requestDigest)
      throw new Error('Answers do not match this exact delivery');
    const run = runs.get(id);
    const answer = async () => {
      const target =
        run &&
        !run.finished &&
        !run.abort.signal.aborted &&
        !closed &&
        connection.enabled() &&
        connection.taskWrites() &&
        run.request.taskId === task &&
        run.digest === saved.requestDigest &&
        run.event?.state === 'awaiting-decision' &&
        run.decisionRequest?.operation === input.operation &&
        run.decisionRequest.progressDigest === input.progressDigest &&
        run.decisionRequest.basisDigest === input.expectedBasisDigest &&
        Date.now() < Date.parse(saved.request.expiresAt)
          ? deliveryDecisionTarget(saved.request, input.expectedBasisDigest)
          : { kind: 'manual' as const };
      const result = await saveDeliveryDecisions(root, task, input, target);
      // Persistence is independent from continuation. An expired or stopped
      // owner must never turn an already saved human answer into a save error.
      let continuation: {
        state: 'continued' | 'not-active' | 'expired' | 'blocked';
        issue?: string;
      };
      try {
        if (Date.now() >= Date.parse(saved.request.expiresAt)) continuation = { state: 'expired' };
        else if (
          run?.decisionReferences.some(
            (ref) => ref.id === result.reference.id && ref.digest === result.reference.digest,
          )
        ) {
          if (
            run.finished ||
            run.abort.signal.aborted ||
            closed ||
            !connection.enabled() ||
            !connection.taskWrites() ||
            run.request.taskId !== task ||
            run.digest !== saved.requestDigest ||
            !activeStates.has(run.event?.state ?? 'authorizing')
          )
            continuation = { state: 'not-active' };
          else {
            await liveAuthority(run);
            continuation = { state: 'continued' };
          }
        } else {
          const progress = await readDeliveryProgress(root, task, {
            delivery: id,
            operation: input.operation,
          });
          if (progress.report.blockers.some((blocker) => blocker.kind !== 'decision'))
            continuation = {
              state: 'blocked',
              issue: 'Other access, conflict or unknown outcomes remain unresolved.',
            };
          else if (
            !run ||
            run.finished ||
            run.abort.signal.aborted ||
            run.request.taskId !== task ||
            run.event?.state !== 'awaiting-decision' ||
            run.decisionRequest?.operation !== input.operation ||
            run.decisionRequest.progressDigest !== input.progressDigest ||
            run.decisionRequest.basisDigest !== input.expectedBasisDigest
          )
            continuation = { state: 'not-active' };
          else {
            active(run);
            if (run.decisionReferences.length >= 2)
              throw new Error('The decision generation limit was reached');
            await assertDeliveryDecisionCurrent(root, task, id, result.reference);
            if (
              !result.decisionIntent ||
              canonical(result.decisionIntent.intent.target) !==
                canonical(deliveryDecisionTarget(run.request, input.expectedBasisDigest))
            )
              throw new Error(
                'The original saved decision has no intent for this exact live delivery; inspect it without replay',
              );
            const refs = [...run.decisionReferences, result.reference];
            const auth = await readDeliveryAuthorization(
              root,
              task,
              run.request.input.authorization.submission,
            );
            if (!auth.record) throw new Error('Original delivery consent is unavailable');
            await assertDeliveryMandate(root, task, {
              id,
              authorization: {
                revision: run.request.input.authorization.submission,
                digest: auth.record.deliveryAuthorization.digest,
              },
              expiresAt: run.request.expiresAt,
              decisions: refs,
            });
            active(run);
            run.decisionReferences = refs;
            run.decisionAnswer = result.reference;
            run.wake?.();
            continuation = { state: 'continued' };
          }
        }
      } catch (error) {
        continuation = {
          state: Date.now() >= Date.parse(saved.request.expiresAt) ? 'expired' : 'blocked',
          issue: String(error).slice(0, 2048),
        };
      }
      // A live wake is not a durable native acknowledgement. The exact round
      // reservation is the local claim and is checked by the archive reader.
      let claim: 'none' | 'claimed' | 'unknown' = 'unknown';
      try {
        if (result.decisionIntent) {
          const current = await archive(task, id);
          claim = current.rounds.some(
            (round) => round.intentId === result.decisionIntent!.intent.id,
          )
            ? 'claimed'
            : 'none';
        }
      } catch {}
      return {
        ...result,
        continuation,
        decisionIntentStatus: {
          decision: result.decisionIntent ? ('saved' as const) : ('unknown' as const),
          notification:
            result.decisionIntent?.intent.target.kind === 'manual'
              ? ('manual' as const)
              : continuation.state === 'continued'
                ? ('queued' as const)
                : ('unknown' as const),
          claim,
          execution: 'not-observed' as const,
        },
      };
    };
    if (!run) return answer();
    const next = run.answerQueue.then(answer);
    run.answerQueue = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  async function summary(task: string) {
    const definition = await readTaskDefinition(await openWorkspace(root), task),
      ref = definition.deliveryAuthorization;
    if (!ref) return null;
    const auth = await readDeliveryAuthorizationRevision(root, task, ref.revision);
    if (!auth.record || auth.record.deliveryAuthorization.digest !== ref.digest)
      throw new Error('Delivery authorization pointer cannot be checked');
    const id = auth.record.deliveryAuthorization.payload.input.deliveryId;
    try {
      // Overview polling retains identity and progress without repeatedly reading
      // all selected observation artifacts. The exact delivery page requests them.
      return await ((await isNative(task, id))
        ? nativeDriver().inspect(task, id)
        : inspect(task, id, false));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new Error(
          'The authorized delivery record is missing; inspect the retained identity without replaying',
        );
      throw error;
    }
  }
  return {
    prepare,
    start,
    inspect: async (task: string, id: string, includeResults = true) =>
      (await isNative(task, id))
        ? nativeDriver().inspect(task, id)
        : inspect(task, id, includeResults),
    observe: async (task: string, id: string) =>
      (await isNative(task, id)) ? nativeDriver().observe(task, id) : inspect(task, id),
    reply: async (task: string, id: string, value: unknown) => {
      if (!(await isNative(task, id)))
        throw new Error('This delivery does not use native goal input');
      return nativeDriver().reply(task, id, value);
    },
    steer: async (task: string, id: string, value: unknown) => {
      if (!(await isNative(task, id))) throw new Error('This work is not a native delivery');
      return nativeDriver().steer(task, id, value);
    },
    inspectSteer: async (task: string, id: string, submission: string) => {
      if (!(await isNative(task, id))) throw new Error('This work is not a native delivery');
      return nativeDriver().inspectSteer(task, id, submission);
    },
    cancel,
    summary,
    decisions,
    answerDecisions,
    async stop() {
      closed = true;
      await native?.stop();
      for (const run of runs.values()) run.abort.abort();
      await startSettled;
      const activeRuns = [...runs.values()].filter((run) =>
        activeStates.has(run.event?.state ?? 'authorizing'),
      );
      for (const run of activeRuns) run.abort.abort();
      await Promise.allSettled(activeRuns.map((run) => interrupt(run)));
      await Promise.all([...runs.values()].map((run) => run.worker));
      await Promise.all([...runs.values()].map((run) => run.answerQueue));
    },
  };
}
