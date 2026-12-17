import type { WorkScope } from './context/scope.js';
import type {
  Answer,
  Candidate,
  ConsumerTrace,
  Command,
  Check,
  Finding,
  Feedback,
  Work,
  Opinion,
  Principal,
  Receipt,
} from './schema.js';
import { bytesHash, digest } from './identity.js';

export type Coverage = 'pass' | 'fail' | 'conflict' | 'unknown';
export type Inspection = {
  event: number;
  trace: ConsumerTrace;
  focus:
    | 'components'
    | 'request'
    | 'response'
    | 'render'
    | 'selection'
    | 'outcome'
    | 'uncertain'
    | 'matched';
  components: { id: string; state: 'matched' | 'different' | 'unknown' }[];
  direct?: { check: string; event: number; outcome: Finding['outcome'] };
};
export type CellResult = {
  inspection?: Inspection;
  combination: string;
  check: string;
  criterion: Check;
  state: Coverage;
  facts: Finding[];
  excluded: { fact: Finding; reason: string }[];
  cellEvidence?: string;
  opinion?: Opinion;
};
export type Decision = {
  opinion: Opinion;
  by: string;
  at: number;
  event: number;
  evidence: string;
};
export type Snapshot = {
  answer?: Answer;
  work: Work;
  content: Candidate | null;
  findings: Finding[];
  issues: Feedback[];
  opinions: Decision[];
  complete: boolean;
  revoked: Set<string>;
  now: number;
};
/** A file may be delivered together with its manifest in one transaction. */
export function deliveredCandidate(c: Command): Candidate | undefined {
  if (c.type === 'open' || c.type === 'deliver') return c.content;
  return c.type === 'attach' ? c.delivery : undefined;
}
export function candidateId(c: Candidate) {
  return digest({
    components: [...c.components].sort((a, b) => (a.id < b.id ? -1 : 1)),
    configuration: c.configuration,
  });
}
export const goalId = (work: Work) => digest({ rev: work.rev, goal: work.goal });
export function reasonToExclude(f: Finding, s: Snapshot, criterion: Check): string | null {
  return exclusionFor(s)(f, criterion);
}
// Reuse the target hashes while scanning a single snapshot.
export function exclusionFor(s: Snapshot) {
  const policy = goalId(s.work),
    identity = s.content ? candidateId(s.content) : null;
  return (f: Finding, criterion: Check) => exclude(f, s, criterion, policy, identity);
}
function exclude(
  f: Finding,
  s: Snapshot,
  criterion: Check,
  policy: string,
  identity: string | null,
): string | null {
  const w = s.work;
  if (
    w.candidate !== f.candidate ||
    w.rev !== f.rev ||
    w.window !== f.window ||
    f.policy !== policy
  )
    return 'different-target';
  if (!s.content || identity !== w.candidate) return 'unbound';
  if (f.method === 'note') return 'attachment-only';
  if (f.method !== criterion.method) return 'different-method';
  if (w.goal.independent && (f.producer === w.author || f.producer === w.goal.executor))
    return 'not-independent';
  if (f.observedAt < w.windowOpened || f.observedAt > s.now) return 'expired';
  // A recorded mismatch in this window is still a reason to recheck the
  // consumer even after expiry or revocation. Neither establishes identity.
  if (!applicableBuild(f, s.content)) return 'wrong-components';
  if (s.revoked.has(f.producer) || s.revoked.has(f.producer + '/' + f.event)) return 'revoked';
  return s.now - f.observedAt >= w.goal.freshnessSeconds * 1000 ? 'expired' : null;
}
function applicableBuild(f: Finding, content: Candidate) {
  return (f.method === 'review' && !f.loaded.length) || matchesBuild(f, content);
}
export function matchesBuild(f: Finding, content: Candidate) {
  const observed = new Map(f.loaded.map((p) => [p.id, p.artifact]));
  return (
    observed.size === f.loaded.length &&
    observed.size === content.components.length &&
    content.components.every((p) => observed.get(p.id) === p.artifact)
  );
}
export function matchesRetestBuild(issue: Feedback, f: Finding, content: Candidate) {
  const scene = issue.reproduction?.scene;
  if (!scene) return applicableBuild(f, content);
  return matchesBuild(f, content) && matchesScene(issue, f);
}
function matchesScene(issue: Feedback, f: Finding) {
  const scene = issue.reproduction?.scene;
  if (!scene) return false;
  return f.loaded.some(
    (p) =>
      p.id === scene.component &&
      (issue.candidate !== f.candidate || p.artifact === scene.artifact),
  );
}
const key = (c: { combination: string; check: string }) => c.combination + '/' + c.check;
function coverage(fs: Finding[]): Coverage {
  const pass = fs.some((f) => f.outcome === 'pass'),
    fail = fs.some((f) => f.outcome === 'fail');
  if (fail) return pass ? 'conflict' : 'fail';
  if (!pass || fs.some((f) => f.outcome === 'unknown')) return 'unknown';
  return 'pass';
}
export function matchesConfirmation(
  issue: Feedback,
  confirmation: Receipt['retest'],
  proof: Receipt['retest'],
) {
  return (
    !!proof &&
    (confirmation
      ? confirmation.event === proof.event && confirmation.finding === proof.finding
      : !issue.reproduction)
  );
}
// A close command must use exactly the same witness the reviewer was shown.
// The projection is derived, never a stored opinion or an additional observation.
export type Retest = {
  candidate: string | null;
  state:
    | 'verified'
    | 'withdrawn'
    | 'waiting'
    | 'incomplete'
    | 'unconfirmed'
    | 'conflict'
    | 'failed'
    | 'ready';
  event?: number;
  observedAt?: number;
  factIndex?: number;
  finding?: string;
};
// Facts arrive in event/slot order, but a later submission can contain an
// earlier observation. Keep the newest submission for each time threshold.
// This avoids scanning the same long history for every report on a cell.
function witnessLookup(facts: Finding[], eligible?: (f: Finding) => boolean) {
  const indices: number[] = [];
  let maxTime = 0;
  for (let i = facts.length - 1; i >= 0; i--) {
    const f = facts[i]!;
    if (f.observedAt <= maxTime || (eligible && !eligible(f))) continue;
    maxTime = f.observedAt;
    indices.push(i);
  }
  return (q: Feedback) => {
    let lo = 0,
      hi = indices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (facts[indices[mid]!]!.observedAt <= q.openedAt) lo = mid + 1;
      else hi = mid;
    }
    const i = indices[lo];
    return i !== undefined && facts[i]!.event > q.opened ? i : -1;
  };
}
function witnesses(cell: CellResult, identifiedBuild: (f: Finding) => boolean) {
  const latest = witnessLookup(cell.facts);
  const identified = witnessLookup(cell.facts, identifiedBuild);
  const excluded = cell.excluded.reduce(
    (event, { fact }) => (fact.method === 'note' ? event : Math.max(event, fact.event)),
    0,
  );
  const hashes = new Map<Finding, string>();
  return { cell, latest, identified, excluded, hashes };
}
function retestFor(
  q: Feedback,
  index: ReturnType<typeof witnesses> | undefined,
  s: Snapshot,
): Retest {
  if (q.resolved) return { candidate: q.resolved.on, state: q.resolved.kind };
  const { candidate, pending } = s.work;
  if (!s.complete) return { candidate, state: 'incomplete' };
  if (!candidate || !index) return { candidate, state: 'waiting' };
  if (pending) return { candidate, state: 'unconfirmed' };
  const { cell, latest, identified, excluded, hashes } = index;
  const scene = q.reproduction?.scene;
  const factIndex = scene && cell.state === 'pass' ? identified(q) : latest(q);
  const witness = cell.facts[factIndex];
  if (!witness || (scene && cell.state === 'pass' && !matchesScene(q, witness))) {
    return { candidate, state: excluded > q.opened || latest(q) >= 0 ? 'unconfirmed' : 'waiting' };
  }
  const observation = {
    candidate,
    event: witness.event,
    observedAt: witness.observedAt,
    factIndex,
  };
  if (cell.state === 'pass' && witness.outcome === 'pass') {
    const finding = hashes.get(witness) ?? digest(witness);
    hashes.set(witness, finding);
    return { ...observation, state: 'ready', finding };
  }
  return {
    ...observation,
    state:
      cell.state === 'conflict' ? 'conflict' : cell.state === 'fail' ? 'failed' : 'unconfirmed',
  };
}
// A reading aid for one observation, never an input to coverage or acceptance.
// Only join direct checks from the same adapter batch after applying eligibility.
function inspectConsumer(
  row: CellResult,
  fact: Finding,
  content: Candidate,
  cells: Map<string, CellResult>,
  drift: boolean,
): Inspection {
  const trace = fact.consumer!;
  const loaded = new Map(fact.loaded.map((c) => [c.id, c.artifact]));
  const components: Inspection['components'] = content.components.map(({ id, artifact }) => ({
    id,
    state: !loaded.has(id) ? 'unknown' : loaded.get(id) === artifact ? 'matched' : 'different',
  }));
  const focus = (): Inspection['focus'] => {
    if (drift) return 'components';
    if (fact.outcome === 'unknown') return 'uncertain';
    if (fact.outcome === 'pass') return 'matched';
    if (trace.request === 'absent' || trace.request === 'different') return 'request';
    if (trace.request !== 'matched') return 'uncertain';
    if (
      trace.response === 'different' ||
      (trace.status !== null && (trace.status < 200 || trace.status >= 300))
    )
      return 'response';
    if (trace.response === 'matched' && trace.render === 'different') return 'render';
    if (trace.requireSelection && trace.selection === 'changed') return 'selection';
    if (trace.response === 'matched' && trace.render === 'matched' && trace.outcome === 'different')
      return 'outcome';
    return 'uncertain';
  };
  const result: Inspection = { event: fact.event, trace, focus: focus(), components };
  const peer = trace.direct && cells.get(row.combination + '/' + trace.direct);
  if (!drift && peer && peer !== row && peer.state !== 'conflict') {
    const same = peer.facts.filter(
      (p) =>
        p.event === fact.event &&
        p.producer === fact.producer &&
        p.method === 'automated' &&
        !p.consumer &&
        p.route === fact.route &&
        p.outcome === peer.state,
    );
    if (same.length === 1)
      result.direct = { check: peer.check, event: fact.event, outcome: same[0]!.outcome };
  }
  return result;
}

