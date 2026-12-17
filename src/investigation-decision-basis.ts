import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, sourceRoots } from './files.js';
import { resolveContextPolicy } from './context-policy.js';
import {
  assertInvestigationArchiveUnchanged,
  inspectInvestigationCitations,
  readInvestigationArchive,
} from './investigation-archive.js';
import { recordedInvestigationChoices } from './investigation-decision-values.js';
import { readInvestigation } from './investigations.js';
import {
  investigationDecisionInputSchema,
  investigationPreviousSchema,
  investigationSelectionSchema,
  parseTask,
} from './schema.js';
import { context, readCheckpoint, readTask, taskBinding, taskPath } from './task.js';
import { readWorkItemAdoption } from './work-item-adoptions.js';
import { fingerprintSources, openWorkspace, taskSources, resolveFileRef } from './workspace.js';

import {
  readWorkDecisionIntent,
  workDecisionId,
  type CommittedWorkDecision,
} from './work-decision-intent.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const MAX_BYTES = 256 * 1024;
// These snapshots describe local declarations and bytes. They confer no new
// permission and never upgrade an archived report's currentness or verdict.
export const investigationDecisionBasisSchema = z.strictObject({
  version: z.literal(1),
  taskId: z.string(),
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
  continuityInputsDigest: digest,
});
export type InvestigationDecisionBasis = z.infer<typeof investigationDecisionBasisSchema>;
export const investigationDecisionRebindSchema = z.strictObject({
  version: z.literal(1),
  sequence: z.number().int().min(1).max(2),
  requestDigest: digest,
  previousBasisDigest: digest,
  basis: investigationDecisionBasisSchema,
  origin: investigationPreviousSchema,
  investigation: investigationSelectionSchema,
  input: investigationDecisionInputSchema,
  revision: z.strictObject({ path: z.string(), digest }),
  intentId: digest.optional(),
});
export type InvestigationDecisionRebind = z.infer<typeof investigationDecisionRebindSchema>;

