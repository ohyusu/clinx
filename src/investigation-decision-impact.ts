import { readdir } from 'node:fs/promises';
import { investigationDelegations } from './investigation-delegation.js';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import {
  investigationChoiceSchema,
  investigationReadPlanSchema,
  investigationSelectionSchema,
  type InvestigationChoice,
  type InvestigationReadPlan,
} from './schema.js';
import { investigationPreviousSchema, parseTask, type TaskContract } from './schema.js';
import { readHostTurn } from './host-turn-records.js';
import {
  assertInvestigationArchiveUnchanged,
  readInvestigationArchive,
} from './investigation-archive.js';
import { readTask, taskPath } from './task.js';
import { openWorkspace } from './workspace.js';
import {
  investigationDecisionBasisSchema,
  inspectInvestigationDecisionRebind,
} from './investigation-decision-basis.js';

/**
 * A dependency discovered from an archived, typed read plan.  This is a
 * navigation/coordination fact only: it does not say that the branch is
 * semantically correct or that the source can be read successfully.
 */
export type InvestigationDecisionBranch = {
  delegation: string;
  planOperation: string;
  planDigest: string;
  stepIds: string[];
  questionIndices: number[];
};

export type InvestigationDecisionImpact = {
  version: 1;
  origin: { operation: string; reportDigest: string };
  answeredQuestionIndices: number[];
  affectedQuestionIndices: number[];
  branches: InvestigationDecisionBranch[];
  state: 'affected' | 'no-dependent-branch' | 'unavailable';
  issues: string[];
};

const MAX_DELEGATIONS = 64;
const MAX_PLANS_PER_DELEGATION = 4;
const MAX_BYTES = 256 * 1024;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const digest = /^[a-f0-9]{64}$/;

async function readJson(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), MAX_BYTES)).toString('utf8'),
  ) as unknown;
}

function withoutDecisions(value: TaskContract | Record<string, unknown>) {
  const copy = { ...value } as Record<string, unknown>;
  delete copy.decisions;
  return copy;
}

function equivalentDecisionOnlyContract(
  previous: TaskContract,
  current: TaskContract,
  configuredSources: string[],
) {
  const before = withoutDecisions(previous);
  const after = withoutDecisions(current);
  // Older contracts may omit `sources`. `reviseTask` materializes that field
  // from the workspace configuration on every subsequent revision. Treat that
  // schema migration as equivalent only when the materialized value is exactly
  // the configured source set; any explicit source change must invalidate the
  // decision-only proof.
  if (before.sources === undefined) {
    if (!Array.isArray(after.sources) || canonical(after.sources) !== canonical(configuredSources))
      return false;
    before.sources = after.sources;
  }
  return canonical(before) === canonical(after);
}

/**
 * Inspect whether a saved revision changed only business-decision declarations.
 * This historical contract comparison does not verify source, configuration or
 * continuity inputs and never authorizes a delegated continuation. Scheduling
 * requires the complete decision-basis proof. Ambiguous history is unavailable.
 */
