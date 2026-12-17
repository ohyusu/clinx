import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { executionStatus } from '../execution/ledger.js';
import { digest, ensure, Fault } from '../identity.js';
import { insideRoot, LinkSchema, type ProjectScope } from '../linked.js';
import { Hash, Id, type Work } from '../schema.js';
import { checkLedgerFile, inspectDeliveryLedgers, verifyIdentity } from '../storage/identity.js';
import type { Workspace } from '../task.js';

export function rootIdentity(path: string) {
  try {
    const canonical = realpathSync.native(path);
    const info = lstatSync(path, { bigint: true });
    if (!info.isDirectory()) throw Error();
    return digest([canonical, String(info.dev), String(info.ino), String(info.birthtimeNs)]);
  } catch {
    throw new Fault('SOURCE_CHANGED', 'Check the original project directory.', 409);
  }
}

const directories = z.object({
  root: LinkSchema.shape.root,
  rootIdentity: Hash.optional(),
  links: z
    .array(LinkSchema.extend({ rootIdentity: Hash }))
    .min(1)
    .max(11)
    .optional(),
});
type Directories = z.infer<typeof directories>;
export function disjointRoots(roots: string[]) {
  return roots.every((r, i) => !roots.some((other, j) => i !== j && insideRoot(other, r)));
}
function coherent(job: Directories) {
  const links = job.links ?? [];
  const paths = [job.root, ...links.map((l) => l.root)];
  return (
    (!links.length || !!job.rootIdentity) &&
    new Set(links.map((l) => l.id)).size === links.length &&
    paths.every((path) => resolve(path) === path) &&
    disjointRoots(paths)
  );
}

function matches(path: string, expected: Directories) {
  try {
    return (
      !!expected.rootIdentity &&
      (realpathSync.native(path) === expected.root || realpathSync(path) === expected.root) &&
      rootIdentity(path) === expected.rootIdentity
    );
  } catch {
    return false;
  }
}

// The selected profile supplies the only paths that may be read here.
// A path alone cannot prove a directory's identity or its role in the plan.
export function sameDeliveryRoots(job: Directories, plan: ProjectScope) {
  const found = directories.safeParse(job);
  if (!found.success || !coherent(found.data) || !matches(plan.root, job)) return false;
  const links = plan.links ?? [],
    original = job.links ?? [];
  return (
    links.length === original.length &&
    original.every((expected) =>
      links.some((link) => link.id === expected.id && matches(link.root, expected)),
    )
  );
}

// Called within reservation only. Never probe closed historical paths.
// A moved root could now be anywhere below another requested directory.
// Stop until the active owner can account for that operation.
export function reservationRoots(value: unknown): string[] | null {
  const parsed = directories.safeParse(value);
  if (!parsed.success || !coherent(parsed.data)) return null;
  const job = parsed.data;
  if (!job.rootIdentity) return [job.root];
  const all = [job, ...(job.links ?? [])];
  if (!all.every((entry) => matches(entry.root, entry))) return null;
  try {
    // On case-insensitive filesystems native realpath also recovers spelling.
    const paths = all.map((entry) => realpathSync.native(entry.root));
    return disjointRoots(paths) ? paths : null;
  } catch {
    return null;
  }
}

// No profile, plan, raw output, prompt, approval details or host identifiers
// enter the view. Only validate and project the fields needed to recover work.
const actionSchema = z.object({
  kind: z.enum(['host', 'build', 'deliver', 'probe']),
  id: Id,
  round: z.int().min(0).max(2),
  sequence: z.int().positive(),
  approval: Hash,
});
const header = z.object({
  project: Id,
  actor: z.literal('self'),
  work: Id,
  request: Id,
  state: z.enum(['running', 'unknown', 'blocked', 'ready-for-review', 'released']),
});
const entry = header
  .extend({
    ...directories.shape,
    revision: z.int().positive(),
    expiresAt: z.int().positive(),
    updatedAt: z.int().positive(),
    reason: z.string(),
    actions: z.array(actionSchema).max(105),
    rounds: z.array(z.object({ round: z.int(), candidate: Hash, decision: Hash })).max(3),
  })
  .refine(coherent);