async function raw(root: string, path: string) {
  const bytes = await readBounded(await boundedPath(root, path), MAX_BYTES);
  return { bytes, value: JSON.parse(bytes.toString('utf8')) as Record<string, unknown> };
}
async function snapshot(root: string, taskId: string): Promise<InvestigationDecisionBasis> {
  const config = await raw(root, 'clinx.config.json'),
    contract = await raw(root, `${taskPath(taskId)}/contract.json`),
    workspace = await openWorkspace(root),
    state = await readTask(workspace, taskId),
    sources = taskSources(workspace, state.task),
    roots = await sourceRoots(workspace.root, { ...workspace.config, sources }),
    policy = await resolveContextPolicy(workspace, state.task),
    inputs = await fingerprintSources(workspace, state.task),
    continuity = await context(workspace, taskId, 'discover'),
    checkpoint = await readCheckpoint(root, taskId),
    adoption = state.task.workItemAdoption ? await readWorkItemAdoption(root, taskId) : null;
  if (state.task.mode !== 'design')
    throw new Error('Decision continuation requires the original design scope');
  if (canonical(state.task) !== canonical(parseTask(contract.value)))
    throw new Error('Task declarations changed while capturing decision basis');
  if (
    !(await readBounded(await boundedPath(root, 'clinx.config.json'), MAX_BYTES)).equals(
      config.bytes,
    ) ||
    !(
      await readBounded(await boundedPath(root, `${taskPath(taskId)}/contract.json`), MAX_BYTES)
    ).equals(contract.bytes)
  )
    throw new Error('Task or workspace bytes changed while capturing decision basis');
  return investigationDecisionBasisSchema.parse({
    version: 1,
    taskId,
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
    continuityInputsDigest: sha256(
      canonical({
        checkpoint,
        index: continuity.index,
        evidence: continuity.evidence,
        feedback: continuity.feedback,
        adoption,
      }),
    ),
  });
}
export async function assertInvestigationDecisionBasis(
  root: string,
  basis: InvestigationDecisionBasis,
) {
  const current = await snapshot(root, basis.taskId);
  if (canonical(current) !== canonical(basis))
    throw new Error('Task declarations, source inputs, bindings or context policy changed');
  return current;
}
export async function captureInvestigationDecisionBasis(
  root: string,
  task: string,
  origin: z.infer<typeof investigationPreviousSchema>,
  selection: z.infer<typeof investigationSelectionSchema>,
) {
  const report = await readInvestigation(root, task, origin.operation);
  if (
    report.reportDigest !== origin.reportDigest ||
    report.current !== 'current' ||
    canonical(report.input.selection) !== canonical(selection)
  )
    throw new Error('Decision basis requires the exact current investigation report');
  const basis = await snapshot(root, task);
  if (basis.contractDigest !== report.contractDigest || basis.configDigest !== report.configDigest)
    throw new Error('Decision basis does not match the displayed investigation declarations');
  await assertInvestigationDecisionBasis(root, basis);
  const checked = await readInvestigation(root, task, origin.operation);
  if (
    checked.current !== 'current' ||
    checked.reportDigest !== origin.reportDigest ||
    checked.contractDigest !== basis.contractDigest ||
    checked.configDigest !== basis.configDigest
  )
    throw new Error('Investigation changed while retaining the decision basis');
  return basis;
}
function unchangedScope(
  before: InvestigationDecisionBasis,
  after: InvestigationDecisionBasis,
  configured: string[],
) {
  if (
    before.taskId !== after.taskId ||
    before.configBytesDigest !== after.configBytesDigest ||
    before.configDigest !== after.configDigest ||
    canonical(before.configuredSources) !== canonical(after.configuredSources) ||
    before.sourceBindingDigest !== after.sourceBindingDigest ||
    before.contextPolicyDigest !== after.contextPolicyDigest ||
    before.continuityInputsDigest !== after.continuityInputsDigest ||
    canonical(before.inputs) !== canonical(after.inputs)
  )
    throw new Error('Decision continuation cannot absorb workspace, source or context changes');
  const previous = { ...parseTask(before.contract) },
    next = { ...parseTask(after.contract) };
  // reviseTask materializes this legacy field; this exact configured list is
  // the only tolerated change outside the appended decisions.
  if (previous.sources === undefined) previous.sources = configured;
  if (next.sources === undefined) next.sources = configured;
  previous.decisions = [];
  next.decisions = [];
  if (canonical(previous) !== canonical(next))
    throw new Error('Decision continuation cannot absorb task scope or non-decision changes');
}
async function checkAppend(
  root: string,
  before: InvestigationDecisionBasis,
  rebind: InvestigationDecisionRebind,
) {
  unchangedScope(before, rebind.basis, before.configuredSources);
  if (
    before.contractDigest !== sha256(canonical(before.contract)) ||
    rebind.basis.contractDigest !== sha256(canonical(rebind.basis.contract)) ||
    rebind.previousBasisDigest !== sha256(canonical(before)) ||
    rebind.input.expectedContractDigest !== before.contractDigest ||
    rebind.input.expectedConfigDigest !== before.configDigest ||
    rebind.input.expectedReportDigest !== rebind.origin.reportDigest
  )
    throw new Error('Decision rebind declaration binding mismatch');
  const archive = await readInvestigationArchive(root, before.taskId, rebind.origin.operation);
  if (
    archive.reportDigest !== rebind.origin.reportDigest ||
    canonical(archive.input.selection) !== canonical(rebind.investigation)
  )
    throw new Error('Decision rebind report identity mismatch');
  const oldTask = parseTask(before.contract),
    currentTask = parseTask(rebind.basis.contract),
    oldChoices = recordedInvestigationChoices(archive, oldTask),
    newChoices = recordedInvestigationChoices(archive, currentTask),
    wanted = [...rebind.input.choices].sort((a, b) => a.questionIndex - b.questionIndex);
  if (
    oldChoices.state !== 'none' ||
    newChoices.state !== 'recorded' ||
    canonical(newChoices.choices) !== canonical(wanted)
  )
    throw new Error('Decision rebind requires the exact newly recorded original answers');
  const appended = currentTask.decisions.slice(oldTask.decisions.length);
  if (
    appended.length !== wanted.length ||
    canonical(currentTask.decisions.slice(0, oldTask.decisions.length)) !==
      canonical(oldTask.decisions)
  )
    throw new Error(
      'Decision continuation requires one exact append without replacing prior decisions',
    );
  const expected = new Set(
    wanted.map((choice) =>
      canonical({
        kind: 'clinx-investigation-decision',
        version: 1,
        operation: archive.operation,
        reportDigest: archive.reportDigest,
        ...choice,
      }),
    ),
  );
  if (
    new Set(appended.map((entry) => entry.basis)).size !== wanted.length ||
    appended.some((entry) => !expected.has(entry.basis))
  )
    throw new Error('Decision revision contains unrelated or duplicate answers');
  const revision = await raw(root, rebind.revision.path);
  if (
    sha256(revision.bytes) !== rebind.revision.digest ||
    revision.value.version !== 1 ||
    revision.value.previousContractDigest !== before.contractDigest ||
    revision.value.nextDigest !== rebind.basis.taskDigest ||
    canonical(revision.value.previous) !== canonical(before.contract)
  )
    throw new Error('Decision rebind revision bytes or predecessor changed');
  const revisionId = rebind.revision.path.split('/').at(-1)!.slice(0, -5);
  const committed = await readWorkDecisionIntent(root, before.taskId, revisionId);
  if (committed || rebind.intentId) {
    const origin = {
      kind: 'investigation' as const,
      operation: rebind.origin.operation,
      reportDigest: rebind.origin.reportDigest,
    };
    const intent = committed?.intent;
    if (
      !committed ||
      !intent ||
      intent.id !== rebind.intentId ||
      committed.reference.digest !== rebind.revision.digest ||
      intent.decisionId !== workDecisionId(before.taskId, origin, rebind.input) ||
      canonical(intent.source) !== canonical(origin) ||
      intent.basisDigest !== rebind.previousBasisDigest ||
      intent.beforeContractDigest !== before.contractDigest ||
      intent.afterContractDigest !== rebind.basis.contractDigest ||
      intent.afterBytesDigest !== rebind.basis.contractBytesDigest ||
      intent.payloadDigest !== sha256(canonical(appended)) ||
      intent.target.kind !== 'investigation' ||
      intent.target.authorityRef !== rebind.requestDigest
    )
      throw new Error(
        'The decision continuation intent does not bind this exact investigation claim',
      );
    const owner = (
      await raw(
        root,
        `.clinx/investigation-delegations/${before.taskId}/${intent.target.ownerId}/request.json`,
      )
    ).value;
    const native = owner.native as Record<string, unknown> | undefined;
    if (
      owner.version !== 2 ||
      owner.taskId !== before.taskId ||
      owner.id !== intent.target.ownerId ||
      sha256(canonical(owner)) !== intent.target.authorityRef ||
      owner.expiresAt !== intent.target.expiresAt ||
      !native ||
      native.session !== intent.target.sessionId ||
      sha256(canonical(native)) !== intent.target.bindingDigest
    )
      throw new Error('The original decision continuation authority or host binding changed');
  }
  await assertInvestigationArchiveUnchanged(root, before.taskId, archive);
  return archive;
}
/** Validate retained immutable epochs without pretending their source bytes are
 * still current. Fresh source verification is a separate execution gate. */
