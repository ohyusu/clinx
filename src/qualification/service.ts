import { digest, ensure } from '../identity.js';
import { Candidate, Hash } from '../schema.js';
import { candidateId } from '../verify.js';
import { catalog, catalogId, type Role } from './catalog.js';
import { Manifest, Plan, Form, Report, Seal, type Evidence, type Policy } from './model.js';
import { authentic, evidenceReader, input, packageId, signature, trust } from './files.js';

export interface Base {
  policy: string;
  trust: string;
  package: string;
}
export interface Session extends Base {
  manifest: string;
}
interface Slot {
  combination: string;
  check: string;
  role: Role;
}
const slot = (s: Slot) => [s.combination, s.check, s.role].join('/');
const requirements = new Map(catalog.map((c) => [c.id, c]));
async function authority(args: Base) {
  const data = await trust(args.policy);
  ensure(
    Hash.parse(args.trust) === data.digest,
    'UNTRUSTED',
    'The policy differs from the independently pinned digest',
  );
  ensure(Date.now() < data.policy.expires, 'EXPIRED', 'Trust policy expired');
  return data.policy;
}
function assignments(plan: Plan, policy: Policy) {
  return plan.combinations.flatMap((group) =>
    group.checks.flatMap((check) =>
      requirements
        .get(check)!
        .roles.map((role) => ({
          check,
          role,
          combination: group.id,
          inspector: policy.inspectors.find((i) => i.roles.includes(role))!.id,
        })),
    ),
  );
}
export async function freeze(args: Base & { plan: string; candidate: string; key: string }) {
  const policy = await authority(args);
  const plan = Plan.parse(await input(args.plan)),
    candidate = Candidate.parse(await input(args.candidate));
  const artifact = await packageId(args.package);
  ensure(
    candidate.components.find((c) => c.id === plan.component)?.artifact === artifact,
    'PACKAGE_CHANGED',
    'The selected component does not match the package bytes',
  );
  const created = Date.now();
  ensure(
    created < plan.expires && plan.expires <= policy.expires,
    'EXPIRED',
    'Use a future deadline within policy validity',
  );
  const target = {
    kind: 'clinx.qualification.v1' as const,
    created,
    policy: digest(policy),
    catalog: catalogId,
    plan,
    candidate,
    candidateId: candidateId(candidate),
    package: artifact,
  };
  return Manifest.parse({
    target,
    signature: await signature(args.key, policy.coordinator.publicKey, target),
  });
}
async function session(args: Session) {
  const policy = await authority(args);
  const manifest = Manifest.parse(await input(args.manifest)),
    t = manifest.target;
  ensure(
    t.policy === digest(policy) &&
      t.catalog === catalogId &&
      authentic(policy.coordinator.publicKey, t, manifest.signature) &&
      t.candidateId === candidateId(t.candidate) &&
      t.candidate.components.find((c) => c.id === t.plan.component)?.artifact === t.package,
    'UNTRUSTED',
    'Manifest, catalog or candidate does not match the trusted signature',
  );
  ensure(
    t.created <= Date.now() && Date.now() < t.plan.expires && t.plan.expires <= policy.expires,
    'EXPIRED',
    'The qualification is outside its signed time window',
  );
  return {
    policy,
    target: t,
    id: digest(manifest),
    slots: assignments(t.plan, policy),
    packageMatch: (await packageId(args.package)) === t.package,
  };
}
type SessionData = Awaited<ReturnType<typeof session>>;
function requireCurrent(data: SessionData) {
  ensure(data.packageMatch, 'PACKAGE_CHANGED', 'Freeze the changed package separately');
}
export async function form(args: Session & { id: string }) {
  const data = await session(args);
  requireCurrent(data);
  const slots = data.slots.filter((s) => s.inspector === args.id);
  ensure(slots.length, 'UNASSIGNED', 'No inspection assignments for this identity');
  const items = slots.map(({ combination, check, role }) => ({
    combination,
    check,
    role,
    outcome: 'unknown',
    mode: 'self-report',
    observedAt: null,
    actual: '',
    files: [],
  }));
  return { manifest: data.id, inspector: args.id, items };
}
function validateBatch(d: SessionData, batch: Report['batch']) {
  const inspector = d.policy.inspectors.find((i) => i.id === batch.inspector);
  ensure(
    inspector && batch.manifest === d.id,
    'UNTRUSTED',
    'Inspection belongs to another manifest or identity',
  );
  const slots = new Set(d.slots.filter((s) => s.inspector === batch.inspector).map(slot));
  for (const item of batch.items) {
    ensure(slots.delete(slot(item)), 'ASSIGNMENT', 'Unexpected, repeated or unauthorized item');
    ensure(
      item.observedAt >= d.target.created &&
        item.observedAt <= batch.signedAt &&
        batch.signedAt <= Date.now() &&
        batch.signedAt < d.target.plan.expires,
      'INVALID_TIME',
      'Observations must follow the freeze and precede the signature',
    );
    ensure(
      !['pass', 'fail'].includes(item.outcome) || item.files.length > 0,
      'MISSING_EVIDENCE',
      'Attach raw observations to a passing or failing item',
    );
    ensure(
      new Set(item.files.map((f) => f.path)).size === item.files.length,
      'DUPLICATE',
      'Use distinct evidence paths',
    );
  }
  return inspector;
}
export async function inspect(args: Session & { input: string; root: string; key: string }) {
  const d = await session(args);
  requireCurrent(d);
  const form = Form.parse(await input(args.input));
  const inspector = d.policy.inspectors.find((i) => i.id === form.inspector);
  ensure(inspector && form.manifest === d.id, 'UNTRUSTED', 'Select the current inspection form');
  const read = await evidenceReader(args.root);
  const items: Evidence[] = [];
  for (const item of form.items) {
    const files = [];
    for (const path of item.files) files.push(await read(path));
    items.push({ ...item, files });
  }
  const batch = {
    kind: 'clinx.inspection.v1' as const,
    manifest: d.id,
    inspector: form.inspector,
    signedAt: Date.now(),
    items,
  };
  validateBatch(d, batch);
  ensure(
    (await packageId(args.package)) === d.target.package,
    'PACKAGE_CHANGED',
    'Package changed while signing',
  );
  return Report.parse({ batch, signature: await signature(args.key, inspector.publicKey, batch) });
}
interface Audit extends Session {
  root: string;
  reports: string[];
}
async function audit(args: Audit, d: SessionData) {
  const read = await evidenceReader(args.root);
  const claims = new Map<string, Evidence[]>(),
    signatures = new Map<string, string>();
  let last = d.target.created,
    count = 0;
  const fingerprints = new Map<string, number>();
  for (const path of args.reports) {
    const report = Report.parse(await input(path));
    const { batch } = report;
    const inspector = validateBatch(d, batch);
    ensure(
      authentic(inspector.publicKey, batch, report.signature),
      'SIGNATURE',
      'Invalid inspection signature',
    );
    const id = digest(report);
    if (signatures.has(id)) continue;
    signatures.set(id, batch.inspector);
    last = Math.max(last, batch.signedAt);
    count += batch.items.length;
    ensure(count <= 1024, 'BUDGET', 'Too many inspection items');
    for (const item of batch.items) {
      const k = slot(item),
        items = claims.get(k) ?? [];
      items.push(item);
      claims.set(k, items);
      if (item.outcome === 'pass') {
        const fingerprint = item.files[0]!.digest;
        fingerprints.set(fingerprint, (fingerprints.get(fingerprint) ?? 0) + 1);
      }
    }
  }
  const inventory = digest([...signatures.keys()].sort());
  const rows = [];
  for (const s of d.slots) {
    const items = claims.get(slot(s)) ?? [];
    const item = items[0],
      requirement = requirements.get(s.check)!;
    const gaps: string[] = [];
    if (!d.packageMatch) gaps.push('changed-package');
    if (!items.length) gaps.push('missing-report');
    if (items.length > 1) gaps.push('conflicting-reports');
    for (const evidence of items) {
      if (evidence.outcome === 'pass') {
        if (
          ['self-report', 'simulation'].includes(evidence.mode) ||
          (requirement.evidence !== 'observed' && evidence.mode !== requirement.evidence)
        )
          gaps.push('insufficient-observation');
        if (fingerprints.get(evidence.files[0]!.digest) !== 1) gaps.push('reused-primary-evidence');
      }
      for (const ref of evidence.files) {
        try {
          const current = await read(ref.path);
          if (current.digest !== ref.digest || current.bytes !== ref.bytes)
            gaps.push('changed-evidence');
        } catch {
          gaps.push('unavailable-evidence');
        }
      }
    }
    const outcome = items.some((i) => i.outcome === 'fail')
      ? 'fail'
      : !item || items.length !== 1 || (item.outcome === 'pass' && gaps.length)
        ? 'unknown'
        : item.outcome;
    rows.push({
      ...s,
      outcome,
      gaps: [...new Set(gaps)],
      reported: items.map((i) => i.outcome),
      observations: items.map(({ observedAt, actual, mode, files }) => ({
        observedAt,
        actual,
        mode,
        files,
      })),
    });
  }
  return { rows, inventory, last };
}
export async function close(args: Audit & { key: string }) {
  const d = await session(args);
  requireCurrent(d);
  const { rows, inventory } = await audit(args, d);
  ensure(
    rows.every((r) => r.reported.length === 1 && !r.gaps.length),
    'INCOMPLETE',
    'Account for each item once, with current evidence and the required observation mode',
  );
  ensure(
    (await packageId(args.package)) === d.target.package,
    'PACKAGE_CHANGED',
    'Package changed while closing',
  );
  const summary = {
    kind: 'clinx.closure.v1' as const,
    manifest: d.id,
    inventory,
    closedAt: Date.now(),
  };
  return Seal.parse({
    summary,
    signature: await signature(args.key, d.policy.coordinator.publicKey, summary),
  });
}
export async function check(args: Audit & { seal?: string }) {
  const d = await session(args);
  const { rows, inventory, last } = await audit(args, d);
  const gaps: string[] = [];
  let sealed = false;
  if (args.seal) {
    const { summary, signature } = Seal.parse(await input(args.seal));
    sealed =
      summary.manifest === d.id &&
      summary.inventory === inventory &&
      summary.closedAt >= last &&
      summary.closedAt <= Date.now() &&
      summary.closedAt < d.target.plan.expires &&
      authentic(d.policy.coordinator.publicKey, summary, signature);
  }
  if (!sealed) gaps.push('missing-or-invalid-closure');
  const currentPackage = await packageId(args.package);
  if (!d.packageMatch || currentPackage !== d.target.package) {
    gaps.push('changed-package');
    for (const row of rows)
      if (row.outcome === 'pass') {
        row.outcome = 'unknown';
        row.gaps.push('changed-package');
      }
  }
  if (Date.now() >= d.target.plan.expires) gaps.push('expired');
  const passing = rows.filter((r) => r.outcome === 'pass').length;
  const complete = passing === rows.length && !gaps.length;
  return {
    state: complete ? 'ready-for-review' : 'blocked',
    manifest: d.id,
    package: d.target.package,
    currentPackage,
    candidate: d.target.candidateId,
    scope: d.target.plan.scope,
    inventory,
    sealed,
    gaps,
    required: rows.length,
    passing,
    rows,
    releaseAuthorized: false,
    superiorityCertified: false,
    limit:
      'Independent signatures and byte identity only. Inspect the raw observations and verify key custody before deciding.',
  };
}