export function evaluate(s: Snapshot, viewer: Principal) {
  const { work: w } = s;
  const byID = new Map(w.goal.checks.map((c) => [c.id, c]));
  const indexed = new Map<string, Finding[]>();
  for (const f of s.findings) {
    const k = key(f);
    const values = indexed.get(k) ?? [];
    values.push(f);
    indexed.set(k, values);
  }
  const cells: CellResult[] = [];
  const inspect = new Map<CellResult, { fact: Finding; drift: boolean }>();
  const byCell = new Map<string, ReturnType<typeof witnesses>>();
  const policy = goalId(w),
    identity = s.content ? candidateId(s.content) : null;
  let wrongRoute = false;
  for (const group of w.goal.combinations) {
    for (const check of group.checks) {
      const criterion = byID.get(check)!;
      const row: CellResult = {
        combination: group.id,
        check,
        criterion,
        facts: [],
        excluded: [],
        state: 'unknown',
      };
      let wrongEvent = 0,
        wrongTime = 0;
      for (const f of indexed.get(key(row)) ?? []) {
        const reason = exclude(f, s, criterion, policy, identity);
        if (reason === 'wrong-components') {
          wrongEvent = Math.max(wrongEvent, f.event);
          wrongTime = Math.max(wrongTime, f.observedAt);
        }
        if (reason) row.excluded.push({ fact: f, reason });
        else row.facts.push(f);
      }
      row.state = coverage(row.facts);
      // Only a subsequent, applicable observation of the complete build can
      // resolve drift. A subjective review may pass without identifying bytes.
      const identifiedBuild = (f: Finding) =>
        f.loaded.length > 0 && f.event > wrongEvent && f.observedAt > wrongTime;
      const drift = wrongEvent > 0 && !row.facts.some(identifiedBuild);
      if (drift && criterion.category !== 'explore') wrongRoute = true;
      if (row.state === 'pass' && (drift || !s.complete)) row.state = 'unknown';
      if (s.complete && row.state !== 'conflict') {
        // A wrong build can still explain why this run was excluded. Never
        // replay a stale diagnosis or let an old match mask a newer mismatch.
        const selection = drift
          ? row.excluded
              .filter((x) => x.reason === 'wrong-components' && x.fact.event === wrongEvent)
              .map((x) => x.fact)
          : row.facts.filter((f) => f.outcome === row.state);
        const fact = selection.at(-1);
        if (
          fact?.consumer &&
          fact.method === 'automated' &&
          fact.observedAt + w.goal.freshnessSeconds * 1000 > s.now &&
          !s.revoked.has(fact.producer) &&
          !s.revoked.has(fact.producer + '/' + fact.event)
        )
          inspect.set(row, { fact, drift });
      }
      cells.push(row);
      if (s.issues.length && s.complete) byCell.set(key(row), witnesses(row, identifiedBuild));
    }
  }
  if (s.content && inspect.size) {
    const lookup = new Map(cells.map((c) => [key(c), c]));
    for (const [row, { fact, drift }] of inspect)
      row.inspection = inspectConsumer(row, fact, s.content, lookup, drift);
  }
  const required = cells.filter((c) => c.criterion.category !== 'explore');
  const blockers = s.issues.filter((i) => !i.resolved);
  const cellBasis = (c: CellResult) => ({
    cell: key(c),
    state: c.state,
    // The cell and target above bind check, combination and eligibility.
    // Fixed columns avoid repeated recursive key sorting on large result pages.
    records: bytesHash(
      JSON.stringify(
        c.facts.map((f) => [
          f.outcome,
          f.actual,
          f.reference,
          f.observedAt,
          f.route,
          f.loaded.map(({ id, artifact }) => [id, artifact]),
          f.producer,
          f.method,
          f.operator ?? null,
          f.consumer ?? null,
          f.event,
          f.rev,
          f.candidate,
          f.window,
          f.policy,
        ]),
      ),
    ),
    history:
      indexed
        .get(key(c))
        ?.filter((f) => f.method !== 'note')
        .map((f) => f.event) ?? [],
  });
  const evidence = digest({
    candidate: w.candidate,
    goal: policy,
    window: w.window,
    assignment: w.assignment,
    cells: required.map(cellBasis),
    complete: s.complete,
    issues: s.issues,
  });
  // A change to one exploratory cell must not retire decisions on mandatory checks.
  // Include its event history so expiry of a later conflict cannot restore an old vote.
  for (const row of cells)
    if (row.criterion.category === 'explore')
      row.cellEvidence = digest({ evidence, cell: cellBasis(row) });
  const opinions = new Map<string, Decision>();
  for (const d of s.opinions)
    if (d.evidence === evidence && d.by === w.assigned && !s.revoked.has(d.by)) {
      const previous = opinions.get(key(d.opinion));
      if (!previous || d.event > previous.event) opinions.set(key(d.opinion), d);
    }
  for (const row of cells) {
    const op = opinions.get(key(row));
    if (op && op.opinion.cellEvidence === row.cellEvidence) row.opinion = op.opinion;
  }
  const mayReview =
    viewer.roles.includes('reviewer') &&
    w.assigned === viewer.actor &&
    (!w.goal.independent || ![w.author, w.goal.executor].includes(viewer.actor));
  const scope: WorkScope = w.agreement.scope;
  const ready = Boolean(
    scope.outcome === 'delivery' &&
      !w.pending &&
      !w.goal.pendingRule &&
      w.candidate &&
      s.content &&
      required.length &&
      s.complete &&
      required.every((c) => c.state === 'pass'),
  );
  const accepted =
    ready && !blockers.length && required.every((c) => c.opinion?.stance === 'accept');
  const failed = required.filter((c) => c.state === 'fail');
  const rejected = required.some((c) => c.opinion?.stance === 'reject');
  const next = () => {
    if (w.pending) return 'lookup-original';
    if (w.archived) return 'archived';
    if (w.goal.pendingRule) return 'resolve-rule';
    if (w.reply && s.answer) return 'read-answer';
    if (scope.outcome === 'explanation') return 'explain';
    if (scope.outcome === 'patch') return 'prepare-patch';
    if (!w.candidate) return 'deliver';
    if (required.some((c) => c.state === 'conflict')) return 'investigate-conflict';
    const api = new Set(failed.filter((c) => c.criterion.subject === 'api').map(key));
    const web = failed.filter((c) => c.criterion.subject === 'web');
    // A browser sending the wrong request says nothing about the response
    // to the expected request. A matching direct observation can test it.
    if (api.size) {
      const paired = web.some(
        ({ combination, inspection }) =>
          inspection?.focus === 'request' &&
          inspection.direct?.outcome === 'fail' &&
          api.has(key({ combination, check: inspection.direct.check })),
      );
      return paired ? 'trace-both' : 'trace-service';
    }
    if (web.some((c) => c.inspection?.focus === 'components')) return 'check-components';
    if (web.some((c) => c.inspection?.focus === 'request')) return 'trace-client';
    if (web.some((c) => c.inspection?.focus === 'response')) return 'trace-response';
    if (web.some((c) => c.inspection?.focus === 'render')) return 'trace-render';
    if (web.some((c) => c.inspection?.focus === 'selection')) return 'trace-selection';
    if (web.some((c) => c.inspection?.focus === 'outcome')) return 'trace-outcome';
    if (web.some((c) => !c.inspection)) return 'check-page';
    if (failed.length) return 'reproduce';
    if (!s.complete) return 'finish-reading';
    if (!ready && wrongRoute) return 'check-components';
    if (!ready) return 'collect-evidence';
    if (blockers.length) return 'retest-feedback';
    if (rejected) return 'address-review';
    if (accepted) return 'accepted';
    if (!w.assigned) return 'assign-review';
    return mayReview ? 'review' : 'await-review';
  };
  return {
    work: w,
    content: s.content,
    cells,
    issues: s.issues.map((q) => ({ ...q, retest: retestFor(q, byCell.get(key(q)), s) })),
    evidence,
    complete: s.complete,
    ready,
    accepted,
    independent: w.goal.independent,
    mayReview,
    ...(s.answer ? { answer: s.answer } : {}),
    action: next() as ReturnType<typeof next>,
    scope,
    required: required.length,
    passing: required.filter((c) => c.state === 'pass').length,
  };
}
export type Result = ReturnType<typeof evaluate>;