export async function inspectInvestigationDecisionRebind(
  root: string,
  before: InvestigationDecisionBasis,
  value: unknown,
) {
  const record = investigationDecisionRebindSchema.parse(value);
  const prefix = `${taskPath(before.taskId)}/revisions/`;
  if (
    !record.revision.path.startsWith(prefix) ||
    record.revision.path.slice(prefix.length).includes('/') ||
    !/^\d{4}-\d{2}-\d{2}T[^/]+\.json$/.test(record.revision.path.slice(prefix.length))
  )
    throw new Error('Decision revision path is outside the exact task history');
  await checkAppend(root, before, record);
  return record;
}
export async function rebindInvestigationDecisions(
  root: string,
  before: InvestigationDecisionBasis,
  binding: Pick<
    InvestigationDecisionRebind,
    'sequence' | 'requestDigest' | 'origin' | 'investigation' | 'input'
  >,
  committed: CommittedWorkDecision,
): Promise<InvestigationDecisionRebind> {
  const after = await snapshot(root, before.taskId),
    workspace = await openWorkspace(root);
  unchangedScope(
    before,
    after,
    workspace.config.sources.map((source) => source.id),
  );
  // taskBinding with the old contract also rereads references outside source
  // fingerprints, including current material/context policy resolution.
  if ((await taskBinding(workspace, parseTask(before.contract))) !== before.taskDigest)
    throw new Error('Original task references changed; answers cannot rebind that evidence');
  const revision = {
    path: `${taskPath(before.taskId)}/revisions/${committed.reference.revision}.json`,
    digest: committed.reference.digest,
  };
  if (
    committed.intent.workId !== before.taskId ||
    committed.intent.revision !== committed.reference.revision
  )
    throw new Error('The committed Work decision intent belongs to another revision');
  const record = investigationDecisionRebindSchema.parse({
    version: 1,
    ...binding,
    previousBasisDigest: sha256(canonical(before)),
    basis: after,
    revision,
    intentId: committed.intent.id,
  });
  await inspectInvestigationDecisionRebind(root, before, record);
  const archive = await readInvestigationArchive(root, before.taskId, record.origin.operation);
  await assertDecisionBasisCitations(root, after, archive, [before]);
  await assertInvestigationDecisionBasis(root, after);
  const finalWorkspace = await openWorkspace(root);
  if ((await taskBinding(finalWorkspace, parseTask(before.contract))) !== before.taskDigest)
    throw new Error('Original task references changed during decision rebinding');
  return record;
}

