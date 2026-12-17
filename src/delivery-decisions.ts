import { opendir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  sourceRoots,
  writeNew,
} from './files.js';
import { resolveContextPolicy } from './context-policy.js';
import { readDeliveryProgress, assertDeliveryProgressUnchanged } from './delivery-progress.js';
import { choiceLabel } from './investigation-decision-values.js';
import { inspectInvestigationCitations } from './investigation-archive.js';
import { fingerprintSources, openWorkspace, taskSources } from './workspace.js';
import {
  readTask,
  readDeliveryAuthorizationRevision,
  reviseTask,
  taskBinding,
  taskPath,
} from './task.js';
import {
  deliveryDecisionInputSchema,
  deliveryStartRequestSchema,
  parseTask,
  type DeliveryDecisionInput,
  type DeliveryProgress,
  type InvestigationReport,
} from './schema.js';

import {
  workDecisionId,
  readWorkDecisionIntent,
  type CommittedWorkDecision,
  type WorkDecisionTarget,
} from './work-decision-intent.js';
import { syncTaskRevisionDirectory } from './task-revision-transaction.js';
import type { DeliveryStartRequest } from './schema.js';

export function deliveryDecisionTarget(
  request: DeliveryStartRequest,
  basisDigest: string,
): WorkDecisionTarget {
  const { session, source } = request.input.expectedPreview;
  return {
    kind: 'delivery',
    ownerId: request.input.id,
    authorityRef: sha256(canonical(request)),
    hostId: 'codex',
    sessionId: session,
    basisDigest,
    expiresAt: request.expiresAt,
    bindingDigest: sha256(
      canonical({
        session,
        source: source ?? null,
        cwd: request.cwd,
        socket: request.socket,
        checkout: request.checkout,
        policyDigest: request.policyDigest,
      }),
    ),
  };
}
function decisionSource(input: DeliveryDecisionInput) {
  return {
    kind: 'delivery' as const,
    operation: input.operation,
    reportDigest: input.progressDigest,
  };
}

const uuid = z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  MAX_BYTES = 1024 * 1024;
const identitySchema = z.strictObject({
  delivery: uuid,
  requestDigest: digest,
  operation: uuid,
  progressDigest: digest,
});
const selectionSchema = identitySchema.extend({ basisDigest: digest });
const referenceSchema = z.strictObject({ id: uuid, digest });
const snapshotSchema = z.strictObject({
  contract: z.record(z.string(), z.unknown()),
  contractBytesDigest: digest,
  contractDigest: digest,
  taskDigest: digest,
  configBytesDigest: digest,
  configDigest: digest,
  configuredSources: z.array(z.string()).max(64),
  sourceBindingDigest: digest,
  inputs: z
    .array(z.strictObject({ id: z.string(), digest, files: z.number().int().nonnegative() }))
    .max(64),
  contextPolicyDigest: digest,
});
const basisSchema = identitySchema.extend({
  version: z.literal(1),
  kind: z.literal('clinx-delivery-decision-basis'),
  taskId: z.string(),
  snapshot: snapshotSchema,
});
const entrySchema = z.strictObject({ question: z.string(), choice: z.string(), basis: z.string() });
const resultSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('clinx-delivery-decision-rebind'),
  taskId: z.string(),
  input: deliveryDecisionInputSchema,
  inputDigest: digest,
  before: basisSchema,
  after: snapshotSchema,
  entries: z.array(entrySchema).min(1).max(16),
  revision: z.strictObject({ path: z.string(), digest }),
  intent: z.strictObject({ id: digest, revision: z.string(), digest }).optional(),
});
type Snapshot = z.infer<typeof snapshotSchema>;
type Basis = z.infer<typeof basisSchema>;
type Reference = z.infer<typeof referenceSchema>;
export type DeliveryDecisionSubmission = {
  kind: 'delivery-decision-submission';
  taskId: string;
  delivery: string;
  id: string;
  state: 'absent' | 'pending' | 'saved' | 'invalid';
  input?: DeliveryDecisionInput;
  inputDigest?: string;
  reference?: Reference;
  decisionIntent?: CommittedWorkDecision | null;
  issue: string | null;
};
type Decision = Extract<
  Extract<DeliveryProgress, { version: 2 | 3 }>['blockers'][number],
  { kind: 'decision' }
