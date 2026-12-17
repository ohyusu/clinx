import { createHmac } from 'node:crypto';
import { basename, extname } from 'node:path';
import { readdir, realpath, stat } from 'node:fs/promises';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, withLock } from './files.js';
import { candidateHistory, candidateStore, readCandidate } from './experience-candidates.js';
import {
  listCandidateObservations,
  readCandidateObservation,
  type CandidateObservationView,
} from './candidate-observations.js';
import { experienceCandidateReferenceSchema } from './schema.js';
import { workItemSelectionSchema } from './schema.js';
import { workItemActionContext } from './task-handoff.js';
import { feedbackIndex } from './feedback-store.js';
import { hostSessionScopes } from './host-sessions.js';
import { hostWorkIndex, withHostActivity } from './host-work.js';
import { readProductCatalog, type ProductProject } from './product-catalog.js';
import { reviewAgreement, saveReviewAgreement } from './review-agreement.js';
import { inspectHostTurn } from './review-host-turns.js';
import { inspectTeamFeedbackAdoption } from './team-feedback.js';
import {
  inspectFeedbackContinuation,
  localFeedbackContinuationInputSchema,
} from './feedback-continuation.js';
import type { ReviewOptions, ReviewOwner } from './review-owner.js';
import { reviewTaskIntakeInputSchema, taskQueueStateSchema, type TaskSummary } from './schema.js';
import { listTasks, searchTasks, taskPath, taskSummary, taskSummaryPages } from './task.js';

const localId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const uuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const issue = (error: unknown) =>
  error instanceof Error ? error.message.slice(0, 2048) : 'Saved data could not be read';

export class ProductWorkspaceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly notRecorded = false,
  ) {
    super(message);
    this.name = 'ProductWorkspaceError';
  }
}

export interface ProductWorkspaceServices {
  options: ReviewOptions;
  owner?: ReviewOwner;
  /** Session-scoped secret for sandboxed result preview URLs. Absent means the
   * product will not offer a running preview at all. */
  previewSecret?: string;
}

function projectFor(task: string, projects: ProductProject[]) {
  const matches = projects.filter((project) => project.workIds.includes(task));
  if (matches.length > 1)
    throw new ProductWorkspaceError(
      'Work is assigned to more than one project; repair the catalog',
      409,
    );
  const project = matches[0];
  return project ? { id: project.id, name: project.name, revision: project.revision } : null;
}

/** Prefer a recorded revision time over filesystem mtime.
 *
 * A checkout, `cp`, or any unrelated touch changes mtime, so a list ordered by it
 * silently claims work was updated when nothing about the requirement changed.
 * Revision filenames begin with the recorded UTC timestamp. */
async function contractUpdatedAt(root: string, task: TaskSummary): Promise<string | null> {
  if (task.title === null) return null;
  const directory = `${taskPath(task.id)}/revisions`;
  try {
    const names = await readdir(await boundedPath(root, directory, true));
    const stamps = names
      .filter((name) => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-.*\.json$/.test(name))
      .map((name) =>
        name
          .slice(0, 24)
          .replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1T$2:$3:$4.$5Z'),
      )
      .filter((value) => Number.isFinite(Date.parse(value)))
      .sort();
    if (stamps.length) return new Date(stamps.at(-1)!).toISOString();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Fall through to the file timestamp; a partial revision index must not
      // hide a requirement from navigation.
    }
  }
  try {
    const metadata = await stat(await boundedPath(root, `${taskPath(task.id)}/contract.json`));
    return metadata.isFile() ? metadata.mtime.toISOString() : null;
  } catch {
    // Navigation remains readable if the already inspected contract disappears.
    // An unavailable timestamp must not become the current time.
    return null;
  }
}

async function workItem(root: string, task: TaskSummary, projects: ProductProject[]) {
  return {
    id: task.id,
    title: task.title ?? task.id,
    state: task.issues.length ? ('attention' as const) : (task.checkpoint?.state ?? 'unknown'),
    mode: task.mode,
    summary: task.checkpoint?.summary ?? '',
    next: task.checkpoint?.next ?? '',
    updatedAt: task.checkpoint?.createdAt ?? (await contractUpdatedAt(root, task)),
    owner: task.checkpoint?.responsibility?.owner ?? null,
    project: projectFor(task.id, projects),
    href: '/app/work/' + encodeURIComponent(task.id),
    issues: task.issues,
    checkpoint: task.checkpoint,
    ...(task.recovery ? { recovery: task.recovery } : {}),
  };
}

