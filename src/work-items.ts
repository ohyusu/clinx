import { opendir, realpath } from 'node:fs/promises';
import {
  boundedPath,
  canonical,
  createFingerprintBudget,
  fingerprint,
  makePrivateDir,
  readBounded,
  readJson,
  sha256,
  sourceRoots,
  withLock,
  writeNew,
} from './files.js';
import { openWorkspace, taskSources } from './workspace.js';
import { contextPolicySource, resolveContextPolicy, type ContextPolicy } from './context-policy.js';
import { reviseTask, taskBinding, taskPath } from './task.js';
import {
  parseTask,
  validateTask,
  reviewWorkItemsInputSchema,
  reviewWorkItemsSaveSchema,
  workItemSchema,
  workItemSelectionSchema,
  workItemProgressInputSchema,
  workItemProgressRecordSchema,
  type WorkItem,
  type WorkItemProgressBasis,
  type WorkItemProgressInput,
  type WorkItemProgressRecord,
  type WorkItemProgressNote,
  type WorkItemReadiness,
  type SelectedWorkItemContext,
  type WorkItemProposalAdoption,
} from './schema.js';

const MAX_RECORDS = 128;
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_ITEM_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_RECORDS = 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
type Entry = { record: WorkItemProgressRecord; sha256: string };
type ReadBudget = { records: number; bytes: number };
type History = {
  records: Entry[];
  latest: Entry | null;
  issues: string[];
  truncated: boolean;
  bytes: number;
};
export interface WorkItemReview {
  taskId: string;
  workItem: string;
  item: WorkItem;
  selection: SelectedWorkItemContext['selection'];
  basis: WorkItemProgressBasis;
  basisDigest: string;
  head: { id: string; digest: string } | null;
  latestSequence: number;
  latest: Entry | null;
  history: Omit<History, 'latest' | 'bytes'>;
  current: {
    applicability: 'current' | 'stale' | 'unknown';
    reasons: string[];
    changes: {
      kind:
        | 'shared-task'
        | 'configuration'
        | 'declaration'
        | 'source'
        | 'dependency'
        | 'legacy-binding'
        | 'unavailable';
      id?: string;
    }[];
  };
  readiness: WorkItemReadiness;
}
const message = (error: unknown) => String(error).slice(0, 2048);
const head = (entry: Entry | null) =>
  entry ? { id: entry.record.id, digest: entry.sha256 } : null;

function scoped(basis: WorkItemProgressBasis) {
  return 'bindingVersion' in basis && basis.bindingVersion === 2;
}

const legacyChangedReason =
  'Task definition, own source inputs, or dependency progress changed since this local declaration';
function dependencyBinding(dependency: WorkItemProgressBasis['dependencies'][number]) {
  const { issues: _displayOnly, ...binding } = dependency;
  return binding;
}

/** The digest recorded by versions that still bound the requirement's own text.
 *
 * Reading must accept it so existing progress does not become unreadable when
 * that participation was removed; new records are written with the narrower
 * digest above. */
function legacyBasisDigest(basis: WorkItemProgressBasis) {
  if (!scoped(basis)) return sha256(canonical(basis));
  const { taskDigest: _task, contractDigest: _contract, dependencies, ...binding } = basis;
  return sha256(canonical({ ...binding, dependencies: dependencies.map(dependencyBinding) }));
}

/** Progress-only comparison. Execution and verification retain taskBinding. */
export function workItemProgressBasisDigest(basis: WorkItemProgressBasis) {
  if (!scoped(basis)) return sha256(canonical(basis));
  const {
    taskDigest: _taskAudit,
    contractDigest: _contractAudit,
    dependencies,
    ...binding
  } = basis;
  return sha256(canonical({ ...binding, dependencies: dependencies.map(dependencyBinding) }));
}

function comparisonBasis(
  current: WorkItemProgressBasis,
  recorded: WorkItemProgressBasis,
  legacyDependencyIssues: Map<string, string[]>,
): WorkItemProgressBasis {
  if (scoped(recorded) || !('bindingVersion' in current)) return current;
  const { bindingVersion: _version, sharedTaskDigest: _shared, ...legacy } = current;
  // Version 1 bound its generated diagnostic prose as well as facts. Recreate
  // that old diagnostic projection; never substitute archived heads or statuses.
  return {
    ...legacy,
    dependencies: legacy.dependencies.map((dependency) => ({
      ...dependency,
      issues: legacyDependencyIssues.get(dependency.id) ?? dependency.issues,
    })),
  };
}

