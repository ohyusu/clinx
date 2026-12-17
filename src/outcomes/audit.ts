import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { digest, ensure } from '../identity.js';

/** Optional second witness for the bundled implementation. External projects
 * only face the public behavior contract and may use another persistence layer. */
export function auditLedger(
  root: string,
  owner: string,
  booking: string,
  expected: { remaining: number; status: string; entries: number[] },
) {
  const db = new DatabaseSync(join(root, 'data', 'rooms.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000; BEGIN');
    const state = db
      .prepare('SELECT state FROM bookings WHERE owner=? AND id=?')
      .get(owner, booking);
    const entries = db
      .prepare('SELECT booking,delta FROM ledger WHERE owner=? ORDER BY seq')
      .all(owner);
    const actual = {
      remaining: entries.reduce((balance, row) => balance + Number(row.delta), 2),
      status: state?.state ?? null,
      entries: entries.filter((row) => row.booking === booking).map((row) => Number(row.delta)),
    };
    ensure(digest(actual) === digest(expected), 'LEDGER', 'HTTP and persistent ledger disagree');
    return digest(actual);
  } finally {
    db.close();
  }
}

/** Capture durable queue identity independently of what a worker reports. */
export function auditQueue(root: string, booking: string) {
  const db = new DatabaseSync(join(root, 'data', 'rooms.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=2000; BEGIN');
    const events = db
      .prepare('SELECT event,cause FROM outbox WHERE booking=? ORDER BY rowid')
      .all(booking);
    const queued = db
      .prepare(
        'SELECT q.message,q.event FROM queue q JOIN outbox o ON q.event=o.event WHERE o.booking=? ORDER BY q.seq',
      )
      .all(booking);
    return {
      causes: events.map((e) => String(e.cause)).sort(),
      events: events.map((e) => String(e.event)),
      messages: queued.map((q) => String(q.message)),
      deliveries: queued.map((q) => String(q.event)),
    };
  } finally {
    db.close();
  }
}
