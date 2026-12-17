import { realpathSync } from 'node:fs';
import { z } from 'zod';
import { bindingDigest, inspectRetainedTurn } from '../execution/index.js';
import { readCodexReference } from '../execution/ledger.js';
import { digest, ensure, Fault, newId } from '../identity.js';
import { Hash, Id } from '../schema.js';
import type { Workspace } from '../task.js';
import { sameDeliveryRoots } from './recovery.js';
import type { DeliveryRecord } from './journal.js';
import type { Profile } from './profile.js';
import type { Preview } from './plan.js';

const Turn = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const ContinueFrom = z.strictObject({ request: Id, action: Id, turn: Turn });
type Source = z.infer<typeof ContinueFrom>;
const Ticket = ContinueFrom.extend({
  project: Id,
  work: Id,
  approval: Hash,
  session: Turn,
  review: Hash,
  cwd: z.string().min(1).max(4096),
  executable: z.string().min(1).max(4096),
  timeoutMs: z.int().positive(),
  maxOutputBytes: z.int().positive(),
});
type Ticket = z.infer<typeof Ticket>;
type ReadTicket = { ticket: Ticket; expires: number };
type Observation = {
  reports: string[];
  source: Source;
  project: string;
  work: string;
  session: string;
  proof: string;
  binding: string;
  expires: number;
  seq: number;
  evidence: string;
};

function remember<T extends { expires: number }>(map: Map<string, T>, id: string, item: T) {
  for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key);
  if (!map.has(id) && map.size >= 16) map.delete(map.keys().next().value!);
  map.set(id, item);
}

// A query can only address the exact recorded execution from a reviewed profile.
// The original prompt, result text, environment and question never enter this view.
function reference(scope: string, profile: Profile, job: DeliveryRecord) {
  const spec = profile.plan.host;
  if (spec.host !== 'codex' || !sameDeliveryRoots(job, profile.plan)) return;
  const position = job.actions.map((a) => a.kind).lastIndexOf('host');
  const action = job.actions[position];
  if (
    !action ||
    job.actor !== 'self' ||
    action.id !==
      'dl-' + digest([job.project, job.actor, job.request, 'host', action.round, position])
  )
    return;
  const op = readCodexReference(scope, job.work, action.id, action.approval);
  if (
    op.revision !== String(job.revision) ||
    !Turn.safeParse(op.session).success ||
    !Turn.safeParse(op.turn).success ||
    (spec.session && spec.session !== op.session)
  )
    return;
  const terms = {
    project: job.project,
    work: job.work,
    request: job.request,
    approval: job.approval,
    action: action.id,
    session: op.session,
    turn: op.turn,
    cwd: job.root,
    executable: realpathSync(spec.executable),
    timeoutMs: Math.min(spec.timeoutMs, 15000),
    maxOutputBytes: spec.maxOutputBytes,
  };
  return { action, terms, binding: op.binding, settled: op.settled };
}

type Lookup = (api: Workspace, work: string, request?: string) => DeliveryRecord | null;
const expired = 'Review the original operation and read the selected host turn again.';

// No grant is serialized across processes. Browsing status may offer a read,
// never start a host. A new turn requires its own fresh plan and approval.
export class TurnChecks {
  private offers = new Map<string, ReadTicket>();
  private reads = new Map<string, Observation>();
  private active: AbortController | undefined;
  private closing = false;
  constructor(
    private scope: string,
    private profile: Profile,
    private authorize: () => void,
    private find: Lookup,
  ) {}
  offer(job: DeliveryRecord) {
    if (this.closing || this.profile.plan.host.host !== 'codex') return;
    try {
      this.authorize();
      const ref = reference(this.scope, this.profile, job);
      if (!ref) return;
      const { terms } = ref;
      const review = digest([newId(), terms]);
      const ticket = Ticket.parse({ ...terms, review });
      remember(this.offers, review, { ticket, expires: Date.now() + 180000 });
      return ticket;
    } catch {
      // Retain the ability to read the local receipt after revocation or
      // loss of the original host. Do not offer a new host operation.
      return;
    }
  }