/** Exact old contract bytes are retained as historical evidence of the proven
 * append. This exception never reports that the old citation is current. */
export async function assertDecisionBasisCitations(
  root: string,
  current: InvestigationDecisionBasis,
  archive: Pick<Awaited<ReturnType<typeof readInvestigationArchive>>, 'report'>,
  historical: InvestigationDecisionBasis[] = [],
) {
  const workspace = await openWorkspace(root),
    target = await boundedPath(root, `${taskPath(current.taskId)}/contract.json`);
  for (const item of await inspectInvestigationCitations(
    workspace,
    parseTask(current.contract),
    archive.report,
  )) {
    if (item.state === 'current') continue;
    if (
      item.state !== 'changed' ||
      (await resolveFileRef(workspace, item.citation)) !== target ||
      !historical.some(
        (basis) =>
          basis.taskId === current.taskId && basis.contractBytesDigest === item.citation.sha256,
      )
    )
      throw new Error('Decision source citations changed or became unavailable');
    if (sha256(await readBounded(target, MAX_BYTES)) !== current.contractBytesDigest)
      throw new Error('Current decision contract bytes changed');
  }
}

/** Reader-side bounded proof: a reference alone is never a decision epoch. */
export async function retainedDecisionReadBasis(
  root: string,
  task: string,
  delegation: string,
  reference: { sequence: number; digest: string },
  expectedTaskDigest: string,
) {
  investigationSelectionSchema.shape.id.parse(delegation);
  const base = `.clinx/investigation-delegations/${task}/${delegation}`,
    request = (await raw(root, `${base}/request.json`)).value;
  if (request.version !== 2 || request.id !== delegation || request.taskId !== task)
    throw new Error('Decision reader requires the exact version two delegation');
  const requestDigest = sha256(canonical(request)),
    initial = investigationDecisionBasisSchema.parse(request.basis),
    selection = investigationSelectionSchema.parse(request.investigation),
    historical = [initial];
  let current = initial;
  if (!Number.isInteger(reference.sequence) || reference.sequence < 1 || reference.sequence > 2)
    throw new Error('Decision reader epoch is outside its fixed budget');
  for (let sequence = 1; sequence <= reference.sequence; sequence++) {
    const stored = await raw(root, `${base}/rebinds/${String(sequence).padStart(3, '0')}.json`),
      record = await inspectInvestigationDecisionRebind(root, current, stored.value);
    if (
      record.sequence !== sequence ||
      record.requestDigest !== requestDigest ||
      canonical(record.investigation) !== canonical(selection) ||
      (sequence === reference.sequence && sha256(canonical(record)) !== reference.digest)
    )
      throw new Error('Decision reader epoch reference binding mismatch');
    current = record.basis;
    if (sequence < reference.sequence) historical.push(current);
  }
  if (current.taskId !== task || current.taskDigest !== expectedTaskDigest)
    throw new Error('Decision reader epoch belongs to another task basis');
  await assertInvestigationDecisionBasis(root, current);
  return { current, historical, selection };
}
