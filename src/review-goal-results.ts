import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { evidenceBinding } from './evidence.js';
import { evidenceStore } from './evidence-store.js';
import { inspectObservation } from './review-observations.js';
import { openWorkspace } from './workspace.js';
import { taskPath } from './task.js';
import { deliveryNativeGoalRequestSchema, type DeliveryResultView } from './schema.js';
import {
  nativeDeliveryBindingSchema as bindingSchema,
  hostGoalPath,
  hostGoalTurnRecordSchema,
  readHostGoal,
  readHostGoalHistoryPage,
} from './host-goal-records.js';
import { parseGoalResults } from './delivery-goal-progress.js';

const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const messageSchema = z.object({
  type: z.literal('agentMessage'),
  id: z.string().min(1).max(128),
  text: z.string(),
  phase: z.enum(['commentary', 'final_answer']).nullable(),
});
type Message = {
  id: string;
  phase: 'commentary' | 'final_answer' | null;
  text: string;
  truncated: boolean;
};
type Selection = {
  origin: {
    kind: 'native-goal-turn';
    delivery: string;
    threadId: string;
    goalIdentityDigest: string;
    turnId: string;
    turnDigest: string;
    messageId: string;
    requestDigest: string;
  };
  reportDigest: string;
  report: ReturnType<typeof parseGoalResults>;
  records: DeliveryResultView[];
  meaning: 'agent-selected-observations';
  businessAcceptance: 'not-evaluated';
};
type Turn = {
  turnId: string;
  state: 'inProgress' | 'completed' | 'failed' | 'interrupted';
  itemsView: 'notLoaded' | 'summary' | 'full';
  digest: string;
  observedAt: string | null;
  errorPresent: boolean | null;
  resultDeclaration: { messageId: string; reportDigest: string } | null;
  resultScanComplete: boolean;
  output: { messages: Message[]; incomplete: boolean };
  issue: string | null;
};
const TURN_BYTES = 1024 * 1024;
const READ_BYTES = 8 * 1024 * 1024;
const OUTPUT_BYTES = 512 * 1024;
const MESSAGE_BYTES = 64 * 1024;
const MATERIALS = 64;

