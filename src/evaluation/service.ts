import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import {
  currentOrigin,
  matches,
  prepareRegression,
  suggestion,
  Suggestions,
} from './regression.js';
import { Hash, Id, Text, type Goal, type Principal } from '../schema.js';
import { authenticate, requireMember, roles, type Access } from '../storage/access.js';
import type { Database, Connection } from '../storage/database.js';
import {
  allocations,
  Measurement,
  Posttest,
  Proposal,
  Review,
  Study,
  Withdrawal,
  type Row,
} from './model.js';
import { pairedReport, reviewStudy, validateMeasurement } from './report.js';

export interface EvaluationContext {
  db: Database;
  project: string;
  access: Access;
}
type Signer = { actor: string; epoch: number };
interface Entry<T> extends Signer {
  value: T;
  hash: string;
  recorded: number;
}
const recordTopic = (id: string) => 'measurements/' + id;

// The content digest remains portable. Eligibility additionally requires
// the exact membership epoch under which each participant signed.
function decode<T>(row: Record<string, unknown>, schema: z.ZodType<T>): Entry<T> {
  const actor = Id.parse(row.actor),
    hash = Hash.parse(row.hash);
  const body = JSON.parse(String(row.body));
  const wrapped = body?.format === 1;
  const epoch = wrapped ? z.int().positive().parse(body.epoch) : 0;
  const value = schema.parse(wrapped ? body.value : body);
  const recorded = Number(row.recorded);
  ensure(
    Number.isSafeInteger(recorded) && recorded > 0 && hash === digest(value),
    'CORRUPT',
    'Evaluation record cannot be checked',
  );
  return { actor, epoch, hash, value, recorded };
}

class Journal {
  constructor(
    private tx: Connection,
    readonly user: Principal,
  ) {}
  async find<T>(topic: string, id: string, schema: z.ZodType<T>) {
    const [row] = await this.tx.rows(
      'SELECT actor,hash,body,recorded FROM cx_evaluation WHERE project=$1 AND topic=$2 AND id=$3',
      this.user.project,
      topic,
      id,
    );
    return row ? decode(row, schema) : null;
  }
  async require<T>(topic: string, id: string, schema: z.ZodType<T>) {
    const entry = await this.find(topic, id, schema);
    ensure(entry, 'MISSING', 'No accessible record matches the requested identity', 404);
    return entry;
  }
  async append<T>(topic: string, id: string, value: T, schema: z.ZodType<T>) {
    const actor = this.user.actor,
      hash = digest(value);
    const prior = await this.find(topic, id, schema);
    if (prior) {
      ensure(
        prior.actor === actor && prior.hash === hash,
        'CONFLICT',
        'The original submission has a different actor or content',
        409,
      );
      return { id, hash, recorded: prior.recorded, replayed: true };
    }
    const recorded = Date.now();
    await this.tx.run(
      'INSERT INTO cx_evaluation(project,topic,id,actor,hash,body,recorded) VALUES($1,$2,$3,$4,$5,$6,$7)',
      this.user.project,
      topic,
      id,
      actor,
      hash,
      JSON.stringify({ format: 1, epoch: this.user.epoch, value }),
      String(recorded),
    );
    return { id, hash, recorded, replayed: false };
  }
  async current(signers: Signer[]) {
    const seen = new Map<string, number>();
    for (const { actor, epoch } of signers) {
      if (!epoch || (seen.has(actor) && seen.get(actor) !== epoch)) return false;
      seen.set(actor, epoch);
    }
    if (seen.size === 0) return true;
    const ids = [...seen.keys()];
    if (ids.length > 24) return false;
    const rows = await this.tx.rows(
      'SELECT actor,epoch,expires FROM cx_members WHERE project=$1 AND active=1 AND actor IN (' +
        ids.map((_, i) => '$' + (i + 2)).join(',') +
        ')',
      this.user.project,
      ...ids,
    );
    return (
      rows.length === seen.size &&
      rows.every(
        (r) =>
          seen.get(String(r.actor)) === r.epoch &&
          (r.expires === null || Number(r.expires) > Date.now()),
      )
    );
  }
  async originIsCurrent(proposal: z.infer<typeof Proposal>) {
    return currentOrigin(this.tx, this.user.project, proposal);
  }
  async study(id: string) {
    const entry = await this.require('study', Id.parse(id), Study);
    ensure(entry.value.id === id, 'CORRUPT', 'Study identity changed');
    const records = await this.tx.rows(
      'SELECT id,actor,hash,body,recorded FROM cx_evaluation WHERE project=$1 AND topic=$2 ORDER BY id LIMIT 8001',
      this.user.project,
      recordTopic(id),
    );
    ensure(
      records.length <= entry.value.units.length * entry.value.arms.length,
      'CORRUPT',
      'Excess observations',
    );
    const signers: Signer[] = [entry];
    const values: Row[] = records.map((row) => {
      const item = decode(row, Measurement);
      ensure(
        row.id === digest([item.value.unit, item.value.arm]),
        'CORRUPT',
        'Unit identity mismatch',
      );
      signers.push({ actor: item.actor, epoch: item.epoch });
      return { measurement: item.value, judge: item.actor };
    });
    return { entry, values, signers };
  }
}

