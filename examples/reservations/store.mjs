import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
export const rooms = ['Aster', 'Cedar', 'Willow'];
const folder = process.env.ROOM_DATA || '.rooms';
mkdirSync(folder, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(folder, 'rooms.sqlite'));
db.exec(`
 PRAGMA busy_timeout=5000;
 PRAGMA synchronous=FULL;
 PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS bookings(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, room TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, state TEXT NOT NULL,
  CHECK(end>start),CHECK(state IN ('booked','cancelling','cancelled'))
 ) STRICT;
 CREATE INDEX IF NOT EXISTS agenda ON bookings(room,start,end);
 CREATE TABLE IF NOT EXISTS ledger(
  seq INTEGER PRIMARY KEY,booking TEXT NOT NULL REFERENCES bookings(id),owner TEXT NOT NULL,delta INTEGER NOT NULL CHECK(delta IN (-1,1)),
  UNIQUE(booking,delta)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS outbox(
  event TEXT PRIMARY KEY,booking TEXT NOT NULL REFERENCES bookings(id),cause TEXT NOT NULL,UNIQUE(booking,cause)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS queue(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT UNIQUE NOT NULL,event TEXT NOT NULL REFERENCES outbox(event)
 ) STRICT;
`);
function tx(fn) {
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
const get = (sql, ...args) => db.prepare(sql).get(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const credits = (owner) =>
  get('SELECT 2+coalesce(sum(delta),0) remaining FROM ledger WHERE owner=?', owner).remaining;
const iso = (value) => new Date(value).toISOString();
function view(row, owner) {
  return {
    id: row.id,
    room: row.room,
    start: iso(row.start),
    end: iso(row.end),
    mine: row.owner === owner,
    state: row.state,
  };
}
export function state(owner) {
  return tx(() => ({
    owner,
    rooms,
    remaining: credits(owner),
    reservations: db
      .prepare("SELECT * FROM bookings WHERE owner=? OR state!='cancelled' ORDER BY start,id")
      .all(owner)
      .map((row) => view(row, owner)),
    ledger: db.prepare('SELECT booking,delta FROM ledger WHERE owner=? ORDER BY seq').all(owner),
  }));
}
function time(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::00(?:\.000)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return NaN;
  const day = Date.parse(value.slice(0, 10));
  if (
    !Number.isFinite(day) ||
    iso(day).slice(0, 10) !== value.slice(0, 10) ||
    Number(value.slice(11, 13)) > 23
  )
    return NaN;
  return Date.parse(value);
}
function overlap(room, start, end) {
  return get(
    "SELECT end FROM bookings WHERE room=? AND state!='cancelled' AND start<? AND end>? ORDER BY end DESC LIMIT 1",
    room,
    end,
    start,
  );
}
export function book(owner, input) {
  const { id, room } = input;
  const start = time(input.start),
    end = time(input.end);
  if (
    typeof id !== 'string' ||
    !/^[-a-z0-9]{8,64}$/i.test(id) ||
    !rooms.includes(room) ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    end - start > 4 * 3600_000
  )
    return [400, { error: 'invalid' }];
  return tx(() => {
    const existing = get('SELECT * FROM bookings WHERE id=?', id);
    if (existing) {
      if (
        existing.owner !== owner ||
        existing.room !== room ||
        existing.start !== start ||
        existing.end !== end
      )
        return [409, { error: 'different-request' }];
      return [200, view(existing, owner)];
    }
    if (start < Date.now()) return [400, { error: 'past' }];
    const busy = overlap(room, start, end);
    if (busy) {
      let next = busy.end,
        conflict;
      while ((conflict = overlap(room, next, next + end - start))) next = conflict.end;
      return [
        409,
        { error: 'busy', alternative: { start: iso(next), end: iso(next + end - start) } },
      ];
    }
    if (credits(owner) < 1) return [409, { error: 'no-credit' }];
    run("INSERT INTO bookings VALUES (?,?,?,?,?,'booked')", id, owner, room, start, end);
    run('INSERT INTO ledger(booking,owner,delta) VALUES(?,?,-1)', id, owner);
    return [201, view(get('SELECT * FROM bookings WHERE id=?', id), owner)];
  });
}
function publish(event) {
  run('INSERT INTO queue(message,event) VALUES (?,?)', randomUUID(), event);
}
/** A member cancellation and a scheduler expiry have different event identities.
 * Their effect is keyed to the original reservation. */
export function cancel(id, owner, cause = 'member') {
  if (typeof id !== 'string') return [400, { error: 'invalid' }];
  return tx(() => {
    const row = get('SELECT * FROM bookings WHERE id=?', id);
    if (!row) return [404, { error: 'missing' }];
    if (cause === 'member' && row.owner !== owner) return [403, { error: 'forbidden' }];
    if (row.state === 'cancelled') return [200, { state: row.state }];
    run("UPDATE bookings SET state='cancelling' WHERE id=?", id);
    const event = randomUUID();
    if (run('INSERT OR IGNORE INTO outbox VALUES (?,?,?)', event, id, cause).changes)
      publish(event);
    return [202, { state: 'cancelling' }];
  });
}
export function reconcile() {
  return tx(() => {
    const lost = db
      .prepare(
        `SELECT event FROM outbox JOIN bookings ON bookings.id=outbox.booking
   WHERE bookings.state='cancelling' AND NOT EXISTS(SELECT 1 FROM queue WHERE queue.event=outbox.event)`,
      )
      .all();
    for (const row of lost) publish(row.event);
    return { republished: lost.length };
  });
}
export function replay(id) {
  return tx(() => {
    const original = get('SELECT event FROM outbox WHERE booking=? ORDER BY rowid LIMIT 1', id);
    if (!original) throw Error('No prior event');
    publish(original.event);
    return { queued: 1 };
  });
}
export function drop() {
  return tx(() => ({ dropped: run('DELETE FROM queue').changes }));
}
export function consume({ reverse = false, crash = false } = {}) {
  const row = tx(() => {
    const message = get(
      'SELECT q.message,b.id,b.owner FROM queue q JOIN outbox o ON q.event=o.event JOIN bookings b ON o.booking=b.id ORDER BY q.seq ' +
        (reverse ? 'DESC' : 'ASC') +
        ' LIMIT 1',
    );
    if (!message) return null;
    const applied = run(
      "UPDATE bookings SET state='cancelled' WHERE id=? AND state='cancelling'",
      message.id,
    ).changes;
    if (applied)
      run('INSERT INTO ledger(booking,owner,delta) VALUES(?,?,1)', message.id, message.owner);
    return { message: message.message, booking: message.id, applied };
  });
  if (row) {
    if (crash) process.exit(57);
    run('DELETE FROM queue WHERE message=?', row.message);
  }
  return row;
}
