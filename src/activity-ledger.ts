import { lstat, open, realpath } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, sha256, withLock } from './files.js';
import {
  activityConfigurationSchema,
  activityCaptureSchema,
  activityFactSchema,
  type ActivityFact,
  type ActivityReport,
  type ActivityResourceSummary,
} from './schema.js';
import { readMaterialDecision } from './product-materials.js';
import { readResourceReview } from './resource-learning.js';
import { readNativeSkillReadObservation } from './native-skill-observation.js';

const directory = '.clinx/activity';
const relative = directory + '/observations.sqlite';
const APPLICATION = 0x434c4143;
const MAX_CAPTURES = 16384;
const MAX_FACTS = 32768;
const REPORT_LIMIT = 4096;
const DAY = 86400000;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  retentionDays: z.number().int().min(1).max(365),
  revision: z.number().int().nonnegative().safe(),
  lastDigest: hash.nullable(),
});
type Settings = z.infer<typeof settingsSchema>;
const defaults: Settings = { enabled: false, retentionDays: 30, revision: 0, lastDigest: null };
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const invalid = () =>
  new Error(
    'The optional local activity ledger needs inspection. Original work and resource records are unchanged.',
  );
const conflict = () =>
  new Error('Activity selection or ledger state changed. Review the exact preview again.');