type Trial = Pick<Awaited<ReturnType<Journal['study']>>, 'entry' | 'values'>;
export function decidePosttest(
  proposal: z.infer<typeof Proposal>,
  trial: Trial,
  arm: string,
  excluded: string[],
) {
  const study = trial.entry.value;
  ensure(
    study.phase === 'holdout' &&
      study.comparison !== 'system' &&
      study.audience === proposal.scope &&
      arm !== study.baseline &&
      study.arms.find((a) => a.id === arm)?.version === proposal.revision &&
      study.arms.find((a) => a.id === study.baseline)?.version === proposal.original,
    'WRONG_HOLDOUT',
    'Pin an independent holdout and the exact before and after versions',
  );
  ensure(
    study.units.every(
      (u) => u.cluster !== proposal.originCluster && u.task !== proposal.originTask,
    ),
    'KNOWN_TASK',
    'Use tasks and projects outside the design set',
  );
  ensure(
    !excluded.includes(trial.entry.actor) &&
      study.judges?.every((j) => !excluded.includes(j)) &&
      trial.values.every(
        (row) => !excluded.includes(row.judge) && !excluded.includes(row.measurement.executor),
      ),
    'NOT_INDEPENDENT',
    'Use an independent evaluator and operators outside the design team',
  );
  const report = reviewStudy(study, trial.values);
  const before = report.arms.find((a) => a.arm === study.baseline)!;
  const after = report.arms.find((a) => a.arm === arm)!;
  const risks = after.adjacentRegression > 0 || after.severe > 0 || report.status === 'stop';
  const comparable =
    report.status === 'review-required' &&
    [before, after].every((side) =>
      ['lost', 'unknown', 'incomparable', 'skipped', 'takeover'].every(
        (code) => !side.outcomes[code],
      ),
    );
  const net =
    before.costMinor !== null && after.costMinor !== null
      ? before.costMinor - after.costMinor
      : null;
  const eligible =
    comparable &&
    net !== null &&
    net > 0 &&
    !risks &&
    after.rework < before.rework &&
    after.stable >= before.stable &&
    after.passed >= before.passed &&
    after.falseComplete === 0 &&
    after.usage.used &&
    !after.usage.unobserved &&
    !after.usage.misapplied &&
    after.stable > 0;
  return {
    state: risks ? 'withdrawn' : eligible ? 'eligible' : 'withheld',
    study: study.id,
    registration: digest(study),
    reason: risks
      ? 'Safety or protected behavior regressed'
      : eligible
        ? 'Eligible for scoped review'
        : 'No complete evidence of positive net benefit and lower recurrence',
    netMinor: net,
    currency: study.currency,
    assigned: after.assigned,
    recurrence: { before: before.rework, after: after.rework },
    usage: after.usage,
    stable: { before: before.stable, after: after.stable },
    scope: proposal.scope,
    automaticPublication: false,
  };
}