>['decision'];

function directory(task: string, delivery: string) {
  taskPath(task);
  uuid.parse(delivery);
  return `.clinx/delivery-delegations/${task}/${delivery}`;
}
function identityOf(value: z.infer<typeof identitySchema>) {
  return identitySchema.parse({
    delivery: value.delivery,
    requestDigest: value.requestDigest,
    operation: value.operation,
    progressDigest: value.progressDigest,
  });
}
async function raw(root: string, path: string) {
  const bytes = await readBounded(await boundedPath(root, path), MAX_BYTES);
  return { bytes, value: JSON.parse(bytes.toString('utf8')) as unknown };
}
async function publish(root: string, path: string, value: unknown) {
  await makePrivateDir(root, dirname(path));
  const bytes = JSON.stringify(value) + '\n';
  await writeNew(await boundedPath(root, path, true), bytes);
  await syncTaskRevisionDirectory(await boundedPath(root, dirname(path)));
  if (!(await readBounded(await boundedPath(root, path), MAX_BYTES)).equals(Buffer.from(bytes)))
    throw new Error('Delivery decision record changed during publication');
}
async function rootRequest(root: string, task: string, selected: z.infer<typeof identitySchema>) {
  const request = deliveryStartRequestSchema.parse(
    (await raw(root, `${directory(task, selected.delivery)}/request.json`)).value,
  );
  if (
    request.taskId !== task ||
    request.input.id !== selected.delivery ||
    sha256(canonical(request)) !== selected.requestDigest
  )
    throw new Error('Delivery decision does not match its exact root request');
  return request;
}
async function exactProgress(root: string, task: string, selected: z.infer<typeof identitySchema>) {
  const request = await rootRequest(root, task, selected),
    progress = await readDeliveryProgress(root, task, {
      delivery: selected.delivery,
      operation: selected.operation,
    }),
    initial = request.input.expectedPreview;
  if (
    progress.progressDigest !== selected.progressDigest ||
    progress.request.input.session !== initial.session ||
    progress.request.input.source !== initial.source ||
    progress.request.input.locale !== initial.locale ||
    progress.request.cwd !== request.cwd ||
    canonical(progress.request.socket) !== canonical(request.socket) ||
    progress.request.policyDigest !== request.policyDigest
  )
    throw new Error('The exact delivery question report or its native context changed');
  const report = progress.report;
  if (report.version === 1 || report.disposition !== 'blocked')
    throw new Error('Only a typed blocked delivery report can request business answers');
  const questions = report.blockers.flatMap((blocker) =>
    blocker.kind === 'decision' ? [blocker.decision] : [],
  );
  if (!questions.length) throw new Error('This delivery report has no typed business question');
  return { request, progress, questions };
}
async function snapshot(root: string, task: string): Promise<Snapshot> {
  const config = await raw(root, 'clinx.config.json'),
    contract = await raw(root, `${taskPath(task)}/contract.json`),
    workspace = await openWorkspace(root),
    state = await readTask(workspace, task),
    sources = taskSources(workspace, state.task),
    roots = await sourceRoots(workspace.root, { ...workspace.config, sources }),
    policy = await resolveContextPolicy(workspace, state.task),
    inputs = await fingerprintSources(workspace, state.task);
  if (
    state.task.mode !== 'implementation' ||
    canonical(state.task) !== canonical(parseTask(contract.value))
  )
    throw new Error('Business answers require the exact current implementation task');
  if (
    !(await readBounded(await boundedPath(root, 'clinx.config.json'), MAX_BYTES)).equals(
      config.bytes,
    ) ||
    !(
      await readBounded(await boundedPath(root, `${taskPath(task)}/contract.json`), MAX_BYTES)
    ).equals(contract.bytes)
  )
    throw new Error('Task or workspace changed while reading the delivery decision basis');
  return snapshotSchema.parse({
    contract: contract.value,
    contractBytesDigest: sha256(contract.bytes),
    contractDigest: sha256(canonical(contract.value)),
    taskDigest: state.taskDigest,
    configBytesDigest: sha256(config.bytes),
    configDigest: sha256(canonical(workspace.config)),
    configuredSources: workspace.config.sources.map((source) => source.id),
    sourceBindingDigest: sha256(
      canonical(sources.map((source) => ({ ...source, root: roots.get(source.id) }))),
    ),
    inputs,
    contextPolicyDigest: policy.digest,
  });
}
function questionFinding(question: Decision, index: number) {
  // Reuse the existing pure answer and bounded citation validators. This adapter
  // is never persisted or represented as an AI investigation or a recommendation.
  return {
    ...question,
    questionIndex: index,
    answer: question.question,
    classification: 'decision' as const,
  } as Extract<InvestigationReport['findings'][number], { classification: 'decision' }>;
}
async function citationsCurrent(
  root: string,
  task: string,
  questions: Decision[],
  basisDigest: string,
) {
  const workspace = await openWorkspace(root),
    definition = (await readTask(workspace, task)).task;
  const states = await inspectInvestigationCitations(workspace, definition, {
    version: 1,
    kind: 'clinx-investigation',
    taskId: task,
    basisDigest,
    summary: 'Delivery question citation integrity',
    findings: questions.map(questionFinding),
  });
  if (states.some((item) => item.state !== 'current'))
    throw new Error('A delivery business question source is unavailable, excluded or changed');
}
function sameNonDecisionBasis(before: Snapshot, after: Snapshot) {
  for (const key of [
    'configBytesDigest',
    'configDigest',
    'configuredSources',
    'sourceBindingDigest',
    'inputs',
    'contextPolicyDigest',
  ] as const)
    if (canonical(before[key]) !== canonical(after[key]))
      throw new Error('Business answers cannot absorb workspace, source or context changes');
}
function appendOnly(before: Snapshot, after: Snapshot, entries: z.infer<typeof entrySchema>[]) {
  sameNonDecisionBasis(before, after);
  const previous = parseTask(before.contract),
    next = parseTask(after.contract),
    expected = {
      ...previous,
      sources: previous.sources ?? before.configuredSources,
      decisions: [...previous.decisions, ...entries],
    };
  if (canonical(next) !== canonical(expected))
    throw new Error('Delivery continuation requires only the exact appended business answers');
  if (
    before.contractDigest !== sha256(canonical(before.contract)) ||
    after.contractDigest !== sha256(canonical(after.contract))
  )
    throw new Error('Delivery decision contract digest mismatch');
}
function answerEntries(input: DeliveryDecisionInput, questions: Decision[]) {
  if (
    input.choices.length !== questions.length ||
    questions.some((question) => !input.choices.some((choice) => choice.questionId === question.id))
  )
    throw new Error('Provide one explicit answer for each exact business question');
  return questions.map((question, index) => {
    const choice = input.choices.find((item) => item.questionId === question.id)!;
    return {
      question: question.question,
      choice: choiceLabel(questionFinding(question, index), {
        questionIndex: index,
        ...('option' in choice ? { option: choice.option } : { value: choice.value }),
      }),
      basis: canonical({
        kind: 'clinx-delivery-decision',
        version: 1,
        delivery: input.delivery,
        requestDigest: input.requestDigest,
        operation: input.operation,
        progressDigest: input.progressDigest,
        submission: input.id,
        ...choice,
      }),
    };
  });
}
function revisionReason(input: DeliveryDecisionInput, inputDigest: string) {
  return `Record explicit business answers for delivery ${input.delivery}, work ${input.operation}, submission ${input.id}, input ${inputDigest}; no acceptance or extra authority.`;
}
async function readBasis(root: string, task: string, value: unknown) {
  const selected = selectionSchema.parse(value),
    path = `${directory(task, selected.delivery)}/decisions/bases/${selected.operation}.json`,
    basis = basisSchema.parse((await raw(root, path)).value);
  if (
    basis.taskId !== task ||
    canonical(identityOf(basis)) !== canonical(identityOf(selected)) ||
    sha256(canonical(basis)) !== selected.basisDigest
  )
    throw new Error('Delivery decision basis identity or digest mismatch');
  await rootRequest(root, task, selected);
  return basis;
}
async function assertCurrent(root: string, task: string, basis: Basis) {
  if (canonical(await snapshot(root, task)) !== canonical(basis.snapshot))
    throw new Error('Delivery decision basis is no longer current');
  const checked = await exactProgress(root, task, basis);
  await citationsCurrent(root, task, checked.questions, checked.progress.report.basisDigest);
  await assertDeliveryProgressUnchanged(root, task, checked.progress);
  return checked;
}

