import {
  api,
  badge,
  button,
  coordinateDraft,
  el,
  errorMessage,
  field,
  formatDate,
  link,
  pageHeader,
  readDraft,
  renderTextDocument,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';

type Selection = { session: string; source?: string; allowLoad?: true };
type PendingTurn = { submission: any; endpoint: string };
type FeedbackSelection = { id: string; sequence: number; digest: string };
type DeliveryBasis = { id: string; requestDigest: string };
interface ExecutionInputDraft {
  id: string;
  text: string;
}
interface QuestionAnswers {
  values: Record<string, string>;
  saved: Record<string, ExecutionInputDraft | null>;
  unsaved: Set<string>;
  ready: boolean;
  key?: string;
  refresh?: () => void;
}
interface HostTurnReplyReservation {
  id: string;
  task: string;
  operation: string;
  request: string;
  requestDigest: string;
  turn: string;
  method: string;
  paramsDigest: string;
}
interface LegacyHostTurnReplyBarrier {
  task: string;
  operation: string | null;
  request: string;
  legacy: true;
}
interface SteeringDraft {
  deliveryId: string;
  inputId?: string;
  input: {
    submissionId: string;
    requestDigest: string;
    goalIdentityDigest: string;
    expectedTurnId: string;
    text: string;
  };
  state: 'saved' | 'sent' | 'observed' | 'blocked' | 'unknown';
  issue?: string | null;
}
interface DeliveryStartIntent {
  id: string;
  task: string;
  instruction: string;
  feedback?: FeedbackSelection;
  adoptionId?: string;
  expectedConfigDigest?: string;
  expectedContractDigest?: string;
  creationDraftId?: string;
  state: 'pending' | 'claimed' | 'blocked';
}
interface DeliveryRecoveryBinding {
  previousDelivery: DeliveryBasis;
  inputDigest: string;
  nativeRequestDigest: string;
  threadId: string;
  objective: string;
  createdAt: number;
}
interface DeliveryRecoveryIntent {
  id: string;
  checkId: string;
  binding: DeliveryRecoveryBinding;
  goalIdentityDigest: string;
  instruction: string;
  inputId?: string;
  scope: string;
  state: 'checking' | 'blocked' | 'unknown' | 'submitted';
  submissionDigest?: string;
  issue?: string;
}

interface ExecutionDraft {
  text: string;
  inputSnapshotId?: string;
  pending?: PendingTurn;
  sessionCreation?: { id: string; expectedDigest: string; source?: string };
  hostStartId?: string;
  lastOperation?: string;
  selection?: Selection;
  replies?: Record<string, true>;
  interruption?: { id: string; turn: string };
  adoptionId?: string;
  feedback?: FeedbackSelection;
  previousDelivery?: DeliveryBasis;
  startRequestId?: string;
  steering?: SteeringDraft;
  nativeDelivery?: {
    id: string;
    inputDigest: string;
    requestDigest?: string;
    instruction: string;
    inputId?: string;
    state?: string;
    stopRequested?: boolean;
    acknowledged?: boolean;
  };
}
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const terminal = new Set(['completed', 'failed', 'interrupted', 'not-started']);
const labels: Record<string, string> = {
  starting: '正在启动',
  running: '正在工作',
  submitted: '正在工作',
  completed: '本次工作结束',
  failed: '本次工作遇到问题',
  interrupted: '本次工作已停止',
  'not-started': '本次工作未启动',
  unknown: '执行结果待核对',
};
function normalized(value: any): any {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, normalized(value[key])]),
    );
  return value;
}
const stable = (value: any): string => JSON.stringify(normalized(value));

const hostTurnReplyKey = (task: string, operation: string, request: string): string =>
  'host-turn-reply:' +
  task +
  ':' +
  encodeURIComponent(operation) +
  ':' +
  encodeURIComponent(request);
const legacyHostTurnReplyKey = (task: string, operation: string | null, request: string): string =>
  'host-turn-reply-legacy:' +
  task +
  ':' +
  encodeURIComponent(operation || 'unbound') +
  ':' +
  encodeURIComponent(request);

function validateStartBasis(value: {
  expectedConfigDigest?: string;
  expectedContractDigest?: string;
  creationDraftId?: string;
}): void {
  const hasConfig = value.expectedConfigDigest !== undefined;
  const hasContract = value.expectedContractDigest !== undefined;
  if (
    hasConfig !== hasContract ||
    (hasConfig &&
      (typeof value.expectedConfigDigest !== 'string' ||
        typeof value.expectedContractDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.expectedConfigDigest) ||
        !/^[a-f0-9]{64}$/.test(value.expectedContractDigest)))
  )
    throw new Error('开始交付所依据的资料约定无效，请重新核对原创建资料。');
  if (
    value.creationDraftId !== undefined &&
    (typeof value.creationDraftId !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value.creationDraftId))
  )
    throw new Error('原创建草稿的标识无效，请保留当前输入。');
}

// Inputs, exact native observations and individual steering receipts have
// different writers. An observer never republishes another tab's composer.
function steeringRecordKey(key: string, value: SteeringDraft): string {
  return key + ':steering:' + value.deliveryId + ':' + value.input.submissionId;
}
function readSteeringDraft(key: string): SteeringDraft | null {
  const pointer = readDraft<{ deliveryId: string; submissionId: string }>(key + ':steering');
  if (!pointer) {
    const legacy = readDraft<ExecutionDraft>(key)?.steering;
    return legacy ? readDraft<SteeringDraft>(steeringRecordKey(key, legacy)) || legacy : null;
  }
  const saved = readDraft<SteeringDraft>(
    key + ':steering:' + pointer.deliveryId + ':' + pointer.submissionId,
  );
  if (
    !saved ||
    saved.deliveryId !== pointer.deliveryId ||
    saved.input?.submissionId !== pointer.submissionId
  )
    throw new Error('原补充回执暂时不可读，请保留当前记录；尚未发送新的补充。');
  return saved;
}
function readExecutionDraft(key: string): ExecutionDraft | null {
  const saved = readDraft<ExecutionDraft>(key);
  const input = readDraft<ExecutionInputDraft>(key + ':input');
  if (!saved && !input) return null;
  const changedInput = !!input && input.id !== saved?.inputSnapshotId;
  const draft: ExecutionDraft = {
    ...saved,
    text: changedInput ? text(input.text) : text(saved?.text ?? input?.text),
  };
  // Only a genuinely newer edited instruction invalidates an unused preparation
  // ID. Existing native, pending and steering records remain available to inspect.
  if (changedInput && draft.startRequestId && text(input.text).trim() !== text(saved?.text).trim())
    delete draft.startRequestId;
  if (draft.nativeDelivery) {
    const observed = readDraft<ExecutionDraft['nativeDelivery']>(
      key + ':native:' + draft.nativeDelivery.id,
    );
    if (
      observed?.id === draft.nativeDelivery.id &&
      observed.inputDigest === draft.nativeDelivery.inputDigest &&
      (!draft.nativeDelivery.requestDigest ||
        observed.requestDigest === draft.nativeDelivery.requestDigest)
    )
      draft.nativeDelivery = {
        ...draft.nativeDelivery,
        requestDigest: observed.requestDigest,
        state: observed.state,
        acknowledged: observed.acknowledged ?? draft.nativeDelivery.acknowledged,
      };
  }
  const steering = readSteeringDraft(key);
  if (steering) draft.steering = steering;
  const nativeConsumed =
    draft.nativeDelivery?.acknowledged &&
    draft.text.trim() === draft.nativeDelivery.instruction &&
    (input ? input.id === draft.nativeDelivery.inputId : !draft.nativeDelivery.inputId);
  const steeringConsumed =
    steering &&
    ['sent', 'observed'].includes(steering.state) &&
    draft.text.trim() === steering.input.text &&
    (input ? input.id === steering.inputId : !steering.inputId);
  if (nativeConsumed || steeringConsumed) draft.text = '';
  return draft;
}

async function withExecutionStorageLock<T>(key: string, action: () => T | Promise<T>): Promise<T> {
  if (!navigator.locks?.request)
    throw new Error('当前浏览器无法安全协调多个页面，尚未发送新的补充；仍可核对原补充。');
  return navigator.locks.request('clinx-product-execution:' + key, action);
}

/**
 * Carry an explicit create-and-start or feedback-and-continue action across
 * navigation. A URL alone never authorizes execution. Claiming the saved intent
 * precedes preparation, so reopening a page only reconciles an existing request.
 */
export function requestDeliveryStart(
  task: string,
  instruction: string,
  options: {
    feedback?: FeedbackSelection;
    adoptionId?: string;
    expectedConfigDigest?: string;
    expectedContractDigest?: string;
    creationDraftId?: string;
  } = {},
): string {
  instruction = instruction.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(task) || !instruction || instruction.length > 8192)
    throw new Error('开始交付的需求或说明无效，请保留当前内容并核对。');
  if (options.feedback && options.adoptionId) throw new Error('一次只能处理一条明确选择的反馈。');
  validateStartBasis(options);
  const key = 'start-delivery:' + task;
  const previous = readDraft<DeliveryStartIntent>(key);
  const draft = readExecutionDraft('continue:' + task);
  const identity = { task, instruction, ...options };
  if (previous) {
    const { id: _id, state: _state, ...prior } = previous;
    if (stable(prior) === stable(identity) && previous.state !== 'blocked') return previous.id;
    if (
      previous.state === 'pending' ||
      (previous.state === 'claimed' && !draft?.nativeDelivery && !draft?.pending)
    )
      throw new Error('原开始请求仍在准备或核对，请先查看原工作，当前没有再次开始。');
    if (previous.state === 'blocked' && !options.expectedConfigDigest)
      throw new Error('原资料约定需要重新核对，请完成原创建资料的核对后再开始。');
  }
  if (
    (options.expectedConfigDigest || options.creationDraftId) &&
    (draft?.nativeDelivery || draft?.pending)
  )
    throw new Error('已有交付提交记录需要核对，请打开原工作查看进展，当前没有重复开始。');
  if (
    draft?.text?.trim() &&
    draft.text.trim() !== instruction &&
    draft.text.trim() !== draft.nativeDelivery?.instruction &&
    draft.text.trim() !== draft.pending?.submission?.instruction?.trim()
  )
    throw new Error('当前工作还有未发送的补充，请先处理该草稿；本次已保存的需求或反馈仍然保留。');
  const intent: DeliveryStartIntent = { id: requestId(), ...identity, state: 'pending' };
  saveDraft(key, intent);
  if (stable(readDraft(key)) !== stable(intent))
    throw new Error('浏览器未能保存开始交付的要求，尚未启动执行。');
  return intent.id;
}

/** One requirement keeps its delivery, results, and follow-up context together.
 * Background refreshes only observe. Execution starts from an explicit user
 * action, including an exactly matched, durably retained start intent. */