const workQuerySchema = z.strictObject({
  q: z
    .string()
    .max(200)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
    .optional(),
  state: taskQueueStateSchema.optional(),
  project: z.union([uuid, z.literal('unassigned')]).optional(),
  after: z.string().max(1024).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

/** Navigation only. Never fingerprints repositories, polls the native host, or
 * interprets a checkpoint as a running turn or an accepted delivery. */
export async function readProductWorkList(root: string, value: unknown = {}) {
  const query = workQuerySchema.parse(value);
  const catalog = await readProductCatalog(root);
  if (
    query.project &&
    query.project !== 'unassigned' &&
    !catalog.projects.some((project) => project.id === query.project)
  )
    throw new ProductWorkspaceError('Project was not found', 404);
  if (query.project && query.project !== 'unassigned') {
    const project = catalog.projects.find((entry) => entry.id === query.project)!;
    const key = sha256(
      canonical({
        project: project.id,
        revision: project.revision,
        q: query.q ?? '',
        state: query.state ?? null,
      }),
    ).slice(0, 16);
    const prefix = 'project:' + key + ':';
    if (query.after && !query.after.startsWith(prefix))
      throw new ProductWorkspaceError('Project or filters changed; reload the first page', 409);
    const after = query.after?.slice(prefix.length);
    if (after) localId.parse(after);
    const ids = [...project.workIds].sort();
    const remaining = ids.filter((id) => !after || id > after);
    const terms = (query.q ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const items: Awaited<ReturnType<typeof workItem>>[] = [];
    let scanned = 0;
    let consumed: string | null = null;
    for (const id of remaining.slice(0, 200)) {
      const row = await workItem(root, await taskSummary(root, id), catalog.projects);
      scanned++;
      consumed = id;
      const searchable = [
        row.id,
        row.title,
        row.mode,
        row.summary,
        row.next,
        row.owner,
        ...(row.checkpoint?.blockers ?? []),
      ]
        .filter(Boolean)
        .join('\n')
        .normalize('NFKC')
        .toLowerCase();
      if (
        (!query.state || row.state === query.state) &&
        terms.every((term) => searchable.includes(term))
      )
        items.push(row);
      if (items.length >= query.limit) break;
    }
    const more = scanned < remaining.length;
    return {
      version: 1 as const,
      items,
      nextAfter: more && consumed ? prefix + consumed : null,
      issues: [],
      partial: more || items.some((row) => row.issues.length > 0),
      scanned,
      project: project.id,
      ...(query.q ? { query: query.q } : {}),
    };
  }
  const options = {
    ...(query.after ? { after: query.after } : {}),
    limit: query.limit,
    ...(query.state ? { state: query.state } : {}),
  };
  const page =
    query.q?.trim() || query.state
      ? await searchTasks(root, query.q?.trim() ?? '', options)
      : await listTasks(root, options);
  const rows = await Promise.all(page.tasks.map((task) => workItem(root, task, catalog.projects)));
  const items = query.project
    ? rows.filter((row) =>
        query.project === 'unassigned' ? row.project === null : row.project?.id === query.project,
      )
    : rows;
  const issues = page.issues ?? [];
  return {
    version: 1 as const,
    items,
    nextAfter: page.nextAfter,
    issues,
    partial:
      page.nextAfter !== null || issues.length > 0 || rows.some((row) => row.issues.length > 0),
    scanned: page.tasks.length,
    ...(query.project ? { project: query.project } : {}),
    ...(query.q ? { query: query.q } : {}),
  };
}

type HomeDelivery = {
  driver: 'native-goal';
  taskId: string;
  id: string;
  requestDigest: string;
  state: string;
  recordedState: string;
  nativeState: string | null;
  advancing: boolean;
  observationConnected: boolean;
  pendingRequests: number;
  nativeWaiting: { requiresNativeClient: boolean } | null;
  observedAt: string | null;
  notStarted: boolean;
  incomplete: boolean;
  source: 'saved-observation';
};

/** Reuse the exact delivery projection. summary/inspect reads retained records
 * and the existing observer; it never calls observe or starts native work.
 * The homepage receives no turn contents, replies, selected artifacts or authority. */
async function homeDelivery(
  task: string,
  services: ProductWorkspaceServices,
): Promise<HomeDelivery | null> {
  if (!services.owner) return null;
  const value = await services.owner.deliveries.summary(task);
  if (!value || !('driver' in value) || value.driver !== 'native-goal') return null;
  if (
    value.kind !== 'delivery-delegation' ||
    value.version !== 2 ||
    value.taskId !== task ||
    !uuid.safeParse(value.id).success ||
    !digest.safeParse(value.requestDigest).success
  )
    throw new Error('The saved delivery identity cannot be checked');
  const native = value.nativeGoal;
  const observedAt =
    native?.observedAt && Number.isFinite(Date.parse(native.observedAt)) ? native.observedAt : null;
  const connected = value.observationConnected === true && native?.connected === true;
  const completeObservation =
    !!observedAt &&
    native?.historyComplete === true &&
    !native.historyIssue &&
    !native.historyPending &&
    !native.nativeIssue;
  const notStarted = Boolean(
    value.nativeState === null &&
    !native?.goalDispatched &&
    value.continuationBasis?.id === value.id &&
    value.continuationBasis.requestDigest === value.requestDigest &&
    ['blocked', 'failed', 'stopped'].includes(value.state),
  );
  const preparing = ['authorizing', 'preparing'].includes(value.state);
  const incomplete =
    value.state === 'unknown' ||
    (!preparing && !notStarted && (!connected || !completeObservation));
  const state = incomplete ? 'unknown' : value.state;
  return {
    driver: 'native-goal',
    taskId: task,
    id: value.id,
    requestDigest: value.requestDigest,
    state,
    recordedState: value.state,
    nativeState: value.nativeState,
    advancing: state === 'running' && connected && completeObservation && value.advancing === true,
    observationConnected: connected && !incomplete,
    pendingRequests: incomplete ? 0 : value.pendingRequests,
    nativeWaiting:
      !incomplete && value.nativeWaiting
        ? { requiresNativeClient: value.nativeWaiting.requiresNativeClient }
        : null,
    observedAt,
    notStarted,
    incomplete,
    source: 'saved-observation',
  };
}

function homeDeliveryState(value: HomeDelivery): 'active' | 'blocked' | 'handoff' | 'attention' {
  if (value.state === 'unknown' || (value.state === 'running' && !value.advancing))
    return 'attention';
  if (['awaiting-decision', 'blocked', 'failed'].includes(value.state)) return 'blocked';
  if (['awaiting-review', 'stopped'].includes(value.state)) return 'handoff';
  return 'active';
}

/** The home page ranks all saved summaries before taking its six-item previews.
 * It never starts work, fingerprints repositories, or polls native hosts. */
export async function readProductWorkOverview(
  root: string,
  services: ProductWorkspaceServices = { options: {} },
) {
  const catalog = await readProductCatalog(root);
  type Row = Awaited<ReturnType<typeof workItem>> & { delivery?: HomeDelivery | null };
  const recent: Row[] = [];
  const attention: Row[] = [];
  const issues: { path: string; error: string }[] = [];
  let scanned = 0;
  let attentionCount = 0;
  let unreadable = 0;
  let issueCount = 0;
  let complete = true;
  const timestamp = (row: Row) => (row.updatedAt ? Date.parse(row.updatedAt) || 0 : 0);
  const retain = (rows: Row[], row: Row) => {
    rows.push(row);
    rows.sort((a, b) => timestamp(b) - timestamp(a) || a.id.localeCompare(b.id));
    if (rows.length > 6) rows.pop();
  };
  for await (const page of taskSummaryPages(root)) {
    if (page.issues.length) complete = false;
    for (const issue of page.issues) {
      issueCount++;
      if (issues.length < 10) issues.push(issue);
    }
    for (const task of page.tasks) {
      const row: Row = await workItem(root, task, catalog.projects);
      scanned++;
      if (services.owner && !row.issues.length) {
        try {
          row.delivery = await homeDelivery(task.id, services);
          if (row.delivery) {
            row.state = homeDeliveryState(row.delivery);
            if (row.delivery.observedAt && Date.parse(row.delivery.observedAt) > timestamp(row))
              row.updatedAt = row.delivery.observedAt;
          }
        } catch {
          const problem = {
            path: taskPath(task.id),
            error:
              'Saved delivery progress is unavailable; open the original requirement to inspect it.',
          };
          row.state = 'attention';
          row.next = '这项需求的交付记录暂时无法读取，请打开需求核对。';
          row.issues = [...row.issues, problem];
          complete = false;
          issueCount++;
          if (issues.length < 10) issues.push(problem);
        }
      }
      if (row.issues.length) unreadable++;
      retain(recent, row);
      if (['blocked', 'handoff', 'attention'].includes(row.state)) {
        attentionCount++;
        retain(attention, row);
      }
    }
  }
  return {
    version: 1 as const,
    recent: { items: recent, more: scanned > recent.length },
    attention: { items: attention, more: attentionCount > attention.length },
    coverage: { complete, scanned, unreadable, issues, issuesOmitted: issueCount - issues.length },
  };
}

export async function readProductWorkBasis(root: string, options: ReviewOptions = {}) {
  const agreement = await reviewAgreement(root);
  return {
    version: 1 as const,
    workspace: agreement.workspace,
    expectedConfigDigest: agreement.workspace.configDigest,
    expectedContractDigest: null,
    sources: agreement.workspace.sources,
    allowCreate: options.allowTaskWrites ?? false,
    executed: false as const,
  };
}

export async function createProductWork(root: string, value: unknown) {
  const parsed = reviewTaskIntakeInputSchema.safeParse(value);
  if (!parsed.success)
    throw new ProductWorkspaceError(
      'Invalid requirement: ' +
        parsed.error.issues
          .map((entry) => entry.message)
          .join('; ')
          .slice(0, 1800),
      400,
      true,
    );
  const input = parsed.data;
  let saved: Awaited<ReturnType<typeof saveReviewAgreement>>;
  try {
    saved = await saveReviewAgreement(root, undefined, input);
  } catch (error) {
    // A failed operation is not generally proof of no effect. Only unlock this
    // creation draft when the exact contract is absent under the workspace lock.
    let absent = false;
    try {
      await withLock(root, async () => {
        try {
          await stat(await boundedPath(root, `${taskPath(input.intake.id)}/contract.json`, true));
        } catch (readError) {
          if ((readError as NodeJS.ErrnoException).code === 'ENOENT') absent = true;
        }
      });
    } catch {
      // Contention or an unreadable store keeps the original outcome uncertain.
    }
    if (absent) throw new ProductWorkspaceError(issue(error), 400, true);
    throw error;
  }
  return {
    version: 1 as const,
    id: input.intake.id,
    created: true as const,
    alreadyRecorded: 'alreadyRecorded' in saved ? saved.alreadyRecorded === true : false,
    executed: false as const,
    href: '/app/work/' + encodeURIComponent(input.intake.id),
    record: saved,
  };
}

function linksFor(task: string) {
  const base = '/tasks/' + encodeURIComponent(task) + '/api';
  const product = '/api/product/work/' + encodeURIComponent(task);
  return {
    agreement: base + '/agreement',
    progress: base + '/progress',
    materials: base + '/materials',
    results: base + '/results',
    feedback: base + '/result-feedback',
    feedbackDetail: base + '/feedback',
    continuePreview: product + '/continue/preview',
    hostConnection: '/api/host-connection',
    hostStart: '/api/host-connection/local',
    hostSessions: base + '/host-turns/sessions',
    hostSessionCreation: base + '/host-session-creations',
    hostTurns: base + '/host-turns',
    codeReview: base + '/code-review',
    workingChanges: base + '/working-changes',
  };
}

/** Individual unavailable sections remain unavailable. A damaged record never
 * becomes an empty, healthy section or acquires new execution authority. */
export async function readProductWork(
  root: string,
  task: string,
  services: ProductWorkspaceServices = { options: {} },
) {
  taskPath(task);
  const [summary, catalog] = await Promise.all([taskSummary(root, task), readProductCatalog(root)]);
  if (summary.title === null && !summary.recovery) {
    try {
      await boundedPath(root, taskPath(task));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new ProductWorkspaceError('Work was not found', 404);
      throw error;
    }
  }
  const sections = await Promise.allSettled([
    reviewAgreement(root, task),
    hostWorkIndex(root, task),
    candidateHistory(root, task),
    feedbackIndex(root, task),
    services.owner?.deliveries.summary(task) ?? Promise.resolve(null),
  ]);
  const [agreementResult, activityResult, candidatesResult, feedbackResult, deliveryResult] =
    sections;
  const issues = sections.flatMap((result, index) =>
    result.status === 'rejected'
      ? [
          {
            section: ['requirement', 'activity', 'candidates', 'feedback', 'delivery'][index]!,
            error: issue(result.reason),
          },
        ]
      : [],
  );
  const agreement = agreementResult.status === 'fulfilled' ? agreementResult.value : null;
  const owner = services.owner;
  const connection = owner?.hostConnection.status() ?? null;
  const runningHost =
    !!owner?.hostConnection.enabled && connection?.localProcess?.state !== 'stopped';
  const activity =
    activityResult.status === 'fulfilled'
      ? withHostActivity(activityResult.value, owner?.hostConnection.turns.activity(task) ?? null)
      : null;
  return {
    version: 1 as const,
    work: await workItem(root, summary, catalog.projects),
    requirement: {
      task: agreement?.task ?? null,
      contractDigest: agreement?.contractDigest ?? null,
      configDigest: agreement?.workspace.configDigest ?? null,
      sources: agreement?.workspace.sources ?? [],
    },
    activity,
    delivery: deliveryResult.status === 'fulfilled' ? deliveryResult.value : null,
    candidates: candidatesResult.status === 'fulfilled' ? candidatesResult.value : null,
    feedback: feedbackResult.status === 'fulfilled' ? feedbackResult.value : null,
    connection,
    capabilities: {
      editRequirement: !!agreement?.task && !!services.options.allowTaskWrites,
      feedback: !!agreement?.task && !!services.options.allowFeedback,
      registerResult: !!agreement?.task && !!services.options.allowAttachments,
      continueWork: !!agreement?.task && runningHost,
      createSession: !!agreement?.task && runningHost && !!owner?.hostConnection.allowCreate,
      connectHost: !!services.options.allowHostSetup,
      startLocalHost: !!services.options.allowLocalHostStart,
    },
    links: linksFor(task),
    issues,
  };
}

function artifactUrl(task: string, candidate: string, artifact: string, selectedDigest: string) {
  return (
    '/api/product/work/' +
    encodeURIComponent(task) +
    '/candidates/' +
    encodeURIComponent(candidate) +
    '/artifacts/' +
    encodeURIComponent(artifact) +
    '?digest=' +
    selectedDigest
  );
}

/** A preview document is loaded by a sandboxed frame, which cannot send the
 * Bearer header. Bind the exact task, candidate, artifact and digest to a
 * server-held secret so the URL is unguessable and cannot be replayed for a
 * different result. Nothing is written to disk and no authority is granted. */
export function previewToken(
  secret: string,
  value: { task: string; candidate: string; digest: string; artifact: string },
): string {
  return createHmac('sha256', secret)
    .update([value.task, value.candidate, value.digest, value.artifact].join('\n'))
    .digest('hex')
    .slice(0, 43);
}

async function exactCandidate(
  root: string,
  task: string,
  candidate: string,
  selectedDigest: string,
) {
  taskPath(task);
  uuid.parse(candidate);
  digest.parse(selectedDigest);
  const saved = await readCandidate(root, task, candidate);
  if (saved.state === 'absent') throw new ProductWorkspaceError('Saved result was not found', 404);
  if (saved.state !== 'available' || !saved.manifest || !saved.digest)
    throw new ProductWorkspaceError(
      'Saved result is incomplete or its original files cannot be verified',
      409,
    );
  if (saved.digest !== selectedDigest)
    throw new ProductWorkspaceError('Saved result changed; select its current version again', 409);
  return { manifest: saved.manifest, digest: saved.digest };
}

/** Exact selection verifies originals on demand; listing does not imply this check. */
export async function readProductCandidate(
  root: string,
  task: string,
  candidate: string,
  selectedDigest: string,
  observation?: { id: string; digest: string },
) {
  const saved = await exactCandidate(root, task, candidate, selectedDigest);
  const manifest = saved.manifest;
  const reference = { id: candidate, digest: selectedDigest };
  const index = await listCandidateObservations(root, task, { candidate: reference });
  const summarize = (record: CandidateObservationView) => ({
    reference: record.reference,
    state: record.state,
    entry: record.manifest?.input.entry,
    observedAt: record.observedAt,
    expiresAt: record.expiresAt,
    freshness: record.freshness,
    relation: record.relation,
    historicalRelation: record.historicalRelation,
    components: record.components.map(({ id, historicalRelation, coverage }) => ({
      id,
      historicalRelation,
      coverage,
    })),
  });
  let selected = null;
  let selectionIssue = null;
  if (observation !== undefined) {
    const requested = experienceCandidateReferenceSchema.parse(observation);
    const original = await readCandidateObservation(root, task, requested.id);
    if (
      original.state !== 'available' ||
      original.digest !== requested.digest ||
      !original.manifest ||
      canonical(original.manifest.input.candidate) !== canonical(reference)
    )
      selectionIssue =
        'The selected observation is unavailable, changed or belongs to another result.';
    else selected = summarize(original);
  }
  // Observations are navigation, not a choice of the most recent running version.
  // Recheck candidate identity after the bounded observation reads.
  await exactCandidate(root, task, candidate, selectedDigest);
  return {
    version: 1 as const,
    id: candidate,
    digest: saved.digest,
    title: manifest.input.title,
    createdAt: manifest.createdAt,
    state: 'available' as const,
    originalIntegrity: 'matches' as const,
    runtime: 'not-checked' as const,
    observations: {
      records: index.records.map(summarize),
      issues: index.issues,
      truncated: index.truncated,
      selected,
      selectionIssue,
    },
    acceptance: 'not-assessed' as const,
    trust: manifest.trust,
    limitations: manifest.input.limitations,
    components: manifest.input.components.map((component) => ({
      id: component.id,
      title: component.title,
      summary: component.summary ?? '',
      artifacts: component.artifacts,
      dependsOn: component.dependsOn,
      feedback: {
        origin: {
          kind: 'candidate' as const,
          id: candidate,
          digest: saved.digest,
          component: component.id,
        },
      },
    })),
    artifacts: manifest.input.artifacts.map((artifact) => {
      const original =
        artifact.kind === 'local'
          ? manifest.originals.find((entry) => entry.id === artifact.original)
          : null;
      return artifact.kind === 'local' && original
        ? {
            id: artifact.id,
            kind: 'local' as const,
            name: basename(original.original.path),
            description: original.description,
            bytes: original.bytes,
            sha256: original.sha256,
            href: artifactUrl(task, candidate, artifact.id, saved.digest),
            downloadHref: artifactUrl(task, candidate, artifact.id, saved.digest) + '&download=1',
          }
        : {
            id: artifact.id,
            kind: 'remote' as const,
            ...(artifact.kind === 'remote'
              ? {
                  namespace: artifact.namespace,
                  identity: artifact.identity,
                  sha256: artifact.sha256,
                }
              : {}),
            availability: 'not-checked' as const,
          };
    }),
    entries: manifest.input.entries,
  };
}

export async function readProductArtifact(
  root: string,
  task: string,
  candidate: string,
  artifactId: string,
  selectedDigest: string,
  previewSecret?: string,
) {
  root = await realpath(root);
  localId.parse(artifactId);
  const saved = await exactCandidate(root, task, candidate, selectedDigest);
  const artifact = saved.manifest.input.artifacts.find((entry) => entry.id === artifactId);
  if (!artifact) throw new ProductWorkspaceError('Artifact is not registered in this result', 404);
  if (artifact.kind !== 'local')
    throw new ProductWorkspaceError(
      'This artifact has a remote identity; no local bytes were archived',
      409,
    );
  const original = saved.manifest.originals.find((entry) => entry.id === artifact.original);
  if (!original) throw new ProductWorkspaceError('Artifact original is unavailable', 409);
  const directory = candidateStore(task) + '/' + candidate;
  const bytes = await readBounded(
    await boundedPath(root, directory + '/' + original.path),
    original.bytes,
  );
  if (bytes.length !== original.bytes || sha256(bytes) !== original.sha256)
    throw new ProductWorkspaceError('Artifact changed while reading; no content was returned', 409);
  const currentManifest = await readBounded(
    await boundedPath(root, directory + '/manifest.json'),
    256 * 1024,
  );
  if (sha256(currentManifest) !== saved.digest)
    throw new ProductWorkspaceError('Saved result changed while reading; select it again', 409);
  let text: string | null = null;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(decoded)) text = decoded;
  } catch {
    // Binary content remains a download. It is never decoded with replacement.
  }
  const name = basename(original.original.path);
  const extension = extname(name).toLowerCase();
  // A delivered HTML page is the only artifact the product can *run* rather
  // than describe. Preview eligibility is decided here from archived bytes,
  // never from a caller-supplied flag or a URL outside this workspace.
  const previewable =
    text !== null && ['.html', '.htm'].includes(extension) && bytes.length <= 8 * 1024 * 1024;
  const format = ['.md', '.markdown'].includes(extension)
    ? 'markdown'
    : ['.diff', '.patch'].includes(extension)
      ? 'diff'
      : extension === '.json'
        ? 'json'
        : 'text';
  return {
    content: {
      version: 1 as const,
      kind: text === null ? ('binary' as const) : ('text' as const),
      name,
      format,
      text,
      ...(previewable && previewSecret
        ? {
            previewHref:
              '/api/product/work/' +
              encodeURIComponent(task) +
              '/candidates/' +
              encodeURIComponent(candidate) +
              '/artifacts/' +
              encodeURIComponent(artifactId) +
              '/preview?digest=' +
              encodeURIComponent(saved.digest) +
              '&token=' +
              previewToken(previewSecret, {
                task,
                candidate,
                digest: saved.digest,
                artifact: artifactId,
              }),
          }
        : {}),
      bytes: bytes.length,
      sha256: original.sha256,
      candidate: { id: candidate, digest: saved.digest },
      artifact: artifactId,
      downloadHref: artifactUrl(task, candidate, artifactId, saved.digest) + '&download=1',
    },
    bytes,
  };
}

export async function readProductFeedbackContinuation(root: string, task: string, value: unknown) {
  taskPath(task);
  return inspectFeedbackContinuation(root, task, value);
}

const continuationInputSchema = z
  .strictObject({
    text: z
      .string()
      .trim()
      .min(1)
      .max(8192)
      .refine((value) => !value.includes('\0')),
    locale: z.enum(['en', 'zh-CN']).default('zh-CN'),
    purpose: z.enum(['delivery', 'work-items']).default('delivery'),
    requestId: uuid.optional(),
    previousDelivery: z.strictObject({ id: uuid, requestDigest: digest }).optional(),
    session: uuid.optional(),
    source: localId.optional(),
    allowLoad: z.literal(true).optional(),
    teamFeedbackAdoption: uuid.optional(),
    feedback: localFeedbackContinuationInputSchema.optional(),
    // Work on one declared item rather than the whole requirement. The item is
    // what a person actually picks up; without this the agent gets the entire
    // requirement and has to re-derive the split itself.
    workItem: workItemSelectionSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.teamFeedbackAdoption && value.feedback)
      ctx.addIssue({
        code: 'custom',
        path: ['feedback'],
        message: 'Select one exact feedback source.',
      });
    if (value.purpose === 'delivery' && (value.session || value.allowLoad))
      ctx.addIssue({
        code: 'custom',
        path: ['session'],
        message: 'Continuous delivery does not select a turn session.',
      });
    if (
      value.purpose === 'work-items' &&
      (value.previousDelivery || value.feedback || value.teamFeedbackAdoption || value.workItem)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['purpose'],
        message: 'Planning only proposes work items; it cannot submit delivery or feedback work.',
      });
  });

