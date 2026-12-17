import { randomUUID } from 'node:crypto';
import { opendir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { taskPath } from './task.js';
import { nativeGoalSnapshotSchema } from './schema.js';
import { type NativeMessage } from './codex-socket.js';
import {
  historyTurnReferenceSchema,
  nativeHistoryTurnSchema,
  nativeTurnCompletionEvidence,
  hostGoalHistoryStateSchema,
  openGoalHistory,
  readGoalHistoryPage,
  type GoalHistoryIdentity,
  type GoalHistoryPage,
  type GoalHistoryPageOptions,
} from './host-goal-history.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const nativeDeliveryBindingSchema = z.strictObject({
  requestDigest: digest,
  inputDigest: digest,
  contextDigest: digest,
  taskDigest: digest,
});
const id = z.string().uuid();
export const nativeGoalTurnIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const socket = z.strictObject({
  path: z.string(),
  dev: z.number().int().nonnegative(),
  ino: z.number().int().nonnegative(),
  uid: z.number().int().nonnegative(),
});
const preparedInput = z.strictObject({
  id,
  source: z.string().optional(),
  locale: z.enum(['en', 'zh-CN']),
  objective: z.string(),
  contextDigest: digest,
  taskDigest: digest,
  tokenBudget: z.number().int().positive().safe().optional(),
});
export const hostGoalRequestRecordSchema = z.strictObject({
  version: z.literal(1),
  id,
  taskId: z.string(),
  input: preparedInput,
  inputDigest: digest,
  objective: z
    .string()
    .min(1)
    .refine((value) => Array.from(value).length <= 4000),
  cwd: z.string(),
  socket,
  sourceDigest: digest,
  handoff: z.strictObject({ path: z.string(), digest, bytes: z.number().int().nonnegative() }),
  createdAt: z.string().datetime(),
});
export type HostGoalRequestRecord = z.infer<typeof hostGoalRequestRecordSchema>;
export const nativeGoalThreadSchema = z.looseObject({
  id,
  cwd: z.string(),
  status: z.looseObject({
    type: z.enum(['idle', 'active', 'notLoaded', 'systemError']),
    activeFlags: z.array(z.string()).optional(),
  }),
  canAcceptDirectInput: z.boolean().nullable().optional(),
});
export const nativeGoalTurnSchema = nativeHistoryTurnSchema;
const recordBinding = { version: z.literal(1), id, taskId: z.string(), requestDigest: digest };
export const hostGoalThreadAckSchema = z.strictObject({
  ...recordBinding,
  threadId: id,
  nativePolicy: z.record(z.string(), z.unknown()),
  policyDigest: digest,
  native: z.record(z.string(), z.unknown()),
  observedAt: z.string().datetime(),
});
export const hostGoalDispatchSchema = z.strictObject({
  ...recordBinding,
  phase: z.enum(['thread-start', 'goal-set']),
  attemptedAt: z.string().datetime(),
});
export const hostGoalAckSchema = z.strictObject({
  ...recordBinding,
  goal: nativeGoalSnapshotSchema,
  observedAt: z.string().datetime(),
});
export const hostGoalTurnReferenceSchema = historyTurnReferenceSchema;
export const hostGoalTurnRecordSchema = z.strictObject({
  ...recordBinding,
  source: z.literal('native-goal-history'),
  threadId: id,
  goalIdentityDigest: digest,
  observedAt: z.string().datetime(),
  turn: nativeGoalTurnSchema,
});
export const hostGoalObservationSchema = z.strictObject({
  ...recordBinding,
  observationId: id,
  observedAt: z.string().datetime(),
  socket,
  thread: nativeGoalThreadSchema,
  goal: nativeGoalSnapshotSchema.nullable(),
  goalIdentityDigest: digest.nullable(),
  turns: z.array(hostGoalTurnReferenceSchema).max(80),
  historyComplete: z.boolean(),
  historyIssue: z.string().nullable(),
  history: hostGoalHistoryStateSchema.optional(),
  issue: z.string().nullable(),
});
export type HostGoalObservation = z.infer<typeof hostGoalObservationSchema>;
type ObservedHostGoalFailure = {
  code: 'usageLimitExceeded' | 'modelNotFound';
  turnId: string;
  turnDigest: string;
  observedAt: string;
};
const headSchema = z.strictObject({
  version: z.literal(1),
  requestDigest: digest,
  file: z.string().regex(/^observations\/[a-f0-9-]{36}\.json$/),
  digest,
});
const issueSchema = z.strictObject({
  ...recordBinding,
  phase: z.enum(['prepare', 'start']),
  issue: z.string(),
  observedAt: z.string().datetime(),
});
export type HostGoalSnapshot = z.infer<typeof nativeGoalSnapshotSchema>;

