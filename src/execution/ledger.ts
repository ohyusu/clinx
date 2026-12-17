import { bindIdentity, checkLedgerFile, verifyIdentity } from '../storage/identity.js';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  hash,
  hostIdentifier,
  key,
  type ExecutionResult,
  type ExecutionSummary,
  type Request,
  type Question,
} from './model.js';

const leaseMs = 10_000;
type Row = {
  seq: number;
  record: string;
  owner: string;
  request: string;
  heartbeat: number;
  locks: string;
};
function validateLocal(path: string, directory = false) {
  const st = lstatSync(path);
  if (
    st.uid !== process.getuid?.() ||
    (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
    st.mode & 0o077
  )
    throw Error('Execution storage must be private and owned by this user');
}
function open(scope: string, create: boolean) {
  const root = resolve(scope),
    dir = join(root, 'execution'),
    file = join(dir, 'operations.sqlite');
  if (create && lstatSync(join(root, '.clinx-recovery'), { throwIfNoEntry: false }))
    throw Error('Recovered execution records are sealed');
  if (!existsSync(root) && !create) return null;
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  const rs = lstatSync(root);
  if (!rs.isDirectory() || rs.uid !== process.getuid?.() || rs.mode & 0o022)
    throw Error('Untrusted state directory');
  checkLedgerFile(root, 'execution');
  if (!existsSync(dir) && !create) return null;
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  validateLocal(dir, true);
  if (realpathSync(dir) !== join(realpathSync(root), 'execution'))
    throw Error('Unexpected state binding');
  if (!existsSync(file)) {
    if (!create) return null;
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  validateLocal(file);
  for (const suffix of ['-journal', '-wal', '-shm']) {
    try {
      validateLocal(file + suffix);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  const db = new DatabaseSync(file, { readOnly: !create, allowExtension: false });
  try {
    db.exec('PRAGMA busy_timeout=2500; PRAGMA trusted_schema=OFF');
    if (create) bindIdentity(db, root, 'execution');
    else verifyIdentity(db, root, 'execution');
    if (create)
      db.exec(`
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS runs (
        seq INTEGER PRIMARY KEY, work TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
        request TEXT NOT NULL, record TEXT NOT NULL, locks TEXT NOT NULL, heartbeat INTEGER NOT NULL,
        active INTEGER NOT NULL, state TEXT NOT NULL, UNIQUE(work,id));
      CREATE INDEX IF NOT EXISTS run_work ON runs(work, seq);
      CREATE INDEX IF NOT EXISTS run_active ON runs(active);
      CREATE TABLE IF NOT EXISTS history (
        seq INTEGER PRIMARY KEY, run INTEGER NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL, question TEXT, decision TEXT);
      CREATE INDEX IF NOT EXISTS by_run ON history(run,seq);
      CREATE TABLE IF NOT EXISTS answers (
        seq INTEGER PRIMARY KEY, run INTEGER NOT NULL, digest TEXT NOT NULL, response TEXT NOT NULL,
        saved INTEGER NOT NULL, claimed INTEGER, UNIQUE(run,digest));`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function get(db: DatabaseSync, workId: string, id: string) {
  return db
    .prepare('SELECT * FROM runs WHERE work=? AND id=?')
    .get(key.parse(workId), key.parse(id)) as Row | undefined;
}
function view(row: Row, now = Date.now()): ExecutionResult {
  const record = JSON.parse(row.record) as ExecutionResult;
  if ((record.state === 'running' || record.state === 'waiting') && now - row.heartbeat > leaseMs) {
    record.state = 'unknown';
    record.reason =
      'Execution heartbeat expired. Verify the original process and any external effects before releasing its resources.';
  }
  return record;
}
export function executionStatus(scope: string, workId: string, id: string): ExecutionResult | null {
  const db = open(scope, false);
  if (!db) return null;
  try {
    const row = get(db, workId, id);
    return row ? view(row) : null;
  } finally {
    db.close();
  }
}
// No lease or writable connection for history inspection. An absent ledger
// must stay absent. Never infer a session from another run on the same work.
export function readCodexReference(
  scope: string,
  workId: string,
  id: string,
  digest: string,
  requestDigest?: string,
) {
  const db = open(scope, false);
  try {
    if (!db) throw Error('No original Codex turn reference to query');
    if (
      lstatSync(join(scope, '.clinx-recovery'), { throwIfNoEntry: false }) ||
      lstatSync(join(scope, 'execution', '.clinx-recovery'), { throwIfNoEntry: false })
    )
      throw Error('Recovered execution records are sealed');
    const row = get(db, workId, id);
    if (!row) throw Error('No original Codex turn reference to query');
    const record = view(row);
    if (
      record.workId !== workId ||
      record.id !== id ||
      record.digest !== digest ||
      (requestDigest !== undefined && row.request !== requestDigest)
    )
      throw Error('Execution identity mismatch');
    if (record.host !== 'codex' || !record.session || !record.turn)
      throw Error('No original Codex turn reference to query');
    return {
      session: hostIdentifier.parse(record.session),
      turn: hostIdentifier.parse(record.turn),
      revision: record.revision,
      state: record.state,
      settled: !record.holdsResources && !record.stopRequested,
      binding: JSON.parse(row.locks).binding as string,
    };
  } finally {
    db?.close();
  }
}

type ListOptions = { limit?: number; before?: number; unknownOnly?: boolean };
export function listExecutions(scope: string, workId?: string, options: ListOptions = {}) {
  const { limit = 50, before = Number.MAX_SAFE_INTEGER, unknownOnly = false } = options;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 200 ||
    !Number.isSafeInteger(before) ||
    before < 1
  )
    throw Error('Invalid execution page');
  if (workId !== undefined) key.parse(workId);
  const db = open(scope, false);
  if (!db) return { items: [] as ExecutionSummary[], nextBefore: null };
  try {
    const now = Date.now();
    const rows = db
      .prepare(
        `SELECT seq,record,heartbeat FROM runs WHERE seq<? ${workId ? 'AND work=?' : ''}
      ${unknownOnly ? "AND (state='unknown' OR (state IN ('running','waiting') AND heartbeat<?))" : ''}
      ORDER BY seq DESC LIMIT ?`,
      )
      .all(
        before,
        ...(workId ? [workId] : []),
        ...(unknownOnly ? [now - leaseMs] : []),
        limit + 1,
      ) as Row[];
    const items = rows.slice(0, limit).map((row) => {
      const { stdout: _, stderr: _err, ...summary } = view(row, now);
      return summary;
    });
    return { items, nextBefore: rows.length > limit ? rows[limit - 1]!.seq : null };
  } finally {
    db.close();
  }
}
function save(db: DatabaseSync, row: Row, record: ExecutionResult, heartbeat = row.heartbeat) {
  const prior = JSON.parse(row.record) as ExecutionResult;
  if (record.progress !== prior.progress || record.stopRequested !== prior.stopRequested) {
    db.prepare('INSERT INTO history(run,event,at,question,decision) VALUES(?,?,?,?,?)').run(
      row.seq,
      record.stopRequested !== prior.stopRequested ? 'stop-requested' : record.progress,
      Date.now(),
      record.question?.digest ?? null,
      record.question?.decision ?? null,
    );
  }
  const updates = db
    .prepare('UPDATE runs SET record=?,state=?,active=?,heartbeat=? WHERE seq=? AND owner=?')
    .run(
      JSON.stringify(record),
      record.state,
      +record.holdsResources,
      heartbeat,
      row.seq,
      row.owner,
    );
  if (updates.changes !== 1) throw Error('Execution ownership changed');
}
function control(
  scope: string,
  workId: string,
  id: string,
  digest: string,
  fn: (record: ExecutionResult, row: Row, db: DatabaseSync) => void,
) {
  const db = open(scope, true)!;
  try {
    return transaction(db, () => {
      const row = get(db, workId, id);
      if (!row) throw Error('Unknown execution');
      const record = view(row);
      if (record.digest !== digest) throw Error('Execution identity mismatch');
      fn(record, row, db);
      save(db, row, record);
      return record;
    });
  } finally {
    db.close();
  }
}
export function cancelExecution(scope: string, workId: string, id: string, digest: string) {
  return control(scope, workId, id, digest, (record) => {
    if (record.state === 'running' || record.state === 'waiting') {
      record.stopRequested = true;
      record.reason = 'Stop requested. The original process has not confirmed termination.';
    }
  });
}
export function answerExecution(
  scope: string,
  workId: string,
  id: string,
  digest: string,
  questionDigest: string,
  decision: 'allow' | 'deny',
) {
  if (decision !== 'allow' && decision !== 'deny') throw Error('Expected allow or deny');
  return control(scope, workId, id, digest, (record, row, db) => {
    const q = record.question;
    if (!q || q.digest !== questionDigest) throw Error('No matching original host request');
    if (q.decision === decision) return;
    if (
      (record.expiresAt !== null && record.expiresAt <= Date.now()) ||
      record.stopRequested ||
      record.state !== 'waiting' ||
      q.decision !== null ||
      q.claimed
    )
      throw Error('The original request is not awaiting an answer');
    db.prepare('INSERT INTO answers(run,digest,response,saved) VALUES(?,?,?,?)').run(
      row.seq,
      q.digest,
      decision,
      Date.now(),
    );
    q.decision = decision;
    record.progress = 'answer-saved';
  });
}
/** Release a quarantined lock only. Manual reconciliation never grants a verdict or replays a request. */
export function releaseExecution(
  scope: string,
  workId: string,
  id: string,
  digest: string,
  review: string,
) {
  if (!review.trim() || review.length > 1000)
    throw Error('Record how the original process and effects were checked');
  return control(scope, workId, id, digest, (record) => {
    if (!record.holdsResources || record.state !== 'unknown')
      throw Error('Only an unknown operation may be manually reconciled');
    record.review = review;
    record.holdsResources = false;
    record.progress = 'manually-reconciled';
  });
}
function overlap(a: { cwd: string; resources: string[] }, b: { cwd: string; resources: string[] }) {
  return (
    a.cwd === sep ||
    b.cwd === sep ||
    !a.resources.length ||
    !b.resources.length ||
    a.resources.some((r) => b.resources.includes(r)) ||
    (a.cwd + sep).startsWith(b.cwd + sep) ||
    (b.cwd + sep).startsWith(a.cwd + sep)
  );
}
export class Lease {
  private readonly db: DatabaseSync;
  private readonly owner = randomUUID();
  constructor(
    scope: string,
    readonly workId: string,
    readonly input: Request,
    private readonly requestDigest: string,
    readonly digest: string,
  ) {
    this.db = open(scope, true)!;
  }
  close() {
    this.db.close();
  }
  existing() {
    const row = get(this.db, this.workId, this.input.id);
    if (!row) return null;
    if (row.request !== this.requestDigest || view(row).digest !== this.digest)
      throw Error('Execution ID already bound to a different approved request');
    return view(row);
  }
  reserve(cwd: string, binding: string) {
    return transaction(this.db, () => {
      const existing = this.existing();
      if (existing) return existing;
      const now = Date.now();
      const record: ExecutionResult = {
        id: this.input.id,
        workId: this.workId,
        digest: this.digest,
        state: 'running',
        host: this.input.host,
        startedAt: now,
        updatedAt: now,
        expiresAt: this.input.expiresAt ?? null,
        revision: this.input.targetRevision ?? null,
        session: null,
        turn: null,
        progress: 'reserved',
        question: null,
        stopRequested: false,
        holdsResources: true,
        review: null,
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        bytes: 0,
        reason: 'Intent recorded. Start not confirmed.',
      };
      const resources = [...this.input.resources];
      if (resources.length && this.input.session) resources.push('session:' + this.input.session);
      const locks = { cwd, resources, binding };
      const rows = this.db.prepare('SELECT locks FROM runs WHERE active=1').iterate();
      for (const row of rows)
        if (overlap(locks, JSON.parse(String(row.locks)))) {
          return {
            ...record,
            state: 'conflict' as const,
            progress: 'not-started',
            holdsResources: false,
            reason:
              'Another operation owns an overlapping or unspecified resource. Wait and recheck inputs.',
          };
        }
      const inserted = this.db
        .prepare(
          'INSERT INTO runs(work,id,owner,request,record,locks,heartbeat,active,state) VALUES(?,?,?,?,?,?,?,1,?)',
        )
        .run(
          this.workId,
          this.input.id,
          this.owner,
          this.requestDigest,
          JSON.stringify(record),
          JSON.stringify(locks),
          now,
          'running',
        );
      this.db
        .prepare('INSERT INTO history(run,event,at) VALUES(?,?,?)')
        .run(inserted.lastInsertRowid, 'reserved', now);
      return null;
    });
  }
  private update(fn: (record: ExecutionResult, row: Row) => void) {
    return transaction(this.db, () => {
      const row = get(this.db, this.workId, this.input.id);
      if (!row || row.owner !== this.owner) throw Error('Execution owner no longer current');
      const now = Date.now(),
        record = view(row, now);
      if (!record.holdsResources || record.state === 'unknown')
        throw Error('Execution lease no longer valid');
      fn(record, row);
      record.updatedAt = now;
      save(this.db, row, record, now);
      return record;
    });
  }
  progress(progress: string, session?: string, turn?: string) {
    return this.update((r) => {
      r.progress = progress;
      if (session) r.session = session;
      if (turn) r.turn = turn;
    });
  }
  ask(kind: string, detail: string, data: unknown) {
    return this.update((r) => {
      if (r.stopRequested || r.state !== 'running') throw Error('Host request is not dispatchable');
      const question: Question = {
        digest: hash([r.digest, this.owner, r.session, r.turn, data]),
        kind,
        detail,
        decision: null,
        claimed: false,
      };
      r.state = 'waiting';
      r.progress = 'approval-needed';
      r.question = question;
    });
  }
  pulse() {
    const row = get(this.db, this.workId, this.input.id);
    if (!row || this.owner !== row.owner) throw Error('Lease unavailable');
    const current = view(row);
    if (!current.holdsResources || current.state === 'unknown') throw Error('Lease expired');
    if (!current.stopRequested && current.question?.decision && !current.question.claimed) {
      return this.update((r, held) => {
        const q = r.question;
        if (!q?.decision || r.stopRequested || r.state !== 'waiting')
          throw Error('Approval withdrawn');
        const result = this.db
          .prepare('UPDATE answers SET claimed=? WHERE run=? AND digest=? AND claimed IS NULL')
          .run(Date.now(), held.seq, q.digest);
        if (result.changes !== 1) throw Error('This decision was already claimed');
        q.claimed = true;
        r.state = 'running';
        r.progress = 'answer-claimed';
      });
    }
    if (Date.now() - row.heartbeat >= 1000) return this.update(() => {});
    return current;
  }
  finish(
    outcome: Pick<
      ExecutionResult,
      'exitCode' | 'signal' | 'state' | 'stdout' | 'stderr' | 'bytes' | 'reason'
    >,
  ) {
    const result = this.update((r) => {
      Object.assign(r, outcome);
      r.progress = 'process-ended';
      if (!this.input.retainOutput) {
        r.stdout = '';
        r.stderr = '';
        if (r.question) r.question.detail = '';
      }
      r.holdsResources = outcome.state === 'unknown';
    });
    return { ...result, stdout: outcome.stdout, stderr: outcome.stderr };
  }
}

export function executionHistory(scope: string, workId: string, id: string) {
  const db = open(scope, false);
  if (!db) throw Error('Execution not found');
  try {
    const row = get(db, workId, id);
    if (!row) throw Error('Execution not found');
    const events = db
      .prepare(
        'SELECT seq,event,at,question,decision FROM history WHERE run=? ORDER BY seq DESC LIMIT 257',
      )
      .all(row.seq);
    return { workId, id, events: events.slice(0, 256).reverse(), truncated: events.length > 256 };
  } finally {
    db.close();
  }
}

// Called only when creating a fresh private staging directory during recovery.
export function initializeEmptyExecutionLedger(scope: string) {
  if (existsSync(join(scope, 'execution')))
    throw Error('Execution recovery must start in an empty destination');
  open(scope, true)!.close();
}
