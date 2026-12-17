import { matchesHistory, agree, matchesAnswer, SavedWork, RecordedCommand } from './schema.js';
import { z } from 'zod';
import { attention } from './attention.js';
import { readReturn } from './return.js';
import {
  Command,
  Feedback,
  Finding,
  Goal,
  Id,
  Hash,
  Opinion,
  Receipt,
  Work,
  Candidate,
  type Principal,
} from './schema.js';
import {
  listArtifacts,
  readArtifact,
  visibleArtifact,
  publishArtifact,
  withdrawArtifact,
  verifyBytes,
} from './artifacts.js';
import { historicalRetest } from './feedback.js';
import { sameCheckOrigin } from './context/requirements.js';
import { verifyRegressions } from './evaluation/service.js';
import { ensure, digest, newId } from './identity.js';
import {
  candidateId,
  deliveredCandidate,
  evaluate,
  exclusionFor,
  goalId,
  matchesConfirmation,
  type Decision,
  type Result,
  type Snapshot,
} from './verify.js';
import {
  LocalDatabase,
  type Connection,
  type Database,
  type WriteScope,
} from './storage/database.js';
import { authenticate, requireMember, roles, type Access } from './storage/access.js';

const parse = (text: unknown) => JSON.parse(String(text));
type Mode = 'record' | 'manual' | 'adapter';
const LIMIT = 2048;
export const ListFilter = z.enum(['all', 'mine', 'reported', 'incoming', 'unassigned', 'archive']);
function authorizeWork(user: Principal, id: string) {
  ensure(!user.accessLimit || user.accessLimit.work === id, 'NOT_FOUND', 'Work unavailable', 404);
}
async function reviewerFor(tx: Connection, project: string, actor: string, work: string) {
  const reviewer = await requireMember(tx, project, actor);
  authorizeWork(reviewer, work);
  roles(reviewer, 'reviewer');
}
async function readWork(tx: Connection, p: string, id: string) {
  const [row] = await tx.rows('SELECT body FROM cx_works WHERE project=$1 AND work=$2', p, id);
  ensure(row, 'NOT_FOUND', 'Work unavailable', 404);
  const work = SavedWork.parse(parse(row.body));
  ensure(work.project === p && work.work === id, 'INCONSISTENT', 'Unexpected work identity', 500);
  const [event] = await tx.rows(
    'SELECT receipt FROM cx_log WHERE project=$1 AND work=$2 AND seq=$3',
    p,
    id,
    work.agreement.event,
  );
  const receipt = event && Receipt.parse(parse(event.receipt));
  ensure(
    receipt &&
      receipt.work === id &&
      receipt.agreement &&
      receipt.type === (work.rev === 1 ? 'open' : 'revise') &&
      digest(receipt.agreement) === digest(work.agreement),
    'INCONSISTENT',
    'The current result is not bound to its original revision receipt',
    500,
  );
  return work;
}
// A partial view can establish a failure or conflict but cannot certify a pass.
// Preserve one applicable witness per outcome plus wrong-build evidence in
// each cell (at most 256 * 4), then fill remaining space with recent records.
function boundedFindings(s: Snapshot): Finding[] {
  const checks = new Map(s.work.goal.checks.map((c) => [c.id, c]));
  const exclude = exclusionFor(s);
  const witnesses = new Map<string, Finding>();
  for (const f of s.findings) {
    const reason = exclude(f, checks.get(f.check)!);
    if (reason && reason !== 'wrong-components') continue;
    witnesses.set(f.combination + '/' + f.check + '/' + (reason ?? f.outcome), f);
  }
  const keep = new Set(witnesses.values());
  for (let i = s.findings.length - 1; i >= 0 && keep.size < LIMIT; i--) keep.add(s.findings[i]!);
  return s.findings.filter((f) => keep.has(f));
}
// Fetch small, independent streams together. Joining them to observation rows
// would multiply the evidence and corrupt the bounded read window.
const recordedDecision = z.strictObject({
  opinion: Opinion,
  at: z.int().positive(),
  by: Id,
  event: z.int().positive(),
  evidence: Hash,
});
async function snapshot(tx: Connection, w: Work, now: number): Promise<Snapshot> {
  const ref = [w.project, w.work, w.rev, w.candidate, w.window];
  const meta = await tx.rows(
    `SELECT 'issue' AS kind,seq,0 AS slot,body,id AS owner,NULL AS expires
       FROM cx_issues WHERE project=$1 AND work=$2
     UNION ALL
     SELECT 'candidate',0,0,body,author,NULL
       FROM cx_candidates WHERE project=$1 AND work=$2 AND rev=$3 AND id=$4
     UNION ALL
     SELECT 'decision',r.seq,r.slot,r.body,r.actor,m.expires
       FROM cx_reviews r JOIN cx_members m ON m.project=r.project AND m.actor=r.actor
       WHERE r.project=$1 AND r.work=$2 AND r.rev=$3 AND r.candidate=$4 AND r.window_id=$5
       AND m.active=1 AND m.epoch=r.epoch
     ORDER BY kind,seq,slot`,
    ...ref,
  );
  const s: Snapshot = {
    work: w,
    now,
    content: null,
    findings: [],
    issues: [],
    opinions: [],
    complete: true,
    revoked: new Set(),
  };
  for (const row of meta) {
    if (row.kind === 'candidate') {
      s.content = Candidate.parse(parse(row.body));
      ensure(
        row.owner === w.author && candidateId(s.content) === w.candidate,
        'INCONSISTENT',
        'Candidate content mismatch',
        500,
      );
    }
    if (row.kind === 'issue') {
      const issue = Feedback.parse(parse(row.body));
      ensure(
        issue.id === row.owner && issue.opened === row.seq,
        'INCONSISTENT',
        'Feedback identity mismatch',
        500,
      );
      s.issues.push(issue);
    }
  }
  if (w.reply) {
    const { event, by, at } = w.reply;
    const [row] = await tx.rows(
      'SELECT actor,body,receipt,hash FROM cx_log WHERE project=$1 AND work=$2 AND seq=$3',
      w.project,
      w.work,
      event,
    );
    ensure(row, 'INCONSISTENT', 'Missing answer', 500);
    const c = Command.parse(parse(row.body));
    const r = Receipt.parse(parse(row.receipt));
    ensure(
      c.type === 'reply' &&
        c.work === w.work &&
        c.expected + 1 === event &&
        c.rev === w.rev &&
        row.actor === by &&
        by === w.goal.executor &&
        event <= w.seq &&
        c.requestId === r.requestId &&
        r.type === c.type &&
        r.actor === by &&
        r.work === w.work &&
        r.at === at &&
        r.seq === event &&
        r.rev === w.rev &&
        !w.candidate &&
        !r.candidate &&
        matchesAnswer(w.agreement.scope, c.answer) &&
        row.hash === digest({ command: c, mode: 'record' }) &&
        w.reply.digest === digest(c.answer),
      'INCONSISTENT',
      'Answer does not match its revision and receipt',
      500,
    );
    s.answer = c.answer;
  }
  if (w.candidate === null) return s;
  ensure(s.content, 'INCONSISTENT', 'Missing candidate content', 500);
  const select = `SELECT o.seq,o.slot,o.body,o.producer,m.active,m.epoch AS live_epoch,o.epoch,m.expires
    FROM cx_observations o LEFT JOIN cx_members m ON o.project=m.project AND m.actor=o.producer
    WHERE o.project=$1 AND o.work=$2 AND o.rev=$3 AND o.candidate=$4 AND o.window_id=$5`;
  const observations = await tx.rows(select + ' ORDER BY o.seq,o.slot LIMIT $6', ...ref, LIMIT + 1);
  s.complete = observations.length <= LIMIT;
  if (!s.complete) {
    // Keep the overflow row itself. A reverse primary-key scan also covers
    // recent observations without reading an unbounded middle or sorting JSON.
    const edge = observations[LIMIT]!;
    const tail = await tx.rows(
      select + ' AND (o.seq,o.slot)>($6,$7) ORDER BY o.seq DESC,o.slot DESC LIMIT $8',
      ...ref,
      Number(edge.seq),
      Number(edge.slot),
      LIMIT - 1,
    );
    observations.push(...tail.reverse());
  }
  for (const row of observations) {
    const f = Finding.parse(parse(row.body));
    ensure(
      f.event === row.seq &&
        f.producer === row.producer &&
        f.rev === w.rev &&
        f.window === w.window &&
        f.candidate === w.candidate,
      'INCONSISTENT',
      'Observation identity mismatch',
      500,
    );
    if (
      row.active !== 1 ||
      row.epoch !== row.live_epoch ||
      (row.expires && Number(row.expires) <= Date.now())
    )
      s.revoked.add(f.producer + '/' + f.event);
    s.findings.push(f);
  }
  if (!s.complete) s.findings = boundedFindings(s);
  // Do the expiry check after loading the facts, even though the votes were
  // fetched earlier. A large page must not extend a temporary grant.
  for (const row of meta) {
    if (row.kind !== 'decision' || (row.expires !== null && !(Number(row.expires) > Date.now())))
      continue;
    const decision = recordedDecision.parse(parse(row.body));
    ensure(
      decision.event === row.seq && decision.by === row.owner,
      'INCONSISTENT',
      'Review identity mismatch',
      500,
    );
    s.opinions.push(decision);
  }
  return s;
}

