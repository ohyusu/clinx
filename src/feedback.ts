import { matchesHistory, RecordedCommand } from './schema.js';
import { digest, ensure } from './identity.js';
import {
  Candidate,
  Command,
  Feedback,
  Finding,
  Receipt,
  FeedbackHistory,
  type Goal,
} from './schema.js';
import { sameCheckOrigin } from './context/requirements.js';
import type { Connection } from './storage/database.js';
import { candidateId, matchesRetestBuild, matchesConfirmation } from './verify.js';
// Resolve the exact observation selected by the closer. A newer passing
// observation cannot replace missing evidence from the original retest.
async function retestGrant(tx: Connection, project: string, issue: Feedback, close: Receipt) {
  const proof = close.retest;
  if (!proof || proof.event <= issue.opened) return null;
  const observations = await tx.rows(
    `SELECT o.body,o.producer,o.epoch,o.slot,l.receipt FROM cx_observations o
     JOIN cx_log l ON l.project=o.project AND l.work=o.work AND l.seq=o.seq
     WHERE o.project=$1 AND o.work=$2 AND o.rev=$3 AND o.candidate=$4 AND o.window_id=$5 AND o.seq=$6
     ORDER BY o.slot LIMIT 257`,
    project,
    close.work,
    close.rev,
    close.candidate,
    close.window,
    proof.event,
  );
  if (observations.length > 256) return null;
  for (const row of observations) {
    const fact = Finding.parse(JSON.parse(String(row.body)));
    if (digest(fact) !== proof.finding) continue;
    const receipt = Receipt.parse(JSON.parse(String(row.receipt)));
    if (
      fact.event !== proof.event ||
      fact.observedAt <= issue.openedAt ||
      fact.observedAt > receipt.at ||
      fact.check !== issue.check ||
      fact.combination !== issue.combination ||
      fact.producer !== row.producer ||
      fact.outcome !== 'pass' ||
      fact.method === 'note' ||
      receipt.type !== 'record' ||
      receipt.seq !== fact.event ||
      receipt.work !== close.work ||
      receipt.actor !== fact.producer ||
      receipt.epoch !== row.epoch ||
      receipt.rev !== close.rev ||
      fact.rev !== close.rev ||
      receipt.candidate !== close.candidate ||
      fact.candidate !== close.candidate ||
      receipt.window !== close.window ||
      fact.window !== close.window
    )
      return null;
    const [log] = await tx.rows(
      'SELECT body,actor,request,hash FROM cx_log WHERE project=$1 AND work=$2 AND seq=$3',
      project,
      close.work,
      receipt.seq,
    );
    if (!log) return null;
    const command = Command.parse(JSON.parse(String(log.body)));
    if (
      command.type !== 'record' ||
      command.work !== receipt.work ||
      command.rev !== receipt.rev ||
      command.candidate !== receipt.candidate ||
      command.window !== receipt.window ||
      command.requestId !== receipt.requestId ||
      command.expected !== receipt.seq - 1 ||
      log.actor !== receipt.actor ||
      log.request !== receipt.requestId ||
      digest({ command, mode: fact.method === 'review' ? 'manual' : 'adapter' }) !== log.hash
    )
      return null;
    const item = command.items[Number(row.slot)];
    if (!item || item.operator !== fact.operator || digest({ ...fact, ...item }) !== digest(fact))
      return null;
    return { receipt, fact };
  }
  return null;
}

// Historical inspection is read only. Current authorization for reuse is checked separately.
export async function verifiedTrace(
  tx: Connection,
  project: string,
  rule: { work: string; issue: string },
) {
  const [row] = await tx.rows(
    'SELECT body FROM cx_issues WHERE project=$1 AND work=$2 AND id=$3',
    project,
    rule.work,
    rule.issue,
  );
  if (!row) return null;
  const issue = Feedback.parse(JSON.parse(String(row.body)));
  const fixed = issue.resolved;
  if (issue.id !== rule.issue || fixed?.kind !== 'verified' || fixed.event <= issue.opened)
    return null;
  const events = await tx.rows(
    'SELECT seq,actor,body,receipt,hash,request FROM cx_log WHERE project=$1 AND work=$2 AND seq IN ($3,$4) ORDER BY seq',
    project,
    rule.work,
    issue.opened,
    fixed.event,
  );
  if (events.length !== 2) return null;
  const [first, last] = events.map((e) => {
    const c = Command.parse(JSON.parse(String(e.body)));
    const r = Receipt.parse(JSON.parse(String(e.receipt)));
    ensure(
      r.work === rule.work &&
        c.work === r.work &&
        r.actor === e.actor &&
        r.type === c.type &&
        c.requestId === r.requestId &&
        r.seq === e.seq &&
        c.expected === r.seq - 1 &&
        e.request === r.requestId &&
        digest({ command: c, mode: 'record' }) === e.hash,
      'INCONSISTENT',
      'Feedback history identity mismatch',
    );
    return { c, r };
  });
  if (
    first?.c.type !== 'feedback' ||
    last?.c.type !== 'close' ||
    first.c.candidate !== issue.candidate ||
    first.r.candidate !== issue.candidate ||
    first.c.window !== first.r.window ||
    last.c.window !== last.r.window ||
    first.c.rev !== issue.rev ||
    first.r.rev !== issue.rev ||
    last.c.rev !== last.r.rev ||
    first.r.actor !== issue.reporter ||
    first.r.at !== issue.openedAt ||
    first.c.issue.check !== issue.check ||
    first.c.issue.combination !== issue.combination ||
    first.c.issue.description !== issue.description ||
    digest(first.c.issue.reproduction ?? null) !== digest(issue.reproduction ?? null) ||
    !matchesConfirmation(issue, last.c.confirmed, last.r.retest) ||
    last.c.issueId !== issue.id ||
    last.r.actor !== fixed.by ||
    last.c.reason !== fixed.reason ||
    last.c.candidate !== fixed.on ||
    last.r.candidate !== fixed.on
  )
    return null;
  const witness = await retestGrant(tx, project, issue, last.r);
  if (!witness) return null;
  const history = await resolveHistory(tx, project, rule.work, issue, witness.fact, last.r);
  if (!history) return null;
  return { first, last, issue, witness: witness.receipt, history };
}