export function hostGoalPath(task: string, operation: string) {
  taskPath(task);
  id.parse(operation);
  return join('.clinx', 'delivery-delegations', task, operation, 'native');
}
export function hostGoalNativePolicy(native: NativeMessage) {
  const fields = z
    .object({
      model: z.string().min(1).max(256),
      modelProvider: z.string().min(1).max(256),
      cwd: z.string(),
      approvalPolicy: z.unknown(),
      approvalsReviewer: z.unknown(),
      sandbox: z.unknown(),
    })
    .parse(native);
  for (const key of ['approvalPolicy', 'approvalsReviewer', 'sandbox'])
    if (!(key in fields)) throw new Error('Native effective permissions are unavailable');
  const policy = {
    ...fields,
    reasoningEffort: native.reasoningEffort ?? null,
    serviceTier: native.serviceTier ?? null,
    instructionSources: native.instructionSources ?? null,
    runtimeWorkspaceRoots: native.runtimeWorkspaceRoots ?? null,
    activePermissionProfile: native.activePermissionProfile ?? null,
    multiAgentMode: native.multiAgentMode ?? null,
  };
  if (Buffer.byteLength(canonical(policy)) > 64 * 1024)
    throw new Error('Native policy exceeds read budget');
  return policy;
}
export function hostGoalRequestDigest(request: HostGoalRequestRecord) {
  return sha256(canonical(request));
}
/** Public protocol exposes no goal ID or CAS revision. This is an observation binding only. */
export function nativeGoalIdentityDigest(goal: HostGoalSnapshot) {
  return sha256(
    canonical({
      threadId: goal.threadId,
      objective: goal.objective,
      createdAt: goal.createdAt,
    }),
  );
}
export async function readGoalJson(
  root: string,
  path: string,
  limit = 128 * 1024,
): Promise<unknown> {
  return JSON.parse((await readBounded(await boundedPath(root, path), limit)).toString('utf8'));
}
async function optional(root: string, path: string, limit?: number) {
  try {
    return await readGoalJson(root, path, limit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export async function writeGoalJson(root: string, directory: string, file: string, value: unknown) {
  await writeNew(
    await boundedPath(root, join(directory, file), true),
    JSON.stringify(value) + '\n',
  );
}
export function goalRecordBinding(request: HostGoalRequestRecord) {
  return {
    version: 1 as const,
    id: request.id,
    taskId: request.taskId,
    requestDigest: hostGoalRequestDigest(request),
  };
}
function assertBinding(
  value: { id: string; taskId: string; requestDigest: string },
  request: HostGoalRequestRecord,
) {
  if (
    value.id !== request.id ||
    value.taskId !== request.taskId ||
    value.requestDigest !== hostGoalRequestDigest(request)
  )
    throw new Error('Native goal archive binding changed');
}
export async function saveGoalIssue(
  root: string,
  request: HostGoalRequestRecord,
  phase: 'prepare' | 'start',
  issue: string,
) {
  const record = issueSchema.parse({
    ...goalRecordBinding(request),
    phase,
    issue,
    observedAt: new Date().toISOString(),
  });
  try {
    await writeGoalJson(
      root,
      hostGoalPath(request.taskId, request.id),
      phase + '-issue.json',
      record,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}
export async function retainNativeGoalTurn(
  root: string,
  request: HostGoalRequestRecord,
  goal: HostGoalSnapshot,
  raw: unknown,
  observedAt: string,
) {
  const turn = nativeGoalTurnSchema.parse(raw);
  const record = hostGoalTurnRecordSchema.parse({
    ...goalRecordBinding(request),
    source: 'native-goal-history',
    threadId: goal.threadId,
    goalIdentityDigest: nativeGoalIdentityDigest(goal),
    observedAt,
    turn,
  });
  const bytes = JSON.stringify(record) + '\n';
  if (Buffer.byteLength(bytes) > 1024 * 1024)
    throw new Error('Native turn exceeds archive read budget');
  // The filename content identity excludes observation time, so repeated reads reuse one original.
  const identity = sha256(
    canonical({
      requestDigest: record.requestDigest,
      threadId: record.threadId,
      goalIdentityDigest: record.goalIdentityDigest,
      turn,
    }),
  );
  const directory = hostGoalPath(request.taskId, request.id);
  await makePrivateDir(root, join(directory, 'turns'));
  const file = 'turns/' + turn.id + '-' + identity + '.json';
  try {
    await writeGoalJson(root, directory, file, record);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const retained = await readBounded(await boundedPath(root, join(directory, file)), 1024 * 1024);
  const parsed = hostGoalTurnRecordSchema.parse(JSON.parse(retained.toString('utf8')));
  assertBinding(parsed, request);
  if (
    canonical(parsed.turn) !== canonical(turn) ||
    parsed.goalIdentityDigest !== record.goalIdentityDigest
  )
    throw new Error('Native turn archive changed');

  return hostGoalTurnReferenceSchema.parse({
    turnId: turn.id,
    file,
    digest: sha256(retained),
    state: turn.status,
    itemsView: turn.itemsView,
  });
}
/** Immutable native originals plus an atomically replaceable, digest-bound view pointer. */
export async function retainGoalObservation(root: string, value: HostGoalObservation) {
  const observation = hostGoalObservationSchema.parse(value);
  const directory = hostGoalPath(observation.taskId, observation.id);
  await makePrivateDir(root, join(directory, 'observations'));
  const file = 'observations/' + observation.observationId + '.json';
  const bytes = JSON.stringify(observation) + '\n';
  await writeNew(await boundedPath(root, join(directory, file), true), bytes);
  const head = headSchema.parse({
    version: 1,
    requestDigest: observation.requestDigest,
    file,
    digest: sha256(bytes),
  });
  const temporary = join(directory, '.head-' + randomUUID() + '.tmp');
  try {
    await writeGoalJson(root, directory, temporary.slice(directory.length + 1), head);
    await rename(
      await boundedPath(root, temporary),
      await boundedPath(root, join(directory, 'head.json'), true),
    );
  } finally {
    await unlink(await boundedPath(root, temporary, true)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}
export async function readHostGoal(root: string, task: string, operation: string) {
  const directory = hostGoalPath(task, operation);
  const request = hostGoalRequestRecordSchema.parse(
    await readGoalJson(root, join(directory, 'request.json')),
  );
  if (request.taskId !== task || request.id !== operation || request.input.id !== operation)
    throw new Error('Native goal request identity changed');
  const requestDigest = hostGoalRequestDigest(request);
  let nativeIssue: string | null = null;
  let threadAck: z.infer<typeof hostGoalThreadAckSchema> | null = null;
  let goalAck: z.infer<typeof hostGoalAckSchema> | null = null;
  let goalAnchor: z.infer<typeof hostGoalAckSchema> | null = null;
  let stopRequested = false;
  let observation: HostGoalObservation | null = null;
  let observedFailure: ObservedHostGoalFailure | null = null;
  let threadDispatched = false,
    goalDispatched = false;
  try {
    const handoff = await readBounded(await boundedPath(root, request.handoff.path), 1024 * 1024);
    if (
      request.handoff.path !== join(directory, 'handoff.md') ||
      handoff.length !== request.handoff.bytes ||
      sha256(handoff) !== request.handoff.digest ||
      sha256(canonical({ ...request.input, handoff: handoff.toString('utf8') })) !==
        request.inputDigest
    )
      throw new Error('Native goal handoff changed');
    for (const [file, phase] of [
      ['thread-dispatch.json', 'thread-start'],
      ['goal-dispatch.json', 'goal-set'],
    ] as const) {
      const raw = await optional(root, join(directory, file));
      if (raw === null) continue;
      const record = hostGoalDispatchSchema.parse(raw);
      assertBinding(record, request);
      if (record.phase !== phase) throw new Error('Native goal dispatch phase changed');
      if (phase === 'thread-start') threadDispatched = true;
      else goalDispatched = true;
    }
    const rawThread = await optional(root, join(directory, 'thread-ack.json'));
    if (rawThread !== null) {
      threadAck = hostGoalThreadAckSchema.parse(rawThread);
      assertBinding(threadAck, request);
      const thread = nativeGoalThreadSchema.parse(threadAck.native.thread);
      if (
        !threadDispatched ||
        thread.id !== threadAck.threadId ||
        thread.cwd !== request.cwd ||
        threadAck.nativePolicy.cwd !== request.cwd ||
        sha256(canonical(threadAck.nativePolicy)) !== threadAck.policyDigest ||
        canonical(hostGoalNativePolicy(threadAck.native)) !== canonical(threadAck.nativePolicy)
      )
        throw new Error('Native thread acknowledgement changed');
    }
    const rawGoal = await optional(root, join(directory, 'goal-ack.json'));
    if (rawGoal !== null) {
      goalAck = hostGoalAckSchema.parse(rawGoal);
      assertBinding(goalAck, request);
      if (
        !goalDispatched ||
        !threadAck ||
        goalAck.goal.threadId !== threadAck.threadId ||
        goalAck.goal.objective !== request.objective
      )
        throw new Error('Native goal acknowledgement changed');
    }
    const rawAnchor = await optional(root, join(directory, 'goal-observed.json'));
    if (rawAnchor !== null) {
      goalAnchor = hostGoalAckSchema.parse(rawAnchor);
      assertBinding(goalAnchor, request);
      if (
        !goalDispatched ||
        !threadAck ||
        goalAnchor.goal.threadId !== threadAck.threadId ||
        goalAnchor.goal.objective !== request.objective ||
        (goalAck &&
          nativeGoalIdentityDigest(goalAck.goal) !== nativeGoalIdentityDigest(goalAnchor.goal))
      )
        throw new Error('Native goal observation anchor changed');
    }
    const rawStop = await optional(root, join(directory, 'pause-attempt.json'));
    if (rawStop !== null) {
      const stop = z
        .strictObject({
          ...recordBinding,
          goalIdentityDigest: digest,
          observedAt: z.string().datetime(),
        })
        .parse(rawStop);
      assertBinding(stop, request);
      const anchor = goalAck?.goal ?? goalAnchor?.goal;
      if (!anchor || nativeGoalIdentityDigest(anchor) !== stop.goalIdentityDigest)
        throw new Error('Native goal stop binding changed');
      stopRequested = true;
    }
    const rawHead = await optional(root, join(directory, 'head.json'));
    if (rawHead !== null) {
      const head = headSchema.parse(rawHead);
      if (head.requestDigest !== requestDigest)
        throw new Error('Native observation pointer changed');
      const bytes = await readBounded(
        await boundedPath(root, join(directory, head.file)),
        128 * 1024,
      );
      if (sha256(bytes) !== head.digest) throw new Error('Native observation original changed');
      observation = hostGoalObservationSchema.parse(JSON.parse(bytes.toString('utf8')));
      assertBinding(observation, request);
      if (
        !threadAck ||
        canonical(observation.socket) !== canonical(request.socket) ||
        observation.thread.id !== threadAck.threadId ||
        observation.thread.cwd !== request.cwd ||
        (observation.goal &&
          (observation.goal.threadId !== threadAck.threadId ||
            observation.goal.objective !== request.objective ||
            observation.goalIdentityDigest !== nativeGoalIdentityDigest(observation.goal))) ||
        ((goalAck || goalAnchor) &&
          observation.goal &&
          nativeGoalIdentityDigest((goalAck ?? goalAnchor)!.goal) !==
            nativeGoalIdentityDigest(observation.goal))
      )
        throw new Error('Native observation identity changed');
      // The observer retains the descending latest page as primary, with an exact
      // content signature. Legacy references alone do not establish which turn
      // is latest; incomplete history cannot establish a current failure either.
      let primary: z.infer<typeof hostGoalTurnReferenceSchema>[] | null = null;
      if (observation.history) {
        if (
          !observation.goalIdentityDigest ||
          !(goalAck || goalAnchor) ||
          observation.goalIdentityDigest !== nativeGoalIdentityDigest((goalAck ?? goalAnchor)!.goal)
        )
          throw new Error('Native history goal identity is absent or changed');
        const history = await openGoalHistory(
          root,
          {
            ...goalRecordBinding(request),
            threadId: threadAck!.threadId,
            goalIdentityDigest: observation.goalIdentityDigest,
          },
          observation.history.snapshot,
        );
        if (
          observation.goal &&
          !observation.issue &&
          observation.historyComplete &&
          !observation.historyIssue &&
          !observation.history.tail &&
          !observation.history.head &&
          !observation.history.queuedHead &&
          !observation.history.needsLatest &&
          !history.gaps &&
          history.primary.length > 0 &&
          new Set(history.primary.map((ref) => ref.turnId)).size === history.primary.length &&
          !observation.turns.some((ref) => ref.state === 'inProgress') &&
          canonical(history.primary) ===
            canonical(observation.turns.slice(0, history.primary.length))
        )
          primary = history.primary;
      }
      const latestSignature: [string, string][] = [];
      let failure: ObservedHostGoalFailure | null = null;
      for (const [index, ref] of observation.turns.entries()) {
        const bytes = await readBounded(
          await boundedPath(root, join(directory, ref.file)),
          1024 * 1024,
        );
        if (sha256(bytes) !== ref.digest) throw new Error('Native turn original changed');
        const turn = hostGoalTurnRecordSchema.parse(JSON.parse(bytes.toString('utf8')));
        assertBinding(turn, request);
        if (
          turn.threadId !== threadAck.threadId ||
          turn.turn.id !== ref.turnId ||
          turn.turn.status !== ref.state ||
          turn.turn.itemsView !== ref.itemsView ||
          turn.goalIdentityDigest !== observation.goalIdentityDigest
        )
          throw new Error('Native turn source changed');
        if (primary && index < primary.length)
          latestSignature.push([turn.turn.id, sha256(canonical(turn.turn))]);
        if (
          primary &&
          index === 0 &&
          turn.turn.status === 'failed' &&
          turn.turn.itemsView === 'full' &&
          nativeTurnCompletionEvidence(turn.turn) === 'terminal'
        ) {
          const error = z
            .object({ codexErrorInfo: z.enum(['usageLimitExceeded', 'modelNotFound']) })
            .safeParse(turn.turn.error);
          if (error.success)
            failure = {
              code: error.data.codexErrorInfo,
              turnId: ref.turnId,
              turnDigest: ref.digest,
              observedAt: turn.observedAt,
            };
        }
      }
      // Publish only after every referenced original passed verification. This
      // diagnostic never decides execution, stopping, continuation or acceptance.
      if (primary && sha256(canonical(latestSignature)) === observation.history!.latestSignature)
        observedFailure = failure;
      nativeIssue = observation.issue;
    }
  } catch {
    nativeIssue = 'The saved native goal records are unavailable, changed, or inconsistent.';
    observation = null;
    observedFailure = null;
  }
  if (!nativeIssue) {
    for (const phase of ['prepare', 'start'] as const) {
      const raw = await optional(root, join(directory, phase + '-issue.json')).catch(
        () => undefined,
      );
      if (raw === undefined) {
        nativeIssue = 'The native goal diagnostic record is unavailable.';
        break;
      }
      if (raw === null) continue;
      try {
        const issue = issueSchema.parse(raw);
        assertBinding(issue, request);
        // A later exact native read can resolve a lost acknowledgement; the original is retained.
        if (!observation?.goal) nativeIssue = issue.issue;
      } catch {
        nativeIssue = 'The native goal diagnostic record is unavailable.';
      }
    }
  }
  if (nativeIssue) observedFailure = null;
  const goal = observation ? observation.goal : (goalAck?.goal ?? goalAnchor?.goal ?? null);
  const stopCheck = stopRequested
    ? {
        state:
          goal &&
          goal.status !== 'active' &&
          observation?.thread.status.type === 'idle' &&
          !nativeIssue
            ? ('confirmed' as const)
            : ('unresolved' as const),
        reason:
          goal &&
          goal.status !== 'active' &&
          observation?.thread.status.type === 'idle' &&
          !nativeIssue
            ? null
            : 'The native goal or its current turn has not yet been confirmed stopped.',
      }
    : null;
  if (stopCheck?.state === 'unresolved' && !nativeIssue) nativeIssue = stopCheck.reason;
  const state = nativeIssue
    ? 'unknown'
    : goal
      ? goal.status
      : goalDispatched || (threadDispatched && !threadAck)
        ? 'unknown'
        : threadAck
          ? 'prepared'
          : 'not-started';
  return {
    request,
    requestDigest,
    inputDigest: request.inputDigest,
    threadId: threadAck?.threadId ?? null,
    nativePolicy: threadAck?.nativePolicy ?? null,
    policyDigest: threadAck?.policyDigest ?? null,
    threadAck,
    goalAck,
    goalAnchor,
    observation,
    stopRequested,
    stopCheck,
    observedFailure,
    goal,
    goalIdentityDigest: goal ? nativeGoalIdentityDigest(goal) : null,
    state,
    nativeIssue,
    threadDispatched,
    goalDispatched,
    submission: goalAck
      ? ('acknowledged' as const)
      : goalDispatched && observation?.goal
        ? ('observed' as const)
        : goalDispatched
          ? ('attempted' as const)
          : ('not-sent' as const),
    observedAt: observation?.observedAt ?? goalAck?.observedAt ?? threadAck?.observedAt ?? null,
    turns: observation?.turns ?? [],
    historyComplete: observation?.historyComplete ?? false,
    historyIssue: observation?.historyIssue ?? null,
    history: observation?.history ?? null,
    historyPending: Boolean(
      observation?.history &&
      (observation.history.tail ||
        observation.history.head ||
        observation.history.queuedHead ||
        observation.history.needsLatest),
    ),
  };
}
const legacyHistoryCursorSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('goal-history-legacy'),
  requestDigest: digest,
  threadId: id,
  goalIdentityDigest: digest,
  observationId: id.nullable(),
  snapshotDigest: digest,
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(80),
  exact: hostGoalTurnReferenceSchema.nullable(),
});
async function legacyExactGoalTurn(
  root: string,
  request: HostGoalRequestRecord,
  threadId: string,
  goalIdentityDigest: string,
  turnId: string,
  expectedReference?: z.infer<typeof hostGoalTurnReferenceSchema>,
) {
  nativeGoalTurnIdSchema.parse(turnId);
  const directory = hostGoalPath(request.taskId, request.id);
  type Candidate = {
    reference: z.infer<typeof hostGoalTurnReferenceSchema>;
    raw: string;
    evidence: ReturnType<typeof nativeTurnCompletionEvidence>;
    observedAt: string;
  };
  const candidates: Candidate[] = [];
  const seen = new Map<string, Candidate>();
  // A loose turn file may have been written before final native identity verification failed.
  // Only a successfully verified immutable observation can witness a legacy original.
  for await (const entry of await opendir(
    await boundedPath(root, join(directory, 'observations')),
  )) {
    if (!/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
    const observation = hostGoalObservationSchema.parse(
      await readGoalJson(root, join(directory, 'observations', entry.name)),
    );
    assertBinding(observation, request);
    if (
      observation.issue ||
      !observation.goal ||
      observation.thread.id !== threadId ||
      observation.thread.cwd !== request.cwd ||
      observation.goalIdentityDigest !== goalIdentityDigest ||
      nativeGoalIdentityDigest(observation.goal) !== goalIdentityDigest ||
      canonical(observation.socket) !== canonical(request.socket)
    )
      continue;
    for (const reference of observation.turns) {
      if (reference.turnId !== turnId) continue;
      const previous = seen.get(reference.digest);
      if (previous) {
        if (canonical(previous.reference) !== canonical(reference))
          throw new Error('The exact native turn reference changed');
        if (Date.parse(observation.observedAt) > Date.parse(previous.observedAt))
          previous.observedAt = observation.observedAt;
        continue;
      }
      const bytes = await readBounded(
        await boundedPath(root, join(directory, reference.file)),
        1024 * 1024,
      );
      if (sha256(bytes) !== reference.digest)
        throw new Error('The exact native turn original changed');
      const record = hostGoalTurnRecordSchema.parse(JSON.parse(bytes.toString('utf8')));
      assertBinding(record, request);
      if (
        record.threadId !== threadId ||
        record.goalIdentityDigest !== goalIdentityDigest ||
        record.turn.id !== turnId ||
        record.turn.status !== reference.state ||
        record.turn.itemsView !== reference.itemsView
      )
        throw new Error('Native turn original belongs to another goal or state');
      const candidate: Candidate = {
        reference,
        raw: canonical(record.turn),
        evidence: nativeTurnCompletionEvidence(record.turn),
        observedAt: observation.observedAt,
      };
      candidates.push(candidate);
      seen.set(reference.digest, candidate);
    }
  }
  if (!candidates.length)
    throw new Error('The exact native turn has no verified archived observation');
  if (
    expectedReference &&
    !candidates.some((item) => canonical(item.reference) === canonical(expectedReference))
  )
    throw new Error('The exact native turn is not witnessed by a verified observation');
  const unverified = candidates.filter((item) => item.evidence === 'unverified');
  // Missing completion evidence is not permission to replace an old original.
  if (unverified.length && candidates.some((item) => item.raw !== unverified[0]!.raw))
    throw new Error('The exact native turn has conflicting retained originals');
  const terminal = candidates.filter((item) => item.evidence === 'terminal');
  const latest = Math.max(...candidates.map((item) => Date.parse(item.observedAt)));
  const selected = terminal.length
    ? terminal
    : unverified.length
      ? unverified
      : candidates.filter((item) => Date.parse(item.observedAt) === latest);
  if (selected.some((item) => item.raw !== selected[0]!.raw))
    throw new Error('The exact native turn has conflicting retained originals');
  return selected[0]!.reference;
}
/** Archive-only pagination. A cursor keeps its immutable source snapshot as the live head advances. */
export async function readHostGoalHistoryPage(
  root: string,
  task: string,
  operation: string,
  options: GoalHistoryPageOptions = {},
): Promise<GoalHistoryPage> {
  if (options.cursor && options.turn)
    throw new Error('Choose a native history page or one exact turn');
  const saved = await readHostGoal(root, task, operation);
  if (!saved.threadId || !saved.goalIdentityDigest || !saved.goal)
    throw new Error('The native history has no confirmed thread and goal identity');
  if (saved.nativeIssue)
    throw new Error('The native history identity or retained originals need inspection');
  const identity: GoalHistoryIdentity = {
    ...goalRecordBinding(saved.request),
    threadId: saved.threadId,
    goalIdentityDigest: saved.goalIdentityDigest,
  };
  let rawCursor: unknown = null;
  if (options.cursor) {
    if (options.cursor.length > 2048 || !/^[a-zA-Z0-9_-]+$/.test(options.cursor))
      throw new Error('Native history cursor is invalid');
    rawCursor = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'));
  }
  const legacy =
    rawCursor &&
    typeof rawCursor === 'object' &&
    (rawCursor as { kind?: unknown }).kind === 'goal-history-legacy';
  if (!legacy && saved.history)
    return readGoalHistoryPage(root, identity, saved.history.snapshot, options);
  if (rawCursor && !legacy)
    throw new Error('Native history cursor cannot be read from this archive');
  const cursor = legacy ? legacyHistoryCursorSchema.parse(rawCursor) : null;
  if (
    cursor &&
    (cursor.requestDigest !== identity.requestDigest ||
      cursor.threadId !== identity.threadId ||
      cursor.goalIdentityDigest !== identity.goalIdentityDigest)
  )
    throw new Error('Native history cursor belongs to another request, thread or goal');
  let observation = saved.observation;
  if (cursor) {
    observation =
      cursor.observationId === null
        ? null
        : hostGoalObservationSchema.parse(
            await readGoalJson(
              root,
              join(hostGoalPath(task, operation), 'observations', cursor.observationId + '.json'),
            ),
          );
    if (observation) {
      assertBinding(observation, saved.request);
      if (
        observation.thread.id !== identity.threadId ||
        observation.goalIdentityDigest !== identity.goalIdentityDigest ||
        canonical(observation.socket) !== canonical(saved.request.socket)
      )
        throw new Error('Legacy native history cursor identity changed');
    }
  }
  let exact = cursor?.exact ?? null;
  if (options.turn)
    exact = await legacyExactGoalTurn(
      root,
      saved.request,
      identity.threadId,
      identity.goalIdentityDigest,
      options.turn,
    );
  else if (exact)
    await legacyExactGoalTurn(
      root,
      saved.request,
      identity.threadId,
      identity.goalIdentityDigest,
      exact.turnId,
      exact,
    );
  if (exact) {
    const original = await readBounded(
      await boundedPath(root, join(hostGoalPath(task, operation), exact.file)),
      1024 * 1024,
    );
    if (sha256(original) !== exact.digest)
      throw new Error('The exact native turn original changed');
    const record = hostGoalTurnRecordSchema.parse(JSON.parse(original.toString('utf8')));
    assertBinding(record, saved.request);
    if (
      record.threadId !== identity.threadId ||
      record.goalIdentityDigest !== identity.goalIdentityDigest ||
      record.turn.id !== exact.turnId ||
      record.turn.status !== exact.state ||
      record.turn.itemsView !== exact.itemsView
    )
      throw new Error('The exact native turn source changed');
  }
  const snapshotDigest = sha256(canonical({ identity, observation, exact }));
  if (cursor && cursor.snapshotDigest !== snapshotDigest)
    throw new Error('Legacy native history snapshot changed');
  const limit = cursor?.limit ?? options.limit ?? 8;
  if (options.limit !== undefined && options.limit !== limit)
    throw new Error('Native history cursor page size changed');
  const selected = exact ? [exact] : (observation?.turns ?? []);
  const offset = cursor?.offset ?? 0;
  const value = legacyHistoryCursorSchema.parse({
    version: 1,
    kind: 'goal-history-legacy',
    requestDigest: identity.requestDigest,
    threadId: identity.threadId,
    goalIdentityDigest: identity.goalIdentityDigest,
    observationId: observation?.observationId ?? null,
    snapshotDigest,
    offset,
    limit,
    exact,
  });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    turns: selected.slice(offset, offset + limit),
    currentCursor: encode(value),
    nextCursor:
      offset + limit < selected.length ? encode({ ...value, offset: offset + limit }) : null,
    snapshotDigest,
    historyComplete: observation?.historyComplete ?? false,
    historyIssue: observation?.historyIssue ?? null,
  };
}
