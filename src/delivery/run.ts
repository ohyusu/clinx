import { digest, ensure, Fault } from '../identity.js';
import { Hash, Id, type Receipt } from '../schema.js';
import { captureBuild } from '../evidence.js';
import { candidateId, type Result } from '../verify.js';
import { previewExecution, execute, executionStatus } from '../execution/index.js';
import { previewProbe, runProbe } from '../probe.js';
import type { Workspace } from '../task.js';
import {
  bindings,
  commandInput,
  compare,
  DeliveryPlan,
  inventory,
  previewDelivery,
  readSelection,
  snapshot,
  type Preview,
  type ReproductionSummary,
} from './plan.js';
import { rootIdentity } from './recovery.js';
import { deliveryStatus, Journal, type DeliveryRecord } from './journal.js';

type Diagnosis = { action: string; failed: string[] };
export interface DeliveryHooks {
  reproduction?: ReproductionSummary;
  openRequest?: string;
  resumes?: NonNullable<DeliveryRecord['resumes']>;
  /** Synchronous authority check. A thrown error withdraws this operation. */
  authorize?: () => void;
  /** The original request is durable and can now be queried or stopped. */
  reserved?: () => void;
  /** Separate from dispatch authority. Expiry must not disable original receipt lookup. */
  checkState?: () => void;
}
const paired = ({ combination, check }: { combination: string; check: string }) =>
  combination + '/' + check;
const fingerprint = (result: Result) => digest([result.work.seq, result.evidence]);

function decide(
  result: Result,
  previous: Diagnosis | null,
  remaining: number,
  preview: Preview,
): Diagnosis | null {
  const followUp = preview.prompt.followUp;
  const targeted = new Set(followUp?.map(paired));
  const required = result.cells.filter(
    (c) => c.criterion.category !== 'explore' || targeted.has(paired(c)),
  );
  ensure(
    result.complete && !result.work.pending,
    'INCOMPLETE',
    'Resolve outstanding observations first',
  );
  const open = result.issues.filter((q) => !q.resolved);
  ensure(
    !open.length || (followUp && followUp.every((f) => open.some((q) => q.id === f.issueId))),
    'FEEDBACK',
    'Feedback changed. Review the remaining reports.',
    409,
  );
  const automated = required.filter((c) => c.criterion.method === 'automated');
  ensure(
    automated.every(
      (c) =>
        ['pass', 'fail'].includes(c.state) &&
        c.facts.length &&
        !c.facts.some((f) => f.outcome === 'unknown'),
    ),
    'UNCONFIRMED',
    'Verify the target, freshness and applicability of each observation. Do not retry automatically.',
  );
  const failed = automated.filter((c) => c.state === 'fail').map(paired);
  if (!failed.length) {
    ensure(
      !open.length,
      'FEEDBACK',
      'Check the new version against the reported steps. Open feedback requires a separate confirmation.',
    );
    ensure(result.ready, 'REVIEW', 'Additional verification is required');
    return null;
  }
  ensure(
    !failed.some((k) => preview.priorPassing.includes(k)),
    'REGRESSION',
    'This repair broke a previously passing check outside the reported scope. Inspect the change.',
  );
  if (previous) {
    ensure(
      failed.every((key) => previous.failed.includes(key)),
      'REGRESSION',
      'A previously passing check failed',
    );
    ensure(failed.length < previous.failed.length, 'NO_PROGRESS', 'The failing set did not shrink');
  }
  ensure(
    !followUp || failed.every((key) => targeted.has(key)),
    'UNSELECTED_FAILURE',
    'A check outside the selected feedback still fails. Inspect it before authorizing another edit.',
  );
  ensure(
    remaining > 0,
    'LIMIT',
    previous
      ? 'The approved repair budget is exhausted'
      : 'No automatic repair was approved for this delivery',
  );
  ensure(
    JSON.stringify(failed).length < 14000,
    'BUDGET',
    'Reduce scope before attempting another repair',
  );
  return { action: result.action, failed };
}

function confirmDirectories(job: DeliveryRecord) {
  ensure(
    job.rootIdentity === rootIdentity(job.root) &&
      (!job.links || job.links.every((entry) => entry.rootIdentity === rootIdentity(entry.root))),
    'SOURCE_CHANGED',
    'A reviewed project directory changed. Check all selected projects.',
    409,
  );
}

