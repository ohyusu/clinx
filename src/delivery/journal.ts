import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bindIdentity, checkLedgerFile } from '../storage/identity.js';
import { digest, ensure } from '../identity.js';
import { executionStatus } from '../execution/index.js';
import { Hash, Id, Text } from '../schema.js';
import type { Workspace } from '../task.js';
import type { ReproductionSummary } from './plan.js';
import { disjointRoots, reservationRoots } from './recovery.js';

type Action = {
  kind: 'host' | 'build' | 'deliver' | 'probe';
  id: string;
  round: number;
  approval: string;
  sequence: number;
  evidence: string | null;
};
type Round = {
  round: number;
  candidate: string;
  changed: string[];
  decision: string;
  action: string;
  checks: {
    check: string;
    combination: string;
    category: string;
    state: string;
    references: string[];
    excluded: string[];
  }[];
};
export type DeliveryRecord = {
  request: string;
  openRequest?: string;
  reproduction?: ReproductionSummary;
  project: string;
  actor: string;
  work: string;
  revision: number;
  root: string;
  rootIdentity?: string;
  links?: { id: string; root: string; rootIdentity: string }[];
  resumes?: { request: string; action: string; sourceDigest: string };
  approval: string;
  input: string;
  state: 'running' | 'unknown' | 'blocked' | 'ready-for-review' | 'released';
  reason: string;
  detail: string;
  startedAt: number;
  expiresAt: number;
  updatedAt: number;
  actions: Action[];
  rounds: Round[];
  followUp?: { issueId: string; candidate: string; check: string; combination: string }[];
};

