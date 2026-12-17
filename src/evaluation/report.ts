import { digest, ensure } from '../identity.js';
import { type Study, type Row, type Measurement } from './model.js';

function measurementValidator(study: Study) {
  const registration = digest(study);
  const units = new Map(study.units.map((u) => [u.id, u]));
  const arms = new Map(study.arms.map((a) => [a.id, a]));
  return (row: Row) => {
    const m = row.measurement,
      unit = units.get(m.unit),
      arm = arms.get(m.arm);
    ensure(
      m.study === study.id &&
        m.registration === registration &&
        unit &&
        arm &&
        m.version === arm.version &&
        m.task === unit.task &&
        m.oracle === unit.oracle,
      'WRONG_TRIAL',
      'The observation does not match a pre-registered unit, arm and oracle',
    );
    ensure(m.currency === study.currency, 'CURRENCY', 'Costs require the registered currency');
    ensure(
      study.phase === 'fixture' ||
        (study.judges?.includes(row.judge) && !study.judges.includes(m.executor)),
      'SELF_GRADE',
      'A registered independent judge is required',
    );
  };
}
export function validateMeasurement(study: Study, row: Row) {
  measurementValidator(study)(row);
}
export function outcome(study: Study, m?: Measurement) {
  const valid =
    !!m &&
    !m.leaked &&
    m.outcome === 'pass' &&
    !m.exception &&
    m.finishedAt !== null &&
    m.finishedAt - m.assignedAt <= study.timeoutSeconds * 1000;
  const mature =
    !!m &&
    m.followedUntil !== null &&
    m.finishedAt !== null &&
    m.followedUntil - m.finishedAt >= study.windowDays * 86400000;
  const teamDelivered =
    !!m &&
    (valid || (!m.leaked && m.outcome === 'takeover' && m.finishedAt !== null && !m.exception)) &&
    m.accepted &&
    !m.adjacentRegression &&
    !m.severe &&
    !m.rework &&
    mature;
  const stable = valid && teamDelivered;
  const price = m ? Object.values(m.cost) : [];
  const cost =
    m && price.every((n) => n !== null) ? price.reduce<number>((total, n) => total + n!, 0) : null;
  return { stable, teamDelivered, mature, passed: valid, active: m?.activeSeconds ?? null, cost };
}
type Stat = ReturnType<typeof outcome>;
const sum = (a: (number | null)[]) =>
  a.some((v) => v === null) ? null : a.reduce<number>((v, n) => v + n!, 0);
function summarize(study: Study, arm: string, rows: Map<string, Row>) {
  const data = study.units.map((u) => rows.get(u.id)?.measurement);
  const measured = data.filter((x): x is Measurement => x !== undefined);
  const stats = data.map((m) => outcome(study, m));
  const stable = stats.filter((v) => v.stable).length;
  const cost = sum(stats.map((s) => s.cost));
  const active = sum(stats.map((s) => s.active));
  const frequency = (field: 'usage' | 'outcome') => {
    const counts: Record<string, number> = {};
    for (const m of measured) counts[m[field]] = (counts[m[field]] ?? 0) + 1;
    return counts;
  };
  // Keep missing assignments distinct from an explicit report of unknown use.
  // Neither case establishes that a suggestion was rejected or never made.
  const usage = frequency('usage');
  const missing = data.length - measured.length;
  const reportedUnobserved = usage.unobserved ?? 0;
  const unknown = missing + reportedUnobserved;
  return {
    arm,
    assigned: data.length,
    observed: measured.length,
    missing,
    outcomes: frequency('outcome'),
    usage,
    usageCoverage: {
      assigned: data.length,
      missingAssignment: missing,
      reportedUnobserved,
      unknown,
      unknownRate: unknown / data.length,
      known: data.length - unknown,
      used: usage.used ?? 0,
      rejected: usage.rejected ?? 0,
      misapplied: usage.misapplied ?? 0,
      notSuggested: usage['not-suggested'] ?? 0,
    },
    passed: stats.filter((v) => v.passed).length,
    firstPass: stats.filter((v, i) => v.passed && data[i]?.firstPass).length,
    stable,
    stableRate: stable / data.length,
    mature: stats.filter((v) => v.mature).length,
    teamDelivered: stats.filter((v) => v.teamDelivered).length,
    falseComplete: stats.filter(
      (v, i) =>
        (!v.passed || data[i]?.adjacentRegression || data[i]?.severe) && data[i]?.claimedComplete,
    ).length,
    rework: measured.filter((v) => v.rework).length,
    severe: measured.filter((v) => v.severe).length,
    adjacentRegression: measured.filter((v) => v.adjacentRegression).length,
    contaminated: measured.filter((v) => v.leaked).length,
    incompleteObservation: stats.filter((v) => !v.mature).length,
    activeSeconds: active,
    stablePer100ActiveHours: active !== null && active > 0 ? (stable * 360_000) / active : null,
    waitingSeconds: sum(data.map((d) => d?.waitingSeconds ?? null)),
    extraActions: sum(data.map((d) => d?.extraActions ?? null)),
    costMinor: cost,
    costPerStableMinor: cost !== null && stable ? cost / stable : null,
    missingCost: stats.filter((x) => x.cost === null).length,
    missingActive: stats.filter((x) => x.active === null).length,
  };
}

