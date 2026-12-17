import { nativeDeliverySteering } from './delivery-native-steer.js';
import { taskResourceContext } from './product-materials.js';
import { goalResultsInstructions } from './delivery-goal-progress.js';
import {
  hostGoalAckSchema,
  nativeGoalIdentityDigest,
  nativeDeliveryBindingSchema as bindingSchema,
} from './host-goal-records.js';
import { validateNativeGoalFeedbackContinuation } from './native-goal-feedback.js';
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
import { deliveryAuthorizedTask, readTask, taskPath } from './task.js';
import { openWorkspace } from './workspace.js';
import { hostDirectory, hostSourceBinding } from './host-sessions.js';
import { hostPolicyDigest } from './review-host-turns.js';
import {
  taskHandoff,
  fixedTaskResourceMarkdown,
  workItemActionContext,
  assertDeliveryMandate,
  type DeliveryMandate,
} from './task-handoff.js';
import {
  deliveryNativeGoalPreviewInputSchema,
  deliveryNativeGoalStartInputSchema,
  deliveryNativeGoalRequestSchema,
  deliveryAnyRequestSchema,
  hostGoalPrepareInputSchema,
  nativeGoalReplySchema,
  parseTask,
  type DeliveryNativeGoalRequest,
} from './schema.js';
type FeedbackContext = Awaited<ReturnType<typeof validateNativeGoalFeedbackContinuation>>;
import type { reviewHostGoals } from './review-host-goals.js';