async function bytes(root: string, path: string, limit = 256 * 1024) {
  return readBounded(await boundedPath(root, path), limit);
}
async function optionalDigest(root: string, path: string) {
  try {
    return sha256(await bytes(root, path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
async function localBinding(root: string, task: string) {
  try {
    return canonical(await evidenceBinding(await openWorkspace(root), task));
  } catch {
    return null;
  }
}
async function selectedMaterial(
  root: string,
  task: string,
  reference: { id: string; sha256: string },
): Promise<DeliveryResultView> {
  const row: DeliveryResultView = {
    reference: { ...reference },
    observation: null,
    integrity: 'not-checked',
    localBinding: 'unknown',
    remoteState: 'not-checked',
    issues: [],
  };
  try {
    const entry = (await inspectObservation(root, task, reference.id)).records[0];
    if (!entry?.record || entry.record.taskId !== task || entry.recordSha256 !== reference.sha256)
      throw new Error('Selected material is missing or its original metadata bytes differ');
    row.observation = entry.record.observation;
    row.integrity = entry.integrity;
    row.localBinding = entry.localBinding;
    row.issues = entry.reasons.slice(0, 8).map((value) => value.slice(0, 2048));
  } catch (error) {
    row.issues.push(String(error).slice(0, 2048));
  }
  return row;
}
function projectMessages(items: unknown[], budget: { output: number }) {
  const messages: Message[] = [],
    seen = new Set<string>();
  let incomplete = false;
  for (const item of items) {
    if (!item || typeof item !== 'object' || (item as { type?: unknown }).type !== 'agentMessage')
      continue;
    const parsed = messageSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) {
      incomplete = true;
      continue;
    }
    seen.add(parsed.data.id);
    if (messages.length >= 64 || budget.output >= OUTPUT_BYTES) {
      incomplete = true;
      continue;
    }
    const message = parsed.data,
      raw = Buffer.from(message.text),
      available = Math.min(MESSAGE_BYTES, OUTPUT_BYTES - budget.output);
    const truncated = raw.length > available;
    // Do not end a displayed message midway through a UTF-8 character.
    let end = Math.min(raw.length, available);
    if (truncated) while (end > 0 && (raw[end]! & 0xc0) === 0x80) end--;
    const text = raw.subarray(0, end).toString('utf8');
    budget.output += end;
    messages.push({ id: message.id, phase: message.phase, text, truncated });
    incomplete ||= truncated;
  }
  return { messages, incomplete };
}

/** Observer timestamps and pointer UUIDs do not change the source of a result.
 * Compare the verified native meaning while retaining exact turn content identities. */
function nativeResultSnapshot(native: Awaited<ReturnType<typeof readHostGoal>>) {
  const thread = native.observation?.thread;
  return canonical({
    requestDigest: native.requestDigest,
    inputDigest: native.inputDigest,
    threadId: native.threadId,
    goalIdentityDigest: native.goalIdentityDigest,
    policyDigest: native.policyDigest,
    goalStatus: native.goal?.status ?? null,
    state: native.state,
    nativeIssue: native.nativeIssue,
    thread: thread
      ? {
          id: thread.id,
          cwd: thread.cwd,
          state: thread.status.type,
          activeFlags: [...(thread.status.activeFlags ?? [])].sort(),
          canAcceptDirectInput: thread.canAcceptDirectInput ?? null,
        }
      : null,
    threadDispatched: native.threadDispatched,
    goalDispatched: native.goalDispatched,
    submission: native.submission,
    stopRequested: native.stopRequested,
    stopCheck: native.stopCheck,
    // A selected page is revalidated by its immutable cursor below. Unrelated
    // archived replies and history coverage can advance without changing it.
    // The active-turn predicate still guards completed-feedback eligibility.
    hasActiveTurn: native.turns.some((turn) => turn.state === 'inProgress'),
  });
}

/** Read exact native goal originals without a native request, synthetic local
 * operation or ACK. Each native turn keeps its own result selection. */
export async function readNativeGoalResults(
  root: string,
  task: string,
  delivery: string,
  selection: { cursor?: string; turn?: string; limit?: number } = {},
) {
  taskPath(task);
  id.parse(delivery);
  const limit = z
    .number()
    .int()
    .min(1)
    .max(80)
    .parse(selection.limit ?? 8);
  if (selection.cursor !== undefined && selection.turn !== undefined)
    throw new Error('Choose one native history page or one exact turn');
  if (selection.cursor !== undefined) z.string().min(1).max(2048).parse(selection.cursor);
  if (selection.turn !== undefined)
    z.string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .parse(selection.turn);
  const directory = '.clinx/delivery-delegations/' + task + '/' + delivery;
  const nativeDirectory = hostGoalPath(task, delivery);
  const requestPath = join(directory, 'request.json'),
    bindingPath = join(directory, 'native-binding.json');
  const requestBytes = await bytes(root, requestPath);
  const request = deliveryNativeGoalRequestSchema.parse(JSON.parse(requestBytes.toString('utf8')));
  if (
    request.taskId !== task ||
    request.input.id !== delivery ||
    request.cwd !== request.input.cwd ||
    request.sourceBindingDigest !== request.input.expectedSourceBindingDigest
  )
    throw new Error('Native delivery request identity differs');
  const bindingBytes = await bytes(root, bindingPath),
    binding = bindingSchema.parse(JSON.parse(bindingBytes.toString('utf8')));
  if (binding.requestDigest !== sha256(canonical(request)))
    throw new Error('Native delivery binding differs');
  const watched = [
    'request.json',
    'thread-dispatch.json',
    'goal-dispatch.json',
    'thread-ack.json',
    'goal-ack.json',
    'goal-observed.json',
    'pause-attempt.json',
  ];
  const before = await Promise.all(
    watched.map((file) => optionalDigest(root, join(nativeDirectory, file))),
  );
  const native = await readHostGoal(root, task, delivery);
  if (
    native.request.id !== delivery ||
    native.request.taskId !== task ||
    native.request.cwd !== request.cwd ||
    native.request.inputDigest !== binding.inputDigest ||
    native.request.input.contextDigest !== binding.contextDigest ||
    native.request.input.taskDigest !== binding.taskDigest ||
    native.request.input.source !== request.input.selection.source
  )
    throw new Error('Native goal does not belong to the selected delivery inputs');
  if (
    (!native.threadId || !native.goalIdentityDigest || native.nativeIssue) &&
    (selection.cursor || selection.turn)
  )
    throw new Error('The selected delivery has no confirmed native history identity');
  const page =
    native.threadId && native.goalIdentityDigest && !native.nativeIssue
      ? await readHostGoalHistoryPage(root, task, delivery, { ...selection, limit })
      : null;
  if (page && page.turns.length > limit)
    throw new Error('This native history cursor exceeds the selected result-page read budget');
  const current = await localBinding(root, task),
    turns: Turn[] = [],
    selectedResults: Selection[] = [];
  const budget = { read: 0, output: 0, materials: 0 },
    seen = new Set<string>();
  for (const reference of page?.turns ?? []) {
    if (seen.has(reference.turnId)) throw new Error('Native goal turn references repeat');
    seen.add(reference.turnId);
    const view: Turn = {
      turnId: reference.turnId,
      state: reference.state,
      itemsView: reference.itemsView,
      digest: reference.digest,
      observedAt: null,
      errorPresent: null,
      resultDeclaration: null,
      resultScanComplete: false,
      output: { messages: [], incomplete: true },
      issue: null,
    };
    turns.push(view);
    try {
      if (budget.read >= READ_BYTES)
        throw new Error('This bounded read omits additional native turn output');
      const original = await bytes(root, join(nativeDirectory, reference.file), TURN_BYTES);
      budget.read += original.length;
      if (budget.read > READ_BYTES)
        throw new Error('This bounded read omits additional native turn output');
      if (sha256(original) !== reference.digest) throw new Error('Native turn original changed');
      const record = hostGoalTurnRecordSchema.parse(JSON.parse(original.toString('utf8')));
      if (
        record.id !== delivery ||
        record.taskId !== task ||
        record.requestDigest !== native.requestDigest ||
        record.threadId !== native.threadId ||
        record.goalIdentityDigest !== native.goalIdentityDigest ||
        record.turn.id !== reference.turnId ||
        record.turn.status !== reference.state ||
        record.turn.itemsView !== reference.itemsView
      )
        throw new Error('Native turn source identity differs');
      view.observedAt = record.observedAt;
      view.errorPresent = Object.hasOwn(record.turn, 'error') ? record.turn.error !== null : null;
      view.output = projectMessages(record.turn.items, budget);
      view.output.incomplete ||= record.turn.itemsView !== 'full';
      if (view.output.incomplete)
        view.issue =
          'The retained native output is partial, malformed or exceeds this view’s read limit';
      // Display limits do not decide whether a complete original selected material.
      // Only the fully retained native items can establish this declaration.
      const originalMessages = record.turn.items
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            (item as { type?: unknown }).type === 'agentMessage',
        )
        .map((item) => messageSchema.parse(item));
      if (new Set(originalMessages.map((message) => message.id)).size !== originalMessages.length)
        throw new Error('Native agent message identities repeat');
      const finals = originalMessages.filter((message) => message.phase === 'final_answer');
      if (!finals.some((message) => message.text.includes('clinx-goal-results'))) {
        view.resultScanComplete =
          record.turn.status === 'completed' &&
          record.turn.itemsView === 'full' &&
          Object.hasOwn(record.turn, 'error') &&
          record.turn.error === null &&
          finals.length <= 1;
        if (view.resultScanComplete && view.output.incomplete)
          view.issue =
            'The displayed reply is shortened; its complete native original contains no result declaration';
        continue;
      }
      if (
        record.turn.status !== 'completed' ||
        record.turn.itemsView !== 'full' ||
        record.turn.error !== null ||
        !Object.hasOwn(record.turn, 'error') ||
        finals.length !== 1 ||
        !native.goal ||
        !native.threadId ||
        !native.goalIdentityDigest ||
        !(native.goalAck || native.goalAnchor)
      )
        throw new Error(
          'Selected materials require one complete final answer from this exact confirmed native turn',
        );
      const message = finals[0]!,
        report = parseGoalResults(message.text);
      if (report.taskId !== task || report.delivery !== delivery)
        throw new Error('Goal results name another task or delivery');
      if (budget.materials + report.results.length > MATERIALS)
        throw new Error('This bounded read omits additional selected materials');
      budget.materials += report.results.length;
      const origin: Selection['origin'] = {
        kind: 'native-goal-turn',
        delivery,
        threadId: native.threadId,
        goalIdentityDigest: native.goalIdentityDigest,
        turnId: reference.turnId,
        turnDigest: reference.digest,
        messageId: message.id,
        requestDigest: native.requestDigest,
      };
      const records: DeliveryResultView[] = [];
      for (const reference of report.results)
        records.push(await selectedMaterial(root, task, reference));
      const reportDigest = sha256(canonical({ report, origin }));
      view.resultDeclaration = { messageId: message.id, reportDigest };
      view.resultScanComplete = true;
      if (view.output.incomplete)
        view.issue =
          'The displayed reply is shortened; selected materials were verified from the complete native original';
      selectedResults.push({
        origin,
        reportDigest,
        report,
        records,
        meaning: 'agent-selected-observations',
        businessAcceptance: 'not-evaluated',
      });
    } catch (error) {
      view.issue = String(error).slice(0, 2048);
    }
  }
  for (const selection of selectedResults)
    for (const row of selection.records) {
      if (!row.observation) continue;
      try {
        if (
          sha256(await bytes(root, join(evidenceStore(task), row.reference.id, 'record.json'))) !==
          row.reference.sha256
        )
          throw new Error('Selected material changed during inspection');
      } catch (error) {
        row.observation = null;
        row.integrity = 'not-checked';
        row.localBinding = 'unknown';
        row.issues.push(String(error).slice(0, 2048));
      }
    }
  const afterBinding = await localBinding(root, task);
  if (current === null || afterBinding === null || current !== afterBinding) {
    for (const selection of selectedResults)
      for (const row of selection.records) {
        row.localBinding = 'unknown';
        row.issues.push('Current local inputs changed or could not be checked during this read');
      }
  }
  // A harmless native observation refresh may publish a new head while materials
  // are read. Revalidate execution identity and the selected archive page, not its clock.
  const nativeAfter = await readHostGoal(root, task, delivery);
  const after = await Promise.all(
    watched.map((file) => optionalDigest(root, join(nativeDirectory, file))),
  );
  if (
    nativeResultSnapshot(native) !== nativeResultSnapshot(nativeAfter) ||
    canonical(before) !== canonical(after) ||
    sha256(await bytes(root, requestPath)) !== sha256(requestBytes) ||
    sha256(await bytes(root, bindingPath)) !== sha256(bindingBytes)
  )
    throw new Error('The selected native delivery changed during result inspection; refresh');
  const pageAfter = page
    ? await readHostGoalHistoryPage(root, task, delivery, { cursor: page.currentCursor })
    : null;
  if (canonical(page) !== canonical(pageAfter))
    throw new Error('The selected native history page changed during result inspection');
  // Recheck selected immutable turn originals, independently of the replaceable head.
  for (const selection of selectedResults) {
    const reference = page!.turns.find((item) => item.turnId === selection.origin.turnId)!;
    if (
      sha256(await bytes(root, join(nativeDirectory, reference.file), TURN_BYTES)) !==
      reference.digest
    )
      throw new Error('The selected native turn changed during result inspection; refresh');
  }
  const threadState = native.observation?.thread.status.type ?? null;
  const feedbackContinuationBasis =
    native.state === 'complete' &&
    native.goal?.status === 'complete' &&
    (threadState === 'idle' || threadState === 'notLoaded') &&
    !native.nativeIssue &&
    native.threadId &&
    native.goalIdentityDigest &&
    !native.turns.some((turn) => turn.state === 'inProgress')
      ? {
          delivery,
          requestDigest: binding.requestDigest,
          nativeRequestDigest: native.requestDigest,
          goalIdentityDigest: native.goalIdentityDigest,
        }
      : null;
  return {
    version: 1 as const,
    driver: 'native-goal' as const,
    source: request.input.selection.source ?? null,
    threadState,
    feedbackContinuationBasis,
    taskId: task,
    delivery,
    requestDigest: binding.requestDigest,
    nativeRequestDigest: native.requestDigest,
    threadId: native.threadId,
    goalIdentityDigest: native.goalIdentityDigest,
    state: native.state,
    goal: native.goal,
    observedAt: native.observedAt,
    nativeIssue: native.nativeIssue,
    historyComplete: page?.historyComplete ?? native.historyComplete,
    historyIssue: page ? page.historyIssue : native.historyIssue,
    page: page
      ? {
          cursor: page.currentCursor,
          nextCursor: page.nextCursor,
          snapshotDigest: page.snapshotDigest,
        }
      : null,
    turns,
    selectedResults,
    executed: false as const,
  };
}
