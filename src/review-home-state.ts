import type {
  HostWorkIndex,
  RequirementInquiryView,
  DeliveryDecisionResolution,
} from './schema.js';
import { continuationFocus } from './task-focus.js';

/** Navigation decisions, never authorization or a delivery verdict. These functions
 * are also embedded in the browser; keep them independent of module state. */
export interface HomeQueueItem {
  kind:
    | 'repair'
    | 'delivery'
    | 'inquiry'
    | 'input'
    | 'connected'
    | 'delegation'
    | 'changes'
    | 'feedback'
    | 'result'
    | 'investigation'
    | 'handoff'
    | 'continue'
    | 'plan'
    | 'selection'
    | 'targets'
    | 'observations';
  focus?: string;
  inquiry?: string;
  operation?: string;
  channel?: string;
  historical?: boolean;
  priority: 'blocking' | 'next' | 'later';
}

export interface HomeAction {
  kind: HomeQueueItem['kind'];
  focus?: string;
  inquiry?: string;
  operation?: string;
  channel?: string;
}

export interface HomeHandoff {
  note: { state: string; blockers: string[]; focus?: string };
}

/**
 * A bounded, explainable decision made from the records that are already
 * available to the workbench.  This is intentionally a navigation model: it
 * never claims that a task is accepted, complete, deployable, or safe to run.
 * `reason.code` is stable for clients while `reason.facts` makes the decision
 * inspectable by a person or a machine caller.
 */
export interface HomeDecision {
  state: 'needs-input' | 'working' | 'reconcile' | 'follow-up' | 'review' | 'handoff' | 'ready';
  stage: 'requirement' | 'ai' | 'review';
  focus: string;
  primary: HomeAction;
  next: HomeAction;
  queue: HomeQueueItem[];
  reason: {
    code:
      | 'repair-progress'
      | 'repair-review'
      | 'delivery-progress'
      | 'delivery-review'
      | 'inquiry-progress'
      | 'inquiry-review'
      | 'inquiry-decision'
      | 'inquiry-input'
      | 'inquiry-result'
      | 'live-request'
      | 'live-operation'
      | 'delegation-progress'
      | 'delegation-review'
      | 'delegation-decision'
      | 'changed-inputs'
      | 'open-feedback'
      | 'result-review'
      | 'investigation-review'
      | 'saved-blocker'
      | 'context-ready';
    facts: string[];
    incomplete: boolean;
  };
}

type HomeDecisionView = {
  changes: unknown[];
  feedback: { recordedActive: number; issues?: unknown; truncated?: boolean };
  receiptState?: string;
  decision?: string | null;
  applicability?: string | null;
  plan?: { claims?: number; conditions?: number };
  scenarios?: { targetGaps?: number };
  observations?: { failedAssertions?: number; issues?: unknown; truncated?: boolean };
  evidence?: { issues?: unknown; truncated?: boolean };
};

type HomeActivity = {
  deliveryDelegation?: {
    id: string;
    version?: number;
    driver?: 'native-goal';
    nativeGoalReady?: boolean;
    observationConnected?: boolean;
    requestDigest: string;
    inputDigest: string;
    state: string;
    ownerPresent: boolean;
    advancing: boolean;
    pendingRequests: number;
    operation?: string | null;
    operationReady?: boolean;
    nativeState?: string | null;
    progressDigest?: string | null;
    decisionRequest?: { operation: string; progressDigest: string; basisDigest: string };
    decisionResolution?: DeliveryDecisionResolution;
  } | null;
  deliveryDelegationIssue?: string | null;
  feedbackRepairs?: {
    records: RepairNavigationRecord[];
    issues?: unknown;
    truncated?: boolean;
    currentOwner?: {
      records: { id: string; requestDigest: string }[];
      truncated: boolean;
      observedAt: string;
    };
  };
  requirementInquiry?: RequirementInquiryView | null;
  requirementInquiryIssue?: string | null;
  issues?: unknown;
  truncated?: boolean;
  /** The task-level investigation identity. This is deliberately separate
   * from the bounded native operation index: a delegation can be working
   * while no native record is connected to this browser instance. */
  investigationDelegation?: {
    state: string;
    scope?: string;
    advancing?: boolean;
    delegation?: string | null;
    requestDigest?: string | null;
    origin?: { operation: string; reportDigest: string } | null;
    latestReport?: { operation: string; reportDigest: string } | null;
    currentOperation?: {
      id: string;
      readiness?: { request?: string };
      state?: string | null;
      turn?: string | null;
    } | null;
    lastOperation?: { id: string } | null;
    ownerPresent?: boolean;
    decisionWait?: { operation: string; reportDigest: string; questionIndices: number[] };
    issue?: string | null;
  };
  investigationSummary?: {
    state: string;
    sourceReview: string;
    operation?: string;
    choiceState?: string;
  };
  records: {
    id: string;
    kind: string;
    connected: boolean;
    pendingRequests: number;
    state: string;
    requestDigest?: string;
    inquiry?: HostWorkIndex['records'][number]['inquiry'];
    delegation?: HostWorkIndex['records'][number]['delegation'];
  }[];
};

/** These projections only describe a recorded repair and its associated check.
 * They do not close feedback or infer product acceptance. */
export interface RepairNavigationRecord {
  id: string;
  requestDigest: string;
  feedbackId: string;
  activeFeedback: boolean;
  createdAt: string;
  state: string;
  connected: boolean;
  cycle?: RepairNavigationCycle | null;
  verification?: {
    state: string;
    execution?: string | null;
    work?: { id: string; digest: string } | null;
    result?: {
      request?: { input?: { id?: string; work?: { id: string; digest: string } } };
      receiptAvailable?: boolean;
      receiptIssue?: string | null;
    } | null;
    delivery?: {
      receipt?: {
        state?: string;
        verdict?: {
          applicability?: string;
          decision?: string;
          runtimeEvidence?: {
            state?: string;
            inputApplicability?: string;
            observedDecision?: string;
          };
        } | null;
      };
    } | null;
  };
}

interface RepairNavigationCycle {
  state: string;
  round: number;
  maxRounds: number;
  expiresAt: string;
  elapsedMs: number;
  current: {
    round: number;
    operationId: string;
    operation: { request?: { input?: { id?: string } } } | null;
    work: { id: string; digest: string } | null;
    verification: NonNullable<RepairNavigationRecord['verification']>;
  };
  rounds: {
    round: number;
    operationId: string;
    work: { id: string; digest: string } | null;
    execution: string | null;
  }[];
  stop: { code: string; message: string } | null;
}

type RepairNavigation = {
  id: string | null;
  state: string;
  cycle?: RepairNavigationCycle | null;
  verification?: RepairNavigationRecord['verification'];
  navigationUnconfirmed?: boolean;
};

/** Select only a coherent current round; a bad cycle must never expose round one
 * as a fresh result. Server-side archive/hash checks remain authoritative. */
export function feedbackRepairCycle(value: RepairNavigation): RepairNavigationCycle | null {
  const cycle = value?.cycle;
  if (!cycle || value.navigationUnconfirmed || !value.id) return null;
  const id = (v: unknown) =>
    typeof v === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
  const work = (v: RepairNavigationCycle['current']['work']) =>
    v === null || (!!v && id(v.id) && /^[a-f0-9]{64}$/.test(v.digest));
  if (
    ![
      'preparing',
      'repairing',
      'verifying',
      'waiting-input',
      'finished',
      'stopping',
      'stopped',
      'unknown',
    ].includes(cycle.state) ||
    ![2, 3].includes(cycle.maxRounds) ||
    !Number.isSafeInteger(cycle.round) ||
    cycle.round < 1 ||
    cycle.round > cycle.maxRounds ||
    typeof cycle.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(cycle.expiresAt)) ||
    !Number.isSafeInteger(cycle.elapsedMs) ||
    cycle.elapsedMs < 0 ||
    !Array.isArray(cycle.rounds) ||
    cycle.rounds.length !== cycle.round ||
    !cycle.current ||
    cycle.current.round !== cycle.round ||
    !id(cycle.current.operationId) ||
    !work(cycle.current.work) ||
    (cycle.current.operation !== null &&
      cycle.current.operation?.request?.input?.id !== cycle.current.operationId) ||
    (cycle.current.work && cycle.current.work.id !== cycle.current.operationId) ||
    !cycle.current.verification ||
    ![
      'waiting',
      'preparing',
      'running',
      'cancelling',
      'finished',
      'not-started',
      'unknown',
    ].includes(cycle.current.verification.state)
  )
    return null;
  const operations = new Set<string>();
  for (const [index, round] of cycle.rounds.entries()) {
    if (
      !round ||
      round.round !== index + 1 ||
      !id(round.operationId) ||
      operations.has(round.operationId) ||
      !work(round.work) ||
      (round.work && round.work.id !== round.operationId) ||
      (round.execution !== null && !id(round.execution))
    )
      return null;
    operations.add(round.operationId);
  }
  const latest = cycle.rounds[cycle.round - 1]!,
    current = cycle.current,
    verification = current.verification;
  if (
    cycle.rounds[0]!.operationId !== value.id ||
    latest.operationId !== current.operationId ||
    latest.work?.id !== current.work?.id ||
    latest.work?.digest !== current.work?.digest ||
    (latest.execution ?? null) !== (verification.execution ?? null) ||
    (verification.work &&
      (verification.work.id !== current.work?.id ||
        verification.work.digest !== current.work?.digest)) ||
    (cycle.stop !== null &&
      (!cycle.stop ||
        ![
          'checks-supported',
          'checks-observed',
          'round-limit',
          'deadline',
          'cancelled',
          'scope-changed',
          'scope-unconfirmed',
          'feedback-changed',
          'verification-unconfirmed',
          'native-unconfirmed',
          'authority-unavailable',
          'archive-changed',
          'internal-error',
        ].includes(cycle.stop.code) ||
        typeof cycle.stop.message !== 'string')) ||
    (['finished', 'stopped'].includes(cycle.state) && !cycle.stop) ||
    (cycle.state === 'finished' &&
      !['checks-supported', 'checks-observed'].includes(cycle.stop?.code ?? '')) ||
    (cycle.state === 'stopped' &&
      ['checks-supported', 'checks-observed'].includes(cycle.stop?.code ?? ''))
  )
    return null;
  return cycle;
}