type Job = z.infer<typeof entry>;
const execution = z.object({
  id: Id,
  workId: Id,
  digest: Hash,
  revision: z.string(),
  expiresAt: z.int().positive(),
  host: z.enum(['command', 'codex', 'claude']),
  state: z.enum([
    'completed',
    'failed',
    'cancelled',
    'timed-out',
    'output-limit',
    'waiting',
    'running',
    'unknown',
    'conflict',
  ]),
  holdsResources: z.boolean(),
  stopRequested: z.boolean(),
  question: z
    .object({ decision: z.enum(['allow', 'deny']).nullable(), claimed: z.boolean() })
    .nullable(),
  turn: z.string().min(1).nullable(),
  session: z.string().min(1).nullable(),
});
type Step = {
  id: string;
  kind: Job['actions'][number]['kind'];
  round: number;
  state: z.infer<typeof execution>['state'] | 'unconfirmed' | 'recorded';
  holdsResources: boolean | null;
  answer: 'waiting' | 'saved' | 'claimed' | null;
  host: z.infer<typeof execution>['host'] | null;
  hasTurn: boolean;
};

function consistent(valid: unknown): asserts valid {
  ensure(
    valid,
    'STATE_CHANGED',
    'Cannot verify the original delivery records. Check the private workspace.',
    409,
  );
}
function checked<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof Fault) throw error;
    // SQLite, filesystem and parser errors can contain private text or paths.
    throw new Fault('STATE_CHANGED', 'Unable to read the original delivery records.', 409);
  }
}

// Journal's normal constructor initializes storage. A home page or a restored
// private link must only open an existing, verified database in read-only mode.
function read<T>(api: Workspace, scope: string, query: (db: DatabaseSync) => T) {
  return checked(() => {
    api.assertLocalScope(scope);
    const root = realpathSync.native(scope);
    const verifyOpen = () => {
      for (const folder of [root, join(root, 'delivery'), join(root, 'execution')]) {
        ensure(
          !lstatSync(join(folder, '.clinx-recovery'), { throwIfNoEntry: false }),
          'RECOVERY',
          'Complete the recovery review first.',
          409,
        );
      }
    };
    verifyOpen();
    if (!checkLedgerFile(root, 'delivery')) return null;
    inspectDeliveryLedgers(root);
    const db = new DatabaseSync(join(root, 'delivery', 'requests.sqlite'), {
      readOnly: true,
      allowExtension: false,
    });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; BEGIN');
      verifyIdentity(db, root, 'delivery');
      const result = query(db);
      verifyOpen();
      verifyIdentity(db, root, 'delivery');
      api.assertLocalScope(scope);
      return result;
    } finally {
      db.close();
    }
  });
}

// Before an independent observation, refuse occupied roots. During and
// after the trial, also reject a delivery that already started and ended
// since the first read. Do not create a delivery journal to check this.
export function observationFence(api: Workspace, scope: string, roots: string[], since?: number) {
  const high =
    read(api, scope, (db) => {
      const last = Number(
        db.prepare('SELECT COALESCE(MAX(rowid),0) AS id FROM requests').get()!.id,
      );
      consistent(Number.isSafeInteger(last) && last >= 0);
      const held = db
        .prepare('SELECT body,active FROM requests WHERE active=1 OR rowid>?')
        .iterate(since ?? last);
      for (const row of held) {
        const item = JSON.parse(String(row.body));
        const paths =
          row.active === 1
            ? reservationRoots(item)
            : [item.root, ...(item.links ?? []).map((l: { root: string }) => l.root)];
        ensure(
          paths && disjointRoots([...paths, ...roots]),
          'ACTIVE',
          '有交付正在占用这些工程，或复现期间发生过交付。请核对原操作。',
          409,
        );
      }
      return last;
    }) ?? 0;
  consistent(since === undefined || high >= since);
  return high;
}

