import { z } from 'zod';
import { controls, digest, readContextInput } from '../workspace.js';

const repo = z
  .string()
  .regex(/^[a-zA-Z0-9][\w-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/)
  .refine((v) => !['.', '..'].includes(v.split('/')[1]!));
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const positive = z.number().int().positive().safe();
const label = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine((s) => !controls.test(s));
const owner = z.object({ id: positive, full_name: repo });
const pull = z.object({
  number: positive,
  base: z.object({ repo: owner, sha }),
  head: z.object({ sha, repo: owner.nullable() }),
});
const run = z.object({
  id: positive,
  name: label,
  head_sha: sha,
  status: label,
  conclusion: label.nullable(),
  app: z.object({ id: positive }).nullable(),
});
const report = z.object({ total_count: z.int().nonnegative(), check_runs: z.array(run).max(500) });
const workflow = z.object({
  id: positive,
  head_sha: sha,
  repository: owner,
  head_repository: owner.nullable(),
  status: label,
  conclusion: label.nullable(),
});
const artifact = z.object({
  id: positive,
  name: label,
  digest: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .nullish(),
  expired: z.boolean(),
  expires_at: z.iso.datetime({ offset: true }).nullable(),
  workflow_run: z
    .object({ id: positive, repository_id: positive, head_repository_id: positive, head_sha: sha })
    .nullish(),
});
const artifacts = z.object({
  total_count: z.int().nonnegative(),
  artifacts: z.array(artifact).max(100),
});
const stamp = z.object({
  pull,
  checks: report,
  workflow: workflow.optional(),
  artifacts: artifacts.optional(),
});
type Stamp = z.infer<typeof stamp>;
const options = z.strictObject({
  repo,
  number: positive.optional(),
  head: sha.optional(),
  app: positive.optional(),
  require: z.array(label).max(40).default([]),
  artifact: z.array(label).max(40).default([]),
  run: positive.optional(),
});
export type ReviewOptions = z.input<typeof options>;

function samePull(a: Stamp['pull'], b: Stamp['pull']) {
  return (
    a.number === b.number &&
    a.base.repo.id === b.base.repo.id &&
    a.base.sha === b.base.sha &&
    a.head.repo?.id === b.head.repo?.id &&
    a.head.sha === b.head.sha &&
    a.base.repo.full_name.toLowerCase() === b.base.repo.full_name.toLowerCase()
  );
}

function describe(
  input: z.output<typeof options>,
  snapshot: Stamp,
  source: 'github' | 'file',
  updated = false,
) {
  const { pull, checks } = snapshot;
  const gaps = new Set<string>();
  if (
    input.repo.toLowerCase() !== pull.base.repo.full_name.toLowerCase() ||
    (input.number !== undefined && input.number !== pull.number)
  )
    throw new Error('Pull request identity differs from the requested repository or number');
  const head = pull.head.sha;
  const stale = updated || (input.head !== undefined && input.head !== head);
  const partial =
    checks.total_count !== checks.check_runs.length ||
    new Set(checks.check_runs.map((c) => c.id)).size !== checks.check_runs.length;
  const trusted = source === 'github' && !stale && !partial && pull.head.repo !== null;
  if (source === 'file')
    gaps.add('Imported data has no provider authentication or freshness guarantee.');
  if (stale)
    gaps.add('The expected commit or pull request changed. Refresh and review the new revision.');
  if (!pull.head.repo) gaps.add('The source repository is unavailable.');
  if (partial) gaps.add('Check coverage is incomplete or duplicated.');
  if (!input.require.length)
    gaps.add('Required behavior and check coverage have not been specified.');
  if (!input.app) gaps.add('The expected check producer was not pinned.');
  if (!checks.check_runs.length) gaps.add('No check runs were observed on the head commit.');
  const url = 'https://github.com/' + input.repo + '/pull/' + pull.number;
  const observed = checks.check_runs.map((check) => {
    const related = check.head_sha === head;
    const producer = input.app !== undefined && input.app === check.app?.id;
    const duplicates =
      checks.check_runs.filter((c) => c.name === check.name && c.app?.id === check.app?.id).length >
      1;
    const applicable = trusted && related && producer && !duplicates;
    const state =
      !related || stale
        ? 'stale'
        : !applicable
          ? 'unresolved'
          : check.status !== 'completed'
            ? 'pending'
            : check.conclusion === 'success'
              ? 'reported-success'
              : ['failure', 'timed_out', 'cancelled', 'action_required'].includes(
                    check.conclusion ?? '',
                  )
                ? 'reported-failure'
                : 'unresolved';
    if (!related) gaps.add('A check references another commit.');
    if (duplicates)
      gaps.add('A check name has conflicting or repeated runs. Inspect the exact run.');
    return {
      id: check.id,
      name: check.name,
      app: check.app?.id ?? null,
      head: check.head_sha,
      status: check.status,
      conclusion: check.conclusion,
      state,
    };
  });
  for (const name of input.require) {
    if (!observed.some((c) => c.name === name && c.state === 'reported-success'))
      gaps.add('Required check has no matching successful provider report: ' + name);
  }
  const wf = snapshot.workflow;
  const list = snapshot.artifacts;
  const runBound =
    trusted &&
    wf !== undefined &&
    wf.id === input.run &&
    wf.head_sha === head &&
    wf.repository.id === pull.base.repo.id &&
    wf.head_repository?.id === pull.head.repo?.id &&
    wf.status === 'completed' &&
    wf.conclusion === 'success';
  const listed = list?.artifacts ?? [];
  const complete =
    list?.total_count === listed.length && new Set(listed.map((a) => a.id)).size === listed.length;
  if (input.run && (!runBound || !complete))
    gaps.add('Workflow identity, result or artifact inventory is incomplete.');
  const evidence = listed.map((item) => {
    const from = item.workflow_run;
    const matched =
      runBound &&
      complete &&
      !!from &&
      from.id === input.run &&
      from.repository_id === pull.base.repo.id &&
      from.head_repository_id === pull.head.repo?.id &&
      from.head_sha === head;
    const status = !matched
      ? 'unresolved'
      : item.expired || !item.expires_at || Date.parse(item.expires_at) <= Date.now()
        ? 'expired-or-unknown'
        : !item.digest
          ? 'missing-digest'
          : 'metadata-only';
    return { id: item.id, name: item.name, digest: item.digest ?? null, status };
  });
  for (const name of input.artifact) {
    const items = evidence.filter((a) => a.name === name);
    if (items.length !== 1 || items[0]?.status !== 'metadata-only')
      gaps.add('No unique, current artifact metadata for: ' + name);
  }
  gaps.add(
    'Check metadata does not establish test counts, loaded artifacts, user behavior or acceptance.',
  );
  return {
    source,
    repo: input.repo,
    number: pull.number,
    url,
    head,
    base: pull.base.sha,
    identity: stale
      ? 'changed'
      : source === 'file'
        ? 'unverified'
        : pull.head.repo
          ? 'observed'
          : 'unknown',
    coverage: partial ? 'partial' : 'listed',
    checks: observed,
    artifacts: evidence,
    snapshot: digest(JSON.stringify(snapshot)),
    observedAt: new Date().toISOString(),
    gaps: [...gaps],
    acceptance: 'not-assessed' as const,
    execution: 'none' as const,
  };
}

async function get(path: string, deadline: AbortSignal) {
  const response = await fetch('https://api.github.com/repos/' + path, {
    method: 'GET',
    redirect: 'error',
    signal: deadline,
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'clinx-read-only' },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('GitHub read unavailable. Check access, rate limits and the original record.');
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4 * 1024 * 1024) throw new Error('GitHub response exceeds the review limit');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  ) as unknown;
}