export function feedbackRepairStage(value: RepairNavigation): string {
  if (value.navigationUnconfirmed || !value.id) return 'repair-history-unconfirmed';
  if (value.cycle !== undefined && value.cycle !== null) {
    const cycle = feedbackRepairCycle(value);
    if (!cycle) return 'cycle-unknown';
    if (cycle.state !== 'finished')
      return ('cycle-' + cycle.state) as
        | 'cycle-preparing'
        | 'cycle-repairing'
        | 'cycle-verifying'
        | 'cycle-waiting-input'
        | 'cycle-stopping'
        | 'cycle-stopped'
        | 'cycle-unknown';
    const stage = feedbackRepairStage({
      id: cycle.current.operationId,
      state: 'completed',
      verification: cycle.current.verification,
    });
    return (
      cycle.stop?.code === 'checks-observed'
        ? stage === 'verification-observed'
        : stage === 'verification-review'
    )
      ? 'cycle-review'
      : 'cycle-unknown';
  }
  if (['saving', 'preparing', 'starting', 'submitted'].includes(value.state)) return 'repairing';
  if (value.state !== 'completed') return 'repair-unconfirmed';
  const verification = value.verification;
  if (!verification || verification.state === 'not-selected') return 'output';
  if (['waiting', 'preparing'].includes(verification.state)) return 'verification-preparing';
  if (verification.state === 'running') return 'verifying';
  if (verification.state === 'cancelling') return 'verification-cancelling';
  if (verification.state === 'not-started') return 'verification-not-started';
  if (verification.state !== 'finished') return 'verification-unknown';
  const selected = verification.work,
    input = verification.result?.request?.input;
  if (
    !selected ||
    selected.id !== value.id ||
    !/^[a-f0-9]{64}$/.test(selected.digest) ||
    !verification.execution ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      verification.execution,
    ) ||
    input?.id !== verification.execution ||
    input.work?.id !== selected.id ||
    input.work.digest !== selected.digest
  )
    return 'verification-unknown';
  if (
    !verification.result?.receiptAvailable ||
    verification.result.receiptIssue ||
    verification.delivery?.receipt?.state !== 'evaluated'
  )
    return 'verification-unreadable';
  const verdict = verification.delivery.receipt.verdict;
  if (verdict?.applicability === 'stale') return 'verification-stale';
  if (
    verdict?.applicability === 'unknown' &&
    verdict.runtimeEvidence?.state === 'historical' &&
    verdict.runtimeEvidence.inputApplicability === 'current' &&
    verdict.runtimeEvidence.observedDecision === 'supported'
  )
    return 'verification-observed';
  if (verdict?.applicability !== 'current') return 'verification-unknown';
  if (verdict.decision === 'failed') return 'verification-failed';
  return verdict.decision === 'supported' ? 'verification-review' : 'verification-unresolved';
}