  async inspect(api: Workspace, raw: unknown) {
    api.assertLocalScope(this.scope);
    ensure(!this.active, 'ACTIVE', 'A host read is in progress. Wait for the result.', 409);
    const ticket = Ticket.parse(raw);
    const saved = this.offers.get(ticket.review);
    ensure(
      saved &&
        Date.now() < saved.expires &&
        ticket.project === api.project &&
        digest(saved.ticket) === digest(ticket),
      'STALE',
      expired,
      409,
    );
    this.offers.delete(ticket.review);
    const { review: _, ...terms } = ticket;
    const { project, work, action, session, turn, request } = terms;
    const key = digest([project, work]);
    this.reads.delete(key);
    this.authorize();
    const job = this.find(api, work, request);
    ensure(
      job &&
        job.work === work &&
        job.project === project &&
        job.request === request &&
        job.approval === terms.approval,
      'STALE',
      expired,
      409,
    );
    let ref: ReturnType<typeof reference>;
    try {
      ref = reference(this.scope, this.profile, job);
    } catch {
      throw new Fault('STALE', expired, 409);
    }
    ensure(ref && digest(ref.terms) === digest(terms), 'STALE', expired, 409);
    const controller = new AbortController();
    this.active = controller;
    const checkRoots = () => {
      this.authorize();
      ensure(sameDeliveryRoots(job, this.profile.plan), 'STALE', expired, 409);
    };
    const monitor = setInterval(() => {
      try {
        checkRoots();
      } catch {
        controller.abort();
      }
    }, 250);
    try {
      const before = await api.result(work);
      checkRoots();
      const result = await inspectRetainedTurn(
        this.scope,
        {
          workId: work,
          id: action,
          digest: ref.action.approval,
          revision: String(job.revision),
          session,
          turn,
          executable: ref.terms.executable,
          cwd: ref.terms.cwd,
          timeoutMs: ref.terms.timeoutMs,
          maxOutputBytes: ref.terms.maxOutputBytes,
        },
        controller.signal,
      );
      const observedAt = Date.now();
      const { recorded, queryState, hostState, latest, idle } = result;
      const final = job.actions.at(-1);
      const proof =
        job.state === 'ready-for-review' && final?.kind === 'probe'
          ? await api.receipt(final.id)
          : undefined;
      const now = await api.result(work);
      const current = this.find(api, work);
      checkRoots();
      ensure(
        !controller.signal.aborted &&
          result.workId === work &&
          result.id === action &&
          result.session === session &&
          result.turn === turn,
        'STALE',
        expired,
        409,
      );
      const last = job.rounds.at(-1);
      const pin = this.profile.plan.host.priorTurn;
      const open = now.issues.filter((i) => !i.resolved);
      // Filing a report advances the sequence and evidence. Require the last
      // probe receipt of the same measured build and observation window.
      // An old report that survived a new build must use the separate repair flow.
      const reports =
        proof &&
        proof.requestId === final?.id &&
        proof.type === 'record' &&
        proof.work === work &&
        proof.actor === job.actor &&
        proof.rev === job.revision &&
        proof.candidate === now.work.candidate &&
        proof.window === now.work.window &&
        now.ready &&
        job.state === 'ready-for-review' &&
        last &&
        final.round === last.round
          ? open
              .filter(
                (q) =>
                  q.rev === proof.rev &&
                  q.candidate === proof.candidate &&
                  q.opened > proof.seq &&
                  q.retest.state === 'waiting',
              )
              .map((q) => q.id)
          : [];
      const failedChecks =
        job.state === 'blocked' &&
        !open.length &&
        ['LIMIT', 'NO_PROGRESS', 'REGRESSION'].includes(job.reason) &&
        last?.decision === digest([now.work.seq, now.evidence]) &&
        !now.ready &&
        now.cells.some(
          (c) =>
            c.criterion.method === 'automated' &&
            c.criterion.category !== 'explore' &&
            c.state === 'fail',
        );
      const canContinue = !!(
        current &&
        digest(current) === digest(job) &&
        (reports.length || failedChecks) &&
        last &&
        last.round === ref.action.round &&
        last.candidate === now.work.candidate &&
        ref.settled &&
        (!pin || pin === turn) &&
        before.work.seq === now.work.seq &&
        before.evidence === now.evidence &&
        now.work.rev === job.revision &&
        !now.work.pending &&
        !now.work.archived &&
        !now.work.goal.pendingRule &&
        !now.accepted &&
        now.complete &&
        queryState === 'completed' &&
        latest &&
        idle &&
        recorded === 'completed' &&
        recorded === hostState &&
        z.uuid().safeParse(session).success
      );
      if (canContinue)
        remember(this.reads, key, {
          reports,
          source: { request, action, turn },
          project,
          work,
          session,
          binding: ref.binding,
          proof: digest(job),
          expires: observedAt + 180000,
          seq: now.work.seq,
          evidence: now.evidence,
        });
      return {
        project,
        work,
        request,
        action,
        session,
        turn,
        recorded,
        queryState,
        hostState,
        observedAt,
        latest,
        idle,
        canContinue,
        ...(canContinue ? { continuationKind: reports.length ? 'feedback' : 'checks' } : {}),
      };
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw new Fault(
        'UNCONFIRMED',
        'Unable to verify the original turn, executable and directory. Inspect the original host.',
        409,
      );
    } finally {
      clearInterval(monitor);
      this.active = undefined;
    }
  }

  selection(api: Workspace, work: string, from: Source, plan: Profile['plan'] = this.profile.plan) {
    const item = this.reads.get(digest([api.project, work]));
    ensure(
      item &&
        item.project === api.project &&
        item.work === work &&
        item.expires > Date.now() &&
        digest(item.source) === digest(from),
      'STALE',
      expired,
      409,
    );
    const job = this.find(api, work);
    ensure(
      job &&
        digest(job) === item.proof &&
        sameDeliveryRoots(job, this.profile.plan) &&
        (plan === this.profile.plan || sameDeliveryRoots(job, plan)),
      'STALE',
      expired,
      409,
    );
    return item;
  }
  confirm(api: Workspace, preview: Preview, from: Source) {
    const item = this.selection(api, preview.work.work, from, preview.plan);
    ensure(
      preview.plan.host.session === item.session &&
        preview.plan.host.priorTurn === from.turn &&
        preview.work.seq === item.seq &&
        preview.evidence === item.evidence &&
        bindingDigest(preview.pinned.host) === item.binding,
      'STALE',
      expired,
      409,
    );
    const selected = preview.prompt.followUp;
    ensure(
      item.reports.length
        ? selected?.length &&
            selected.every(
              (q) =>
                item.reports.includes(q.issueId) &&
                q.original.candidate === preview.work.candidate &&
                q.original.revision === preview.work.rev,
            )
        : !selected,
      'FEEDBACK',
      'Review the unresolved reports filed on this version after its final check.',
      409,
    );
    return { request: from.request, action: from.action, sourceDigest: item.proof };
  }
  close() {
    this.closing = true;
    this.active?.abort();
    this.offers.clear();
    this.reads.clear();
  }
}