async function drive(
  api: Workspace,
  journal: Journal,
  preview: Preview,
  job: DeliveryRecord,
  signal: AbortSignal,
  hooks: DeliveryHooks,
) {
  const { plan, pinned, prompt, actor } = preview;
  const { scope } = journal;
  let authorizationEvidence: string | null = preview.evidence;
  let priorTurn = plan.host.priorTurn;
  let seq = preview.work.seq,
    tree = preview.tree,
    round = 0,
    uncertain = false;
  const actionId = (kind: string) =>
    'dl-' + digest([job.project, job.actor, job.request, kind, round, job.actions.length]);
  // A transient loss of authority also ends this grant. Restoring a file later
  // cannot resume the host, a pending probe, or the next repair round.
  let denial: Fault | undefined;
  function authorize() {
    if (denial) throw denial;
    try {
      ensure(!signal.aborted, 'STOPPED', 'Delivery interrupted');
      ensure(Date.now() < plan.expiresAt, 'EXPIRY', 'Delivery authority expired');
      confirmDirectories(job);
      hooks.authorize?.();
    } catch (error) {
      denial =
        error instanceof Fault ? error : new Fault('STOPPED', 'Cannot confirm delivery authority');
      throw denial;
    }
  }
  function permitted() {
    try {
      authorize();
      return true;
    } catch {
      return false;
    }
  }
  function intent(kind: DeliveryRecord['actions'][number]['kind'], id: string, approval: string) {
    authorize();
    job.actions.push({ id, kind, approval, round, sequence: seq, evidence: authorizationEvidence });
    journal.save(job);
    uncertain = true;
  }
  async function current() {
    const result = await api.result(job.work);
    ensure(
      (!authorizationEvidence || authorizationEvidence === result.evidence) &&
        result.work.rev === job.revision &&
        result.work.seq === seq &&
        !result.work.archived &&
        !result.work.pending &&
        !result.accepted &&
        digest(await api.me()) === digest(actor),
      'STALE',
      'Work or actor changed during delivery',
    );
    authorize();
    return result;
  }
  async function unchanged() {
    authorize();
    const files = await inventory(plan.root, plan.links);
    ensure(tree === snapshot(files), 'DRIFT', 'Local inputs changed outside a declared step');
    return files;
  }
  async function confirm(receipt: Receipt) {
    const saved = await api.receipt(receipt.requestId);
    ensure(
      digest(receipt) === digest(saved) &&
        receipt.work === job.work &&
        receipt.rev === job.revision &&
        receipt.actor === job.actor,
      'RECEIPT',
      'Could not match the original receipt',
    );
    uncertain = false;
    seq = receipt.seq;
    const result = await current();
    ensure(
      receipt.candidate === result.work.candidate && receipt.window === result.work.window,
      'STALE',
      'The active candidate changed',
    );
    return result;
  }
  async function invoke(build: boolean, diagnosis: Diagnosis | null) {
    const before = await unchanged();
    const kind = build ? 'build' : 'host',
      id = actionId(kind);
    const input = commandInput(
      plan,
      build,
      id,
      job.revision,
      JSON.stringify({ ...prompt, round, diagnosis }),
    );
    if (!build && priorTurn) input.priorTurn = priorTurn;
    const op = previewExecution(scope, job.work, input);
    ensure(
      digest(op.binding) === digest(pinned[kind]),
      'DRIFT',
      'Approved executable or input changed',
    );
    ensure(!executionStatus(scope, job.work, id), 'USED', 'Inspect the original execution');
    await current();
    if (!build && plan.skillTask) {
      const supplied = readSelection(scope, plan.skillTask, preview.work);
      ensure(
        digest(supplied) === digest(prompt.skills),
        'SKILL_SCOPE',
        'The skill selection changed',
      );
    }
    intent(kind, id, op.digest);
    const revoked = new AbortController();
    let polling = false;
    const watch = setInterval(() => {
      if (polling) return;
      polling = true;
      void current()
        .catch(() => revoked.abort())
        .finally(() => {
          polling = false;
        });
    }, 250);
    try {
      const outcome = await execute(scope, job.work, input, op.digest, {
        signal: AbortSignal.any([signal, revoked.signal]),
        authorized: permitted,
      });
      ensure(
        outcome.id === id &&
          outcome.workId === job.work &&
          outcome.digest === op.digest &&
          outcome.host === input.host &&
          outcome.revision === input.targetRevision &&
          outcome.expiresAt === job.expiresAt,
        'EXECUTION',
        'Could not match the execution to its approved action',
      );
      // A lease refusal precedes both the execution record and dispatch. It
      // settles only this step. Earlier actions may already have changed files.
      if (
        outcome.state === 'conflict' &&
        outcome.progress === 'not-started' &&
        outcome.holdsResources === false &&
        executionStatus(scope, job.work, id) === null
      ) {
        uncertain = false;
        throw new Fault(
          'RESOURCE_CONFLICT',
          `The ${kind} step did not start because a resource was busy. Wait for it to become available, inspect prior changes and review a fresh preview before authorizing a new request.`,
          409,
        );
      }
      uncertain =
        outcome.holdsResources !== false || !['completed', 'failed'].includes(outcome.state);
      authorize();
      ensure(
        !uncertain && outcome.state === 'completed',
        'EXECUTION',
        'Inspect the ' + kind + ' execution before continuing',
      );
      if (!build && plan.host.session) {
        ensure(
          outcome.session === plan.host.session && outcome.turn && outcome.turn !== priorTurn,
          'IDENTITY',
          'The host did not confirm a fresh turn in the selected conversation',
          409,
        );
        priorTurn = outcome.turn;
      }
    } finally {
      clearInterval(watch);
    }
    await current();
    const after = await inventory(plan.root, plan.links);
    const allowed = build
      ? plan.build.components.map((c) => c.artifact).filter((p) => plan.writable.includes(p))
      : prompt.writable;
    const changed = compare(before, after, allowed);
    tree = snapshot(after);
    return changed;
  }

  try {
    hooks.reserved?.();
    let diagnosis: Diagnosis | null = null;
    for (; round <= plan.maxRepairs; round++) {
      const changed = await invoke(false, diagnosis);
      if (plan.buildCommand) changed.push(...(await invoke(true, null)));
      await unchanged();
      const content = await captureBuild(plan.root, plan.build, plan.links);
      const candidate = candidateId(content);
      await unchanged();
      const existing = await current();
      ensure(
        candidate !== existing.work.candidate && !job.rounds.some((r) => r.candidate === candidate),
        'NO_PROGRESS',
        'Candidate was already checked',
      );
      const id = actionId('deliver');
      const command = {
        type: 'deliver',
        requestId: id,
        work: job.work,
        expected: seq,
        rev: job.revision,
        content,
      };
      intent('deliver', id, digest(command));
      authorizationEvidence = null;
      let result = await confirm(await api.apply(command));
      ensure(candidate === result.work.candidate, 'RECEIPT', 'Delivered candidate mismatch');
      for (const specification of plan.probes) {
        await unchanged();
        if (specification.tests.some((t) => t.kind === 'browser')) {
          ensure(
            digest(bindings(scope, plan, job.revision).browser) === digest(pinned.browser),
            'DRIFT',
            'Browser changed',
          );
        }
        const input = {
          ...specification,
          work: job.work,
          rev: job.revision,
          candidate,
          window: result.work.window,
        };
        const check = await previewProbe(api, input, plan.browser);
        ensure(check.expected === seq, 'STALE', 'Work changed before verification');
        await current();
        const probeId = actionId('probe');
        intent('probe', probeId, check.digest);
        const observed = await runProbe(api, input, check.digest, probeId, plan.browser, {
          authorized: permitted,
          signal,
          stopOnUnknown: true,
        });
        result = await confirm(observed.receipt);
        ensure(
          result.work.candidate === candidate,
          'STALE',
          'Candidate changed during verification',
        );
        if (specification !== plan.probes.at(-1)) {
          const cells = new Set(specification.tests.map((t) => t.check));
          ensure(
            result.cells
              .filter((c) => c.combination === specification.combination && cells.has(c.check))
              .every((c) => c.state === 'pass' || c.state === 'fail'),
            'UNCONFIRMED',
            'Check the observed target before starting another probe',
          );
        }
      }
      await unchanged();
      result = await current();
      const checks = result.cells.map(
        ({ check, combination, state, criterion, facts, excluded }) => ({
          check,
          combination,
          category: criterion.category,
          state,
          references: facts.map((f) => f.reference),
          excluded: [
            ...new Set(
              excluded.filter((x) => x.reason !== 'different-target').map((x) => x.reason),
            ),
          ],
        }),
      );
      job.rounds.push({
        round,
        candidate,
        changed,
        checks,
        action: result.action,
        decision: fingerprint(result),
      });
      journal.save(job);
      const observed = new Set(
        plan.probes.flatMap((p) => p.tests.map((t) => p.combination + '/' + t.check)),
      );
      ensure(
        result.cells.every(
          (c) => !observed.has(paired(c)) || c.state === 'pass' || c.state === 'fail',
        ),
        'UNCONFIRMED',
        'Check the observed target and its freshness before continuing',
      );
      authorizationEvidence = result.evidence;
      diagnosis = decide(result, diagnosis, plan.maxRepairs - round, preview);
      authorize();
      if (!diagnosis) {
        job.state = 'ready-for-review';
        job.reason = 'REVIEW';
        job.detail = 'Inspect the current evidence. A separate review decision is required.';
        break;
      }
    }
  } catch (error) {
    job.state = uncertain ? 'unknown' : 'blocked';
    job.reason = denial?.code ?? (error instanceof Fault ? error.code : 'INTERRUPTED');
    job.detail = uncertain
      ? 'Check original executions, files and work receipts. Do not resubmit.'
      : error instanceof Fault
        ? error.message
        : 'Inspect the current state and local files before planning another operation';
  }
  try {
    journal.save(job);
  } catch {
    // A failed final write cannot be interpreted as either success or rollback.
    // Try to quarantine it durably. The original active reservation remains if
    // storage is still unavailable. Never repeat external actions.
    job.state = 'unknown';
    job.reason = 'STORAGE';
    job.detail =
      'Final delivery state could not be saved. Inspect the original receipts and files before releasing this work.';
    journal.save(job);
  }
}