export function feedbackRepairCopy(value: RepairNavigation, locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  const stage = feedbackRepairStage(value);
  const copies: Record<string, [string, string, string]> = {
    'cycle-preparing': [
      t('Preparing automatic repair', '正在准备自动修复'),
      t(
        'The system is checking the next round within your agreed budget.',
        '系统正在约定预算内核对下一轮处理条件。',
      ),
      'running',
    ],
    'cycle-repairing': [
      t('Repairing the reported problem', '正在自动修复问题'),
      t(
        'The current round is working on this problem. Its result will be checked automatically.',
        '本轮正在处理这条问题，结束后会自动检查修复结果。',
      ),
      'running',
    ],
    'cycle-verifying': [
      t('Checking this repair round', '正在检查本轮修复'),
      t(
        'If the checks find a repairable problem, another round can run within the agreed budget.',
        '检查发现可继续修复的问题时，将在约定预算内继续处理。',
      ),
      'running',
    ],
    'cycle-waiting-input': [
      t('Your input is needed', '需要你介入一次'),
      t(
        'Open progress to answer the current question or review its permission request.',
        '打开进展即可回答当前问题或核对权限请求。',
      ),
      'attention',
    ],
    'cycle-stopping': [
      t('Stopping automatic repair', '正在停止自动处理'),
      t(
        'The stop request is being handled. Wait for the actual work and process state.',
        '正在处理停止请求，请等待工作与检查进程的实际状态。',
      ),
      'running',
    ],
    'cycle-stopped': [
      t('Automatic repair stopped', '自动处理已停止'),
      t(
        'The recorded output is retained. Review the stop reason and current result.',
        '已保留处理产出，请核对停止原因与当前结果。',
      ),
      'attention',
    ],
    'cycle-unknown': [
      t('Automatic repair needs checking', '自动处理进展待核对'),
      t(
        'Current-round progress is not confirmed. Read the original record; no work will be resent.',
        '当前轮次进展尚未确认，请重新读取原记录，不会重发工作。',
      ),
      'attention',
    ],
    'cycle-review': [
      t('Result ready for your review', '修复结果待你审阅'),
      t(
        value.cycle?.stop?.code === 'checks-observed'
          ? 'The completed run observed passing checks. Recheck the current target; feedback and acceptance remain open.'
          : 'The selected checks support this claim. Try the result against your problem; feedback remains open until your review.',
        value.cycle?.stop?.code === 'checks-observed'
          ? '本次运行观察到检查通过，当前运行环境仍需核对；问题和业务验收均保持待审阅。'
          : '所选检查支持本项要求，请结合原问题体验结果；问题仍保留，等待你审阅。',
      ),
      'review',
    ],
    'repair-history-unconfirmed': [
      t('Repair progress needs checking', '修复进展待核对'),
      t(
        'The repair history is incomplete. Open the original record to confirm progress; an older result is not a current delivery result.',
        '修复记录未完整读到。请核对原记录的进展，不能将已读到的旧结果当作当前交付结果。',
      ),
      'attention',
    ],
    repairing: [
      t('Repair in progress', '正在修复问题'),
      t(
        'The original AI work is handling this problem. Follow its progress here.',
        '原 AI 工作正在处理这条问题，可以在这里跟进。',
      ),
      'running',
    ],
    output: [
      t('Repair turn ended', '本轮修复处理已结束'),
      t(
        'Review the new output. This request did not include an automatic recheck.',
        '可查看本轮产出；本次未选择自动复验。',
      ),
      'review',
    ],
    'repair-unconfirmed': [
      t('Repair needs review', '修复进展需要核对'),
      t(
        'Inspect the saved request and output. Opening this record will not resend work.',
        '请核对已保存的请求和产出，打开记录不会重发工作。',
      ),
      'attention',
    ],
    'verification-preparing': [
      t('Preparing the recheck', '正在准备复验'),
      t(
        'The repair turn ended. The system is checking the agreed scope before running project checks.',
        '修复回合已结束，系统正在核对约定范围并准备工程检查。',
      ),
      'running',
    ],
    verifying: [
      t('Rechecking the repaired work', '正在复验修复结果'),
      t(
        'Project checks are running against this repair. No additional start is needed.',
        '工程检查正在验证本轮修复，无需再次启动。',
      ),
      'running',
    ],
    'verification-cancelling': [
      t('Stopping the recheck', '正在停止复验'),
      t(
        'Wait for the actual process result; cancellation is not a verification result.',
        '正在等待进程的实际停止结果，停止请求不代表验证结论。',
      ),
      'running',
    ],
    'verification-not-started': [
      t('Recheck did not start', '复验尚未开始'),
      t(
        'The repair output is retained. Inspect the reason before deciding the next step.',
        '修复产出仍保留，请核对未启动原因后再决定下一步。',
      ),
      'attention',
    ],
    'verification-unknown': [
      t('Recheck status unconfirmed', '复验状态尚未确认'),
      t(
        'Inspect the original record; this page will not replay an uncertain check.',
        '请核对原始记录，本页不会重放结果不明的检查。',
      ),
      'attention',
    ],
    'verification-unreadable': [
      t('Recheck result unavailable', '复验结果暂不可读'),
      t(
        'The check record could not establish a current result. Inspect its details.',
        '当前检查记录还不能给出可靠结果，请查看具体原因。',
      ),
      'attention',
    ],
    'verification-stale': [
      t('Recheck result needs updating', '复验结果已不适用于当前版本'),
      t(
        'The requirement or project changed after this check. Review the differences before using its result.',
        '本次检查后需求或工程发生了变化，请先核对差异。',
      ),
      'attention',
    ],
    'verification-failed': [
      t('Recheck found a problem', '复验发现问题'),
      t(
        'Review the failed checks and retained repair output. The problem remains open.',
        '查看未通过的检查和本轮修复产出，问题仍待处理。',
      ),
      'danger',
    ],
    'verification-unresolved': [
      t('Recheck is inconclusive', '复验仍有未确认项'),
      t(
        'Review the missing or inconclusive evidence before deciding what to do next.',
        '查看缺失或尚不明确的证据，再决定下一步。',
      ),
      'attention',
    ],
    'verification-observed': [
      t('Recorded runtime result ready to review', '本次运行结果可供审阅'),
      t(
        'The recorded run passed. It does not prove current runtime behavior; recheck the intended target before acceptance.',
        '本次运行记录通过，不证明当前运行行为；验收前请复核目标环境。',
      ),
      'review',
    ],
    'verification-review': [
      t('Rechecked result ready to review', '复验结果可供审阅'),
      t(
        'The selected checks support this claim. Review the result against the original problem; business acceptance remains yours.',
        '所选检查支持本项要求。请结合原问题体验结果，业务验收仍由你决定。',
      ),
      'review',
    ],
  } satisfies Record<string, [string, string, string]>;
  const [title, baseNote, tone] = copies[stage]!;
  const cycle = feedbackRepairCycle(value);
  const reasons: Record<string, string> = {
    'checks-supported': t('The selected checks support this claim.', '所选检查已支持本项要求。'),
    'checks-observed': t(
      'The exact run observed passing checks; current behavior still needs review.',
      '准确的本次运行观察到通过，当前行为仍需核对。',
    ),
    'round-limit': t('The agreed round limit was reached.', '已达到约定修复轮数。'),
    deadline: t('The agreed time budget was reached.', '已达到约定时间上限。'),
    cancelled:
      cycle?.state === 'stopped'
        ? t('Stopped at your request.', '已按你的请求停止。')
        : t(
            'A stop was requested; the actual state still needs checking.',
            '已请求停止，实际停止状态仍待核对。',
          ),
    'scope-changed': t(
      'The agreed requirement or project scope changed.',
      '约定需求或工程范围发生变化。',
    ),
    'scope-unconfirmed': t(
      'The current checkout cannot be verified. Inspect the original project before further work.',
      '当前无法核对原工程检出状态，请先核对原工程再继续。',
    ),
    'feedback-changed': t('The original problem changed.', '原问题记录发生变化。'),
    'verification-unconfirmed': t('The check result is not confirmed.', '检查结果尚未确认。'),
    'native-unconfirmed': t('The AI work result is not confirmed.', 'AI 工作结果尚未确认。'),
    'authority-unavailable': t(
      'The original permissions are no longer available.',
      '原执行权限已不可用。',
    ),
    'archive-changed': t('The repair records need checking.', '修复记录需要核对。'),
    'internal-error': t('The automatic process encountered an error.', '自动处理遇到异常。'),
  };
  const remaining =
    cycle &&
    ['preparing', 'repairing', 'verifying', 'waiting-input', 'stopping'].includes(cycle.state)
      ? Math.max(0, Math.ceil((Date.parse(cycle.expiresAt) - Date.now()) / 60000))
      : null;
  const note =
    baseNote +
    (cycle
      ? ' ' +
        t('Round ', '第 ') +
        cycle.round +
        '/' +
        cycle.maxRounds +
        t('; ', ' 轮；') +
        t('elapsed ', '已用 ') +
        Math.ceil(cycle.elapsedMs / 60000) +
        t(' min. ', ' 分钟。') +
        (remaining === null
          ? ''
          : t('Time budget remaining: at most ', '时间预算剩余上限：') +
            remaining +
            t(' min. ', ' 分钟。')) +
        (cycle.stop && stage !== 'cycle-unknown' ? reasons[cycle.stop.code] : '')
      : '');
  const current = cycle?.current;
  const result = [
    'verification-unreadable',
    'verification-stale',
    'verification-failed',
    'verification-unresolved',
    'verification-review',
    'verification-observed',
  ].includes(stage);
  return {
    stage,
    title,
    note,
    tone,
    action:
      stage === 'cycle-review'
        ? t('Try the repaired result', '体验修复结果')
        : result
          ? t('View recheck result', '查看复验结果')
          : stage === 'output'
            ? t('View this turn’s output', '查看本轮产出')
            : t('View progress', '查看处理进展'),
    path:
      stage === 'cycle-review'
        ? '/results#work=' +
          encodeURIComponent(current!.operationId) +
          '&execution=' +
          encodeURIComponent(current!.verification.execution!)
        : result
          ? '/results#work=' +
            encodeURIComponent(value.id ?? '') +
            '&execution=' +
            encodeURIComponent(value.verification!.execution!)
          : stage === 'output'
            ? '/results#work=' + encodeURIComponent(value.id ?? '')
            : value.id
              ? '/work#repair=' + encodeURIComponent(value.id)
              : '/work',
  };
}

/** An incomplete directory index cannot identify the newest work. Only an
 * exact live owner reference can preserve a working projection across that gap. */
export function homeFeedbackRepair(activity: HomeActivity | null): RepairNavigation | null {
  const index = activity?.feedbackRepairs;
  if (!index) return null;
  const id = (value: unknown) =>
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const hasIssues = (value: unknown) => (Array.isArray(value) ? value.length > 0 : Boolean(value));
  const records = Array.isArray(index.records) ? index.records : [];
  const valid = (record: RepairNavigationRecord) =>
    record &&
    id(record.id) &&
    digest(record.requestDigest) &&
    typeof record.activeFeedback === 'boolean' &&
    typeof record.feedbackId === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(record.feedbackId) &&
    typeof record.connected === 'boolean' &&
    typeof record.createdAt === 'string' &&
    Number.isFinite(Date.parse(record.createdAt)) &&
    [
      'saving',
      'preparing',
      'starting',
      'submitted',
      'completed',
      'failed',
      'interrupted',
      'not-started',
      'unknown',
    ].includes(record.state) &&
    (!record.verification ||
      [
        'not-selected',
        'waiting',
        'preparing',
        'running',
        'cancelling',
        'finished',
        'not-started',
        'unknown',
      ].includes(record.verification.state));
  const owner = index.currentOwner;
  const ownerValid =
    !owner ||
    (Array.isArray(owner.records) &&
      typeof owner.truncated === 'boolean' &&
      typeof owner.observedAt === 'string' &&
      Number.isFinite(Date.parse(owner.observedAt)) &&
      owner.records.every(
        (reference) => reference && id(reference.id) && digest(reference.requestDigest),
      ));
  const incomplete =
    !Array.isArray(index.records) ||
    hasIssues(index.issues) ||
    index.truncated === true ||
    !ownerValid ||
    owner?.truncated === true;
  const unconfirmed = (reference: string | null): RepairNavigation => ({
    id: reference,
    state: 'unknown',
    navigationUnconfirmed: true,
  });
  if (owner && ownerValid) {
    for (const reference of owner.records) {
      const matches = records.filter(
        (record) => record?.id === reference.id && record.requestDigest === reference.requestDigest,
      );
      if (matches.length !== 1 || !valid(matches[0]!)) return unconfirmed(reference.id);
      const record = matches[0]!;
      if (!record.activeFeedback) return unconfirmed(record.id);
      const live = record.cycle
        ? ['preparing', 'repairing', 'verifying', 'waiting-input', 'stopping'].includes(
            feedbackRepairCycle(record)?.state ?? '',
          )
        : ['saving', 'preparing', 'starting', 'submitted'].includes(record.state) ||
          (record.state === 'completed' &&
            ['waiting', 'preparing', 'running', 'cancelling'].includes(
              record.verification?.state ?? '',
            ));
      return incomplete && !live ? unconfirmed(record.id) : record;
    }
  }
  const historical = records.find((record) => valid(record) && record.activeFeedback);
  return incomplete ? unconfirmed(historical?.id ?? null) : (historical ?? null);
}