export async function decisionOnlyContractRevision(
  root: string,
  task: string,
  previousContractDigest: string,
  appendedEntries: Array<{ question: string; choice: string; basis: string }>,
) {
  if (!digest.test(previousContractDigest))
    return { valid: false as const, issue: 'The previous contract digest is invalid' };
  const contractPath = `${taskPath(task)}/contract.json`;
  let current: TaskContract;
  try {
    current = parseTask(await readJson(root, contractPath));
  } catch (error) {
    return { valid: false as const, issue: `Current contract is unavailable: ${String(error)}` };
  }
  const currentDigest = sha256(canonical(current));
  let workspace: Awaited<ReturnType<typeof openWorkspace>>;
  let currentTaskDigest: string;
  try {
    workspace = await openWorkspace(root);
    currentTaskDigest = (await readTask(workspace, task)).taskDigest;
  } catch (error) {
    return {
      valid: false as const,
      issue: `Current task binding is unavailable: ${String(error)}`,
    };
  }
  let names: string[];
  try {
    names = (await readdir(await boundedPath(root, `${taskPath(task)}/revisions`)))
      .filter((name) => /^\d{4}-\d{2}-\d{2}T.*\.json$/.test(name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { valid: false as const, issue: 'The contract revision history is unavailable' };
    return { valid: false as const, issue: String(error).slice(0, 2048) };
  }
  const matches: Array<{ path: string; previous: TaskContract }> = [];
  for (const name of names.slice(-128)) {
    try {
      const record = await readJson(root, `${taskPath(task)}/revisions/${name}`);
      if (
        !isRecord(record) ||
        record.previousContractDigest !== previousContractDigest ||
        record.nextDigest !== currentTaskDigest
      )
        continue;
      const previous = parseTask(record.previous);
      if (
        !equivalentDecisionOnlyContract(
          previous,
          current,
          workspace.config.sources.map((source) => source.id),
        )
      )
        continue;
      const oldChoices = previous.decisions ?? [];
      const expected = [...oldChoices, ...appendedEntries];
      if (canonical(current.decisions ?? []) !== canonical(expected)) continue;
      matches.push({ path: `${taskPath(task)}/revisions/${name}`, previous });
    } catch {
      // A malformed unrelated revision cannot prove this save. Matching
      // candidates are checked again below and ambiguity remains unavailable.
    }
  }
  if (matches.length !== 1)
    return {
      valid: false as const,
      issue:
        matches.length === 0
          ? 'No exact decision-only contract revision was found'
          : 'More than one exact decision-only contract revision was found',
    };
  return {
    valid: true as const,
    path: matches[0]!.path,
    previous: matches[0]!.previous,
    current,
    previousContractDigest,
    currentContractDigest: currentDigest,
    appendedEntries: appendedEntries.map((entry) => ({ ...entry })),
  };
}

function pathFor(task: string, delegation: string) {
  if (!uuid.test(delegation)) throw new Error('Invalid investigation delegation ID');
  return `.clinx/investigation-delegations/${task}/${delegation}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactReference(value: unknown, expected: { operation: string; reportDigest: string }) {
  return (
    investigationPreviousSchema.safeParse(value).success && canonical(value) === canonical(expected)
  );
}

/** The dependency must have come from the exact reserved planner and its
 * committed output. Hashing a standalone plan only checks that plan's bytes. */
async function checkedDependencyPlan(
  root: string,
  task: string,
  delegation: string,
  name: string,
  archived: Record<string, unknown>,
  plan: InvestigationReadPlan,
) {
  const base = pathFor(task, delegation),
    operation = name.slice(0, -5),
    records = new Map<string, unknown>(),
    read = async (path: string) => {
      const value = await readJson(root, path);
      records.set(path, value);
      return value;
    },
    request = await read(`${base}/request.json`);
  if (canonical(await read(`${base}/plans/${name}`)) !== canonical(archived))
    throw new Error('Decision dependency plan changed during inspection');
  if (
    !isRecord(request) ||
    (request.version !== 1 && request.version !== 2) ||
    request.kind !== 'clinx-investigation-delegation' ||
    request.id !== delegation ||
    request.taskId !== task ||
    !isRecord(request.input) ||
    request.input.id !== delegation ||
    !isRecord(request.native) ||
    !investigationPreviousSchema.safeParse(request.origin).success ||
    !investigationSelectionSchema.safeParse(request.investigation).success ||
    canonical(request.investigation) !== canonical(plan.investigation) ||
    typeof request.taskDigest !== 'string' ||
    !digest.test(request.taskDigest)
  )
    throw new Error('Decision dependency delegation request binding mismatch');
  const original = investigationPreviousSchema.parse(request.origin);
  if (
    request.input.operation !== original.operation ||
    request.input.expectedReportDigest !== original.reportDigest
  )
    throw new Error('Decision dependency original delegation identity mismatch');
  const requestDigest = sha256(canonical(request)),
    origin = await readInvestigationArchive(root, task, plan.origin.operation);
  const epochs = new Map<string, string>();
  if (request.version === 2) {
    let previous = investigationDecisionBasisSchema.parse(request.basis);
    if (previous.taskId !== task || previous.taskDigest !== request.taskDigest)
      throw new Error('Decision dependency initial task basis mismatch');
    epochs.set(sha256(canonical(previous)), previous.taskDigest);
    let revisions: string[] = [];
    try {
      revisions = (await readdir(await boundedPath(root, `${base}/rebinds`)))
        .filter((entry) => !/^\.clinx-write-[a-f0-9-]+\.tmp$/.test(entry))
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (
      revisions.length > 2 ||
      revisions.some((entry, index) => entry !== `${String(index + 1).padStart(3, '0')}.json`)
    )
      throw new Error('Decision dependency revision journal is incomplete');
    for (const [index, entry] of revisions.entries()) {
      const rebound = await inspectInvestigationDecisionRebind(
        root,
        previous,
        await read(`${base}/rebinds/${entry}`),
      );
      if (
        rebound.sequence !== index + 1 ||
        rebound.requestDigest !== requestDigest ||
        canonical(rebound.investigation) !== canonical(request.investigation)
      )
        throw new Error('Decision dependency revision belongs to another delegation');
      previous = rebound.basis;
      epochs.set(sha256(canonical(previous)), previous.taskDigest);
    }
    if (revisions.length) {
      // Reuse the coordinator's exact archive validator for report ancestry:
      // matching a selection is not proof that a rebind report belongs to this
      // delegation's completed analysis/native/claim chain. This inspector has
      // no live owner or usable host connection and never dispatches work.
      await investigationDelegations(root, {
        enabled: () => false,
        turns: () => {
          throw new Error('Historical decision diagnostics cannot use a native connection');
        },
      }).inspect(task, delegation);
    }
  }
  if (
    origin.reportDigest !== plan.origin.reportDigest ||
    canonical(origin.input.selection) !== canonical(plan.investigation) ||
    plan.taskId !== task ||
    plan.basisDigest !== origin.report.basisDigest ||
    plan.steps.some((step) =>
      [...step.questionIndices, ...step.requiresDecisions].some(
        (index) => index >= origin.input.questions.length,
      ),
    )
  )
    throw new Error('Decision dependency report or question binding mismatch');
  const advance = `.clinx/investigation-delegations/${task}/advances/${plan.origin.operation}-${plan.origin.reportDigest}`,
    owner = await read(`${advance}/owner.json`),
    claim = await read(`${advance}/plan.json`);
  if (
    !isRecord(owner) ||
    owner.version !== 1 ||
    owner.delegation !== delegation ||
    owner.requestDigest !== requestDigest ||
    !exactReference(owner.predecessor, plan.origin) ||
    !isRecord(claim) ||
    claim.version !== request.version ||
    claim.delegation !== delegation ||
    claim.requestDigest !== requestDigest ||
    claim.operation !== operation ||
    claim.stage !== 'plan' ||
    (request.version === 1
      ? claim.taskDigest !== request.taskDigest
      : typeof claim.taskDigest !== 'string' ||
        !digest.test(claim.taskDigest) ||
        typeof claim.basisDigest !== 'string' ||
        !digest.test(claim.basisDigest) ||
        !epochs.has(claim.basisDigest) ||
        epochs.get(claim.basisDigest) !== claim.taskDigest) ||
    !exactReference(claim.predecessor, plan.origin)
  )
    throw new Error('Decision dependency advance claim binding mismatch');
  const names = (await readdir(await boundedPath(root, `${base}/claims`)))
    .filter((entry) => !/^\.clinx-write-[a-f0-9-]+\.tmp$/.test(entry))
    .sort();
  if (
    !names.length ||
    names.length > MAX_PLANS_PER_DELEGATION ||
    names.some((entry, index) => entry !== `${String(index + 1).padStart(3, '0')}.json`)
  )
    throw new Error('Decision dependency claim journal is incomplete');
  let matches = 0;
  for (const entry of names) {
    const retained = await read(`${base}/claims/${entry}`);
    if (canonical(retained) === canonical(claim)) matches++;
  }
  if (matches !== 1) throw new Error('Decision dependency has no unique retained planner claim');
  const prepared = await read(`${base}/prepared/${operation}.json`),
    native = await readHostTurn(root, task, operation),
    input = native.request.input;
  if (
    !isRecord(prepared) ||
    canonical(prepared.claim) !== canonical(claim) ||
    canonical(prepared.input) !== canonical(input) ||
    prepared.policyDigest !== sha256(canonical(prepared.native)) ||
    native.request.taskDigest !== claim.taskDigest ||
    input.session !== request.native.session ||
    input.source !== request.native.source ||
    input.locale !== request.locale ||
    input.focus !== 'discover' ||
    input.purpose ||
    input.investigation ||
    input.previous ||
    input.investigationPrevious ||
    input.requirementInvestigation ||
    input.feedback ||
    input.scenario ||
    input.verification ||
    input.workItem ||
    native.request.cwd !== request.native.cwd ||
    canonical(native.request.socket) !== canonical(request.native.socket) ||
    archived.requestDigest !== sha256(canonical(native.request)) ||
    native.state !== 'completed' ||
    native.result?.state !== 'completed' ||
    native.continuationIssue ||
    native.outputIssue ||
    !native.result?.outputDigest ||
    archived.outputDigest !== native.result.outputDigest ||
    !native.output ||
    native.output.incomplete ||
    native.output.fileChanges.length ||
    native.output.diff?.text
  )
    throw new Error('Decision dependency prepared/native archive binding mismatch');
  const finals = native.output.messages.filter((message) => message.phase === 'final_answer');
  if (finals.length !== 1 || finals[0]!.truncated)
    throw new Error('Decision dependency planner needs one intact final answer');
  const text = finals[0]!.text.trim(),
    fenced = text.match(/^(`{3,})clinx-investigation-read-plan[\t ]*\r?\n([\s\S]*?)\r?\n\1$/),
    outputPlan = investigationReadPlanSchema.parse(JSON.parse(fenced ? fenced[2]! : text));
  if (canonical(outputPlan) !== canonical(plan))
    throw new Error('Decision dependency plan differs from its native final answer');
  await assertInvestigationArchiveUnchanged(root, task, origin);
  const after = await readHostTurn(root, task, operation);
  if (canonical(after) !== canonical(native))
    throw new Error('Decision dependency native archive changed during inspection');
  for (const [path, value] of records)
    if (canonical(await readJson(root, path)) !== canonical(value))
      throw new Error('Decision dependency records changed during inspection');
}