type Goals = Awaited<ReturnType<typeof reviewHostGoals>>;
type NativeView = Awaited<ReturnType<Goals['inspect']>>;
/** An acceptance receipt proves identity, never current execution state. */
function acknowledgedIdentity(native: NativeView | null) {
  if (!native?.goalAck || !native.goalDispatched || !native.threadId || !native.threadAck)
    return null;
  const ack = hostGoalAckSchema.parse(native.goalAck);
  if (
    ack.id !== native.request.id ||
    ack.taskId !== native.request.taskId ||
    ack.requestDigest !== native.requestDigest ||
    ack.goal.threadId !== native.threadId ||
    ack.goal.objective !== native.request.objective
  )
    throw new Error('The preceding native acknowledgement does not bind its original request');
  const identity = nativeGoalIdentityDigest(ack.goal);
  if (
    (native.goalAnchor && nativeGoalIdentityDigest(native.goalAnchor.goal) !== identity) ||
    (native.goal && nativeGoalIdentityDigest(native.goal) !== identity)
  )
    throw new Error('The preceding native goal contradicts its acknowledgement');
  return identity;
}
type Connection = {
  goals: () => Goals;
  enabled: () => boolean;
  taskWrites: () => boolean;
  acquire: (id: string) => { release: () => void };
};
type Run = {
  request: DeliveryNativeGoalRequest;
  digest: string;
  goals: Goals;
  abort: AbortController;
  lease: { release: () => void };
  stage: 'authorizing' | 'preparing' | 'running';
  worker?: Promise<void>;
  detached: boolean;
  finished: boolean;
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const failureSchema = z.strictObject({
  requestDigest: digest,
  state: z.enum(['failed', 'stopped', 'unknown']),
  issue: z.string().max(4096),
});
function directory(task: string, id: string) {
  taskPath(task);
  deliveryNativeGoalStartInputSchema.shape.id.parse(id);
  return `.clinx/delivery-delegations/${task}/${id}`;
}
async function read(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 1024 * 1024)).toString('utf8'),
  ) as unknown;
}
async function optional(root: string, path: string) {
  try {
    return await read(root, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
async function publish(root: string, path: string, value: unknown) {
  await makePrivateDir(root, dirname(path));
  const bytes = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(bytes) > 1024 * 1024)
    throw new Error('Native delivery record exceeds its read bound');
  await writeNew(await boundedPath(root, path, true), bytes);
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

/** A single explicit submission to the native scheduler. This module observes
 * authority and records facts; it never schedules subsequent native turns. */
export function nativeGoalDeliveries(root: string, connection: Connection) {
  const runs = new Map<string, Run>();
  let closed = false,
    starting = false;
  let startSettled: Promise<void> = Promise.resolve();

  function available() {
    if (closed || !connection.enabled() || !connection.taskWrites())
      throw new Error('Native delivery requires the current task-write and host capabilities');
  }
  async function archive(task: string, id: string) {
    const request = deliveryNativeGoalRequestSchema.parse(
      await read(root, `${directory(task, id)}/request.json`),
    );
    if (
      request.taskId !== task ||
      request.input.id !== id ||
      request.cwd !== request.input.cwd ||
      request.sourceBindingDigest !== request.input.expectedSourceBindingDigest
    )
      throw new Error('Native delivery request identity or project binding changed');
    return { request, requestDigest: sha256(canonical(request)) };
  }

  async function retainedDeliverySettled(
    task: string,
    priorId: string,
    expectedDigest: string,
    nextId: string,
    canReconcile: boolean,
  ) {
    let prior = await inspect(task, priorId);
    if (prior.requestDigest !== expectedDigest)
      throw new Error('The native delivery reservation changed during inspection');
    const rawFailure = await optional(root, `${directory(task, priorId)}/start-result.json`);
    const refusal = rawFailure ? failureSchema.parse(rawFailure) : null;
    if (refusal && refusal.requestDigest !== prior.requestDigest)
      throw new Error('The prior native delivery refusal cannot be verified');
    const child = prior.nativeGoal;
    const notStarted =
      refusal &&
      refusal.state !== 'unknown' &&
      ((!child && !prior.issue) || (child && child.goalDispatched === false && !child.goal));
    if (notStarted) {
      await runs.get(priorId)?.worker;
      return;
    }
    if (!child?.threadId)
      throw new Error(
        'The previous native delivery is unresolved; inspect or observe that same goal before starting another',
      );
    try {
      await connection.goals().observe(task, priorId);
    } catch (error) {
      const recoverAccepted = !prior.continuationBasis && prior.state === 'unknown';
      const identity = recoverAccepted ? acknowledgedIdentity(child) : child.goalIdentityDigest;
      if (!canReconcile || !identity || (!prior.continuationBasis && !recoverAccepted)) throw error;
      // An explicit continuation may obtain fresh terminal evidence on its selected host.
      // The old unknown observation remains unchanged; neither receipts nor old witnesses
      // establish present termination or transfer the old observer/reply authority.
      await connection.goals().reconcileTerminal(task, {
        id: priorId,
        requestDigest: child.requestDigest,
        goalIdentityDigest: identity,
        nextDeliveryId: nextId,
        ...(recoverAccepted ? { identitySource: 'acknowledged-goal' as const } : {}),
      });
      const after = await inspect(task, priorId);
      if (
        after.requestDigest !== expectedDigest ||
        (recoverAccepted
          ? after.issue !== prior.issue ||
            canonical(after.nativeGoal?.goalAck) !== canonical(child.goalAck) ||
            canonical(after.continuationBasis) !== canonical(prior.continuationBasis)
          : after.issue || !after.continuationBasis)
      )
        throw new Error('The preceding delivery changed during terminal reconciliation');
      await runs.get(priorId)?.worker;
      return;
    }
    prior = await inspect(task, priorId);
    const thread = prior.nativeGoal?.observation?.thread.status.type;
    if (
      prior.requestDigest !== expectedDigest ||
      prior.issue ||
      !['idle', 'notLoaded'].includes(thread ?? '') ||
      !(
        prior.nativeState === 'complete' ||
        (prior.nativeState === 'paused' && prior.stopCheck?.state === 'confirmed')
      )
    )
      throw new Error(
        'The previous native delivery is active or unresolved; inspect or stop that same goal before starting another',
      );
    await runs.get(priorId)?.worker;
  }

  /** Current task pointers can be revoked or replaced while native work remains
   * active. Read every retained native reservation for this task, not a latest
   * record or a second registry. The bounded read can refuse a new submission;
   * it never limits the duration or turns of an already authorized native goal. */
  async function priorDeliverySettled(task: string, nextId: string, canReconcile = false) {
    const parent = dirname(directory(task, nextId));
    let entries;
    try {
      entries = await opendir(await boundedPath(root, parent));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    let count = 0,
      bytesRead = 0;
    const prior: { id: string; digest: string }[] = [];
    for await (const entry of entries) {
      if (!/^[a-f0-9-]{36}$/.test(entry.name) || entry.name === nextId) continue;
      if (++count > 1024)
        throw new Error(
          'Native delivery reservation history exceeds this read budget; no new goal was started',
        );
      let bytes: Buffer;
      try {
        bytes = await readBounded(
          await boundedPath(root, `${parent}/${entry.name}/request.json`),
          256 * 1024,
        );
      } catch {
        throw new Error(
          'A native delivery reservation is unreadable or incomplete; inspect it before starting another',
        );
      }
      bytesRead += bytes.length;
      if (bytesRead > 16 * 1024 * 1024)
        throw new Error(
          'Native delivery reservation history exceeds this read budget; no new goal was started',
        );
      const request = deliveryAnyRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (request.taskId !== task || request.input.id !== entry.name)
        throw new Error('A native delivery reservation belongs to another identity');
      if (request.version === 2) prior.push({ id: entry.name, digest: sha256(canonical(request)) });
    }
    for (const item of prior)
      await retainedDeliverySettled(task, item.id, item.digest, nextId, canReconcile);
  }
  async function authority(
    request: DeliveryNativeGoalRequest,
    full = false,
  ): Promise<DeliveryMandate> {
    const input = request.input;
    const workspace = await openWorkspace(root);
    const auth = await readDeliveryAuthorization(
      root,
      request.taskId,
      input.authorization.submission,
    );
    if (
      !auth.record ||
      auth.requestDigest !== sha256(canonical(input.authorization)) ||
      sha256(canonical(workspace.config)) !== input.authorization.expectedConfigDigest ||
      (await hostSourceBinding(root, request.taskId)) !== request.sourceBindingDigest
    )
      throw new Error('The native delivery authority or declared project binding changed');
    const original = deliveryAuthorizedTask(
      parseTask(auth.record.previous),
      auth.record.deliveryAuthorization.payload,
    );
    const scope = (task: ReturnType<typeof parseTask>) => ({
      mode: task.mode,
      scope: task.scope,
      invariants: task.invariants,
      authority: task.authority,
      nonGoals: task.nonGoals,
      sources: task.sources ?? workspace.config.sources.map((source) => source.id),
      context: task.context,
      deliveryAuthorization: task.deliveryAuthorization ?? null,
      ...(input.selection.workItem
        ? {
            workItem:
              task.workItems?.find((item) => item.id === input.selection.workItem!.id) ?? null,
          }
        : {}),
    });
    if (canonical(scope(auth.contract)) !== canonical(scope(original)))
      throw new Error(
        'The native delivery authority or engineering scope was withdrawn or changed',
      );
    const mandate: DeliveryMandate = {
      driver: 'native-goal',
      id: input.id,
      authorization: {
        revision: input.authorization.submission,
        digest: auth.record.deliveryAuthorization.digest,
      },
      ...(input.selection.workItem ? { workItem: input.selection.workItem } : {}),
      ...(input.selection.feedbackContinuation
        ? {
            feedback: {
              id: input.selection.feedbackContinuation.feedback,
              selection: input.selection.feedbackContinuation.selection,
            },
          }
        : {}),
    };
    if (full) await assertDeliveryMandate(root, request.taskId, mandate);
    return mandate;
  }
  async function continuationContext(
    task: string,
    input: Pick<DeliveryNativeGoalRequest['input'], 'selection' | 'continuationContextDigest'>,
    nextDeliveryId?: string,
  ) {
    const selected = input.selection.continuation;
    if (!selected) return undefined;
    const saved = await archive(task, selected.delivery);
    if (saved.requestDigest !== selected.requestDigest)
      throw new Error('The selected preceding delivery request changed');
    const prior = await inspect(task, selected.delivery);
    if (prior.requestDigest !== selected.requestDigest)
      throw new Error('The preceding delivery request changed during preparation');
    const native = prior.nativeGoal;
    const acceptedIdentity = acknowledgedIdentity(native);
    if (!prior.continuationBasis) {
      if (prior.state !== 'unknown' || !native || !acceptedIdentity || !nextDeliveryId)
        throw new Error(
          'The preceding delivery must be confirmed complete, stopped, or never submitted before continuing',
        );
      await retainedDeliverySettled(
        task,
        selected.delivery,
        selected.requestDigest,
        nextDeliveryId,
        true,
      );
    }
    const identity = native?.goalIdentityDigest ?? acceptedIdentity;
    const reference = {
      delivery: selected.delivery,
      requestDigest: saved.requestDigest,
      ...(native ? { nativeRequestDigest: native.requestDigest } : {}),
      ...(identity ? { goalIdentityDigest: identity } : {}),
    };
    if (
      (selected.nativeRequestDigest !== undefined &&
        selected.nativeRequestDigest !== reference.nativeRequestDigest) ||
      (selected.goalIdentityDigest !== undefined &&
        selected.goalIdentityDigest !== reference.goalIdentityDigest)
    )
      throw new Error('The preceding native goal identity differs from the selected continuation');
    const context = {
      reference,
      original: {
        ...reference,
        threadId: native?.threadId ?? null,
        state: prior.nativeState ?? (native?.goalDispatched ? 'unknown' : 'not-started'),
        cwd: saved.request.cwd,
        ...(saved.request.input.selection.source
          ? { source: saved.request.input.selection.source }
          : {}),
        instruction: saved.request.input.selection.instruction ?? null,
      },
      records: {
        request: `${directory(task, selected.delivery)}/request.json`,
        handoff: native?.request.handoff ?? null,
        native: native ? dirname(native.request.handoff.path) : null,
      },
    };
    const contextDigest = sha256(canonical(context));
    if (
      input.continuationContextDigest !== undefined &&
      input.continuationContextDigest !== contextDigest
    )
      throw new Error('The original delivery continuation context changed after preparation');
    return { ...context, digest: contextDigest };
  }
  function continuationMarkdown(
    context: Awaited<ReturnType<typeof continuationContext>>,
    locale: 'en' | 'zh-CN',
  ) {
    if (!context) return '';
    return (
      '\n\n## ' +
      (locale === 'zh-CN'
        ? '沿原交付继续完成需求'
        : 'Continue the requirement from its original delivery') +
      '\n\n' +
      (locale === 'zh-CN'
        ? '本次开始新的持续交付，原目标保持已完成或已停止，不重开、不重放。先读取以下准确的原交付记录和已有成果，核对当前代码、运行环境及外部操作的实际状态，再推进仍未满足的需求。原有输出和完成状态只是上下文，不代表业务验收，也不授予额外权限。对效果未知的操作先核对事实，不能照着原命令重新执行。'
        : 'This starts a new continuous delivery. The preceding goal stays completed or stopped and is not resumed or replayed. Read the exact original records and retained results below, reconcile the current code, runtime and external effects, then advance the remaining requirement. Previous output and completion are context, not business acceptance or extra authority. Inspect actions with unknown effects before deciding what remains; never replay the earlier commands blindly.') +
      '\n\n```json\n' +
      JSON.stringify(context, null, 2) +
      '\n```\n'
    );
  }
  async function feedbackContext(
    task: string,
    input: Pick<DeliveryNativeGoalRequest['input'], 'selection' | 'feedbackContextDigest'>,
  ) {
    const selected = input.selection.feedbackContinuation;
    if (!selected) return undefined;
    const context = await validateNativeGoalFeedbackContinuation(root, task, selected);
    if (input.feedbackContextDigest !== undefined && context.digest !== input.feedbackContextDigest)
      throw new Error('The exact feedback continuation context changed since inspection');
    return context;
  }
  function feedbackOptions(context: FeedbackContext | undefined) {
    return context
      ? { feedback: context.feedback, feedbackSelection: context.feedbackSelection }
      : {};
  }
  function feedbackMarkdown(context: FeedbackContext | undefined, locale: 'en' | 'zh-CN') {
    if (!context) return '';
    return (
      '\n\n## ' +
      (locale === 'zh-CN'
        ? '基于已完成交付的准确反馈继续完善'
        : 'Repair exact feedback from a completed delivery') +
      '\n\n' +
      (locale === 'zh-CN'
        ? '本次明确开始创建新的原生交付目标。原目标保持已完成，不重开、不重放。读取上述反馈原件与以下准确成果来源，在当前任务及本次授权范围内调查、实施并检查修复；反馈状态、宿主完成与业务验收仍分别记录。'
        : 'This explicit start creates a new native delivery goal. The original goal stays completed and is not resumed or replayed. Read the selected original feedback and exact result origins below; investigate, implement and check the repair within the current task and this consent. Feedback state, host completion and business acceptance remain separate facts.') +
      '\n\n```json\n' +
      JSON.stringify(
        {
          original: context.original,
          feedback: context.feedback,
          feedbackSelection: context.feedbackSelection,
          origin: context.origin,
          selectedBy: context.selectedBy,
          contextDigest: context.digest,
        },
        null,
        2,
      ) +
      '\n```\n'
    );
  }
  async function reviewedResources(
    task: string,
    input: Pick<DeliveryNativeGoalRequest['input'], 'resourceContextDigest'>,
  ) {
    const resources = await taskResourceContext(root, task);
    if (resources.digest !== input.resourceContextDigest)
      throw new Error(
        'The reviewed task resource context changed or was not bound. Prepare the exact current delivery again.',
      );
    return resources;
  }
  async function beforeSend(run: Run, full = true) {
    available();
    if (run.abort.signal.aborted || run.detached)
      throw new Error('Native delivery was stopped before submission');
    await authority(run.request, full);
    if (full) {
      await reviewedResources(run.request.taskId, run.request.input);
      await feedbackContext(run.request.taskId, run.request.input);
      await workItemActionContext(
        root,
        run.request.taskId,
        run.request.input.selection.workItem,
        run.request.input.selection.source,
        undefined,
        'build',
      );
      await continuationContext(run.request.taskId, run.request.input, run.request.input.id);
      if (
        run.request.input.selection.continuation ||
        run.request.input.selection.feedbackContinuation
      )
        await priorDeliverySettled(run.request.taskId, run.request.input.id, true);
    }
    available();
    if (run.abort.signal.aborted || run.detached)
      throw new Error('Native delivery was stopped before submission');
  }
  function preparedView(
    input: DeliveryNativeGoalRequest['input'],
    markdown: string,
    candidate: ReturnType<typeof parseTask>,
  ) {
    return {
      driver: 'native-goal' as const,
      input: input.selection,
      markdown,
      cwd: input.cwd,
      checkout: { state: 'unavailable' as const },
      native: null,
      delivery: {
        input,
        candidate,
        scope: 'local-engineering' as const,
        execution: input.authorization.execution!,
        nativePolicyPending: true,
        continuous: true,
      },
    };
  }
  async function retainedPreparation(
    task: string,
    selection: DeliveryNativeGoalRequest['input']['selection'],
  ) {
    if (!selection.requestId) return null;
    const value = await optional(
      root,
      `.clinx/delivery-preparations/${task}/${selection.requestId}.json`,
    );
    if (!value) return null;
    const saved = z
      .strictObject({
        selection: deliveryNativeGoalPreviewInputSchema,
        input: deliveryNativeGoalStartInputSchema,
        markdown: z.string(),
        candidate: z.unknown(),
      })
      .parse(value);
    if (
      canonical(saved.selection) !== canonical(selection) ||
      saved.input.id !== selection.requestId
    )
      throw new Error('This delivery request ID already belongs to another exact intent');
    return preparedView(saved.input, saved.markdown, parseTask(saved.candidate));
  }
  async function prepare(task: string, value: unknown) {
    available();
    taskPath(task);
    const requested = deliveryNativeGoalPreviewInputSchema.parse(value);
    const retained = await retainedPreparation(task, requested);
    if (retained) {
      await continuationContext(task, retained.delivery.input, retained.delivery.input.id);
      return retained;
    }
    const id = requested.requestId ?? randomUUID();
    let selection = requested;
    const workspace = await openWorkspace(root);
    const raw = await read(root, `${taskPath(task)}/contract.json`);
    const state = await readTask(workspace, task);
    const feedback = await feedbackContext(task, { selection });
    const continuation = await continuationContext(task, { selection }, id);
    if (continuation) selection = { ...selection, continuation: continuation.reference };
    const originalSource = feedback?.original.source ?? continuation?.original.source;
    if (selection.source === undefined && originalSource !== undefined)
      selection = { ...selection, source: originalSource };
    await workItemActionContext(
      root,
      task,
      selection.workItem,
      selection.source,
      undefined,
      'build',
    );
    const resources = await taskResourceContext(root, task);
    const handoff = await taskHandoff(root, task, {
      focus: 'build',
      locale: selection.locale,
      ...(selection.workItem ? { workItem: selection.workItem } : {}),
      ...feedbackOptions(feedback),
    });
    const target = await hostDirectory(root, task, selection.source);
    const sourceBindingDigest = await hostSourceBinding(root, task);
    const execution = {
      kind: 'native-goal' as const,
      ...(selection.tokenBudget === undefined ? {} : { tokenBudget: selection.tokenBudget }),
    };
    const authorization = await previewDeliveryAuthorization(root, task, {
      deliveryId: id,
      intent: 'local-delivery',
      locale: selection.locale,
      execution,
      expectedConfigDigest: sha256(canonical(workspace.config)),
      expectedContractDigest: sha256(canonical(raw)),
    });
    const input = deliveryNativeGoalStartInputSchema.parse({
      version: 2,
      kind: 'clinx-delivery-start',
      id,
      selection,
      authorization: authorization.saveInput,
      expectedDigest: handoff.digest,
      expectedTaskDigest: state.taskDigest,
      expectedSourceBindingDigest: sourceBindingDigest,
      ...(resources.digest ? { resourceContextDigest: resources.digest } : {}),
      ...(feedback ? { feedbackContextDigest: feedback.digest } : {}),
      ...(continuation ? { continuationContextDigest: continuation.digest } : {}),
      cwd: target.directory,
    });
    // A named intent retains its immutable envelope before dispatch. This is
    // neither engineering consent nor native work; racing tabs read one envelope.
    const markdown =
      handoff.markdown +
      fixedTaskResourceMarkdown(resources, selection.locale) +
      continuationMarkdown(continuation, selection.locale) +
      feedbackMarkdown(feedback, selection.locale);
    if (requested.requestId) {
      try {
        await publish(root, `.clinx/delivery-preparations/${task}/${requested.requestId}.json`, {
          selection: requested,
          input,
          markdown,
          candidate: authorization.candidate,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const retained = await retainedPreparation(task, requested);
        if (!retained) throw new Error('The delivery preparation reservation is unavailable');
        return retained;
      }
    }
    // No native call, thread creation, resume, or model work belongs to preview.
    return preparedView(input, markdown, authorization.candidate);
  }
  async function inspect(task: string, id: string) {
    const saved = await archive(task, id);
    const run = runs.get(id);
    const path = directory(task, id);
    let native: NativeView | null = null,
      issue: string | null = null;
    let failure: z.infer<typeof failureSchema> | null = null;
    try {
      const rawFailure = await optional(root, `${path}/start-result.json`);
      if (rawFailure) {
        failure = failureSchema.parse(rawFailure);
        if (failure.requestDigest !== saved.requestDigest)
          throw new Error('Native delivery failure belongs to another request');
      }
      const rawBinding = await optional(root, `${path}/native-binding.json`);
      if (rawBinding) {
        const binding = bindingSchema.parse(rawBinding);
        if (binding.requestDigest !== saved.requestDigest)
          throw new Error('Native goal binding belongs to another delivery');
        try {
          native = await connection.goals().inspect(task, id);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (native) {
          const child = z
            .object({ id: z.string(), taskId: z.string(), inputDigest: digest, cwd: z.string() })
            .parse(native.request);
          if (
            child.id !== id ||
            child.taskId !== task ||
            child.cwd !== saved.request.cwd ||
            child.inputDigest !== binding.inputDigest ||
            native.inputDigest !== binding.inputDigest
          )
            throw new Error(
              'Native goal does not belong to this exact delivery and original handoff',
            );
        }
      }
      if (native?.nativeIssue) issue = native.nativeIssue;
      if ((await archive(task, id)).requestDigest !== saved.requestDigest)
        throw new Error('Native delivery changed during inspection');
    } catch (error) {
      issue = String(error).slice(0, 4096);
      native = null;
    }
    const status = native?.goal?.status ?? null;
    const threadState = native?.observation?.thread.status;
    const stoppedThread = threadState?.type;
    const stopConfirmed =
      status === 'paused' && ['idle', 'notLoaded'].includes(stoppedThread ?? '');
    const completionConfirmed =
      !issue && status === 'complete' && ['idle', 'notLoaded'].includes(stoppedThread ?? '');
    // Retained reply attempts are original records, not proof of acknowledgement.
    // Only a verified completed, inactive goal supersedes their live input state.
    const pending = completionConfirmed ? 0 : (native?.pending.length ?? 0);
    const activeFlags = threadState?.type === 'active' ? (threadState.activeFlags ?? []) : [];
    const waitingFlags = activeFlags.filter((flag) =>
      ['waitingOnApproval', 'waitingOnUserInput'].includes(flag),
    );
    const nativeWaiting = waitingFlags.length
      ? {
          flags: waitingFlags,
          replyAvailable: pending > 0,
          requiresNativeClient: pending === 0,
        }
      : null;
    const activeTurns = (native?.turns ?? []).filter((turn) => turn.state === 'inProgress');
    const steering = {
      available:
        !issue &&
        status === 'active' &&
        !!native?.connected &&
        threadState?.type === 'active' &&
        activeFlags.length === 0 &&
        pending === 0 &&
        activeTurns.length === 1 &&
        !!native.goalIdentityDigest,
      expectedTurnId: activeTurns.length === 1 ? activeTurns[0]!.turnId : null,
      goalIdentityDigest: native?.goalIdentityDigest ?? null,
    };
    const preparing = Boolean(run && !run.finished && !run.detached && !native?.goal);
    const notStarted = Boolean(
      failure &&
      failure.state !== 'unknown' &&
      ((!native && !issue) || (native && native.goalDispatched === false && !native.goal)),
    );
    const continuationBasis =
      notStarted || (!issue && (completionConfirmed || stopConfirmed))
        ? { id, requestDigest: saved.requestDigest }
        : null;
    const permissionBlocked = notStarted && !!native?.threadAck && !writable(native.nativePolicy);
    const state = notStarted
      ? failure!.state === 'stopped'
        ? ('stopped' as const)
        : permissionBlocked
          ? ('blocked' as const)
          : ('failed' as const)
      : issue
        ? ('unknown' as const)
        : status === 'paused'
          ? stopConfirmed
            ? ('stopped' as const)
            : ('unknown' as const)
          : completionConfirmed
            ? ('awaiting-review' as const)
            : pending || nativeWaiting
              ? ('awaiting-decision' as const)
              : status === 'complete'
                ? ('unknown' as const)
                : status === 'blocked' || status === 'budgetLimited' || status === 'usageLimited'
                  ? ('blocked' as const)
                  : status === 'active'
                    ? ('running' as const)
                    : failure
                      ? failure.state
                      : preparing
                        ? run!.stage
                        : ('unknown' as const);
    return {
      version: 2 as const,
      kind: 'delivery-delegation' as const,
      driver: 'native-goal' as const,
      taskId: task,
      id,
      requestDigest: saved.requestDigest,
      inputDigest: sha256(canonical(saved.request.input)),
      instruction: saved.request.input.selection.instruction ?? '',
      selection: saved.request.input.selection,
      feedback: saved.request.input.selection.feedbackContinuation
        ? {
            id: saved.request.input.selection.feedbackContinuation.feedback,
            ...saved.request.input.selection.feedbackContinuation.selection,
          }
        : null,
      source: saved.request.input.selection.source ?? null,
      continuationBasis,
      steering,
      state,
      executionOwner: 'native' as const,
      ownerPresent: Boolean(native?.connected),
      observationConnected: Boolean(native?.connected),
      advancing:
        !issue &&
        status === 'active' &&
        Boolean(native?.connected) &&
        threadState?.type === 'active' &&
        activeFlags.length === 0 &&
        pending === 0,
      nativeWaiting,
      nativeGoal: native,
      nativeState: status,
      stopCheck:
        status === 'paused'
          ? {
              state: stopConfirmed ? ('confirmed' as const) : ('unresolved' as const),
              reason: stopConfirmed
                ? 'The paused goal and inactive native thread were observed together.'
                : 'Future goal work is paused, but stopping the current native turn is not confirmed.',
            }
          : null,
      operation: null,
      firstOperation: null,
      operationReady: false,
      nativeGoalReady: Boolean(native?.threadId),
      rounds: [],
      budget: null,
      continuation: null,
      progress: null,
      progressDigest: null,
      progressIssue: null,
      selectedResults: null,
      resultsPendingInspection: false,
      resultsIssue: null,
      pendingRequests: pending,
      authorization: { revision: saved.request.input.authorization.submission },
      message:
        issue ??
        (completionConfirmed
          ? 'The native goal reports completion. Review the actual changes, original checks and usable results; business acceptance is not inferred.'
          : status === 'paused'
            ? stopConfirmed
              ? 'The paused native goal and inactive thread were confirmed. Review the retained effects; no business acceptance is inferred.'
              : 'Future native goal work is paused, but the current turn has not been confirmed stopped. Check the exact native history; no work is replayed.'
            : pending
              ? 'The native host needs an explicit response for this same delivery.'
              : nativeWaiting
                ? 'The native thread is waiting for approval or user input, but this observer does not hold the original request. Handle it in the original native host; rechecking does not recreate or replay that request.'
                : status === 'complete'
                  ? 'The native goal reports completion, but the original native thread is not confirmed inactive. Inspect the exact native state; no acceptance is inferred.'
                  : status === 'active'
                    ? native?.connected
                      ? threadState?.type === 'active'
                        ? 'The native host owns continuous delivery within the original scope. No clinx time or round limit applies; existing host permissions and configuration remain in effect.'
                        : 'The native goal remains active, but no currently executing native turn was observed. Inspect the original host state; no turn is started by this read.'
                      : 'The last retained native goal state is active. This observer is disconnected; check the original host for its current state. No work is resumed or replayed.'
                    : status === 'blocked' ||
                        status === 'budgetLimited' ||
                        status === 'usageLimited'
                      ? 'The native host reports that delivery needs attention. Inspect its original state and remaining work.'
                      : (failure?.issue ??
                        (preparing
                          ? 'Preparing this explicit native delivery; no additional start is required.'
                          : 'Native delivery needs checking. Reading this record does not submit, resume or replay work.'))),
      issue,
    };
  }
  async function fail(run: Run, state: 'failed' | 'stopped' | 'unknown', error: unknown) {
    const path = `${directory(run.request.taskId, run.request.input.id)}/start-result.json`;
    const value = { requestDigest: run.digest, state, issue: String(error).slice(0, 4096) };
    try {
      await publish(root, path, value);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    }
  }
  async function pauseNative(run: Run) {
    const view = await inspect(run.request.taskId, run.request.input.id);
    const current = view.nativeGoal;
    if (!current?.goalIdentityDigest)
      throw new Error('Native goal identity is unconfirmed; no stop is inferred');
    return run.goals.pause(run.request.taskId, {
      id: run.request.input.id,
      requestDigest: current.requestDigest,
      goalIdentityDigest: current.goalIdentityDigest,
    });
  }
  async function work(run: Run) {
    const task = run.request.taskId,
      input = run.request.input;
    let nativeAttempted = false;
    try {
      const auth = await saveDeliveryAuthorization(root, task, input.authorization, {
        beforeCommit: async () => {
          available();
          if (run.abort.signal.aborted) throw new Error('Native delivery stopped before consent');
          await priorDeliverySettled(
            task,
            input.id,
            Boolean(input.selection.continuation || input.selection.feedbackContinuation),
          );
          await reviewedResources(task, input);
          const feedback = await feedbackContext(task, input);
          await continuationContext(task, input, input.id);
          await workItemActionContext(
            root,
            task,
            input.selection.workItem,
            input.selection.source,
            undefined,
            'build',
          );
          const current = await taskHandoff(root, task, {
            focus: 'build',
            locale: input.selection.locale,
            ...(input.selection.workItem ? { workItem: input.selection.workItem } : {}),
            ...feedbackOptions(feedback),
          });
          const state = await readTask(await openWorkspace(root), task);
          if (
            current.digest !== input.expectedDigest ||
            state.taskDigest !== input.expectedTaskDigest ||
            (await hostSourceBinding(root, task)) !== input.expectedSourceBindingDigest ||
            (await hostDirectory(root, task, input.selection.source)).directory !== input.cwd
          )
            throw new Error(
              'Original delivery context or project changed before consent was recorded',
            );
        },
      });
      if (auth.state !== 'saved' || !auth.record)
        throw new Error(auth.issue ?? 'Native delivery consent is unconfirmed');
      run.stage = 'preparing';
      const mandate = await authority(run.request, true);
      const feedback = await feedbackContext(task, input);
      const continuation = await continuationContext(task, input, input.id);
      const resources = await reviewedResources(task, input);
      const handoff = await taskHandoff(root, task, {
        focus: 'build',
        locale: input.selection.locale,
        delivery: mandate,
        ...(input.selection.workItem ? { workItem: input.selection.workItem } : {}),
        ...feedbackOptions(feedback),
      });
      const state = await readTask(await openWorkspace(root), task);
      const full =
        handoff.markdown +
        fixedTaskResourceMarkdown(resources, input.selection.locale) +
        continuationMarkdown(continuation, input.selection.locale) +
        feedbackMarkdown(feedback, input.selection.locale) +
        goalResultsInstructions(task, input.id, input.selection.locale) +
        (input.selection.instruction
          ? '\n\n## User request for this delivery\n\n' + input.selection.instruction + '\n'
          : '');
      const nativeInput = hostGoalPrepareInputSchema.parse({
        id: input.id,
        ...(input.selection.source ? { source: input.selection.source } : {}),
        locale: input.selection.locale,
        objective:
          input.selection.locale === 'zh-CN'
            ? (input.selection.workItem ? '持续完成本次选定工作项：' : '持续交付本需求：') +
              Array.from(
                input.selection.workItem
                  ? state.task.workItems!.find((item) => item.id === input.selection.workItem!.id)!
                      .title
                  : state.task.title,
              )
                .slice(0, 512)
                .join('') +
              '。完整要求见本次明确授权的交接原件。持续调查、实施、检查和修复，直到有可审阅的成果、必要的业务决定或用户主动停止；保持原权限，不推断业务验收。'
            : (input.selection.workItem
                ? 'Continuously deliver this selected work item: '
                : 'Continuously deliver this requirement: ') +
              Array.from(
                input.selection.workItem
                  ? state.task.workItems!.find((item) => item.id === input.selection.workItem!.id)!
                      .title
                  : state.task.title,
              )
                .slice(0, 512)
                .join('') +
              '. Read the complete explicitly authorized handoff. Investigate, implement, check and repair until results are ready for review, a necessary human decision or the user stops. Preserve existing authority; do not infer acceptance.',
        handoff: full,
        contextDigest: handoff.digest,
        taskDigest: state.taskDigest,
        ...(input.selection.tokenBudget === undefined
          ? {}
          : { tokenBudget: input.selection.tokenBudget }),
      });
      await publish(root, `${directory(task, input.id)}/native-binding.json`, {
        requestDigest: run.digest,
        inputDigest: sha256(canonical(nativeInput)),
        contextDigest: handoff.digest,
        taskDigest: state.taskDigest,
      });
      await beforeSend(run);
      nativeAttempted = true;
      const controls = {
        signal: run.abort.signal,
        beforeSend: () => beforeSend(run),
        afterCreate: async (policy: unknown) => {
          if (!writable(policy))
            throw new Error(
              'Native delivery requires an existing writable host policy; no permission was changed',
            );
          const native = policy as Record<string, unknown>;
          if (native.cwd !== run.request.cwd) throw new Error('Native delivery directory changed');
          hostPolicyDigest(policy);
          await beforeSend(run);
        },
      };
      const prepared = await run.goals.prepare(task, nativeInput, controls);
      if (prepared.state !== 'prepared' || !prepared.policyDigest)
        throw new Error(
          'Native goal preparation is not confirmed; the original request was retained without replay',
        );
      if (!writable(prepared.nativePolicy))
        throw new Error('Native delivery requires an existing writable host policy');
      await beforeSend(run);
      await run.goals.start(
        task,
        {
          id: input.id,
          requestDigest: prepared.requestDigest,
          policyDigest: prepared.policyDigest,
        },
        controls,
      );
      run.stage = 'running';
      // The host schedules every subsequent turn. This observer only notices
      // revocation; source bytes and normal progress are not authorization changes.
      while (!closed && !run.detached && !run.abort.signal.aborted) {
        const current = await run.goals.inspect(task, input.id);
        if (
          current.nativeIssue ||
          ['complete', 'paused'].includes(current.goal?.status ?? '') ||
          !current.connected
        )
          break;
        try {
          await authority(run.request);
        } catch (error) {
          run.abort.abort();
          try {
            await pauseNative(run);
          } catch {
            /* Preserve the adapter's unknown stop outcome. */
          }
          await fail(run, 'unknown', error);
          break;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 250);
          timer.unref();
        });
      }
    } catch (error) {
      let unknown = nativeAttempted;
      if (nativeAttempted) {
        try {
          const retained = await run.goals.inspect(task, input.id);
          if (retained.goalDispatched === false && retained.threadAck && !retained.goal)
            unknown = false;
        } catch {
          /* An unavailable send record never proves refusal. */
        }
      }
      await fail(run, unknown ? 'unknown' : run.abort.signal.aborted ? 'stopped' : 'failed', error);
    } finally {
      run.finished = true;
      run.lease.release();
    }
  }
  async function start(task: string, value: unknown) {
    const input = deliveryNativeGoalStartInputSchema.parse(value);
    const path = directory(task, input.id);
    if (await optional(root, `${path}/request.json`)) {
      const saved = await archive(task, input.id);
      if (canonical(saved.request.input) !== canonical(input))
        throw new Error('Delivery identity already belongs to another request');
      return inspect(task, input.id);
    }
    available();
    if (starting) throw new Error('Another native delivery start is being recorded');
    starting = true;
    let settle!: () => void;
    startSettled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    let lease: ReturnType<Connection['acquire']> | undefined;
    let run: Run | undefined;
    try {
      await priorDeliverySettled(
        task,
        input.id,
        Boolean(input.selection.continuation || input.selection.feedbackContinuation),
      );
      available();
      lease = connection.acquire(input.id);
      const request = deliveryNativeGoalRequestSchema.parse({
        version: 2,
        driver: 'native-goal',
        taskId: task,
        input,
        cwd: input.cwd,
        sourceBindingDigest: input.expectedSourceBindingDigest,
        createdAt: new Date().toISOString(),
      });
      await publish(root, `${path}/request.json`, request);
      run = {
        request,
        digest: sha256(canonical(request)),
        goals: connection.goals(),
        abort: new AbortController(),
        lease,
        stage: 'authorizing',
        detached: false,
        finished: false,
      };
      runs.set(input.id, run);
      run.worker = work(run);
      void run.worker.catch(() => {});
      return inspect(task, input.id);
    } catch (error) {
      if (!run?.worker) lease?.release();
      throw error;
    } finally {
      starting = false;
      settle();
    }
  }
  async function observe(task: string, id: string) {
    await archive(task, id);
    // Observation is always read-only, including after this observer process was lost.
    await connection.goals().observe(task, id);
    return inspect(task, id);
  }
  async function cancel(task: string, id: string, value: unknown) {
    const selected = z.strictObject({ requestDigest: digest }).parse(value);
    const saved = await archive(task, id);
    if (selected.requestDigest !== saved.requestDigest)
      throw new Error('Stop does not match this exact native delivery');
    const run = runs.get(id);
    run?.abort.abort();
    let checked = await inspect(task, id);
    let native = checked.nativeGoal;
    if (!native) {
      if (checked.issue)
        throw new Error(
          'The exact native delivery binding cannot be verified; no control was sent',
        );
      if (run) await run.worker;
      return inspect(task, id);
    }
    if (!native.goalIdentityDigest && native.goalDispatched && native.threadId) {
      // The explicit stop also authorizes this exact read. A lost set ACK does
      // not require another user gesture or permit another goal submission.
      await connection.goals().observe(task, id);
      checked = await inspect(task, id);
      native = checked.nativeGoal;
      if (!native)
        throw new Error('The exact native delivery binding cannot be verified after observation');
    }
    if (native.goalIdentityDigest) {
      const stopped = await connection.goals().pause(task, {
        id,
        requestDigest: native.requestDigest,
        goalIdentityDigest: native.goalIdentityDigest,
      });
      const view = await inspect(task, id);
      if (stopped.stopCheck?.state === 'unresolved')
        return {
          ...view,
          state: 'unknown' as const,
          stopCheck: stopped.stopCheck,
          message: stopped.stopCheck.reason,
        };
      return view;
    }
    return inspect(task, id);
  }
  async function reply(task: string, id: string, value: unknown) {
    available();
    const selected = nativeGoalReplySchema.parse(value);
    const saved = await archive(task, id);
    if (selected.requestDigest !== saved.requestDigest)
      throw new Error('Reply does not match this exact native delivery');
    await authority(saved.request);
    const current = await inspect(task, id);
    if (current.issue || !current.nativeGoal)
      throw new Error('The exact native delivery cannot be verified');
    await connection.goals().reply(
      task,
      id,
      { ...selected, requestDigest: current.nativeGoal.requestDigest },
      {
        beforeSend: async () => {
          available();
          await authority(saved.request);
          if (selected.decision !== 'decline' && selected.decision !== 'cancel')
            await reviewedResources(task, saved.request.input);
        },
      },
    );
    return inspect(task, id);
  }
  const steering = nativeDeliverySteering(root, {
    async send(task, id, input, beforeDispatch) {
      available();
      const saved = await archive(task, id);
      if (saved.requestDigest !== input.requestDigest)
        throw new Error('The input does not match this exact delivery');
      await authority(saved.request);
      const current = await inspect(task, id);
      const native = current.nativeGoal;
      if (
        current.issue ||
        !native?.threadId ||
        !current.steering.available ||
        current.steering.expectedTurnId !== input.expectedTurnId ||
        native.goalIdentityDigest !== input.goalIdentityDigest
      )
        throw new Error('This delivery is not actively accepting input; nothing was sent');
      return connection.goals().steer(
        task,
        {
          id,
          requestDigest: native.requestDigest,
          goalIdentityDigest: input.goalIdentityDigest,
          expectedTurnId: input.expectedTurnId,
          clientUserMessageId: input.submissionId,
          text: input.text,
        },
        {
          beforeSend: async () => {
            available();
            await authority(saved.request);
            await reviewedResources(task, saved.request.input);
            await beforeDispatch({
              threadId: native.threadId!,
              nativeRequestDigest: native.requestDigest,
            });
          },
        },
      );
    },
  });
  async function inspectSteer(task: string, id: string, submission: string) {
    const retained = await steering.inspect(task, id, submission);
    if (retained.state !== 'unknown' && retained.state !== 'saved') return retained;
    // Recover evidence only. A stream reconnect never repeats the input, starts a
    // replacement turn, resumes an unloaded thread or changes the native goal.
    try {
      await connection.goals().observe(task, id);
    } catch {
      return retained;
    }
    return steering.inspect(task, id, submission);
  }
  return {
    prepare,
    start,
    inspect,
    observe,
    cancel,
    reply,
    steer: steering.submit,
    inspectSteer,
    async stop() {
      // Detaching the product observer is not a request to pause native delivery.
      closed = true;
      for (const run of runs.values()) {
        run.detached = true;
        run.abort.abort();
      }
      await startSettled;
      await Promise.allSettled([...runs.values()].map((run) => run.worker));
      await connection.goals().detach();
    },
  };
}