function lookup(api: Workspace, scope: string, work: string, request?: string) {
  return read(api, scope, (db) => {
    const select = "SELECT request,active,body FROM requests WHERE project=? AND actor='self'";
    const row =
      request === undefined
        ? db
            .prepare(
              select + " AND json_extract(body,'$.work')=? ORDER BY active DESC,rowid DESC LIMIT 1",
            )
            .get(api.project, work)
        : db.prepare(select + ' AND request=?').get(api.project, request);
    if (!row) return null;
    consistent(typeof row.body === 'string');
    const job = entry.parse(JSON.parse(row.body));
    consistent(
      job.project === api.project &&
        job.request === row.request &&
        row.active === Number(job.state === 'running' || job.state === 'unknown'),
    );
    if (job.work !== work) return null;
    for (const [i, a] of job.actions.entries())
      consistent(
        a.id === 'dl-' + digest([job.project, job.actor, job.request, a.kind, a.round, i]),
      );
    consistent(job.rounds.every((round, i) => round.round === i));
    return job;
  });
}

async function step(
  api: Workspace,
  scope: string,
  job: Job,
  action: Job['actions'][number],
): Promise<Step> {
  const { id, kind, round } = action;
  const step: Step = {
    id,
    kind,
    round,
    state: 'unconfirmed',
    holdsResources: null,
    answer: null,
    host: null,
    hasTurn: false,
  };
  if (kind === 'host' || kind === 'build') {
    const op = checked(() => execution.nullable().parse(executionStatus(scope, job.work, id)));
    if (!op) {
      // A refused reservation has no execution row. Only the final action
      // explicitly classified by the driver is known to have been refused.
      if (
        job.state === 'blocked' &&
        job.reason === 'RESOURCE_CONFLICT' &&
        action === job.actions.at(-1)
      )
        step.state = 'conflict';
      return step;
    }
    consistent(
      op.id === id &&
        op.workId === job.work &&
        op.digest === action.approval &&
        op.revision === String(job.revision) &&
        op.expiresAt === job.expiresAt &&
        (kind === 'host' || op.host === 'command') &&
        (!op.question?.claimed || op.question.decision),
    );
    step.state = op.state;
    step.host = op.host;
    step.holdsResources = op.holdsResources;
    step.hasTurn = op.host === 'codex' && !!op.session && !!op.turn;
    if (op.question?.decision) step.answer = op.question.claimed ? 'claimed' : 'saved';
    else if (op.question && op.state === 'waiting' && !op.stopRequested) step.answer = 'waiting';
    return step;
  }
  const receipt = await api.receipt(id).catch((error: unknown) => {
    if (error instanceof Fault && error.code === 'NOT_FOUND') return null;
    throw error;
  });
  if (receipt) {
    const expected = job.rounds[round]?.candidate;
    consistent(
      receipt.requestId === id &&
        receipt.actor === job.actor &&
        receipt.work === job.work &&
        receipt.rev === job.revision &&
        receipt.type === (kind === 'deliver' ? 'deliver' : 'record') &&
        receipt.seq === action.sequence + (kind === 'deliver' ? 1 : 2) &&
        receipt.candidate &&
        (!expected || expected === receipt.candidate),
    );
    step.state = 'recorded';
  }
  return step;
}

async function authorize(api: Workspace, scope: string) {
  api.assertLocalScope(scope);
  const user = await api.me();
  ensure(
    api.personal && user.actor === 'self' && user.project === api.project,
    'ROLE',
    'Use the original personal project',
    403,
  );
}

