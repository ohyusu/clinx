import { z } from 'zod';
import { decodeArtifact } from '../artifacts.js';
import { bytesHash, digest, ensure, Fault, newId } from '../identity.js';
import {
  ArtifactInfo,
  Candidate,
  Command,
  Feedback,
  Hash,
  Id,
  Principal,
  Observation,
  Receipt,
  SceneSize,
  Text,
  Work,
  sceneStep,
  type SceneControl,
} from '../schema.js';
import type { TeamClient } from '../remote.js';
import type { Workspace } from '../task.js';
import { candidateId } from '../verify.js';
import { openScene } from './engine.js';

export type ReviewAPI = TeamClient | Workspace;
const base = {
  work: Id,
  event: z.int().positive(),
  browser: z.string().min(1),
  candidate: Hash.optional(),
};
const config = z.union([
  z.strictObject({
    ...base,
    check: Id,
    combination: Id,
    width: SceneSize.shape.width.default(390),
    height: SceneSize.shape.height.default(844),
  }),
  z.strictObject({ ...base, issue: Id }),
]);
export type ReviewOptions = z.input<typeof config>;
const positive = z.int().positive();
const reportView = Feedback.extend({
  retest: z.object({
    state: z.string(),
    event: positive.optional(),
    candidate: Hash.nullable(),
    finding: Hash.optional(),
  }),
});
const snapshot = z.object({
  work: Work,
  content: Candidate.nullable(),
  artifacts: z.array(ArtifactInfo).default([]),
  issues: z.array(reportView),
  evidence: Hash,
  mayReview: z.boolean(),
  complete: z.boolean(),
});
const version = z.int().nonnegative();
const line = Text.max(600);
const Input = z.discriminatedUnion('type', [
  z.strictObject({ version, type: z.enum(['start', 'restore', 'refresh', 'reset']) }),
  z.strictObject({ version, type: z.literal('click'), index: z.int().min(0).max(59) }),
  z.strictObject({
    version,
    type: z.literal('point'),
    x: z.number().min(0).lt(1440),
    y: z.number().min(0).lt(1200),
  }),
  z.strictObject({ version, type: z.literal('report'), before: line, after: line }),
  z.strictObject({
    version,
    type: z.literal('record'),
    operator: Observation.shape.operator,
    actual: Text,
    outcome: z.enum(['pass', 'fail', 'unknown']),
  }),
  z.strictObject({ version, type: z.literal('close'), reason: Text }),
]);
type Action = z.infer<typeof Input>;
type ReviewEntry =
  | Omit<Extract<Action, { type: 'report' }>, 'version'>
  | Omit<Extract<Action, { type: 'record' }>, 'version'>
  | Omit<Extract<Action, { type: 'close' }>, 'version'>;
type Engine = Awaited<ReturnType<typeof openScene>>;
type View = Awaited<ReturnType<Engine['snapshot']>>;
const stale = '交付、权限或工作进度已变化。请回到工作页重新选择当前文件。';
function current(value: unknown): asserts value {
  ensure(value, 'REVISIT_STALE', stale, 410);
}
function allowed(value: unknown): asserts value {
  ensure(value, 'REVISIT_ACTION', '当前不能执行这一步。请更新画面并核对原操作。', 409);
}

