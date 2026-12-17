import { z } from 'zod';
import { captureBuild } from '../evidence.js';
import { digest, ensure, newId } from '../identity.js';
import { projectRoots } from '../linked.js';
import { previewProbe, runProbe } from '../probe.js';
import { Id, Hash } from '../schema.js';
import { initPersonal } from '../storage/access.js';
import { observationDatabase } from '../storage/database.js';
import { Workspace } from '../task.js';
import { candidateId, type Result } from '../verify.js';
import { firstPlan } from './first.js';
import {
  inventory,
  previewDelivery,
  snapshot,
  type ReproductionSummary,
  type Plan,
} from './plan.js';
import type { Profile } from './profile.js';
import { recommend } from './recommend.js';
import { observationFence, rootIdentity } from './recovery.js';

const Permit = z.strictObject({ request: Id, approval: Hash });
const Selection = Permit.extend({
  digest: Hash,
  edits: z.array(z.string().min(1).max(4096)).min(1).max(256),
});
type Review = Awaited<ReturnType<typeof firstPlan>>;
type Trial = {
  review: Review;
  candidate: string;
  request: string;
  approval: string;
  fence: number;
  controller: AbortController;
  pending?: Promise<Receipt>;
  proposal?: string;
  consumed?: boolean;
};
type Receipt = ReturnType<typeof findings>;
const stale = '复现条件发生变化，请核对工程与程序后重新复现。';

function findings(t: Trial, result: Result, initiators: ReadonlyMap<string, string>) {
  const { plan, work, tree } = t.review.binding.preview;
  const checks = result.cells
    .filter((c) => c.criterion.method === 'automated')
    .map(({ combination, check, state, criterion, inspection }) => ({
      combination,
      check,
      state,
      criterion,
      ...(initiators.has(combination + '/' + check)
        ? { initiator: initiators.get(combination + '/' + check)! }
        : {}),
      ...(inspection ? { inspection } : {}),
    }));
  const recommendation = recommend(plan, result, initiators);
  const report = {
    request: t.request,
    approval: t.approval,
    goal: work.goal.detail,
    tree,
    candidate: t.candidate,
    expiresAt: plan.expiresAt,
    observedAt: Date.now(),
    action: result.action,
    checks,
    recommendation,
  };
  return { report, digest: digest(report) };
}

function summarize({ report, digest }: Receipt): ReproductionSummary {
  return {
    request: report.request,
    digest,
    candidate: report.candidate,
    action: report.action,
    differences: report.checks
      .filter((c) => c.state === 'fail' && c.criterion.category !== 'explore')
      .map(({ check, combination, inspection: i, initiator }) => ({
        combination,
        check,
        ...(initiator ? { initiator } : {}),
        ...(i ? { focus: i.focus } : {}),
        ...(i?.trace.missing.length ? { missing: i.trace.missing } : {}),
        ...(i?.trace.changed.length ? { changed: i.trace.changed } : {}),
        ...(i?.direct ? { direct: i.direct.outcome } : {}),
      })),
  };
}