/** The delivery owner checks round membership before capturing this completed
 * stop. This record is a question basis, never authority to start another turn. */
export async function captureDeliveryDecisionBasis(root: string, task: string, value: unknown) {
  const selected = identitySchema.parse(value),
    checked = await exactProgress(root, task, selected),
    path = `${directory(task, selected.delivery)}/decisions/bases/${selected.operation}.json`;
  let basis: Basis;
  try {
    basis = basisSchema.parse((await raw(root, path)).value);
    if (basis.taskId !== task || canonical(identityOf(basis)) !== canonical(selected))
      throw new Error('The recorded delivery decision basis belongs to different work');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const current = await snapshot(root, task),
      auth = await readDeliveryAuthorizationRevision(
        root,
        task,
        checked.request.input.authorization.submission,
      ),
      contract = parseTask(current.contract);
    if (
      !auth.record ||
      contract.deliveryAuthorization?.revision !== auth.revision ||
      contract.deliveryAuthorization.digest !== auth.record.deliveryAuthorization.digest ||
      current.configDigest !== checked.request.input.authorization.expectedConfigDigest ||
      checked.progress.request.taskDigest !== current.taskDigest
    )
      throw new Error('The question basis does not match this delivery authorization and work');
    basis = basisSchema.parse({
      version: 1,
      kind: 'clinx-delivery-decision-basis',
      taskId: task,
      ...selected,
      snapshot: current,
    });
    await assertCurrent(root, task, basis);
    try {
      await publish(root, path, basis);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        canonical((await raw(root, path)).value) !== canonical(basis)
      )
        throw error;
    }
  }
  const basisDigest = sha256(canonical(basis));
  return {
    reference: {
      operation: selected.operation,
      progressDigest: selected.progressDigest,
      basisDigest,
    },
    basisDigest,
  };
}