export async function reviewSession(api: ReviewAPI, raw: ReviewOptions) {
  const options = config.parse(raw);
  const { work, event, browser } = options;
  const Member = Principal.extend({ artifacts: z.boolean().optional() });
  const principal = Member.parse(await api.me());
  ensure(principal.artifacts !== false, 'REVISIT_FORMAT', '请使用已启用文件分享的团队服务。');
  const read = async () => snapshot.parse(await api.result(work));
  const initial = await read();
  const w = initial.work;
  const info = initial.artifacts.find((a) => a.seq === event);
  current(
    (!options.candidate || options.candidate === w.candidate) &&
      w.project === principal.project &&
      w.work === work &&
      !w.archived &&
      !w.pending &&
      w.candidate &&
      initial.content &&
      candidateId(initial.content) === w.candidate &&
      info &&
      info.status === 'available' &&
      info.expiresAt > Date.now() &&
      info.project === w.project &&
      info.work === work &&
      info.candidate === w.candidate &&
      info.rev === w.rev &&
      info.publisher === w.author &&
      (!info.recipient || [info.recipient, info.publisher].includes(principal.actor)) &&
      initial.content.components.some(
        (c) => c.id === info.component && c.artifact === info.artifact,
      ),
  );
  ensure(info.format === 'html', 'REVISIT_FORMAT', '请选择已批准在本机试用的独立 HTML 文件。');
  const issue = 'issue' in options ? initial.issues.find((i) => i.id === options.issue) : undefined;
  const scene = issue?.reproduction?.scene;
  if ('issue' in options)
    ensure(
      issue && !issue.resolved && scene && scene.component === info.component,
      'REVISIT_ISSUE',
      '请选择同一组件上仍未解决并带有操作记录的反馈。',
    );
  const cell =
    'issue' in options
      ? { check: issue!.check, combination: issue!.combination }
      : { check: options.check, combination: options.combination };
  const size = SceneSize.parse(
    'issue' in options
      ? { width: scene!.width, height: scene!.height }
      : { width: options.width, height: options.height },
  );
  const criterion = w.goal.checks.find((c) => c.id === cell.check);
  const group = w.goal.combinations.find(
    (g) => g.id === cell.combination && g.checks.includes(cell.check),
  );
  ensure(criterion && group, 'REVISIT_ISSUE', '找不到这项检查和使用组合。');
  const original = scene?.actions;
  const fixed = {
    work,
    event,
    title: w.goal.title,
    candidate: w.candidate,
    component: info.component,
    artifact: info.artifact,
    when: criterion.when,
    expect: criterion.expect,
    environment: group.environment,
    data: group.data,
    consumer: group.consumer,
    ...size,
    issue: issue
      ? {
          id: issue.id,
          description: issue.description,
          candidate: issue.candidate,
          before: issue.reproduction!.before,
          after: issue.reproduction!.after,
          steps: issue.reproduction!.steps,
        }
      : null,
  };
  const mayObserve =
    initial.content.components.length === 1 &&
    (criterion.subject === 'web' || criterion.subject === 'experience') &&
    criterion.method === 'review' &&
    principal.roles.includes('reviewer') &&
    (!w.goal.independent || ![w.author, w.goal.executor].includes(principal.actor));
  const mayReport = principal.roles.some((r) =>
    ['reviewer', 'verifier', 'contributor'].includes(r),
  );
  let seq = w.seq,
    serial = 0,
    stopped = false;
  let engine: Engine | undefined,
    view: View | null = null,
    steps: SceneControl[] = [];
  let recorded: { event: number; reference: string; outcome: string } | undefined;
  let done: string | null = null,
    message = '';
  let uncertain: string | undefined;
  let lastReceipt: Receipt | undefined;
  let terminal: Fault | undefined;
  // Only this session's acknowledged actions, never a draft, file or screenshot.
  const receipts: (ReviewEntry & { event: number })[] = [];
  let reviewedSteps: string[] = [];
  const expiry = Math.min(
    Date.now() + 30 * 60_000,
    info.expiresAt,
    principal.accessLimit?.expiresAt ?? Infinity,
    principal.projectExpiresAt ?? Infinity,
  );
  async function dispose() {
    const previous = engine;
    engine = undefined;
    view = null;
    steps = [];
    await previous?.close().catch(() => {});
  }
  async function close() {
    stopped = true;
    await dispose();
  }
  function alive() {
    current(!stopped && Date.now() < expiry);
  }
  async function check() {
    alive();
    const r = await read();
    const now = r.work;
    const member = Member.parse(await api.me());
    alive();
    current(
      digest(member) === digest(principal) &&
        now.project === w.project &&
        now.work === w.work &&
        now.seq === seq &&
        now.rev === w.rev &&
        now.candidate === w.candidate &&
        now.window === w.window &&
        !now.archived &&
        !now.pending &&
        digest(now.goal) === digest(w.goal) &&
        now.assigned === w.assigned &&
        now.assignment === w.assignment &&
        r.content &&
        candidateId(r.content) === w.candidate &&
        r.artifacts.some((a) => digest(a) === digest(info)),
    );
    return r;
  }
  const follows = () =>
    !!original && steps.every((s, i) => i < original.length && digest(s) === digest(original[i]));
  function permissions(r: typeof initial) {
    const fresh = !!view && !recorded && !done && !uncertain && steps.length > 0;
    const rightSteps = !issue || (follows() && steps.length === original!.length);
    const q = issue ? r.issues.find((i) => i.id === issue.id) : null;
    const test = q?.retest;
    const canClose = !!(
      view &&
      !done &&
      !uncertain &&
      rightSteps &&
      q &&
      !q.resolved &&
      (q.reporter === principal.actor || r.mayReview) &&
      recorded?.outcome === 'pass' &&
      test?.state === 'ready' &&
      test.event === recorded.event &&
      test.candidate === w.candidate &&
      test.finding &&
      r.complete
    );
    return {
      canReport: fresh && mayReport,
      canRecord: fresh && mayObserve && rightSteps,
      canRestore: !!scene && !recorded && !done && !uncertain,
      canClose,
    };
  }
  function output(r: typeof initial) {
    alive();
    const flags = permissions(r);
    const next = !done && follows() ? original?.[steps.length] : undefined;
    const observation = receipts.find((entry) => entry.type === 'record');
    return {
      ...fixed,
      ...flags,
      receipts: receipts.map((entry) => ({ ...entry })),
      observation:
        flags.canClose && observation
          ? {
              actual: observation.actual,
              event: observation.event,
              ...(observation.operator ? { operator: observation.operator } : {}),
            }
          : null,
      canInteract: !!view && !recorded && !done && !uncertain,
      expiresAt: expiry,
      version: serial,
      view,
      steps: done ? [...reviewedSteps] : steps.map(sceneStep),
      next: next ? sceneStep(next) : null,
      nextIndex:
        next && view ? view.controls.findIndex((action) => digest(action) === digest(next)) : -1,
      message: done
        ? ''
        : message ||
          (!mayObserve
            ? '这里只能对单个 HTML 组件的网页与体验类检查登记审阅观察。其他检查、多组件或独立性不足需要另行核对。'
            : ''),
      done,
    };
  }
  async function load(restore: boolean) {
    await dispose();
    const file = await api.artifact(work, event);
    current(digest(file.info) === digest(info));
    const bytes = decodeArtifact(file);
    await check();
    engine = await openScene(bytes, browser, size);
    alive();
    if (restore) {
      for (const action of original!.slice(0, -1)) {
        await check();
        await engine.click(action);
        steps.push(action);
      }
    }
    view = await engine.snapshot();
    message = restore
      ? '已按控件名称和原状态恢复前面的操作。请检查数据与画面，再亲自完成最后一步。'
      : '';
  }
  function description() {
    if (!original) return '';
    if (!follows()) return '操作与原记录不同。可以重新恢复，或将这次差异单独反馈。';
    return original.length === steps.length ? '已按原顺序操作。请独立判断画面和实际结果。' : '';
  }
  async function checkPicture() {
    allowed(engine && view);
    let latest: View;
    try {
      latest = await engine.snapshot();
    } catch (e) {
      await dispose();
      throw e;
    }
    if (latest.image !== view.image || digest(latest.controls) !== digest(view.controls)) {
      view = latest;
      message = '页面已发生变化，本次操作未执行。请重新核对当前画面。';
      throw new Fault('SCENE_CHANGED', message, 409);
    }
  }
  async function interact(input: Action) {
    if (input.type === 'start' || input.type === 'restore' || input.type === 'reset') {
      allowed(
        !recorded && (input.type === 'restore' ? !!scene : input.type === 'reset' ? !!view : !view),
      );
      await load(input.type === 'restore');
      return;
    }
    allowed(engine && view && !recorded);
    if (input.type === 'click' || input.type === 'point') {
      allowed(steps.length < 8);
      await checkPicture();
      // A tap only selects a previously offered semantic action. Coordinates
      // never reach the target as an instruction, a report or a restore.
      const action =
        input.type === 'point'
          ? await engine.point(input.x, input.y, view.controls)
          : view.controls[input.index];
      allowed(action && view.controls.some((control) => digest(control) === digest(action)));
      await engine.click(action);
      steps.push(action);
    }
    view = await engine.snapshot();
    message = description() + (steps.length === 8 ? '已达八步。请提交本轮观察或从头开始。' : '');
  }

  // Any outcome with a lost reply consumes this local attempt. Ask about the
  // original request, never reconstruct it under a fresh identity.
  async function commit(command: Command) {
    const id = command.requestId;
    uncertain = id;
    const unconfirmed = () =>
      new Fault(
        'UNCONFIRMED',
        '未核实本次提交。请在原项目用 clinx receipt ' +
          id +
          ' --project ' +
          w.project +
          ' 查询原操作，不要重交。',
        409,
      );
    let receipt: Receipt;
    try {
      const reply =
        command.type === 'record' && 'observe' in api
          ? await api.observe(command, 'manual')
          : await api.apply(command, command.type === 'record');
      receipt = Receipt.parse(reply);
    } catch (e) {
      if (
        e instanceof Fault &&
        e.status < 500 &&
        e.code !== 'PROTOCOL' &&
        e.code !== 'UNCONFIRMED'
      ) {
        uncertain = undefined;
        throw e;
      }
      try {
        receipt = Receipt.parse(await api.receipt(id));
      } catch {
        throw unconfirmed();
      }
    }
    if (
      receipt.requestId !== id ||
      receipt.actor !== principal.actor ||
      receipt.epoch !== principal.epoch ||
      receipt.work !== work ||
      receipt.seq !== seq + 1 ||
      receipt.rev !== w.rev ||
      receipt.candidate !== w.candidate ||
      receipt.window !== w.window ||
      receipt.type !== command.type ||
      (command.type === 'close' && digest(receipt.retest) !== digest(command.confirmed))
    )
      throw unconfirmed();
    seq = receipt.seq;
    lastReceipt = receipt;
    uncertain = undefined;
    return receipt;
  }
  async function submit(
    a: Extract<Action, { type: 'report' | 'record' | 'close' }>,
    r: typeof initial,
  ) {
    const allow = permissions(r);
    const target = {
      work,
      expected: seq,
      requestId: newId(),
      rev: w.rev,
      window: w.window,
      candidate: w.candidate,
    };
    allowed(view);
    if (a.type !== 'close') {
      await checkPicture();
      await check();
    }
    if (a.type === 'report') {
      allowed(allow.canReport);
      const reproduction = {
        before: a.before,
        after: a.after,
        steps: steps.map(sceneStep),
        scene: {
          event,
          component: info!.component,
          artifact: info!.artifact,
          ...size,
          actions: steps,
        },
      };
      const receipt = await commit(
        Command.parse({
          ...target,
          type: 'feedback',
          issue: { ...cell, description: a.after, reproduction },
        }),
      );
      done = '已发送反馈，工作记录 #' + receipt.seq + '。没有上传截图，也没有接受交付。';
    } else if (a.type === 'record') {
      allowed(allow.canRecord);
      const reference = digest({
        project: w.project,
        actor: principal.actor,
        ...target,
        ...cell,
        event,
        ...size,
        steps,
        image: bytesHash(Buffer.from(view.image, 'base64')),
        outcome: a.outcome,
        ...(a.operator ? { operator: a.operator } : {}),
        actual: a.actual,
      });
      const item = {
        ...cell,
        actual: a.actual,
        ...(a.operator ? { operator: a.operator } : {}),
        outcome: a.outcome,
        reference,
        observedAt: Date.now(),
        route: 'Standalone HTML · ' + size.width + ' × ' + size.height + ' · event ' + event,
        loaded: [{ id: info!.component, artifact: info!.artifact }],
      };
      const receipt = await commit(Command.parse({ ...target, type: 'record', items: [item] }));
      recorded = { event: receipt.seq, reference, outcome: a.outcome };
      message = '已登记审阅观察 #' + receipt.seq + '。这不代表整项验收。';
    } else {
      allowed(allow.canClose && issue);
      const test = r.issues.find((q) => q.id === issue.id)!.retest;
      const receipt = await commit(
        Command.parse({
          ...target,
          type: 'close',
          issueId: issue.id,
          evidence: r.evidence,
          confirmed: { event: test.event, finding: test.finding },
          reason: a.reason,
        }),
      );
      done = '已关闭原反馈，工作记录 #' + receipt.seq + '。其余检查和最终验收仍需另行核对。';
    }
  }
  async function run(raw?: unknown) {
    if (uncertain)
      throw new Fault(
        'UNCONFIRMED',
        '请在原项目查询 clinx receipt ' +
          uncertain +
          ' --project ' +
          w.project +
          '，不要重复提交。',
        409,
      );
    const r = await check();
    if (raw === undefined) return output(r);
    const input = Input.parse(raw);
    allowed(!done && input.version === serial);
    serial++;
    if (input.type === 'report' || input.type === 'record' || input.type === 'close') {
      await submit(input, r);
      let now: typeof initial;
      try {
        now = await check();
      } catch {
        const receipt = lastReceipt!;
        terminal = new Fault(
          'REVISIT_COMMITTED',
          '本次提交已确认，工作记录 #' +
            receipt.seq +
            '。未能继续读取当前状态。请用 clinx receipt ' +
            receipt.requestId +
            ' --project ' +
            w.project +
            ' 核对原操作，不要重交。',
          410,
        );
        throw terminal;
      }
      // A receipt without a current authorized read must not reopen a stale session.
      const { version: _version, ...entry } = input;
      receipts.push({ ...entry, event: seq });
      reviewedSteps = steps.map(sceneStep);
      if (recorded && !done) {
        if (!permissions(now).canClose)
          done = message + (issue ? ' 这条反馈仍未关闭，请回到工作页查看检查结果与授权。' : '');
        else {
          message += ' 请核对原问题是否解决，再决定是否关闭反馈。';
          if (view) view = { image: view.image, controls: [] };
        }
      }
      if (done) await dispose();
      return output(now);
    }
    try {
      await interact(input);
      return output(await check());
    } catch (e) {
      if (e instanceof Fault && e.code === 'SCENE_POINT' && input.type === 'point') {
        serial--;
        throw e;
      }
      if (
        e instanceof Fault &&
        e.code === 'SCENE_CHANGED' &&
        (input.type === 'click' || input.type === 'point')
      )
        throw e;
      await dispose();
      message = '未完整恢复操作。请核对版本、数据和控件名称，不能把部分操作当作已复验。';
      throw e;
    }
  }
  let busy = false;
  return {
    expiry,
    close,
    async request(action?: unknown) {
      if (terminal) throw terminal;
      ensure(!busy, 'BUSY', '另一步仍在运行，请等它结束。', 409);
      busy = true;
      try {
        return await run(action);
      } catch (e) {
        if (
          e instanceof Fault &&
          (e.code === 'REVISIT_STALE' || [401, 403, 404, 410].includes(e.status))
        )
          await close();
        throw e;
      } finally {
        busy = false;
      }
    },
  };
}