export function executionPanel(
  ctx: ViewContext,
  detail: any,
  options: { allowAutomaticStart?: boolean } = {},
): HTMLElement {
  const task = text(detail.work?.id);
  // Arriving from a work item means "do this item", not "do the requirement".
  const selectedItem = ctx.query.get('item') || '';
  const selectedWorkItem = selectedItem
    ? { id: selectedItem, declarationDigest: ctx.query.get('itemDigest') || '' }
    : undefined;
  const selectedItemSource = selectedItem ? ctx.query.get('itemSource') || '' : '';
  let selectedItemVerified = !selectedItem;
  // Arriving with a purpose means the reader wants the agent to analyse the
  // requirement and propose, not to implement yet.
  const proposalPurpose = ctx.query.get('purpose') || '';
  const base = '/tasks/' + encodeURIComponent(task) + '/api';
  const product = '/api/product/work/' + encodeURIComponent(task);
  const draftKey = 'continue:' + task + (proposalPurpose === 'work-items' ? ':work-items' : '');
  const startIntentKey = 'start-delivery:' + task;
  const startIntent = readDraft<DeliveryStartIntent>(startIntentKey);
  const retained = readExecutionDraft(draftKey);
  const inputKey = draftKey + ':input';
  let inputDraft = readDraft<ExecutionInputDraft>(inputKey);
  const draft: ExecutionDraft = {
    text: text(retained?.text),
    ...(retained?.pending?.submission?.id ? { pending: retained.pending } : {}),
    ...(retained?.sessionCreation?.id ? { sessionCreation: retained.sessionCreation } : {}),
    ...(retained?.hostStartId ? { hostStartId: retained.hostStartId } : {}),
    ...(retained?.lastOperation ? { lastOperation: retained.lastOperation } : {}),
    ...(retained?.selection ? { selection: retained.selection } : {}),
    replies: retained?.replies || {},
    ...(retained?.interruption ? { interruption: retained.interruption } : {}),
    ...(retained?.adoptionId ? { adoptionId: retained.adoptionId } : {}),
    ...(retained?.feedback ? { feedback: retained.feedback } : {}),
    ...(retained?.previousDelivery ? { previousDelivery: retained.previousDelivery } : {}),
    ...(retained?.startRequestId ? { startRequestId: retained.startRequestId } : {}),
    ...(retained?.steering ? { steering: retained.steering } : {}),
    ...(retained?.nativeDelivery ? { nativeDelivery: retained.nativeDelivery } : {}),
  };
  const hostReplyClaims = new Set<string>();
  const legacyReplyBarriers = new Map<string, LegacyHostTurnReplyBarrier>();
  const ownLegacyReplyKeys = new Set<string>();
  // Old task-wide booleans have no full request identity. Preserve their known
  // operation from the initial load only; never infer it from later observations.
  for (const source of new Set(['continue:' + task, 'continue:' + task + ':work-items'])) {
    const saved = source === draftKey ? retained : readDraft<ExecutionDraft>(source);
    for (const [request, value] of Object.entries(saved?.replies || {})) {
      if (value !== true) continue;
      try {
        const rpc = JSON.parse(request);
        if (typeof rpc !== 'string' && typeof rpc !== 'number') continue;
      } catch {
        continue;
      }
      if (source === draftKey) ownLegacyReplyKeys.add(request);
      const operation = text(saved?.lastOperation) || null;
      legacyReplyBarriers.set(legacyHostTurnReplyKey(task, operation, request), {
        task,
        operation,
        request,
        legacy: true,
      });
    }
  }
  preserveLegacyReplyBarriers();
  const requestedAdoption = ctx.query.get('adoption');
  const requestedFeedback = ctx.query.get('feedback');
  const hasLocalSelection = ['feedback', 'sequence', 'digest'].some((key) => ctx.query.has(key));
  let adoptionIssue = '';
  const currentDelivery = detail.delivery;
  const currentBasis: DeliveryBasis | null =
    currentDelivery?.taskId === task &&
    currentDelivery?.continuationBasis?.id === currentDelivery.id &&
    currentDelivery?.continuationBasis?.requestDigest === currentDelivery.requestDigest
      ? currentDelivery.continuationBasis
      : null;
  // A completed previous attempt must not force a separate "close feedback"
  // operation before a newly selected, version-bound feedback can be handled.
  if (
    currentBasis &&
    draft.nativeDelivery?.id === currentBasis.id &&
    (!draft.nativeDelivery.requestDigest ||
      draft.nativeDelivery.requestDigest === currentBasis.requestDigest) &&
    (requestedAdoption !== null || hasLocalSelection) &&
    (requestedAdoption !== null
      ? draft.adoptionId !== requestedAdoption || !!draft.feedback
      : !!draft.adoptionId ||
        draft.feedback?.id !== requestedFeedback ||
        String(draft.feedback?.sequence) !== ctx.query.get('sequence') ||
        draft.feedback?.digest !== ctx.query.get('digest'))
  ) {
    draft.previousDelivery = currentBasis;
    delete draft.nativeDelivery;
    delete draft.adoptionId;
    delete draft.feedback;
  }
  if (requestedAdoption !== null && hasLocalSelection) {
    adoptionIssue = '一次只能处理一条明确选择的反馈，请返回反馈列表重新选择。';
  } else if (requestedAdoption !== null) {
    if (ctx.query.getAll('adoption').length !== 1 || !/^[a-f0-9-]{36}$/.test(requestedAdoption))
      adoptionIssue = '反馈入口无效，请从团队需求重新选择原反馈。';
    else if (
      (draft.pending || draft.nativeDelivery || draft.sessionCreation) &&
      (draft.adoptionId !== requestedAdoption || draft.feedback)
    )
      adoptionIssue = '另一次工作仍有保留记录，请先核对原请求后再切换反馈。';
    else {
      draft.adoptionId = requestedAdoption;
      delete draft.feedback;
    }
  } else if (hasLocalSelection) {
    const sequenceText = ctx.query.get('sequence') || '';
    const sequence = Number(sequenceText);
    const digest = ctx.query.get('digest') || '';
    if (
      ['feedback', 'sequence', 'digest'].some((key) => ctx.query.getAll(key).length !== 1) ||
      !requestedFeedback ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(requestedFeedback) ||
      !/^[1-9][0-9]*$/.test(sequenceText) ||
      !Number.isSafeInteger(sequence) ||
      !/^[a-f0-9]{64}$/.test(digest)
    ) {
      adoptionIssue = '反馈入口缺少准确版本，请返回反馈列表重新选择。';
    } else {
      const selection = { id: requestedFeedback, sequence, digest };
      if (
        (draft.pending || draft.nativeDelivery || draft.sessionCreation) &&
        (draft.adoptionId || stable(draft.feedback) !== stable(selection))
      )
        adoptionIssue = '另一次工作仍有保留记录，请先核对原请求后再切换反馈。';
      else {
        draft.feedback = selection;
        delete draft.adoptionId;
      }
    }
  }
  if (
    currentBasis &&
    !draft.nativeDelivery &&
    !draft.pending &&
    (draft.feedback || draft.adoptionId)
  )
    draft.previousDelivery = currentBasis;
  if (
    !proposalPurpose &&
    !draft.nativeDelivery &&
    !draft.pending &&
    currentDelivery?.kind === 'delivery-delegation' &&
    currentDelivery.driver === 'native-goal' &&
    currentDelivery.version === 2 &&
    currentDelivery.taskId === task &&
    /^[a-f0-9]{64}$/.test(currentDelivery.inputDigest || '') &&
    /^[a-f0-9]{64}$/.test(currentDelivery.requestDigest || '') &&
    draft.previousDelivery?.id !== currentDelivery.id
  ) {
    draft.nativeDelivery = {
      id: currentDelivery.id,
      inputDigest: currentDelivery.inputDigest,
      requestDigest: currentDelivery.requestDigest,
      instruction: text(currentDelivery.instruction),
      state: currentDelivery.state,
      acknowledged:
        currentDelivery.nativeGoal?.goalDispatched === true || !!currentDelivery.nativeGoal?.goal,
    };
  }
  const authorizedStart =
    options.allowAutomaticStart !== false &&
    !proposalPurpose &&
    !selectedItem &&
    startIntent?.state === 'pending' &&
    startIntent.task === task &&
    stable(startIntent.feedback) === stable(draft.feedback) &&
    startIntent.adoptionId === draft.adoptionId &&
    !adoptionIssue
      ? startIntent
      : null;
  const feedbackKey = () =>
    draft.adoptionId ||
    (draft.feedback
      ? draft.feedback.id + ':' + draft.feedback.sequence + ':' + draft.feedback.digest
      : '');
  let adoption: any = null;
  let nativeView: any = null;
  let nativeOutputSignature = '';
  let connection = detail.connection;
  let busy = false;
  let inspection: any = null;
  let observedOperation =
    draft.pending?.submission?.id ||
    draft.lastOperation ||
    (detail.activity?.records || []).find((record: any) => record.kind === 'browser')?.id;
  let polling: ReturnType<typeof setTimeout> | undefined;
  let inspectionEpoch = 0;
  let pendingSignature = '';
  let steeringFailureVisible = false;
  let stopped = false;
  const answers = new Map<string, QuestionAnswers>();
  const shell = el('section', {
    className: 'stack execution-panel work-stage task-conversation-flow',
    'aria-label': '需求进展',
  });
  const live = el('div', { className: 'work-live stack', 'aria-live': 'polite' });
  const decisions = el('div', { className: 'work-decisions stack' });
  const output = el('div', { className: 'work-output stack', 'aria-label': '工作回复' });
  const guidance = el('div', { className: 'work-guidance stack' });
  const supplement = el('div', { className: 'work-supplement stack', 'aria-live': 'polite' });
  const firstWork =
    !(detail.activity?.records || []).length &&
    !draft.lastOperation &&
    !draft.pending &&
    !draft.nativeDelivery &&
    !draft.sessionCreation &&
    !draft.adoptionId &&
    !draft.feedback;
  const outcome =
    text(detail.requirement?.task?.outcome) || text(detail.requirement?.task?.intake?.text);
  const initialInstruction =
    firstWork && !retained && outcome
      ? outcome.length <= 6500
        ? outcome
        : '开始处理“' + text(detail.work?.title) + '”，完整要求见这项需求的内容。'
      : '';
  const input = el('textarea', {
    placeholder: firstWork
      ? '目标已带入，也可以在开始前补充要求…'
      : '补充要求、提供材料，或说说接下来要完成什么…',
    'aria-label': '本次工作要求',
    value: authorizedStart?.instruction || draft.text || initialInstruction,
    rows: '3',
    maxlength: '8192',
  });
  // Say plainly which item this turn is scoped to; otherwise the reader cannot
  // tell why the agent will not touch the other items.
  const itemScope = el('p', { className: 'notice', role: 'status', hidden: !selectedItem });
  if (proposalPurpose === 'work-items') {
    itemScope.hidden = false;
    itemScope.textContent =
      '这次只让 AI 读需求并提出工作项拆分，不会改动任何工程。提议生成后回到「计划与验收 → 怎么拆」，用「读取 AI 的拆分」采纳。';
  }
  if (selectedItem && !proposalPurpose) {
    itemScope.append(
      `本次只处理工作项 ${selectedItem}。${' '}`,
      button(
        '改为处理整个需求',
        () => {
          const next = new URLSearchParams(location.search);
          next.delete('item');
          next.delete('itemDigest');
          next.delete('itemSource');
          ctx.navigate(location.pathname + '?' + next);
        },
        'button quiet small',
      ),
    );
    const planLocation = new URLSearchParams(ctx.query);
    planLocation.set('view', 'requirement');
    for (const key of ['item', 'itemDigest', 'itemSource', 'purpose']) planLocation.delete(key);
    itemScope.append(
      button(
        '返回计划核对',
        () => ctx.navigate(location.pathname + '?' + planLocation),
        'button quiet small',
      ),
    );
    // Resolve the exact declaration selected in the plan, without silently
    // upgrading a saved link to a different work-item version or source.
    void api('/api/product/work/' + encodeURIComponent(task) + '/work-items', {
      signal: ctx.signal,
    })
      .then((data: any) => {
        if (ctx.signal.aborted) return;
        const found = (data?.items ?? []).find((row: any) => row.item?.id === selectedItem);
        if (
          !selectedWorkItem ||
          !/^[a-f0-9]{64}$/.test(selectedWorkItem.declarationDigest) ||
          stable(found?.selection) !== stable(selectedWorkItem) ||
          !selectedItemSource ||
          !found.item.sources.includes(selectedItemSource) ||
          found.readiness?.state !== 'available'
        )
          throw new Error('工作项版本、工程或前置交接需要重新核对，请返回计划后再开始。');
        selectedItemVerified = true;
        if (itemScope.firstChild)
          itemScope.firstChild.textContent = `本次只处理工作项「${found.item.title}」，从工程 ${selectedItemSource} 开始。 `;
      })
      .catch((error) => {
        if (!ctx.signal.aborted && itemScope.firstChild)
          itemScope.firstChild.textContent = errorMessage(error) + ' ';
      });
    // The reader just chose "work on this item"; put the cursor where they type.
    queueMicrotask(() => {
      if (ctx.signal.aborted) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }
  const status = el(
    'small',
    { role: 'status' },
    draft.pending ? '正在确认上次操作，你的输入已保留。' : '可以在这里补充要求。',
  );
  const controls = el('div', { className: 'actions' });
  const send = button('继续处理', () => run(() => begin()), 'button primary');
  const recover = button('继续处理', () => run(recoverDelivery), 'button secondary');
  recover.hidden = true;
  recover.dataset.action = 'reconcile-delivery';
  const recoveryHint = el('small', { className: 'muted', hidden: true });
  const recoveryIssueText = el('p', {});
  const recoveryDetails = el(
    'details',
    { className: 'work-technical-details', hidden: true },
    el('summary', {}, '技术详情'),
    recoveryIssueText,
  );
  const composerTitle = el('h3', {}, firstWork ? '开始这项需求' : '继续这项需求');
  const inputHint = el('p', { className: 'work-input-hint', hidden: true });
  const composer = el(
    'div',
    { className: 'composer work-composer' },
    el(
      'div',
      { className: 'work-composer-heading' },
      composerTitle,
      itemScope,
      initialInstruction
        ? el(
            'p',
            { className: 'muted' },
            detail.connection?.enabled
              ? '当前需求已带入下面，可以直接开始，也可以补充要求。'
              : '当前需求已带入下面；连接处理服务后就可以开始。',
          )
        : null,
    ),
    input,
    inputHint,
    el('div', { className: 'composer-footer' }, status, controls),
    recoveryHint,
    recoveryDetails,
  );
  send.dataset.action = 'continue-work';
  controls.append(send, recover);
  if (
    !proposalPurpose &&
    !selectedWorkItem &&
    !draft.feedback &&
    !draft.adoptionId &&
    !draft.nativeDelivery &&
    !draft.pending &&
    !startIntent
  ) {
    composer.append(
      el(
        'details',
        { className: 'work-advanced' },
        el('summary', {}, '高级工作方式'),
        el(
          'p',
          { className: 'muted' },
          '需要明确选择已采用的技能并发送单次原生回合时，可使用人工核对入口。持续交付不自动继承这类选择。',
        ),
        link(
          '选择技能并核对原生回合',
          '/tasks/' + encodeURIComponent(task) + '/agent',
          'button secondary',
        ),
      ),
    );
  }
  const transcript = el(
    'div',
    { className: 'task-conversation-transcript' },
    decisions,
    live,
    guidance,
    output,
    supplement,
  );
  shell.append(transcript, composer);
  const adoptionPanel = el('section', {
    className: 'notice stack',
    hidden: !draft.adoptionId && !draft.feedback && !adoptionIssue,
  });
  transcript.prepend(adoptionPanel);

  const persist = () => {
    if (ctx.signal.aborted || !preserveLegacyReplyBarriers()) return;
    draft.text = input.value;
    if (inputDraft) draft.inputSnapshotId = inputDraft.id;
    else delete draft.inputSnapshotId;
    const { steering: _steering, ...control } = draft;
    // Keep an older retained receipt until an exact pointer exists. New receipt
    // records are independent and never republished with command state.
    saveDraft(draftKey, readDraft(draftKey + ':steering') ? control : draft);
  };
  const inputIdentity = (): string | undefined => {
    const current = readDraft<ExecutionInputDraft>(inputKey);
    if (current?.id !== inputDraft?.id)
      throw new Error('另一页面已保存更新的输入。当前内容仍在本页，请核对后再发送。');
    return inputDraft?.id;
  };
  input.addEventListener('input', () => {
    if (ctx.signal.aborted) return;
    if (
      draft.startRequestId &&
      startIntent?.id === draft.startRequestId &&
      !startIntent.expectedConfigDigest &&
      input.value.trim() !== startIntent.instruction
    )
      delete draft.startRequestId;
    draft.text = input.value;
    const next = { id: requestId(), text: input.value };
    saveDraft(inputKey, next);
    if (stable(readDraft(inputKey)) !== stable(next))
      message('浏览器无法保存这次输入，请保留当前页面。', 'error');
    else {
      inputDraft = next;
      message('草稿已自动保存。');
    }
    updateButton();
  });
  const active = () => !stopped && !ctx.signal.aborted;
  const updateButton = () => {
    const hasInput = Boolean(input.value.trim());
    const nativeObservationOnly =
      Boolean(draft.nativeDelivery) &&
      !unresolvedSteering() &&
      (!hasInput || (!canSteer() && !nativeView?.continuationBasis));
    const inspectionObservationOnly =
      !draft.nativeDelivery &&
      !draft.pending &&
      !draft.sessionCreation &&
      inspection?.connected &&
      !terminal.has(inspection.state);
    // Observation has one home in the status area. The composer only offers an
    // actual send/continuation, or recovery of its own retained submission.
    send.hidden = nativeObservationOnly || Boolean(inspectionObservationOnly);
    send.disabled = busy || !detail.requirement?.task || !!adoptionIssue;
    composerTitle.textContent = draft.nativeDelivery
      ? canSteer()
        ? '补充要求'
        : nativeView?.continuationBasis
          ? '继续这项需求'
          : '补充后续要求'
      : firstWork && !observedOperation
        ? '开始这项需求'
        : '继续这项需求';
    inputHint.hidden = !(hasInput && (nativeObservationOnly || inspectionObservationOnly));
    inputHint.textContent = '补充内容已保留。待进展更新或上方的问题解决后，就可以继续发送。';
    send.textContent = unresolvedSteering()
      ? '查看发送结果'
      : draft.nativeDelivery
        ? canSteer() && input.value.trim()
          ? '发送补充'
          : nativeView?.continuationBasis && input.value.trim()
            ? '继续处理'
            : '刷新进展'
        : draft.pending
          ? '查看处理进展'
          : draft.sessionCreation
            ? '连接并继续'
            : inspection?.connected && !terminal.has(inspection.state)
              ? '查看进展'
              : proposalPurpose === 'work-items'
                ? '整理计划'
                : connection?.enabled
                  ? firstWork && !observedOperation
                    ? '开始处理'
                    : '继续处理'
                  : detail.capabilities?.startLocalHost
                    ? '连接并开始'
                    : '准备开始';
    renderRecovery();
  };
  const message = (value: string, tone = '') => {
    status.textContent = value;
    status.className = tone;
  };
  const showError = (error: unknown, heading = '操作尚未完成，输入已保留。') => {
    if (!active() || (error instanceof DOMException && error.name === 'AbortError')) return;
    const start = readDraft<DeliveryStartIntent>(startIntentKey);
    const recoverCreation =
      start?.task === task &&
      start.creationDraftId &&
      (draft.startRequestId === start.id || authorizedStart?.id === start.id) &&
      !draft.nativeDelivery &&
      !draft.pending
        ? start.creationDraftId
        : null;
    message(heading, 'error');
    guidance.replaceChildren(
      el(
        'div',
        { className: 'notice error', role: 'alert' },
        heading,
        el('details', {}, el('summary', {}, '查看原因'), el('p', {}, errorMessage(error))),
        recoverCreation
          ? link(
              '重新核对创建资料',
              '/app?draft=' + encodeURIComponent(recoverCreation),
              'button secondary',
            )
          : null,
      ),
    );
  };
  const run = async (operation: () => Promise<void>) => {
    if (busy || !active()) return;
    busy = true;
    updateButton();
    try {
      await operation();
    } catch (error) {
      showError(error);
    } finally {
      busy = false;
      updateButton();
    }
  };
  const get = (path: string) => api(path, { signal: ctx.signal });
  // Writes keep their original request identity if the view is closed mid-flight.
  const post = (path: string, body: unknown) =>
    api(path, { method: 'POST', body: JSON.stringify(body) });
  const samePreparedRequest = (record: any, submission: any) =>
    record?.request?.taskId === task && stable(record.request.input) === stable(submission);

  function feedbackCanClose(): boolean {
    if ((!draft.adoptionId && !draft.feedback) || draft.pending || draft.sessionCreation)
      return false;
    if (draft.nativeDelivery) {
      const value = nativeView;
      const target =
        draft.feedback ||
        (adoption?.nextAction?.feedbackId && adoption.nextAction.selection
          ? { id: adoption.nextAction.feedbackId, ...adoption.nextAction.selection }
          : null);
      if (
        !value ||
        !target ||
        stable(value.feedback) !== stable(target) ||
        value.id !== draft.nativeDelivery.id ||
        value.issue ||
        value.advancing ||
        value.pendingRequests > 0
      )
        return false;
      const inactive = ['idle', 'notLoaded'].includes(
        value.nativeGoal?.observation?.thread?.status?.type,
      );
      return (
        (value.state === 'awaiting-review' && value.nativeState === 'complete' && inactive) ||
        (value.state === 'stopped' && value.stopCheck?.state === 'confirmed') ||
        (value.state === 'failed' && !value.nativeGoal && !value.nativeGoalReady)
      );
    }
    const target = draft.feedback
      ? {
          feedbackId: draft.feedback.id,
          selection: { sequence: draft.feedback.sequence, digest: draft.feedback.digest },
        }
      : adoption?.nextAction;
    return (
      !!inspection &&
      terminal.has(inspection.state) &&
      !inspection.pending?.length &&
      !!target?.feedbackId &&
      inspection.request?.input?.feedback === target.feedbackId &&
      stable(inspection.request?.input?.feedbackSelection) === stable(target.selection)
    );
  }

  function feedbackExitControl(): HTMLElement | null {
    if (!feedbackCanClose()) return null;
    return button(
      '结束本次反馈处理',
      () =>
        run(async () => {
          // Recheck the original operation before releasing its local activity lock.
          await observe();
          if (!feedbackCanClose()) throw new Error('原工作尚未确认结束，请继续核对本次请求。');
          const archiveKey = 'finished-feedback:' + task + ':' + feedbackKey();
          const archived = {
            ...(draft.adoptionId ? { adoptionId: draft.adoptionId } : {}),
            ...(draft.feedback ? { feedback: draft.feedback } : {}),
            ...(draft.nativeDelivery ? { nativeDelivery: draft.nativeDelivery } : {}),
            ...(draft.lastOperation ? { lastOperation: draft.lastOperation } : {}),
          };
          saveDraft(archiveKey, archived);
          if (stable(readDraft(archiveKey)) !== stable(archived))
            throw new Error('无法保留原处理记录，暂未关闭本次反馈。');
          delete draft.adoptionId;
          delete draft.feedback;
          delete draft.nativeDelivery;
          persist();
          const saved = readDraft<ExecutionDraft>(draftKey);
          if (!saved || saved.adoptionId || saved.feedback || saved.nativeDelivery)
            throw new Error('本机状态尚未保存，请保留当前记录后重试。');
          if (polling) clearTimeout(polling);
          ctx.navigate('/app/work/' + encodeURIComponent(task));
        }),
      'button secondary',
    );
  }

  async function loadAdoption(): Promise<void> {
    if (adoptionIssue) throw new Error(adoptionIssue);
    if (!draft.adoptionId && !draft.feedback) return;
    const selected = draft.adoptionId;
    const localFeedback = draft.feedback ? { ...draft.feedback } : null;
    const identity = feedbackKey();
    const value = localFeedback
      ? await get(
          product +
            '/feedback/' +
            encodeURIComponent(localFeedback.id) +
            '/continuation?' +
            new URLSearchParams({
              sequence: String(localFeedback.sequence),
              digest: localFeedback.digest,
            }),
        )
      : await get(base + '/team/feedback/' + encodeURIComponent(selected!));
    if (!active() || feedbackKey() !== identity) return;
    if (localFeedback) {
      if (
        value.taskId !== task ||
        value.feedbackId !== localFeedback.id ||
        value.selection?.sequence !== localFeedback.sequence ||
        value.selection?.digest !== localFeedback.digest ||
        value.executed !== false
      )
        throw new Error('反馈记录与所选版本不一致，请返回反馈列表重新选择。');
    } else {
      if (value.id !== selected || value.taskId !== task || value.record?.input?.id !== selected)
        throw new Error('反馈来源与本地工作不一致，请重新打开原反馈。');
      if (value.state !== 'saved' || !value.feedback)
        throw new Error('这条反馈尚未完整保存，请先回团队需求核对采纳结果。');
    }
    if (!value.nextAction) throw new Error('这条反馈的处理条件尚未确认，请返回反馈列表重新读取。');
    adoption = value;
    const report = localFeedback ? value.report : value.record.feedback;
    adoptionPanel.replaceChildren(
      el('h3', {}, localFeedback ? '正在处理这条反馈' : '正在处理团队反馈'),
      el('p', { className: 'prose' }, text(report?.actual)),
      report?.expected
        ? el('p', { className: 'muted' }, '期望：' + text(report.expected))
        : document.createDocumentFragment(),
      el(
        'p',
        { className: 'muted' },
        localFeedback
          ? '已选定这条反馈的保存版本，后续处理会保留原成果和工作关联。'
          : value.record.mapping
            ? '已保留原团队反馈、成果版本和本地工作。'
            : '按已保存的本地工作反馈继续。',
      ),
      el('p', { className: 'muted' }, '本次修改会沿这条反馈的准确版本继续交付。'),
      link(
        '查看反馈列表',
        '/app/work/' + encodeURIComponent(task) + '?view=feedback',
        'button quiet small',
      ),
    );
    const prior = readDraft<ExecutionDraft>('finished-feedback:' + task + ':' + identity);
    const priorMatches = localFeedback
      ? stable(prior?.feedback) === stable(localFeedback)
      : prior?.adoptionId === selected;
    if (priorMatches && (prior?.nativeDelivery || prior?.lastOperation)) {
      adoptionPanel.append(
        button(
          '查看上次处理记录',
          () =>
            run(async () => {
              if (draft.pending || draft.nativeDelivery) {
                await observe();
                return;
              }
              if (prior.nativeDelivery) draft.nativeDelivery = prior.nativeDelivery;
              if (prior.lastOperation)
                draft.lastOperation = observedOperation = prior.lastOperation;
              persist();
              await observe();
            }),
          'button secondary small',
        ),
      );
    }
    if (inspection && !draft.nativeDelivery) renderInspection(inspection);
    if (!input.value.trim() && !draft.pending && !draft.nativeDelivery) {
      input.value = '请处理这条已保存的反馈，修正后提供可复核的成果，并核对原验收条件。';
    }
    if (value.nextAction.blockedReason) {
      adoptionPanel.append(
        el('p', { className: 'notice warning' }, '原工作目前无法继续，请先核对执行状态。'),
        el(
          'details',
          {},
          el('summary', {}, '查看原因'),
          el('p', {}, value.nextAction.blockedReason),
        ),
        button('重新核对反馈', () => run(loadAdoption), 'button secondary'),
      );
    }
  }

  async function readNativeOutput(value: any): Promise<void> {
    const goal = value.nativeGoal;
    if (!goal?.threadId || !goal.goalIdentityDigest) return;
    const signature = stable([
      value.id,
      goal.goalIdentityDigest,
      goal.turns,
      goal.historyComplete,
      goal.historyIssue,
    ]);
    if (signature === nativeOutputSignature) return;
    nativeOutputSignature = signature;
    try {
      const result = await get(base + '/results?delivery=' + encodeURIComponent(value.id));
      if (!active() || nativeView?.id !== value.id || nativeOutputSignature !== signature) return;
      const archived = result.nativeGoal;
      if (
        !archived ||
        archived.taskId !== task ||
        archived.delivery !== value.id ||
        archived.requestDigest !== value.requestDigest ||
        archived.nativeRequestDigest !== goal.requestDigest ||
        archived.threadId !== goal.threadId ||
        archived.goalIdentityDigest !== goal.goalIdentityDigest ||
        !Array.isArray(archived.turns)
      )
        throw new Error('归档输出与本次交付不一致。');
      const turnState: Record<string, string> = {
        completed: '处理已结束',
        failed: '未完成',
        interrupted: '已中断',
        inProgress: '正在处理',
        running: '正在处理',
        cancelled: '已取消',
        unknown: '进展暂未更新',
      };
      const label = (turn: any) => turnState[text(turn.state)] || '进展暂未更新';
      // Display the server-verified declaration as prose. Unrecognized JSON and
      // mismatched identities remain ordinary replies; raw originals stay readable.
      const renderReply = (entry: any, turn: any): HTMLElement => {
        const raw = text(entry.text);
        const declaration = turn.resultDeclaration;
        const selected = Array.isArray(archived.selectedResults)
          ? archived.selectedResults.filter(
              (selection: any) =>
                entry.phase === 'final_answer' &&
                !entry.truncated &&
                turn.resultScanComplete === true &&
                declaration?.messageId === entry.id &&
                selection.reportDigest === declaration.reportDigest &&
                selection.origin?.kind === 'native-goal-turn' &&
                selection.origin.delivery === value.id &&
                selection.origin.threadId === goal.threadId &&
                selection.origin.goalIdentityDigest === goal.goalIdentityDigest &&
                selection.origin.turnId === turn.turnId &&
                selection.origin.turnDigest === turn.digest &&
                selection.origin.messageId === entry.id &&
                selection.origin.requestDigest === archived.nativeRequestDigest &&
                selection.report?.kind === 'clinx-goal-results' &&
                selection.report.taskId === task &&
                selection.report.delivery === value.id &&
                text(selection.report.summary).trim(),
            )
          : [];
        if (selected.length !== 1) return renderTextDocument(raw);
        let prose = '';
        if (!raw.trim().startsWith('{')) {
          const block = raw.match(
            /^(`{3,})clinx-goal-results[\t ]*\r?\n[\s\S]*?\r?\n\1[\t ]*(?=\r?$)/m,
          );
          if (!block || block.index === undefined) return renderTextDocument(raw);
          prose = (raw.slice(0, block.index) + raw.slice(block.index + block[0].length)).trim();
        }
        const summary = text(selected[0].report.summary).trim();
        return el(
          'div',
          { className: 'stack work-readable-reply' },
          prose ? renderTextDocument(prose) : null,
          prose === summary ? null : renderTextDocument(summary),
          el(
            'details',
            { className: 'work-history work-original-reply' },
            el('summary', {}, '技术详情'),
            renderTextDocument(raw),
          ),
        );
      };
      const replyBody = (turn: any): HTMLElement => {
        const body = el('div', { className: 'work-reply-body stack' });
        const messages = (turn.output?.messages || []).filter((entry: any) =>
          text(entry.text).trim(),
        );
        const finals = messages.filter((entry: any) => entry.phase === 'final_answer');
        const main = finals.length ? finals : messages.slice(-1);
        const updates = messages.filter((entry: any) => !main.includes(entry));
        body.append(
          ...(main.length
            ? main.map((entry: any) => renderReply(entry, turn))
            : [el('p', { className: 'muted' }, '这轮暂未保存可阅读的回复。')]),
        );
        if (updates.length)
          body.append(
            el(
              'details',
              { className: 'work-history work-reply-updates' },
              el('summary', {}, '过程说明 · ' + updates.length),
              updates.map((entry: any) => renderTextDocument(text(entry.text))),
            ),
          );
        if (turn.issue || turn.output?.incomplete)
          body.append(el('p', { className: 'muted' }, '目前只能显示这条回复的一部分。'));
        return body;
      };
      output.replaceChildren();
      const latest = archived.turns[0];
      if (latest)
        output.append(
          el(
            'section',
            { className: 'work-latest-reply' },
            el('header', { className: 'work-reply-heading' }, el('h3', {}, '最近回复')),
            replyBody(latest),
          ),
        );
      if (archived.turns.length > 1)
        output.append(
          el(
            'details',
            { className: 'work-history' },
            el('summary', {}, '此前回复 · ' + (archived.turns.length - 1)),
            archived.turns
              .slice(1)
              .map((turn: any) =>
                el(
                  'details',
                  { className: 'work-history-entry' },
                  el('summary', {}, label(turn)),
                  replyBody(turn),
                ),
              ),
          ),
        );
      if (!archived.historyComplete || archived.historyIssue)
        output.append(
          el('p', { className: 'notice warning' }, '目前只能显示部分回复，完整内容暂时不可用。'),
        );
    } catch (error) {
      if (active() && nativeOutputSignature === signature) {
        nativeOutputSignature = '';
        output.replaceChildren(
          el(
            'div',
            { className: 'notice warning stack' },
            el('p', {}, '暂时无法显示最新回复，已有内容已保留。'),
            el(
              'details',
              { className: 'work-technical-details' },
              el('summary', {}, '技术详情'),
              el('p', {}, errorMessage(error)),
            ),
          ),
        );
      }
    }
  }

  function acceptNative(value: any): void {
    if (!active()) return;
    const retained = draft.nativeDelivery;
    const goal = value?.nativeGoal;
    if (
      !retained ||
      value.kind !== 'delivery-delegation' ||
      value.driver !== 'native-goal' ||
      value.version !== 2 ||
      value.id !== retained.id ||
      value.taskId !== task ||
      value.inputDigest !== retained.inputDigest ||
      !/^[a-f0-9]{64}$/.test(value.requestDigest || '') ||
      (retained.requestDigest && retained.requestDigest !== value.requestDigest) ||
      (goal &&
        (goal.request?.id !== value.id ||
          goal.request?.taskId !== task ||
          !Array.isArray(goal.pending)))
    )
      throw new Error('交付记录与已保留请求不一致，当前没有启动替代工作。');
    nativeView = value;
    shell.dataset.deliveryState = value.state;
    shell.dataset.deliveryId = value.id;
    shell.dispatchEvent(new CustomEvent('clinx-delivery-state', { bubbles: true, detail: value }));
    retained.requestDigest = value.requestDigest;
    retained.state = value.state;
    const dispatched = goal?.goalDispatched === true || !!goal?.goal;
    const knownNotDispatched =
      value.state === 'blocked' &&
      value.nativeState === null &&
      goal?.submission === 'not-sent' &&
      goal.goalDispatched === false &&
      value.continuationBasis?.id === value.id &&
      value.continuationBasis.requestDigest === value.requestDigest;
    shell.dataset.deliveryDispatched = String(dispatched);
    if (knownNotDispatched) {
      retained.acknowledged = false;
      if (
        !input.value.trim() &&
        inputDraft?.id === retained.inputId &&
        readDraft<ExecutionInputDraft>(inputKey)?.id === retained.inputId
      )
        input.value = retained.instruction;
    }
    if (value.state !== 'unknown' && dispatched && goal?.threadId && !retained.acknowledged) {
      if (
        input.value.trim() === retained.instruction &&
        inputDraft?.id === retained.inputId &&
        readDraft<ExecutionInputDraft>(inputKey)?.id === retained.inputId
      )
        input.value = '';
      retained.acknowledged = true;
    }
    if (active()) {
      const key = draftKey + ':native:' + retained.id;
      const previous = readDraft<ExecutionDraft['nativeDelivery']>(key);
      saveDraft(key, {
        ...retained,
        acknowledged: knownNotDispatched ? false : retained.acknowledged || previous?.acknowledged,
      });
    }
    const advancing = value.advancing === true && !!value.observationConnected && !!goal?.connected;
    shell.dataset.deliveryAdvancing = String(advancing);
    shell.dataset.deliveryConnected = String(!!value.observationConnected && !!goal?.connected);
    const nativeLimit =
      value.nativeState === 'usageLimited'
        ? {
            title: '服务额度不足',
            detail:
              '处理服务的可用额度不足。你的要求和已有成果已保留；额度恢复后，可以从这里继续。',
          }
        : value.nativeState === 'budgetLimited'
          ? {
              title: '本次预算已用尽',
              detail:
                '这次处理已达到预算上限。你的要求和已有成果已保留；调整预算后，可以从这里继续。',
            }
          : null;
    const observedUsageFailure =
      !nativeLimit && goal?.observedFailure?.code === 'usageLimitExceeded';
    const observedModelFailure = goal?.observedFailure?.code === 'modelNotFound';
    const failedModel = observedModelFailure ? text(goal?.nativePolicy?.model).trim() : '';
    const modelConnection = observedModelFailure
      ? link('查看 Codex 连接', '/app/settings/connection', 'button secondary small')
      : null;
    if (modelConnection) modelConnection.dataset.progressControl = 'model-connection';
    const readOnlyPolicy =
      knownNotDispatched &&
      (goal?.nativePolicy?.sandbox === 'read-only' ||
        goal?.nativePolicy?.sandbox?.type === 'readOnly');
    const policyConnection = readOnlyPolicy
      ? link('查看 Codex 连接', '/app/settings/connection', 'button secondary small')
      : null;
    if (policyConnection) policyConnection.dataset.progressControl = 'policy-connection';
    const states: Record<string, string> = {
      authorizing: '正在准备',
      preparing: '正在准备',
      running: advancing ? '正在处理' : '进展暂未更新',
      'awaiting-decision': '需要你补充或确认',
      'awaiting-review': '请查看成果',
      blocked: nativeLimit?.title || '暂时无法继续',
      stopped: '已停止',
      unknown: '进展暂未更新',
      failed: '处理未完成',
    };
    const focusedControl = [
      'refresh',
      'stop',
      'options',
      'details',
      'model-connection',
      'policy-connection',
    ].find(
      (name) =>
        live.querySelector('[data-progress-control="' + name + '"]') === document.activeElement,
    );
    const optionsWereOpen =
      live.querySelector<HTMLDetailsElement>('.work-progress-options')?.open === true;
    const detailsWereOpen =
      live.querySelector<HTMLDetailsElement>('.work-technical-details')?.open === true;
    const refresh = button(
      '刷新进展',
      () =>
        run(async () => {
          const updated = await post(base + '/deliveries/' + value.id + '/observe', {});
          acceptNative(updated);
        }),
      'button quiet small',
    );
    refresh.dataset.progressControl = 'refresh';
    refresh.dataset.action = 'refresh-progress';
    const actions = el('div', { className: 'actions' });
    const needsRefresh =
      ['blocked', 'unknown', 'failed'].includes(value.state) ||
      (value.state === 'running' && !advancing);
    if (needsRefresh) actions.append(refresh);
    else {
      const more = el(
        'details',
        { className: 'work-progress-options' },
        el('summary', { 'data-progress-control': 'options' }, '更多操作'),
        el('div', { className: 'actions' }, refresh),
      );
      if (optionsWereOpen) more.setAttribute('open', '');
      actions.append(more);
    }
    const finish = feedbackExitControl();
    if (finish) actions.append(finish);
    if (
      !knownNotDispatched &&
      ['running', 'awaiting-decision', 'blocked', 'unknown', 'preparing', 'authorizing'].includes(
        value.state,
      )
    ) {
      const stop = button(
        retained.stopRequested ? '正在确认停止' : '停止处理',
        () =>
          run(async () => {
            if (draft.nativeDelivery?.stopRequested) {
              await observe();
              return;
            }
            retained.stopRequested = true;
            persist();
            assertRetainedNative(retained);
            try {
              acceptNative(
                await post(base + '/deliveries/' + value.id + '/cancel', {
                  requestDigest: value.requestDigest,
                }),
              );
            } catch (error) {
              showError(error, '暂时未能确认是否已停止。你的内容已保留，请稍后刷新进展。');
              await observe();
            }
          }),
        'button quiet small',
      );
      stop.dataset.progressControl = 'stop';
      stop.disabled = !!retained.stopRequested;
      actions.append(stop);
    }
    const technicalIssue = text(
      value.issue || goal?.nativeIssue || (knownNotDispatched ? value.message : ''),
    );
    const technicalDetails = technicalIssue
      ? el(
          'details',
          { className: 'work-technical-details' },
          el('summary', { 'data-progress-control': 'details' }, '技术详情'),
          el('p', {}, technicalIssue),
        )
      : null;
    if (technicalDetails && detailsWereOpen) technicalDetails.setAttribute('open', '');
    live.replaceChildren(
      el(
        'section',
        { className: 'work-status stack' },
        el(
          'div',
          { className: 'work-status-heading' },
          badge(
            states[value.state] || states.unknown!,
            value.state === 'running' && advancing ? 'blue' : 'amber',
          ),
          actions,
        ),
        el(
          'p',
          {},
          value.state === 'awaiting-review' && value.nativeState === 'complete'
            ? '这次处理已结束。请查看回复与成果，看看是否符合预期；也可以继续提出修改。'
            : value.state === 'blocked'
              ? knownNotDispatched
                ? '还没有开始处理。你的要求已保留，请先查看需要解决的问题，再从下方开始。'
                : nativeLimit?.detail ||
                  '暂时无法继续处理。你的要求和已有成果已保留，可以刷新进展或查看需要解决的问题。'
              : value.state === 'running'
                ? advancing
                  ? '正在为你处理，需要你补充信息或确认时会在这里提醒。'
                  : !value.observationConnected || !goal?.connected
                    ? '暂时连不上处理服务。你的要求和已有成果已保留，可以稍后刷新进展。'
                    : '暂时没有新的进展。你的要求已保留，可以稍后回来查看。'
                : value.state === 'awaiting-decision'
                  ? '有信息或操作需要你确认。处理上方的问题后才能继续。'
                  : ['authorizing', 'preparing'].includes(value.state)
                    ? '正在准备开始处理。你可以留在这里等进展，也可以稍后回来查看。'
                    : value.state === 'stopped'
                      ? '已停止处理。已有内容仍可查看；想接着做，可以在下方补充要求。'
                      : value.state === 'failed'
                        ? '这次处理未能完成。已有内容已保留，你可以查看成果并补充下一步要求。'
                        : '暂时无法确认处理进展。你的要求和已有成果已保留，请稍后刷新进展。',
        ),
        readOnlyPolicy
          ? el(
              'div',
              { className: 'notice warning stack' },
              el('strong', {}, 'Codex 当前为只读模式'),
              el(
                'p',
                {},
                '本次交付尚未启动，原要求和记录已保留。请在 Codex 中确认此工程的工作区写入权限，保留必要的审批限制。若权限由管理员管理，请按现有权限流程处理。',
              ),
              el(
                'p',
                {},
                '确认连接使用正确的设置后，再返回这里点击“继续处理”。Clinx 不会替你修改权限或自动重新提交。',
              ),
              policyConnection,
            )
          : null,
        observedUsageFailure
          ? el(
              'div',
              { className: 'notice warning stack' },
              el('strong', {}, '上次因服务额度不足中断'),
              el(
                'p',
                {},
                '还没有确认当前额度是否恢复。你的要求和已有成果已保留，可以刷新进展查看是否能够继续。',
              ),
            )
          : null,
        observedModelFailure
          ? el(
              'div',
              { className: 'notice warning stack' },
              el('strong', {}, '上次因所选模型不可用中断'),
              el(
                'p',
                {},
                (failedModel ? '这次使用的模型“' + failedModel + '”' : '这次选择的模型') +
                  '当前无法用于这个账号。你的要求和已有成果已保留。',
              ),
              el(
                'p',
                {},
                '请先在原生 Codex 中选择该账号支持的模型，并确认当前连接使用更新后的设置；这里只会核对连接，不会替你修改模型。',
              ),
              el(
                'p',
                {},
                value.continuationBasis
                  ? '模型设置确认后，在下方填写后续要求，再点击“继续处理”重新准备；这条提示不代表新模型已经验证可用。'
                  : '返回这里刷新进展；如果原处理尚未结束，请先点击“停止处理”。确认结束或停止后，在下方填写后续要求，再点击“继续处理”重新准备。原处理未确认结束或停止时，不会发送新的交付。',
              ),
              modelConnection,
            )
          : null,
        technicalDetails,
      ),
    );
    if (focusedControl) {
      let replacement = live.querySelector<HTMLElement>(
        '[data-progress-control="' + focusedControl + '"]',
      );
      const closedDetails = replacement?.closest('details:not([open])');
      if (closedDetails) replacement = closedDetails.querySelector<HTMLElement>('summary');
      if (!replacement || replacement.hasAttribute('disabled')) {
        replacement = live.querySelector<HTMLElement>('.work-status-heading');
        replacement?.setAttribute('tabindex', '-1');
      }
      replacement?.focus({ preventScroll: true });
    }

    const replyable = (goal?.pending || []).filter((entry: any) =>
      [
        'item/tool/requestUserInput',
        'item/commandExecution/requestApproval',
        'item/fileChange/requestApproval',
      ].includes(entry.method),
    );
    renderPending({
      request: { taskId: task, input: { id: value.id } },
      turn: goal?.threadId,
      nativeDelivery: value,
      connected: !!goal?.connected && !!value.observationConnected,
      pending: replyable.map((entry: any) => ({
        ...entry,
        key: stable([value.id, entry.request, entry.turn, entry.basisDigest]),
        nativeRequest: entry.request,
        answering: entry.replyState !== 'unanswered' || !entry.canReply,
      })),
    });
    if (
      (goal?.pending?.length || 0) > replyable.length ||
      value.nativeWaiting?.requiresNativeClient
    )
      decisions.append(
        el(
          'p',
          { className: 'notice warning' },
          '这项确认需要在 Codex 中完成，完成后返回这里刷新进展。',
        ),
      );
    renderSteering();
    void readNativeOutput(value);
    if (
      ['preparing', 'authorizing'].includes(value.state) ||
      (value.observationConnected &&
        goal?.connected &&
        ['running', 'awaiting-decision', 'blocked'].includes(value.state))
    )
      schedulePoll();
    updateButton();
  }

  function unresolvedSteering(): boolean {
    const saved = readSteeringDraft(draftKey);
    if (saved) draft.steering = saved;
    return !!draft.steering && ['saved', 'unknown'].includes(draft.steering.state);
  }

  function canSteer(): boolean {
    const target =
      draft.feedback ||
      (draft.adoptionId && adoption?.nextAction?.feedbackId
        ? { id: adoption.nextAction.feedbackId, ...adoption.nextAction.selection }
        : null);
    return (
      nativeView?.steering?.available === true &&
      !!nativeView.steering.expectedTurnId &&
      !!nativeView.steering.goalIdentityDigest &&
      !unresolvedSteering() &&
      (!target || stable(nativeView.feedback) === stable(target))
    );
  }

  // Recovery is a separate, explicit intent. Ordinary observation never prepares work.
  function recoveryBinding(value: any): DeliveryRecoveryBinding | null {
    const native = value?.nativeGoal;
    const ack = native?.goalAck;
    if (
      value?.driver !== 'native-goal' ||
      value.version !== 2 ||
      value.taskId !== task ||
      !/^[a-f0-9-]{36}$/.test(value.id || '') ||
      !/^[a-f0-9]{64}$/.test(value.inputDigest || '') ||
      !/^[a-f0-9]{64}$/.test(value.requestDigest || '') ||
      native?.submission !== 'acknowledged' ||
      native.goalDispatched !== true ||
      !/^[a-f0-9]{64}$/.test(native.requestDigest || '') ||
      typeof native.threadId !== 'string' ||
      native.threadId.length < 1 ||
      native.threadId.length > 128 ||
      native.request?.id !== value.id ||
      native.request?.taskId !== task ||
      ack?.version !== 1 ||
      ack.id !== value.id ||
      ack.taskId !== task ||
      ack.requestDigest !== native.requestDigest ||
      ack.goal?.threadId !== native.threadId ||
      typeof ack.goal?.objective !== 'string' ||
      ack.goal.objective !== native.request.objective ||
      !Number.isFinite(ack.goal?.createdAt) ||
      ack.goal.createdAt < 0
    )
      return null;
    const identity = {
      threadId: native.threadId,
      objective: ack.goal.objective,
      createdAt: ack.goal.createdAt,
    };
    for (const goal of [native.goalAnchor?.goal, native.goal, native.observation?.goal])
      if (
        goal &&
        stable({
          threadId: goal.threadId,
          objective: goal.objective,
          createdAt: goal.createdAt,
        }) !== stable(identity)
      )
        return null;
    return {
      previousDelivery: { id: value.id, requestDigest: value.requestDigest },
      inputDigest: value.inputDigest,
      nativeRequestDigest: native.requestDigest,
      ...identity,
    };
  }
  function recoveryCandidate(): DeliveryRecoveryBinding | null {
    if (
      proposalPurpose ||
      adoptionIssue ||
      draft.pending ||
      draft.sessionCreation ||
      nativeView?.state !== 'unknown' ||
      nativeView.continuationBasis !== null ||
      nativeView.id !== draft.nativeDelivery?.id ||
      nativeView.pendingRequests !== 0 ||
      nativeView.nativeGoal?.pending?.length ||
      unresolvedSteering()
    )
      return null;
    return recoveryBinding(nativeView);
  }
  const recoveryKey = (value: DeliveryRecoveryBinding) =>
    draftKey + ':recovery:' + value.previousDelivery.id;
  const recoveryScope = (selection = draft.selection) =>
    stable({
      source: selectedItem ? selectedItemSource : selection?.source,
      workItem: selectedWorkItem,
      adoptionId: draft.adoptionId,
      feedback: draft.feedback,
    });
  const sameRecovery = (left: DeliveryRecoveryIntent | null, right: DeliveryRecoveryIntent) =>
    !!left &&
    left.id === right.id &&
    left.checkId === right.checkId &&
    left.inputId === right.inputId &&
    left.instruction === right.instruction &&
    left.scope === right.scope &&
    left.goalIdentityDigest === right.goalIdentityDigest &&
    stable(left.binding) === stable(right.binding);
  function renderRecovery(): void {
    const binding = recoveryCandidate();
    const intent = binding ? readDraft<DeliveryRecoveryIntent>(recoveryKey(binding)) : null;
    recover.hidden = !binding || (!input.value.trim() && intent?.state !== 'submitted');
    recoveryHint.hidden = !binding;
    recoveryDetails.hidden = !binding || !intent?.issue;
    recoveryIssueText.textContent = intent?.issue || '';
    if (!binding) {
      delete shell.dataset.deliveryRecoveryState;
      return;
    }
    shell.dataset.deliveryRecoveryState = intent?.state || 'available';
    recover.textContent = intent?.state === 'submitted' ? '查看进展' : '继续处理';
    recover.disabled =
      busy || !detail.requirement?.task || (intent?.state !== 'submitted' && !input.value.trim());
    recoveryHint.textContent =
      intent?.state === 'submitted'
        ? '你的要求已发送，正在确认处理进展。'
        : intent && (intent.instruction !== input.value || intent.scope !== recoveryScope())
          ? '要求已修改。继续后，会按这里的新要求处理。'
          : intent?.state === 'unknown'
            ? '暂时未能确认是否已继续。你的要求已保留，可以再次查看进展。'
            : intent?.issue
              ? '当前还不能继续。请先解决上方的问题，或稍后刷新进展。'
              : '系统会先确认上一项处理已结束，再按你的新要求继续。';
  }
  async function recoveryOutcome(
    intent: DeliveryRecoveryIntent,
    state: 'blocked' | 'unknown',
    issue: string,
  ): Promise<void> {
    await withExecutionStorageLock(draftKey, () => {
      if (!active()) return;
      const current = readDraft<DeliveryRecoveryIntent>(recoveryKey(intent.binding));
      if (!sameRecovery(current, intent) || current?.state === 'submitted') return;
      const next = { ...current!, state, issue };
      saveDraft(recoveryKey(intent.binding), next);
      if (stable(readDraft(recoveryKey(intent.binding))) !== stable(next))
        throw new Error('无法保存这次续作核对的回执，请保留当前页面。');
    });
    if (active()) renderRecovery();
  }
  function assertRecoveryCurrent(intent: DeliveryRecoveryIntent): void {
    if (
      input.value !== intent.instruction ||
      inputIdentity() !== intent.inputId ||
      inputDraft?.id !== intent.inputId ||
      recoveryScope() !== intent.scope ||
      stable(recoveryCandidate()) !== stable(intent.binding)
    )
      throw new Error('输入或原交付身份已变化。原续作意图与当前输入都已保留，尚未提交新工作。');
  }
  function claimRecoverySubmission(
    intent: DeliveryRecoveryIntent,
    submissionDigest: string,
  ): boolean {
    const current = readDraft<DeliveryRecoveryIntent>(recoveryKey(intent.binding));
    if (!sameRecovery(current, intent) || current?.state === 'submitted') return false;
    const next: DeliveryRecoveryIntent = { ...current!, state: 'submitted', submissionDigest };
    saveDraft(recoveryKey(intent.binding), next);
    if (stable(readDraft(recoveryKey(intent.binding))) !== stable(next))
      throw new Error('无法保留续作提交身份，尚未发送新的工作。');
    return true;
  }
  async function inspectRecovery(intent: DeliveryRecoveryIntent): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(intent.submissionDigest || ''))
      throw new Error('续作请求的准确准备记录暂时不可读，请保留原记录。');
    const value = await get(base + '/deliveries/' + encodeURIComponent(intent.id));
    if (!active()) return;
    const continuation = value.selection?.continuation;
    if (
      value.id !== intent.id ||
      value.taskId !== task ||
      value.driver !== 'native-goal' ||
      value.inputDigest !== intent.submissionDigest ||
      value.selection?.requestId !== intent.id ||
      !text(value.instruction).endsWith(intent.instruction.trim()) ||
      continuation?.delivery !== intent.binding.previousDelivery.id ||
      continuation.requestDigest !== intent.binding.previousDelivery.requestDigest ||
      continuation.nativeRequestDigest !== intent.binding.nativeRequestDigest ||
      continuation.goalIdentityDigest !== intent.goalIdentityDigest
    )
      throw new Error('续作记录与已保存意图不一致，尚未发送替代请求。');
    await withExecutionStorageLock(draftKey, () => {
      if (!active()) return;
      const current = readExecutionDraft(draftKey);
      if (
        current?.nativeDelivery &&
        ![intent.binding.previousDelivery.id, intent.id].includes(current.nativeDelivery.id)
      )
        throw new Error('另一项交付已有保留记录，请先核对当前工作。');
      const retained = {
        id: intent.id,
        inputDigest: intent.submissionDigest!,
        instruction: intent.instruction.trim(),
        ...(intent.inputId ? { inputId: intent.inputId } : {}),
      };
      const { steering: _steering, ...control } = current || { text: input.value };
      saveDraft(draftKey, { ...control, nativeDelivery: retained });
      if (stable(readExecutionDraft(draftKey)?.nativeDelivery) !== stable(retained))
        throw new Error('无法保留原续作请求，当前没有重复发送。');
      draft.nativeDelivery = retained;
    });
    if (active()) acceptNative(value);
  }
  async function recoverDelivery(): Promise<void> {
    const requestedText = input.value;
    const requestedInputId = inputIdentity();
    const requestedScope = recoveryScope();
    await observe();
    if (!active()) return;
    const binding = recoveryCandidate();
    if (!binding) throw new Error('当前交付没有可用于核对的准确原生回执，请继续核对原工作。');
    const previous = readDraft<DeliveryRecoveryIntent>(recoveryKey(binding));
    if (previous?.state === 'submitted') {
      await inspectRecovery(previous);
      return;
    }
    if (!requestedText.trim()) {
      input.focus();
      message('请先写下接下来想完成的事。');
      return;
    }
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(
        stable({
          threadId: binding.threadId,
          objective: binding.objective,
          createdAt: binding.createdAt,
        }),
      ),
    );
    if (!active()) return;
    const goalIdentityDigest = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    if (
      nativeView.nativeGoal?.observation?.goalIdentityDigest &&
      nativeView.nativeGoal.observation.goalIdentityDigest !== goalIdentityDigest
    )
      throw new Error('已保留的原生 Goal 身份不一致，尚未准备新的交付。');
    const intent = await withExecutionStorageLock(draftKey, () => {
      if (!active()) return null;
      if (
        input.value !== requestedText ||
        inputIdentity() !== requestedInputId ||
        inputDraft?.id !== requestedInputId ||
        recoveryScope() !== requestedScope ||
        stable(recoveryCandidate()) !== stable(binding)
      )
        throw new Error('输入或原交付身份已变化，请核对后再明确继续。');
      const shared = readExecutionDraft(draftKey);
      if (shared?.nativeDelivery && shared.nativeDelivery.id !== binding.previousDelivery.id)
        throw new Error('另一页面已保留新的交付，请核对该请求；当前没有另开工作。');
      const saved = readDraft<DeliveryRecoveryIntent>(recoveryKey(binding));
      if (saved?.state === 'submitted') return saved;
      if (
        saved &&
        (!/^[a-f0-9-]{36}$/.test(saved.id) ||
          !/^[a-f0-9-]{36}$/.test(saved.checkId) ||
          saved.goalIdentityDigest !== goalIdentityDigest ||
          stable(saved.binding) !== stable(binding))
      )
        throw new Error('原续作意图的交付身份暂时不一致，尚未准备新工作。');
      const replacing =
        saved && (saved.instruction !== requestedText || saved.scope !== requestedScope);
      if (replacing) {
        // Only this explicit click can replace unsubmitted preparation. Preserve
        // the old intent before invalidating its checkId; a late ready cannot claim it.
        const archiveKey = recoveryKey(binding) + ':retained:' + saved.id + ':' + saved.checkId;
        const archived = readDraft<DeliveryRecoveryIntent>(archiveKey);
        if (archived && stable(archived) !== stable(saved))
          throw new Error('旧续作意图的保留记录不一致，当前没有替换或发送。');
        saveDraft(archiveKey, saved);
        if (stable(readDraft(archiveKey)) !== stable(saved))
          throw new Error('无法保留旧续作意图，当前要求尚未准备。');
      }
      const next: DeliveryRecoveryIntent = {
        id: saved && !replacing ? saved.id : requestId(),
        checkId: requestId(),
        binding,
        goalIdentityDigest,
        instruction: requestedText,
        ...(requestedInputId ? { inputId: requestedInputId } : {}),
        scope: requestedScope,
        state: 'checking',
      };
      persist();
      saveDraft(recoveryKey(binding), next);
      if (stable(readDraft(recoveryKey(binding))) !== stable(next))
        throw new Error('浏览器未能保留续作意图，尚未准备新工作。');
      return next;
    });
    if (!active() || !intent) return;
    renderRecovery();
    if (intent.state === 'submitted') {
      await inspectRecovery(intent);
      return;
    }
    try {
      await prepare(draft.selection, false, intent);
    } catch (error) {
      const saved = readDraft<DeliveryRecoveryIntent>(recoveryKey(intent.binding));
      if (sameRecovery(saved, intent) && saved?.state === 'checking')
        await recoveryOutcome(intent, 'blocked', '这次准备未通过准确性核对，输入与原意图已保留。');
      throw error;
    }
  }

  function renderSteering(): void {
    const retained = readSteeringDraft(draftKey) || draft.steering;
    if (retained) draft.steering = retained;
    if (!retained) {
      supplement.replaceChildren();
      return;
    }
    const states = {
      saved: '补充的发送结果待核对',
      unknown: '补充的发送结果待核对',
      sent: '补充已发送到当前工作',
      observed: '已在原工作记录中确认这条补充',
      blocked: '补充尚未发送',
    };
    supplement.replaceChildren(
      el(
        'section',
        { className: 'notice stack', 'data-steer-state': retained.state },
        el('strong', {}, states[retained.state]),
        el('p', { className: 'prose' }, retained.input.text),
        retained.issue
          ? el('details', {}, el('summary', {}, '查看原因'), el('p', {}, retained.issue))
          : null,
        unresolvedSteering()
          ? button('核对原补充', () => run(inspectSteering), 'button secondary small')
          : el(
              'small',
              { className: 'muted' },
              retained.state === 'blocked'
                ? '输入已保留；当前条件恢复后可以再次发送。'
                : '这条记录确认信息已送达；实际处理结果会显示在交付进展中。',
            ),
      ),
    );
  }

  function acceptSteering(value: any, retained: SteeringDraft): void {
    if (!active()) return;
    if (
      value?.kind !== 'native-delivery-steer' ||
      value.taskId !== task ||
      value.deliveryId !== retained.deliveryId ||
      stable(value.input) !== stable(retained.input) ||
      !['saved', 'sent', 'observed', 'blocked', 'unknown'].includes(value.state)
    )
      throw new Error('补充回执与原请求不一致，请核对原工作；当前没有重复发送。');
    const key = steeringRecordKey(draftKey, retained);
    const previous = readDraft<SteeringDraft>(key);
    if (previous && stable(previous.input) !== stable(retained.input))
      throw new Error('补充原件与已保存身份不同，当前没有发送新请求。');
    const next: SteeringDraft =
      previous &&
      (previous.state === 'observed' ||
        (previous.state === 'sent' && ['saved', 'unknown'].includes(value.state)))
        ? previous
        : { ...retained, state: value.state, issue: text(value.issue) || null };
    // An asynchronous result writes only its original submission, never the
    // current pointer, composer, or another delivery's command draft.
    saveDraft(key, next);
    if (stable(readDraft(key)) !== stable(next))
      throw new Error('浏览器未能保留原补充回执，请保留当前页面并核对原请求。');
    const current = readSteeringDraft(draftKey);
    if (
      current &&
      (current.deliveryId !== retained.deliveryId ||
        current.input.submissionId !== retained.input.submissionId)
    )
      return;
    draft.steering = next;
    if (
      ['sent', 'observed'].includes(next.state) &&
      input.value.trim() === next.input.text &&
      inputDraft?.id === next.inputId &&
      readDraft<ExecutionInputDraft>(inputKey)?.id === next.inputId
    )
      input.value = '';
    if (!['saved', 'unknown'].includes(next.state)) {
      if (steeringFailureVisible) guidance.replaceChildren();
      steeringFailureVisible = false;
      message(
        next.state === 'blocked'
          ? '这条补充尚未发送，输入已保留。'
          : next.state === 'observed'
            ? '已在原工作中确认这条补充，后续进展会继续显示。'
            : '补充已发送到当前工作，后续进展会继续显示。',
      );
    }
    renderSteering();
    updateButton();
  }

  async function inspectSteering(): Promise<void> {
    const retained = readSteeringDraft(draftKey) || draft.steering;
    if (!retained) return;
    draft.steering = retained;
    try {
      const value = await get(
        base +
          '/deliveries/' +
          encodeURIComponent(retained.deliveryId) +
          '/steer/' +
          encodeURIComponent(retained.input.submissionId),
      );
      if (active()) acceptSteering(value, retained);
    } catch (error) {
      if (active()) steeringFailureVisible = true;
      throw error;
    }
  }

  async function steer(): Promise<void> {
    if (unresolvedSteering()) {
      await inspectSteering();
      return;
    }
    const value = nativeView;
    if (!canSteer() || !draft.nativeDelivery || !input.value.trim()) return;
    const retained = await withExecutionStorageLock(draftKey, () => {
      if (!active()) return null;
      const previous = readSteeringDraft(draftKey);
      if (previous && ['saved', 'unknown'].includes(previous.state)) {
        draft.steering = previous;
        return null;
      }
      const inputId = inputIdentity();
      if (
        previous &&
        ['sent', 'observed'].includes(previous.state) &&
        previous.deliveryId === value.id &&
        previous.inputId === inputId &&
        previous.input.text === input.value.trim()
      ) {
        draft.steering = previous;
        input.value = '';
        return null;
      }
      const next: SteeringDraft = {
        deliveryId: value.id,
        ...(inputId ? { inputId } : {}),
        input: {
          submissionId: requestId(),
          requestDigest: value.requestDigest,
          goalIdentityDigest: value.steering.goalIdentityDigest,
          expectedTurnId: value.steering.expectedTurnId,
          text: input.value.trim(),
        },
        state: 'saved',
      };
      const key = steeringRecordKey(draftKey, next);
      saveDraft(key, next);
      if (stable(readDraft(key)) !== stable(next))
        throw new Error('浏览器未能保留这条补充，尚未发送。');
      const pointer = { deliveryId: next.deliveryId, submissionId: next.input.submissionId };
      saveDraft(draftKey + ':steering', pointer);
      if (stable(readDraft(draftKey + ':steering')) !== stable(pointer))
        throw new Error('浏览器未能保留原补充入口，尚未发送。');
      draft.steering = next;
      return next;
    });
    if (!active()) return;
    renderSteering();
    if (!retained) {
      if (unresolvedSteering()) await inspectSteering();
      else updateButton();
      return;
    }
    try {
      acceptSteering(
        await post(
          base + '/deliveries/' + encodeURIComponent(retained.deliveryId) + '/steer',
          retained.input,
        ),
        retained,
      );
    } catch (error) {
      if (!active()) return;
      steeringFailureVisible = true;
      acceptSteering(
        {
          kind: 'native-delivery-steer',
          taskId: task,
          deliveryId: retained.deliveryId,
          input: retained.input,
          state: 'unknown',
          issue: '发送回执暂时无法核对，系统会保留原请求。',
        },
        retained,
      );
      if (!unresolvedSteering()) return;
      showError(error, '补充是否送达仍需核对，原输入已保留。');
      try {
        await inspectSteering();
      } catch {
        // A missing HTTP response never authorizes resubmission on another turn.
      }
    }
  }

  function assertRetainedNative(expected: NonNullable<ExecutionDraft['nativeDelivery']>): void {
    const saved = readExecutionDraft(draftKey)?.nativeDelivery;
    if (!saved || stable(saved) !== stable(expected))
      throw new Error('浏览器未能保留本次原生请求，尚未发送新的操作。');
  }

  function schedulePoll(): void {
    if (polling) clearTimeout(polling);
    if (!active()) return;
    polling = setTimeout(() => {
      if (!active() || !shell.isConnected) return;
      if (busy) {
        schedulePoll();
        return;
      }
      void observe().catch((error) => {
        showError(error, '暂时无法更新工作状态，已保留本次请求。');
      });
    }, 2500);
  }

  function renderOutput(record: any): void {
    output.replaceChildren();
    const messages = record.output?.messages || [];
    const finals = messages.filter((entry: any) => entry.phase === 'final_answer');
    const updates = messages.filter((entry: any) => entry.phase !== 'final_answer');
    if (finals.length) {
      output.append(
        el(
          'section',
          { className: 'work-block' },
          el('h3', {}, '本次工作回复'),
          finals.map((entry: any) =>
            el(
              'div',
              { className: 'stack' },
              renderTextDocument(text(entry.text)),
              entry.truncated
                ? el('p', { className: 'muted' }, '这条回复超过归档长度，显示已保留的部分。')
                : null,
            ),
          ),
        ),
      );
    } else if (updates.length) {
      const latest = updates.at(-1);
      output.append(
        el(
          'section',
          { className: 'work-block' },
          el('h3', {}, '最新进展'),
          renderTextDocument(text(latest.text)),
        ),
      );
    }
    const earlierUpdates = finals.length ? updates : updates.slice(0, -1);
    if (earlierUpdates.length)
      output.append(
        el(
          'details',
          { className: 'work-block' },
          el('summary', {}, '查看之前的进展'),
          earlierUpdates.map((entry: any) => renderTextDocument(text(entry.text))),
        ),
      );
    const changes = (record.output?.fileChanges || []).flatMap((entry: any) => entry.changes || []);
    if (changes.length)
      output.append(
        el(
          'details',
          { className: 'work-block' },
          el('summary', {}, '本次工作记录的代码变化 · ' + changes.length + ' 个文件'),
          changes.map((change: any) =>
            el(
              'section',
              { className: 'stack' },
              el('strong', {}, text(change.path)),
              el('pre', {}, el('code', {}, text(change.diff))),
              change.truncated
                ? el('small', { className: 'muted' }, '显示已保留的差异片段。')
                : null,
            ),
          ),
        ),
      );
    else if (record.output?.diff?.text)
      output.append(
        el(
          'details',
          { className: 'work-block' },
          el('summary', {}, '本次工作记录的代码变化'),
          el('pre', {}, el('code', {}, record.output.diff.text)),
        ),
      );
    if (record.outputIssue || record.output?.incomplete)
      output.append(
        el(
          'p',
          { className: 'notice warning' },
          '工作回复归档不完整。已保留可读取的内容，请结合成果与检查结果核对。',
        ),
      );
  }

  function preserveLegacyReplyBarriers(): boolean {
    for (const [key, value] of legacyReplyBarriers) {
      if (readDraft(key) !== null) continue;
      saveDraft(key, value);
      if (stable(readDraft(key)) !== stable(value)) return false;
    }
    // The independent barriers now own these facts. Do not republish raw keys
    // beside a later operation ID and accidentally give them a new identity.
    for (const request of ownLegacyReplyKeys) delete draft.replies?.[request];
    return true;
  }

  function retainedHostReply(record: any, request: any): unknown | null {
    const operation = text(record.request?.input?.id);
    const key = hostTurnReplyKey(task, operation, request.key);
    const legacyKey = legacyHostTurnReplyKey(task, operation, request.key);
    const unboundKey = legacyHostTurnReplyKey(task, null, request.key);
    return (
      readDraft(key) ??
      readDraft(legacyKey) ??
      readDraft(unboundKey) ??
      legacyReplyBarriers.get(legacyKey) ??
      legacyReplyBarriers.get(unboundKey) ??
      null
    );
  }

  function hostReplyReserved(record: any, request: any): boolean {
    return (
      hostReplyClaims.has(hostTurnReplyKey(task, text(record.request?.input?.id), request.key)) ||
      retainedHostReply(record, request) !== null
    );
  }

  async function retainHostReply(record: any, request: any): Promise<boolean> {
    const operation = text(record.request?.input?.id);
    if (
      !operation ||
      record.request?.taskId !== task ||
      !/^[a-f0-9]{64}$/.test(record.requestDigest || '') ||
      !text(record.turn) ||
      !text(request.key)
    )
      throw new Error('当前答复缺少完整工作身份，请先核对原工作。');
    const key = hostTurnReplyKey(task, operation, request.key);
    hostReplyClaims.add(key);
    renderPending(record);
    try {
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(stable(request.params)),
      );
      const paramsDigest = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');
      const created = await coordinateDraft(
        key,
        () => {
          // A reservation is immutable and belongs to the backend's exact
          // operation/RPC slot. A changed turn or question cannot reopen it.
          if (retainedHostReply(record, request) !== null) return false;
          const current = inspection?.pending?.find((entry: any) => entry.key === request.key);
          if (
            !active() ||
            draft.nativeDelivery ||
            !record.connected ||
            !inspection?.connected ||
            inspection.request?.input?.id !== operation ||
            inspection.requestDigest !== record.requestDigest ||
            inspection.turn !== record.turn ||
            !current ||
            current.answering ||
            pendingRequestBinding(inspection, current) !== pendingRequestBinding(record, request)
          )
            throw new Error('原问题或工作已变化，请先核对当前工作；尚未提交答复。');
          if (!preserveLegacyReplyBarriers())
            throw new Error('浏览器无法保留原答复记录，尚未发送。请保留本页后重试。');
          const reservation: HostTurnReplyReservation = {
            id: requestId(),
            task,
            operation,
            request: request.key,
            requestDigest: record.requestDigest,
            turn: record.turn,
            method: request.method,
            paramsDigest,
          };
          saveDraft(key, reservation);
          if (stable(readDraft(key)) !== stable(reservation))
            throw new Error('浏览器无法保留这次答复，尚未发送。请保留本页，恢复保存后重新提交。');
          return true;
        },
        '浏览器无法协调保存这次答复，尚未发送。请保留本页后重试。',
      );
      if (created) {
        guidance.replaceChildren();
        message('正在提交答复，请稍候。');
      }
      return created;
    } finally {
      hostReplyClaims.delete(key);
      if (active() && !draft.nativeDelivery && inspection?.request?.input?.id === operation)
        renderPending(inspection);
    }
  }

  function pendingRequestBinding(record: any, request: any): string {
    const delivery = record.nativeDelivery;
    return stable({
      task,
      operation: record.request?.input?.id,
      requestDigest: record.requestDigest,
      delivery: delivery
        ? {
            id: delivery.id,
            inputDigest: delivery.inputDigest,
            requestDigest: delivery.requestDigest,
            nativeRequestDigest: delivery.nativeGoal?.requestDigest,
            goalIdentityDigest: delivery.nativeGoal?.goalIdentityDigest,
            thread: delivery.nativeGoal?.threadId,
          }
        : null,
      request: request.nativeRequest || request.key,
      turn: request.turn || record.turn,
      basisDigest: request.basisDigest,
      method: request.method,
      params: request.params,
    });
  }

  function renderPending(record: any): void {
    const pending = record.pending || [];
    const signature = stable({
      requests: pending.map((entry: any) => ({
        binding: pendingRequestBinding(record, entry),
        answering: entry.answering,
        continuation: entry.continuation?.notification ?? null,
        reserved: record.nativeDelivery
          ? !!draft.replies?.[entry.key]
          : hostReplyReserved(record, entry),
      })),
      replies: draft.replies,
      connected: record.connected,
    });
    if (signature === pendingSignature) return;
    pendingSignature = signature;
    decisions.replaceChildren();
    for (const request of pending) {
      const card = el('section', { className: 'panel panel-body stack' });
      const actions = el('div', { className: 'actions' });
      const disconnected = !!record.nativeDelivery && !record.connected;
      const reserved =
        (record.nativeDelivery
          ? !!draft.replies?.[request.key]
          : hostReplyReserved(record, request)) ||
        request.answering ||
        disconnected;
      if (request.method === 'item/tool/requestUserInput') {
        card.append(el('h3', {}, '需要你补充的信息'));
        const questions = request.params?.questions || [];
        const binding = pendingRequestBinding(record, request);
        let answer = answers.get(binding);
        const restoring = !answer;
        if (!answer) {
          answer = {
            values: {},
            saved: {},
            unsaved: new Set<string>(),
            ready: false,
          };
          answers.set(binding, answer);
        }
        const state = answer;
        const values = state.values;
        const ordinary = questions.filter((question: any) => !question.isSecret);
        const progress = el('small', { role: 'status' });
        const savedStatus = el('small', { role: 'status' });
        const syncFields: Array<() => void> = [];
        const validAnswer = (question: any, value: unknown): value is string =>
          typeof value === 'string' &&
          !!value.trim() &&
          value.length <= 8192 &&
          (!question.options?.length ||
            question.isOther === true ||
            question.options.some((option: any) => option.label === value));
        const submit = button(
          '提交回答',
          () =>
            run(async () => {
              if (
                !state.ready ||
                !questions.length ||
                questions.some((question: any) => !validAnswer(question, values[question.id]))
              )
                throw new Error('请回答每一个问题。');
              // Each field owns its own snapshot. A stale page cannot submit over
              // a newer answer from another page, or republish its other fields.
              if (
                state.key &&
                ordinary.some(
                  (question: any) =>
                    stable(readDraft(state.key + ':' + question.id)) !==
                    stable(state.saved[question.id] || null),
                )
              )
                throw new Error(
                  '本机回答草稿已变化或暂时不可读。当前内容仍在本页，请保留本页并核对后再提交。',
                );
              await reply(record, request, {
                answers: Object.fromEntries(
                  questions.map((question: any) => [question.id, values[question.id]]),
                ),
              });
            }),
          'button primary',
        );
        const updateStatus = () => {
          const completed = questions.filter((question: any) =>
            validAnswer(question, values[question.id]),
          ).length;
          progress.textContent =
            '已填写 ' + completed + ' / ' + questions.length + ' 项，全部填写后可提交。';
          submit.disabled =
            reserved || !state.ready || !questions.length || completed !== questions.length;
          savedStatus.className = state.unsaved.size ? 'notice warning' : 'muted';
          savedStatus.textContent = !state.ready
            ? '正在恢复回答草稿…'
            : !state.key || state.unsaved.size
              ? reserved
                ? '部分回答未能保存，请保留当前页面。'
                : '部分回答未能保存，请保留当前页面；尚未提交。'
              : reserved
                ? '答复是否生效，请以当前工作进展为准。'
                : ordinary.some((question: any) => values[question.id]?.trim())
                  ? '普通回答草稿已自动保存，尚未提交。'
                  : '普通回答会自动保存，点击提交后才会发送。';
          savedStatus.hidden = !ordinary.length;
        };
        const editAnswer = (question: any, value: string) => {
          if (ctx.signal.aborted || reserved || !state.ready) return;
          if (!record.nativeDelivery && hostReplyReserved(record, request)) {
            renderPending(record);
            return;
          }
          values[question.id] = value;
          if (!question.isSecret) {
            try {
              if (!state.key) throw new Error('回答草稿不可用');
              const snapshot = { id: requestId(), text: value };
              const key = state.key + ':' + question.id;
              saveDraft(key, snapshot);
              if (stable(readDraft(key)) !== stable(snapshot)) throw new Error('回答草稿未保存');
              state.saved[question.id] = snapshot;
              state.unsaved.delete(question.id);
            } catch {
              state.unsaved.add(question.id);
            }
          }
          updateStatus();
        };
        for (const question of questions) {
          const group = el('div', { className: 'stack' });
          let other: HTMLInputElement | undefined;
          for (const option of question.options || []) {
            const radio = el('input', {
              type: 'radio',
              name: request.key + ':' + question.id,
              value: option.label,
              disabled: reserved || !state.ready,
              onchange: () => {
                if (other) other.value = '';
                editAnswer(question, option.label);
              },
            });
            syncFields.push(() => {
              radio.checked = values[question.id] === option.label;
              radio.disabled = reserved || !state.ready;
            });
            group.append(
              el(
                'label',
                { className: 'actions' },
                radio,
                el(
                  'span',
                  {},
                  option.label,
                  option.description
                    ? el('small', { className: 'muted' }, ' · ' + option.description)
                    : null,
                ),
              ),
            );
          }
          if (!question.options?.length || question.isOther === true) {
            other = el('input', {
              className: 'input',
              type: question.isSecret ? 'password' : 'text',
              autocomplete: 'off',
              'aria-label': text(question.question) || text(question.header) || '请补充信息',
              placeholder: question.options?.length ? '或填写你的回答' : '填写回答',
              disabled: reserved || !state.ready,
              maxlength: '8192',
              oninput: (event: Event) => {
                group.querySelectorAll<HTMLInputElement>('input[type="radio"]').forEach((radio) => {
                  radio.checked = false;
                });
                editAnswer(question, (event.target as HTMLInputElement).value);
              },
            });
            syncFields.push(() => {
              const value = (question.options || []).some(
                (option: any) => option.label === values[question.id],
              )
                ? ''
                : values[question.id] || '';
              if (other!.value !== value) other!.value = value;
              other!.disabled = reserved || !state.ready;
            });
            group.append(other);
          }
          card.append(
            field(text(question.question) || text(question.header) || '请补充信息', group),
          );
        }
        if (questions.some((question: any) => question.isSecret))
          card.append(
            el('p', { className: 'muted' }, '敏感回答只保留在当前页面；刷新或离开后需要重新填写。'),
          );
        card.append(progress, savedStatus);
        state.refresh = () => {
          syncFields.forEach((sync) => sync());
          updateStatus();
        };
        state.refresh();
        if (restoring) {
          // Hash the exact request and questions, not just their reusable IDs.
          // No secret answer enters a key or any browser storage record.
          void (async () => {
            try {
              const digest = await crypto.subtle.digest(
                'SHA-256',
                new TextEncoder().encode(binding),
              );
              if (ctx.signal.aborted || answers.get(binding) !== state) return;
              state.key =
                draftKey +
                ':question-answer:' +
                Array.from(new Uint8Array(digest), (byte) =>
                  byte.toString(16).padStart(2, '0'),
                ).join('');
              for (const question of ordinary) {
                const saved = readDraft<ExecutionInputDraft>(state.key + ':' + question.id);
                state.saved[question.id] = saved;
                if (saved?.id && (saved.text === '' || validAnswer(question, saved.text)))
                  values[question.id] = saved.text;
              }
            } catch {
              // Editing remains available, but never claim a durable local save.
            } finally {
              if (!ctx.signal.aborted && answers.get(binding) === state) {
                state.ready = true;
                state.refresh?.();
              }
            }
          })();
        }
        actions.append(submit);
      } else {
        card.append(el('h3', {}, '需要你确认的操作'));
        const params = request.params || {};
        if (params.reason) card.append(el('p', {}, text(params.reason)));
        if (params.command)
          card.append(
            el(
              'pre',
              {},
              el(
                'code',
                {},
                typeof params.command === 'string'
                  ? params.command
                  : JSON.stringify(params.command, null, 2),
              ),
            ),
          );
        if (params.cwd)
          card.append(el('p', { className: 'muted' }, '工作位置：' + text(params.cwd)));
        if (params.changes)
          card.append(el('pre', {}, el('code', {}, JSON.stringify(params.changes, null, 2))));
        card.append(
          el(
            'details',
            {},
            el('summary', {}, '查看完整操作说明'),
            el('pre', {}, el('code', {}, JSON.stringify(params, null, 2))),
          ),
        );
        for (const [label, decision, style] of [
          ['仅允许这一次', 'accept', 'button primary'],
          ['拒绝', 'decline', 'button secondary'],
          ['取消请求', 'cancel', 'button quiet'],
        ]) {
          const control = button(
            label!,
            () => run(() => reply(record, request, { decision })),
            style,
          );
          control.disabled = reserved;
          actions.append(control);
        }
      }
      if (reserved)
        actions.append(button('查看答复结果', () => run(() => observe()), 'button secondary'));
      card.append(
        reserved
          ? el(
              'p',
              { className: 'notice' },
              disconnected
                ? '暂时无法连接处理服务，恢复后才能继续答复。'
                : request.continuation?.notification === 'not-attempted'
                  ? '决定已保存，尚无派发尝试记录。请在原生宿主核对后手动继续。'
                  : '正在确认你的答复，暂时不用再次提交。',
            )
          : el('p', { className: 'muted' }, '确认后才会继续处理。'),
        actions,
      );
      decisions.append(card);
    }
  }

  function renderInspection(record: any): void {
    inspection = record;
    const state = text(record.state) || 'unknown';
    const tone =
      state === 'failed'
        ? 'red'
        : state === 'unknown'
          ? 'amber'
          : state === 'completed'
            ? 'green'
            : record.connected
              ? 'blue'
              : 'neutral';
    const actions = el(
      'div',
      { className: 'actions' },
      button('刷新进展', () => run(() => observe()), 'button quiet small'),
    );
    const finish = feedbackExitControl();
    if (finish) actions.append(finish);
    if (record.canReconcile && record.turn)
      actions.append(
        button(
          '核对执行结果',
          () =>
            run(async () => {
              message('正在核对原来的执行结果…');
              const result = await post(base + '/host-turns/' + observedOperation + '/reconcile', {
                requestDigest: record.requestDigest,
                turn: record.turn,
              });
              acceptInspection(result);
              if (result.recoveryCheck?.state !== 'confirmed')
                message('原执行结果尚未确认，输入仍然保留。', 'error');
            }),
          'button secondary small',
        ),
      );
    if (record.connected && record.turn && !terminal.has(state)) {
      const stop = button(
        record.interruptSent ? '已请求停止' : '停止工作',
        () =>
          run(async () => {
            draft.interruption = { id: observedOperation, turn: record.turn };
            persist();
            try {
              const result = await post(base + '/host-turns/' + observedOperation + '/interrupt', {
                turn: record.turn,
              });
              acceptInspection(result);
            } catch (error) {
              showError(error, '停止请求的结果待核对，请刷新当前工作。');
              await observe();
            }
          }),
        'button secondary small',
      );
      stop.disabled = record.interruptSent || draft.interruption?.id === observedOperation;
      actions.append(stop);
    }
    live.replaceChildren(
      el(
        'div',
        { className: 'work-status stack' },
        el(
          'div',
          { className: 'work-status-heading' },
          el(
            'div',
            { className: 'actions' },
            badge(labels[state] || '正在处理', tone),
            record.pending?.length ? badge('需要你处理', 'amber') : null,
          ),
          actions,
        ),
        record.request?.input?.instruction
          ? el(
              'details',
              { className: 'work-request' },
              el('summary', {}, '本次要求'),
              el('p', { className: 'work-summary' }, record.request.input.instruction),
            )
          : null,
        record.error ? el('p', { className: 'notice warning' }, text(record.error)) : null,
        state === 'unknown' && !record.canReconcile
          ? el(
              'p',
              { className: 'muted' },
              '暂时无法确认这次工作的结果。请保留当前请求，恢复原来的本地连接后再核对。',
              record.reconcileReason
                ? el('details', {}, el('summary', {}, '查看原因'), text(record.reconcileReason))
                : null,
            )
          : null,
      ),
    );
    renderPending(record);
    renderOutput(record);
    updateButton();
  }

  function acceptInspection(record: any): void {
    if (!active()) return;
    if (!record?.request?.input?.id || record.request.taskId !== task)
      throw new Error('返回的工作与当前需求不一致，已停止后续操作。');
    if (draft.pending && !samePreparedRequest(record, draft.pending.submission))
      throw new Error('本次请求记录与已保存的输入不一致，请保留草稿并核对。');
    observedOperation = record.request.input.id;
    draft.lastOperation = observedOperation;
    if (
      draft.pending &&
      record.state !== 'unknown' &&
      (record.turn || record.state === 'not-started' || terminal.has(record.state))
    ) {
      const acceptedText = text(draft.pending.submission.instruction);
      if (record.state !== 'not-started' && record.turn && input.value.trim() === acceptedText) {
        input.value = '';
        draft.text = '';
      }
      delete draft.pending;
      persist();
      message(
        record.state === 'not-started'
          ? '本次工作未启动，可以调整要求后再开始。'
          : '本次要求已交给本地 Codex。',
      );
    }
    if (record.interruptSent || terminal.has(record.state)) {
      delete draft.interruption;
      persist();
    }
    // A completed model turn is an execution observation. It cannot declare
    // a work item delivered or release its downstream dependencies.
    renderInspection(record);
    if (record.connected && !terminal.has(record.state)) schedulePoll();
  }

  async function observe(): Promise<void> {
    if (draft.nativeDelivery && active()) {
      const epoch = ++inspectionEpoch;
      const value = await get(base + '/deliveries/' + encodeURIComponent(draft.nativeDelivery.id));
      if (active() && epoch === inspectionEpoch) {
        acceptNative(value);
        if (unresolvedSteering()) await inspectSteering();
      }
      return;
    }
    if (!observedOperation || !active()) return;
    const epoch = ++inspectionEpoch;
    const record = await get(base + '/host-turns/' + encodeURIComponent(observedOperation));
    if (!active() || epoch !== inspectionEpoch) return;
    acceptInspection(record);
  }

  function retainReply(record: any, request: any): void {
    draft.replies ||= {};
    draft.replies[request.key] = true;
    persist();
    if (readDraft<ExecutionDraft>(draftKey)?.replies?.[request.key] !== true) {
      // No POST has been attempted. Keep the answers and permit a later explicit
      // submission when local storage recovers; uncertain POSTs remain reserved.
      delete draft.replies[request.key];
      renderPending(record);
      throw new Error('浏览器无法保留这次答复，尚未发送。请保留本页，恢复保存后重新提交。');
    }
    renderPending(record);
    guidance.replaceChildren();
    message('正在提交答复，请稍候。');
  }

  async function reply(record: any, request: any, response: any): Promise<void> {
    if (record.nativeDelivery) {
      const value = record.nativeDelivery;
      const currentRequest = nativeView?.nativeGoal?.pending?.find(
        (entry: any) =>
          entry.request === request.nativeRequest &&
          entry.turn === request.turn &&
          entry.method === request.method &&
          entry.basisDigest === request.basisDigest &&
          stable(entry.params) === stable(request.params),
      );
      if (
        !nativeView ||
        nativeView.id !== value.id ||
        nativeView.requestDigest !== value.requestDigest ||
        !nativeView.observationConnected ||
        !nativeView.nativeGoal?.connected ||
        currentRequest?.canReply !== true ||
        currentRequest?.replyState !== 'unanswered'
      )
        throw new Error('原生请求已变化，请先核对当前工作。');
      if (draft.replies?.[request.key]) {
        await observe();
        return;
      }
      retainReply(record, request);
      try {
        acceptNative(
          await post(base + '/deliveries/' + value.id + '/reply', {
            requestDigest: value.requestDigest,
            request: request.nativeRequest,
            turn: request.turn,
            basisDigest: request.basisDigest,
            ...response,
          }),
        );
        message('答复已提交，请查看上方进展。');
      } catch (error) {
        showError(error, '答复结果待核对，不会重复发送。');
        await observe();
      }
      return;
    }
    if (!record.connected || !record.turn || !record.request?.input?.id)
      throw new Error('当前工作已断开，请先刷新状态。');
    if (retainedHostReply(record, request) !== null || !(await retainHostReply(record, request))) {
      renderPending(record);
      await observe();
      return;
    }
    const operation = record.request.input.id;
    try {
      const result = await post(base + '/host-turns/' + encodeURIComponent(operation) + '/reply', {
        request: request.key,
        turn: record.turn,
        ...response,
      });
      answers.delete(pendingRequestBinding(record, request));
      acceptInspection(result);
      message(result.state === 'unknown' ? '答复是否生效仍需核对。' : '答复已发送。');
    } catch (error) {
      showError(error, '答复结果待核对，请先查看当前工作。');
      await observe();
    }
  }

  async function inspectSession(continueAfter: boolean): Promise<void> {
    const pending = draft.sessionCreation;
    if (!pending) return;
    const record = await get(base + '/host-session-creations/' + encodeURIComponent(pending.id));
    await acceptSession(record, continueAfter);
  }

  async function acceptSession(record: any, continueAfter: boolean): Promise<void> {
    const pending = draft.sessionCreation;
    if (
      !pending ||
      record.request?.taskId !== task ||
      stable(record.request.input) !== stable(pending)
    )
      throw new Error('会话记录与原请求不一致，已保留输入。');
    if (record.state === 'created' && record.result?.session) {
      draft.selection = {
        session: record.result.session,
        ...(pending.source ? { source: pending.source } : {}),
      };
      delete draft.sessionCreation;
      persist();
      message('本地会话已准备好。');
      if (continueAfter) await prepare(draft.selection);
      else updateButton();
    } else if (record.state === 'not-created') {
      delete draft.sessionCreation;
      persist();
      message('会话尚未创建，可以重新准备工作。', 'error');
      guidance.replaceChildren(
        el('div', { className: 'notice warning' }, record.result?.error || '本地会话创建未完成。'),
      );
    } else {
      message('会话创建结果待核对。请保留当前请求。', 'error');
      guidance.replaceChildren(
        el(
          'div',
          { className: 'notice warning' },
          '正在核对原来的会话创建请求。',
          button('核对会话并继续', () => run(() => inspectSession(true)), 'button secondary'),
        ),
      );
    }
  }

  async function createSession(scope: any, digest: string): Promise<void> {
    if (draft.sessionCreation) {
      await inspectSession(true);
      return;
    }
    const input = {
      id: requestId(),
      expectedDigest: digest,
      ...(scope.source ? { source: scope.source } : {}),
    };
    draft.sessionCreation = input;
    persist();
    message('正在准备本地会话…');
    try {
      const result = await post(base + '/host-session-creations', input);
      await acceptSession(result, true);
    } catch (error) {
      showError(error, '会话创建结果需要核对，输入已保留。');
      try {
        await inspectSession(false);
      } catch {
        /* Retain the same request for explicit inspection. */
      }
    }
  }

  function chooseSession(result: any): void {
    const choices = Array.from(
      new Map<string, any>(
        (result.choices || []).map((choice: any) => [choice.session, choice]),
      ).values(),
    );
    const available = (result.scopes?.scopes || []).filter(
      (scope: any) => scope.directory && !scope.issue,
    );
    const deduplicated = new Map<string, any>();
    for (const scope of available) {
      const existing = deduplicated.get(scope.directory);
      if (!existing || (!existing.source && scope.source)) deduplicated.set(scope.directory, scope);
    }
    const scopes = [...deduplicated.values()];
    guidance.replaceChildren();
    if (choices.length)
      guidance.append(
        el(
          'div',
          { className: 'panel panel-body stack' },
          el('h3', {}, '选择要继续的工作'),
          choices.map((choice: any) =>
            button(
              (choice.title || '已有工作') + ' · ' + formatDate(choice.createdAt),
              () =>
                run(async () => {
                  draft.selection = {
                    session: choice.session,
                    ...(choice.source ? { source: choice.source } : {}),
                    allowLoad: true,
                  };
                  persist();
                  await prepare(draft.selection);
                }),
              'button secondary',
            ),
          ),
        ),
      );
    if (result.allowCreate && scopes.length) {
      const selector = el(
        'select',
        { className: 'input', 'aria-label': '工作工程' },
        scopes.map((scope: any, index: number) =>
          el('option', { value: String(index) }, scope.source || '当前项目'),
        ),
      );
      const section = el(
        'div',
        { className: 'panel panel-body stack' },
        el('h3', {}, '开始一段新的工作'),
      );
      if (scopes.length > 1) section.append(field('工作工程', selector));
      section.append(
        button(
          '在' + (scopes.length === 1 ? scopes[0].source || '当前项目' : '所选工程') + '开始工作',
          () => run(() => createSession(scopes[Number(selector.value) || 0], result.scopes.digest)),
          'button primary',
        ),
      );
      guidance.append(section);
    } else if (!choices.length) {
      guidance.append(
        el(
          'div',
          { className: 'notice warning' },
          '当前没有可以使用的工作会话。请连接允许创建会话的本地 Codex 后重试。',
        ),
      );
    }
    message('请选择工作位置或要继续的会话。');
  }

  function blockStartPreparation(expected: DeliveryStartIntent): void {
    const current = readDraft<DeliveryStartIntent>(startIntentKey);
    const shared = readExecutionDraft(draftKey);
    if (
      stable(current) !== stable(expected) ||
      expected.state !== 'claimed' ||
      draft.nativeDelivery ||
      draft.pending ||
      shared?.nativeDelivery ||
      shared?.pending
    )
      throw new Error('开始交付的原记录已变化，请先核对原工作，当前没有再次开始。');
    const blocked: DeliveryStartIntent = { ...expected, state: 'blocked' };
    saveDraft(startIntentKey, blocked);
    if (stable(readDraft(startIntentKey)) !== stable(blocked))
      throw new Error('无法保留资料重新核对的状态，尚未启动交付，请保留当前页面。');
  }

  function currentStartIntent(): DeliveryStartIntent | null {
    if (!draft.startRequestId) return null;
    const current = readDraft<DeliveryStartIntent>(startIntentKey);
    if (
      !current ||
      current.id !== draft.startRequestId ||
      current.task !== task ||
      current.state !== 'claimed'
    )
      throw new Error('开始交付的原意图已变化或不可读，请重新核对；尚未开始新的交付。');
    validateStartBasis(current);
    return current;
  }

  async function prepare(
    selection?: Selection,
    autoCreate = false,
    recovery?: DeliveryRecoveryIntent,
  ): Promise<void> {
    if (!input.value.trim()) {
      input.focus();
      message('先写下本次要完成的事情。');
      return;
    }
    if (selectedItem && !selectedItemVerified)
      throw new Error('工作项尚未完成版本与工程核对，请返回计划确认后再开始。');
    guidance.replaceChildren();
    message('正在准备处理…');
    const requestedText = recovery?.instruction ?? input.value;
    const expectedStart = currentStartIntent();
    if (expectedStart && expectedStart.instruction.trim() !== requestedText.trim())
      throw new Error('开始要求已变化，请重新核对原创建资料后再开始。');
    if (recovery) assertRecoveryCurrent(recovery);
    if (draft.adoptionId || draft.feedback) await loadAdoption();
    if (!active()) return;
    let result: any;
    try {
      result = await post(product + '/continue/preview', {
        text: requestedText,
        locale: 'zh-CN',
        purpose: proposalPurpose === 'work-items' ? 'work-items' : 'delivery',
        ...(recovery?.id || draft.startRequestId
          ? { requestId: recovery?.id || draft.startRequestId }
          : {}),
        ...(recovery
          ? { previousDelivery: recovery.binding.previousDelivery }
          : !proposalPurpose && (nativeView?.continuationBasis || draft.previousDelivery)
            ? { previousDelivery: nativeView?.continuationBasis || draft.previousDelivery }
            : {}),
        ...(selectedWorkItem ? { workItem: selectedWorkItem, source: selectedItemSource } : {}),
        ...(proposalPurpose === 'work-items'
          ? selection
          : !selectedWorkItem && selection?.source
            ? { source: selection.source }
            : {}),
        ...(draft.adoptionId ? { teamFeedbackAdoption: draft.adoptionId } : {}),
        ...(draft.feedback ? { feedback: draft.feedback } : {}),
      });
    } catch (error) {
      if (recovery && active())
        await recoveryOutcome(recovery, 'unknown', '这次核对的回执未知，原输入与请求身份已保留。');
      throw error;
    }
    if (!active()) return;
    if (stable(currentStartIntent()) !== stable(expectedStart))
      throw new Error('开始交付的原意图已变化，请重新核对；尚未开始新的交付。');
    if (recovery && result.state !== 'ready') {
      const value = result.delivery;
      if (result.state === 'working' && result.retained && value?.id === recovery.id) {
        if (
          !/^[a-f0-9]{64}$/.test(value.inputDigest || '') ||
          value.taskId !== task ||
          value.driver !== 'native-goal' ||
          value.selection?.requestId !== recovery.id ||
          text(value.instruction) !== recovery.instruction.trim() ||
          stable(value.selection?.workItem) !== stable(selectedWorkItem) ||
          (selectedWorkItem && value.selection?.source !== selectedItemSource) ||
          stable(value.selection.continuation) !==
            stable({
              delivery: recovery.binding.previousDelivery.id,
              requestDigest: recovery.binding.previousDelivery.requestDigest,
              nativeRequestDigest: recovery.binding.nativeRequestDigest,
              goalIdentityDigest: recovery.goalIdentityDigest,
            })
        )
          throw new Error('已存在的续作与原意图不一致，尚未发送替代请求。');
        await withExecutionStorageLock(draftKey, () => {
          if (active()) claimRecoverySubmission(recovery, value.inputDigest);
        });
        const saved = readDraft<DeliveryRecoveryIntent>(recoveryKey(recovery.binding));
        if (saved?.state === 'submitted') await inspectRecovery(saved);
        return;
      }
      if (value) {
        if (stable(recoveryBinding(value)) !== stable(recovery.binding))
          throw new Error('原交付身份已经变化，原续作意图仍然保留。');
        acceptNative(value);
      }
      const issue = text(result.message) || '原交付的当前终态尚未确认，请核对后再明确继续。';
      await recoveryOutcome(recovery, 'blocked', issue);
      message('暂时还不能继续，请先刷新进展或查看上方提示。');
      return;
    }
    if (recovery) assertRecoveryCurrent(recovery);
    if (result.state === 'ready') {
      const native = result.driver === 'native-goal';
      const expectedEndpoint = base + (native ? '/deliveries' : '/host-turns');
      if (
        result.driver !== (proposalPurpose === 'work-items' ? 'host-turn' : 'native-goal') ||
        result.submitUrl !== expectedEndpoint ||
        !result.submission?.id ||
        ((recovery?.id || draft.startRequestId) &&
          result.submission.id !== (recovery?.id || draft.startRequestId)) ||
        (recovery &&
          (stable(result.previousDelivery) !== stable(recovery.binding.previousDelivery) ||
            result.submission.selection?.requestId !== recovery.id ||
            stable(result.submission.selection?.continuation) !==
              stable({
                delivery: recovery.binding.previousDelivery.id,
                requestDigest: recovery.binding.previousDelivery.requestDigest,
                nativeRequestDigest: recovery.binding.nativeRequestDigest,
                goalIdentityDigest: recovery.goalIdentityDigest,
              }))) ||
        (native
          ? result.submission.selection?.instruction
          : result.submission.instruction
        )?.trim() !== requestedText.trim() ||
        (native && stable(result.submission.selection?.workItem) !== stable(selectedWorkItem)) ||
        (selectedWorkItem && result.submission.selection?.source !== selectedItemSource) ||
        (draft.adoptionId && result.feedbackContext?.adoptionId !== draft.adoptionId) ||
        (draft.feedback &&
          (result.feedbackContext?.adoptionId ||
            result.feedbackContext?.feedbackId !== draft.feedback.id ||
            result.feedbackContext?.selection?.sequence !== draft.feedback.sequence ||
            result.feedbackContext?.selection?.digest !== draft.feedback.digest ||
            result.feedbackContext?.kind !== adoption?.nextAction?.kind))
      )
        throw new Error('准备结果与本次要求或反馈来源不一致，请重新核对。');
      if (input.value !== requestedText) {
        message('输入已经调整，请发送新的内容以继续交付。');
        return;
      }
      if (
        expectedStart?.expectedConfigDigest &&
        (!native ||
          result.submission.authorization?.expectedConfigDigest !==
            expectedStart.expectedConfigDigest ||
          result.submission.authorization?.expectedContractDigest !==
            expectedStart.expectedContractDigest)
      ) {
        blockStartPreparation(expectedStart);
        throw new Error('资料或需求约定已变化，尚未开始。请重新核对原创建资料后再开始。');
      }
      if (native) {
        const digest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(stable(result.submission)),
        );
        if (input.value !== requestedText) {
          message('输入已经调整，请发送新的内容以继续交付。');
          return;
        }
        const inputDigest = Array.from(new Uint8Array(digest), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        const retainSubmission = () => {
          if (!active()) return false;
          if (stable(currentStartIntent()) !== stable(expectedStart))
            throw new Error('开始交付的原意图已变化，尚未提交新的交付。');
          if (recovery) {
            assertRecoveryCurrent(recovery);
            const shared = readExecutionDraft(draftKey);
            if (
              shared?.nativeDelivery &&
              shared.nativeDelivery.id !== recovery.binding.previousDelivery.id
            )
              throw new Error('另一页面已保留新的交付，本次没有重复提交。');
            if (!claimRecoverySubmission(recovery, inputDigest)) return false;
          }
          const inputId = inputIdentity();
          draft.nativeDelivery = {
            id: result.submission.id,
            inputDigest,
            instruction: requestedText.trim(),
            ...(inputId ? { inputId } : {}),
          };
          persist();
          assertRetainedNative(draft.nativeDelivery);
          delete draft.previousDelivery;
          delete draft.startRequestId;
          persist();
          return true;
        };
        const retained = recovery
          ? await withExecutionStorageLock(draftKey, retainSubmission)
          : retainSubmission();
        if (!retained) {
          message('已有更新的核对或续作请求，当前没有重复提交。');
          return;
        }
      } else {
        draft.pending = { endpoint: result.submitUrl, submission: result.submission };
        observedOperation = result.submission.id;
        draft.lastOperation = observedOperation;
        persist();
        if (stable(readDraft<ExecutionDraft>(draftKey)?.pending) !== stable(draft.pending))
          throw new Error('浏览器未能保留本次请求，尚未启动工作。');
      }
      message('正在发送要求…');
      try {
        const record = await post(expectedEndpoint, result.submission);
        if (native) acceptNative(record);
        else acceptInspection(record);
        message('要求已保存，请查看上方进展。');
      } catch (error) {
        showError(error, '暂时未能确认是否开始。你的要求已保留，可以稍后查看进展。');
        try {
          await observe();
        } catch {
          /* Never issue a second work request. */
        }
      }
    } else if (result.state === 'feedback-blocked') {
      const explanation = '这条修改暂时还不能开始。你的反馈已保留，请先查看当前进展和待处理事项。';
      message(explanation, 'error');
      guidance.replaceChildren(
        el(
          'div',
          { className: 'notice warning' },
          el('p', {}, explanation),
          result.message || result.reason
            ? el(
                'details',
                { className: 'work-technical-details' },
                el('summary', {}, '技术详情'),
                result.message ? el('p', {}, text(result.message)) : null,
                result.reason ? el('p', {}, text(result.reason)) : null,
              )
            : null,
        ),
      );
    } else if (result.state === 'needs-host') {
      connection = result.connection;
      if (detail.capabilities?.startLocalHost && autoCreate) await connectAndStart();
      else showConnection();
    } else if (result.state === 'needs-session') {
      const choices = result.choices || [];
      const scopes = (result.scopes?.scopes || []).filter(
        (scope: any) => scope.directory && !scope.issue,
      );
      const directories = [...new Set(scopes.map((scope: any) => scope.directory))];
      if (autoCreate && !choices.length && directories.length === 1 && result.allowCreate) {
        const scope = scopes.find((entry: any) => entry.source) || scopes[0];
        await createSession(scope, result.scopes.digest);
      } else chooseSession(result);
    } else if (
      result.driver === 'native-goal' &&
      result.delivery &&
      ['working', 'needs-reconciliation'].includes(result.state)
    ) {
      const value = result.delivery;
      if (
        value.taskId !== task ||
        value.driver !== 'native-goal' ||
        !/^[a-f0-9]{64}$/.test(value.inputDigest || '') ||
        !/^[a-f0-9]{64}$/.test(value.requestDigest || '')
      )
        throw new Error('正在进行的交付与当前需求不一致，请核对原记录。');
      draft.nativeDelivery = {
        id: value.id,
        inputDigest: value.inputDigest,
        requestDigest: value.requestDigest,
        instruction: text(value.instruction),
        state: value.state,
        acknowledged: value.nativeGoal?.goalDispatched === true || !!value.nativeGoal?.goal,
      };
      persist();
      acceptNative(value);
      message('新的要求已保留，尚未发送。请先查看当前进展和待处理事项。');
      if (result.message)
        guidance.replaceChildren(
          el(
            'details',
            { className: 'work-technical-details' },
            el('summary', {}, '技术详情'),
            el('p', {}, text(result.message)),
          ),
        );
    } else if (result.state === 'working' || result.operation?.id) {
      observedOperation = result.operation.id;
      draft.lastOperation = observedOperation;
      persist();
      await observe();
      message(
        result.state === 'working'
          ? '当前工作仍在进行，可在这里查看进展或处理问题。'
          : '请先核对上一段工作的执行结果。',
      );
    } else {
      message('已有工作记录需要核对，当前没有提交新工作。', 'error');
      guidance.replaceChildren(
        el(
          'div',
          { className: 'notice warning' },
          '部分历史记录暂时不可读，请先查看最近工作或刷新需求。',
        ),
      );
    }
  }

  function showConnection(): void {
    guidance.replaceChildren(
      el(
        'div',
        { className: 'notice' },
        el(
          'strong',
          {},
          connection?.authentication?.state === 'required'
            ? '请先完成本地 Codex 登录'
            : '连接本地 Codex',
        ),
        el(
          'p',
          {},
          connection?.authentication?.state === 'required'
            ? '在本机终端运行 codex login 完成登录，然后点击重新核对连接。也可以先复制这份需求，交给已有的 AI 工具处理。'
            : '代码与开发环境保留在本机，工作会在你的本地 Codex 中进行。',
        ),
        el(
          'div',
          { className: 'actions' },
          detail.capabilities?.startLocalHost && !connection?.enabled
            ? button('连接并开始交付', () => run(() => connectAndStart()), 'button primary')
            : null,
          connection?.authentication?.state === 'required'
            ? button(
                '复制需求与约束',
                async () => {
                  try {
                    const text =
                      '请按以下需求推进，完成后说明实际改动、已运行的验证和仍未覆盖的部分。\n\n需求：' +
                      (outcome || detail.work?.title || '') +
                      (outcome ? '' : '\n（请从当前需求记录中读取完整材料）');
                    await navigator.clipboard.writeText(text);
                    message('需求已复制，可以粘贴到已有的 AI 工具中继续。');
                  } catch {
                    message('浏览器未允许复制，请手动选择下方输入框中的内容。', 'error');
                  }
                },
                'button secondary',
              )
            : null,
          button(
            '重新核对连接',
            () =>
              run(async () => {
                if (connection?.endpoint) {
                  connection = await post('/api/host-connection', {
                    id: requestId(),
                    socket: connection.endpoint,
                    allowCreate: !!connection.allowCreate,
                  });
                } else connection = await get('/api/host-connection');
                if (connection.enabled && connection.authentication?.state !== 'required') {
                  message('本地 Codex 已连接，点击继续工作即可开始。');
                  guidance.replaceChildren();
                } else showConnection();
              }),
            'button secondary',
          ),
        ),
      ),
    );
  }

  async function connectAndStart(): Promise<void> {
    if (!detail.capabilities?.startLocalHost) {
      showConnection();
      return;
    }
    if (!draft.hostStartId) {
      draft.hostStartId = requestId();
      persist();
    }
    message('正在连接本地 Codex…');
    try {
      connection = await post('/api/host-connection/local', { id: draft.hostStartId });
    } catch (error) {
      showError(error, '本地连接状态需要核对，原启动请求已经保留。');
      connection = await get('/api/host-connection');
    }
    const attempt =
      (connection.localAttempts || []).find((entry: any) => entry.id === draft.hostStartId) ||
      (connection.localAttempt?.id === draft.hostStartId ? connection.localAttempt : null);
    if (connection.enabled && connection.localProcess?.state !== 'stopped') {
      delete draft.hostStartId;
      persist();
      if (connection.authentication?.state === 'required') {
        showConnection();
        return;
      }
      await prepare(draft.selection, true);
    } else if (attempt?.state === 'failed' || connection.localRefusal?.state === 'not-started') {
      delete draft.hostStartId;
      persist();
      message('本地 Codex 尚未连接。', 'error');
      guidance.replaceChildren(
        el(
          'div',
          { className: 'notice warning' },
          attempt?.issue || connection.localRefusal?.issue || '请确认本机已经安装并登录 Codex。',
          button(
            '重新核对连接',
            () =>
              run(async () => {
                connection = await get('/api/host-connection');
                showConnection();
              }),
            'button secondary',
          ),
        ),
      );
    } else {
      message('本地连接正在准备，请核对原启动请求。');
      guidance.replaceChildren(
        button(
          '核对连接并继续',
          () =>
            run(async () => {
              connection = await get('/api/host-connection');
              if (connection.enabled) {
                delete draft.hostStartId;
                persist();
                if (connection.authentication?.state === 'required') showConnection();
                else await prepare(draft.selection, true);
              } else showConnection();
            }),
          'button secondary',
        ),
      );
    }
  }

  async function begin(): Promise<void> {
    if (adoptionIssue) throw new Error(adoptionIssue);
    if (unresolvedSteering()) {
      await inspectSteering();
      return;
    }
    if (draft.nativeDelivery) {
      await observe();
      if (!active()) return;
      if (input.value.trim() && nativeView?.continuationBasis) {
        await prepare(draft.selection, true);
      } else if (input.value.trim() && canSteer()) {
        await steer();
      } else if (input.value.trim()) {
        message('新的要求已保留，尚未发送。当前交付仍需继续推进或核对状态。');
      }
      return;
    }
    if (draft.pending) {
      observedOperation = draft.pending.submission.id;
      await observe();
      return;
    }
    if (draft.sessionCreation) {
      await inspectSession(true);
      return;
    }
    if (inspection?.connected && !terminal.has(inspection.state)) {
      await observe();
      return;
    }
    if (draft.adoptionId || draft.feedback) {
      await loadAdoption();
      if (adoption?.nextAction?.blockedReason) {
        message('这条修改暂时还不能开始，请先刷新进展。你的反馈已保留。', 'error');
        return;
      }
    }
    if (!input.value.trim()) {
      input.focus();
      message('先写下本次要完成的事情。');
      return;
    }
    persist();
    if (!connection?.enabled) {
      if (detail.capabilities?.startLocalHost) await connectAndStart();
      else showConnection();
      return;
    }
    if (connection.authentication?.state === 'required') {
      showConnection();
      return;
    }
    await prepare(draft.selection, true);
  }

  const records = (detail.activity?.records || []).filter(
    (record: any) => record.kind === 'browser',
  );
  if (records.length > 1 && !draft.nativeDelivery) {
    const picker = el(
      'select',
      { className: 'input', 'aria-label': '查看工作记录' },
      records.map((record: any) =>
        el(
          'option',
          { value: record.id },
          (record.instructionPreview || '已记录的工作') + ' · ' + formatDate(record.createdAt),
        ),
      ),
    );
    picker.value = observedOperation || records[0].id;
    picker.addEventListener('change', () => {
      if (draft.pending) {
        picker.value = draft.pending.submission.id;
        message('请先核对本次未确认的工作。');
        return;
      }
      observedOperation = picker.value;
      draft.lastOperation = observedOperation;
      persist();
      void run(() => observe());
    });
    shell.append(
      el(
        'details',
        { className: 'work-advanced' },
        el('summary', {}, '此前工作'),
        field('工作记录', picker),
      ),
    );
  }
  if (authorizedStart || observedOperation || draft.nativeDelivery)
    setTimeout(() => {
      if (!active() || !shell.isConnected) return;
      void run(async () => {
        if (authorizedStart) {
          const current = readDraft<DeliveryStartIntent>(startIntentKey);
          if (stable(current) !== stable(authorizedStart)) {
            await observe();
            return;
          }
          const claimed = { ...authorizedStart, state: 'claimed' as const };
          saveDraft(startIntentKey, claimed);
          if (stable(readDraft(startIntentKey)) !== stable(claimed))
            throw new Error('无法保留开始交付的记录，尚未启动执行。');
          draft.startRequestId = claimed.id;
          persist();
          if (readDraft<ExecutionDraft>(draftKey)?.startRequestId !== claimed.id)
            throw new Error('无法保存本次请求标识，尚未启动执行。');
          await begin();
        } else await observe();
      });
    }, 0);
  if (draft.adoptionId || draft.feedback || adoptionIssue) {
    persist();
    void loadAdoption().catch((error) => {
      if (active())
        adoptionPanel.replaceChildren(
          el('p', { className: 'error' }, errorMessage(error)),
          link(
            '返回反馈列表',
            '/app/work/' + encodeURIComponent(task) + '?view=feedback',
            'button secondary',
          ),
        );
    });
  }
  renderSteering();
  updateButton();
  ctx.signal.addEventListener(
    'abort',
    () => {
      stopped = true;
      inspectionEpoch++;
      if (polling) clearTimeout(polling);
      answers.clear();
    },
    { once: true },
  );
  return shell;
}

interface ConnectionDraft {
  socket?: string;
  allowCreate?: boolean;
  instanceId?: string;
  localId?: string;
  connection?: {
    id: string;
    socket: string;
    allowCreate: boolean;
    expectedInstanceId?: string;
  };
}

/** Connection requests retain their exact identity until the same owner reports
 * an outcome. Draft coordination never contains a network request. */
export async function renderConnection(ctx: ViewContext): Promise<void> {
  const key = 'local-connection';
  let draft: ConnectionDraft = readDraft<ConnectionDraft>(key) || {};
  let observed = stable(draft);
  let writing: Promise<void> = Promise.resolve();
  const status = el('p', { className: 'form-status', role: 'status' }, '正在读取本地连接…');
  const summary = el('section', { className: 'panel panel-body stack' });
  const advanced = el('details', { className: 'panel panel-body' });
  const history = el('section', { className: 'stack' });
  const host = el('div', { className: 'stack' }, summary, status, advanced, history);
  let connection: any;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const active = () => !ctx.signal.aborted && host.isConnected;
  const pending = (value = draft) => !!(value.localId || value.connection);
  const socket = el('input', {
    className: 'input',
    value: draft.connection?.socket || draft.socket || '',
    autocomplete: 'off',
    maxlength: '4096',
    placeholder: '已有本地 Codex socket 的绝对路径',
  });
  const allowCreate = el('input', {
    type: 'checkbox',
    checked: draft.connection?.allowCreate ?? draft.allowCreate ?? true,
  });
  ctx.content.replaceChildren(
    pageHeader(
      '本地 Codex 连接',
      '使用本机的登录、代码目录和开发环境。团队资料与本地执行各自管理。',
    ),
    host,
  );

  const showError = (error: unknown) => {
    if (!active()) return;
    status.textContent = errorMessage(error);
    status.className = 'form-status error';
    paint();
  };
  const mutate = (change: (current: ConnectionDraft) => ConnectionDraft): Promise<void> => {
    const work = writing
      .catch(() => {})
      .then(async () => {
        if (!active()) throw new Error('页面已离开，本次尚未提交。');
        const next = await coordinateDraft(
          key,
          () => {
            if (!active()) throw new Error('页面已离开，本次尚未提交。');
            const current = readDraft<ConnectionDraft>(key) || {};
            if (stable(current) !== observed) {
              draft = current;
              observed = stable(current);
              socket.value = current.connection?.socket || current.socket || '';
              allowCreate.checked = current.connection?.allowCreate ?? current.allowCreate ?? true;
              throw new Error('另一页面已更新连接操作。已保留它的原请求，请先核对当前状态。');
            }
            const value = change(structuredClone(current));
            if (stable(value) !== stable(current)) {
              saveDraft(key, value);
              if (stable(readDraft<ConnectionDraft>(key) || {}) !== stable(value))
                throw new Error(
                  '本机无法保存连接状态，本次尚未发送。请保留当前页面并恢复浏览器存储。',
                );
            }
            return value;
          },
          '本机暂时无法协调连接操作，本次尚未发送。请保留当前页面后重试。',
        );
        draft = next;
        observed = stable(next);
      });
    writing = work;
    return work;
  };
  const saveFields = () => {
    const value = { socket: socket.value, allowCreate: allowCreate.checked };
    void mutate((current) => {
      if (pending(current)) throw new Error('上次连接操作尚未核对，原输入已保留。');
      return { ...current, ...value };
    }).catch(showError);
  };
  socket.addEventListener('input', saveFields);
  allowCreate.addEventListener('change', saveFields);

  const run = async (operation: () => Promise<void>) => {
    if (busy || !active()) return;
    busy = true;
    paint();
    try {
      await writing.catch(() => {});
      if (!active()) return;
      await operation();
    } catch (error) {
      showError(error);
    } finally {
      busy = false;
      paint();
    }
  };
  const completeGate = (entries: any[], field: 'id' | 'input'): boolean =>
    entries.length === 32 &&
    new Set(entries.map((item) => (field === 'id' ? item.id : item.input?.id))).size === 32 &&
    entries.every(
      (item) =>
        typeof (field === 'id' ? item.id : item.input?.id) === 'string' &&
        ['connected', 'checked', 'failed'].includes(item.state),
    );

  const refresh = async () => {
    await writing.catch(() => {});
    if (!active()) return;
    const saved = readDraft<ConnectionDraft>(key) || {};
    draft = saved;
    observed = stable(saved);
    const current = await api('/api/host-connection', { signal: ctx.signal });
    if (!active()) return;
    connection = current;
    await writing.catch(() => {});
    let outcome = '';
    if (pending(draft) && draft.instanceId === current.instanceId) {
      await mutate((value) => {
        if (value.instanceId !== current.instanceId) return value;
        const locals: any[] = current.localAttempts || [];
        const checks: any[] = current.connectionAttempts || [];
        if (value.localId) {
          const local = locals.find((entry) => entry.id === value.localId);
          if (local && ['connected', 'failed'].includes(local.state)) {
            outcome =
              local.state === 'connected'
                ? '已核对原请求：本地 Codex 已连接。'
                : '已核对原请求：启动未完成，可以根据原因修改后再试。';
            delete value.localId;
          } else if (!local && current.localStartLimitReached && completeGate(locals, 'id')) {
            outcome = '已核对：本次没有启动。本入口的启动次数已用完，请重新打开工作台。';
            delete value.localId;
          }
        }
        if (value.connection) {
          const checked = checks.find((entry) => stable(entry.input) === stable(value.connection));
          if (checked && ['checked', 'failed'].includes(checked.state)) {
            outcome =
              checked.state === 'checked'
                ? '已核对原请求：连接检查已完成。'
                : '已核对原请求：连接未完成，原输入已保留，可以修改后再试。';
            delete value.connection;
          } else if (
            !checks.some((entry) => entry.input?.id === value.connection?.id) &&
            current.connectionLimitReached &&
            completeGate(checks, 'input')
          ) {
            outcome = '已核对：本次没有检查连接。本入口的检查次数已用完，请重新打开工作台。';
            delete value.connection;
          }
        }
        if (!pending(value)) delete value.instanceId;
        return value;
      });
    }
    if (!active()) return;
    status.textContent =
      outcome ||
      (pending()
        ? draft.instanceId !== connection.instanceId
          ? '上次请求属于已关闭的入口，当前入口无法核对其结果。请保留原记录，先确认原运行已结束。'
          : '上次连接操作需要核对，原请求已保留。'
        : '已读取当前连接状态。');
    status.className = 'form-status';
    paint();
    if (connection.localAttempt?.state === 'starting' || connection.attempt?.state === 'checking') {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (active()) void run(refresh);
      }, 1800);
    }
  };
  const sendPending = async () => {
    if (!active() || !pending()) return;
    if (!draft.instanceId || draft.instanceId !== connection?.instanceId)
      throw new Error('原请求与当前入口不同，尚未重试。请保留原记录并核对原运行。');
    const retained = structuredClone(draft);
    if (stable(readDraft<ConnectionDraft>(key) || {}) !== stable(retained))
      throw new Error('另一页面已更新原请求，尚未发送。请先刷新连接状态。');
    const path = retained.localId ? '/api/host-connection/local' : '/api/host-connection';
    const body = retained.localId
      ? { id: retained.localId, expectedInstanceId: retained.instanceId }
      : retained.connection;
    try {
      await api(path, { method: 'POST', body: JSON.stringify(body) });
    } finally {
      // Reading the exact original receipt is safe after success or a lost response.
      if (active()) await refresh();
    }
  };
  const reserve = async (kind: 'local' | 'connection') => {
    if (!connection?.instanceId) throw new Error('连接入口尚未核对，请先刷新状态。');
    const inputSocket = connection.endpoint || socket.value.trim();
    if (kind === 'connection' && (!inputSocket || inputSocket.length > 4096)) {
      socket.focus();
      throw new Error('请填写有效的本地 socket 路径。');
    }
    const id = requestId();
    const instanceId = connection.instanceId;
    const create = connection.endpoint ? !!connection.allowCreate : allowCreate.checked;
    await mutate((current) => {
      if (pending(current)) throw new Error('已有连接请求待核对，不能另建一次操作。');
      return {
        ...current,
        socket: inputSocket || socket.value,
        allowCreate: create,
        instanceId,
        ...(kind === 'local'
          ? { localId: id }
          : {
              connection: {
                id,
                socket: inputSocket,
                allowCreate: create,
                expectedInstanceId: instanceId,
              },
            }),
      };
    });
    if (!active()) return;
    paint();
    await sendPending();
  };

  function paint(): void {
    if (!connection || !active()) return;
    const retained = pending();
    const enabled = connection.enabled && connection.localProcess?.state !== 'stopped';
    const authentication = connection.authentication?.state;
    const authenticated = ['configured', 'not-required'].includes(authentication);
    const installation = connection.localInstallation?.state;
    const state =
      connection.localProcess?.state === 'stopped'
        ? '本地运行已停止'
        : authentication === 'required'
          ? '等待完成登录'
          : enabled
            ? authenticated
              ? '本地 Codex 已连接'
              : '已连接，登录状态待核对'
            : connection.localAttempt?.state === 'starting'
              ? '正在连接'
              : '尚未连接';
    const actions = el('div', { className: 'actions' });
    if (connection.allowLocalStart) {
      const start = button(
        draft.localId ? '核对上次启动' : '启动本地 Codex',
        () => run(() => (draft.localId ? refresh() : reserve('local'))),
        'button primary',
      );
      start.disabled =
        busy ||
        (!draft.localId &&
          (retained || enabled || installation !== 'found' || connection.localStartLimitReached));
      actions.append(start);
    }
    const check = button(
      enabled && !retained && !connection.connectionLimitReached ? '重新核对连接' : '刷新连接状态',
      () =>
        run(() =>
          enabled && !pending() && !connection.connectionLimitReached
            ? reserve('connection')
            : refresh(),
        ),
      'button secondary',
    );
    check.disabled = busy;
    actions.append(check);
    summary.replaceChildren(
      el(
        'div',
        { className: 'section-heading' },
        el('h2', {}, '开发连接'),
        badge(state, enabled && authenticated ? 'green' : 'amber'),
      ),
      el(
        'p',
        { className: 'muted' },
        enabled
          ? connection.allowCreate
            ? '已建立本机连接。开始具体需求时仍会核对工程、资料和执行范围。'
            : '当前连接允许使用已有会话。新需求需要允许创建会话的本机入口。'
          : '连接后可在需求中开始工作、回答问题和查看成果。',
      ),
      ...(!enabled && installation === 'not-found'
        ? [
            el(
              'div',
              { className: 'notice warning' },
              '当前启动环境未找到 Codex 命令。请先安装官方 Codex CLI 或将已有命令加入启动环境，再刷新连接状态。',
            ),
          ]
        : []),
      ...(authentication === 'required'
        ? [
            el(
              'div',
              { className: 'notice warning' },
              '请在本机 Codex 中完成登录，再点击“重新核对连接”。',
            ),
          ]
        : []),
      ...(enabled && authentication === 'unknown'
        ? [
            el(
              'div',
              { className: 'notice warning' },
              '连接已建立，但尚未确认登录状态。请重新核对连接；当前状态不代表模型已经可执行。',
            ),
          ]
        : []),
      ...(connection.localProcess?.state === 'stopped'
        ? [
            el(
              'div',
              { className: 'notice warning' },
              '当前本地运行已经停止。请重新打开开发入口，核对原需求后继续。',
            ),
          ]
        : []),
      actions,
    );
    if (connection.endpoint) {
      socket.value = connection.endpoint;
      allowCreate.checked = !!connection.allowCreate;
    } else if (draft.connection) {
      socket.value = draft.connection.socket;
      allowCreate.checked = draft.connection.allowCreate;
    }
    socket.disabled = busy || retained || !!connection.endpoint;
    allowCreate.disabled = busy || retained || !!connection.endpoint;
    const connect = button(
      draft.connection ? '核对原连接请求' : '连接已有 Codex',
      () => run(() => (draft.connection ? refresh() : reserve('connection'))),
      'button secondary',
    );
    connect.disabled =
      busy ||
      (!draft.connection &&
        (retained ||
          connection.connectionLimitReached ||
          (!connection.allowSetup && !connection.endpoint)));
    advanced.replaceChildren(
      el('summary', {}, '连接已有运行（进阶）'),
      el(
        'div',
        { className: 'stack' },
        el(
          'p',
          { className: 'muted' },
          '适用于已经在本机启动的 Codex。允许创建会话只影响新需求，不会立即开始执行。',
        ),
        field('本地 socket 路径', socket),
        el('label', { className: 'actions' }, allowCreate, '允许为新需求创建会话'),
        connect,
      ),
    );
    const attempts = [
      ...(connection.localAttempts || []).map((item: any) => ({ ...item, label: '本机启动' })),
      ...(connection.connectionAttempts || []).map((item: any) => ({ ...item, label: '连接检查' })),
    ].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    history.replaceChildren();
    if (attempts.length)
      history.append(
        el(
          'details',
          { className: 'panel panel-body' },
          el('summary', {}, '最近连接记录'),
          ...attempts.map((attempt: any) =>
            el(
              'div',
              { className: 'work-block' },
              el(
                'div',
                { className: 'actions' },
                el('span', {}, attempt.label),
                badge(
                  (
                    {
                      starting: '正在启动',
                      checking: '正在检查',
                      connected: '已连接',
                      checked: '检查完成',
                      failed: '未完成',
                    } as any
                  )[attempt.state] || '待核对',
                  ['connected', 'checked'].includes(attempt.state) ? 'green' : 'amber',
                ),
                el('time', {}, formatDate(attempt.startedAt)),
              ),
              attempt.issue ? el('p', {}, attempt.issue) : null,
            ),
          ),
        ),
      );
    if (retained) {
      const sameOwner = draft.instanceId === connection.instanceId;
      const retry = button('重试原请求', () => run(sendPending), 'button secondary');
      retry.disabled = busy || !sameOwner;
      history.append(
        el(
          'div',
          { className: 'notice warning stack' },
          el(
            'p',
            {},
            sameOwner
              ? '原请求已保留。先刷新核对；如果网络中断且仍未收到结果，可明确重试同一个请求。'
              : '原请求属于另一入口，已保留记录；这里不会替它启动新的运行。',
          ),
          ...(sameOwner ? [retry] : []),
        ),
      );
    }
    if (connection.localStartLimitReached || connection.connectionLimitReached)
      history.append(
        el(
          'p',
          { className: 'notice' },
          '当前入口已达到连接操作上限，历史仍可核对。继续操作前请重新打开工作台。',
        ),
      );
  }
  const changed = () => {
    if (!active()) return;
    const current = readDraft<ConnectionDraft>(key) || {};
    if (stable(current) === observed) return;
    draft = current;
    socket.value = current.connection?.socket || current.socket || '';
    allowCreate.checked = current.connection?.allowCreate ?? current.allowCreate ?? true;
    status.textContent = '另一页面已更新连接操作。请先核对当前状态。';
    paint();
  };
  window.addEventListener('storage', changed);
  ctx.signal.addEventListener(
    'abort',
    () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('storage', changed);
    },
    { once: true },
  );
  await refresh();
}
