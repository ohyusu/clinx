import { Reproductions } from './reproduce.js';
import { projectRoots } from '../linked.js';
import { observationFence } from './recovery.js';
import type { ReproductionSummary } from './plan.js';
import { checkSelectedSite } from './site-profile.js';
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { LocalDatabase, type Database } from '../storage/database.js';
import { z } from 'zod';
import { digest, ensure, Fault, newId } from '../identity.js';
import { Hash, Id } from '../schema.js';
import type { Workspace } from '../task.js';
import { answerExecution } from '../execution/index.js';
import { inspectDeliveryLedgers, identityFile } from '../storage/identity.js';
import { Journal, deliveryStatus, type DeliveryRecord } from './journal.js';
import { previewDelivery, FollowUp, type Plan } from './plan.js';
import { forTask, matchesProfile, openProfile } from './profile.js';
import { runDelivery } from './run.js';
import { firstPlan, type Opening } from './first.js';
import { ContinueFrom, TurnChecks } from './continuation.js';

const Review = z.strictObject({
  work: Id,
  expected: z.int().positive(),
  withSkills: z.boolean().default(false),
  continueFrom: ContinueFrom.optional(),
  followUp: FollowUp.optional(),
});
const Approval = z.strictObject({ work: Id, request: Id, approval: Hash });
type Permit = z.infer<typeof Approval>;
const Start = Approval.extend({ openRequest: Id });
const Answer = Approval.extend({
  action: Id,
  question: Hash,
  decision: z.enum(['allow', 'decline']),
});
type Pending = {
  plan: Plan;
  approval: string;
  opening?: Opening;
  reproduction?: ReproductionSummary;
  fence?: number;
  resumes?: NonNullable<DeliveryRecord['resumes']>;
};
type Active = {
  permit: Permit;
  controller: AbortController;
  openRequest: string | undefined;
  reserved: Promise<'registered' | 'saved'>;
  finished: Promise<void>;
};

export interface LocalDeliveryOptions {
  scope: string;
  profile: Parameters<typeof openProfile>[0];
  expectedProfile?: string;
}

function same(a: Permit, b: Permit) {
  return a.approval === b.approval && a.request === b.request && a.work === b.work;
}

/** An explicit serve-time opt-in. No HTTP input may supply a program, host
 * configuration, arbitrary root, observation destination or execution plan. */