/** A server-declared business wait, bound to the exact latest report. Shared by
 * the browser surfaces; neither native messages nor pending counts establish it. */
export function delegationDecisionWait(value: HomeActivity['investigationDelegation']) {
  const decision = value?.decisionWait;
  const report = value?.latestReport ?? value?.origin;
  if (
    !decision ||
    typeof decision !== 'object' ||
    Array.isArray(decision) ||
    Object.keys(decision).sort().join(',') !== 'operation,questionIndices,reportDigest' ||
    value?.state !== 'waiting' ||
    value.scope !== 'current-owner' ||
    value.ownerPresent !== true ||
    typeof decision.operation !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(decision.operation) ||
    typeof decision.reportDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(decision.reportDigest) ||
    decision.operation !== report?.operation ||
    decision.reportDigest !== report?.reportDigest ||
    !Array.isArray(decision.questionIndices) ||
    decision.questionIndices.length === 0 ||
    decision.questionIndices.length > 32 ||
    new Set(decision.questionIndices).size !== decision.questionIndices.length ||
    !decision.questionIndices.every(
      (index) => Number.isSafeInteger(index) && index >= 0 && index <= 31,
    )
  )
    return null;
  return decision;
}

/** Strict navigation binding; index metadata never establishes current sources or acceptance. */
export function homeRequirementInquiry(
  value: unknown,
  taskId?: string,
): RequirementInquiryView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as RequirementInquiryView;
  const id = (v: unknown) =>
    typeof v === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
  const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const report = (v: unknown) => {
    const r = v as { operation?: unknown; reportDigest?: unknown } | null;
    return (
      !!r && typeof r === 'object' && !Array.isArray(r) && id(r.operation) && digest(r.reportDigest)
    );
  };
  if (
    item.kind !== 'requirement-inquiry' ||
    !id(item.id) ||
    typeof item.taskId !== 'string' ||
    !item.taskId ||
    (taskId !== undefined && item.taskId !== taskId) ||
    !id(item.initialOperation) ||
    !digest(item.inputDigest) ||
    !digest(item.expectedPreviewDigest) ||
    ![
      'understanding',
      'investigating',
      'delegated',
      'waiting',
      'completed',
      'stopped',
      'unknown',
      'failed',
    ].includes(item.state) ||
    typeof item.ownerPresent !== 'boolean' ||
    typeof item.advancing !== 'boolean' ||
    (item.advancing &&
      (!item.ownerPresent ||
        !['understanding', 'investigating', 'delegated', 'waiting'].includes(item.state))) ||
    typeof item.message !== 'string' ||
    (item.issue !== null && typeof item.issue !== 'string')
  )
    return null;
  if (
    item.currentOperation !== null &&
    (!item.currentOperation ||
      !id(item.currentOperation.id) ||
      !['requirement', 'investigate', 'plan', 'analysis'].includes(item.currentOperation.stage) ||
      typeof item.currentOperation.requestReady !== 'boolean' ||
      (item.currentOperation.state !== null && typeof item.currentOperation.state !== 'string') ||
      (item.currentOperation.stage === 'requirement' &&
        item.currentOperation.id !== item.initialOperation))
  )
    return null;
  if (
    (item.requirement !== null &&
      (!item.requirement ||
        item.requirement.operation !== item.initialOperation ||
        !digest(item.requirement.proposalDigest))) ||
    (item.latestReport !== null && !report(item.latestReport)) ||
    (item.investigation !== null &&
      (!item.investigation || !id(item.investigation.id) || !digest(item.investigation.digest))) ||
    (item.delegation !== null &&
      (!item.delegation ||
        !id(item.delegation.id) ||
        !digest(item.delegation.requestDigest) ||
        !report(item.delegation.origin)))
  )
    return null;
  const budget = item.budget;
  if (
    !budget ||
    !Number.isSafeInteger(budget.nativeTurnsUsed) ||
    budget.nativeTurnsUsed < 0 ||
    budget.nativeTurnsUsed > 6 ||
    budget.nativeTurnsLimit !== 6 ||
    !Number.isSafeInteger(budget.reads) ||
    budget.reads < 0 ||
    !Number.isSafeInteger(budget.bytes) ||
    budget.bytes < 0 ||
    !Number.isFinite(Date.parse(budget.expiresAt))
  )
    return null;
  if (
    item.preludeOperations !== undefined &&
    (!Array.isArray(item.preludeOperations) ||
      item.preludeOperations.length > 2 ||
      new Set(item.preludeOperations.map((op) => op?.id)).size !== item.preludeOperations.length ||
      item.preludeOperations.some(
        (op) =>
          !op ||
          !id(op.id) ||
          !digest(op.requestDigest) ||
          !['requirement', 'investigate'].includes(op.stage) ||
          (op.stage === 'requirement' && op.id !== item.initialOperation),
      ))
  )
    return null;
  return item;
}

export function inquiryChildDelegation(parent: RequirementInquiryView | null, value: unknown) {
  const child = value as HomeActivity['investigationDelegation'] & { taskId?: string };
  return parent?.delegation &&
    child &&
    child.taskId === parent.taskId &&
    child.delegation === parent.delegation.id &&
    child.requestDigest === parent.delegation.requestDigest &&
    child.origin?.operation === parent.delegation.origin.operation &&
    child.origin?.reportDigest === parent.delegation.origin.reportDigest
    ? child
    : null;
}

export function inquiryRecordMembership(
  value: unknown,
  parent: RequirementInquiryView | null,
  delegation: unknown,
) {
  const record = value as HostWorkIndex['records'][number];
  if (
    !parent ||
    !record ||
    record.kind !== 'browser' ||
    !record.inquiry ||
    record.inquiry.id !== parent.id ||
    record.inquiry.inputDigest !== parent.inputDigest
  )
    return null;
  const member = record.inquiry;
  if (member.stage === 'requirement' || member.stage === 'investigate')
    return parent.preludeOperations?.some(
      (op) =>
        op.id === record.id &&
        op.requestDigest === record.requestDigest &&
        op.stage === member.stage,
    )
      ? member
      : null;
  const child = inquiryChildDelegation(
    parent,
    delegation,
  ) as HostWorkIndex['investigationDelegation'];
  const binding = record.delegation;
  if (!child || !binding) return null;
  const operation = child.operations?.find(
    (op) =>
      op.id === record.id &&
      op.stage === member.stage &&
      op.requestDigest === record.requestDigest &&
      op.readiness.request === 'available',
  );
  return operation &&
    binding.id === child.delegation &&
    binding.requestDigest === child.requestDigest &&
    binding.stage === operation.stage &&
    binding.predecessor.operation === operation.predecessor.operation &&
    binding.predecessor.reportDigest === operation.predecessor.reportDigest
    ? member
    : null;
}

export function inquiryBusinessDecision(
  parent: RequirementInquiryView | null,
  delegation: unknown,
) {
  if (!parent || parent.state !== 'waiting' || !parent.ownerPresent || !parent.advancing)
    return null;
  const decision = delegationDecisionWait(inquiryChildDelegation(parent, delegation) ?? undefined);
  return decision &&
    decision.operation === parent.latestReport?.operation &&
    decision.reportDigest === parent.latestReport.reportDigest
    ? decision
    : null;
}

export function homePriority(kind: HomeQueueItem['kind']): HomeQueueItem['priority'] {
  return [
    'input',
    'connected',
    'delegation',
    'inquiry',
    'delivery',
    'repair',
    'changes',
    'feedback',
  ].includes(kind)
    ? 'blocking'
    : kind === 'targets' || kind === 'observations'
      ? 'later'
      : 'next';
}

/** Navigation destination only. A later stage does not mark earlier work done,
 * and an unrelated selected result must not override a connected AI action. */
export function homeStage(
  action: HomeAction,
  mode?: string,
  handoff?: HomeHandoff | null,
): HomeDecision['stage'] {
  if (action.kind === 'repair' || action.kind === 'delivery')
    return action.focus === 'verify' ? 'review' : 'ai';
  if (action.kind === 'inquiry' && action.operation) return 'review';
  if (action.kind === 'delegation' && action.operation) return 'review';
  if (['input', 'connected', 'delegation', 'inquiry'].includes(action.kind)) return 'ai';
  if (action.kind === 'changes' || action.kind === 'plan') return 'requirement';
  if (
    ['feedback', 'result', 'investigation', 'selection', 'targets', 'observations'].includes(
      action.kind,
    )
  )
    return 'review';
  const focus = continuationFocus(mode, action.focus ?? handoff?.note.focus);
  if (focus === 'verify' || focus === 'learn') return 'review';
  return focus === 'build' ? 'ai' : 'requirement';
}