async function proposalState(log: Journal, id: string) {
  const proposal = await log.require('proposal', Id.parse(id), Proposal);
  // One transaction owns a single connection, including on PostgreSQL.
  const review = await log.find('review', id, Review);
  const posttest = await log.find('posttest', id, Posttest);
  const withdrawal = await log.find('withdraw', id, Withdrawal);
  ensure(
    [review, posttest, withdrawal].every(
      (e) => !e || (e.value.proposal === proposal.hash && e.value.id === id),
    ) && proposal.value.id === id,
    'CORRUPT',
    'Proposal history no longer matches this version',
  );
  const expired = proposal.value.expires <= Date.now();
  const signers: Signer[] = [proposal];
  if (review) signers.push(review);
  let assessment = null;
  if (posttest) {
    ensure(
      review?.value.decision === 'approve' &&
        review.actor !== proposal.actor &&
        ![review.actor, proposal.actor].includes(posttest.actor),
      'CORRUPT',
      'Posttest has no independent review',
    );
    const trial = await log.study(posttest.value.study);
    ensure(trial.entry.hash === posttest.value.registration, 'CORRUPT', 'Holdout version changed');
    signers.push(posttest, ...trial.signers);
    assessment = decidePosttest(proposal.value, trial, posttest.value.arm, [
      review.actor,
      proposal.actor,
    ]);
  }
  const current = (await log.current(signers)) && (await log.originIsCurrent(proposal.value));
  if (!current && assessment?.state === 'eligible')
    assessment = { ...assessment, state: 'withheld', reason: 'Participant authorization changed' };
  const state = withdrawal
    ? 'withdrawn'
    : expired
      ? 'expired'
      : !current && assessment?.state !== 'withdrawn'
        ? 'withheld'
        : (assessment?.state ??
          (review?.value.decision === 'approve'
            ? 'awaiting-posttest'
            : review
              ? 'rejected'
              : 'proposed'));
  return { state, current, proposal, review, posttest, assessment, withdrawal };
}

// The newest posttest shadows older versions even after withdrawal. Resolve this
// before matching or checking eligibility. Historical assessments stay unchanged.
async function currentVersions(tx: Connection, project: string) {
  const entries = await tx.rows(
    `SELECT p.id,p.actor,p.hash,p.body,p.recorded,t.recorded AS published FROM cx_evaluation t
    JOIN cx_evaluation p ON p.project=t.project AND p.id=t.id AND p.topic='proposal'
    WHERE t.project=$1 AND t.topic='posttest' ORDER BY CAST(t.recorded AS BIGINT) DESC,t.id DESC LIMIT 129`,
    project,
  );
  const latest = new Map<string, { at: number; item: Entry<z.infer<typeof Proposal>> | null }>();
  // A tie may extend past the window, separated by unrelated resources.
  // Only consider whole timestamp groups.
  const boundary = entries[128]?.published;
  for (const row of entries) {
    if (row.published === boundary) break;
    const item = decode(row, Proposal);
    const p = item.value;
    if (p.scope !== project) continue;
    const at = Number(row.published);
    const prior = latest.get(p.resource);
    if (prior) {
      if (prior.at === at) prior.item = null;
    } else {
      latest.set(p.resource, { at, item });
    }
  }
  return {
    items: [...latest.values()].flatMap(({ item }) => (item ? [item] : [])),
    truncated: entries.length > 128,
  };
}

async function suggestions(tx: Connection, user: Principal, goal: string, work?: string) {
  ensure(
    !user.accessLimit,
    'FORBIDDEN',
    'A single-work grant cannot query shared improvements',
    403,
  );
  roles(user, 'contributor', 'owner');
  const { items, truncated } = await currentVersions(tx, user.project);
  const log = new Journal(tx, user);
  const result: z.infer<typeof Suggestions> = { items: [], truncated };
  let attempts = 0;
  for (const item of items) {
    const p = item.value;
    if (
      !p.regression ||
      p.regression.work === work ||
      p.expires <= Date.now() ||
      !matches(p.regression, goal)
    )
      continue;
    if (result.items.length === 3 || ++attempts > 8) {
      result.truncated = true;
      break;
    }
    const state = await proposalState(log, p.id);
    if (state.state !== 'eligible' || state.proposal.hash !== item.hash || p.expires <= Date.now())
      continue;
    result.items.push(suggestion(p, item.hash));
  }
  return Suggestions.parse(result);
}

