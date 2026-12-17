import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import {
  nativeDeliveryBindingSchema as bindingSchema,
  hostGoalPath,
  hostGoalRequestRecordSchema,
  hostGoalThreadAckSchema,
  hostGoalDispatchSchema,
  hostGoalAckSchema,
  hostGoalTurnRecordSchema,
  hostGoalNativePolicy,
  nativeGoalThreadSchema,
  nativeGoalIdentityDigest,
  readHostGoal,
  readHostGoalHistoryPage,
} from './host-goal-records.js';
import {
  deliveryNativeGoalRequestSchema,
  experienceCandidateInputSchema,
  type ExperienceCandidateInput,
} from './schema.js';
import { hostDirectory, hostSourceBinding } from './host-sessions.js';
import { readTask, taskPath } from './task.js';
import { openWorkspace, taskSources, type Workspace } from './workspace.js';

type Producer = Extract<ExperienceCandidateInput['producer'], { kind: 'native-goal' }>;
const uuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);

/** Check retained native originals independently of the current endpoint and
 * replaceable history head. A running-turn observation is attribution only. */
export async function readCandidateGoalProducer(root: string, task: string, value: Producer) {
  taskPath(task);
  const parsed = experienceCandidateInputSchema.shape.producer.parse(value);
  if (parsed.kind !== 'native-goal') throw new Error('Choose an exact native goal producer');
  const reference = parsed,
    directory = hostGoalPath(task, reference.id);
  const readSet = new Map<string, { digest: string; limit: number }>();
  const bytes = async (path: string, limit = 256 * 1024) => {
    const value = await readBounded(await boundedPath(root, path), limit);
    readSet.set(path, { digest: sha256(value), limit });
    return value;
  };
  const json = async (path: string, limit?: number) =>
    JSON.parse((await bytes(path, limit)).toString('utf8')) as unknown;
  const optional = async (path: string) => {
    try {
      return await json(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  const parent = deliveryNativeGoalRequestSchema.parse(
    await json(join(directory, '..', 'request.json')),
  );
  const binding = bindingSchema.parse(await json(join(directory, '..', 'native-binding.json')));
  const request = hostGoalRequestRecordSchema.parse(await json(join(directory, 'request.json')));
  const requestDigest = sha256(canonical(request));
  if (
    parent.taskId !== task ||
    parent.input.id !== reference.id ||
    parent.cwd !== parent.input.cwd ||
    parent.sourceBindingDigest !== parent.input.expectedSourceBindingDigest ||
    binding.requestDigest !== sha256(canonical(parent)) ||
    request.id !== reference.id ||
    request.input.id !== reference.id ||
    request.taskId !== task ||
    request.cwd !== parent.cwd ||
    requestDigest !== reference.requestDigest ||
    request.inputDigest !== binding.inputDigest ||
    request.input.contextDigest !== binding.contextDigest ||
    request.input.taskDigest !== binding.taskDigest ||
    request.input.source !== parent.input.selection.source
  )
    throw new Error('Native candidate producer does not match its delivery and prepared inputs');
  const handoff = await bytes(request.handoff.path, 1024 * 1024);
  if (
    request.handoff.path !== join(directory, 'handoff.md') ||
    handoff.length !== request.handoff.bytes ||
    sha256(handoff) !== request.handoff.digest ||
    sha256(canonical({ ...request.input, handoff: handoff.toString('utf8') })) !==
      request.inputDigest
  )
    throw new Error('Native candidate producer handoff changed');
  const bound = (record: { id: string; taskId: string; requestDigest: string }) => {
    if (
      record.id !== reference.id ||
      record.taskId !== task ||
      record.requestDigest !== requestDigest
    )
      throw new Error('Native candidate producer original binding changed');
  };
  for (const [file, phase] of [
    ['thread-dispatch.json', 'thread-start'],
    ['goal-dispatch.json', 'goal-set'],
  ] as const) {
    const record = hostGoalDispatchSchema.parse(await json(join(directory, file)));
    bound(record);
    if (record.phase !== phase) throw new Error('Native candidate producer dispatch differs');
  }
  const thread = hostGoalThreadAckSchema.parse(await json(join(directory, 'thread-ack.json')));
  bound(thread);
  const actual = nativeGoalThreadSchema.parse(thread.native.thread);
  if (
    thread.threadId !== reference.threadId ||
    actual.id !== thread.threadId ||
    actual.cwd !== request.cwd ||
    thread.nativePolicy.cwd !== request.cwd ||
    sha256(canonical(thread.nativePolicy)) !== thread.policyDigest ||
    canonical(hostGoalNativePolicy(thread.native)) !== canonical(thread.nativePolicy)
  )
    throw new Error('Native candidate producer thread acknowledgement changed');
  const goals = [];
  for (const file of ['goal-ack.json', 'goal-observed.json']) {
    const raw = await optional(join(directory, file));
    if (raw === null) continue;
    const record = hostGoalAckSchema.parse(raw);
    bound(record);
    if (
      record.goal.threadId !== reference.threadId ||
      record.goal.objective !== request.objective ||
      nativeGoalIdentityDigest(record.goal) !== reference.goalIdentityDigest
    )
      throw new Error('Native candidate producer goal identity differs');
    goals.push(record);
  }
  if (!goals.length) throw new Error('Native candidate producer has no confirmed goal identity');
  const turnBytes = await bytes(join(directory, reference.turnFile), 1024 * 1024);
  if (sha256(turnBytes) !== reference.turnDigest)
    throw new Error('Native candidate producer turn original changed');
  const turn = hostGoalTurnRecordSchema.parse(JSON.parse(turnBytes.toString('utf8')));
  bound(turn);
  if (
    turn.turn.id !== reference.turnId ||
    turn.threadId !== reference.threadId ||
    turn.goalIdentityDigest !== reference.goalIdentityDigest ||
    !reference.turnFile.startsWith('turns/' + reference.turnId + '-')
  )
    throw new Error('Native candidate producer turn identity differs');
  for (const [path, entry] of readSet)
    if (sha256(await readBounded(await boundedPath(root, path), entry.limit)) !== entry.digest)
      throw new Error('Native candidate producer changed during inspection');
  return { request, turn, producer: reference, sourceBindingDigest: parent.sourceBindingDigest };
}

/** Registration additionally requires current task/source authority. Historical
 * readers use readCandidateGoalProducer and do not adopt a newer native turn. */
export async function confirmCandidateGoalProducer(
  workspace: Workspace,
  task: string,
  reference: Producer,
) {
  const source = await readCandidateGoalProducer(workspace.root, task, reference);
  const current = await readTask(workspace, task),
    native = await readHostGoal(workspace.root, task, reference.id);
  if (
    native.nativeIssue ||
    native.requestDigest !== reference.requestDigest ||
    native.threadId !== reference.threadId ||
    native.goalIdentityDigest !== reference.goalIdentityDigest
  )
    throw new Error('Native candidate producer has an unknown or changed current goal');
  if (
    source.request.input.taskDigest !== current.taskDigest ||
    source.request.sourceDigest !==
      (await hostDirectory(workspace.root, task, source.request.input.source)).digest ||
    source.sourceBindingDigest !== (await hostSourceBinding(workspace.root, task))
  )
    throw new Error('Native candidate producer task or source binding changed');
  if (
    source.request.input.source &&
    !taskSources(workspace, current.task).some((item) => item.id === source.request.input.source)
  )
    throw new Error('Native candidate producer source is outside task scope');
  return source;
}

/** Resolve one explicitly named turn, or the sole observed active turn. Never
 * choose a completed turn by recency, resume a goal, or contact the native host. */
export async function candidateGoalProducer(
  root: string,
  task: string,
  delivery: string,
  turnId?: string,
) {
  taskPath(task);
  uuid.parse(delivery);
  if (turnId !== undefined)
    z.string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .parse(turnId);
  const native = await readHostGoal(root, task, delivery);
  if (native.nativeIssue || !native.threadId || !native.goalIdentityDigest)
    throw new Error('Inspect the original native goal before selecting its candidate producer');
  const observed =
    turnId === undefined
      ? native.turns
      : (await readHostGoalHistoryPage(root, task, delivery, { turn: turnId, limit: 1 })).turns;
  const matches = observed.filter((turn) =>
    turnId === undefined ? turn.state === 'inProgress' : turn.turnId === turnId,
  );
  if (matches.length !== 1)
    throw new Error('Choose one exact observed native turn; no unique active turn is available');
  const turn = matches[0]!;
  const producer: Producer = {
    kind: 'native-goal',
    id: delivery,
    requestDigest: native.requestDigest,
    threadId: native.threadId,
    goalIdentityDigest: native.goalIdentityDigest,
    turnId: turn.turnId,
    turnFile: turn.file,
    turnDigest: turn.digest,
  };
  const confirmed = await confirmCandidateGoalProducer(await openWorkspace(root), task, producer);
  return {
    kind: 'candidate-producer' as const,
    taskId: task,
    producer,
    turn: turn.turnId,
    state: confirmed.turn.turn.status,
    executed: false as const,
  };
}