/** A navigation identity only; neither the reference nor its status grants authority. */
export function homeDeliveryDelegation(
  value: HomeActivity['deliveryDelegation'],
): HomeActivity['deliveryDelegation'] | null {
  return value &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.id) &&
    /^[a-f0-9]{64}$/.test(value.requestDigest) &&
    /^[a-f0-9]{64}$/.test(value.inputDigest) &&
    [
      'authorizing',
      'preparing',
      'running',
      'awaiting-decision',
      'awaiting-review',
      'stopped',
      'unknown',
      'failed',
    ].includes(value.state) &&
    typeof value.ownerPresent === 'boolean' &&
    typeof value.advancing === 'boolean' &&
    Number.isSafeInteger(value.pendingRequests) &&
    value.pendingRequests >= 0 &&
    (value.driver === 'native-goal'
      ? value.version === 2 &&
        value.operation === null &&
        value.operationReady === false &&
        typeof value.nativeGoalReady === 'boolean' &&
        typeof value.observationConnected === 'boolean'
      : value.operation === undefined ||
        (typeof value.operation === 'string' &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.operation)))
    ? value
    : null;
}

/** Recognize only an answer bound to the displayed operation and question.
 * This is a navigation fact; even `current` never grants execution authority. */
export function homeDeliveryDecisionResolution(value: HomeActivity['deliveryDelegation']) {
  const saved = value?.decisionResolution,
    question = value?.decisionRequest;
  if (!saved || !question || typeof saved !== 'object' || Array.isArray(saved)) return null;
  const keys = [
    'state',
    'operation',
    'progressDigest',
    'basisDigest',
    'reference',
    'current',
    'issue',
  ];
  return Object.keys(saved).length === keys.length &&
    Object.keys(saved).every((key) => keys.includes(key)) &&
    saved.state === 'saved' &&
    typeof saved.operation === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(saved.operation) &&
    saved.operation === value!.operation &&
    saved.operation === question.operation &&
    /^[a-f0-9]{64}$/.test(saved.progressDigest) &&
    saved.progressDigest === value!.progressDigest &&
    saved.progressDigest === question.progressDigest &&
    /^[a-f0-9]{64}$/.test(saved.basisDigest) &&
    saved.basisDigest === question.basisDigest &&
    saved.reference &&
    typeof saved.reference === 'object' &&
    !Array.isArray(saved.reference) &&
    Object.keys(saved.reference).length === 2 &&
    Object.keys(saved.reference).every((key) => ['id', 'digest'].includes(key)) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(saved.reference.id) &&
    /^[a-f0-9]{64}$/.test(saved.reference.digest) &&
    typeof saved.current === 'boolean' &&
    (saved.current
      ? saved.issue === null
      : typeof saved.issue === 'string' && saved.issue.length > 0 && saved.issue.length <= 2048)
    ? saved
    : null;
}

type HomeNavigationSnapshot = {
  task: { mode?: string; intake?: { state: string } };
  checkpoint?: unknown;
  evidence?: { records: unknown[]; issues: unknown[]; truncated: boolean };
  feedback?: { records: unknown[]; issues: unknown[]; truncated: boolean };
  receipt?: { path?: string | null };
  claim?: string | null;
};

/** Offer the existing delivery preparation only for a fully read, unused task.
 * This chooses a page; the original preview and explicit Start still own consent. */
export function homeDeliveryEntry(
  snapshot: HomeNavigationSnapshot,
  decision: HomeDecision,
  activity: HomeActivity | null,
  activityState: string,
): boolean {
  const emptyIndex = (index: HomeNavigationSnapshot['evidence']) =>
    Boolean(
      index &&
      Array.isArray(index.records) &&
      index.records.length === 0 &&
      Array.isArray(index.issues) &&
      index.issues.length === 0 &&
      index.truncated === false,
    );
  if (
    activityState !== 'ready' ||
    !activity ||
    activity.truncated !== false ||
    !Array.isArray(activity.issues) ||
    activity.issues.length !== 0 ||
    activity.records.length !== 0 ||
    activity.deliveryDelegation ||
    activity.requirementInquiry ||
    (activity.investigationDelegation && activity.investigationDelegation.state !== 'none') ||
    (activity.investigationSummary && activity.investigationSummary.state !== 'none') ||
    activity.feedbackRepairs?.records.length ||
    activity.feedbackRepairs?.currentOwner?.records.length ||
    snapshot.checkpoint ||
    snapshot.receipt?.path ||
    snapshot.task.intake?.state === 'reviewed' ||
    !emptyIndex(snapshot.evidence) ||
    !emptyIndex(snapshot.feedback) ||
    decision.reason.incomplete ||
    decision.primary.kind !== 'continue'
  )
    return false;
  return (
    (snapshot.task.mode === 'implementation' && decision.primary.focus === 'build') ||
    (snapshot.task.mode === 'design' &&
      snapshot.task.intake?.state === 'needs-review' &&
      decision.primary.focus === 'contract')
  );
}

/** Preserve an explicit result choice, otherwise follow only the current delivery.
 * The results service rereads the exact work and verifies its associated checks. */
export function homeResultsNavigation(
  snapshot: Pick<HomeNavigationSnapshot, 'receipt' | 'claim'>,
  decision: HomeDecision,
  activity: HomeActivity | null,
  activityState: string,
) {
  if (snapshot.receipt?.path && snapshot.claim)
    return {
      kind: 'receipt' as const,
      path:
        '/results#receipt=' +
        encodeURIComponent(snapshot.receipt.path) +
        '&claim=' +
        encodeURIComponent(snapshot.claim),
    };
  if (decision.primary.kind !== 'delivery')
    return { kind: 'unselected' as const, path: '/results' };
  const delivery = homeDeliveryDelegation(activity?.deliveryDelegation);
  if (
    activityState === 'ready' &&
    !decision.reason.incomplete &&
    !activity?.deliveryDelegationIssue &&
    delivery?.driver === 'native-goal' &&
    delivery.nativeGoalReady === true &&
    delivery.nativeState === 'complete' &&
    delivery.state === 'awaiting-review' &&
    !delivery.advancing &&
    delivery.pendingRequests === 0
  )
    return {
      kind: 'native-goal' as const,
      path: '/results#delivery=' + encodeURIComponent(delivery.id),
    };
  if (
    activityState === 'ready' &&
    !decision.reason.incomplete &&
    !activity?.deliveryDelegationIssue &&
    delivery?.operation &&
    delivery.operationReady === true &&
    delivery.nativeState === 'completed' &&
    !delivery.ownerPresent &&
    !delivery.advancing &&
    delivery.pendingRequests === 0 &&
    ['awaiting-review', 'stopped', 'failed'].includes(delivery.state) &&
    activity!.records.filter((record) => record.id === delivery.operation).length <= 1 &&
    !activity!.records.some(
      (record) =>
        record.id === delivery.operation &&
        (record.state !== 'completed' || record.connected || record.pendingRequests !== 0),
    )
  )
    return {
      kind: 'work' as const,
      path: '/results#work=' + encodeURIComponent(delivery.operation),
    };
  return {
    kind: 'inspect' as const,
    path: delivery ? '/work#delivery=' + encodeURIComponent(delivery.id) : '/work',
  };
}

/**
 * Derive one next-step decision from all known task facts.  Keeping this in a
 * pure function gives the UI, tests and future CLI consumers exactly the same
 * ordering and explanation.  Missing indexes remain explicitly incomplete;
 * they never become a false blocker or a false success.
 */