/**
 * Locate only branches whose persisted read plan explicitly requires one of
 * the answers just saved.  The index is deliberately conservative: malformed
 * or incomplete archives produce `unavailable`, and no branch is silently
 * treated as independent. This is a historical dependency observation, not a
 * current-context or authority check and not permission to schedule a turn.
 */
export async function investigationDecisionImpact(
  root: string,
  task: string,
  origin: { operation: string; reportDigest: string },
  choices: InvestigationChoice[],
): Promise<InvestigationDecisionImpact> {
  taskPath(task);
  const reference = investigationPreviousSchema.parse(origin);
  const answered = [
    ...new Set(choices.map((choice) => investigationChoiceSchema.parse(choice).questionIndex)),
  ].sort((a, b) => a - b);
  const result: InvestigationDecisionImpact = {
    version: 1,
    origin: reference,
    answeredQuestionIndices: answered,
    affectedQuestionIndices: [],
    branches: [],
    state: 'no-dependent-branch',
    issues: [],
  };
  let delegationNames: string[];
  try {
    delegationNames = await readdir(
      await boundedPath(root, `.clinx/investigation-delegations/${task}`),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result;
    result.state = 'unavailable';
    result.issues.push(String(error).slice(0, 2048));
    return result;
  }
  delegationNames = delegationNames.filter((name) => uuid.test(name)).sort();
  if (delegationNames.length > MAX_DELEGATIONS) {
    result.state = 'unavailable';
    result.issues.push('Investigation delegation index exceeds its bounded scan limit');
    delegationNames = delegationNames.slice(0, MAX_DELEGATIONS);
  }
  const branches = new Map<string, InvestigationDecisionBranch>();
  for (const delegation of delegationNames) {
    const base = pathFor(task, delegation);
    let plans: string[];
    try {
      plans = (await readdir(await boundedPath(root, `${base}/plans`)))
        .filter((name) => uuid.test(name.replace(/\.json$/, '')) && name.endsWith('.json'))
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      result.state = 'unavailable';
      result.issues.push(`${delegation}: ${String(error).slice(0, 1024)}`);
      continue;
    }
    if (plans.length > MAX_PLANS_PER_DELEGATION) {
      result.state = 'unavailable';
      result.issues.push(`${delegation}: plan index exceeds its bounded scan limit`);
      plans = plans.slice(0, MAX_PLANS_PER_DELEGATION);
    }
    for (const name of plans) {
      try {
        const archived = await readJson(root, `${base}/plans/${name}`);
        if (!isRecord(archived)) throw new Error('Plan archive is not an object');
        const plan = investigationReadPlanSchema.parse(archived.plan);
        if (!exactReference(plan.origin, reference)) continue;
        if (
          archived.operation !== name.slice(0, -5) ||
          typeof archived.planDigest !== 'string' ||
          !digest.test(archived.planDigest) ||
          sha256(canonical(plan)) !== archived.planDigest
        )
          throw new Error('Decision dependency plan identity or digest mismatch');
        await checkedDependencyPlan(root, task, delegation, name, archived, plan);
        const affected = plan.steps.filter((step) =>
          step.requiresDecisions.some((index) => answered.includes(index)),
        );
        if (!affected.length) continue;
        const key = `${delegation}:${plan.origin.operation}:${archived.planDigest}`;
        const branch = branches.get(key) ?? {
          delegation,
          planOperation: archived.operation,
          planDigest: archived.planDigest,
          stepIds: [],
          questionIndices: [],
        };
        for (const step of affected) {
          if (!branch.stepIds.includes(step.id)) branch.stepIds.push(step.id);
          for (const index of step.requiresDecisions)
            if (answered.includes(index) && !branch.questionIndices.includes(index))
              branch.questionIndices.push(index);
        }
        branches.set(key, branch);
      } catch (error) {
        result.state = 'unavailable';
        result.issues.push(`${delegation}/${name}: ${String(error).slice(0, 1024)}`);
      }
    }
  }
  result.branches = [...branches.values()]
    .sort(
      (a, b) =>
        a.delegation.localeCompare(b.delegation) || a.planOperation.localeCompare(b.planOperation),
    )
    .map((branch) => ({
      ...branch,
      stepIds: [...branch.stepIds].sort(),
      questionIndices: [...branch.questionIndices].sort((a, b) => a - b),
    }));
  result.affectedQuestionIndices = [
    ...new Set(result.branches.flatMap((branch) => branch.questionIndices)),
  ].sort((a, b) => a - b);
  if (result.branches.length && result.state !== 'unavailable') result.state = 'affected';
  return result;
}
