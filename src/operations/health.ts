import { verifyBytes } from '../artifacts.js';
import { Study, Measurement } from '../evaluation/model.js';
import { outcome, reviewStudy } from '../evaluation/report.js';
import { digest, ensure } from '../identity.js';
import { reconstructRetest } from '../feedback.js';
import {
  artifactMaxBytes,
  Candidate,
  Command,
  Feedback,
  Finding,
  Id,
  Receipt,
  Role,
  SavedWork as Work,
  matchesAnswer,
  boundAgreement,
  RecordedCommand,
  type Agreement,
  type Goal,
} from '../schema.js';
import {
  candidateId,
  deliveredCandidate,
  evaluate,
  matchesConfirmation,
  type Snapshot as EvaluationSnapshot,
} from '../verify.js';
import { columns, type Data, type Row, type Snapshot, type Table } from './snapshot.js';

const pair = (...parts: unknown[]) => JSON.stringify(parts);
const workKey = (r: Row) => pair(r.project, r.work);
function assertIntegrity(ok: unknown): asserts ok {
  ensure(
    ok,
    'INCONSISTENT',
    'Storage identity, receipt sequence or linked records are inconsistent',
  );
}
export function tableManifest(tables: Data) {
  return Object.fromEntries(
    (Object.keys(tables) as Table[]).sort().map((t) => {
      const fields = columns(t);
      return [
        t,
        {
          rows: tables[t].length,
          digest: digest(tables[t].map((row) => digest(fields.map((k) => row[k]))).sort()),
        },
      ];
    }),
  );
}
function costs(records: Row[], members: Map<string, Row>) {
  const unverified = new Set<string>();
  function decode(row: Row) {
    const raw = JSON.parse(String(row.body));
    const value = raw.format === 1 ? raw.value : raw;
    assertIntegrity(digest(value) === row.hash);
    const member = members.get(pair(row.project, row.actor));
    if (
      raw.format !== 1 ||
      !member?.active ||
      raw.epoch !== member.epoch ||
      (member.expires !== null && Number(member.expires) <= Date.now())
    ) {
      if (row.topic === 'study') unverified.add(pair(row.project, row.id));
      else if (String(row.topic).startsWith('measurements/'))
        unverified.add(pair(row.project, value.study));
    }
    return value;
  }
  const studies = new Map<string, Study>();
  const measured = new Map<string, { measurement: Measurement; judge: string }[]>();
  for (const row of records) {
    const value = decode(row);
    if (row.topic === 'study') {
      const study = Study.parse(value);
      assertIntegrity(study.id === row.id);
      studies.set(pair(row.project, row.id), study);
    }
  }
  for (const row of records) {
    if (!String(row.topic).startsWith('measurements/')) continue;
    const measurement = Measurement.parse(decode(row));
    const group = pair(row.project, measurement.study),
      study = studies.get(group);
    assertIntegrity(
      study &&
        row.topic === 'measurements/' + measurement.study &&
        row.id === digest([measurement.unit, measurement.arm]),
    );
    const values = measured.get(group) ?? [];
    values.push({ measurement, judge: Id.parse(row.actor) });
    measured.set(group, values);
  }
  return [...studies].map(([group, study]) => {
    const { byArm, arms, status } = reviewStudy(study, measured.get(group) ?? []);
    const assigned = study.units.length * study.arms.length;
    const missing = arms.reduce((n, arm) => n + arm.usageCoverage.missingAssignment, 0);
    const unobservedUse = arms.reduce((n, arm) => n + arm.usageCoverage.unknown, 0);
    let missingCost = 0,
      missingTime = 0,
      unknown = 0,
      stable = 0,
      subtotal = 0n;
    for (const unit of study.units)
      for (const arm of study.arms) {
        const sample = byArm.get(arm.id)!.get(unit.id)?.measurement;
        const result = outcome(study, sample);
        if (!sample || ['lost', 'unknown'].includes(sample.outcome)) unknown++;
        if (!sample || sample.activeSeconds === null || sample.waitingSeconds === null)
          missingTime++;
        if (result.cost === null) missingCost++;
        else subtotal += BigInt(result.cost);
        if (result.stable) stable++;
      }
    return {
      study: digest(group),
      currentSigners: !unverified.has(group),
      status: unverified.has(group) && status !== 'stop' ? 'authorization-changed' : status,
      severe: arms.reduce((n, arm) => n + arm.severe, 0),
      contaminated: arms.reduce((n, arm) => n + arm.contaminated, 0),
      incompleteObservation: arms.reduce((n, arm) => n + arm.incompleteObservation, 0),
      falseComplete: arms.reduce((n, arm) => n + arm.falseComplete, 0),
      rework: arms.reduce((n, arm) => n + arm.rework, 0),
      adjacentRegression: arms.reduce((n, arm) => n + arm.adjacentRegression, 0),
      incomparable: arms.reduce((n, arm) => n + (arm.outcomes.incomparable ?? 0), 0),
      phase: study.phase,
      currency: study.currency,
      assigned,
      missing,
      missingCost,
      missingTime,
      unobservedUse,
      unknown,
      stable,
      completeRowsSubtotalMinor: subtotal.toString(),
      totalMinor: missingCost ? null : subtotal.toString(),
    };
  });
}

