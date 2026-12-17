import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { ensure } from '../identity.js';
import { observationSchema } from '../skills/service.js';
import type { Row, Snapshot } from './snapshot.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const observation = observationSchema.extend({
  task: observationSchema.shape.host,
  at: z.iso.datetime(),
  origin: z.enum(['adapter', 'reported']),
});
const receipt = z.strictObject({ removed: z.int().positive(), proof: hash });
const control = (row: Row) => String(row.kind).startsWith('observation-');

function check(ok: unknown): asserts ok {
  ensure(ok, 'PRIVACY', 'Incomplete or inconsistent Skill observation history');
}

function index(image: Snapshot) {
  check(image.engine === 'sqlite' && image.included.skills);
  const locks = new Map<string, string>();
  const stopped = new Set<string>();
  const removed = new Map<string, string>();
  const batches = new Map<string, { size: number; seen: number }>();
  const counts = new Map<string, number>();
  const records = new Map<string, Map<string, z.infer<typeof observation>>>();
  let key: string | undefined;
  for (const row of image.tables.skills) {
    const id = String(row.id);
    const value = String(row.value);
    if (row.kind === 'privacy' && id === 'key') {
      check(!key);
      key = hash.parse(JSON.parse(value));
    } else if (row.kind === 'locks') {
      check(!locks.has(id) && JSON.parse(value)?.task === id);
      locks.set(id, value);
    } else if (row.kind === 'observation-stop') {
      check(!stopped.has(id) && observation.shape.task.safeParse(id).success && value === 'true');
      stopped.add(id);
    } else if (row.kind === 'observation-removed') {
      check(!removed.has(id) && hash.safeParse(id).success);
      const item = receipt.parse(JSON.parse(value));
      const batch = batches.get(item.proof) ?? { size: item.removed, seen: 0 };
      check(item.removed === batch.size);
      batch.seen++;
      batches.set(item.proof, batch);
      removed.set(id, value);
    } else if (row.kind === 'observation-count') {
      check(!counts.has(id) && hash.safeParse(id).success);
      counts.set(id, z.int().positive().parse(JSON.parse(value)));
    } else check(!control(row));
  }
  check(key);
  for (const batch of batches.values()) check(batch.size === batch.seen);
  check([...counts.values()].reduce((n, v) => n + v, 0) === removed.size);

  // Match SkillLibrary.observationTag without opening or activating the archived library.
  const secret = Buffer.from(key, 'hex');
  const tag = (...fields: string[]) =>
    createHmac('sha256', secret).update(JSON.stringify(fields)).digest('hex');
  for (const row of image.tables.skills) {
    if (row.kind !== 'observations') continue;
    const task = String(row.id);
    check(locks.has(task) && !records.has(task));
    const items = new Map<string, z.infer<typeof observation>>();
    const values = JSON.parse(String(row.value));
    check(Array.isArray(values) && values.length > 0);
    for (const value of values) {
      const item = observation.parse(value);
      const id = tag('observation', task, item.host, item.evidence);
      check(item.task === task && !items.has(id) && !removed.has(id));
      // SkillLibrary compares the serialized record when handling an exact replay.
      items.set(id, value);
    }
    records.set(task, items);
  }
  const count = (task: string) => counts.get(tag('count', task)) ?? 0;
  return { key, locks, stopped, removed, counts, records, count };
}

/** Reduce the in-memory source before creating any database, even a staging copy. */
export function reconcileObservations(source: Snapshot, later: Snapshot) {
  ensure(
    later.capturedAt > source.capturedAt,
    'PRIVACY',
    'Use a strictly newer archive for Skill observation privacy',
  );
  const before = index(source);
  const after = index(later);
  ensure(before.key === after.key, 'PRIVACY', 'Select two archives from the same Skill library');

  // The later archive must extend the original controls. Reject forks instead of
  // choosing between divergent receipts or double-counting a deletion.
  for (const [id, value] of before.locks) check(after.locks.get(id) === value);
  for (const task of before.stopped) check(after.stopped.has(task));
  for (const [id, value] of before.removed) check(after.removed.get(id) === value);
  for (const [id, n] of before.counts) check((after.counts.get(id) ?? 0) >= n);

  const skills: Row[] = [];
  let filtered = 0;
  for (const row of source.tables.skills) {
    if (control(row)) continue;
    if (row.kind !== 'observations') {
      skills.push(row);
      continue;
    }
    const task = String(row.id);
    const original = before.records.get(task)!;
    const keep = [];
    for (const [id, item] of original) {
      if (after.removed.has(id)) continue;
      // Absence alone is ambiguous. A retained record must still match exactly.
      check(JSON.stringify(after.records.get(task)?.get(id)) === JSON.stringify(item));
      keep.push(item);
    }
    const dropped = original.size - keep.length;
    check(after.count(task) >= before.count(task) + dropped);
    filtered += dropped;
    if (keep.length) skills.push(dropped ? { ...row, value: JSON.stringify(keep) } : row);
  }
  for (const row of later.tables.skills) if (control(row)) skills.push(row);
  return {
    image: { ...source, tables: { ...source.tables, skills } },
    summary: {
      status: 'applied',
      capturedAt: later.capturedAt,
      filtered,
      stopsAdded: after.stopped.size - before.stopped.size,
      deletionMarkersAdded: after.removed.size - before.removed.size,
    },
  };
}
