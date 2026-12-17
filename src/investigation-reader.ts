import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  sourceRoots,
  writeNew,
} from './files.js';
import { isContextExcluded, resolveContextPolicy } from './context-policy.js';
import { readInvestigationArchive } from './investigation-archive.js';
import { retainedDecisionReadBasis } from './investigation-decision-basis.js';
import { investigationChoicesWithProvenance } from './investigation-decision-provenance.js';
import { readTask, taskPath } from './task.js';
import { openWorkspace, taskSources } from './workspace.js';
import {
  investigationReadPlanSchema,
  investigationReadReceiptSchema,
  investigationReadRequestInputSchema,
  investigationReadRequestSchema,
  investigationSelectionSchema,
  type InvestigationReadPlan,
  type InvestigationReadReceipt,
  type InvestigationReadRequest,
} from './schema.js';

const MAX_PLAN_BYTES = 256 * 1024;
const MAX_RECORD_BYTES = 1024 * 1024;
const MAX_BASIS_BYTES = 8 * 1024 * 1024;

/** Parse one bounded typed read plan. Natural language and shell commands are
 * never interpreted as executable instructions by this reader. */
export function parseInvestigationReadPlan(text: string): InvestigationReadPlan {
  if (Buffer.byteLength(text) > MAX_PLAN_BYTES)
    throw new Error('Investigation read plan exceeds the 256 KiB limit');
  const trimmed = text.trim();
  let json = trimmed;
  if (!trimmed.startsWith('{')) {
    const match = trimmed.match(
      /^(`{3,})clinx-investigation-read-plan[\t ]*\r?\n([\s\S]*?)\r?\n\1$/,
    );
    if (!match) throw new Error('Use one complete clinx-investigation-read-plan JSON block');
    json = match[2]!;
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('Investigation read plan is not complete JSON');
  }
  return investigationReadPlanSchema.parse(value);
}

function pathFor(task: string, delegation: string, id: string) {
  investigationReadPlanSchema.shape.taskId.parse(task);
  investigationSelectionSchema.shape.id.parse(delegation);
  investigationSelectionSchema.shape.id.parse(id);
  return `.clinx/investigation-delegations/${task}/${delegation}/reads/${id}`;
}

function checkedStep(input: InvestigationReadRequest['input'], task: string) {
  if (input.plan.taskId !== task) throw new Error('Read plan belongs to another task');
  if (Buffer.byteLength(canonical(input.plan)) > MAX_PLAN_BYTES)
    throw new Error('Investigation read plan exceeds the 256 KiB limit');
  if (sha256(canonical(input.plan)) !== input.planDigest)
    throw new Error('Read plan digest does not match its exact content');
  const step = input.plan.steps.find((value) => value.id === input.stepId);
  if (!step) throw new Error('Read step does not belong to the exact plan');
  return step;
}

function utf8(bytes: Buffer) {
  if (bytes.includes(0)) throw new Error('Investigation local read requires text without NUL');
  try {
    // Preserve a UTF-8 BOM as content instead of silently changing archived bytes.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('Investigation local read requires valid UTF-8 text');
  }
}

async function stableRead(path: string, maximumBytes: number) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink())
    throw new Error('Investigation read target must be a regular file without symlinks');
  const bytes = await readBounded(path, maximumBytes);
  const after = await lstat(path, { bigint: true });
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs ||
    before.size !== after.size
  )
    throw new Error('Investigation read file changed during reading');
  return bytes;
}

async function scope(root: string, taskId: string, input: InvestigationReadRequest['input']) {
  const workspace = await openWorkspace(root),
    { task, taskDigest } = await readTask(workspace, taskId);
  if (taskDigest !== input.expectedTaskDigest)
    throw new Error('Task context changed before investigation reading');
  const sources = taskSources(workspace, task),
    roots = await sourceRoots(workspace.root, { ...workspace.config, sources }),
    policy = await resolveContextPolicy(workspace, task),
    step = checkedStep(input, taskId);
  function baseFor(source?: string) {
    if (!source) return workspace.root;
    const base = roots.get(source);
    if (!base) throw new Error('Investigation read source is outside the current task');
    return base;
  }
  const targetBase = baseFor(step.read.source);
  return {
    workspace,
    task,
    policy,
    step,
    binding: {
      taskDigest,
      configDigest: sha256(canonical(workspace.config)),
      sourceBindingDigest: sha256(canonical({ root: workspace.root, sources, roots: [...roots] })),
      contextPolicyDigest: policy.digest,
      targetBindingDigest: sha256(
        canonical({ root: targetBase, source: step.read.source ?? null, path: step.read.path }),
      ),
    },
    async locate(ref: { source?: string | undefined; path: string }) {
      const path = await boundedPath(baseFor(ref.source), ref.path);
      if (isContextExcluded(policy, path))
        throw new Error('Investigation read is excluded by the current context policy');
      return path;
    },
  };
}

async function checkBasis(
  checked: Awaited<ReturnType<typeof scope>>,
  proof?: Awaited<ReturnType<typeof retainedDecisionReadBasis>>,
) {
  let totalBytes = 0;
  const saved = new Map<string, string>();
  for (const citation of checked.step.basis) {
    const path = await checked.locate(citation);
    let digest = saved.get(path);
    if (!digest) {
      const bytes = await stableRead(path, MAX_BASIS_BYTES - totalBytes);
      totalBytes += bytes.length;
      digest = sha256(bytes);
      saved.set(path, digest);
    }
    if (digest !== citation.sha256) {
      const historicalContract =
        proof &&
        path ===
          (await boundedPath(
            checked.workspace.root,
            `${taskPath(checked.task.id)}/contract.json`,
          )) &&
        digest === proof.current.contractBytesDigest &&
        proof.historical.some((basis) => basis.contractBytesDigest === citation.sha256);
      if (!historicalContract)
        throw new Error('Investigation read-step basis bytes changed since the plan');
    }
  }
}

async function checkOrigin(root: string, task: string, input: InvestigationReadRequest['input']) {
  const archive = await readInvestigationArchive(root, task, input.plan.origin.operation);
  if (
    archive.reportDigest !== input.plan.origin.reportDigest ||
    archive.report.basisDigest !== input.plan.basisDigest ||
    canonical(archive.input.selection) !== canonical(input.plan.investigation)
  )
    throw new Error('Investigation read plan does not match its exact origin and question set');
  if (
    input.plan.steps.some((step) =>
      [...step.questionIndices, ...step.requiresDecisions].some(
        (index) => index >= archive.input.questions.length,
      ),
    )
  )
    throw new Error('Investigation read plan references a nonexistent original question');
  const step = checkedStep(input, task);
  for (const index of step.requiresDecisions)
    if (
      archive.report.findings.find((finding) => finding.questionIndex === index)?.classification !==
      'decision'
    )
      throw new Error('Read step requires a question that is not an original business decision');
  return archive;
}

/** Inspect retained bytes only. Missing terminal receipt remains unknown; this
 * function never resolves or reopens the original target. */
export async function inspectInvestigationRead(
  root: string,
  task: string,
  delegation: string,
  id: string,
) {
  const directory = pathFor(task, delegation, id),
    requestPath = await boundedPath(root, `${directory}/request.json`),
    requestBytes = await readBounded(requestPath, MAX_RECORD_BYTES),
    request = investigationReadRequestSchema.parse(JSON.parse(requestBytes.toString('utf8'))),
    step = checkedStep(request.input, task),
    requestDigest = sha256(canonical(request));
  if (
    request.taskId !== task ||
    request.input.id !== id ||
    request.input.delegation !== delegation ||
    request.inputDigest !== sha256(canonical(request.input)) ||
    request.binding.taskDigest !== request.input.expectedTaskDigest
  )
    throw new Error('Investigation read request identity or digest mismatch');
  let receipt: InvestigationReadReceipt | null = null,
    receiptBytes: Buffer | null = null;
  try {
    receiptBytes = await readBounded(
      await boundedPath(root, `${directory}/receipt.json`),
      MAX_RECORD_BYTES,
    );
    receipt = investigationReadReceiptSchema.parse(JSON.parse(receiptBytes.toString('utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let content: string | null = null,
    contentPath: string | null = null;
  if (receipt) {
    const { capability: _capability, ...target } = step.read;
    if (
      receipt.taskId !== task ||
      receipt.id !== id ||
      receipt.delegation !== delegation ||
      receipt.requestDigest !== requestDigest ||
      receipt.planDigest !== request.input.planDigest ||
      receipt.stepId !== step.id ||
      canonical(receipt.binding) !== canonical(request.binding) ||
      canonical(receipt.target) !== canonical(target) ||
      receipt.startedAt !== request.createdAt
    )
      throw new Error('Investigation read receipt identity or binding mismatch');
    if (receipt.state === 'completed') {
      const bytes = await stableRead(
        await boundedPath(root, `${directory}/content.txt`),
        request.input.maximumBytes,
      );
      if (bytes.length !== receipt.content.bytes || sha256(bytes) !== receipt.content.sha256)
        throw new Error('Investigation read content digest mismatch');
      content = utf8(bytes);
      contentPath = `${directory}/content.txt`;
    }
  }
  if (!(await readBounded(requestPath, MAX_RECORD_BYTES)).equals(requestBytes))
    throw new Error('Investigation read request changed during inspection');
  if (
    receiptBytes &&
    !(
      await readBounded(await boundedPath(root, `${directory}/receipt.json`), MAX_RECORD_BYTES)
    ).equals(receiptBytes)
  )
    throw new Error('Investigation read receipt changed during inspection');
  return {
    state: receipt?.state ?? ('unknown' as const),
    request,
    requestDigest,
    receipt,
    receiptDigest: receipt ? sha256(canonical(receipt)) : null,
    contentPath,
    content,
  };
}

/** One closed, bounded local-file read. A prior request is recovery only, even
 * when its receipt is missing; no target read is retried under that ID. */
export async function executeInvestigationRead(root: string, task: string, value: unknown) {
  const input = investigationReadRequestInputSchema.parse(value),
    step = checkedStep(input, task),
    inputDigest = sha256(canonical(input));
  try {
    const previous = await inspectInvestigationRead(root, task, input.delegation, input.id);
    if (previous.request.inputDigest !== inputDigest)
      throw new Error('Investigation read ID already exists with different input');
    return previous;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // Only an absent request is a new read. A missing successful content file
    // must not be mistaken for permission to repeat the original source read.
    try {
      await readBounded(
        await boundedPath(root, `${pathFor(task, input.delegation, input.id)}/request.json`),
        MAX_RECORD_BYTES,
      );
      throw new Error('Investigation read archive is incomplete; no source read was repeated');
    } catch (missing) {
      if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing;
    }
  }
  const archive = await checkOrigin(root, task, input),
    before = await scope(root, task, input),
    proof = input.decisionRebind
      ? await retainedDecisionReadBasis(
          root,
          task,
          input.delegation,
          input.decisionRebind,
          input.expectedTaskDigest,
        )
      : undefined;
  if (input.decisionProvenance && !proof)
    throw new Error('Inherited decisions require an exact retained decision epoch');
  if (proof && canonical(proof.selection) !== canonical(input.plan.investigation))
    throw new Error('Decision reader selection mismatch');
  const choices = await investigationChoicesWithProvenance(
    before.workspace,
    before.task,
    archive,
    input.decisionProvenance,
    proof,
  );
  const unresolvedDecision =
    step.requiresDecisions.length > 0 &&
    (choices.state === 'conflict' ||
      step.requiresDecisions.some(
        (index) => !choices.choices.some((choice) => choice.questionIndex === index),
      ));
  const request = investigationReadRequestSchema.parse({
      version: 1,
      kind: 'clinx-investigation-read-request',
      taskId: task,
      input,
      inputDigest,
      createdAt: new Date().toISOString(),
      binding: before.binding,
    }),
    directory = await makePrivateDir(root, pathFor(task, input.delegation, input.id)),
    requestPath = await boundedPath(root, join(directory, 'request.json'), true);
  try {
    await writeNew(requestPath, JSON.stringify(request, null, 2) + '\n');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const previous = await inspectInvestigationRead(root, task, input.delegation, input.id);
    if (previous.request.inputDigest !== inputDigest)
      throw new Error('Investigation read ID already exists with different input');
    return previous;
  }
  const { capability: _capability, ...target } = step.read,
    receiptBase = {
      version: 1 as const,
      kind: 'clinx-investigation-read-receipt' as const,
      taskId: task,
      id: input.id,
      delegation: input.delegation,
      requestDigest: sha256(canonical(request)),
      planDigest: input.planDigest,
      stepId: step.id,
      binding: request.binding,
      target,
      startedAt: request.createdAt,
    };
  let phase: Extract<InvestigationReadReceipt, { state: 'failed' }>['phase'] = 'basis';
  let receipt: InvestigationReadReceipt;
  try {
    if (unresolvedDecision)
      throw new Error('Investigation read is blocked by an unresolved exact business decision');
    await checkBasis(before, proof);
    phase = 'target';
    const path = await before.locate(step.read),
      identity = await lstat(path, { bigint: true }),
      bytes = await stableRead(path, input.maximumBytes);
    utf8(bytes);
    phase = 'recheck';
    if ((await before.locate(step.read)) !== path)
      throw new Error('Investigation read target changed during reading');
    const after = await scope(root, task, input);
    if (canonical(before.binding) !== canonical(after.binding))
      throw new Error('Investigation read scope changed during reading');
    const afterArchive = await checkOrigin(root, task, input),
      afterProof = input.decisionRebind
        ? await retainedDecisionReadBasis(
            root,
            task,
            input.delegation,
            input.decisionRebind,
            input.expectedTaskDigest,
          )
        : undefined;
    await investigationChoicesWithProvenance(
      after.workspace,
      after.task,
      afterArchive,
      input.decisionProvenance,
      afterProof,
    );
    await checkBasis(after, afterProof);
    const retained = await readBounded(requestPath, MAX_RECORD_BYTES);
    if (canonical(JSON.parse(retained.toString('utf8'))) !== canonical(request))
      throw new Error('Investigation read reservation changed during reading');
    phase = 'content';
    await writeNew(await boundedPath(root, join(directory, 'content.txt'), true), bytes);
    phase = 'recheck';
    const final = await scope(root, task, input);
    if (canonical(before.binding) !== canonical(final.binding))
      throw new Error('Investigation read scope changed before receipt publication');
    const finalArchive = await checkOrigin(root, task, input),
      finalProof = input.decisionRebind
        ? await retainedDecisionReadBasis(
            root,
            task,
            input.delegation,
            input.decisionRebind,
            input.expectedTaskDigest,
          )
        : undefined;
    await investigationChoicesWithProvenance(
      final.workspace,
      final.task,
      finalArchive,
      input.decisionProvenance,
      finalProof,
    );
    await checkBasis(final, finalProof);
    if ((await final.locate(step.read)) !== path)
      throw new Error('Investigation read target changed before receipt publication');
    const finalIdentity = await lstat(path, { bigint: true });
    if (
      identity.dev !== finalIdentity.dev ||
      identity.ino !== finalIdentity.ino ||
      identity.mtimeNs !== finalIdentity.mtimeNs ||
      identity.ctimeNs !== finalIdentity.ctimeNs ||
      identity.size !== finalIdentity.size
    )
      throw new Error('Investigation read target changed before receipt publication');
    receipt = investigationReadReceiptSchema.parse({
      ...receiptBase,
      state: 'completed',
      finishedAt: new Date().toISOString(),
      content: { path: 'content.txt', sha256: sha256(bytes), bytes: bytes.length },
    });
  } catch (error) {
    receipt = investigationReadReceiptSchema.parse({
      ...receiptBase,
      state: 'failed',
      phase,
      error: String(error).slice(0, 4096),
      finishedAt: new Date().toISOString(),
    });
  }
  await writeNew(
    await boundedPath(root, join(directory, 'receipt.json'), true),
    JSON.stringify(receipt, null, 2) + '\n',
  );
  return inspectInvestigationRead(root, task, input.delegation, input.id);
}