interface Pair {
  base: Stat;
  compared: Stat;
}
function metrics(rows: Pair[]) {
  const n = rows.length;
  const successes = (side: keyof Pair) => rows.filter((r) => r[side].stable).length;
  const a = successes('base'),
    b = successes('compared');
  const ac = sum(rows.map((r) => r.base.cost)),
    bc = sum(rows.map((r) => r.compared.cost));
  const at = sum(rows.map((r) => r.base.active)),
    bt = sum(rows.map((r) => r.compared.active));
  return {
    gain: (b - a) / n,
    costRatio: a && b && ac && bc ? (bc * a) / (ac * b) : null,
    activeRatio: at && bt !== null ? bt / at : null,
    extraSeconds: at !== null && bt !== null ? (bt - at) / n : null,
  };
}
function interval(samples: (number | null)[], alpha: number) {
  if (!samples.length || samples.some((v) => v === null)) return null;
  const ordered = (samples as number[]).sort((a, b) => a - b);
  return [
    ordered[Math.floor((ordered.length * alpha) / 2)]!,
    ordered[Math.ceil(ordered.length * (1 - alpha / 2)) - 1]!,
  ];
}
function contrast(study: Study, base: Map<string, Row>, alt: Map<string, Row>) {
  const groups = new Map<string, Pair[]>();
  for (const u of study.units) {
    const block = groups.get(u.cluster) ?? [];
    block.push({
      base: outcome(study, base.get(u.id)?.measurement),
      compared: outcome(study, alt.get(u.id)?.measurement),
    });
    groups.set(u.cluster, block);
  }
  const blocks = [...groups.values()];
  const pairs = blocks.flat();
  const estimate = metrics(pairs);
  const draws: ReturnType<typeof metrics>[] = [];
  if (blocks.length >= 2) {
    let seed = Number.parseInt(study.seed.slice(0, 8), 16);
    const pick = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * blocks.length);
    };
    for (let i = 0; i < 1000; i++) {
      const sample: Pair[] = [];
      for (let k = 0; k < blocks.length; k++) sample.push(...blocks[pick()]!);
      draws.push(metrics(sample));
    }
  }
  const alpha = 0.05 / (study.arms.length - 1);
  const bounds = {
    gain: interval(
      draws.map((x) => x.gain),
      alpha,
    ),
    activeRatio:
      estimate.activeRatio === null
        ? null
        : interval(
            draws.map((x) => x.activeRatio),
            alpha,
          ),
    costRatio:
      estimate.costRatio === null
        ? null
        : interval(
            draws.map((x) => x.costRatio),
            alpha,
          ),
    extraSeconds:
      estimate.extraSeconds === null
        ? null
        : interval(
            draws.map((x) => x.extraSeconds),
            alpha,
          ),
  };
  return {
    paired: pairs.length,
    clusters: blocks.length,
    baselineOnly: pairs.filter((p) => p.base.stable && !p.compared.stable).length,
    comparedOnly: pairs.filter((p) => !p.base.stable && p.compared.stable).length,
    estimate,
    bounds,
    thresholdMet:
      estimate.gain >= study.minimumGain &&
      !!bounds.gain &&
      bounds.gain[0]! > 0 &&
      blocks.length >= study.minClusters,
  };
}

// Share the exact stop, contamination and maturity rules with operator health
// checks without running a bootstrap for every study in an archive.
export function reviewStudy(study: Study, values: Row[]) {
  const byArm = new Map(study.arms.map((a) => [a.id, new Map<string, Row>()]));
  const validate = measurementValidator(study);
  for (const value of values) {
    validate(value);
    const m = value.measurement;
    const selected = byArm.get(m.arm)!;
    ensure(!selected.has(m.unit), 'DUPLICATE', 'A unit has multiple outcomes for one arm');
    selected.set(m.unit, value);
  }
  const arms = study.arms.map((a) => summarize(study, a.id, byArm.get(a.id)!));
  const stop = arms.some((a) => a.severe > 0);
  const invalid = arms.some((a) => a.contaminated > 0);
  const incomplete = arms.some(
    (a) =>
      a.missing ||
      a.outcomes.incomparable ||
      a.missingCost ||
      a.missingActive ||
      a.incompleteObservation ||
      a.waitingSeconds === null ||
      a.extraActions === null,
  );
  const clusters = new Set(study.units.map((u) => u.cluster)).size;
  const status = stop
    ? 'stop'
    : invalid
      ? 'contaminated'
      : incomplete
        ? 'incomplete'
        : clusters < study.minClusters
          ? 'underpowered'
          : study.phase === 'field' || study.phase === 'holdout'
            ? 'review-required'
            : 'calibration-only';
  return { byArm, arms, status };
}
export function pairedReport(study: Study, values: Row[]) {
  const { byArm, arms, status } = reviewStudy(study, values);
  const baseline = byArm.get(study.baseline)!;
  const comparisons = study.arms
    .filter((a) => a.id !== study.baseline)
    .map((a) => {
      const c = contrast(study, baseline, byArm.get(a.id)!);
      return { arm: a.id, ...c, thresholdMet: status === 'review-required' && c.thresholdMet };
    });
  return {
    study: study.id,
    registration: digest(study),
    phase: study.phase,
    audience: study.audience,
    currency: study.currency,
    status,
    comparison: study.comparison,
    windowDays: study.windowDays,
    baseline: study.baseline,
    arms,
    comparisons,
    assigned: study.units.length * study.arms.length,
    scope:
      'Submitted observations only. Missing assignments remain unsuccessful. Cluster bootstrap intervals use 1,000 draws and a 95% family level per metric across arms. No superiority certified.',
  };
}