// Work revisions start at one and advance only on 'revise'. Locate the
// defining command by primary key, without scanning other users' reports.
async function goalAt(
  tx: Connection,
  project: string,
  work: string,
  revision: number,
  upper: number,
) {
  let lo = 1,
    hi = upper;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const [row] = await tx.rows(
      'SELECT receipt FROM cx_log WHERE project=$1 AND work=$2 AND seq=$3',
      project,
      work,
      mid,
    );
    ensure(row, 'INCONSISTENT', 'Incomplete work history', 500);
    const receipt = Receipt.parse(JSON.parse(String(row.receipt)));
    ensure(
      receipt.work === work && receipt.seq === mid,
      'INCONSISTENT',
      'Mismatched work history',
      500,
    );
    if (receipt.rev < revision) lo = mid + 1;
    else hi = mid;
  }
  const [row] = await tx.rows(
    'SELECT receipt,body,actor,hash,request FROM cx_log WHERE project=$1 AND work=$2 AND seq=$3',
    project,
    work,
    lo,
  );
  ensure(row, 'INCONSISTENT', 'Missing goal history', 500);
  const command = RecordedCommand.parse(JSON.parse(String(row.body)));
  const receipt = Receipt.parse(JSON.parse(String(row.receipt)));
  ensure(
    (command.type === 'open' || command.type === 'revise') &&
      matchesHistory(project, work, lo, command, receipt) &&
      receipt.rev === revision &&
      row.actor === receipt.actor &&
      row.request === command.requestId &&
      digest({ command, mode: 'record' }) === row.hash,
    'INCONSISTENT',
    'Mismatched original goal',
    500,
  );
  return command.goal;
}
export async function historicalRetest(tx: Connection, project: string, work: string, id: string) {
  const trace = await verifiedTrace(tx, project, { work, issue: id });
  ensure(trace, 'NOT_FOUND', 'No matching verified feedback for this work', 404);
  return trace.history;
}
async function resolveHistory(
  tx: Connection,
  project: string,
  work: string,
  issue: Feedback,
  observation: Finding,
  closure: Receipt,
) {
  const goal = await goalAt(tx, project, work, issue.rev, issue.opened);
  const verified =
    issue.rev === observation.rev
      ? goal
      : await goalAt(tx, project, work, observation.rev, observation.event);
  const [row] = await tx.rows(
    'SELECT author,body FROM cx_candidates WHERE project=$1 AND work=$2 AND rev=$3 AND id=$4',
    project,
    work,
    closure.rev,
    closure.candidate,
  );
  if (!row || row.author !== verified.executor) return null;
  const content = Candidate.parse(JSON.parse(String(row.body)));
  return reconstructRetest(project, work, issue, observation, closure, goal, verified, content);
}
// A sealed record is checked at closure time. Live permissions and freshness for
// a new decision must still be evaluated against the current workspace.
export function reconstructRetest(
  project: string,
  work: string,
  issue: Feedback,
  observation: Finding,
  closure: Receipt,
  goal: Goal,
  verified: Goal,
  content: Candidate,
) {
  if (
    observation.policy !== digest({ rev: observation.rev, goal: verified }) ||
    observation.observedAt > closure.at ||
    closure.at - observation.observedAt >= verified.freshnessSeconds * 1000 ||
    (verified.independent &&
      (observation.producer === verified.executor || closure.actor === verified.executor)) ||
    candidateId(content) !== closure.candidate ||
    !matchesRetestBuild(issue, observation, content)
  )
    return null;
  const group = goal.combinations.find((c) => c.id === issue.combination);
  const criterion = goal.checks.find((c) => c.id === issue.check);
  const newer = verified.combinations.find((c) => c.id === issue.combination);
  const check = verified.checks.find((c) => c.id === issue.check);
  if (
    !(
      criterion &&
      group &&
      newer &&
      check &&
      newer.checks.includes(issue.check) &&
      group.environment === newer.environment &&
      group.consumer === newer.consumer &&
      group.data === newer.data &&
      sameCheckOrigin(goal, verified, issue.check) &&
      digest({ ...criterion, origin: null }) === digest({ ...check, origin: null })
    )
  )
    return null;
  const resolved = FeedbackHistory.safeParse({
    project,
    work,
    issue,
    criterion,
    group,
    observation,
    closure,
  });
  return resolved.success ? resolved.data : null;
}