async function validateGoal(tx: Connection, u: Principal, goal: Goal, shared: boolean, id: string) {
  if (shared) ensure(goal.independent, 'INDEPENDENCE', 'Shared work requires independent review');
  roles(await requireMember(tx, u.project, goal.executor), 'contributor');
  if (goal.reviewer) await reviewerFor(tx, u.project, goal.reviewer, id);
  await verifyRegressions(tx, u, goal, shared, id);
}
function requestRecords(tx: Connection, u: Principal, request: string) {
  return tx.rows(
    'SELECT request,reserved,work,hash,receipt FROM cx_log WHERE project=$1 AND actor=$2 AND (request=$3 OR reserved=$3)',
    u.project,
    u.actor,
    request,
  );
}
async function initialWork(
  tx: Connection,
  u: Principal,
  command: Extract<Command, { type: 'open' }>,
  shared: boolean,
  now: number,
): Promise<Work> {
  roles(u, 'contributor');
  await validateGoal(tx, u, command.goal, shared, command.work);
  return {
    project: u.project,
    work: command.work,
    createdBy: u.actor,
    seq: 1,
    rev: 1,
    goal: command.goal,
    agreement: agree(u.project, command.work, 1, 1, command.goal),
    assigned: command.goal.reviewer,
    assignment: 1,
    window: 1,
    candidate: null,
    author: null,
    archived: false,
    updatedAt: now,
    windowOpened: now,
    pending: null,
  };
}
function inScope(w: Work, c: { combination: string; check: string }) {
  ensure(
    w.goal.combinations.some((g) => g.id === c.combination && g.checks.includes(c.check)),
    'WRONG_SCOPE',
    'The check is outside this combination',
    409,
  );
}
function requireExecutor(w: Work, u: Principal) {
  roles(u, 'contributor');
  ensure(
    w.goal.executor === u.actor,
    'ASSIGNMENT',
    'Only the assigned executor can perform this action',
    403,
  );
}
// A command admits at most 256 rows. Only slot and parameter numbers are
// generated. Actor, target and JSON stay bound and share the receipt transaction.
async function writeSlots(
  tx: Connection,
  stream: 'observations' | 'reviews',
  work: Work,
  user: Principal,
  bodies: string[],
) {
  const insert =
    stream === 'observations'
      ? 'INSERT INTO cx_observations(project,work,rev,candidate,window_id,seq,slot,producer,epoch,body) VALUES'
      : 'INSERT INTO cx_reviews(project,work,rev,candidate,window_id,seq,slot,actor,epoch,body) VALUES';
  const tuples = bodies.map(
    (_, slot) => '($1,$2,$3,$4,$5,$6,' + slot + ',$7,$8,$' + (slot + 9) + ')',
  );
  const written = await tx.run(
    insert + tuples.join(','),
    work.project,
    work.work,
    work.rev,
    work.candidate,
    work.window,
    work.seq,
    user.actor,
    user.epoch,
    ...bodies,
  );
  ensure(written === bodies.length, 'INCONSISTENT', 'Incomplete ' + stream + ' batch', 500);
}
export class Workspace {
  assertLocalScope(scope: string) {
    ensure(
      this.personal && this.db instanceof LocalDatabase,
      'ROLE',
      'Use the original private workspace',
      403,
    );
    this.db.assertLocation(scope);
  }
  get personal() {
    return this.access.mode === 'personal';
  }
  constructor(
    private db: Database,
    readonly project: string,
    private access: Access,
    private clock: () => number = Date.now,
  ) {
    Id.parse(project);
  }
  private transaction<T>(
    write: boolean,
    run: (tx: Connection, u: Principal) => Promise<T>,
    scope?: WriteScope,
  ) {
    return this.db.transact(
      this.project,
      write,
      async (tx) => {
        const u = await authenticate(tx, this.project, this.access);
        if (scope) authorizeWork(u, scope.work);
        const result = await run(tx, u);
        ensure(
          (!u.accessLimit || Date.now() < u.accessLimit.expiresAt) &&
            (!u.projectExpiresAt || Date.now() < u.projectExpiresAt),
          'UNAVAILABLE',
          'Permission expired',
          403,
        );
        return result;
      },
      scope,
    );
  }
  me() {
    return this.transaction(false, async (_tx, u) => u);
  }
  current(id: string) {
    Id.parse(id);
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      const work = await readWork(tx, u.project, id);
      ensure(
        work.work === id && work.project === u.project,
        'INCONSISTENT',
        'Unexpected work identity',
        500,
      );
      return work;
    });
  }
  result(id: string) {
    Id.parse(id);
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      return this.readResult(tx, u, await readWork(tx, u.project, id), this.clock());
    });
  }
  private async readResult(tx: Connection, u: Principal, w: Work, now: number) {
    const s = await snapshot(tx, w, now);
    return { ...evaluate(s, u), ...(await listArtifacts(tx, s.work, u, !this.personal)) };
  }
  // An opening preview reserves neither identity and grants no authority to run.
  // The actual open still checks membership and uniqueness in a write transaction.
  async previewOpen(input: unknown): Promise<Result> {
    ensure(
      this.personal && this.db instanceof LocalDatabase,
      'ROLE',
      'Use a local personal workspace to preview a new work item',
      403,
    );
    const c = Command.parse(input);
    ensure(c.type === 'open' && !('content' in c), 'INPUT', 'Expected a new goal without a build');
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, c.work);
      const prior = await requestRecords(tx, u, c.requestId);
      ensure(!prior.length, 'REQUEST_REUSED', 'Check the original request before continuing', 409);
      const existing = await tx.rows(
        'SELECT 1 FROM cx_works WHERE project=$1 AND work=$2',
        u.project,
        c.work,
      );
      ensure(!existing.length, 'EXISTS', 'Work ID already exists', 409);
      const now = this.clock();
      const w = await initialWork(tx, u, c, false, now);
      return this.readResult(tx, u, w, now);
    });
  }
  attention({ limit = 8, after = '' }: { limit?: number; after?: string } = {}) {
    return this.transaction(false, (tx, user) =>
      attention(tx, user, limit, after, async (work) => {
        // A retained assignment is safer than hiding work behind a stale
        // decision. Don't pull an unbounded review or feedback history into
        // the inbox. Only a complete, current evaluation may hide it.
        const overflow = await tx.rows(
          `SELECT 1 AS overflow WHERE
             EXISTS (SELECT 1 FROM cx_issues WHERE project=$1 AND work=$2 LIMIT 1 OFFSET 256)
             OR EXISTS (SELECT 1 FROM cx_reviews
               WHERE project=$1 AND work=$2 AND rev=$3 AND candidate=$4 AND window_id=$5
               LIMIT 1 OFFSET 256)
             OR EXISTS (SELECT 1 FROM cx_observations
               WHERE project=$1 AND work=$2 AND rev=$3 AND candidate=$4 AND window_id=$5
               LIMIT 1 OFFSET ${LIMIT})`,
          work.project,
          work.work,
          work.rev,
          work.candidate,
          work.window,
        );
        if (overflow.length) return false;
        const state = await snapshot(tx, work, this.clock());
        if (!state.complete) return false;
        const view = evaluate(state, user);
        return (
          view.mayReview &&
          view.cells.every((c) => c.criterion.category === 'explore' || c.opinion !== undefined)
        );
      }),
    );
  }
  list({
    limit = 40,
    after = '',
    filter = 'all',
  }: { limit?: number; after?: string; filter?: z.infer<typeof ListFilter> } = {}) {
    z.int().positive().max(100).parse(limit);
    ListFilter.parse(filter);
    const [time, id] = after
      ? z
          .tuple([z.string().regex(/^\d{16}$/), Id])
          .parse(parse(Buffer.from(after, 'base64url').toString()))
      : ['9999999999999999', ''];
    return this.transaction(false, async (tx, u) => {
      const args = [u.project, filter === 'archive' ? 1 : 0, time, id, limit + 1];
      let where =
        filter === 'mine'
          ? ' AND assigned=$6'
          : filter === 'unassigned'
            ? ' AND assigned IS NULL'
            : '';
      if (filter === 'mine') args.push(u.actor);
      if (filter === 'reported' || filter === 'incoming') {
        ensure(
          tx.dialect === 'sqlite' || tx.dialect === 'postgres',
          'UNSUPPORTED',
          'This database does not support filtering open feedback',
        );
        // Open feedback survives a new delivery or a change of executor. Only the
        // reporter is historical. Assignment here names the reviewer, not the executor.
        const postgres = tx.dialect === 'postgres';
        const open = postgres
          ? "json_typeof(i.body::json->'resolved')='null'"
          : "json_type(i.body,'$.resolved')='null'";
        const reporter = postgres
          ? "i.body::json->>'reporter'"
          : "json_extract(i.body,'$.reporter')";
        const executor = postgres
          ? "cx_works.body::json->'goal'->>'executor'"
          : "json_extract(cx_works.body,'$.goal.executor')";
        where += ` AND EXISTS (SELECT 1 FROM cx_issues i
          WHERE i.project=cx_works.project AND i.work=cx_works.work AND ${open}
          AND ${filter === 'reported' ? reporter : executor}=$6)`;
        args.push(u.actor);
      }
      if (u.accessLimit) where += ' AND work=$' + args.push(u.accessLimit.work);
      const rows = await tx.rows(
        `SELECT body,updated,work FROM cx_works WHERE project=$1 AND archived=$2 AND
        (updated<$3 OR (updated=$3 AND work>$4))` +
          where +
          ' ORDER BY updated DESC,work LIMIT $5',
        ...args,
      );
      const last = rows[limit - 1];
      return {
        items: rows.slice(0, limit).map((r) => SavedWork.parse(parse(r.body))),
        next:
          rows.length > limit && last
            ? Buffer.from(JSON.stringify([last.updated, last.work])).toString('base64url')
            : null,
      };
    });
  }
  history(id: string, after = 0) {
    Id.parse(id);
    z.int().nonnegative().parse(after);
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      const w = await readWork(tx, u.project, id);
      const rows = await tx.rows(
        'SELECT receipt,body FROM cx_log WHERE project=$1 AND work=$2 AND seq>$3 ORDER BY seq LIMIT 51',
        u.project,
        id,
        after,
      );
      const items = rows.slice(0, 50).map((r) => ({
        receipt: Receipt.parse(parse(r.receipt)),
        command: RecordedCommand.parse(parse(r.body)),
      }));
      ensure(
        items.every(({ command, receipt }, i) =>
          matchesHistory(u.project, id, after + i + 1, command, receipt),
        ),
        'INCONSISTENT',
        'A history item does not match the recorded work',
        500,
      );
      return { watermark: w.seq, items, next: rows.length > 50 ? items.at(-1)!.receipt.seq : null };
    });
  }
  feedback(id: string, issue: string) {
    Id.parse(id);
    Id.parse(issue);
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      return historicalRetest(tx, u.project, id, issue);
    });
  }
  edition(id: string, sequence: number) {
    Id.parse(id);
    z.int().positive().parse(sequence);
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      const [row] = await tx.rows(
        'SELECT receipt FROM cx_log WHERE project=$1 AND work=$2 AND seq=$3',
        u.project,
        id,
        sequence,
      );
      ensure(row, 'NOT_FOUND', 'Unknown version', 404);
      const receipt = Receipt.parse(parse(row.receipt));
      ensure(
        receipt.candidate && receipt.work === id && sequence === receipt.seq,
        'NOT_FOUND',
        'No delivery on that version',
        404,
      );
      const [candidate] = await tx.rows(
        'SELECT body,author FROM cx_candidates WHERE project=$1 AND work=$2 AND rev=$3 AND id=$4',
        u.project,
        id,
        receipt.rev,
        receipt.candidate,
      );
      ensure(candidate, 'INCONSISTENT', 'Missing delivery', 500);
      const content = Candidate.parse(parse(candidate.body));
      ensure(candidateId(content) === receipt.candidate, 'INCONSISTENT', 'Incorrect delivery', 500);
      return { project: u.project, receipt, content, author: Id.parse(candidate.author) };
    });
  }
  receipt(requestId: string) {
    Id.parse(requestId);
    return this.transaction(false, async (tx, u) => {
      const [row] = await tx.rows(
        'SELECT receipt FROM cx_log WHERE project=$1 AND actor=$2 AND request=$3',
        u.project,
        u.actor,
        requestId,
      );
      ensure(row, 'NOT_FOUND', 'Request not recorded', 404);
      const receipt = Receipt.parse(parse(row.receipt));
      authorizeWork(u, receipt.work);
      return receipt;
    });
  }
  async artifact(id: string, seq: number) {
    ensure(!this.personal, 'SCOPE', 'A shared workspace is required');
    Id.parse(id);
    z.int().positive().parse(seq);
    const data = await this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      return readArtifact(tx, await readWork(tx, u.project, id), u, seq);
    });
    // Validate the grant and attachment again on a fresh snapshot after reading the body.
    return this.transaction(false, async (tx, u) => {
      authorizeWork(u, id);
      const current = await visibleArtifact(tx, await readWork(tx, u.project, id), u, seq);
      ensure(
        digest(current) === digest(data.info) && current.expiresAt > Date.now(),
        'NOT_FOUND',
        'File not available',
        404,
      );
      return data;
    });
  }
  async attach(input: unknown, content: string) {
    ensure(!this.personal, 'SCOPE', 'A shared workspace is required');
    const c = Command.parse(input);
    ensure(c.type === 'attach', 'INVALID', 'Expected a file upload');
    verifyBytes(c, content);
    return this.write(c, 'record', content);
  }
  async apply(input: unknown) {
    const c = Command.parse(input);
    ensure(c.type !== 'attach', 'FORBIDDEN', 'Use the explicit file upload operation', 403);
    ensure(c.type !== 'detach' || !this.personal, 'SCOPE', 'A shared workspace is required');
    ensure(
      c.type !== 'reserve',
      'FORBIDDEN',
      'Only a verifier adapter can start an observation',
      403,
    );
    return this.write(c, 'record');
  }
  async reserveProbe(input: unknown) {
    const c = Command.parse(input);
    ensure(c.type === 'reserve', 'INVALID', 'Expected a verification reservation');
    return this.write(c, 'adapter');
  }
  async observe(input: unknown, mode: 'manual' | 'adapter') {
    const c = Command.parse(input);
    ensure(c.type === 'record', 'INVALID_OBSERVATION', 'An observation command is required');
    return this.write(c, mode);
  }
  private write(c: Command, mode: Mode, content?: string) {
    const hash = digest({ command: c, mode });
    return this.transaction(
      true,
      async (tx, u) => {
        const project = u.project,
          id = c.work,
          actor = u.actor;
        // A completed probe has both a reservation and a final receipt. Resolve
        // them in one snapshot, giving the final receipt priority in either order.
        const records = await requestRecords(tx, u, c.requestId);
        const previous = records.find((row) => row.request === c.requestId);
        if (previous) {
          const savedReceipt = Receipt.parse(parse(previous.receipt));
          authorizeWork(u, savedReceipt.work);
          ensure(
            c.type !== 'reserve',
            'ALREADY_STARTED',
            'This verification was already started. Check the original operation',
            409,
          );
          ensure(
            previous.hash === hash,
            'REQUEST_REUSED',
            'Request ID belongs to another operation',
            409,
          );
          return savedReceipt;
        }
        const reserved = records.find((row) => row.reserved === c.requestId);
        if (reserved)
          ensure(
            c.type === 'record' && mode === 'adapter' && reserved.work === id,
            'REQUEST_REUSED',
            'This ID belongs to a reserved operation',
            409,
          );
        const now = this.clock();
        let w: Work;
        let retest: Receipt['retest'];
        if (c.type === 'open') {
          w = await initialWork(tx, u, c, !this.personal, now);
          if (c.content) {
            requireExecutor(w, u);
            ensure(
              w.agreement.scope.outcome === 'delivery',
              'FINISH',
              'A restricted request does not accept a candidate',
              409,
            );
            w.candidate = candidateId(c.content);
            w.author = actor;
            await tx.run(
              'INSERT INTO cx_candidates(project,work,rev,id,author,body) VALUES($1,$2,1,$3,$4,$5)',
              project,
              id,
              w.candidate,
              actor,
              JSON.stringify(c.content),
            );
          }
          const n = await tx.run(
            `INSERT INTO cx_works(project,work,seq,updated,assigned,archived,body) VALUES($1,$2,1,$3,$4,0,$5) ON CONFLICT DO NOTHING`,
            project,
            id,
            String(now).padStart(16, '0'),
            w.assigned,
            JSON.stringify(w),
          );
          ensure(n === 1, 'EXISTS', 'Work ID already exists', 409);
        } else {
          const original = await readWork(tx, project, id);
          ensure(
            original.seq === c.expected,
            'STALE',
            'Work changed. Re-read before submitting',
            409,
          );
          ensure(
            original.archived === (c.type === 'reopen'),
            'STATE',
            'That action is not available for this work',
            409,
          );
          if ('rev' in c) ensure(original.rev === c.rev, 'WRONG_REVISION', 'Goal changed', 409);
          const delivery = deliveredCandidate(c);
          if ('candidate' in c)
            ensure(
              delivery
                ? c.candidate === candidateId(delivery) && c.window === 1
                : original.candidate === c.candidate && original.window === c.window,
              'WRONG_TARGET',
              'Candidate or observation window changed',
              409,
            );
          if (reserved)
            ensure(
              original.pending?.id === c.requestId,
              'REQUEST_REUSED',
              'The reserved operation is closed',
              409,
            );
          if (original.pending) {
            const p = original.pending;
            const completing =
              c.type === 'record' &&
              mode === 'adapter' &&
              actor === p.actor &&
              u.epoch === p.epoch &&
              c.requestId === p.id;
            ensure(
              c.type === 'reconcile' || c.type === 'detach' || completing,
              'PENDING',
              'Check the original pending operation before making more changes',
              409,
            );
          }
          if (
            delivery ||
            c.type === 'reserve' ||
            c.type === 'restart' ||
            c.type === 'attach' ||
            c.type === 'review'
          ) {
            ensure(
              original.agreement.scope.outcome === 'delivery',
              'FINISH',
              'Return a scoped answer instead of a build or verification',
              409,
            );
          }
          w = { ...original, seq: original.seq + 1, updatedAt: now };
          if (delivery) {
            requireExecutor(w, u);
            if (c.type === 'deliver' && c.returnRef)
              readReturn(original, { kind: 'clinx-return', ...c.returnRef, content: delivery });
            const candidate = candidateId(delivery);
            const added = await tx.run(
              'INSERT INTO cx_candidates(project,work,rev,id,author,body) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
              project,
              id,
              w.rev,
              candidate,
              actor,
              JSON.stringify(delivery),
            );
            ensure(
              added === 1,
              'SAME_CONTENT',
              'This content was already delivered for this goal. Start another observation window to retest',
              409,
            );
            delete w.previewUpdate;
            w.candidate = candidate;
            w.author = actor;
            w.window = 1;
            w.windowOpened = now;
          }
          // Prior files disappear only if the whole transaction, including any upload, commits.
          if (delivery || c.type === 'archive' || c.type === 'revise') {
            await tx.run('DELETE FROM cx_files WHERE project=$1 AND work=$2', project, id);
          }
          switch (c.type) {
            case 'reply':
              requireExecutor(w, u);
              ensure(
                !w.goal.pendingRule && !w.candidate && matchesAnswer(w.agreement.scope, c.answer),
                'FINISH',
                'Answer type does not match this request',
                409,
              );
              w.reply = { event: w.seq, by: actor, at: now, digest: digest(c.answer) };
              break;
            case 'deliver':
              break;
            case 'attach':
              ensure(content, 'INVALID', 'Missing file');
              await publishArtifact(tx, w, u, c, content);
              break;
            case 'detach':
              await withdrawArtifact(tx, w, u, c);
              break;
            case 'archive':
            case 'reopen':
              roles(u, 'contributor', 'owner');
              ensure(
                actor === w.createdBy || u.roles.includes('owner'),
                'ASSIGNMENT',
                'Only the requester or owner can archive work',
                403,
              );
              w.archived = c.type === 'archive';
              break;
            case 'revise':
              roles(u, 'contributor', 'owner');
              ensure(
                actor === w.createdBy || u.roles.includes('owner'),
                'ASSIGNMENT',
                'Only the requester or owner can change scope',
                403,
              );
              await validateGoal(tx, u, c.goal, this.access.mode === 'team', id);
              for (const row of await tx.rows(
                'SELECT body FROM cx_issues WHERE project=$1 AND work=$2',
                project,
                id,
              )) {
                const issue = Feedback.parse(parse(row.body));
                if (issue.resolved) continue;
                function affected(g: Goal) {
                  const group = g.combinations.find(
                    (x) => x.id === issue.combination && x.checks.includes(issue.check),
                  );
                  const check = g.checks.find((x) => x.id === issue.check);
                  if (!group || !check) return null;
                  const { origin: _origin, ...criterion } = check;
                  return digest({
                    criterion,
                    environment: group.environment,
                    consumer: group.consumer,
                    data: group.data,
                  });
                }
                const originalCriterion = affected(w.goal);
                ensure(
                  originalCriterion !== null &&
                    originalCriterion === affected(c.goal) &&
                    sameCheckOrigin(w.goal, c.goal, issue.check),
                  'DISPUTED',
                  'Retest or explicitly withdraw the affected feedback before changing its criterion or consumer',
                  409,
                );
              }
              delete w.previewUpdate;
              delete w.reply;
              w = {
                ...w,
                rev: w.rev + 1,
                goal: c.goal,
                agreement: agree(project, id, w.rev + 1, w.seq, c.goal),
                assigned: c.goal.reviewer,
                window: 1,
                candidate: null,
                author: null,
              };
              break;
            case 'claim':
              roles(u, 'reviewer');
              ensure(!w.assigned, 'ASSIGNED', 'Already assigned', 409);
              ensure(
                !w.goal.independent || w.goal.executor !== actor,
                'INDEPENDENCE',
                'Independent reviewer required',
                403,
              );
              w.assigned = actor;
              w.assignment = w.seq;
              break;
            case 'assign':
              ensure(this.access.mode === 'team', 'PERSONAL', 'Only shared work can be reassigned');
              ensure(
                u.roles.includes('owner') ||
                  (u.roles.includes('contributor') && actor === w.createdBy) ||
                  (u.roles.includes('reviewer') && actor === w.assigned),
                'ASSIGNMENT',
                'Only the owner, requester or assigned reviewer can hand over a review',
                403,
              );
              ensure(
                c.reviewer !== w.assigned,
                'ASSIGNMENT',
                'This assignment has not changed',
                409,
              );
              if (c.reviewer) {
                await reviewerFor(tx, project, c.reviewer, id);
                ensure(
                  !w.goal.independent || c.reviewer !== w.goal.executor,
                  'INDEPENDENCE',
                  'Independent reviewer required',
                  403,
                );
              }
              w.assigned = c.reviewer;
              w.assignment = w.seq;
              break;
            case 'restart':
              roles(u, 'verifier', 'reviewer');
              ensure(
                !w.goal.independent || actor !== w.author,
                'INDEPENDENCE',
                'The author cannot reset independent checks',
                403,
              );
              w.window++;
              w.windowOpened = now;
              if (c.preview !== undefined)
                w.previewUpdate = { url: c.preview, by: actor, event: w.seq };
              break;
            case 'reserve': {
              roles(u, 'verifier');
              ensure(
                mode === 'adapter' && (!w.goal.independent || actor !== w.author),
                'INDEPENDENCE',
                'Independent verifier required',
                403,
              );
              const [used] = await tx.rows(
                'SELECT actor FROM cx_log WHERE project=$1 AND actor=$2 AND (request=$3 OR reserved=$3)',
                project,
                actor,
                c.operation,
              );
              ensure(
                !used && c.operation !== c.requestId,
                'REQUEST_REUSED',
                'This operation already has a receipt',
                409,
              );
              w.pending = { id: c.operation, actor, epoch: u.epoch, approval: c.approval, at: now };
              break;
            }
            case 'reconcile': {
              ensure(
                w.pending && w.pending.id === c.operation,
                'STALE',
                'The operation is no longer pending',
                409,
              );
              ensure(
                (w.pending.actor === actor && u.roles.includes('verifier')) ||
                  u.roles.includes('owner'),
                'FORBIDDEN',
                'Only the verifier or project owner can reconcile an operation',
                403,
              );
              w.pending = null;
              w.window++;
              w.windowOpened = now;
              break;
            }
            case 'record': {
              ensure(
                !c.items.some((item) => item.consumer) ||
                  (mode === 'adapter' && w.pending?.id === c.requestId),
                'METHOD',
                'Browser details require a reserved automated observation',
              );
              w.pending = null;
              if (mode === 'adapter') roles(u, 'verifier');
              else if (mode === 'manual') roles(u, 'reviewer');
              else roles(u, 'contributor', 'reviewer', 'verifier');
              ensure(
                mode === 'record' || !w.goal.independent || w.author !== actor,
                'INDEPENDENCE',
                'The author cannot verify independent work',
                403,
              );
              const policy = goalId(w);
              const bodies = c.items.map((item) => {
                inScope(w, item);
                ensure(
                  mode === 'manual' || item.operator === undefined,
                  'OPERATOR',
                  'Only a review can carry a declared operator',
                );
                ensure(item.observedAt <= now, 'FUTURE', 'Observation is dated in the future');
                const fact: Finding = {
                  ...item,
                  method: mode === 'record' ? 'note' : mode === 'manual' ? 'review' : 'automated',
                  producer: actor,
                  event: w.seq,
                  rev: w.rev,
                  candidate: c.candidate,
                  window: w.window,
                  policy,
                };
                return JSON.stringify(fact);
              });
              await writeSlots(tx, 'observations', w, u, bodies);
              break;
            }
            case 'feedback': {
              roles(u, 'contributor', 'reviewer', 'verifier');
              inScope(w, c.issue);
              const scene = c.issue.reproduction?.scene;
              if (scene) {
                ensure(
                  !this.personal,
                  'SCOPE',
                  'Only a shared delivery can supply an interactive scene',
                );
                const info = await visibleArtifact(tx, w, u, scene.event);
                ensure(
                  info.format === 'html' &&
                    info.artifact === scene.artifact &&
                    info.component === scene.component &&
                    info.candidate === c.candidate &&
                    info.rev === c.rev,
                  'ARTIFACT_MISMATCH',
                  'Review the current HTML delivery before reporting',
                  409,
                );
              }
              const issue: Feedback = {
                ...c.issue,
                id: newId(),
                reporter: actor,
                candidate: c.candidate,
                rev: w.rev,
                opened: w.seq,
                openedAt: now,
                resolved: null,
              };
              await tx.run(
                'INSERT INTO cx_issues(project,work,id,seq,body) VALUES($1,$2,$3,$4,$5)',
                project,
                id,
                issue.id,
                w.seq,
                JSON.stringify(issue),
              );
              break;
            }
            case 'withdraw':
            case 'close':
            case 'review': {
              const result = evaluate(await snapshot(tx, original, now), u);
              ensure(
                c.evidence === result.evidence,
                'STALE_EVIDENCE',
                'Recheck the current evidence',
                409,
              );
              if (c.type === 'close' || c.type === 'withdraw') {
                roles(u, 'contributor', 'reviewer', 'verifier');
                const currentIssue = result.issues.find((i) => i.id === c.issueId);
                ensure(
                  currentIssue && !currentIssue.resolved,
                  'ISSUE',
                  'No such open feedback',
                  409,
                );
                const { retest: witness, ...issue } = currentIssue;
                ensure(
                  issue.reporter === actor || result.mayReview,
                  'ASSIGNMENT',
                  'Feedback belongs to another reviewer',
                  403,
                );
                ensure(
                  !w.goal.independent || actor !== w.author,
                  'INDEPENDENCE',
                  'Independent confirmation required',
                  403,
                );
                if (c.type === 'close') {
                  ensure(
                    witness.state === 'ready' &&
                      witness.candidate === c.candidate &&
                      witness.event &&
                      witness.finding,
                    'RETEST',
                    'Reproduce and verify the reported check after feedback before closing',
                    409,
                  );
                  retest = { event: witness.event, finding: witness.finding };
                  ensure(
                    matchesConfirmation(issue, c.confirmed, retest),
                    'CONFIRM_RETEST',
                    'Review the recorded steps against the latest matching observation and confirm its event and finding',
                    409,
                  );
                }
                issue.resolved = {
                  kind: c.type === 'close' ? 'verified' : 'withdrawn',
                  by: actor,
                  on: c.candidate,
                  reason: c.reason,
                  event: w.seq,
                };
                await tx.run(
                  'UPDATE cx_issues SET body=$1 WHERE project=$2 AND work=$3 AND id=$4',
                  JSON.stringify(issue),
                  project,
                  id,
                  issue.id,
                );
                break;
              }
              ensure(result.mayReview, 'ASSIGNMENT', 'Only the assigned reviewer can decide', 403);
              const seen = new Set<string>();
              const votes = c.opinions.map((opinion) => {
                inScope(w, opinion);
                const k = opinion.combination + '/' + opinion.check;
                ensure(!seen.has(k), 'DUPLICATE', 'One decision per item');
                seen.add(k);
                const item = result.cells.find(
                  (t) => t.check === opinion.check && t.combination === opinion.combination,
                );
                ensure(
                  item && opinion.cellEvidence === item.cellEvidence,
                  'STALE_EVIDENCE',
                  'Recheck the evidence for ' + k + ' and use its current cellEvidence if present',
                  409,
                );
                if (opinion.stance === 'accept') {
                  ensure(
                    !w.goal.pendingRule,
                    'RULE_PENDING',
                    '先确认规则，或在目标修订中标明该问题不适用。',
                    409,
                  );
                  ensure(
                    result.complete &&
                      item.state === 'pass' &&
                      !result.issues.some((q) => !q.resolved),
                    'MISSING_EVIDENCE',
                    'Acceptance requires complete passing evidence and closed feedback',
                    409,
                  );
                }
                const d: Decision = {
                  opinion,
                  at: now,
                  by: actor,
                  event: w.seq,
                  evidence: result.evidence,
                };
                return JSON.stringify(d);
              });
              await writeSlots(tx, 'reviews', w, u, votes);
              break;
            }
          }
          const saved = await tx.run(
            'UPDATE cx_works SET seq=$1,updated=$2,assigned=$3,archived=$4,body=$5 WHERE project=$6 AND work=$7 AND seq=$8',
            w.seq,
            String(now).padStart(16, '0'),
            w.assigned,
            w.archived ? 1 : 0,
            JSON.stringify(w),
            project,
            id,
            original.seq,
          );
          ensure(saved === 1, 'STALE', 'Work changed', 409);
        }
        const receipt: Receipt = {
          requestId: c.requestId,
          work: id,
          actor,
          epoch: u.epoch,
          ...(retest ? { retest } : {}),
          ...(c.type === 'open' || c.type === 'revise' ? { agreement: w.agreement } : {}),
          seq: w.seq,
          rev: w.rev,
          candidate: w.candidate,
          window: w.window,
          at: now,
          type: c.type,
        };
        await tx.run(
          'INSERT INTO cx_log(project,work,seq,actor,request,hash,receipt,body,reserved) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          project,
          id,
          w.seq,
          actor,
          c.requestId,
          hash,
          JSON.stringify(receipt),
          JSON.stringify(c),
          c.type === 'reserve' ? c.operation : null,
        );
        return receipt;
      },
      { work: c.work, requests: c.type === 'reserve' ? [c.requestId, c.operation] : [c.requestId] },
    );
  }
}