export async function recoveryView(
  api: Workspace,
  scope: string,
  roots: string[],
  work: string,
  request?: string,
) {
  Id.parse(work);
  if (request !== undefined) Id.parse(request);
  await authorize(api, scope);
  await api.current(work);
  const project = api.project;
  const job = lookup(api, scope, work, request);
  ensure(job || request === undefined, 'NOT_FOUND', 'No matching delivery for this work.', 404);
  if (!job) return { project, work, delivery: null };
  const steps: Step[] = [];
  for (const action of job.actions) steps.push(await step(api, scope, job, action));
  const result = await api.result(work);
  // Reads of work and execution ledgers are independent. If the delivery
  // advanced while assembling them, never combine two different versions.
  ensure(
    digest(lookup(api, scope, work, request)) === digest(job),
    'STALE',
    'The delivery changed while reading. Check the original operation again.',
    409,
  );
  const current = result.work;
  consistent(current.work === work && current.project === project);
  const sameRevision = current.rev === job.revision;
  // Never stat a private path supplied by a historical record. Check only
  // directories the user selected now, including physical replacement.
  const sameRoot =
    roots.length === 0
      ? null
      : [job, ...(job.links ?? [])].every((expected) =>
          roots.some((root) => matches(root, expected)),
        );
  const unclear = (s: Step) =>
    s.holdsResources || ['running', 'waiting', 'unconfirmed', 'unknown'].includes(s.state);
  const last = job.rounds.at(-1);
  const interrupted = steps.some(unclear);
  // A journal entry alone cannot establish that a host finished, a version
  // arrived or the observation was committed.
  const confirmed =
    !!last &&
    steps.at(-1)?.round === last.round &&
    steps.at(-1)?.kind === 'probe' &&
    steps[0]?.kind === 'host' &&
    steps.some((s) => s.kind === 'deliver' && s.round === last.round) &&
    steps.every((s) => s.state === 'completed' || s.state === 'recorded');
  const state =
    job.state === 'running' ||
    job.state === 'unknown' ||
    (job.state === 'ready-for-review' && (!confirmed || interrupted))
      ? ('unconfirmed' as const)
      : job.state;
  const stillCurrent =
    (job.links ? sameRoot === true : sameRoot !== false) &&
    confirmed &&
    !interrupted &&
    sameRevision &&
    !current.archived &&
    !current.pending &&
    last.candidate === current.candidate &&
    last.decision === digest([current.seq, result.evidence]);
  function next() {
    if (steps.some((s) => (s.kind === 'host' || s.kind === 'build') && unclear(s)))
      return 'inspect-execution' as const;
    if (interrupted || state === 'unconfirmed' || current.pending)
      return 'inspect-operation' as const;
    if (!sameRevision || sameRoot === false || current.archived || (last && !stillCurrent))
      return 'refresh-work' as const;
    if (state === 'blocked' || state === 'released') return 'inspect-changes' as const;
    if (stillCurrent && result.complete && result.ready && !result.accepted)
      return 'review' as const;
    return 'check-work' as const;
  }
  return {
    project,
    work,
    delivery: {
      request: job.request,
      revision: job.revision,
      updatedAt: job.updatedAt,
      state,
      sameRevision,
      sameRoot,
      stillCurrent,
      steps,
      next: next(),
    },
  };
}

export async function activeDeliveries(api: Workspace, scope: string) {
  await authorize(api, scope);
  const project = api.project;
  const items: { work: Work; request: string }[] = [];
  let before = Number.MAX_SAFE_INTEGER;
  // Page active reservations directly. Archived work can occupy entire pages,
  // so never apply a limit to the latest work records and infer an empty list.
  while (items.length <= 8) {
    const page = read(api, scope, (db) =>
      db
        .prepare(
          `SELECT rowid,request,body FROM requests WHERE project=? AND actor='self' AND active=1
       AND rowid<? ORDER BY rowid DESC LIMIT 9`,
        )
        .all(project, before)
        .map((row) => {
          consistent(typeof row.body === 'string' && typeof row.rowid === 'number');
          const job = header.parse(JSON.parse(row.body));
          consistent(
            job.project === project &&
              job.request === row.request &&
              (job.state === 'running' || job.state === 'unknown'),
          );
          return { row: row.rowid, work: job.work, request: job.request };
        }),
    );
    if (!page?.length) break;
    for (const id of page) {
      before = id.row;
      const work = await api.current(id.work);
      if (work.archived) continue;
      consistent(!items.some((i) => i.work.work === work.work));
      items.push({ work, request: id.request });
      if (items.length === 9) break;
    }
    if (page.length < 9) break;
  }
  api.assertLocalScope(scope);
  return { project, items: items.slice(0, 8), more: items.length > 8 };
}