export function deriveHomeState(
  mode: string | undefined,
  view: HomeDecisionView,
  activity: HomeActivity | null,
  handoff?: HomeHandoff | null,
): HomeDecision {
  const repair = homeFeedbackRepair(activity);
  const delivery = homeDeliveryDelegation(activity?.deliveryDelegation);
  const deliveryDecision = homeDeliveryDecisionResolution(delivery);
  const deliveryIssue = Boolean(
    activity?.deliveryDelegationIssue || (activity?.deliveryDelegation && !delivery),
  );
  const deliveryActive = Boolean(
    !deliveryIssue &&
    delivery?.ownerPresent &&
    delivery.advancing &&
    ['authorizing', 'preparing', 'running', 'awaiting-decision'].includes(delivery.state),
  );
  const repairStage = repair ? feedbackRepairStage(repair) : null;
  const repairWorking =
    repairStage !== null &&
    [
      'repairing',
      'verification-preparing',
      'verifying',
      'verification-cancelling',
      'cycle-preparing',
      'cycle-repairing',
      'cycle-verifying',
      'cycle-stopping',
    ].includes(repairStage);
  const waiting = activity?.records.find((r) => r.connected && r.pendingRequests > 0);
  const independentDeliveryWaiting = activity?.records.find(
    (record) => record.connected && record.pendingRequests > 0 && record.id !== delivery?.operation,
  );
  const independentDeliveryConnected = activity?.records.find(
    (record) => record.connected && record.id !== delivery?.operation,
  );
  const connected = activity?.records.find((r) => r.connected);
  const inquiry = homeRequirementInquiry(activity?.requirementInquiry);
  const inquiryIssue = Boolean(
    activity?.requirementInquiryIssue || (activity?.requirementInquiry && !inquiry),
  );
  const inquiryActive = Boolean(inquiry?.ownerPresent && inquiry.advancing);
  const inquiryReview = Boolean(
    inquiry &&
    (['unknown', 'failed', 'stopped'].includes(inquiry.state) ||
      (!inquiryActive && inquiry.state !== 'completed')),
  );
  const inquiryDecision = inquiryIssue
    ? null
    : inquiryBusinessDecision(inquiry, activity?.investigationDelegation);
  const inquiryPending = inquiry?.currentOperation?.requestReady
    ? activity?.records.find(
        (record) =>
          record.id === inquiry.currentOperation!.id &&
          record.connected &&
          record.pendingRequests > 0 &&
          inquiryRecordMembership(record, inquiry, activity.investigationDelegation),
      )
    : undefined;
  const delegation = activity?.investigationDelegation;
  const decisionWait = delegationDecisionWait(delegation);
  const delegationActive = Boolean(
    delegation?.advancing === true &&
    delegation.ownerPresent === true &&
    delegation.scope === 'current-owner' &&
    ['planning', 'reading', 'investigating', 'waiting'].includes(delegation.state),
  );
  const delegationNeedsReview = Boolean(
    delegation &&
    ['planning', 'reading', 'investigating', 'waiting', 'unknown', 'unavailable'].includes(
      delegation.state,
    ) &&
    (!delegationActive || (delegation.decisionWait !== undefined && !decisionWait)),
  );
  const delegationReport = delegation?.latestReport?.operation ?? null;
  const investigation = activity?.investigationSummary;
  const investigationAvailable =
    (investigation?.state === 'available' &&
      investigation.sourceReview === 'not-performed' &&
      typeof investigation.operation === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        investigation.operation,
      )) ||
    (delegation?.state === 'completed' &&
      typeof delegationReport === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(delegationReport));
  const independentInvestigation =
    inquiry?.state === 'completed' &&
    investigation?.state === 'available' &&
    investigation.sourceReview === 'not-performed' &&
    typeof investigation.operation === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      investigation.operation,
    ) &&
    investigation.operation !== inquiry.latestReport?.operation;
  const investigationNext =
    investigationAvailable &&
    ((!independentInvestigation && delegation?.state === 'completed') ||
      ['none', 'partial', 'conflict'].includes(investigation?.choiceState ?? ''));
  let primary: HomeAction;
  let code: HomeDecision['reason']['code'];
  let facts: string[];
  const deliveryRequest = deliveryActive ? independentDeliveryWaiting : waiting;
  if ((delivery || deliveryIssue) && deliveryRequest) {
    // A retained root must not hide a live request when its owner is unavailable,
    // or a request from independent work even while this delivery is running.
    primary = {
      kind: 'input',
      operation: deliveryRequest.id,
      channel: deliveryRequest.kind,
    };
    code = 'live-request';
    facts = ['activity.connected', 'activity.pendingRequests'];
  } else if ((delivery || deliveryIssue) && !deliveryActive && independentDeliveryConnected) {
    primary = {
      kind: 'connected',
      operation: independentDeliveryConnected.id,
      channel: independentDeliveryConnected.kind,
    };
    code = 'live-operation';
    facts = ['activity.connected'];
  } else if (deliveryIssue || (delivery && (deliveryActive || !repair))) {
    primary = {
      kind: 'delivery',
      ...(delivery ? { operation: delivery.id } : {}),
      channel: 'delivery',
      focus: !deliveryIssue && delivery?.state === 'awaiting-review' ? 'verify' : 'build',
    };
    code = deliveryActive ? 'delivery-progress' : 'delivery-review';
    facts = [
      deliveryIssue ? 'delivery.unavailable' : 'delivery.exact-consent-reference',
      deliveryActive ? 'delivery.owner-present' : 'delivery.record-not-acceptance',
    ];
  } else if (inquiryDecision) {
    primary = { kind: 'inquiry', inquiry: inquiry!.id, operation: inquiryDecision.operation };
    code = 'inquiry-decision';
    facts = ['inquiry.decision.exact-report'];
  } else if (waiting && !inquiryPending && (inquiry || inquiryIssue)) {
    primary = { kind: 'input', operation: waiting.id, channel: waiting.kind };
    code = 'live-request';
    facts = ['activity.connected', 'activity.pendingRequests'];
  } else if (inquiryIssue || inquiryActive || inquiryReview) {
    primary = {
      kind: 'inquiry',
      ...(inquiry ? { inquiry: inquiry.id } : {}),
      ...(inquiry?.state === 'completed' && inquiry.latestReport
        ? { operation: inquiry.latestReport.operation }
        : {}),
    };
    code =
      inquiryIssue || inquiryReview
        ? 'inquiry-review'
        : inquiryPending
          ? 'inquiry-input'
          : inquiryActive
            ? 'inquiry-progress'
            : 'inquiry-result';
    facts = [
      inquiryIssue
        ? 'inquiry.unavailable'
        : inquiryReview
          ? 'inquiry.unconfirmed'
          : inquiryPending
            ? 'inquiry.native-request'
            : inquiryActive
              ? 'inquiry.advancing'
              : 'inquiry.findings-not-acceptance',
    ];
  } else if (decisionWait) {
    primary = { kind: 'delegation', operation: decisionWait.operation };
    code = 'delegation-decision';
    facts = ['investigation.decision.wait', 'investigation.decision.report'];
  } else if (waiting) {
    primary = { kind: 'input', operation: waiting.id, channel: waiting.kind };
    code = 'live-request';
    facts = ['activity.connected', 'activity.pendingRequests'];
  } else if (delegationActive || delegationNeedsReview) {
    // Follow the complete investigation between native turns. A retained
    // request alone never proves that its native operation is connected.
    primary = { kind: 'delegation' };
    code = delegationActive && !delegationNeedsReview ? 'delegation-progress' : 'delegation-review';
    facts = [
      delegationActive && !delegationNeedsReview
        ? 'investigation.delegation.advancing'
        : 'investigation.delegation.unconfirmed',
    ];
  } else if (repair && (repairWorking || repairStage === 'cycle-waiting-input')) {
    primary = {
      kind: 'repair',
      ...(repair.id ? { operation: repair.id } : {}),
      focus: ['repairing', 'cycle-preparing', 'cycle-repairing'].includes(repairStage ?? '')
        ? 'build'
        : 'verify',
    };
    code = repairWorking ? 'repair-progress' : 'repair-review';
    facts = [
      repair.navigationUnconfirmed
        ? 'feedback.repair.history-incomplete'
        : 'feedback.repair.active',
      'feedback.repair.' + repairStage,
    ];
  } else if (connected) {
    primary = { kind: 'connected', operation: connected.id, channel: connected.kind };
    code = 'live-operation';
    facts = ['activity.connected'];
  } else if (repair) {
    primary = {
      kind: 'repair',
      ...(repair.id ? { operation: repair.id } : {}),
      focus: repairStage === 'output' ? 'build' : 'verify',
    };
    code = 'repair-review';
    facts = [
      repair.navigationUnconfirmed
        ? 'feedback.repair.history-incomplete'
        : 'feedback.repair.active',
      'feedback.repair.' + repairStage,
    ];
  } else if (investigationNext && (inquiry?.state !== 'completed' || independentInvestigation)) {
    // Changes are relative to saved continuity, not this investigation. Reading
    // the report is safe; only its result page checks present applicability.
    primary = {
      kind: 'investigation',
      operation: independentInvestigation
        ? investigation!.operation!
        : (delegationReport ?? investigation!.operation!),
    };
    code = 'investigation-review';
    facts = [
      'investigation.archive.complete',
      'investigation.context.not-checked',
      ...(view.changes.length ? ['context.changes'] : []),
    ];
  } else if (view.changes.length) {
    primary = { kind: 'changes' };
    code = 'changed-inputs';
    facts = ['context.changes'];
  } else if (view.feedback.recordedActive) {
    primary = { kind: 'feedback' };
    code = 'open-feedback';
    facts = ['feedback.recordedActive'];
  } else if (
    view.receiptState === 'evaluated' &&
    view.applicability === 'current' &&
    view.decision
  ) {
    primary = { kind: 'result' };
    code = 'result-review';
    facts = ['receipt.evaluated', 'receipt.applicability.current', 'receipt.decision'];
  } else if (handoff?.note.state === 'blocked' || handoff?.note.blockers.length) {
    primary = { kind: 'handoff' };
    code = 'saved-blocker';
    facts = ['checkpoint.blockers'];
  } else if (inquiry?.state === 'completed') {
    primary = {
      kind: 'inquiry',
      inquiry: inquiry.id,
      ...(inquiry.latestReport ? { operation: inquiry.latestReport.operation } : {}),
    };
    code = 'inquiry-result';
    facts = ['inquiry.findings-not-acceptance'];
  } else {
    primary = { kind: 'continue', focus: continuationFocus(mode, handoff?.note.focus) };
    code = 'context-ready';
    facts = [
      ['discover', 'contract', 'build', 'verify', 'learn'].includes(handoff?.note.focus ?? '')
        ? 'checkpoint.focus'
        : 'task.mode',
    ];
  }

  const queue: HomeQueueItem[] = [];
  const push = (item: HomeQueueItem) => {
    if (!queue.some((existing) => existing.kind === item.kind)) queue.push(item);
  };
  push({ ...primary, priority: homePriority(primary.kind) });
  if ((delivery || deliveryIssue) && primary.kind !== 'delivery')
    push({
      kind: 'delivery',
      ...(delivery ? { operation: delivery.id } : {}),
      channel: 'delivery',
      priority: deliveryActive || deliveryIssue ? 'blocking' : 'later',
      historical: !deliveryActive && !deliveryIssue,
    });
  if (view.changes.length) push({ kind: 'changes', focus: 'discover', priority: 'blocking' });
  if (repair)
    push({
      kind: 'repair',
      ...(repair.id ? { operation: repair.id } : {}),
      focus: repairStage === 'repairing' || repairStage === 'output' ? 'build' : 'verify',
      priority: 'blocking',
    });
  if (view.feedback.recordedActive && !repair) push({ kind: 'feedback', priority: 'blocking' });
  if (view.receiptState === 'evaluated' && view.applicability === 'current' && view.decision)
    push({ kind: 'result', priority: 'next' });
  if (view.receiptState === 'not-selected') push({ kind: 'selection', priority: 'next' });
  if (view.receiptState === 'unreadable') push({ kind: 'result', priority: 'next' });
  if (inquiry?.state === 'completed' && primary.kind !== 'inquiry')
    push({
      kind: 'inquiry',
      inquiry: inquiry.id,
      ...(inquiry.latestReport ? { operation: inquiry.latestReport.operation } : {}),
      priority: 'later',
      historical: true,
    });
  if (investigationAvailable && !inquiry && !inquiryIssue)
    push({
      kind: 'investigation',
      operation: delegationReport ?? investigation!.operation!,
      historical: !investigationNext || Boolean(view.changes.length),
      priority: investigationNext && !view.changes.length ? 'next' : 'later',
    });
  if (handoff?.note.state === 'blocked' || handoff?.note.blockers.length)
    push({ kind: 'handoff', priority: 'next' });
  // A missing plan object is an unknown read state. Only explicit zero values
  // justify telling a user that the plan is empty.
  if (
    !repairWorking &&
    !inquiryActive &&
    !inquiryReview &&
    !inquiryIssue &&
    !delegationActive &&
    !delegationNeedsReview &&
    view.plan &&
    view.plan.claims === 0 &&
    view.plan.conditions === 0
  )
    push({ kind: 'plan', priority: 'next' });
  if (view.scenarios?.targetGaps) push({ kind: 'targets', priority: 'later' });
  if (view.observations?.failedAssertions) push({ kind: 'observations', priority: 'later' });
  if (
    !repairWorking &&
    !inquiryActive &&
    !inquiryReview &&
    !inquiryIssue &&
    !delegationActive &&
    !delegationNeedsReview &&
    !queue.some((item) => item.kind === 'continue')
  ) {
    push({
      kind: 'continue',
      focus: continuationFocus(mode, handoff?.note.focus),
      priority: 'next',
    });
  }

  // Snapshot summaries use issue counts; raw indexes use issue arrays. An empty
  // array is a complete read, not an issue merely because arrays are truthy.
  const hasIssues = (issues: unknown) =>
    Array.isArray(issues)
      ? issues.length > 0
      : typeof issues === 'number'
        ? issues > 0
        : Boolean(issues);
  const incomplete =
    activity === null ||
    deliveryIssue ||
    inquiryIssue ||
    hasIssues(activity?.feedbackRepairs?.issues) ||
    Boolean(activity?.feedbackRepairs?.truncated) ||
    Boolean(activity?.feedbackRepairs?.currentOwner?.truncated) ||
    Boolean(repair?.navigationUnconfirmed) ||
    hasIssues(activity?.issues) ||
    Boolean(activity?.truncated) ||
    activity?.investigationSummary?.state === 'unavailable' ||
    activity?.investigationDelegation?.state === 'unavailable' ||
    hasIssues(view.feedback.issues) ||
    Boolean(view.feedback.truncated) ||
    hasIssues(view.observations?.issues) ||
    Boolean(view.observations?.truncated) ||
    hasIssues(view.evidence?.issues) ||
    Boolean(view.evidence?.truncated) ||
    view.receiptState === 'unreadable';
  if (activity === null) facts = [...facts, 'activity.unavailable'];
  if (incomplete && !facts.includes('records.incomplete')) facts = [...facts, 'records.incomplete'];
  const state: HomeDecision['state'] =
    primary.kind === 'delivery'
      ? deliveryActive
        ? delivery!.pendingRequests > 0 ||
          (delivery!.state === 'awaiting-decision' && !deliveryDecision)
          ? 'needs-input'
          : 'working'
        : !deliveryIssue && delivery?.state === 'awaiting-decision' && !deliveryDecision
          ? 'needs-input'
          : !deliveryIssue && delivery?.state === 'awaiting-review'
            ? 'review'
            : 'reconcile'
      : primary.kind === 'repair'
        ? repairWorking
          ? 'working'
          : repairStage === 'cycle-waiting-input'
            ? 'needs-input'
            : ['output', 'verification-review', 'verification-observed', 'cycle-review'].includes(
                  repairStage ?? '',
                )
              ? 'review'
              : 'reconcile'
        : primary.kind === 'inquiry'
          ? inquiryIssue || inquiryReview
            ? 'reconcile'
            : inquiryDecision || inquiryPending
              ? 'needs-input'
              : inquiryActive
                ? 'working'
                : 'review'
          : primary.kind === 'input'
            ? 'needs-input'
            : primary.kind === 'delegation'
              ? decisionWait
                ? 'needs-input'
                : delegationActive && !delegationNeedsReview
                  ? 'working'
                  : 'reconcile'
              : primary.kind === 'connected'
                ? 'working'
                : primary.kind === 'changes'
                  ? 'reconcile'
                  : primary.kind === 'feedback'
                    ? 'follow-up'
                    : primary.kind === 'result' || primary.kind === 'investigation'
                      ? 'review'
                      : primary.kind === 'handoff'
                        ? 'handoff'
                        : delegationActive
                          ? 'working'
                          : 'ready';
  return {
    state,
    stage: homeStage(primary, mode, handoff),
    focus:
      primary.kind === 'changes'
        ? 'discover'
        : primary.kind === 'plan'
          ? 'contract'
          : primary.kind === 'investigation'
            ? 'discover'
            : ['result', 'feedback', 'selection', 'targets', 'observations'].includes(primary.kind)
              ? 'verify'
              : (primary.focus ?? continuationFocus(mode, handoff?.note.focus)),
    primary,
    next: primary,
    queue:
      primary.kind === 'delivery'
        ? queue.filter((item) => ['delivery', 'repair', 'feedback', 'changes'].includes(item.kind))
        : queue,
    reason: { code, facts, incomplete },
  };
}