async function exactIntent(
  root: string,
  task: string,
  input: DeliveryDecisionInput,
  revision: { path: string; digest: string },
  after: Snapshot,
  entries: z.infer<typeof entrySchema>[],
) {
  const selected = await readWorkDecisionIntent(
    root,
    task,
    revision.path.split('/').at(-1)!.slice(0, -5),
  );
  if (!selected) return null;
  const intent = selected.intent,
    source = decisionSource(input);
  if (
    selected.reference.digest !== revision.digest ||
    intent.decisionId !== workDecisionId(task, source, input) ||
    canonical(intent.source) !== canonical(source) ||
    intent.basisDigest !== input.expectedBasisDigest ||
    intent.beforeContractDigest !== input.expectedContractDigest ||
    intent.afterContractDigest !== after.contractDigest ||
    intent.afterBytesDigest !== after.contractBytesDigest ||
    intent.nextTaskDigest !== after.taskDigest ||
    intent.payloadDigest !== sha256(canonical(entries)) ||
    (intent.target.kind !== 'manual' &&
      canonical(intent.target) !==
        canonical(
          deliveryDecisionTarget(await rootRequest(root, task, input), input.expectedBasisDigest),
        ))
  )
    throw new Error('The committed Work decision intent does not match the exact delivery answer');
  return selected;
}

/** Historical proof only. Source applicability is deliberately not recalculated
 * after a legitimate later implementation changes the original code bytes. */