const taskKey = (task: string) => sha256(canonical({ kind: 'local-task', task }));
async function privateEntry(root: string, path: string, dir: boolean) {
  try {
    const target = await boundedPath(root, path);
    const info = await lstat(target);
    if (
      (dir ? !info.isDirectory() : !info.isFile()) ||
      info.mode & 0o077 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw invalid();
    return target;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
function settings(db: DatabaseSync | null): Settings {
  if (!db) return defaults;
  const row = db.prepare('SELECT body FROM settings WHERE id=1').get();
  if (!row || typeof row.body !== 'string') throw invalid();
  return settingsSchema.parse(JSON.parse(row.body));
}
function saveSettings(db: DatabaseSync, value: Settings) {
  db.prepare('UPDATE settings SET body=? WHERE id=1').run(canonical(value));
}
async function database(root: string, write: boolean, create: boolean) {
  let file = await privateEntry(root, relative, false);
  if (!file && !create) return null;
  if (!file) {
    await makePrivateDir(root, directory);
    if (!(await privateEntry(root, directory, true))) throw invalid();
    file = await boundedPath(root, relative, true);
    const handle = await open(file, 'wx', 0o600);
    await handle.close();
  }
  if (!(await privateEntry(root, directory, true))) throw invalid();
  await privateEntry(root, relative + '-journal', false);
  if (
    (await privateEntry(root, relative + '-wal', false)) ||
    (await privateEntry(root, relative + '-shm', false))
  )
    throw invalid();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, {
    readOnly: !write,
    timeout: 0,
    enableDoubleQuotedStringLiterals: false,
  });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
    const application = db.prepare('PRAGMA application_id').get()?.application_id;
    if (application === 0 && create && write) {
      if (db.prepare('SELECT name FROM sqlite_schema LIMIT 1').get()) throw invalid();
      db.exec(`
        BEGIN IMMEDIATE;
        PRAGMA application_id=${APPLICATION};
        PRAGMA user_version=1;
        CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
        CREATE TABLE captures(stream TEXT PRIMARY KEY, provider TEXT NOT NULL, source_digest TEXT NOT NULL,
          task_digest TEXT NOT NULL, next_cursor INTEGER NOT NULL CHECK(next_cursor BETWEEN 1 AND 8), preview_digest TEXT NOT NULL, recorded_at TEXT NOT NULL, purged_at TEXT);
        CREATE TABLE facts(stream TEXT NOT NULL REFERENCES captures(stream),cursor INTEGER NOT NULL,
          digest TEXT NOT NULL,body TEXT NOT NULL CHECK(length(body)<=8192),PRIMARY KEY(stream,cursor));
        INSERT INTO settings VALUES(1,'${canonical(defaults)}');
        COMMIT;
      `);
      const handle = await open(await boundedPath(root, directory), 'r');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } else if (application !== APPLICATION) throw invalid();
    if (
      db.prepare('PRAGMA user_version').get()?.user_version !== 1 ||
      db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete'
    )
      throw invalid();
    if (write) db.exec('PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;');
    settings(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function expire(db: DatabaseSync, config: Settings, purge = false) {
  // Keep only opaque source receipts/cursors to prevent an old archive from
  // being counted again after its observation payload has expired.
  const now = new Date();
  db.prepare(
    'UPDATE captures SET purged_at=? WHERE purged_at IS NULL AND (recorded_at < ? OR ?=1)',
  ).run(
    now.toISOString(),
    new Date(now.getTime() - config.retentionDays * DAY).toISOString(),
    purge ? 1 : 0,
  );
  return Number(
    db
      .prepare(
        'DELETE FROM facts WHERE stream IN (SELECT stream FROM captures WHERE purged_at IS NOT NULL)',
      )
      .run().changes,
  );
}
export async function configureActivity(root: string, value: unknown, reviewed?: string) {
  const input = activityConfigurationSchema.parse(value);
  root = await realpath(root);
  const action = async () => {
    const db = await database(root, reviewed !== undefined, false);
    let create: DatabaseSync | null = null;
    try {
      const current = settings(db);
      const digest = sha256(canonical({ input, currentRevision: current.revision }));
      const preview = {
        applied: false,
        previewDigest: digest,
        current: { enabled: current.enabled, retentionDays: current.retentionDays },
        proposed: input,
      };
      if (reviewed === undefined) return preview;
      if (
        current.lastDigest === reviewed &&
        current.enabled === input.enabled &&
        current.retentionDays === input.retentionDays &&
        reviewed === sha256(canonical({ input, currentRevision: current.revision - 1 }))
      )
        return { ...preview, previewDigest: reviewed, applied: true, replayed: true };
      if (reviewed !== digest) throw conflict();
      create = db ?? (await database(root, true, true));
      if (!create) throw invalid();
      const removed = transaction(create, () => {
        if (canonical(settings(create!)) !== canonical(current)) throw conflict();
        const next: Settings = {
          enabled: input.enabled,
          retentionDays: input.retentionDays,
          revision: current.revision + 1,
          lastDigest: reviewed,
        };
        saveSettings(create!, next);
        return expire(create!, next, input.purge);
      });
      return { ...preview, applied: true, replayed: false, removed };
    } finally {
      if (create && create !== db) create.close();
      db?.close();
    }
  };
  return reviewed === undefined ? action() : withLock(root, action);
}
async function selectedFacts(root: string, value: unknown) {
  const selection = activityCaptureSchema.parse(value);
  const taskDigest = taskKey(selection.taskId);
  const provider = selection.kind === 'native-skill-read' ? 'codex' : 'clinx';
  const stream = sha256(
    canonical({ provider, kind: selection.kind, taskDigest, record: selection.recordId }),
  );
  const base = (
    source: { resourceId: string; resourceDigest: string; revision: number },
    snapshotDigest: string,
    sourceRecordedAt: string,
    occurredAt: string | null,
  ) => ({
    version: 1 as const,
    taskDigest,
    resourceKey: sha256(canonical({ resourceId: source.resourceId })),
    resourceDigest: source.resourceDigest,
    revision: source.revision,
    snapshotDigest,
    sourceRecordedAt,
    occurredAt,
  });
  let sourceDigest: string;
  let facts: ActivityFact[];
  if (selection.kind === 'resource-decision') {
    const saved = await readMaterialDecision(root, selection.recordId);
    const receipt = saved.receipt;
    if (
      saved.state !== 'saved' ||
      !receipt ||
      receipt.input.taskId !== selection.taskId ||
      receipt.source.kind !== 'resource'
    )
      throw new Error('Select an exact saved resource decision on this task.');
    sourceDigest = sha256(canonical(receipt));
    facts = [
      {
        ...base(receipt.source, receipt.snapshotDigest, receipt.createdAt, receipt.createdAt),
        fact: { kind: 'resource-decision', decision: receipt.state },
      },
    ];
  } else if (selection.kind === 'resource-review') {
    const saved = await readResourceReview(root, selection.taskId, selection.recordId);
    const { review, source, evidence } = saved.record.binding;
    sourceDigest = saved.digest;
    facts = [
      {
        ...base(source, review.contentDigest, saved.record.createdAt, saved.record.createdAt),
        fact: {
          kind: 'resource-review',
          reportedUse: review.reportedUse,
          assessment: review.assessment,
          evidenceRetained: evidence !== null,
        },
      },
    ];
  } else {
    const saved = await readNativeSkillReadObservation(root, selection.taskId, selection.recordId);
    if (saved.state !== 'available' || !saved.digest || !saved.observation)
      throw new Error(
        'No intact selected native Skill read observation is available. Absence does not establish nonuse.',
      );
    sourceDigest = saved.digest;
    const observation = saved.observation;
    facts = observation.skills.map((skill) => ({
      ...base(skill, skill.contentDigest, observation.recordedAt, null),
      fact: {
        kind: 'native-skill-read',
        completedReadItems: skill.completedReadItems,
        coverage: observation.coverage,
      },
    }));
    if (
      new Set(facts.map((fact) => canonical([fact.resourceKey, fact.snapshotDigest]))).size !==
      facts.length
    )
      throw invalid();
  }
  return {
    provider,
    stream,
    sourceDigest,
    taskDigest,
    facts: facts.map((fact) => activityFactSchema.parse(fact)),
  };
}
const captureRow = z.strictObject({
  source_digest: hash,
  task_digest: hash,
  next_cursor: z.number().int().min(1).max(8),
  preview_digest: hash,
  recorded_at: z.string().datetime(),
  provider: z.enum(['clinx', 'codex']),
});
export async function captureActivity(root: string, value: unknown, reviewed?: string) {
  root = await realpath(root);
  const action = async () => {
    const db = await database(root, reviewed !== undefined, false);
    if (!db)
      throw new Error(
        'Enable the optional local activity ledger explicitly before collecting observations.',
      );
    try {
      const config = settings(db);
      const source = await selectedFacts(root, value);
      const digest = sha256(canonical({ source, configRevision: config.revision }));
      const prior = db
        .prepare(
          'SELECT source_digest,task_digest,next_cursor,preview_digest,recorded_at,provider FROM captures WHERE stream=?',
        )
        .get(source.stream);
      const record = prior ? captureRow.parse(prior) : null;
      if (!config.enabled && !record) throw new Error('Local activity collection is disabled.');
      if (
        record &&
        (record.source_digest !== source.sourceDigest ||
          record.task_digest !== source.taskDigest ||
          record.provider !== source.provider ||
          record.next_cursor !== source.facts.length)
      )
        throw conflict();
      const preview = {
        applied: false,
        previewDigest: record?.preview_digest ?? digest,
        provider: source.provider,
        sourceDigest: source.sourceDigest,
        stream: source.stream,
        nextCursor: source.facts.length,
        facts: source.facts,
        replayed: Boolean(record),
      };
      if (reviewed === undefined) return preview;
      if (reviewed !== preview.previewDigest) throw conflict();
      if (record) return { ...preview, applied: true, recordedAt: record.recorded_at };
      if (!config.enabled) throw new Error('Local activity collection is disabled.');
      return transaction(db, () => {
        if (canonical(settings(db)) !== canonical(config)) throw conflict();
        const removed = expire(db, config);
        const count = Number(db.prepare('SELECT count(*) AS n FROM captures').get()?.n);
        const total = Number(db.prepare('SELECT count(*) AS n FROM facts').get()?.n);
        if (count >= MAX_CAPTURES)
          throw new Error(
            'Activity source receipt capacity reached. Inspect and explicitly reset the local ledger before further captures; no work records are affected.',
          );
        if (total + source.facts.length > MAX_FACTS)
          throw new Error(
            'Activity fact capacity reached. Review and explicitly purge retained observations; no work records are affected.',
          );
        const recordedAt = new Date().toISOString();
        db.prepare(
          'INSERT INTO captures(stream,provider,source_digest,task_digest,next_cursor,preview_digest,recorded_at) VALUES(?,?,?,?,?,?,?)',
        ).run(
          source.stream,
          source.provider,
          source.sourceDigest,
          source.taskDigest,
          source.facts.length,
          digest,
          recordedAt,
        );
        const insert = db.prepare('INSERT INTO facts VALUES(?,?,?,?)');
        source.facts.forEach((fact, cursor) =>
          insert.run(source.stream, cursor, sha256(canonical(fact)), canonical(fact)),
        );
        saveSettings(db, { ...config, revision: config.revision + 1, lastDigest: null });
        return { ...preview, applied: true, recordedAt, removed };
      });
    } finally {
      db.close();
    }
  };
  return reviewed === undefined ? action() : withLock(root, action);
}
function emptyReport(
  state: ActivityReport['state'],
  retentionDays: number | null = null,
): ActivityReport {
  return {
    state,
    retentionDays,
    selectedArchives: null,
    retainedFacts: null,
    expiredOrPurgedFacts: null,
    issues: state === 'unavailable' ? 1 : 0,
    truncated: false,
    coverage: 'unknown',
    resources: [],
    causalImpact: 'not-established',
  };
}
/** Reports select immutable historical facts, not current resource activation.
 * Explicitly disabled or unavailable collection is not a zero usage signal. */
export async function activityReport(root: string, task?: string): Promise<ActivityReport> {
  let db: DatabaseSync | null = null;
  try {
    db = await database(await realpath(root), false, false);
    if (!db) return emptyReport('disabled', 30);
    db.exec('BEGIN');
    const config = settings(db);
    const result = emptyReport(config.enabled ? 'enabled' : 'disabled', config.retentionDays);
    const scope =
      task === undefined ? null : taskKey(activityCaptureSchema.shape.taskId.parse(task));
    const cutoff = new Date(Date.now() - config.retentionDays * DAY).toISOString();
    const totals = db
      .prepare(
        'SELECT count(*) AS captures,coalesce(sum(next_cursor),0) AS expected,coalesce(sum(CASE WHEN purged_at IS NULL AND recorded_at>=? THEN next_cursor ELSE 0 END),0) AS expected_retained FROM captures WHERE (? IS NULL OR task_digest=?)',
      )
      .get(cutoff, scope, scope)!;
    const rows = db
      .prepare(
        'SELECT f.stream,f.cursor,f.digest,f.body,c.task_digest,c.next_cursor,c.provider FROM facts f JOIN captures c ON c.stream=f.stream WHERE (? IS NULL OR c.task_digest=?) AND c.purged_at IS NULL AND c.recorded_at>=? ORDER BY c.recorded_at DESC,f.stream,f.cursor LIMIT ?',
      )
      .all(scope, scope, cutoff, REPORT_LIMIT + 1);
    const retained = Number(
      db
        .prepare(
          'SELECT count(*) AS n FROM facts f JOIN captures c ON c.stream=f.stream WHERE (? IS NULL OR c.task_digest=?) AND c.purged_at IS NULL AND c.recorded_at>=?',
        )
        .get(scope, scope, cutoff)?.n,
    );
    result.selectedArchives = Number(totals.captures);
    result.retainedFacts = retained;
    result.expiredOrPurgedFacts = Math.max(
      0,
      Number(totals.expected) - Number(totals.expected_retained),
    );
    result.issues += Math.abs(Number(totals.expected_retained) - retained);
    result.coverage = result.selectedArchives > 0 ? 'selected-archives-only' : 'unknown';
    result.truncated = rows.length > REPORT_LIMIT;
    const summaries = new Map<string, ActivityResourceSummary>();
    for (const row of rows.slice(0, REPORT_LIMIT)) {
      try {
        if (
          typeof row.body !== 'string' ||
          row.body.length > 8192 ||
          sha256(row.body) !== row.digest
        )
          throw invalid();
        const fact = activityFactSchema.parse(JSON.parse(row.body));
        if (
          fact.taskDigest !== row.task_digest ||
          Number(row.cursor) < 0 ||
          Number(row.cursor) >= Number(row.next_cursor) ||
          row.provider !== (fact.fact.kind === 'native-skill-read' ? 'codex' : 'clinx')
        )
          throw invalid();
        const key = canonical([fact.resourceKey, fact.revision, fact.resourceDigest]);
        const current = summaries.get(key) ?? {
          resourceKey: fact.resourceKey,
          resourceDigest: fact.resourceDigest,
          revision: fact.revision,
          adopted: 0,
          rejected: 0,
          removed: 0,
          reviews: 0,
          reportedUsed: 0,
          reportedNotUsed: 0,
          reportedUnknown: 0,
          reportedHelpful: 0,
          reportedNeedsImprovement: 0,
          reviewsWithEvidenceReference: 0,
          nativeReadObservations: 0,
          completedReadItems: null,
          partialNativeObservations: 0,
        };
        const event = fact.fact;
        if (event.kind === 'resource-decision') current[event.decision]++;
        else if (event.kind === 'resource-review') {
          current.reviews++;
          if (event.reportedUse === 'used') current.reportedUsed++;
          else if (event.reportedUse === 'not-used') current.reportedNotUsed++;
          else current.reportedUnknown++;
          if (event.assessment === 'helpful') current.reportedHelpful++;
          else if (event.assessment === 'needs-improvement') current.reportedNeedsImprovement++;
          if (event.evidenceRetained) current.reviewsWithEvidenceReference++;
        } else {
          current.nativeReadObservations++;
          current.completedReadItems = (current.completedReadItems ?? 0) + event.completedReadItems;
          if (event.coverage === 'partial') current.partialNativeObservations++;
        }
        summaries.set(key, current);
      } catch {
        result.issues++;
      }
    }
    result.resources = [...summaries.values()].sort(
      (a, b) =>
        a.resourceKey.localeCompare(b.resourceKey) ||
        a.revision - b.revision ||
        a.resourceDigest.localeCompare(b.resourceDigest),
    );
    db.exec('COMMIT');
    return result;
  } catch {
    return emptyReport('unavailable');
  } finally {
    db?.close();
  }
}