export async function runDelivery(
  api: Workspace,
  scope: string,
  raw: unknown,
  request: string,
  approval: string,
  signal: AbortSignal = new AbortController().signal,
  hooks: DeliveryHooks = {},
) {
  Id.parse(request);
  Hash.parse(approval);
  const actor = await api.me();
  ensure(api.personal && actor.actor === 'self', 'ROLE', 'Personal delivery only');
  const plan = DeliveryPlan.parse(raw);
  const input = digest(plan);
  hooks.checkState?.();
  const journal = new Journal(scope, api.project, actor.actor);
  try {
    if (journal.matches(request, input, approval)) {
      hooks.reserved?.();
    } else {
      hooks.authorize?.();
      let preview: Preview;
      try {
        preview = await previewDelivery(
          api,
          scope,
          plan,
          hooks.openRequest
            ? {
                request,
                openRequest: hooks.openRequest,
                ...(hooks.reproduction ? { reproduction: hooks.reproduction } : {}),
              }
            : undefined,
        );
      } catch (error) {
        // A concurrent caller may already have dispatched this request and
        // changed the workspace while this preview was still reading it.
        if (!journal.matches(request, input, approval)) throw error;
        hooks.reserved?.();
        hooks.checkState?.();
        return deliveryStatus(api, scope, request);
      }
      const now = Date.now();
      const record: DeliveryRecord = {
        project: api.project,
        actor: actor.actor,
        request,
        ...(hooks.openRequest ? { openRequest: hooks.openRequest } : {}),
        ...(preview.prompt.reproduction ? { reproduction: preview.prompt.reproduction } : {}),
        input,
        approval,
        work: plan.work,
        revision: preview.work.rev,
        root: preview.plan.root,
        rootIdentity: preview.identities?.[0] ?? rootIdentity(preview.plan.root),
        ...(preview.plan.links
          ? {
              links: preview.plan.links.map((l, i) => ({
                ...l,
                rootIdentity: preview.identities![i + 1]!,
              })),
            }
          : {}),
        ...(hooks.resumes ? { resumes: hooks.resumes } : {}),
        state: 'running',
        reason: '',
        detail: '',
        startedAt: now,
        expiresAt: plan.expiresAt,
        updatedAt: now,
        actions: [],
        rounds: [],
        ...(preview.prompt.followUp
          ? {
              followUp: preview.prompt.followUp.map(
                ({ issueId, check, combination, original }) => ({
                  issueId,
                  check,
                  combination,
                  candidate: original.candidate,
                }),
              ),
            }
          : {}),
      };
      const started = journal.reserve(record, () => {
        confirmDirectories(record);
        ensure(
          preview.digest === approval,
          'STALE',
          'Review a fresh preview. The plan, work, inputs or bindings changed.',
          409,
        );
        ensure(Date.now() < plan.expiresAt, 'EXPIRY', 'Delivery authority expired');
        hooks.authorize?.();
      });
      if (started) await drive(api, journal, preview, record, signal, hooks);
      else hooks.reserved?.();
    }
  } finally {
    journal.close();
  }
  hooks.checkState?.();
  return deliveryStatus(api, scope, request);
}
