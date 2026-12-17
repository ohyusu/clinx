import { z } from 'zod';
import { projectRoots } from '../linked.js';
import { investigation, type Choice } from '../context/decision.js';
import { ensure, newId } from '../identity.js';
import { assess } from '../inspect.js';
import { Goal, type Command } from '../schema.js';
import { draftGoal } from '../status.js';
import type { Workspace } from '../task.js';
import { previewDelivery, type Plan } from './plan.js';
import { forTask, type Profile } from './profile.js';

export type Opening = Extract<Command, { type: 'open' }>;
const Input = z.strictObject({ goal: z.string().trim().min(1).max(4000) });

// A wizard-recorded pair can supply the missing filter rule, but only
// after the operator sees both concrete behaviors and approves that scope.
function filterRule(profile: Profile): Choice | undefined {
  const p = profile.plan.probes[0];
  if (!p || !profile.plan.links || profile.plan.probes.length !== 1 || p.tests.length !== 4) return;
  const [direct, filtered, guard, control] = p.tests;
  if (
    direct?.kind !== 'http' ||
    guard?.kind !== 'http' ||
    filtered?.kind !== 'browser' ||
    control?.kind !== 'browser' ||
    filtered.check !== 'filtered-page' ||
    control.check !== 'control-page' ||
    direct.path !== filtered.expectedRequest ||
    guard.path !== control.expectedRequest ||
    direct.path === guard.path ||
    !filtered.responseAssertions?.length ||
    !control.responseAssertions?.length
  )
    return;
  const [select, press, ...extra] = filtered.steps.filter((s) => s.action !== 'wait');
  const buttons = control.steps.filter((s) => s.action !== 'wait');
  const button = buttons[0];
  if (
    extra.length ||
    buttons.length !== 1 ||
    select?.action !== 'select' ||
    !select.reviewed ||
    press?.action !== 'click' ||
    !press.reviewed ||
    button?.action !== 'click' ||
    button.reviewed?.identity !== press.reviewed.identity ||
    press.selector !== button.selector
  )
    return;
  if (!!filtered.outcome !== !!control.outcome) return;
  const follow = (test: typeof filtered) =>
    test.outcome ? '，核对列表后再点「' + test.outcome.button.label + '」' : '';
  const phrase = `点击「${press.reviewed.label}」`;
  const custom = {
    when: `「${select.reviewed.label}」选择「${select.value}」后直接${phrase}` + follow(filtered),
    expect:
      '保留所选条件，并按已核对的筛选请求、顺序和页面结果检查。' +
      (filtered.outcome ? '核对点开的对象和预期内容。' : ''),
    protectWhen: `重新打开，不改变默认条件，${phrase}` + follow(control),
    protectExpect:
      '按已核对的默认请求和结果检查，不能沿用上次选择。' +
      (control.outcome ? '核对默认列表上点开的对象。' : ''),
  };
  if (
    Object.values(custom).some(
      (value) => value.length > 600 || /[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b\ufeff]/u.test(value),
    )
  )
    return;
  return { topic: 'filters', option: 'custom', path: 'page', custom };
}

// One review of the entire goal and delivery. Only the operator's profile
// supplies programs, project checks, paths, consumers and execution limits.
export async function firstPlan(
  api: Workspace,
  scope: string,
  configured: Profile,
  raw: unknown,
  offerFlowRule = false,
) {
  const { goal } = Input.parse(raw);
  const a = await assess({ goal, roots: projectRoots(configured.plan) });
  const rule =
    offerFlowRule &&
    a.trial?.topic === 'filters' &&
    a.intent.questions.length === 1 &&
    a.intent.questions[0] === a.trial.question
      ? filterRule(configured)
      : undefined;
  const suggested = draftGoal(a, await api.me(), true, rule);
  ensure(
    !investigation(suggested) && ['change', 'preview', 'improvement'].includes(suggested.finish),
    'FINISH',
    '当前需求不适合直接委托本机修改。请先查看建议并核对目标范围。',
    409,
  );
  ensure(
    !suggested.pendingRule && (!!rule || (!a.trial && !a.intent.questions.length)),
    'RULE_PENDING',
    '请先查看建议并核对会影响结果的规则和问题。',
    409,
  );
  const profile = forTask(configured, goal);
  // A configured assertion can check a different property from the request.
  // Keep every proposed human check and protection until the user edits it.
  const combined = Goal.safeParse({
    ...suggested,
    checks: [...suggested.checks, ...profile.checks],
    combinations: [...suggested.combinations, ...profile.combinations],
  });
  ensure(
    combined.success,
    'PROFILE_MISMATCH',
    '项目检查与目标中的名称或范围冲突，或数量超限。请在建议中逐项核对。',
    409,
  );
  const work = newId(),
    request = newId(),
    openRequest = newId();
  const opening: Opening = {
    type: 'open',
    work,
    expected: 0,
    requestId: openRequest,
    goal: combined.data,
  };
  const plan: Plan = { ...profile.plan, work, expiresAt: Date.now() + profile.ttlSeconds * 1000 };
  const preview = await previewDelivery(api, scope, plan, { request, openRequest, opening });
  ensure(
    preview.prompt.context.snapshot === a.snapshot,
    'STALE',
    '工程在读取期间发生变化，请重新核对。',
    409,
  );
  return { opening, binding: { request, approval: preview.digest, openRequest, preview } };
}