function changesSince(
  previous: WorkItemProgressBasis,
  next: WorkItemProgressBasis,
): WorkItemReview['current']['changes'] {
  const changes: WorkItemReview['current']['changes'] = [];
  if (previous.configDigest !== next.configDigest) changes.push({ kind: 'configuration' });
  if (previous.declarationDigest !== next.declarationDigest) changes.push({ kind: 'declaration' });
  // The requirement's narrative (title, outcome, scope, acceptance, scenarios) is
  // neutralised before `sharedTaskDigest` is computed, so adding a criterion or
  // sharpening a scenario does not appear here at all. What still does is
  // anything structural: referenced context bytes, checks, authority, non-goals
  // and the declared source scope.
  if ('sharedTaskDigest' in previous && 'sharedTaskDigest' in next) {
    if (previous.sharedTaskDigest !== next.sharedTaskDigest) changes.push({ kind: 'shared-task' });
  } else if (
    previous.taskDigest !== next.taskDigest ||
    previous.contractDigest !== next.contractDigest
  ) {
    changes.push({ kind: 'legacy-binding' });
  }
  for (const id of [
    ...new Set([...previous.sources, ...next.sources].map((source) => source.id)),
  ].sort())
    if (
      canonical(previous.sources.find((source) => source.id === id) ?? null) !==
      canonical(next.sources.find((source) => source.id === id) ?? null)
    )
      changes.push({ kind: 'source', id });
  for (const id of [
    ...new Set([...previous.dependencies, ...next.dependencies].map((dependency) => dependency.id)),
  ].sort())
    if (
      canonical(
        previous.dependencies
          .filter((dependency) => dependency.id === id)
          .map((dependency) => (scoped(previous) ? dependencyBinding(dependency) : dependency)),
      ) !==
      canonical(
        next.dependencies
          .filter((dependency) => dependency.id === id)
          .map((dependency) => (scoped(previous) ? dependencyBinding(dependency) : dependency)),
      )
    )
      changes.push({ kind: 'dependency', id });
  return changes;
}

function changeReason(change: WorkItemReview['current']['changes'][number]) {
  switch (change.kind) {
    case 'shared-task':
      return 'Shared requirement content or referenced files changed since this local declaration';
    case 'configuration':
      return 'Workspace configuration changed since this local declaration';
    case 'declaration':
      return 'This work item’s declared output, scope or dependencies changed';
    case 'source':
      return `${change.id}: declared source inputs changed since this local declaration`;
    case 'dependency':
      return `${change.id}: dependency declaration, progress or applicability changed; inspect its local handoff`;
    case 'legacy-binding':
      return 'This historical progress uses the complete task binding; its original task or contract changed and cannot be treated as scoped progress';
    case 'unavailable':
      return 'Current progress history or scoped inputs could not be completely checked';
  }
}

async function current(root: string, taskId: string) {
  const workspace = await openWorkspace(root);
  const original = await readJson(
    await boundedPath(workspace.root, `${taskPath(taskId)}/contract.json`),
  );
  const task = parseTask(original);
  if (task.id !== taskId) throw new Error('Task ID does not match its directory');
  return {
    workspace,
    task,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
  };
}

function store(taskId: string, item: string) {
  taskPath(taskId);
  workItemSchema.shape.id.parse(item);
  return `.clinx/work-item-progress/${taskId}/${item}`;
}

function validateProgress(input: WorkItemProgressInput, basis: WorkItemProgressBasis) {
  if (input.state === 'blocked' && !input.blockers.length)
    throw new Error('Blocked work item progress requires a concrete blocker');
  if (input.state !== 'handoff') return;
  if (
    input.blockers.length ||
    basis.issues.length ||
    !basis.taskDigest ||
    ('sharedTaskDigest' in basis && !basis.sharedTaskDigest) ||
    basis.sources.some((source) => !source.digest || source.issue) ||
    basis.dependencies.some(
      (dependency) =>
        !dependency.ready ||
        dependency.state !== 'handoff' ||
        dependency.applicability !== 'current' ||
        !dependency.head,
    )
  )
    throw new Error(
      'Local handoff requires readable current inputs, current dependency handoffs, and no blockers',
    );
}

