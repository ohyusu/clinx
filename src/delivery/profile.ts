import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { Correction, reviewedPaths } from './site-paths.js';
import { labelOutcome, bindText } from '../context/label.js';
import { digest, ensure, Fault } from '../identity.js';
import { Candidate, Check, Combination, Goal } from '../schema.js';
import { validateProbeRoutes } from '../probe.js';
import type { CellResult } from '../verify.js';
import { checkParticipation, projectSet, projectRoots } from '../linked.js';
import { DeliveryPlan, nativeProjects } from './plan.js';

// Programs and destinations come exclusively from an operator-selected file.
// Work, time limits and optional skill selection are bound at review time.
export const DeliveryProfile = z.strictObject({
  requireMatchingSite: z.literal(true).optional(),
  correction: Correction.optional(),
  correctionSource: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  taskLabel: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1).max(160),
  ttlSeconds: z.int().min(30).max(86400).default(600),
  checks: z
    .array(Check.omit({ origin: true }))
    .min(1)
    .max(80),
  combinations: z.array(Combination).min(1).max(32),
  plan: DeliveryPlan.omit({ work: true, expiresAt: true, skillTask: true, followUp: true }),
});
export type Profile = z.infer<typeof DeliveryProfile>;

export function parseProfile(raw: unknown) {
  const profile = DeliveryProfile.parse(raw);
  const { checks, combinations, plan } = profile;
  nativeProjects(plan);
  Candidate.shape.preview.parse(plan.build.preview);
  Candidate.shape.label.parse(plan.build.label);
  if (plan.links) {
    ensure(
      !profile.requireMatchingSite && !profile.taskLabel && !profile.correction,
      'PROFILE',
      'Use complete probe plans for linked projects',
    );
    checkParticipation(plan, plan.build.components);
  }
  Candidate.shape.summary.parse(plan.build.summary);
  Goal.parse({
    title: profile.title,
    detail: profile.title,
    finish: 'change',
    restrictions: [],
    checks,
    combinations,
    executor: 'self',
    reviewer: 'self',
    independent: false,
    freshnessSeconds: 86400,
  });
  ensure(
    checks.every((c) => c.method === 'automated' && !c.regression),
    'PROFILE',
    'Use automated checks without team suggestions in a local profile',
  );
  const cells: CellResult[] = combinations.flatMap((group) =>
    group.checks.map((id) => ({
      combination: group.id,
      check: id,
      criterion: checks.find((c) => c.id === id)!,
      state: 'unknown' as const,
      facts: [],
      excluded: [],
    })),
  );
  const missing = new Set(cells.map((c) => c.combination + '/' + c.check));
  for (const probe of plan.probes) {
    validateProbeRoutes(cells, plan.build.components, probe);
    for (const test of probe.tests) {
      ensure(
        missing.delete(probe.combination + '/' + test.check),
        'DUPLICATE',
        'Use exactly one consumer test per profile check and combination',
      );
      if (test.kind === 'browser')
        ensure(plan.browser, 'BROWSER', 'Specify the browser executable');
    }
  }
  ensure(!missing.size, 'INCOMPLETE', 'Provide a test for every project check and combination');
  ensure(
    !!profile.correction === !!profile.correctionSource &&
      (!profile.correction || (profile.requireMatchingSite && !profile.taskLabel)),
    'PROFILE',
    '纠正按钮结果需要固定的站点与原始版本。',
  );
  if (profile.requireMatchingSite) {
    ensure(
      directSite(profile) &&
        !plan.buildCommand &&
        !!plan.build.preview &&
        plan.probes[0]!.bindings.every((b) => b.kind === 'asset') &&
        plan.probes[0]!.base + plan.probes[0]!.tests[0]!.path === plan.build.preview &&
        plan.build.components.every((c) => c.source.length === 1 && c.source[0] === c.artifact),
      'PROFILE',
      'A live source check requires an unmodified static site layout',
    );
  }
  if (profile.taskLabel) {
    const place = profile.taskLabel;
    ensure(
      (labelOutcome('把' + place + '改成 New')?.signal === place ||
        labelOutcome('Change the ' + place + ' to New')?.signal === place) &&
        directWebText(profile),
      'PROFILE',
      'Use a single visible text label such as 首页标题 or homepage title with a direct web profile',
    );
  }
  return profile;
}