// An observation never receives authority to edit. It is scoped to this
// server. Only a new, narrower first-delivery review can enter the journal.
export class Reproductions {
  private trials = new Map<string, Trial>();
  private active: Trial | undefined;
  constructor(
    private readonly scope: string,
    private readonly profile: Profile,
    private readonly authorize: () => void,
    private readonly editing: () => boolean,
  ) {}
  get running() {
    return !!this.active;
  }
  async close() {
    for (const t of this.trials.values()) t.controller.abort();
    this.trials.clear();
    await this.active?.pending?.catch(() => {});
  }
  private verify(t: Trial) {
    this.authorize();
    ensure(!t.controller.signal.aborted, 'STOPPED', '本次复现已停止，不能继续授权。', 409);
    const { plan, identities } = t.review.binding.preview;
    ensure(plan.expiresAt > Date.now(), 'EXPIRY', '复现已过期，请重新核对。', 409);
    ensure(
      identities && projectRoots(plan).every((root, i) => identities[i] === rootIdentity(root)),
      'STALE',
      stale,
      409,
    );
  }
  private find(raw: unknown) {
    const p = Permit.parse(raw);
    this.authorize();
    const trial = this.trials.get(p.request);
    ensure(
      trial && trial.approval === p.approval,
      'REVIEW_REQUIRED',
      '请核对原复现请求。重启或记录失效后无法查回，请先核实实际影响。',
      409,
    );
    return trial;
  }
  private async preview(api: Workspace, raw: unknown) {
    this.authorize();
    api.assertLocalScope(this.scope);
    ensure(
      this.profile.plan.links?.length,
      'PROFILE',
      '请先选择含关联工程的完整本机检查方案。',
      409,
    );
    const review = await firstPlan(api, this.scope, this.profile, raw, true);
    const { plan, tree, actor, identities } = review.binding.preview;
    const fence = observationFence(api, this.scope, projectRoots(plan));
    const { root, links, writable, build, probes, browser, expiresAt } = plan;
    ensure(links && identities, 'ROOT', '请选择全部工程。');
    const content = await captureBuild(root, build, links);
    const candidate = candidateId(content);
    ensure(tree === snapshot(await inventory(root, links)), 'STALE', stale, 409);
    const request = newId();
    const dossier = {
      request,
      goal: review.opening.goal.detail,
      ...(review.opening.goal.decision ? { rule: review.opening.goal.decision } : {}),
      actor,
      root,
      links,
      writable,
      build,
      probes,
      ...(browser ? { browser } : {}),
      separateBuild: !!plan.buildCommand,
      tree,
      candidate,
      expiresAt,
      checks: this.profile.checks,
      combinations: this.profile.combinations,
      binding: review.binding.approval,
    };
    const approval = digest(dossier);
    const trial: Trial = {
      review,
      candidate,
      request,
      approval,
      fence,
      controller: new AbortController(),
    };
    this.verify(trial);
    for (const [id, entry] of this.trials) {
      if (entry !== this.active && entry.review.binding.preview.plan.expiresAt <= Date.now())
        this.trials.delete(id);
    }
    if (this.trials.size >= 16) {
      const oldest = [...this.trials.values()].find((e) => e !== this.active)!;
      oldest.controller.abort();
      this.trials.delete(oldest.request);
    }
    this.trials.set(request, trial);
    return structuredClone({ dossier, approval });
  }
  private async recheck(api: Workspace, t: Trial) {
    this.verify(t);
    const {
      opening,
      binding: { request, openRequest, preview, approval },
    } = t.review;
    const fresh = await previewDelivery(api, this.scope, preview.plan, {
      request,
      openRequest,
      opening,
    });
    ensure(fresh.digest === approval, 'STALE', stale, 409);
    observationFence(api, this.scope, projectRoots(preview.plan), t.fence);
    this.verify(t);
  }
  private async observe(api: Workspace, t: Trial) {
    const {
      opening,
      binding: {
        preview: { plan, tree, pinned },
      },
    } = t.review;
    const signal = AbortSignal.any([t.controller.signal, AbortSignal.timeout(300000)]);
    const authorize = () => {
      this.verify(t);
      ensure(!signal.aborted, 'STOPPED', '本次复现已停止，请核对已有影响。', 409);
      return true;
    };
    const checkFiles = async () => {
      ensure(snapshot(await inventory(plan.root, plan.links)) === tree, 'STALE', stale, 409);
      observationFence(api, this.scope, projectRoots(plan), t.fence);
      authorize();
    };
    await this.recheck(api, t);
    const content = await captureBuild(plan.root, plan.build, plan.links);
    ensure(candidateId(content) === t.candidate, 'STALE', stale, 409);
    const db = observationDatabase();
    try {
      await initPersonal(db, api.project);
      const scratch = new Workspace(db, api.project, { mode: 'personal' });
      const trial = await scratch.apply({ ...opening, content });
      ensure(trial.candidate === t.candidate, 'STALE', stale, 409);
      const initiators = new Map<string, string>();
      for (const spec of plan.probes) {
        const probe = {
          ...spec,
          work: plan.work,
          candidate: t.candidate,
          rev: trial.rev,
          window: trial.window,
        };
        const checked = await previewProbe(scratch, probe, plan.browser);
        if (checked.browser)
          ensure(
            pinned.browser &&
              checked.browser.path === pinned.browser.executable &&
              checked.browser.sha256 === pinned.browser.binary.sha256,
            'STALE',
            stale,
            409,
          );
        await checkFiles();
        const result = await runProbe(scratch, probe, checked.digest, newId(), plan.browser, {
          signal,
          authorized: authorize,
          stopOnUnknown: true,
          onInitiator: (check, id) => initiators.set(spec.combination + '/' + check, id),
        });
        // Do not retry or continue dispatching checks when component identity
        // has disappeared. The uncovered tests remain unknown.
        if (
          result.result.cells.some((c) => c.inspection?.focus === 'components') ||
          result.items.some((i) => i.outcome === 'unknown')
        )
          break;
      }
      const result = await scratch.result(plan.work);
      await this.recheck(api, t);
      authorize();
      return findings(t, result, initiators);
    } finally {
      await db.close();
    }
  }
  async plan(api: Workspace, raw: unknown) {
    const { edits, digest: hash, ...p } = Selection.parse(raw);
    const t = this.find(p);
    this.verify(t);
    ensure(t.pending, 'NOT_STARTED', '还没有复现记录，请核对原请求。', 409);
    const outcome = await t.pending;
    ensure(outcome.digest === hash, 'STALE', '请核对本次复现结果。', 409);
    const { recommendation: r } = outcome.report;
    const unique = new Set(edits);
    ensure(
      r.status === 'suggested' &&
        unique.size === edits.length &&
        edits.every((name) => r.edits.includes(name)),
      'SCOPE',
      '本次只能在已建议的文件范围内选择。',
      409,
    );
    ensure(!this.editing() && !this.active, 'ACTIVE', '另一项操作正在进行。', 409);
    await this.recheck(api, t);
    const {
      opening,
      binding: { preview: old },
    } = t.review;
    const writable = old.plan.writable.filter((f) => unique.has(f) || r.outputs.includes(f));
    const { writeLinks, ...host } = old.plan.host;
    const selected = writeLinks?.filter((id) =>
      edits.some((path) => path.startsWith('@' + id + '/')),
    );
    const plan: Plan = {
      ...old.plan,
      writable,
      host: selected?.length ? { ...host, writeLinks: selected } : host,
    };
    const request = newId(),
      openRequest = opening.requestId;
    const reproduction = summarize(outcome);
    const preview = await previewDelivery(api, this.scope, plan, {
      request,
      openRequest,
      opening,
      reproduction,
    });
    ensure(
      preview.tree === old.tree &&
        digest(preview.actor) === digest(old.actor) &&
        digest(preview.pinned) === digest(old.pinned) &&
        digest(preview.identities) === digest(old.identities),
      'STALE',
      stale,
      409,
    );
    this.verify(t);
    observationFence(api, this.scope, projectRoots(plan), t.fence);
    ensure(!t.consumed, 'REVIEW_REQUIRED', '已有修改请求，请核对原操作。', 409);
    // Returning from the authorization dialog may narrow the selection again.
    // Keep only the latest permit live, even across concurrent browser tabs.
    t.proposal = request;
    return {
      binding: { request, openRequest, approval: preview.digest, preview },
      opening,
      reproduction,
      fence: t.fence,
    };
  }
  claim(reproduction: ReproductionSummary, request: string) {
    const t = this.trials.get(reproduction.request);
    ensure(
      t && !t.consumed && t.proposal === request,
      'REVIEW_REQUIRED',
      '修改范围已重新核对或原请求已失效，请使用最新计划。',
      409,
    );
    this.verify(t);
    t.consumed = true;
  }
  async post(api: Workspace, operation: string, raw: unknown) {
    if (operation === 'reproduce-preview') return this.preview(api, raw);
    const payload =
      operation === 'reproduce'
        ? Permit.extend({ acceptRule: z.literal(true).optional() }).parse(raw)
        : undefined;
    const t = this.find(payload ? { request: payload.request, approval: payload.approval } : raw);
    if (payload)
      ensure(
        !!t.review.opening.goal.decision === !!payload.acceptRule,
        'RULE_PENDING',
        '请明确核对两条操作的适用范围。',
        409,
      );
    if (operation === 'reproduce-stop') {
      ensure(!t.consumed, 'REVIEW_REQUIRED', '修改计划已生成，请核对该计划。', 409);
      t.controller.abort();
      return { request: t.request, stopping: true };
    }
    this.verify(t);
    if (operation === 'reproduce-result') {
      ensure(t.pending, 'NOT_STARTED', '尚未收到这次复现的启动请求，不会自动重新发送。', 409);
    } else {
      ensure(operation === 'reproduce', 'NOT_FOUND', 'Unknown observation operation', 404);
      if (!t.pending) {
        ensure(
          !this.active && !this.editing(),
          'ACTIVE',
          '已有本机操作正在进行，请核对后再试。',
          409,
        );
        this.active = t;
        t.pending = this.observe(api, t).finally(() => {
          if (this.active === t) this.active = undefined;
        });
      }
    }
    return structuredClone(await t.pending);
  }
}
