import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import { Feedback, Id, Role, SavedWork } from '../schema.js';
import { authenticate, roles, type Access } from './access.js';
import type { Database } from './database.js';

const pageSize = 25;
const cursor = z.strictObject({ member: z.string(), work: Id });
function boundary(value: string) {
  if (!value) return null;
  ensure(
    value.length <= 512 && /^[a-zA-Z0-9_-]+$/.test(value),
    'INPUT',
    'Invalid member impact cursor',
  );
  try {
    return cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString()));
  } catch {
    return ensure(false, 'INPUT', 'Invalid member impact cursor');
  }
}

// This is intentionally an operator read. No command or response bytes, free
// text, verifier observations, credential hashes or work titles leave the DB.
export async function memberImpact(
  db: Database,
  project: string,
  access: Access,
  actor: string,
  after = '',
) {
  Id.parse(project);
  Id.parse(actor);
  ensure(access.mode === 'team', 'PERSONAL', 'Use a team owner identity');
  const previous = boundary(after);
  return db.transact(project, false, async (tx) => {
    roles(await authenticate(tx, project, access), 'owner');
    const [row] = await tx.rows(
      'SELECT actor,roles,active,epoch,limited_work,expires FROM cx_members WHERE project=$1 AND actor=$2',
      project,
      actor,
    );
    ensure(row, 'NOT_FOUND', 'No project membership for this actor', 404);
    const expiresAt = row.expires === null ? null : Number(row.expires);
    const checkedAt = Date.now();
    const state =
      row.active !== 1
        ? 'revoked'
        : expiresAt !== null && expiresAt <= checkedAt
          ? 'expired'
          : 'active';
    const identity = {
      project,
      actor,
      epoch: row.epoch,
      state,
      roles: Role.array().parse(JSON.parse(String(row.roles))),
      work: row.limited_work,
      expiresAt,
    };
    const member = digest(identity);
    ensure(
      !previous || previous.member === member,
      'STALE',
      'Member changed during inspection. Start again.',
      409,
    );
    const page = await tx.rows(
      'SELECT work,body FROM cx_works WHERE project=$1 AND archived=0 AND work>$2 ORDER BY work LIMIT $3',
      project,
      previous?.work ?? '',
      pageSize + 1,
    );
    const batch = page.slice(0, pageSize).map((r) => {
      const w = SavedWork.parse(JSON.parse(String(r.body)));
      ensure(
        w.project === project && w.work === r.work && !w.archived,
        'INCONSISTENT',
        'Work index differs from content',
      );
      return w;
    });
    const ids = batch.map((w) => w.work);
    const items: {
      work: string;
      seq: number;
      rev: number;
      review: boolean;
      execute: boolean;
      operation: string | null;
      openFeedback: number;
      observations: { recorded: number; sameGrant: number } | undefined;
      opinions: { recorded: number; sameGrant: number } | undefined;
      followUp: string[];
    }[] = [];
    if (ids.length) {
      const windows = batch.filter((w) => w.candidate !== null);
      // Count only the current candidate, revision and observation window.
      // A record count never implies its continued applicability.
      const counts = async (
        table: 'cx_observations' | 'cx_reviews',
        column: 'producer' | 'actor',
      ) => {
        const result = new Map<string, { recorded: number; sameGrant: number }>();
        if (!windows.length) return result;
        const params: (string | number | null)[] = [project, actor, Number(identity.epoch)];
        const groups = windows.map((w) => {
          const checks = ['work', 'rev', 'candidate', 'window_id'];
          const values = [w.work, w.rev, w.candidate, w.window];
          return (
            '(' + checks.map((key, i) => key + '=$' + params.push(values[i]!)).join(' AND ') + ')'
          );
        });
        const rows = await tx.rows(
          'SELECT work,COUNT(*) AS n,SUM(CASE WHEN epoch=$3 THEN 1 ELSE 0 END) AS same_grant FROM ' +
            table +
            ' WHERE project=$1 AND ' +
            column +
            '=$2 AND (' +
            groups.join(' OR ') +
            ') GROUP BY work',
          ...params,
        );
        for (const row of rows)
          result.set(String(row.work), {
            recorded: Number(row.n),
            sameGrant: state === 'active' ? Number(row.same_grant) : 0,
          });
        return result;
      };
      const facts = await counts('cx_observations', 'producer');
      const reviews = await counts('cx_reviews', 'actor');
      const feedback = await tx.rows(
        'SELECT work,body FROM cx_issues WHERE project=$1 AND work IN (' +
          ids.map((_, i) => '$' + (i + 2)).join(',') +
          ') ORDER BY work,seq LIMIT 1001',
        project,
        ...ids,
      );
      const open = new Map<string, number>();
      for (const r of feedback.slice(0, 1000)) {
        const issue = Feedback.parse(JSON.parse(String(r.body)));
        if (issue.reporter === actor && !issue.resolved)
          open.set(String(r.work), (open.get(String(r.work)) ?? 0) + 1);
      }
      for (const w of batch) {
        const review = w.assigned === actor;
        const execute = w.goal.executor === actor;
        const operation = w.pending?.actor === actor ? w.pending.id : null;
        const openFeedback = open.get(w.work) ?? 0;
        const observations = facts.get(w.work);
        const opinions = reviews.get(w.work);
        if (
          !review &&
          !execute &&
          !operation &&
          !openFeedback &&
          !observations &&
          !opinions &&
          feedback.length <= 1000
        )
          continue;
        items.push({
          work: w.work,
          seq: w.seq,
          rev: w.rev,
          review,
          execute,
          operation,
          openFeedback,
          observations,
          opinions,
          followUp: [
            ...(operation ? ['lookup-original'] : []),
            ...(review ? ['handoff-review'] : []),
            ...(execute ? ['inspect-executor'] : []),
            ...(openFeedback ? ['retest-feedback'] : []),
            ...(observations || opinions ? ['recheck-evidence'] : []),
            ...(feedback.length > 1000 ? ['inspect-feedback-history'] : []),
          ],
        });
      }
      return result(feedback.length > 1000);
    }
    return result(false);
    function result(feedbackTruncated: boolean) {
      return {
        ...identity,
        checkedAt,
        scope: 'Unarchived work in this page only. Recheck the current work before acting.',
        scanned: ids.length,
        items,
        feedbackTruncated,
        next:
          page.length > pageSize
            ? Buffer.from(JSON.stringify({ member, work: ids.at(-1) })).toString('base64url')
            : null,
      };
    }
  });
}