async function readHistory(
  root: string,
  taskId: string,
  item: string,
  budget: ReadBudget,
): Promise<History> {
  const location = store(taskId, item),
    issues: string[] = [],
    names: string[] = [];
  let truncated = false,
    bytesRead = 0;
  try {
    const directory = await opendir(await boundedPath(root, location));
    for await (const entry of directory) {
      if (names.length >= MAX_RECORDS || budget.records >= MAX_TOTAL_RECORDS) {
        truncated = true;
        issues.push('Work item progress history exceeds its record budget');
        break;
      }
      names.push(entry.name);
      budget.records++;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issues.push(message(error));
  }
  const records: Entry[] = [];
  for (const name of names.sort()) {
    try {
      const match = /^(\d{6})-([a-f0-9-]{36})\.json$/.exec(name);
      if (!match)
        throw new Error(
          'Unexpected work item progress file; inspect interrupted or external writes',
        );
      const remaining = Math.min(
        MAX_RECORD_BYTES,
        MAX_ITEM_BYTES - bytesRead,
        MAX_TOTAL_BYTES - budget.bytes,
      );
      if (remaining <= 0) {
        truncated = true;
        throw new Error('Work item progress history exceeds its byte budget');
      }
      const bytes = await readBounded(await boundedPath(root, `${location}/${name}`), remaining);
      bytesRead += bytes.length;
      budget.bytes += bytes.length;
      let raw: unknown;
      try {
        raw = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new Error('Invalid work item progress JSON');
      }
      const record = workItemProgressRecordSchema.parse(raw),
        previous = records.at(-1) ?? null;
      if (
        record.taskId !== taskId ||
        record.workItem !== item ||
        record.id !== match[2] ||
        record.sequence !== Number(match[1]) ||
        record.sequence !== records.length + 1 ||
        record.id !== record.input.id ||
        record.basis.taskId !== taskId ||
        record.basis.item.id !== item ||
        record.basis.declarationDigest !== sha256(canonical(record.basis.item)) ||
        // Records written before the requirement text stopped participating in
        // the comparison carry the older digest. They stay readable; only an
        // otherwise invalid record is rejected.
        ![workItemProgressBasisDigest(record.basis), legacyBasisDigest(record.basis)].includes(
          record.input.expectedBasisDigest,
        ) ||
        record.previousDigest !== (previous?.sha256 ?? null) ||
        canonical(record.input.expectedHead) !== canonical(head(previous)) ||
        records.some((entry) => entry.record.id === record.id)
      )
        throw new Error('Work item progress identity, sequence or binding mismatch');
      if (
        canonical(record.basis.sources.map((source) => source.id)) !==
          canonical([...record.basis.item.sources].sort()) ||
        canonical(record.basis.dependencies.map((dependency) => dependency.id)) !==
          canonical([...record.basis.item.dependsOn].sort())
      )
        throw new Error('Work item progress basis does not cover its declared scope');
      validateProgress(record.input, record.basis);
      records.push({ record, sha256: sha256(bytes) });
    } catch (error) {
      issues.push(`${name}: ${message(error)}`);
    }
  }
  return {
    records,
    latest: issues.length || truncated ? null : (records.at(-1) ?? null),
    issues,
    truncated,
    bytes: bytesRead,
  };
}

// One capture shares source fingerprints and the total history budget across the
// graph. Selecting an item reads only that item and its dependency ancestors.
async function capture(root: string, taskId: string, selected?: string) {
  const state = await current(root, taskId),
    declarations = state.task.workItems ?? [];
  if (selected && !declarations.some((item) => item.id === selected))
    throw new Error('Selected work item is not declared by the current task');
  const ordered: WorkItem[] = [],
    visited = new Set<string>();
  const visit = (item: WorkItem) => {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    for (const id of [...item.dependsOn].sort())
      visit(declarations.find((dependency) => dependency.id === id)!);
    ordered.push(item);
  };
  for (const item of declarations.filter((item) => !selected || item.id === selected)) visit(item);
  let taskDigest: string | null = null,
    sharedTaskDigest: string | null = null;
  const commonIssues: string[] = [];
  try {
    validateTask(state.task, state.workspace.config);
    taskDigest = await taskBinding(state.workspace, state.task);
    // Work-item declarations are a division of work, not shared requirement
    // semantics. Keep full taskBinding above for audit and all existing callers.
    //
    const {
      workItems: _divisionOfWork,
      workItemAdoption: _savedProvenance,
      // A new explicit execution receipt does not change what a checked handoff
      // delivered. Actual mode, authority and requirement constraints stay bound.
      deliveryAuthorization: _executionReceipt,
      completionPlanSave: _completionPlanReceipt,
      ...sharedTask
    } = state.task;
    // Progress must survive the requirement's *narrative* evolving: teams
    // sharpen an outcome, add an acceptance criterion or refine a scenario while
    // delivery is already under way, and invalidating every recorded handoff at
    // that moment defeats the point of recording progress. Those narrative
    // fields are neutralised here; structural constraints that change what done
    // means — source scope, checks, authority, non-goals — still participate.
    const narrativeNeutral = {
      ...sharedTask,
      title: '',
      outcome: '',
      scope: [] as string[],
    } as typeof sharedTask;
    sharedTaskDigest = await taskBinding(state.workspace, {
      ...narrativeNeutral,
      // reviseTask makes an omitted all-project scope explicit. That normalizes
      // the same scope and must not turn an independent item edit into new work.
      sources: taskSources(state.workspace, state.task).map((source) => source.id),
    });
  } catch (error) {
    commonIssues.push(`Task inputs unavailable: ${message(error)}`);
  }
  const fingerprintBudget = createFingerprintBudget();
  let contextPolicy: ContextPolicy | undefined;
  let contextPolicyIssue: string | undefined;
  try {
    contextPolicy = await resolveContextPolicy(state.workspace, state.task);
  } catch (error) {
    contextPolicyIssue = message(error);
    commonIssues.push(`Context policy unavailable: ${contextPolicyIssue}`);
  }
  const sourceFacts = new Map<string, WorkItemProgressBasis['sources'][number]>();
  const roots = new Map<string, string>();
  const sourceIds = [...new Set(ordered.flatMap((item) => item.sources))].sort();
  for (const id of sourceIds) {
    try {
      const source = state.workspace.config.sources.find((entry) => entry.id === id);
      if (!source) throw new Error(`Unknown source: ${id}`);
      const locations = await sourceRoots(state.workspace.root, {
        ...state.workspace.config,
        sources: [source],
      });
      roots.set(id, locations.get(id)!);
    } catch (error) {
      sourceFacts.set(id, { id, digest: null, issue: message(error) });
    }
  }
  for (const id of sourceIds) {
    if (sourceFacts.has(id)) continue;
    try {
      if (!contextPolicy) throw new Error(contextPolicyIssue || 'Context policy unavailable');
      const location = roots.get(id)!;
      if ([...roots].some(([other, root]) => other !== id && root === location))
        throw new Error('Selected work item sources alias the same directory');
      const source = state.workspace.config.sources.find((entry) => entry.id === id)!;
      const observed = await fingerprint(
        location,
        contextPolicySource(contextPolicy, location, source),
        fingerprintBudget,
      );
      sourceFacts.set(id, { id, digest: observed.digest, issue: null });
    } catch (error) {
      sourceFacts.set(id, { id, digest: null, issue: message(error) });
    }
  }
  const historyBudget = { records: 0, bytes: 0 },
    histories = new Map<string, History>();
  for (const item of ordered)
    histories.set(item.id, await readHistory(state.workspace.root, taskId, item.id, historyBudget));
  const reviews = new Map<string, WorkItemReview>();
  // Compatibility diagnostics are kept out of actionable API state. All
  // dependency availability continues to use the current review and readiness.
  const legacyDependencyIssues = new Map<string, string[]>();
  for (const item of ordered) {
    const history = histories.get(item.id)!;
    const dependencies = [...item.dependsOn].sort().map((id) => {
      const dependency = reviews.get(id)!;
      const ready =
        dependency.current.applicability === 'current' &&
        dependency.readiness.state === 'available' &&
        dependency.latest?.record.input.state === 'handoff' &&
        !dependency.latest.record.input.blockers.length;
      return {
        id,
        declarationDigest: dependency.selection.declarationDigest,
        head: dependency.head,
        state: dependency.latest?.record.input.state ?? null,
        applicability: dependency.current.applicability,
        ready,
        issues: [...dependency.current.reasons, ...dependency.readiness.reasons],
      };
    });
    const sources = [...item.sources].sort().map((id) => sourceFacts.get(id)!);
    const issues = [
      ...commonIssues,
      ...sources.filter((source) => source.issue).map((source) => `${source.id}: ${source.issue}`),
    ];
    const basis: WorkItemProgressBasis = {
      bindingVersion: 2,
      sharedTaskDigest,
      taskId,
      item,
      declarationDigest: sha256(canonical(item)),
      configDigest: state.configDigest,
      contractDigest: state.contractDigest,
      taskDigest,
      sources,
      dependencies,
      issues,
    };
    const basisDigest = workItemProgressBasisDigest(basis);
    const unknown = [
      ...history.issues,
      ...(history.truncated ? ['Work item progress history is truncated'] : []),
      ...issues,
    ];
    const current: WorkItemReview['current'] = {
      applicability: unknown.length ? 'unknown' : 'current',
      reasons: [...unknown],
      changes: unknown.length ? [{ kind: 'unavailable' }] : [],
    };
    const historicalComparison = history.latest
      ? comparisonBasis(basis, history.latest.record.basis, legacyDependencyIssues)
      : basis;
    if (
      !unknown.length &&
      history.latest &&
      history.latest.record.input.expectedBasisDigest !==
        workItemProgressBasisDigest(historicalComparison)
    ) {
      current.applicability = 'stale';
      current.changes = changesSince(history.latest.record.basis, historicalComparison);
      if (!current.changes.length) current.changes.push({ kind: 'unavailable' });
      current.reasons.push(...current.changes.map(changeReason));
    }
    const blockedDependencies = dependencies
      .filter((dependency) => !dependency.ready)
      .map((dependency) => dependency.id);
    const dependencyUnknown = dependencies.some(
      (dependency) => dependency.applicability === 'unknown',
    );
    const readiness: WorkItemReadiness = {
      state:
        unknown.length || dependencyUnknown
          ? 'unknown'
          : blockedDependencies.length
            ? 'waiting'
            : 'available',
      reasons: [
        ...unknown,
        ...blockedDependencies.map(
          (id) => `${id}: requires an explicit current local handoff without blockers`,
        ),
      ],
      blockedDependencies,
    };
    legacyDependencyIssues.set(item.id, [
      ...(current.applicability === 'stale' ? [legacyChangedReason] : current.reasons),
      ...readiness.reasons,
    ]);
    reviews.set(item.id, {
      taskId,
      workItem: item.id,
      item,
      selection: { id: item.id, declarationDigest: basis.declarationDigest },
      basis,
      basisDigest,
      head: head(history.latest),
      latestSequence: history.latest?.record.sequence ?? 0,
      latest: history.latest,
      history: { records: history.records, issues: history.issues, truncated: history.truncated },
      current,
      readiness,
    });
  }
  return { state, reviews, histories };
}

function captureIdentity(value: Awaited<ReturnType<typeof capture>>) {
  return canonical({
    config: value.state.configDigest,
    contract: value.state.contractDigest,
    reviews: [...value.reviews].map(([id, review]) => ({
      id,
      basisDigest: review.basisDigest,
      history: review.history,
    })),
  });
}
async function stableCapture(root: string, taskId: string, item: string) {
  const before = await capture(root, taskId, item),
    after = await capture(root, taskId, item);
  if (captureIdentity(before) !== captureIdentity(after))
    throw new Error(
      'Work item inputs or progress changed during inspection; reload before continuing',
    );
  return after;
}

export async function reviewWorkItems(root: string, taskId: string) {
  const { state, reviews } = await capture(root, taskId);
  return {
    task: state.task,
    configDigest: state.configDigest,
    contractDigest: state.contractDigest,
    sources: taskSources(state.workspace, state.task).map(({ id }) => ({ id })),
    items: (state.task.workItems ?? []).map((item) => reviews.get(item.id)!),
    issues: [...new Set([...reviews.values()].flatMap((review) => review.history.issues))],
    executed: false,
  };
}

async function prepareDefinitions(root: string, taskId: string, value: unknown) {
  const input = reviewWorkItemsInputSchema.parse(value),
    state = await current(root, taskId);
  if (input.expectedConfigDigest !== state.configDigest)
    throw new Error('Workspace configuration changed since inspection; reload before saving');
  if (input.expectedContractDigest !== state.contractDigest)
    throw new Error('Task agreement changed since inspection; reload before saving');
  const { workItems: previous = [], ...retained } = state.task;
  const next = validateTask(
    { ...retained, ...(input.workItems.length ? { workItems: input.workItems } : {}) },
    state.workspace.config,
  );
  const changes = {
    added: input.workItems
      .filter((item) => !previous.some((old) => old.id === item.id))
      .map((item) => item.id),
    removed: previous
      .filter((item) => !input.workItems.some((next) => next.id === item.id))
      .map((item) => item.id),
    changed: input.workItems
      .filter((item) =>
        previous.some((old) => old.id === item.id && canonical(old) !== canonical(item)),
      )
      .map((item) => item.id),
    orderChanged:
      canonical(previous.map((item) => item.id)) !==
      canonical(input.workItems.map((item) => item.id)),
  };
  return {
    state,
    input,
    next,
    preview: {
      workItems: input.workItems,
      changes,
      digest: sha256(canonical(input)),
      executed: false,
    },
  };
}
export async function previewWorkItems(root: string, taskId: string, value: unknown) {
  return (await prepareDefinitions(root, taskId, value)).preview;
}
export async function saveWorkItems(
  root: string,
  taskId: string,
  value: unknown,
  guardOrOptions?:
    | (() => void | Promise<void>)
    | { preCommitGuard?: () => void | Promise<void>; adoption?: WorkItemProposalAdoption },
) {
  const { expectedPreviewDigest, ...draft } = reviewWorkItemsSaveSchema.parse(value);
  const { state, input, next, preview } = await prepareDefinitions(root, taskId, draft);
  if (expectedPreviewDigest !== preview.digest)
    throw new Error('Work item draft changed since preview; inspect again before saving');
  // reviseTask has CAS and preserves revisions, but no submission UUID journal.
  // A lost response must be resolved by inspecting the current declaration.
  const options =
    typeof guardOrOptions === 'function' ? { preCommitGuard: guardOrOptions } : guardOrOptions;
  return reviseTask(state.workspace, taskId, next, input.reason, {
    expectedConfigDigest: input.expectedConfigDigest,
    expectedContractDigest: input.expectedContractDigest,
    ...options,
  });
}
export async function reviewWorkItemProgress(root: string, taskId: string, item: string) {
  workItemSchema.shape.id.parse(item);
  return (await stableCapture(root, taskId, item)).reviews.get(item)!;
}
export async function saveWorkItemProgress(
  root: string,
  taskId: string,
  item: string,
  value: unknown,
) {
  const input = workItemProgressInputSchema.parse(value);
  root = await realpath(root);
  return withLock(root, async () => {
    const history = await readHistory(root, taskId, item, { records: 0, bytes: 0 });
    if (history.issues.length || history.truncated)
      throw new Error(`Work item progress history is incomplete: ${history.issues.join('; ')}`);
    // Recover the original UUID before checking mutable declarations or inputs.
    const prior = history.records.find((entry) => entry.record.id === input.id);
    if (prior) {
      if (canonical(prior.record.input) !== canonical(input))
        throw new Error('Operation ID already exists with a different work item progress input');
      return { taskId, workItem: item, id: input.id, ...prior, alreadyRecorded: true };
    }
    if (history.records.length >= MAX_RECORDS)
      throw new Error('Work item progress history reached its record limit');
    const captured = await stableCapture(root, taskId, item),
      review = captured.reviews.get(item)!;
    if (review.history.issues.length || review.history.truncated)
      throw new Error('Work item progress history is incomplete');
    if (canonical(review.head) !== canonical(input.expectedHead))
      throw new Error('Work item progress changed since inspection; reload before saving');
    if (review.basisDigest !== input.expectedBasisDigest)
      throw new Error('Work item inputs changed since inspection; reload before saving');
    if (input.state === 'handoff' && review.readiness.state !== 'available')
      throw new Error('Local handoff requires readable current dependency handoffs and inputs');
    validateProgress(input, review.basis);
    const record = workItemProgressRecordSchema.parse({
      version: 1,
      id: input.id,
      taskId,
      workItem: item,
      sequence: review.latestSequence + 1,
      createdAt: new Date(
        Math.max(Date.now(), Date.parse(review.latest?.record.createdAt ?? '') || 0),
      ).toISOString(),
      trust: 'local-progress-not-attested',
      previousDigest: review.head?.digest ?? null,
      input,
      basis: review.basis,
    });
    const bytes = Buffer.from(JSON.stringify(record, null, 2) + '\n');
    const currentHistory = captured.histories.get(item)!;
    if (bytes.length > MAX_RECORD_BYTES || currentHistory.bytes + bytes.length > MAX_ITEM_BYTES)
      throw new Error('Work item progress exceeds its record or history byte budget');
    const location = store(taskId, item);
    await makePrivateDir(root, location);
    await writeNew(
      await boundedPath(
        root,
        `${location}/${String(record.sequence).padStart(6, '0')}-${record.id}.json`,
        true,
      ),
      bytes,
    );
    return {
      taskId,
      workItem: item,
      id: input.id,
      record,
      sha256: sha256(bytes),
      alreadyRecorded: false,
    };
  });
}
export async function inspectWorkItemProgress(
  root: string,
  taskId: string,
  item: string,
  id: string,
) {
  workItemProgressInputSchema.shape.id.parse(id);
  root = await realpath(root);
  const history = await readHistory(root, taskId, item, { records: 0, bytes: 0 });
  if (history.issues.length || history.truncated)
    throw new Error(`Work item progress history is incomplete: ${history.issues.join('; ')}`);
  return history.records.find((entry) => entry.record.id === id) ?? null;
}
export async function selectedWorkItemContext(
  root: string,
  taskId: string,
  value: unknown,
): Promise<SelectedWorkItemContext> {
  const selection = workItemSelectionSchema.parse(value),
    capture = await stableCapture(root, taskId, selection.id);
  const review = capture.reviews.get(selection.id)!;
  if (review.selection.declarationDigest !== selection.declarationDigest)
    throw new Error('Selected work item declaration changed; inspect the current work items');
  const recordPath = (entry: Entry | null) =>
    entry
      ? `${store(taskId, entry.record.workItem)}/${String(entry.record.sequence).padStart(6, '0')}-${entry.record.id}.json`
      : null;
  const note = (entry: Entry | null): WorkItemProgressNote | null => {
    if (!entry) return null;
    const { actor, summary, next, blockers, responsibility } = entry.record.input;
    return { actor, summary, next, blockers, ...(responsibility ? { responsibility } : {}) };
  };
  // Keep actionable dependency text in the handoff, with an explicit locator
  // for any excerpt that cannot fit the shared text budget. These are local
  // declarations, not proof of delivered output or authenticated authorship.
  let remainingTextBytes = 64 * 1024;
  const excerpt = (value: string) => {
    let kept = value;
    if (Buffer.byteLength(kept) > remainingTextBytes) {
      kept = Buffer.from(kept).subarray(0, remainingTextBytes).toString('utf8');
      while (Buffer.byteLength(kept) > remainingTextBytes) kept = kept.slice(0, -1);
    }
    remainingTextBytes -= Buffer.byteLength(kept);
    return kept;
  };
  const dependencyHandoffs = [...review.item.dependsOn].sort().map((id) => {
    const dependency = capture.reviews.get(id)!,
      full = note(dependency.latest);
    const summarized: WorkItemProgressNote | null = full
      ? {
          actor: excerpt(full.actor),
          summary: excerpt(full.summary),
          next: excerpt(full.next),
          blockers: full.blockers.map(excerpt).filter(Boolean),
          ...(full.responsibility
            ? {
                responsibility: Object.fromEntries(
                  Object.entries(full.responsibility).map(([key, value]) => [key, excerpt(value!)]),
                ),
              }
            : {}),
        }
      : null;
    return {
      item: { id, title: dependency.item.title },
      head: dependency.head,
      state: dependency.latest?.record.input.state ?? null,
      applicability: dependency.current.applicability,
      note: summarized,
      recordPath: recordPath(dependency.latest),
      contentTruncated: canonical(full) !== canonical(summarized),
    };
  });
  return {
    selection,
    item: review.item,
    sourceIds: [...review.item.sources],
    contextSourceIds: [
      ...new Set([...capture.reviews.values()].flatMap((entry) => entry.item.sources)),
    ].sort(),
    basis: review.basis,
    basisDigest: review.basisDigest,
    progress: {
      head: review.head,
      state: review.latest?.record.input.state ?? null,
      applicability: review.current.applicability,
      note: note(review.latest),
      recordPath: recordPath(review.latest),
    },
    dependencyHandoffs,
    readiness: review.readiness,
  };
}