// Check inside the transaction which records the work. A previously committed
// operation still returns its own receipt, even if the recommendation has gone.
export async function verifyRegressions(
  tx: Connection,
  user: Principal,
  goal: Goal,
  shared: boolean,
  work: string,
) {
  const selected = goal.checks.filter((c) => c.regression);
  if (!selected.length) return;
  const refuse = 'Recheck the selected team regression, its scope and current version';
  ensure(shared && selected.length <= 3, 'REGRESSION_STALE', refuse, 409);
  const current = await suggestions(tx, user, goal.detail, work);
  const log = new Journal(tx, user);
  for (const check of selected) {
    const found = current.items.find((item) => digest(item.check) === digest(check));
    ensure(found && found.expires > Date.now(), 'REGRESSION_STALE', refuse, 409);
    const proposal = await log.require('proposal', found.id, Proposal);
    ensure(
      proposal.value.regression?.work !== work,
      'REGRESSION_STALE',
      'Use independent work for regression reuse',
      409,
    );
  }
}
export async function evaluate(ctx: EvaluationContext, action: string, input: unknown) {
  const { db, project, access } = ctx;
  Id.parse(project);
  const read = [
    'report',
    'samples',
    'improvement',
    'recommend',
    'registration',
    'prepare',
    'suggest',
  ].includes(action);
  return db.transact(project, !read, async (tx) => {
    const user = await authenticate(tx, project, access);
    ensure(!user.accessLimit, 'FORBIDDEN', 'A scoped reviewer cannot access project studies', 403);
    const perform = async () => {
      const log = new Journal(tx, user);
      if (action === 'prepare' || action === 'suggest') {
        roles(user, 'owner', 'contributor');
        ensure(access.mode === 'team', 'TEAM_REQUIRED', 'This action requires team membership');
        if (action === 'prepare') return prepareRegression(tx, project, input);
        const match =
          typeof input === 'string'
            ? { goal: Text.parse(input), work: undefined }
            : z.strictObject({ goal: Text, work: Id }).parse(input);
        return suggestions(tx, user, match.goal, match.work);
      }
      if (action === 'freeze') {
        roles(user, 'owner', 'verifier');
        const study = Study.parse(input);
        ensure(
          study.phase === 'fixture' || access.mode === 'team',
          'TEAM_REQUIRED',
          'Independent evaluations require a team',
        );
        for (const id of study.judges ?? [])
          roles(await requireMember(tx, project, id), 'verifier');
        const saved = await log.append('study', study.id, study, Study);
        return { ...saved, registration: saved.hash, assignments: allocations(study) };
      }
      if (action === 'registration') {
        roles(user, 'owner', 'verifier', 'reviewer');
        const entry = await log.require('study', Id.parse(input), Study);
        return { ...entry, assignments: allocations(entry.value) };
      }
      if (action === 'record') {
        roles(user, 'verifier');
        const data = Measurement.parse(input);
        const { value: study, recorded } = await log.require('study', data.study, Study);
        validateMeasurement(study, { measurement: data, judge: user.actor });
        if (study.phase !== 'fixture') {
          ensure(
            data.assignedAt >= recorded &&
              Math.max(data.assignedAt, data.finishedAt ?? 0, data.followedUntil ?? 0) <=
                Date.now(),
            'INVALID_TIME',
            'Use observations captured after registration and before submission',
          );
        }
        const receipt = await log.append(
          recordTopic(data.study),
          digest([data.unit, data.arm]),
          data,
          Measurement,
        );
        return { ...receipt, stop: data.severe, invalid: data.leaked };
      }
      if (action === 'report' || action === 'samples') {
        if (action === 'samples') roles(user, 'owner', 'verifier');
        else roles(user, 'owner', 'verifier', 'reviewer');
        const { entry, values, signers } = await log.study(Id.parse(input));
        const current = await log.current(signers);
        const report = { ...pairedReport(entry.value, values), current };
        if (!current) {
          if (report.status !== 'stop') report.status = 'authorization-changed';
          for (const c of report.comparisons) c.thresholdMet = false;
        }
        return action === 'report' ? report : { study: entry.value, values, report };
      }
      if (action === 'propose') {
        roles(user, 'owner', 'contributor');
        const value = Proposal.parse(input);
        if (!(await log.find('proposal', value.id, Proposal))) {
          ensure(value.expires > Date.now(), 'EXPIRED', 'Choose a currently applicable version');
          if (value.regression)
            ensure(
              access.mode === 'team' && (await log.originIsCurrent(value)),
              'REGRESSION_STALE',
              'The feedback source or its participants changed',
              409,
            );
        }
        return log.append('proposal', value.id, value, Proposal);
      }
      if (action === 'improvement') {
        roles(user, 'owner', 'contributor', 'reviewer', 'verifier');
        const data = await proposalState(log, Id.parse(input));
        if (
          data.proposal.value.regression &&
          data.review?.value.decision !== 'approve' &&
          data.proposal.actor !== user.actor
        )
          roles(user, 'owner', 'reviewer');
        return data;
      }
      if (action === 'recommend') {
        const query = z.strictObject({ id: Id, scope: Id, revision: Hash }).parse(input);
        const result = await proposalState(log, query.id);
        const p = result.proposal.value;
        const eligible =
          result.state === 'eligible' &&
          p.scope === query.scope &&
          p.revision === query.revision &&
          (!p.regression ||
            (await currentVersions(tx, project)).items.some(
              (item) => item.hash === result.proposal.hash,
            )) &&
          p.expires > Date.now();
        return {
          id: query.id,
          eligible,
          resource: eligible ? p.resource : null,
          revision: eligible ? p.revision : null,
          scope: eligible ? p.scope : null,
          adopted: false,
        };
      }
      if (action === 'review') {
        roles(user, 'reviewer');
        const item = Review.parse(input);
        const data = await proposalState(log, item.id);
        ensure(
          data.proposal.actor !== user.actor,
          'SELF_REVIEW',
          'A different member must review the proposal',
        );
        ensure(
          item.proposal === data.proposal.hash && (data.review || data.state === 'proposed'),
          'CONFLICT',
          'Review the current proposal only',
          409,
        );
        return log.append('review', item.id, item, Review);
      }
      if (action === 'posttest') {
        roles(user, 'verifier');
        const item = Posttest.parse(input);
        const data = await proposalState(log, item.id);
        ensure(
          item.proposal === data.proposal.hash &&
            data.review &&
            (data.posttest || data.state === 'awaiting-posttest'),
          'CONFLICT',
          'A current independent approval is required',
          409,
        );
        ensure(
          ![data.proposal.actor, data.review.actor].includes(user.actor),
          'NOT_INDEPENDENT',
          'A third member must evaluate the change',
        );
        const trial = await log.study(item.study);
        ensure(
          trial.entry.recorded >= data.review.recorded && trial.entry.hash === item.registration,
          'WRONG_HOLDOUT',
          'Register a new holdout after independent review',
        );
        const assessment = decidePosttest(data.proposal.value, trial, item.arm, [
          data.proposal.actor,
          data.review.actor,
        ]);
        ensure(
          assessment.state === 'withdrawn' ||
            trial.values.length === trial.entry.value.units.length * trial.entry.value.arms.length,
          'INCOMPLETE',
          'Finish accounting for every assigned unit before evaluating the proposal',
        );
        const receipt = await log.append('posttest', item.id, item, Posttest);
        const state = await proposalState(log, item.id);
        return {
          ...receipt,
          current: state.current,
          state: state.state,
          assessment: state.assessment,
        };
      }
      if (action === 'withdraw') {
        roles(user, 'owner', 'reviewer', 'contributor', 'verifier');
        const item = Withdrawal.parse(input);
        const entry = await log.require('proposal', item.id, Proposal);
        ensure(
          item.proposal === entry.hash,
          'CONFLICT',
          'Select the precise original proposal',
          409,
        );
        if (entry.actor !== user.actor) roles(user, 'owner', 'reviewer', 'verifier');
        return log.append('withdraw', item.id, item, Withdrawal);
      }
      throw new Error('Unknown evaluation action');
    };
    const result = await perform();
    ensure(
      !user.projectExpiresAt || user.projectExpiresAt > Date.now(),
      'UNAVAILABLE',
      'Permission expired',
      403,
    );
    return result;
  });
}