export function inspectSnapshot(s: Snapshot) {
  const t = s.tables;
  const members = new Map(t.cx_members.map((r) => [pair(r.project, r.actor), r]));
  const projects = new Set(t.cx_projects.map((p) => Id.parse(p.project)));
  for (const m of members.values()) {
    const grants = Role.array().parse(JSON.parse(String(m.roles)));
    assertIntegrity(
      projects.has(Id.parse(m.project)) &&
        (m.active === 1 ? grants.length > 0 : m.active === 0 && grants.length === 0 && !m.token),
    );
    assertIntegrity(
      (m.limited_work === null && m.expires === null) ||
        (m.active === 1 &&
          typeof m.expires === 'string' &&
          /^\d{16}$/.test(m.expires) &&
          Number(m.expires) > 0 &&
          Number(m.expires) <= 8640000000000000 &&
          (m.limited_work === null
            ? !grants.includes('owner')
            : Id.safeParse(m.limited_work).success &&
              grants.every((r) => r === 'reader' || r === 'reviewer'))),
    );
    Id.parse(m.actor);
  }
  const candidates = new Map(
    t.cx_candidates.map((row) => {
      const c = Candidate.parse(JSON.parse(String(row.body)));
      assertIntegrity(candidateId(c) === row.id);
      return [pair(row.project, row.work, row.rev, row.id), c];
    }),
  );
  const work = new Map<string, EvaluationSnapshot>();
  const sequences = new Map<string, Set<number>>();
  for (const row of t.cx_works) {
    const w = Work.parse(JSON.parse(String(row.body)));
    assertIntegrity(
      projects.has(w.project) &&
        w.project === row.project &&
        w.work === row.work &&
        w.seq === row.seq &&
        +w.archived === row.archived &&
        w.assigned === row.assigned,
    );
    const content =
      w.candidate === null ? null : candidates.get(pair(w.project, w.work, w.rev, w.candidate));
    assertIntegrity(content !== undefined);
    work.set(workKey(row), {
      work: w,
      now: Date.now(),
      content,
      issues: [],
      opinions: [],
      findings: [],
      complete: true,
      revoked: new Set(),
    });
    sequences.set(workKey(row), new Set());
  }
  const claims = new Map<string, string>(),
    opinions = new Map<string, string>();
  const goals = new Map<string, Goal>();
  const tickets = new Map<string, { command: Command; receipt: Receipt }>();
  const resolutions = new Map<string, { command: Command; receipt: Receipt }>();
  const retests = new Map<string, Finding | null>();
  let requiredFindings = 0,
    requiredReviews = 0,
    delivered = 0,
    issued = 0;
  // Replay by work sequence. A withdrawal may be followed by a new grant
  // for identical bytes, or may be the last event while a probe is pending.
  const files = new Map<string, Map<string, Extract<Command, { type: 'attach' }>>>();
  const reservations = new Map<
    string,
    { command: Extract<Command, { type: 'reserve' }>; receipt: Receipt }
  >();
  const assignment = new Map<string, { actor: string | null; seq: number }>();
  const agreements = new Map<string, Agreement>();
  const replies = new Map<string, { event: number; by: string; at: number; digest: string }>();
  const previews = new Map<string, { url: string | null; by: string; event: number }>();
  const current = new Map<
    string,
    { candidate: string | null; rev: number; author: string | null }
  >();
  for (const row of [...t.cx_log].sort((a, b) => Number(a.seq) - Number(b.seq))) {
    const key = workKey(row),
      w = work.get(key)?.work;
    const r = Receipt.parse(JSON.parse(String(row.receipt))),
      c = RecordedCommand.parse(JSON.parse(String(row.body)));
    assertIntegrity(
      w &&
        r.work === row.work &&
        c.work === r.work &&
        c.type === r.type &&
        r.actor === row.actor &&
        r.seq === row.seq &&
        r.seq <= w.seq &&
        r.requestId === row.request &&
        row.reserved === (c.type === 'reserve' ? c.operation : null) &&
        c.requestId === r.requestId &&
        r.seq === c.expected + 1 &&
        Number(members.get(pair(row.project, r.actor))?.epoch) >= r.epoch &&
        ['record', 'manual', 'adapter'].some((mode) => digest({ command: c, mode }) === row.hash),
    );
    if (c.type === 'open' || c.type === 'revise') {
      const previous = agreements.get(key);
      assertIntegrity(
        r.agreement &&
          r.rev === (previous?.rev ?? 0) + 1 &&
          (c.type === 'open') === !previous &&
          boundAgreement(w.project, w.work, c.goal, r.rev, r.seq, r.agreement),
      );
      agreements.set(key, r.agreement);
    }
    if (c.type === 'open' || c.type === 'revise' || c.type === 'assign' || c.type === 'claim') {
      assignment.set(key, {
        actor: c.type === 'claim' ? r.actor : c.type === 'assign' ? c.reviewer : c.goal.reviewer,
        seq: c.type === 'revise' ? (assignment.get(key)?.seq ?? 1) : r.seq,
      });
    }
    const delivery = deliveredCandidate(c);
    if (c.type === 'open' || c.type === 'revise' || delivery) {
      previews.delete(key);
      replies.delete(key);
      current.set(key, {
        candidate: r.candidate,
        rev: r.rev,
        author: r.candidate ? r.actor : null,
      });
    }
    if (c.type === 'revise' || delivery || c.type === 'archive') files.delete(key);
    if (c.type === 'attach' || c.type === 'detach') {
      const source = current.get(key);
      assertIntegrity(
        source &&
          source.candidate === c.candidate &&
          source.rev === c.rev &&
          r.candidate === c.candidate &&
          r.rev === c.rev &&
          r.window === c.window &&
          row.hash === digest({ command: c, mode: 'record' }),
      );
      const active = files.get(key) ?? new Map<string, Extract<Command, { type: 'attach' }>>();
      const previous = active.get(c.component);
      if (c.type === 'attach') {
        const candidate = candidates.get(pair(row.project, row.work, r.rev, r.candidate));
        assertIntegrity(
          !previous &&
            c.project === row.project &&
            c.publisher === r.actor &&
            c.publisher === source.author &&
            c.publisherEpoch === r.epoch &&
            candidate?.components.some((x) => x.id === c.component && x.artifact === c.artifact) &&
            (c.recipient === null
              ? c.recipientEpoch === null
              : c.recipient === assignment.get(key)?.actor &&
                c.recipientEpoch !== null &&
                Number(members.get(pair(c.project, c.recipient))?.epoch) >= c.recipientEpoch),
        );
        active.set(c.component, c);
        assertIntegrity(
          [...active.values()].reduce((n, x) => n + x.size, 0) <= 2 * artifactMaxBytes,
        );
        files.set(key, active);
      } else {
        assertIntegrity(
          previous && previous.artifact === c.artifact && previous.expected + 1 === c.event,
        );
        active.delete(c.component);
      }
    }
    if (c.type === 'reserve') reservations.set(key, { command: c, receipt: r });
    else if (c.type !== 'detach') reservations.delete(key);
    if (r.seq === w.seq) {
      assertIntegrity(r.candidate === w.candidate && r.window === w.window && r.rev === w.rev);
      assertIntegrity(
        assignment.get(key)?.actor === w.assigned &&
          assignment.get(key)?.seq === w.assignment &&
          current.get(key)?.candidate === w.candidate &&
          current.get(key)?.author === w.author,
      );
    }
    if (c.type === 'open' || c.type === 'revise') {
      const revision = pair(row.project, row.work, r.rev);
      assertIntegrity(!goals.has(revision));
      goals.set(revision, c.goal);
    }
    if (c.type === 'record') {
      assertIntegrity(c.items.every((item) => item.observedAt <= r.at));
      const method =
        digest({ command: c, mode: 'record' }) === row.hash
          ? 'note'
          : digest({ command: c, mode: 'adapter' }) === row.hash
            ? 'automated'
            : 'review';
      requiredFindings += c.items.length;
      for (const [i, item] of c.items.entries())
        claims.set(
          pair(row.project, row.work, row.seq, i),
          digest({ item, method, actor: row.actor, epoch: r.epoch }),
        );
    }
    if (c.type === 'review')
      for (const [i, opinion] of c.opinions.entries())
        opinions.set(
          pair(row.project, row.work, row.seq, i),
          digest({
            body: { opinion, by: row.actor, event: row.seq, evidence: c.evidence, at: r.at },
            epoch: r.epoch,
          }),
        );
    if (c.type === 'restart' && c.preview !== undefined)
      previews.set(key, { url: c.preview, by: r.actor, event: r.seq });
    if (c.type === 'review') requiredReviews += c.opinions.length;
    if (delivery) {
      delivered++;
      const original = candidates.get(pair(row.project, row.work, r.rev, r.candidate));
      assertIntegrity(
        original &&
          r.window === 1 &&
          r.rev === ('rev' in c ? c.rev : 1) &&
          digest(original) === digest(delivery),
      );
    }
    if (c.type === 'reply') {
      assertIntegrity(
        !r.candidate &&
          r.rev === c.rev &&
          current.get(key)?.rev === c.rev &&
          agreements.has(key) &&
          matchesAnswer(agreements.get(key)!.scope, c.answer),
      );
      replies.set(key, { event: r.seq, by: r.actor, at: r.at, digest: digest(c.answer) });
    }
    if (c.type === 'feedback') {
      issued++;
      tickets.set(pair(row.project, row.work, r.seq), { command: c, receipt: r });
    }
    if (c.type === 'close' || c.type === 'withdraw') {
      resolutions.set(pair(row.project, row.work, r.seq), { command: c, receipt: r });
      if (r.retest)
        retests.set(pair(row.project, row.work, r.retest.event, r.retest.finding), null);
    }
    sequences.get(key)!.add(r.seq);
  }
  for (const [key, snapshot] of work) {
    assertIntegrity(
      digest(agreements.get(key) ?? null) === digest(snapshot.work.agreement) &&
        digest(replies.get(key) ?? null) === digest(snapshot.work.reply ?? null) &&
        digest(previews.get(key) ?? null) === digest(snapshot.work.previewUpdate ?? null),
    );
    const latest = reservations.get(key),
      pending = snapshot.work.pending;
    if (!latest) assertIntegrity(!pending);
    else
      assertIntegrity(
        pending &&
          pending.id === latest.command.operation &&
          pending.actor === latest.receipt.actor &&
          pending.epoch === latest.receipt.epoch &&
          pending.at === latest.receipt.at &&
          pending.approval === latest.command.approval,
      );
  }
  for (const row of t.cx_files) {
    const active = files.get(workKey(row));
    const entry = active?.get(String(row.component));
    assertIntegrity(
      active && entry && entry.expected + 1 === row.seq && typeof row.content === 'string',
    );
    verifyBytes(entry, row.content);
    active.delete(entry.component);
  }
  assertIntegrity([...files.values()].every((x) => !x.size));
  assertIntegrity(
    requiredFindings === t.cx_observations.length &&
      requiredReviews === t.cx_reviews.length &&
      issued === t.cx_issues.length &&
      delivered === t.cx_candidates.length,
  );
  for (const row of t.cx_observations) {
    const target = work.get(workKey(row)),
      f = Finding.parse(JSON.parse(String(row.body)));
    assertIntegrity(
      target &&
        f.producer === row.producer &&
        f.event === row.seq &&
        f.rev === row.rev &&
        f.window === row.window_id &&
        f.candidate === row.candidate,
    );
    const {
      method,
      producer,
      event: _event,
      rev: _rev,
      candidate: _candidate,
      window: _window,
      policy: _policy,
      ...item
    } = f;
    assertIntegrity(
      claims.get(pair(row.project, row.work, row.seq, row.slot)) ===
        digest({ item, method, actor: producer, epoch: row.epoch }),
    );
    if (retests.size) {
      const ref = pair(row.project, row.work, f.event, digest(f));
      if (retests.has(ref)) retests.set(ref, f);
    }
    const member = members.get(pair(row.project, row.producer));
    if (
      !member?.active ||
      member.epoch !== row.epoch ||
      (member.expires && Number(member.expires) <= Date.now())
    )
      target.revoked.add(f.producer + '/' + f.event);
    if (
      target.work.rev === f.rev &&
      target.work.window === f.window &&
      target.work.candidate === f.candidate
    )
      target.findings.push(f);
  }
  for (const row of t.cx_reviews) {
    const body = JSON.parse(String(row.body));
    assertIntegrity(
      row.actor === body.by &&
        opinions.get(pair(row.project, row.work, row.seq, row.slot)) ===
          digest({ body, epoch: row.epoch }),
    );
  }
  for (const row of t.cx_issues) {
    const target = work.get(workKey(row)),
      item = Feedback.parse(JSON.parse(String(row.body)));
    const opening = pair(row.project, row.work, item.opened);
    const source = tickets.get(opening);
    assertIntegrity(
      target &&
        item.id === row.id &&
        item.opened === row.seq &&
        source?.command.type === 'feedback' &&
        source.receipt.actor === item.reporter &&
        source.receipt.at === item.openedAt &&
        source.receipt.rev === item.rev &&
        source.command.candidate === item.candidate &&
        source.receipt.candidate === item.candidate &&
        source.command.issue.check === item.check &&
        source.command.issue.combination === item.combination &&
        source.command.issue.description === item.description &&
        digest(source.command.issue.reproduction ?? null) === digest(item.reproduction ?? null),
    );
    tickets.delete(opening);
    const resolved = item.resolved;
    if (resolved) {
      const closing = pair(row.project, row.work, resolved.event);
      const entry = resolutions.get(closing);
      assertIntegrity(entry && resolved.event > item.opened);
      const { command: c, receipt: r } = entry;
      assertIntegrity(
        (c.type === 'close' || c.type === 'withdraw') &&
          (c.type === 'close') === (resolved.kind === 'verified') &&
          (c.type !== 'close' || matchesConfirmation(item, c.confirmed, r.retest)) &&
          c.issueId === item.id &&
          c.reason === resolved.reason &&
          r.actor === resolved.by &&
          r.candidate === resolved.on &&
          c.candidate === resolved.on,
      );
      if (r.retest) {
        const f = retests.get(pair(row.project, row.work, r.retest.event, r.retest.finding));
        const original = goals.get(pair(row.project, row.work, item.rev));
        const verified = goals.get(pair(row.project, row.work, r.rev));
        const content = candidates.get(pair(row.project, row.work, r.rev, r.candidate));
        assertIntegrity(
          f &&
            original &&
            verified &&
            content &&
            reconstructRetest(
              String(row.project),
              String(row.work),
              item,
              f,
              r,
              original,
              verified,
              content,
            ),
        );
      }
      resolutions.delete(closing);
    }
    target.issues.push(item);
  }
  assertIntegrity(tickets.size === 0 && resolutions.size === 0);
  const coverage = {
    activeWorks: 0,
    pendingChecks: 0,
    withoutCandidate: 0,
    required: 0,
    missing: 0,
    inconclusive: 0,
    failed: 0,
    conflict: 0,
    passing: 0,
    ignored: 0,
    openFeedback: 0,
    overViewLimit: 0,
  };
  for (const [key, snapshot] of work) {
    const w = snapshot.work;
    assertIntegrity(sequences.get(key)?.size === w.seq);
    if (w.archived) continue;
    coverage.activeWorks++;
    if (w.pending) coverage.pendingChecks++;
    if (!snapshot.content) coverage.withoutCandidate++;
    if (snapshot.findings.length > 2048) coverage.overViewLimit++;
    coverage.openFeedback += snapshot.issues.filter((i) => !i.resolved).length;
    const result = evaluate(snapshot, {
      project: w.project,
      actor: 'ops',
      roles: ['reader'],
      epoch: 1,
    });
    for (const cell of result.cells) {
      if (cell.criterion.category === 'explore') continue;
      coverage.required++;
      coverage.ignored += cell.excluded.length;
      if (!cell.facts.length) coverage.missing++;
      else if (cell.state === 'unknown') coverage.inconclusive++;
      else if (cell.state === 'fail') coverage.failed++;
      else if (cell.state === 'conflict') coverage.conflict++;
      else coverage.passing++;
    }
  }
  let unknown = 0,
    active = 0,
    live = 0;
  const runs = new Set(t.runs.map((row) => row.seq));
  for (const row of [...t.history, ...t.answers]) assertIntegrity(runs.has(row.run));
  for (const row of t.runs) {
    const saved = JSON.parse(String(row.record));
    assertIntegrity(
      saved.state === row.state &&
        saved.id === row.id &&
        saved.workId === row.work &&
        +saved.holdsResources === row.active,
    );
    if (row.active === 1) active++;
    if (row.state === 'unknown' || (row.active === 1 && Date.now() - Number(row.heartbeat) > 10000))
      unknown++;
    else if (row.active === 1) live++;
  }
  let pending = 0,
    owners = 0;
  for (const row of t.skills) {
    assertIntegrity(
      typeof row.kind === 'string' && typeof row.id === 'string' && typeof row.value === 'string',
    );
    JSON.parse(row.value);
    if (row.kind === 'pending') pending++;
    if (row.kind === 'owners') owners++;
  }
  let unresolved = 0,
    running = 0;
  for (const row of t.requests) {
    const body = JSON.parse(String(row.body));
    assertIntegrity(
      body.request === row.request &&
        body.actor === row.actor &&
        body.project === row.project &&
        ['running', 'unknown', 'blocked', 'ready-for-review', 'released'].includes(body.state) &&
        Number(['running', 'unknown'].includes(body.state)) === row.active,
    );
    if (row.active === 1) unresolved++;
    if (body.state === 'running' && !(body.expiresAt + 120000 < Date.now())) running++;
  }
  const omitted = Object.values(s.omittedEntries).some((v) => v > 0);
  const studies = costs(t.cx_evaluation, members);
  return {
    engine: s.engine,
    capturedAt: s.capturedAt,
    storage: 'checked',
    projects: projects.size,
    workItems: work.size,
    receipts: t.cx_log.length,
    coverage,
    studies,
    included: s.included,
    omittedEntries: s.omittedEntries,
    execution: s.included.execution ? { recorded: runs.size, active, unknown, live } : null,
    delivery: s.included.delivery ? { recorded: t.requests.length, unresolved, running } : null,
    skills: s.included.skills ? { recorded: t.skills.length, pending, owners } : null,
    attention: !!(
      pending ||
      omitted ||
      unresolved ||
      active ||
      unknown ||
      coverage.pendingChecks ||
      coverage.missing ||
      coverage.inconclusive ||
      coverage.conflict ||
      coverage.failed ||
      coverage.overViewLimit ||
      coverage.openFeedback ||
      studies.some(
        (v) =>
          !v.currentSigners ||
          v.unknown ||
          v.missingCost ||
          v.missingTime ||
          v.unobservedUse ||
          v.falseComplete ||
          v.adjacentRegression ||
          v.rework ||
          ['stop', 'contaminated', 'incomplete', 'underpowered'].includes(v.status),
      )
    ),
    costBasis: studies.length ? 'registered studies only' : 'unmeasured',
  };
}