export async function readDeliveryDecisionRebind(
  root: string,
  task: string,
  delivery: string,
  value: unknown,
) {
  const reference = referenceSchema.parse(value),
    base = `${directory(task, delivery)}/decisions/answers/${reference.id}`,
    request = deliveryDecisionInputSchema.parse((await raw(root, `${base}/request.json`)).value),
    recorded = resultSchema.parse((await raw(root, `${base}/result.json`)).value);
  if (
    recorded.taskId !== task ||
    request.id !== reference.id ||
    request.delivery !== delivery ||
    sha256(canonical(recorded)) !== reference.digest ||
    recorded.inputDigest !== sha256(canonical(request)) ||
    canonical(recorded.input) !== canonical(request)
  )
    throw new Error('Delivery answer submission or result binding mismatch');
  const before = await readBasis(root, task, {
    ...identityOf(request),
    basisDigest: request.expectedBasisDigest,
  });
  if (
    canonical(before) !== canonical(recorded.before) ||
    before.snapshot.configDigest !== request.expectedConfigDigest ||
    before.snapshot.contractDigest !== request.expectedContractDigest
  )
    throw new Error('Delivery answers do not match their original displayed basis');
  const { questions } = await exactProgress(root, task, before),
    entries = answerEntries(request, questions);
  if (canonical(entries) !== canonical(recorded.entries))
    throw new Error('Recorded answers differ from the explicit user submission');
  appendOnly(before.snapshot, recorded.after, entries);
  if (
    dirname(recorded.revision.path) !== `${taskPath(task)}/revisions` ||
    !/^\d{4}-\d{2}-\d{2}T[^/]+\.json$/.test(recorded.revision.path.split('/').at(-1)!)
  )
    throw new Error('The decision revision path is outside its exact task history');
  const revision = await raw(root, recorded.revision.path),
    data = revision.value as Record<string, unknown>;
  if (
    sha256(revision.bytes) !== recorded.revision.digest ||
    data.version !== 1 ||
    data.reason !== revisionReason(request, recorded.inputDigest) ||
    data.previousContractDigest !== before.snapshot.contractDigest ||
    data.nextDigest !== recorded.after.taskDigest ||
    canonical(data.previous) !== canonical(before.snapshot.contract)
  )
    throw new Error('The exact decision-only task revision cannot be verified');
  const decisionIntent = await exactIntent(
    root,
    task,
    request,
    recorded.revision,
    recorded.after,
    entries,
  );
  if (canonical(recorded.intent ?? null) !== canonical(decisionIntent?.reference ?? null))
    throw new Error('Delivery answer result does not match its committed continuation intent');
  return {
    ...recorded,
    reference,
    beforeContract: before.snapshot.contract,
    afterContract: recorded.after.contract,
    decisionIntent,
  };
}

export async function readDeliveryDecisionSubmission(
  root: string,
  task: string,
  delivery: string,
  id: string,
): Promise<DeliveryDecisionSubmission> {
  uuid.parse(id);
  const identity = { kind: 'delivery-decision-submission' as const, taskId: task, delivery, id },
    base = `${directory(task, delivery)}/decisions/answers/${id}`;
  let input: DeliveryDecisionInput;
  try {
    input = deliveryDecisionInputSchema.parse((await raw(root, `${base}/request.json`)).value);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        await raw(root, `${base}/result.json`);
        return {
          ...identity,
          state: 'invalid',
          issue: 'The saved answer result has lost its original request; no submission is replayed',
        };
      } catch (resultError) {
        if ((resultError as NodeJS.ErrnoException).code !== 'ENOENT')
          return { ...identity, state: 'invalid', issue: String(resultError).slice(0, 2048) };
      }
    }
    return {
      ...identity,
      state:
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? ('absent' as const)
          : ('invalid' as const),
      issue:
        (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : String(error).slice(0, 2048),
    };
  }
  const inputDigest = sha256(canonical(input));
  if (input.id !== id || input.delivery !== delivery)
    return {
      ...identity,
      state: 'invalid' as const,
      input,
      inputDigest,
      issue: 'Submission identity mismatch',
    };
  try {
    await rootRequest(root, task, identityOf(input));
    const result = resultSchema.parse((await raw(root, `${base}/result.json`)).value),
      reference = { id, digest: sha256(canonical(result)) };
    const proof = await readDeliveryDecisionRebind(root, task, delivery, reference);
    return {
      ...identity,
      state: 'saved' as const,
      input,
      inputDigest,
      reference,
      decisionIntent: proof.decisionIntent,
      issue: null,
    };
  } catch (error) {
    return {
      ...identity,
      state:
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? ('pending' as const)
          : ('invalid' as const),
      input,
      inputDigest,
      issue: String(error).slice(0, 2048),
    };
  }
}