/** Deliberately limited to explicit, public github.com reads. No local
 * credentials, webhook state, provider redirects, clone or artifact downloads. */
export async function reviewPullRequest(value: ReviewOptions) {
  const input = options.parse(value);
  if (!input.number) throw new Error('Select a pull request number');
  if (input.artifact.length && !input.run)
    throw new Error('Select an exact workflow run for artifacts');
  const signal = AbortSignal.timeout(20000);
  const read = (suffix: string) => get(input.repo + suffix, signal);
  const target = '/pulls/' + input.number;
  let first: Stamp['pull'];
  try {
    first = pull.parse(await read(target));
    if (
      first.base.repo.full_name.toLowerCase() !== input.repo.toLowerCase() ||
      first.number !== input.number
    )
      throw new Error();
    if (input.head && input.head !== first.head.sha)
      return describe(
        input,
        { pull: first, checks: { total_count: 0, check_runs: [] } },
        'github',
        true,
      );
    const checks: Stamp['checks'] = { total_count: 0, check_runs: [] };
    for (let page = 1; page <= 5; page++) {
      const observed = report.parse(
        await read(
          '/commits/' + first.head.sha + '/check-runs?filter=latest&per_page=100&page=' + page,
        ),
      );
      if (page > 1 && observed.total_count !== checks.total_count) throw new Error();
      if (observed.check_runs.length > 100) throw new Error();
      checks.total_count = observed.total_count;
      checks.check_runs.push(...observed.check_runs);
      if (checks.check_runs.length >= checks.total_count || observed.check_runs.length < 100) break;
    }
    const data: Stamp = { pull: first, checks };
    if (input.run) {
      const endpoint = '/actions/runs/' + input.run;
      data.workflow = workflow.parse(await read(endpoint));
      data.artifacts = artifacts.parse(await read(endpoint + '/artifacts?per_page=100'));
    }
    const latest = pull.parse(await read(target));
    return describe(input, data, 'github', !samePull(first, latest));
  } catch {
    return {
      source: 'github',
      repo: input.repo,
      number: input.number,
      identity: 'unknown',
      coverage: 'unknown',
      url: 'https://github.com/' + input.repo + '/pull/' + input.number,
      checks: [],
      artifacts: [],
      gaps: [
        'GitHub source unavailable, inconsistent or incomplete. Check access and the original pull request.',
      ],
      acceptance: 'not-assessed',
      execution: 'none',
      observedAt: new Date().toISOString(),
    };
  }
}

export async function reviewSnapshot(file: string, value: ReviewOptions) {
  const input = options.parse(value);
  if (!input.head) throw new Error('Pin the expected PR head for an imported snapshot');
  let snapshot: Stamp;
  try {
    snapshot = stamp.parse(JSON.parse(await readContextInput(file)));
  } catch {
    throw new Error('Expected a readable GitHub pull and check snapshot within 1 MiB');
  }
  return describe(input, snapshot, 'file');
}
