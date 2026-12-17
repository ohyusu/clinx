import { z } from 'zod';
import { digest, ensure, Fault } from './identity.js';
import { Hash, Id, type Work, SavedWork, type Principal } from './schema.js';
import type { Connection } from './storage/database.js';

// Rank work once, keeping all relevant reasons. A review assignment is a
// relationship only. It does not establish that the work is ready for review.
const reasons = ['pending', 'rule', 'incoming', 'reported', 'assigned'] as const;
type Reason = (typeof reasons)[number];
type Item = { work: Work; reasons: Reason[] };
const cursor = z.tuple([
  Hash,
  z.int().min(1).max(reasons.length),
  z.string().regex(/^\d{16}$/),
  Id,
]);
const maxRechecks = 20;

function boundary(after: string, scope: string) {
  if (!after) return [scope, 0, '', ''] as const;
  try {
    return cursor.parse(JSON.parse(Buffer.from(after, 'base64url').toString()));
  } catch {
    throw new Fault('CURSOR', 'Invalid work list cursor');
  }
}

export async function attention(
  tx: Connection,
  user: Principal,
  limit: number,
  after: string,
  reviewed: (work: Work) => Promise<boolean>,
): Promise<{ items: Item[]; next: string | null }> {
  ensure(
    tx.dialect === 'sqlite' || tx.dialect === 'postgres',
    'UNSUPPORTED',
    'This database cannot list work by responsibility',
  );
  z.int().positive().max(100).parse(limit);
  z.string()
    .regex(/^[\w-]{0,300}$/)
    .parse(after);
  const scope = digest(['attention', user]);
  const [binding, priority, updated, id] = boundary(after, scope);
  ensure(binding === scope, 'CURSOR', 'Refresh this project before continuing the list');
  const pg = tx.dialect === 'postgres';
  const owner = user.roles.includes('owner');
  const contributor = user.roles.includes('contributor');
  const verifier = user.roles.includes('verifier');
  const reviewer = user.roles.includes('reviewer');
  if (!owner && !contributor && !verifier && !reviewer) return { items: [], next: null };

  const open = pg
    ? "json_typeof(f.body::json->'resolved')='null'"
    : "json_type(f.body,'$.resolved')='null'";
  const reporter = pg ? "f.body::json->>'reporter'" : "json_extract(f.body,'$.reporter')";
  const field = (path: string) =>
    pg
      ? "w.body::json#>>'{" + path.replaceAll('.', ',') + "}'"
      : "json_extract(w.body,'$." + path + "')";
  const hasReservation = field('pending.actor');
  const rule = field('goal.pendingRule.topic');
  const canReport = contributor || verifier || reviewer;
  // Probe by (project, work). Joining an aggregate of every issue here can
  // cause PostgreSQL to recompute that aggregate per work before ANALYZE.
  const feedback = (mine: boolean) =>
    `EXISTS (SELECT 1 FROM cx_issues f WHERE f.project=$1 AND f.work=w.work AND ${open}
      ${mine ? 'AND ' + reporter + '=$6' : ''})`;
  const filters: Record<Reason, string> = {
    pending: owner ? hasReservation + ' IS NOT NULL' : verifier ? hasReservation + '=$6' : 'FALSE',
    rule:
      owner || contributor
        ? rule + ' IS NOT NULL' + (owner ? '' : ' AND ' + field('createdBy') + '=$6')
        : 'FALSE',
    incoming: contributor ? feedback(false) + ' AND ' + field('goal.executor') + '=$6' : 'FALSE',
    reported: canReport ? feedback(true) : 'FALSE',
    assigned: reviewer ? 'w.assigned=$6 AND ' + field('candidate') + ' IS NOT NULL' : 'FALSE',
  };
  // Materialize only identifiers and flags across the authorized project.
  // Join the large goal documents back after applying priority and the cursor.
  const flags = reasons
    .map((k) => 'CASE WHEN ' + filters[k] + ' THEN 1 ELSE 0 END AS has_' + k)
    .join(', ');
  const rank = reasons.map((k, i) => 'WHEN has_' + k + '=1 THEN ' + (i + 1)).join(' ');
  const params = [user.project, priority, updated, id, limit + maxRechecks + 1];
  if (canReport) params.push(user.actor);
  const access = user.accessLimit ? 'AND w.work=$' + params.push(user.accessLimit.work) : '';
  const rows = await tx.rows(
    `
    WITH flags AS MATERIALIZED (
      SELECT w.work,w.updated,${flags}
      FROM cx_works w
      WHERE w.project=$1 AND w.archived=0 ${access}
    ), ranked AS (
      SELECT flags.*,CASE ${rank} END AS priority FROM flags
    ), page AS MATERIALIZED (
      SELECT * FROM ranked WHERE priority>$2 OR (priority=$2 AND (updated<$3 OR (updated=$3 AND work>$4)))
      ORDER BY priority,updated DESC,work LIMIT $5
    )
    SELECT p.*,w.body,
      CASE WHEN p.has_assigned=1 AND EXISTS(
        SELECT 1 FROM cx_reviews r WHERE r.project=$1 AND r.work=p.work
        AND r.rev=CAST(${field('rev')} AS INTEGER) AND r.candidate=${field('candidate')}
        AND r.window_id=CAST(${field('window')} AS INTEGER)
      ) THEN 1 ELSE 0 END AS has_reviews
    FROM page p JOIN cx_works w ON w.project=$1 AND p.work=w.work
    ORDER BY p.priority,p.updated DESC,p.work`,
    ...params,
  );
  const items: Item[] = [];
  let rechecks = 0;
  let next: string | null = null;
  for (const [i, row] of rows.entries()) {
    const names = reasons.filter((k) => row['has_' + k] === 1);
    if (rechecks === maxRechecks && row.has_reviews === 1) break;
    const work = SavedWork.parse(JSON.parse(String(row.body)));
    ensure(
      work.project === user.project &&
        work.work === row.work &&
        !work.archived &&
        (!names.includes('assigned') ||
          (work.assigned === user.actor &&
            (!work.goal.independent || ![work.author, work.goal.executor].includes(user.actor)))) &&
        (!user.accessLimit || work.work === user.accessLimit.work),
      'INCONSISTENT',
      'Unexpected work identity',
      500,
    );
    if (names.includes('assigned') && row.has_reviews === 1) {
      rechecks++;
      if (await reviewed(work)) names.splice(names.indexOf('assigned'), 1);
    }
    if (names.length) {
      if (items.length === limit) break;
      items.push({ work, reasons: names });
    }
    // The scan may have consumed only reviewed assignments. Always advance
    // past them, including on pages with no remaining items to display.
    next =
      i === rows.length - 1
        ? null
        : Buffer.from(JSON.stringify([scope, row.priority, row.updated, row.work])).toString(
            'base64url',
          );
  }
  return { items, next };
}