/** Select the one action that should lead the overview. This is shared with
 * the secondary queue so the page cannot present two different priorities. */
export function homePrimary(
  mode: string | undefined,
  view: {
    changes: unknown[];
    feedback: { recordedActive: number };
    receiptState?: string;
    decision?: string | null;
    applicability?: string | null;
  },
  activity: HomeActivity | null,
  handoff?: HomeHandoff | null,
): HomeAction {
  return deriveHomeState(mode, view, activity, handoff).primary;
}

/** Build a small, ordered work queue from recorded facts. It never infers
 * completion, readiness, or business acceptance from counts or process state. */
export function homeQueue(
  mode: string | undefined,
  view: {
    changes: unknown[];
    feedback: { recordedActive: number };
    receiptState?: string;
    decision?: string | null;
    applicability?: string | null;
    plan?: { claims?: number; conditions?: number };
    scenarios?: { targetGaps?: number };
    observations?: { failedAssertions?: number };
  },
  activity: HomeActivity | null,
  handoff?: HomeHandoff | null,
): HomeQueueItem[] {
  return deriveHomeState(mode, view, activity, handoff).queue;
}

export function homeAction(
  mode: string | undefined,
  view: {
    changes: unknown[];
    feedback: { recordedActive: number };
    receiptState?: string;
    decision?: string | null;
    applicability?: string | null;
    capabilities?: { hostTurns?: boolean };
  },
  activity: HomeActivity | null,
  handoff?: HomeHandoff | null,
) {
  return homePrimary(mode, view, activity, handoff);
}