// Only the primary label can vary with the goal. Additional approved paths
// must match the immutable, ordered tests generated from observed buttons.
function directWebText(profile: Profile) {
  return !profile.correction && directSite(profile);
}

function directSite(profile: Profile) {
  const { checks, plan, combinations } = profile;
  const probe = plan.probes[0];
  if (
    checks.length < 2 ||
    combinations.length !== 1 ||
    plan.probes.length !== 1 ||
    !probe ||
    probe.tests.length !== checks.length
  )
    return false;
  const paths = reviewedPaths(profile);
  const ids = profile.correction
    ? probe.tests[0]?.check === 'web-guard'
      ? ['web-guard']
      : []
    : ['web-result', 'web-guard'];
  if (checks.length !== ids.length + paths.length) return false;
  if (paths.length && ids.some((id, i) => probe.tests[i]?.check !== id || checks[i]?.id !== id))
    return false;
  const selectors = new Set<string>();
  for (const id of ids) {
    const test = probe.tests.find((t) => t.check === id);
    const check = checks.find((c) => c.id === id);
    if (
      !check ||
      check.category !== (id === 'web-result' ? 'required' : 'protect') ||
      check.subject !== 'web' ||
      test?.kind !== 'browser' ||
      test.steps.length ||
      test.expectedRequest !== undefined ||
      test.responseAssertions !== undefined ||
      test.path !== probe.tests[0]?.path ||
      test.assertions.length !== 1
    )
      return false;
    const assertion = test.assertions[0]!;
    if (
      'field' in assertion ||
      assertion.attribute !== undefined ||
      assertion.values.length !== 1 ||
      assertion.values[0] !== check.expect ||
      check.when !== '打开 ' + test.path + '，查看 ' + assertion.selector
    )
      return false;
    selectors.add(assertion.selector.trim());
  }
  return selectors.size === ids.length;
}

export function forTask(profile: Profile, detail: string) {
  if (!profile.taskLabel && !directWebText(profile)) return profile;
  const result = bindText(profile, detail);
  ensure(!result.conflict, 'PROFILE_TARGET', result.conflict ?? '请核对本次文字。', 409);
  if (!result.value) return profile;
  const local = structuredClone(profile);
  local.checks.find((c) => c.id === 'web-result')!.expect = result.value;
  const test = local.plan.probes[0]!.tests.find((t) => t.check === 'web-result')!;
  ensure(test.kind === 'browser', 'PROFILE', 'Check the web result');
  test.assertions[0]!.values = [result.value];
  return parseProfile(local);
}

export function matchesProfile(goal: Goal, profile: Profile) {
  return (
    profile.checks.every((c) =>
      goal.checks.some(
        (a) =>
          a.id === c.id &&
          a.method === c.method &&
          a.category === c.category &&
          a.subject === c.subject &&
          a.when === c.when &&
          a.expect === c.expect &&
          !a.regression,
      ),
    ) &&
    profile.combinations.every((c) =>
      goal.combinations.some(
        (a) =>
          a.id === c.id &&
          a.environment === c.environment &&
          a.consumer === c.consumer &&
          a.data === c.data &&
          c.checks.every((id) => a.checks.includes(id)),
      ),
    )
  );
}

export function profileForWork(raw: unknown, goal: Goal, title: string, ttlSeconds: number) {
  const {
    work: _work,
    expiresAt: _expiry,
    skillTask: _selection,
    followUp: _reports,
    ...plan
  } = DeliveryPlan.parse(raw);
  const pairs = new Set(
    plan.probes.flatMap((p) => p.tests.map((t) => p.combination + '/' + t.check)),
  );
  const combinations = goal.combinations
    .map((g) => ({ ...g, checks: g.checks.filter((id) => pairs.has(g.id + '/' + id)) }))
    .filter((g) => g.checks.length);
  const checks = goal.checks
    .filter((c) => combinations.some((g) => g.checks.includes(c.id)))
    .map(({ origin: _origin, ...check }) => check);
  return parseProfile({ title, ttlSeconds, checks, combinations, plan });
}