export class LocalDelivery {
  private readonly roots: string[];
  private readonly configured: ReturnType<typeof openProfile>;
  private readonly reviews = new Map<string, Pending>();
  private active: Active | undefined;
  private closed = false;
  private readonly scope: string;
  private readonly db: LocalDatabase;
  private readonly ledgers = new Map<string, string>();
  private readonly unfinished = new Set<string>();
  private lostState = false;
  private readonly turns: TurnChecks;
  private readonly reproductions: Reproductions;
  constructor(
    options: LocalDeliveryOptions,
    roots: string[],
    db: Database,
    private readonly checkProject?: () => void,
  ) {
    ensure(
      db instanceof LocalDatabase,
      'LOCAL_ONLY',
      'Use the original personal workspace for local delivery',
    );
    this.db = db;
    this.roots = [...roots];
    this.scope = options.scope;
    this.checkState();
    inspectDeliveryLedgers(this.scope);
    this.configured = openProfile(options.profile, [...roots], options.scope);
    ensure(
      !options.expectedProfile || digest(this.configured.profile) === options.expectedProfile,
      'PROFILE_REVOKED',
      '请重新核对已写入的项目方案。',
      409,
    );
    this.reproductions = new Reproductions(
      this.scope,
      this.configured.profile,
      this.authorize,
      () => !!this.active,
    );
    this.turns = new TurnChecks(
      this.scope,
      this.configured.profile,
      this.authorize,
      this.find.bind(this),
    );
  }
  get description() {
    return this.configured.description;
  }
  checkState = () => {
    try {
      this.db.assertLocation(this.scope);
      const root = realpathSync(this.scope);
      for (const rel of [
        identityFile('root'),
        identityFile('delivery'),
        identityFile('execution'),
        'delivery',
        'delivery/requests.sqlite',
        'execution',
        'execution/operations.sqlite',
      ]) {
        const file = join(root, rel);
        const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
        const prior = this.ledgers.get(rel);
        if (!stat && !prior) continue;
        const id = stat ? [stat.dev, stat.ino].join('/') : null;
        if (
          !stat ||
          !id ||
          (prior && prior !== id) ||
          (rel.endsWith('.sqlite') || rel.endsWith('.id')
            ? !stat.isFile() || stat.nlink !== 1n
            : !stat.isDirectory())
        )
          this.lostState = true;
        else this.ledgers.set(rel, id);
      }
    } catch {
      this.lostState = true;
    }
    if (this.lostState) {
      this.active?.controller.abort();
      throw new Fault(
        'STATE_CHANGED',
        'The local state directory or ledger changed. Inspect the original workspace before restarting.',
        409,
      );
    }
  };
  private authorize = () => {
    this.checkState();
    ensure(!this.closed, 'STOPPED', 'The workspace is shutting down', 409);
    this.checkProject?.();
    this.configured.authorize();
  };
  private find(api: Workspace, work: string, request?: string) {
    this.checkState();
    const history = new Journal(this.scope, api.project, 'self');
    try {
      this.checkState();
      const record = request ? history.get(request) : history.latest(work);
      ensure(
        !record || record.work === work,
        'NOT_FOUND',
        'No matching delivery for this work',
        404,
      );
      return record;
    } finally {
      history.close();
    }
  }
  async status(api: Workspace, params: URLSearchParams) {
    const work = Id.parse(params.get('work'));
    const request = params.has('request') ? Id.parse(params.get('request')) : undefined;
    const record = this.find(api, work, request);
    ensure(record || !request, 'NOT_FOUND', 'No matching delivery for this work', 404);
    if (!record) return { delivery: null, live: false, canStop: false };
    const delivery = await deliveryStatus(api, this.scope, record.request);
    this.checkState();
    if (this.unfinished.has(record.request) && delivery.state === 'running') {
      delivery.state = 'unknown';
      delivery.reason = 'STORAGE';
      delivery.detail =
        'Final state not recorded. Inspect the original execution and files before recovery.';
      delivery.reconcile = true;
    }
    const active = this.active;
    const live = !!active && same(active.permit, record) && delivery.state === 'running';
    if (live) delivery.reconcile = delivery.expiresAt < Date.now();
    else if (delivery.state === 'running') {
      // The recorded reservation may still belong to a different live process.
      // Project uncertainty without releasing its locks or altering its receipt.
      delivery.state = 'unknown';
      delivery.reason = 'UNCONFIRMED';
      delivery.detail =
        'This server cannot confirm the original execution. Check it before recovery.';
      delivery.reconcile = true;
    }
    const inspect = !live ? this.turns.offer(record) : undefined;
    return {
      delivery,
      live,
      canStop: live && !active?.controller.signal.aborted,
      ...(inspect ? { inspect } : {}),
    };
  }
  private async preview(api: Workspace, raw: unknown) {
    const { work, expected, withSkills, followUp, continueFrom } = Review.parse(raw);
    this.authorize();
    const initial = (await api.result(work)).work;
    ensure(
      initial.seq === expected,
      'STALE',
      'Work changed before planning. Refresh this work.',
      409,
    );
    const profile = forTask(this.configured.profile, initial.goal.detail);
    ensure(
      matchesProfile(initial.goal, profile),
      'PROFILE_MISMATCH',
      'Review the project checks and their combinations before delegation',
      409,
    );
    const selected = continueFrom ? this.turns.selection(api, work, continueFrom) : undefined;
    const plan: Plan = {
      ...profile.plan,
      ...(selected
        ? {
            host: {
              ...profile.plan.host,
              session: selected.session,
              priorTurn: selected.source.turn,
            },
          }
        : {}),
      ...(followUp ? { followUp } : {}),
      work,
      expiresAt: Math.min(Date.now() + profile.ttlSeconds * 1000, selected?.expires ?? Infinity),
      ...(withSkills ? { skillTask: 'work-' + digest([api.project, work, initial.rev]) } : {}),
    };
    const preview = await previewDelivery(api, this.scope, plan);
    this.authorize();
    ensure(preview.work.seq === expected, 'STALE', 'Review the current work', 409);
    ensure(plan.expiresAt > Date.now(), 'EXPIRY', 'Preview expired. Review a fresh plan.', 409);
    const request = newId();
    const resumes = continueFrom ? this.turns.confirm(api, preview, continueFrom) : undefined;
    this.remember(request, { plan, approval: preview.digest, ...(resumes ? { resumes } : {}) });
    return { request, approval: preview.digest, preview };
  }
  private remember(request: string, review: Pending) {
    for (const [id, item] of this.reviews)
      if (item.plan.expiresAt <= Date.now()) this.reviews.delete(id);
    while (this.reviews.size >= 16) this.reviews.delete(this.reviews.keys().next().value!);
    this.reviews.set(request, review);
  }
  private async prepareFirst(api: Workspace, raw: unknown) {
    this.authorize();
    api.assertLocalScope(this.scope);
    const { opening, binding } = await firstPlan(api, this.scope, this.configured.profile, raw);
    this.authorize();
    ensure(
      binding.preview.plan.expiresAt > Date.now(),
      'EXPIRY',
      'Preview expired. Review a fresh plan.',
      409,
    );
    this.remember(binding.request, {
      plan: binding.preview.plan,
      approval: binding.approval,
      opening,
    });
    return binding;
  }
  private async begin(api: Workspace, raw: unknown) {
    const { openRequest, ...permit } = Start.parse(raw);
    const { state } = await this.run(api, permit, openRequest);
    try {
      const receipt = await api.receipt(openRequest);
      ensure(
        receipt.type === 'open' &&
          receipt.requestId === openRequest &&
          receipt.work === permit.work &&
          receipt.actor === 'self' &&
          receipt.seq === 1 &&
          receipt.rev === 1 &&
          receipt.candidate === null &&
          receipt.window === 1,
        'RECEIPT',
        'Unexpected opening receipt',
      );
      return { ...receipt, delivery: { ...permit, state } };
    } catch {
      throw new Fault('UNCONFIRMED', '请按原编号核对工作和交付记录，勿重复提交。', 503);
    }
  }
  private async run(api: Workspace, permit: Permit, openRequest?: string) {
    const { request, work, approval } = permit;
    // A lost response can be looked up even after expiry or a new process.
    // Only this process can consume a previously uncommitted preview.
    const active = this.active;
    if (active && active.permit.request === request) {
      ensure(
        same(active.permit, permit) && active.openRequest === openRequest,
        'REQUEST_REUSED',
        'The request is bound to a different review',
        409,
      );
      return { request, state: await active.reserved };
    }
    const existing = this.find(api, work, request);
    if (existing) {
      ensure(
        same(existing, permit) && existing.openRequest === openRequest,
        'REQUEST_REUSED',
        'Check the original delivery request',
        409,
      );
      return { request, state: 'registered' as const };
    }
    const reviewed = this.reviews.get(request);
    ensure(
      reviewed &&
        reviewed.approval === approval &&
        reviewed.plan.work === work &&
        reviewed.opening?.requestId === openRequest,
      'REVIEW_REQUIRED',
      'Check the original operation or review a new delivery plan',
      409,
    );
    ensure(
      !active && !this.reproductions.running,
      'ACTIVE',
      'A local delivery is in progress. Inspect it before starting another.',
      409,
    );
    this.authorize();
    if (reviewed.reproduction) this.reproductions.claim(reviewed.reproduction, request);
    this.reviews.delete(request);
    const controller = new AbortController();
    let confirm!: (state: 'registered' | 'saved') => void, reject!: (err: unknown) => void;
    const reserved = new Promise<'registered' | 'saved'>((ok, fail) => {
      confirm = ok;
      reject = fail;
    });
    let recorded = false,
      openingWrite = false,
      opened = false;
    const launch = async () => {
      const opening = reviewed.opening;
      if (this.configured.profile.requireMatchingSite) {
        ensure(reviewed.plan.expiresAt > Date.now(), 'STALE', '计划已过期，请重新核对。', 409);
        // Browser launch is a separate local effect. Rebind the reviewed
        // program, target and source snapshot before asking it to read anything.
        const prior = await previewDelivery(
          api,
          this.scope,
          reviewed.plan,
          opening && openRequest ? { request, openRequest, opening } : undefined,
        );
        ensure(prior.digest === approval, 'STALE', '目标、工程或程序已变化，请重新核对。', 409);
        const authorize = () => {
          this.authorize();
          ensure(
            !controller.signal.aborted && reviewed.plan.expiresAt > Date.now(),
            'STALE',
            '本次交付已停止或已过期。',
            409,
          );
        };
        authorize();
        await checkSelectedSite(
          prior,
          this.roots,
          controller.signal,
          authorize,
          !!opening || (!!this.configured.profile.correction && !prior.work.candidate),
          this.configured.profile.correctionSource,
        );
        authorize();
      }
      if (opening && openRequest) {
        const fresh = await previewDelivery(api, this.scope, reviewed.plan, {
          request,
          openRequest,
          opening,
          ...(reviewed.reproduction ? { reproduction: reviewed.reproduction } : {}),
        });
        if (reviewed.fence !== undefined)
          observationFence(api, this.scope, projectRoots(reviewed.plan), reviewed.fence);
        this.authorize();
        ensure(
          fresh.digest === approval && reviewed.plan.expiresAt > Date.now(),
          'STALE',
          '目标、工程或程序已有变化，请重新核对。',
          409,
        );
        ensure(!controller.signal.aborted, 'STOPPED', '交付已停止，尚未保存工作。', 409);
        openingWrite = true;
        const receipt = await api.apply(opening);
        this.authorize();
        ensure(
          receipt.requestId === openRequest &&
            receipt.work === work &&
            receipt.type === 'open' &&
            receipt.seq === 1 &&
            digest(await api.receipt(openRequest)) === digest(receipt),
          'RECEIPT',
          'Check the saved work',
          503,
        );
        opened = true;
      }
      return runDelivery(api, this.scope, reviewed.plan, request, approval, controller.signal, {
        authorize: this.authorize,
        ...(reviewed.reproduction ? { reproduction: reviewed.reproduction } : {}),
        ...(reviewed.resumes ? { resumes: reviewed.resumes } : {}),
        ...(openRequest ? { openRequest } : {}),
        checkState: this.checkState,
        reserved: () => {
          recorded = true;
          confirm('registered');
        },
      });
    };
    const finished = launch()
      .then(
        () => confirm('registered'),
        (error) => {
          if (recorded) this.unfinished.add(request);
          else if (!openingWrite) reject(error);
          else {
            try {
              // This service cannot dispatch without a reservation. The new
              // work is still useful if its own receipt was durably recorded.
              if (opened && !this.find(api, work, request)) return confirm('saved');
            } catch {
              /* keep uncertain */
            }
            reject(new Fault('UNCONFIRMED', '请查原工作与交付回执，勿重复提交。', 503));
          }
        },
      )
      .finally(() => {
        if (this.active?.controller === controller) this.active = undefined;
      });
    this.active = { permit, controller, reserved, finished, openRequest };
    return { request, state: await reserved };
  }
  async post(api: Workspace, operation: string, raw: unknown) {
    if (operation === 'reproduce-plan') {
      const { binding, opening, reproduction, fence } = await this.reproductions.plan(api, raw);
      this.authorize();
      this.remember(binding.request, {
        plan: binding.preview.plan,
        approval: binding.approval,
        opening,
        reproduction,
        fence,
      });
      return structuredClone(binding);
    }
    if (operation.startsWith('reproduce')) return this.reproductions.post(api, operation, raw);
    if (operation === 'inspect') return this.turns.inspect(api, raw);
    if (operation === 'preview') return this.preview(api, raw);
    if (operation === 'preview-new') return this.prepareFirst(api, raw);
    if (operation === 'begin') return this.begin(api, raw);
    if (operation === 'run') {
      const { request } = await this.run(api, Approval.parse(raw));
      return { request };
    }
    if (operation === 'stop') {
      const permit = Approval.parse(raw);
      const active = this.active;
      ensure(
        active && same(active.permit, permit),
        'NOT_ACTIVE',
        'Check the original delivery in its running workspace',
        409,
      );
      active.controller.abort();
      return { request: permit.request, stopRequested: true };
    }
    if (operation === 'answer') {
      const input = Answer.parse(raw);
      const active = this.active;
      ensure(
        active && same(active.permit, input) && !active.controller.signal.aborted,
        'NOT_ACTIVE',
        'No matching live delivery',
        409,
      );
      const record = this.find(api, input.work, input.request);
      const action = record?.actions.at(-1);
      ensure(
        record?.state === 'running' && action?.kind === 'host' && action.id === input.action,
        'STALE',
        'Only the current host question can be answered',
        409,
      );
      const current = await api.result(input.work);
      ensure(
        this.active === active &&
          !active.controller.signal.aborted &&
          current.work.rev === record.revision &&
          current.work.seq === action.sequence &&
          current.evidence === action.evidence &&
          !current.work.pending &&
          !current.work.archived &&
          !current.accepted &&
          record.expiresAt > Date.now(),
        'STALE',
        'Check the current work and original question',
        409,
      );
      this.authorize();
      try {
        answerExecution(
          this.scope,
          input.work,
          action.id,
          action.approval,
          input.question,
          input.decision === 'allow' ? 'allow' : 'deny',
        );
      } catch {
        throw new Fault('STALE', 'The host question is no longer awaiting this answer', 409);
      }
      return { request: record.request, action: action.id, answerSaved: true };
    }
    throw new Fault('NOT_FOUND', 'Unknown local delivery operation', 404);
  }
  async close() {
    this.closed = true;
    this.turns.close();
    this.reviews.clear();
    const active = this.active;
    active?.controller.abort();
    await Promise.all([this.reproductions.close(), active?.finished]);
  }
}