export interface HomeWorkSummary {
  taskId: string;
  state: HomeDecision['state'];
  stage: HomeDecision['stage'] | null;
  title: string;
  description: string;
  action: { label: string; href: string };
  observedAt: string;
  incomplete: boolean;
}

type WorkSummarySnapshot = Omit<HomeNavigationSnapshot, 'task' | 'checkpoint' | 'feedback'> & {
  task: { id: string; mode?: string; intake?: { state: string } };
  checkpoint?: HomeHandoff | null;
  feedback?: {
    records: { id?: string; recordedState?: string }[];
    issues: unknown[];
    truncated: boolean;
  };
};

/** A compact reading of the same facts as the task overview. It neither selects
 * newer records nor changes work, permissions, verification or acceptance. */
export function homeWorkSummary(input: {
  taskId: string;
  base?: string;
  snapshot?: WorkSummarySnapshot | null;
  view?: HomeDecisionView | null;
  activity?: HomeActivity | null;
  locale: 'en' | 'zh-CN';
  observedAt: string;
  readState?: 'ready' | 'unavailable';
}): HomeWorkSummary {
  const { taskId, snapshot, view, activity, observedAt } = input;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(taskId))
    throw new Error('Invalid work summary task identity');
  const expectedBase = '/tasks/' + encodeURIComponent(taskId);
  const base = input.base === '' ? '' : expectedBase;
  const t = (en: string, zh: string) => (input.locale === 'zh-CN' ? zh : en);
  const exactOperation = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
  const unavailable = (): HomeWorkSummary => ({
    taskId,
    state: 'reconcile',
    stage: null,
    title: t('Progress needs checking', '进展待核对'),
    description: t(
      'Saved work is retained. Open this work to check its current progress.',
      '已有工作仍保留，打开后重新核对当前进展。',
    ),
    action: { label: t('Open work', '打开工作'), href: base + '/' },
    observedAt,
    incomplete: true,
  });
  if (
    input.readState === 'unavailable' ||
    !snapshot ||
    snapshot.task.id !== taskId ||
    !view ||
    !activity ||
    !Array.isArray(activity.records)
  )
    return unavailable();

  const decision = deriveHomeState(
    snapshot.task.mode,
    view,
    activity,
    snapshot.checkpoint ?? undefined,
  );
  const primary = decision.primary;
  const copy: Record<HomeDecision['state'], [string, string]> = {
    'needs-input': [
      t('Needs your input', '需要你处理'),
      t('Answer the current request to continue this work.', '处理当前请求后，继续这项工作。'),
    ],
    working: [
      t('Work in progress', '正在处理'),
      t('Follow this work and its current progress.', '可以查看这项工作的当前进展。'),
    ],
    review: [
      t('Results to review', '可查看成果'),
      t('Read the recorded result and decide the next step.', '查看已有产出，再决定下一步。'),
    ],
    reconcile: [
      t('Progress needs checking', '进展待核对'),
      t('Open the original work to check what happened.', '打开原工作，核对当前进展。'),
    ],
    'follow-up': [
      t('Feedback to address', '有待处理反馈'),
      t('Continue from the recorded problem.', '带上已记录的问题继续处理。'),
    ],
    handoff: [
      t('Next step needs attention', '下一步需要处理'),
      t('Review the recorded blocker and handoff.', '查看已记录的阻塞与交接。'),
    ],
    ready: [
      t('Ready to continue', '可以继续'),
      t(
        'Continue with the saved requirement and project context.',
        '带上已有需求和工程上下文继续。',
      ),
    ],
  };
  let href = base + '/';
  let label = t('Open work', '打开工作');
  const navigate = (path: string, en: string, zh: string) => {
    href = base + path;
    label = t(en, zh);
  };
  const results = () => {
    const target = homeResultsNavigation(snapshot, decision, activity, 'ready');
    navigate(target.path, 'View results', '查看成果');
    return target;
  };
  switch (primary.kind) {
    case 'delivery': {
      const target = homeResultsNavigation(snapshot, decision, activity, 'ready');
      if (target.kind === 'native-goal' || target.kind === 'work' || target.kind === 'receipt')
        results();
      else {
        const delivery = homeDeliveryDelegation(activity.deliveryDelegation);
        navigate(
          delivery ? '/work#delivery=' + encodeURIComponent(delivery.id) : '/work',
          decision.state === 'needs-input' ? 'Respond to request' : 'View progress',
          decision.state === 'needs-input' ? '处理请求' : '查看进展',
        );
      }
      break;
    }
    case 'input':
    case 'connected':
      if (exactOperation(primary.operation))
        navigate(
          (primary.channel === 'browser' ? '/work' : '/continuation') +
            '#operation=' +
            encodeURIComponent(primary.operation),
          primary.kind === 'input' ? 'Respond to request' : 'View progress',
          primary.kind === 'input' ? '处理请求' : '查看进展',
        );
      break;
    case 'inquiry': {
      const inquiry = homeRequirementInquiry(activity.requirementInquiry, taskId);
      const question = inquiry
        ? inquiryBusinessDecision(inquiry, activity.investigationDelegation)
        : null;
      if (question)
        navigate(
          '/investigation#operation=' +
            encodeURIComponent(question.operation) +
            '&reportDigest=' +
            encodeURIComponent(question.reportDigest) +
            '&follow=1',
          'Answer questions',
          '回答问题',
        );
      else if (
        inquiry?.state === 'completed' &&
        decision.state === 'review' &&
        inquiry.latestReport
      )
        navigate(
          '/investigation#operation=' +
            encodeURIComponent(inquiry.latestReport.operation) +
            '&reportDigest=' +
            encodeURIComponent(inquiry.latestReport.reportDigest),
          'Review investigation findings',
          '查看查证结果',
        );
      else if (inquiry?.state === 'completed' && decision.state === 'review' && inquiry.requirement)
        navigate(
          '/agreement#proposalOperation=' + encodeURIComponent(inquiry.requirement.operation),
          'Review requirement understanding',
          '查看需求理解',
        );
      else if (inquiry)
        navigate('/work#inquiry=' + encodeURIComponent(inquiry.id), 'Open work', '打开工作');
      break;
    }
    case 'delegation': {
      const question = delegationDecisionWait(activity.investigationDelegation);
      if (question)
        navigate(
          '/investigation#operation=' + encodeURIComponent(question.operation) + '&follow=1',
          'Answer questions',
          '回答问题',
        );
      else navigate('/work', 'View progress', '查看进展');
      break;
    }
    case 'investigation':
      if (exactOperation(primary.operation))
        navigate(
          '/investigation#operation=' + encodeURIComponent(primary.operation),
          'View findings',
          '查看调查结果',
        );
      break;
    case 'repair': {
      const repair = homeFeedbackRepair(activity);
      if (repair) {
        const repairCopy = feedbackRepairCopy(repair, input.locale);
        navigate(repairCopy.path, repairCopy.action, repairCopy.action);
      }
      break;
    }
    case 'changes':
      navigate('/work#focus=discover', 'Review changes', '查看变化');
      break;
    case 'feedback': {
      const feedback = snapshot.feedback?.records.find(
        (record) =>
          typeof record.id === 'string' &&
          /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(record.id) &&
          ['open', 'investigating', 'awaiting-verification'].includes(record.recordedState ?? ''),
      );
      if (feedback?.id)
        navigate('/#feedback=' + encodeURIComponent(feedback.id), 'View feedback', '查看反馈');
      break;
    }
    case 'result':
      results();
      break;
    case 'handoff':
      navigate('/#home-handoff', 'View next step', '查看下一步');
      break;
    case 'continue':
      if (homeDeliveryEntry(snapshot, decision, activity, 'ready'))
        navigate('/work#delivery=prepare&focus=build', 'Open work', '打开工作');
      else if (!decision.reason.incomplete)
        navigate('/work#focus=' + encodeURIComponent(decision.focus), 'Continue work', '继续处理');
      break;
  }
  // An incomplete read may still prove that a specific operation is running or
  // waiting for input. It never turns missing history into an idle/ready task.
  if (decision.reason.incomplete && decision.state === 'ready') return unavailable();
  return {
    taskId,
    state: decision.state,
    stage: decision.stage,
    title: copy[decision.state][0],
    description: copy[decision.state][1],
    action: { label, href },
    observedAt,
    incomplete: decision.reason.incomplete,
  };
}