function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

// A small snapshot is read once at serve time. Each dispatch checks both
// file identity and bytes. Changing back to identical text is still a revocation.
function snapshot(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const key = () => {
      const s = fstatSync(fd, { bigint: true });
      ensure(
        s.isFile() && s.nlink === 1n && s.size <= 524288n,
        'PROFILE',
        'Use a single regular profile file of at most 512 KiB',
      );
      return {
        stamp: [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join('/'),
        size: Number(s.size),
      };
    };
    const { stamp, size } = key();
    const data = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, null);
      if (!n) break;
      offset += n;
    }
    ensure(
      offset === size && key().stamp === stamp,
      'PROFILE',
      'The profile changed while reading',
    );
    const text = new TextDecoder('utf8', { fatal: true }).decode(data.subarray(0, offset));
    return { text, identity: digest([stamp, text]) };
  } finally {
    closeSync(fd);
  }
}
function directory(path: string) {
  ensure(lstatSync(path).isDirectory(), 'ROOT', 'Select a direct project directory');
  const s = lstatSync(path, { bigint: true });
  return { path: realpathSync.native(path), key: [s.dev, s.ino].join('/') };
}

export function openProfile(input: string | Profile, roots: string[], scope: string) {
  const selected =
    typeof input === 'string' ? { file: resolve(input), ...snapshot(resolve(input)) } : null;
  const profile = parseProfile(selected ? (JSON.parse(selected.text) as unknown) : input);
  const selectedDirs = projectSet(
    profile.plan.root,
    profile.plan.links,
    realpathSync.native(scope),
  );
  const authorized = roots.map(directory);
  const targets = projectRoots(profile.plan).map((path) => {
    const target = directory(path);
    const permitted = authorized.findIndex((r) => r.path === target.path && r.key === target.key);
    ensure(
      permitted >= 0,
      'ROOT',
      'Use --root for the exact directory in the delivery profile, including every linked project',
    );
    return { path, target, permitted };
  });
  ensure(
    targets.every(({ target }, i) => target.path === projectRoots(selectedDirs)[i]),
    'ROOT',
    'Project directory changed',
  );
  const source = selected ? realpathSync.native(selected.file) : null;
  const state = realpathSync.native(scope);
  ensure(
    !source || (!authorized.some((r) => inside(r.path, source)) && !inside(state, source)),
    'PROFILE',
    'Keep the selected profile outside project roots and workspace state',
  );
  let revoked = false;
  function authorize() {
    try {
      if (
        !revoked &&
        (!selected ||
          (realpathSync.native(selected.file) === source &&
            snapshot(selected.file).identity === selected.identity)) &&
        targets.every(({ path, permitted, target }) =>
          [path, roots[permitted]!].every((r) => {
            const now = directory(r);
            return now.key === target.key && now.path === target.path;
          }),
        )
      )
        return;
    } catch {
      /* Unreadable profiles cannot authorize work. */
    }
    revoked = true;
    throw new Fault(
      'PROFILE_REVOKED',
      'The selected delivery profile or directory changed. Stop and review before restarting the workspace.',
      409,
    );
  }
  const { title, checks, combinations, ttlSeconds, plan } = profile;
  const sitePaths = reviewedPaths(profile);
  return {
    profile,
    authorize,
    description: {
      ...(profile.requireMatchingSite ? { requireMatchingSite: true } : {}),
      ...(sitePaths.length ? { sitePaths } : {}),
      ...(profile.correction ? { correction: profile.correction } : {}),
      ...(directWebText(profile)
        ? { directWebText: true, ...(profile.taskLabel ? { taskLabel: profile.taskLabel } : {}) }
        : {}),
      title,
      checks,
      combinations,
      ttlSeconds,
      root: selectedDirs.root,
      ...(selectedDirs.links ? { links: selectedDirs.links, writable: plan.writable } : {}),
      host: plan.host.host,
      ...(plan.host.writeLinks ? { writeLinks: plan.host.writeLinks } : {}),
      maxRepairs: plan.maxRepairs,
    },
  };
}