/** Prepare, never dispatch. The existing host owns native policies, approvals,
 * digest fencing and ambiguous-result reconciliation. No newest-success fallback. */
export async function previewProductContinuation(
  root: string,
  task: string,
  value: unknown,
  services: ProductWorkspaceServices,
) {
  taskPath(task);
  const input = continuationInputSchema.parse(value);
  const owner = services.owner;
  const links = linksFor(task);
  const instruction = input.text;
  const adoption = input.teamFeedbackAdoption
    ? await inspectTeamFeedbackAdoption(root, input.teamFeedbackAdoption, task)
    : null;
  const direct = input.feedback
    ? await inspectFeedbackContinuation(root, task, input.feedback, input.locale)
    : null;
  const next = adoption?.nextAction ?? direct?.nextAction;
  const feedbackContext = next
    ? {
        ...(adoption ? { adoptionId: adoption.id } : {}),
        kind: next.kind,
        feedbackId: next.feedbackId,
        selection: next.selection,
      }
    : null;

  // A retained logical submission is inspected before any new preparation. A
  // reload or another tab cannot turn the same intent into a second attempt.
  if (input.requestId && owner) {
    try {
      if (input.purpose === 'delivery') {
        const retained = await owner.deliveries.inspect(task, input.requestId);
        const expectedFeedback =
          input.feedback ?? (next ? { id: next.feedbackId, ...next.selection } : null);
        if (
          !('driver' in retained) ||
          retained.driver !== 'native-goal' ||
          retained.selection.requestId !== input.requestId ||
          retained.instruction !== instruction ||
          canonical(retained.selection.workItem ?? null) !== canonical(input.workItem ?? null) ||
          (input.source !== undefined && retained.source !== input.source) ||
          canonical(retained.feedback) !== canonical(expectedFeedback) ||
          (input.previousDelivery &&
            (retained.selection.continuation?.delivery !== input.previousDelivery.id ||
              retained.selection.continuation.requestDigest !==
                input.previousDelivery.requestDigest))
        )
          throw new ProductWorkspaceError(
            'This request ID belongs to a different delivery intent',
            409,
          );
        return {
          state: 'working' as const,
          driver: 'native-goal' as const,
          delivery: retained,
          retained: true,
          feedbackContext,
          links,
        };
      }
      const retained = await inspectHostTurn(root, task, input.requestId);
      if (
        retained.request.input.purpose !== 'work-items' ||
        retained.request.input.instruction !== instruction ||
        (input.session && retained.request.input.session !== input.session) ||
        (input.source !== undefined && retained.request.input.source !== input.source)
      )
        throw new ProductWorkspaceError(
          'This request ID belongs to a different planning intent',
          409,
        );
      return {
        state: 'working' as const,
        driver: 'host-turn' as const,
        operation: { ...retained, id: input.requestId },
        retained: true,
        links,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  // Exact retained requests above remain inspectable after declarations change.
  // Only a new selected-item preparation must pass today's source/readiness checks.
  await workItemActionContext(root, task, input.workItem, input.source, undefined, 'build');
  if (
    (adoption || direct) &&
    ((adoption && adoption.state !== 'saved') || !next || next.kind !== 'native-goal-feedback')
  )
    return {
      state: 'feedback-blocked' as const,
      message: '这条反馈尚不能继续交付，请先核对保存版本及其原生交付成果。',
      reason: next?.kind === 'feedback-handoff' ? next.blockedReason : null,
      feedbackContext,
      links,
    };
  if (
    !owner?.hostConnection.enabled ||
    owner.hostConnection.status().localProcess?.state === 'stopped'
  )
    return {
      state: 'needs-host' as const,
      connection: owner?.hostConnection.status() ?? null,
      feedbackContext,
      links,
    };

  if (input.purpose === 'delivery') {
    if (!owner.hostConnection.allowCreate)
      return {
        state: 'needs-host' as const,
        connection: owner.hostConnection.status(),
        message: '当前连接未开放持续交付会话，请连接可创建交付会话的本地 Codex。',
        feedbackContext,
        links,
      };
    let current;
    try {
      current = await owner.deliveries.summary(task);
      if (input.previousDelivery) {
        if (current && current.id !== input.previousDelivery.id)
          throw new ProductWorkspaceError(
            'The current delivery changed; inspect it before continuing',
            409,
          );
        current = await owner.deliveries.inspect(task, input.previousDelivery.id);
        if (current.requestDigest !== input.previousDelivery.requestDigest)
          throw new ProductWorkspaceError('The selected preceding delivery changed', 409);
      }
    } catch (error) {
      if (error instanceof ProductWorkspaceError) throw error;
      return {
        state: 'needs-reconciliation' as const,
        driver: 'native-goal' as const,
        delivery: null,
        message: '原交付记录暂时无法核对，尚未开始新的交付。',
        reason: issue(error),
        feedbackContext,
        links,
      };
    }
    if (current && (!('driver' in current) || current.driver !== 'native-goal'))
      return {
        state: 'needs-reconciliation' as const,
        driver: 'native-goal' as const,
        delivery: null,
        message: '当前执行记录不属于持续交付，请先核对其状态和实际效果。',
        feedbackContext,
        links,
      };
    // An explicit continuation may read fresh terminal evidence for a known
    // acknowledged Goal whose earlier observer is unavailable. Preparation and
    // every execution boundary must still verify termination; a receipt alone
    // never changes the old delivery view or authorizes another Goal.
    const reconcileAccepted = Boolean(
      current?.state === 'unknown' && input.previousDelivery && input.requestId,
    );
    if (current && !current.continuationBasis && !reconcileAccepted)
      return {
        state: ['authorizing', 'preparing', 'running', 'awaiting-decision'].includes(current.state)
          ? ('working' as const)
          : ('needs-reconciliation' as const),
        driver: 'native-goal' as const,
        delivery: current,
        message:
          current.state === 'blocked'
            ? '本次交付遇到阻塞。请处理原生宿主的限制，或停止并确认后继续交付。'
            : '先核对原交付及其实际效果，系统不会另开工作或重复执行。',
        feedbackContext,
        links,
      };
    const previous =
      current?.continuationBasis ?? (reconcileAccepted ? input.previousDelivery : undefined);
    let preview: Awaited<ReturnType<ReviewOwner['deliveries']['prepare']>>;
    try {
      preview = await owner.deliveries.prepare(task, {
        driver: 'native-goal',
        ...(next?.kind === 'native-goal-feedback' ? next.preparation : {}),
        instruction,
        locale: input.locale,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(input.source ? { source: input.source } : {}),
        ...(input.workItem ? { workItem: input.workItem } : {}),
        ...(previous
          ? {
              continuation: {
                delivery: previous.id,
                requestDigest: previous.requestDigest,
              },
            }
          : {}),
      });
    } catch (error) {
      if (!reconcileAccepted) throw error;
      return {
        state: 'needs-reconciliation' as const,
        driver: 'native-goal' as const,
        delivery: current,
        message: '原交付的当前终态尚未确认，尚未开始新的交付。',
        reason: issue(error),
        feedbackContext,
        links,
      };
    }
    if (preview.delivery.input.version !== 2)
      throw new ProductWorkspaceError('The prepared work is not a continuous delivery', 409);
    const preceding = preview.delivery.input.selection.continuation;
    return {
      state: 'ready' as const,
      purpose: 'delivery' as const,
      driver: 'native-goal' as const,
      feedbackContext,
      previousDelivery: preceding
        ? { id: preceding.delivery, requestDigest: preceding.requestDigest }
        : null,
      preview,
      submission: preview.delivery.input,
      submitUrl: '/tasks/' + encodeURIComponent(task) + '/api/deliveries',
    };
  }

  // Planning is an explicit, narrow operation. It does not record engineering
  // consent or enter the delivery scheduler, and never guesses intent from text.
  const scopes = await hostSessionScopes(root, task, { includeIntent: true });
  const activity = withHostActivity(
    await hostWorkIndex(root, task),
    owner.hostConnection.turns.activity(task),
  );
  if (activity.truncated || activity.issues.length)
    return { state: 'needs-reconciliation' as const, activity, links };
  const records = activity.records.filter((record) => record.kind === 'browser');
  const live = records.find(
    (record) => record.connected || ['running', 'starting'].includes(record.state),
  );
  if (live)
    return { state: 'working' as const, driver: 'host-turn' as const, operation: live, links };
  const sessionIds = [...new Set(records.map((record) => record.session))];
  if (!input.session && sessionIds.length !== 1)
    return {
      state: 'needs-session' as const,
      scopes,
      choices: records.map((record) => ({
        session: record.session,
        source: record.source,
        title: record.instructionPreview || scopes.task.title,
        createdAt: record.createdAt,
        state: record.state,
      })),
      allowCreate: owner.hostConnection.allowCreate,
      links,
    };
  const selectedSession = input.session ?? sessionIds[0]!;
  const matching = records.filter((record) => record.session === selectedSession);
  matching.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const latest = matching[0];
  const preparation: Record<string, unknown> = {
    session: selectedSession,
    purpose: 'work-items',
    focus: 'contract',
    instruction,
    locale: input.locale,
    ...(input.source ? { source: input.source } : {}),
    ...(input.allowLoad ? { allowLoad: true } : {}),
  };
  if (latest) {
    const previous = await inspectHostTurn(root, task, latest.id);
    if (!previous.continuationBasis)
      return { state: 'needs-reconciliation' as const, operation: latest, links };
    if (input.source !== undefined && input.source !== previous.request.input.source)
      throw new ProductWorkspaceError('Selected session belongs to another code source', 409);
    if (previous.request.input.source) preparation.source = previous.request.input.source;
    if (previous.request.input.purpose === 'work-items')
      preparation.previous = previous.continuationBasis;
  }
  const preview = await owner.hostConnection.turns.prepare(task, preparation, input.requestId);
  return {
    state: 'ready' as const,
    purpose: 'work-items' as const,
    driver: 'host-turn' as const,
    preview,
    submission: preview.input,
    submitUrl: links.hostTurns,
  };
}