function scopeDigest(record: DeliveryRecord) {
  const links = [...(record.links ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return digest([record.root, record.rootIdentity ?? null, links]);
}

function open(scope: string) {
  const root = realpathSync(scope);
  const dir = join(root, 'delivery');
  checkLedgerFile(root, 'delivery');
  ensure(
    !lstatSync(join(root, '.clinx-recovery'), { throwIfNoEntry: false }) &&
      !lstatSync(join(dir, '.clinx-recovery'), { throwIfNoEntry: false }),
    'RECOVERY',
    'Recovered operations cannot dispatch',
  );
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const file = join(dir, 'requests.sqlite');
  const check = (path: string, directory = false) => {
    const info = lstatSync(path);
    ensure(
      info.uid === process.getuid?.() &&
        !(info.mode & 0o077) &&
        (directory ? info.isDirectory() : info.isFile() && info.nlink === 1),
      'UNSAFE_STATE',
      'Use private personal delivery storage',
    );
  };
  check(root, true);
  check(dir, true);
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  check(file);
  for (const suffix of ['-wal', '-shm', '-journal'])
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) check(file + suffix);
  const db = new DatabaseSync(file, { allowExtension: false });
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
    bindIdentity(db, root, 'delivery');
    db.exec(`CREATE TABLE IF NOT EXISTS requests(project TEXT NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL, active INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project,actor,request)) STRICT;
 CREATE UNIQUE INDEX IF NOT EXISTS delivery_approval ON requests(json_extract(body,'$.approval'));
 CREATE INDEX IF NOT EXISTS delivery_active ON requests(active) WHERE active=1;
 CREATE INDEX IF NOT EXISTS delivery_work ON requests(project,actor,json_extract(body,'$.work'),active)`);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
export class Journal {
  private db: DatabaseSync;
  constructor(
    readonly scope: string,
    readonly project: string,
    readonly actor: string,
  ) {
    this.db = open(scope);
  }
  close() {
    this.db.close();
  }
  get(request: string): DeliveryRecord | null {
    const row = this.db
      .prepare('SELECT body FROM requests WHERE project=? AND actor=? AND request=?')
      .get(this.project, this.actor, Id.parse(request));
    return row ? (JSON.parse(String(row.body)) as DeliveryRecord) : null;
  }
  latest(work: string): DeliveryRecord | null {
    // Append order is stable even when the clock moves backwards. A blocked
    // operation on another work must never displace this work's active one.
    const row = this.db
      .prepare(
        `SELECT body FROM requests WHERE project=? AND actor=? AND json_extract(body,'$.work')=?
         ORDER BY active DESC, rowid DESC LIMIT 1`,
      )
      .get(this.project, this.actor, Id.parse(work));
    return row ? (JSON.parse(String(row.body)) as DeliveryRecord) : null;
  }
  matches(request: string, input: string, approval: string) {
    const existing = this.get(request);
    if (!existing) return false;
    ensure(
      existing.input === input && existing.approval === approval,
      'REQUEST_REUSED',
      'This request belongs to another plan',
      409,
    );
    return true;
  }
  reserve(record: DeliveryRecord, authorize?: () => void) {
    ensure(
      record.project === this.project && record.actor === this.actor,
      'WRONG_REQUEST',
      'Request belongs to a different delivery workspace',
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Another process may have reserved the same request during preview.
      // Return its identity without checking new authority or starting a second drive.
      if (this.matches(record.request, record.input, record.approval)) {
        this.db.exec('COMMIT');
        return false;
      }
      ensure(
        !this.db
          .prepare("SELECT 1 FROM requests WHERE json_extract(body,'$.approval')=?")
          .get(record.approval),
        'USED_APPROVAL',
        'Inspect the original request. Use a fresh preview and deadline for another run.',
        409,
      );
      // Reserve the entire set or none of it. Unknown work retains all
      // directories across process restarts, including other projects.
      const roots = reservationRoots(record);
      ensure(roots, 'SOURCE_CHANGED', 'Check all selected project directories.', 409);
      const selected = scopeDigest(record);
      const active = this.db
        .prepare('SELECT body FROM requests WHERE active=1')
        .all()
        .map((row) => JSON.parse(String(row.body)) as DeliveryRecord);
      const checkHeld = () => {
        for (const open of active) {
          const held = reservationRoots(open);
          ensure(
            !(open.project === record.project && open.work === record.work) &&
              held &&
              disjointRoots([...held, ...roots]),
            'ACTIVE',
            'An earlier delivery still needs reconciliation. Inspect the original request.',
            409,
          );
        }
      };
      checkHeld();
      if (record.resumes) {
        // The last check is inside the same write transaction as reservation.
        // A simultaneous delivery can finish without changing the work sequence.
        const prior = this.latest(record.work);
        ensure(
          prior &&
            prior.request === record.resumes.request &&
            prior.revision === record.revision &&
            scopeDigest(prior) === scopeDigest(record) &&
            (record.followUp?.length
              ? prior.state === 'ready-for-review'
              : prior.state === 'blocked') &&
            digest(prior) === record.resumes.sourceDigest &&
            prior.actions.filter((action) => action.kind === 'host').at(-1)?.id ===
              record.resumes.action,
          'STALE',
          'The original delivery changed. Check its current state before continuing.',
          409,
        );
      }
      if (authorize) {
        authorize();
        // SQLite serializes owners, but a directory may move independently.
        checkHeld();
      }
      ensure(
        scopeDigest(record) === selected && digest(reservationRoots(record)) === digest(roots),
        'SOURCE_CHANGED',
        'Project directories changed during authorization.',
        409,
      );
      this.db
        .prepare('INSERT INTO requests VALUES(?,?,?,1,?)')
        .run(record.project, record.actor, record.request, JSON.stringify(record));
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  save(record: DeliveryRecord) {
    // Writing an intermediate step must not silently shed a held directory.
    const original = this.get(record.request);
    ensure(
      original &&
        record.project === this.project &&
        record.actor === this.actor &&
        scopeDigest(original) === scopeDigest(record),
      'STALE',
      'Delivery directory bindings changed.',
      409,
    );
    record.updatedAt = Date.now();
    const active = ['running', 'unknown'].includes(record.state) ? 1 : 0;
    const written = this.db
      .prepare(
        'UPDATE requests SET body=?,active=? WHERE project=? AND actor=? AND request=? AND active=1',
      )
      .run(JSON.stringify(record), active, record.project, record.actor, record.request);
    ensure(written.changes === 1, 'STALE', 'Delivery ownership changed');
  }
  release(id: string, approval: string, reason: string) {
    const record = this.get(id);
    ensure(
      record && record.approval === Hash.parse(approval),
      'WRONG_REQUEST',
      'Use the original request and approval',
    );
    ensure(
      record.state === 'unknown' ||
        (record.state === 'running' && record.expiresAt + 120000 < Date.now()),
      'ACTIVE',
      'Only unresolved operations can be released after an explicit effects check',
    );
    for (const action of record.actions)
      if (action.kind === 'host' || action.kind === 'build') {
        const state = executionStatus(this.scope, record.work, action.id);
        ensure(
          !state?.holdsResources,
          'ACTIVE',
          'Check and release the original host operation first',
        );
      }
    record.state = 'released';
    record.detail = Text.parse(reason);
    this.save(record);
    return record;
  }
}

export async function deliveryStatus(api: Workspace, scope: string, request: string) {
  const user = await api.me();
  ensure(api.personal && user.actor === 'self', 'ROLE', 'Personal delivery only');
  const journal = new Journal(scope, api.project, user.actor);
  try {
    const record = journal.get(request);
    ensure(record, 'NOT_FOUND', 'Unknown delivery request', 404);
    const observations = [];
    for (const action of record.actions) {
      if (action.kind === 'host' || action.kind === 'build') {
        const op = executionStatus(scope, record.work, action.id);
        const matching = op && op.digest === action.approval;
        observations.push({
          id: action.id,
          execution: matching
            ? {
                state: op.state,
                session: op.session,
                turn: op.turn,
                question: op.question,
                progress: op.progress,
                holdsResources: op.holdsResources,
              }
            : null,
        });
      } else {
        try {
          const receipt = await api.receipt(action.id);
          ensure(
            receipt.work === record.work &&
              receipt.rev === record.revision &&
              receipt.actor === record.actor &&
              receipt.requestId === action.id &&
              receipt.type === (action.kind === 'deliver' ? 'deliver' : 'record'),
            'WRONG_REQUEST',
            'Receipt mismatch',
          );
          observations.push({ id: action.id, receipt });
        } catch {
          observations.push({ id: action.id, receipt: null });
        }
      }
    }
    const result = await api.result(record.work);
    const last = record.rounds.at(-1);
    return {
      ...record,
      observations,
      localFiles: 'not-rechecked',
      reconcile: record.state === 'unknown' || record.state === 'running',
      current: {
        pending: result.work.pending,
        rev: result.work.rev,
        candidate: result.work.candidate,
        action: result.action,
        ready: result.ready,
        accepted: result.accepted,
        evidence: result.evidence,
      },
      stillCurrent:
        !!last &&
        last.candidate === result.work.candidate &&
        result.work.rev === record.revision &&
        last.decision === digest([result.work.seq, result.evidence]),
      acceptedByDelivery: false,
    };
  } finally {
    journal.close();
  }
}