async function answers(root: string, task: string, delivery: string) {
  const records = [];
  try {
    for await (const entry of await opendir(
      await boundedPath(root, `${directory(task, delivery)}/decisions/answers`),
    )) {
      uuid.parse(entry.name);
      if (records.length >= 32)
        throw new Error('Delivery answer archive exceeds its inspection bound');
      records.push(await readDeliveryDecisionSubmission(root, task, delivery, entry.name));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return records;
}

/** GET has no writes and does not acquire an execution owner. */
export async function reviewDeliveryDecisions(root: string, task: string, value: unknown) {
  const selected = selectionSchema.parse(value),
    identity = { kind: 'delivery-decisions' as const, taskId: task, ...selected };
  try {
    const before = await readBasis(root, task, selected),
      checked = await exactProgress(root, task, selected),
      common = {
        ...identity,
        configDigest: before.snapshot.configDigest,
        contractDigest: before.snapshot.contractDigest,
        questions: checked.questions,
      },
      submissions = await answers(root, task, selected.delivery),
      saved = submissions.filter(
        (item) =>
          item.input?.operation === selected.operation &&
          item.input.progressDigest === selected.progressDigest,
      );
    if (submissions.some((item) => item.state === 'invalid' && !item.input))
      return {
        ...common,
        state: 'unavailable' as const,
        issue: 'An unbound answer archive needs recovery before these answers can be confirmed',
      };
    if (saved.length) {
      const confirmed = saved.filter((item) => item.state === 'saved');
      if (saved.length !== 1 || confirmed.length !== 1)
        return {
          ...common,
          state: 'unavailable' as const,
          issue: 'The exact answer submission needs recovery before another answer',
        };
      return {
        ...common,
        state: 'saved' as const,
        choices: confirmed[0]!.input!.choices,
        reference: confirmed[0]!.reference,
        decisionIntent: confirmed[0]!.decisionIntent ?? null,
        issue: null,
      };
    }
    await assertCurrent(root, task, before);
    return { ...common, state: 'ready' as const, issue: null };
  } catch (error) {
    return {
      ...identity,
      state: 'unavailable' as const,
      questions: [] as Decision[],
      issue: String(error).slice(0, 2048),
    };
  }
}

/** Save only explicit answers. Native scheduling, deadline and permissions are
 * separate owner decisions and cannot turn this successful save into a failure. */
async function saveDeliveryDecisionsOnce(
  root: string,
  task: string,
  value: unknown,
  target: WorkDecisionTarget,
) {
  const input = deliveryDecisionInputSchema.parse(value),
    inputDigest = sha256(canonical(input)),
    base = `${directory(task, input.delivery)}/decisions/answers/${input.id}`,
    selected = { ...identityOf(input), basisDigest: input.expectedBasisDigest };
  const savedResult = async (alreadyRecorded: boolean) => {
    const stored = await readDeliveryDecisionSubmission(root, task, input.delivery, input.id);
    if (stored.inputDigest && stored.inputDigest !== inputDigest)
      throw new Error('Submission ID already exists with different answers');
    if (stored.state !== 'saved' || !stored.reference) return null;
    return {
      saved: true as const,
      alreadyRecorded,
      taskId: task,
      delivery: input.delivery,
      id: input.id,
      input,
      inputDigest,
      reference: stored.reference,
      acceptance: 'not-performed' as const,
      decisionIntent: stored.decisionIntent ?? null,
    };
  };
  const existing = await savedResult(true);
  if (existing) return existing;
  const before = await readBasis(root, task, selected),
    checked = await exactProgress(root, task, before),
    entries = answerEntries(input, checked.questions);
  if (
    input.expectedConfigDigest !== before.snapshot.configDigest ||
    input.expectedContractDigest !== before.snapshot.contractDigest
  )
    throw new Error('Answers do not match the displayed task and workspace');
  if (
    target.kind !== 'manual' &&
    canonical(target) !==
      canonical(deliveryDecisionTarget(checked.request, input.expectedBasisDigest))
  )
    throw new Error('Decision continuation target differs from the exact original delivery');
  const other = (await answers(root, task, input.delivery)).filter((item) => item.id !== input.id);
  if (other.some((item) => item.state === 'invalid' && !item.input))
    throw new Error('An unbound answer archive needs recovery before another answer');
  if (
    other.some(
      (item) =>
        item.input?.operation === input.operation &&
        item.input.progressDigest === input.progressDigest,
    )
  )
    throw new Error('These exact questions already have another answer submission');
  if (other.filter((item) => item.state === 'saved').length >= 2)
    throw new Error('The existing two-generation business-answer budget was reached');
  if (
    (await readDeliveryDecisionSubmission(root, task, input.delivery, input.id)).state === 'absent'
  )
    await assertCurrent(root, task, before);
  let reserved = false;
  try {
    await publish(root, `${base}/request.json`, input);
    reserved = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const retained = deliveryDecisionInputSchema.parse(
      (await raw(root, `${base}/request.json`)).value,
    );
    if (canonical(retained) !== canonical(input))
      throw new Error('Submission ID already exists with different answers');
  }
  const recover = async () => {
    const prior = await savedResult(true);
    if (prior) return prior;
    // A saved answer remains saved if source applicability changes afterwards.
    // The after basis retains the exact source conditions REQUIRED for its first
    // successor; assertDeliveryDecisionCurrent checks them before dispatch.
    const current = await raw(root, `${taskPath(task)}/contract.json`),
      previous = parseTask(before.snapshot.contract),
      expected = {
        ...previous,
        sources: previous.sources ?? before.snapshot.configuredSources,
        decisions: [...previous.decisions, ...entries],
      };
    if (canonical(parseTask(current.value)) !== canonical(expected))
      throw new Error(
        'Answer save is unconfirmed; inspect this exact submission without replaying it',
      );
    const matches: Array<{ path: string; bytes: Buffer; nextDigest: string }> = [];
    let count = 0;
    for await (const entry of await opendir(
      await boundedPath(root, `${taskPath(task)}/revisions`),
    )) {
      if (++count > 128) throw new Error('Decision revision history exceeds its proof bound');
      if (!/^\d{4}-\d{2}-\d{2}T[^/]+\.json$/.test(entry.name)) continue;
      const path = `${taskPath(task)}/revisions/${entry.name}`,
        revision = await raw(root, path),
        data = revision.value as Record<string, unknown>;
      if (
        data.version === 1 &&
        data.reason === revisionReason(input, inputDigest) &&
        data.previousContractDigest === before.snapshot.contractDigest &&
        canonical(data.previous) === canonical(before.snapshot.contract) &&
        digest.safeParse(data.nextDigest).success
      )
        matches.push({ path, bytes: revision.bytes, nextDigest: data.nextDigest as string });
    }
    if (matches.length !== 1)
      throw new Error('The saved answer needs one unambiguous decision-only task revision');
    const revision = matches[0]!,
      after = snapshotSchema.parse({
        ...before.snapshot,
        contract: current.value,
        contractBytesDigest: sha256(current.bytes),
        contractDigest: sha256(canonical(current.value)),
        taskDigest: revision.nextDigest,
      });
    appendOnly(before.snapshot, after, entries);
    const revisionReference = { path: revision.path, digest: sha256(revision.bytes) };
    const intent = await exactIntent(root, task, input, revisionReference, after, entries);
    const result = resultSchema.parse({
      version: 1,
      kind: 'clinx-delivery-decision-rebind',
      taskId: task,
      input,
      inputDigest,
      before,
      after,
      entries,
      revision: revisionReference,
      ...(intent ? { intent: intent.reference } : {}),
    });
    try {
      await publish(root, `${base}/result.json`, result);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        canonical((await raw(root, `${base}/result.json`)).value) !== canonical(result)
      )
        throw error;
    }
    return (await savedResult(!reserved))!;
  };
  if (!reserved) return recover();
  try {
    await assertCurrent(root, task, before);
    const workspace = await openWorkspace(root),
      contract = parseTask(before.snapshot.contract);
    await reviseTask(
      workspace,
      task,
      { ...contract, decisions: [...contract.decisions, ...entries] },
      revisionReason(input, inputDigest),
      {
        expectedConfigDigest: input.expectedConfigDigest,
        expectedContractDigest: input.expectedContractDigest,
        businessDecision: {
          source: decisionSource(input),
          decisionId: workDecisionId(task, decisionSource(input), input),
          entries,
          target,
          basisDigest: input.expectedBasisDigest,
        },
        preCommitGuard: () => assertCurrent(root, task, before).then(() => {}),
      },
    );
  } catch (error) {
    try {
      return await recover();
    } catch {
      throw error;
    }
  }
  return recover();
}

const saving = new Map<
  string,
  { digest: string; result: ReturnType<typeof saveDeliveryDecisionsOnce> }
>();
export async function saveDeliveryDecisions(
  root: string,
  task: string,
  value: unknown,
  target: WorkDecisionTarget = { kind: 'manual' },
) {
  const input = deliveryDecisionInputSchema.parse(value),
    inputDigest = sha256(canonical(input)),
    key = await boundedPath(
      root,
      `${directory(task, input.delivery)}/decisions/answers/${input.id}`,
      true,
    ),
    pending = saving.get(key);
  if (pending) {
    if (pending.digest !== inputDigest)
      throw new Error('Submission ID already exists with different answers');
    return { ...(await pending.result), alreadyRecorded: true };
  }
  const entry = {
    digest: inputDigest,
    result: saveDeliveryDecisionsOnce(root, task, input, target),
  };
  saving.set(key, entry);
  try {
    return await entry.result;
  } finally {
    if (saving.get(key) === entry) saving.delete(key);
  }
}

/** Check saved answer epochs from their original contracts, then require the
 * actual current task to match the final contract. No old source is promoted. */
export async function assertDeliveryDecisionChain(
  root: string,
  task: string,
  delivery: string,
  values: unknown,
  originalAuthorizedContract: unknown,
) {
  const refs = z.array(referenceSchema).max(2).parse(values);
  if (new Set(refs.map((item) => item.id)).size !== refs.length)
    throw new Error('Duplicate delivery decision generation');
  let contract = parseTask(originalAuthorizedContract);
  const records = [];
  for (const ref of refs) {
    const record = await readDeliveryDecisionRebind(root, task, delivery, ref);
    if (canonical(parseTask(record.beforeContract)) !== canonical(contract))
      throw new Error('Delivery decision generations are not one exact append-only chain');
    contract = parseTask(record.afterContract);
    records.push(record);
  }
  const current = (await readTask(await openWorkspace(root), task)).task;
  if (canonical(current) !== canonical(contract))
    throw new Error('The current task contains changes outside the exact delivery answers');
  return { contract, taskDigest: await taskBinding(await openWorkspace(root), contract), records };
}

/** Use immediately before the answer's first successor, not for historical
 * chain reading after later authorized implementation changes the source. */
export async function assertDeliveryDecisionCurrent(
  root: string,
  task: string,
  delivery: string,
  reference: Reference,
) {
  const record = await readDeliveryDecisionRebind(root, task, delivery, reference);
  if (canonical(await snapshot(root, task)) !== canonical(record.after))
    throw new Error('The saved delivery answer basis changed before continuation');
  return record;
}
