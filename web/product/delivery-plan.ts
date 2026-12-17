import {
  api,
  ApiError,
  badge,
  button,
  clearDraft,
  coordinateDraft,
  el,
  emptyState,
  errorMessage,
  field,
  notify,
  openDialog,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';
import {
  dispositions,
  editConditions,
  reasonText,
  type CheckDefinition,
  type Condition,
  type PlannedCondition,
} from './acceptance.js';
import { editScenarios } from './scenario-editor.js';

type Scenario = {
  id: string;
  title: string;
  surfaces: string[];
  entry: string;
  preconditions: string[];
  steps: string[];
  expected: string[];
  recovery: string;
  obligations: string[];
  target?: { identity: string; revision: string; environment: string; dataIdentity: string };
};

type WorkItem = {
  id: string;
  title: string;
  outcome: string;
  sources: string[];
  dependsOn: string[];
  scenarios?: string[];
};

type TaskPlan = {
  configDigest: string;
  contractDigest: string;
  task: { claims?: string[]; obligations?: Condition[]; workItems?: WorkItem[] };
  checks?: CheckDefinition[];
  scenarios?: Scenario[];
};
type Assessment = Map<string, PlannedCondition>;

const surfaces: Record<string, string> = {
  web: 'Web',
  service: '服务端',
  'dynamic-client': '动态化客户端',
  ios: 'iOS',
  android: 'Android',
};

/** Product pages read and write through the product origin, not the review
 * server. The review paths exist for the review UI; using them here made the
 * plan panel read-only on the product side. */
function base(taskId: string): string {
  return '/api/product/work/' + encodeURIComponent(taskId);
}

/** Save with the same inspected-preview protocol every other contract write uses. */
async function saveWithPreview(
  taskId: string,
  path: string,
  method: 'PATCH',
  plan: TaskPlan,
  reason: string,
  payload: Record<string, unknown>,
  previewPath: string,
) {
  const common = {
    expectedConfigDigest: plan.configDigest,
    expectedContractDigest: plan.contractDigest,
    reason,
    ...payload,
  };
  const preview = await api(base(taskId) + previewPath, {
    method: 'POST',
    body: JSON.stringify(common),
  });
  return api(base(taskId) + path, {
    method,
    body: JSON.stringify({ ...common, expectedPreviewDigest: preview.digest }),
  });
}

function scenarioCard(scenario: Scenario, conditions: Condition[]) {
  const byId = new Map(conditions.map((item) => [item.id, item]));
  const mapped = scenario.obligations.map((id) => byId.get(id)).filter(Boolean) as Condition[];
  return el(
    'details',
    { className: 'scenario-card' },
    el(
      'summary',
      {},
      el('strong', {}, scenario.title || scenario.id),
      el(
        'span',
        { className: 'scenario-surfaces' },
        scenario.surfaces.map((surface) => badge(surfaces[surface] || surface, 'neutral')),
      ),
      mapped.length
        ? badge(mapped.length + ' 项完成标准', 'blue')
        : conditions.length
          ? badge('尚未对应完成标准', 'amber')
          : badge('待补充完成标准', 'neutral'),
    ),
    el('p', { className: 'muted' }, '从 ' + scenario.entry),
    scenario.preconditions.length
      ? el(
          'div',
          { className: 'work-block' },
          el('h4', {}, '开始前需要'),
          el(
            'ul',
            {},
            scenario.preconditions.map((item) => el('li', {}, item)),
          ),
        )
      : null,
    el(
      'div',
      { className: 'work-block' },
      el('h4', {}, '怎么验证'),
      el(
        'ol',
        {},
        scenario.steps.map((item) => el('li', {}, item)),
      ),
    ),
    el(
      'div',
      { className: 'work-block' },
      el('h4', {}, '应看到'),
      el(
        'ul',
        {},
        scenario.expected.map((item) => el('li', {}, item)),
      ),
    ),
    scenario.recovery ? el('p', { className: 'muted' }, '出问题时：' + scenario.recovery) : null,
    mapped.length
      ? el(
          'p',
          { className: 'muted' },
          '对应完成标准：' + mapped.map((item) => item.description).join('；'),
        )
      : null,
    scenario.target
      ? el(
          'p',
          { className: 'meta' },
          '目标：' +
            scenario.target.identity +
            ' · ' +
            scenario.target.revision +
            ' · ' +
            scenario.target.environment,
        )
      : null,
  );
}

type WorkItemProgress = {
  /** The declared work item, not its id. */
  item: WorkItem;
  selection?: { id: string; declarationDigest: string };
  latest?: { record?: { input?: { state?: string; summary?: string; next?: string } } };
  head?: { id: string; digest: string } | null;
  basisDigest?: string;
  readiness?: { state: 'available' | 'waiting' | 'unknown'; reasons: string[] };
};

const progressStates: Record<string, [string, 'neutral' | 'blue' | 'green' | 'amber' | 'red']> = {
  queued: ['待开始', 'neutral'],
  active: ['进行中', 'blue'],
  blocked: ['有阻碍', 'red'],
  // `handoff` is the only state that satisfies a dependency; there is no
  // separate "done", so the label says what it actually unlocks.
  handoff: ['已交接，前置已满足', 'green'],
};

function workItemRow(
  item: WorkItem,
  all: WorkItem[],
  progress?: Map<string, WorkItemProgress>,
  sourceNames?: Map<string, string>,
  onProgress?: (
    item: WorkItem,
    state: WorkItemProgress | undefined,
    input: { state?: string; summary?: string; next?: string } | undefined,
  ) => void,
  onStart?: (item: WorkItem) => void,
) {
  const state = progress?.get(item.id);
  // The progress record nests its payload under `record`; reading `input`
  // directly showed every delivered item as "not started".
  const input = state?.latest?.record?.input;
  const value = input?.state ?? '';
  const [label, tone] = progressStates[value] ?? ['未开始', 'neutral'];
  const waiting = state?.readiness?.state === 'waiting';
  const ready = state?.readiness?.state === 'available' && !!state.selection;
  return el(
    'tr',
    {},
    el(
      'td',
      {},
      el('strong', {}, item.title || item.id),
      item.outcome ? el('p', { className: 'muted' }, item.outcome) : null,
    ),
    el(
      'td',
      { className: 'muted' },
      item.sources.map((id) => sourceNames?.get(id) ?? id).join('、') || '—',
    ),
    el(
      'td',
      { className: 'muted' },
      item.dependsOn.length
        ? item.dependsOn.map((id) => all.find((entry) => entry.id === id)?.title || id).join('、')
        : '可以独立开始',
    ),
    el(
      'td',
      {},
      badge(waiting ? '等前置' : label, waiting ? 'amber' : tone),
      input?.summary ? el('p', { className: 'muted' }, input.summary) : null,
      el(
        'div',
        { className: 'actions' },
        onProgress
          ? button('更新进展', () => onProgress(item, state, input), 'button quiet small')
          : null,
        onStart && ready ? button('开始处理', () => onStart(item), 'button quiet small') : null,
        onStart && !ready
          ? el(
              'small',
              { className: 'muted' },
              waiting
                ? '先核对前置工作项的交接，再开始这一项。'
                : '工作项进展尚未核对，请刷新计划后再开始。',
            )
          : null,
      ),
    ),
  );
}

/** "How will this be done, and how will we know it is done" — the two things a
 * delivery product must answer before the user hands work over. */
/** Splitting a requirement is the moment it becomes followable. Without this,
 * a requirement spanning several product surfaces can only be one blob of text. */
function checkboxGroup(
  entries: { id: string; label: string }[],
  selected: string[],
): { node: HTMLElement; values: () => string[] } {
  const inputs = entries.map((entry) => ({
    id: entry.id,
    input: el('input', { type: 'checkbox', checked: selected.includes(entry.id) }),
    label: entry.label,
  }));
  const node = el(
    'div',
    { className: 'stack' },
    ...inputs.map((entry) =>
      el('label', { className: 'actions' }, entry.input, el('span', null, entry.label)),
    ),
  );
  return {
    node,
    values: () => inputs.filter((entry) => entry.input.checked).map((entry) => entry.id),
  };
}

type WorkItemProposalChoice = {
  source: { operation: string };
  proposalDigest: string;
  basisDigest: string;
  summary: string;
  questions: string[];
};
type WorkItemsPending = {
  kind: 'proposal' | 'manual';
  body: Record<string, any>;
  revision?: string;
};
type WorkItemsDraft = {
  id: string;
  items: WorkItem[];
  configDigest: string;
  contractDigest: string;
  proposal?: WorkItemProposalChoice;
  pending?: WorkItemsPending;
};
function workItemData(value: unknown): string {
  return JSON.stringify(value, (_key, entry) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [key, entry[key]]),
        )
      : entry,
  );
}

async function editWorkItems(
  ctx: ViewContext,
  taskId: string,
  plan: TaskPlan,
  current: WorkItem[],
  detailSources: { id: string; name?: string }[],
): Promise<void> {
  const dialog = openDialog('拆分工作项');
  ctx.signal.addEventListener('abort', dialog.close, { once: true });
  const draftKey = 'work-items-draft:' + taskId;
  const saved = readDraft<WorkItemsDraft>(draftKey);
  let retained = workItemData(saved);
  const draft: WorkItemsDraft = saved ?? {
    id: requestId(),
    items: structuredClone(
      current.length
        ? current
        : [
            {
              id: 'wi-' + requestId().slice(0, 8),
              title: '',
              outcome: '',
              sources: [],
              dependsOn: [],
            },
          ],
    ),
    configDigest: plan.configDigest,
    contractDigest: plan.contractDigest,
  };
  let busy = false;
  let writing: Promise<void> = Promise.resolve();
  const list = el('div', { className: 'stack' });
  const state = el('p', { className: 'muted', role: 'status', tabindex: '-1' });
  const aiState = el('div', { className: 'stack', role: 'status' });
  const editor = el('div', { className: 'stack' });
  const recovery = el('div', { className: 'stack' });
  const sourceLabels = new Map(detailSources.map((entry) => [entry.id, entry.name || entry.id]));
  const sources: string[] = (plan as any).sources ?? [];
  const unavailable = '浏览器无法保留这份工作项草稿，尚未发送保存请求。请恢复本地存储后再试。';
  const persist = (): Promise<void> => {
    const snapshot = structuredClone(draft);
    writing = writing
      .catch(() => {})
      .then(() =>
        coordinateDraft(
          draftKey,
          () => {
            if (workItemData(readDraft(draftKey)) !== retained)
              throw new Error('另一页面已更新这份工作项草稿，请保留当前输入并重新打开核对。');
            saveDraft(draftKey, snapshot);
            if (workItemData(readDraft(draftKey)) !== workItemData(snapshot))
              throw new Error(unavailable);
            retained = workItemData(snapshot);
          },
          unavailable,
        ),
      );
    return writing;
  };
  const changed = () => {
    void persist().catch((error) => {
      state.className = 'error';
      state.textContent = errorMessage(error);
    });
  };
  const finish = async (message: string) => {
    await writing;
    await coordinateDraft(
      draftKey,
      () => {
        if (workItemData(readDraft(draftKey)) === retained) clearDraft(draftKey);
      },
      '暂时无法核对工作项草稿，保存结果仍然保留。',
    );
    if (ctx.signal.aborted) return;
    dialog.close();
    notify(message, 'success');
    ctx.refresh();
  };
  const paintProposal = () => {
    aiState.replaceChildren();
    if (!draft.proposal) return;
    aiState.append(
      el(
        'p',
        {},
        '已载入 AI 拆分建议。保存时会核对原建议及其需求和工程依据，并保留实际采纳的清单。',
      ),
      el('p', {}, draft.proposal.summary),
      ...(draft.proposal.questions.length
        ? [
            el('strong', {}, '原建议提出的待核对问题'),
            el(
              'ul',
              {},
              draft.proposal.questions.map((question) => el('li', {}, question)),
            ),
          ]
        : []),
    );
  };
  const freeze = () => {
    for (const control of editor.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
    >('input,textarea,select,button'))
      control.disabled = busy || !!draft.pending;
    save.disabled = busy || !!draft.pending;
  };
  const inspectSaved = async () => {
    const pending = draft.pending;
    if (!pending || busy) return;
    busy = true;
    freeze();
    paintRecovery();
    state.className = 'status';
    state.textContent = '正在核对已保存的工作项…';
    try {
      if (pending.kind === 'proposal') {
        const receipt = await api(
          base(taskId) +
            '/work-items/adoption' +
            (pending.revision ? '?revision=' + encodeURIComponent(pending.revision) : ''),
        );
        const adoption = receipt?.adoption;
        if (
          receipt.taskId === taskId &&
          !receipt.issues?.length &&
          adoption &&
          adoption.origin?.kind === 'native' &&
          adoption.origin.operation === pending.body.source.operation &&
          adoption.proposalDigest === pending.body.expectedProposalDigest &&
          adoption.previewDigest === pending.body.expectedPreviewDigest &&
          workItemData(adoption.adoptedWorkItems) === workItemData(pending.body.workItems) &&
          adoption.reason === pending.body.reason
        ) {
          await finish(
            receipt.declarationMatch === 'matches'
              ? '原建议与实际采用的工作项已核对并保存。'
              : '原建议已采纳；当前工作项后来有更新，请查看已保存计划。',
          );
          return;
        }
        state.textContent =
          '尚未核对到这次建议的准确采纳记录。原建议、编辑内容与保存请求已保留，不会自动再次保存。';
      } else {
        const current = await api(base(taskId) + '/work-items');
        if (workItemData(current.task?.workItems ?? []) === workItemData(pending.body.workItems)) {
          state.textContent =
            '当前已保存的工作项与这份清单一致。原请求回执仍未知，你可以明确使用当前清单。';
          recovery.append(
            button(
              '使用已保存的当前清单',
              () => finish('已确认使用当前保存的工作项。'),
              'button secondary',
            ),
          );
          return;
        }
        state.textContent =
          '当前工作项与待核对清单不同。原输入与请求已保留，请先核对已保存计划，不会自动再次保存。';
      }
    } catch (error) {
      state.className = 'error';
      state.textContent = errorMessage(error);
    } finally {
      busy = false;
      freeze();
      for (const control of recovery.querySelectorAll<HTMLButtonElement>('button'))
        control.disabled = false;
    }
  };
  const paintRecovery = () => {
    recovery.replaceChildren();
    if (!draft.pending) return;
    recovery.append(
      el(
        'p',
        { className: 'notice warning' },
        '上次保存结果需要核对。已保留完整原请求和输入，核对只读取记录，不会重新提交。',
      ),
      button('核对工作项保存结果', inspectSaved, 'button secondary'),
    );
    for (const control of recovery.querySelectorAll<HTMLButtonElement>('button'))
      control.disabled = busy;
  };
  const redraw = () => {
    list.replaceChildren(
      ...draft.items.map((item, index) => {
        const title = el('input', {
          className: 'input',
          value: item.title,
          placeholder: '例如：完成订单确认页面',
          'aria-label': `第 ${index + 1} 个工作项名称`,
        });
        const outcome = el('textarea', {
          className: 'input',
          rows: '2',
          value: item.outcome,
          placeholder: '完成时应当是什么样',
          'aria-label': `第 ${index + 1} 个工作项产出`,
        });
        const scopes = checkboxGroup(
          sources.map((id) => ({ id, label: sourceLabels.get(id) ?? id })),
          item.sources,
        );
        const depends = checkboxGroup(
          draft.items
            .filter((_, other) => other !== index)
            .map((other) => ({ id: other.id, label: other.title || other.id })),
          item.dependsOn,
        );
        const scenarios = checkboxGroup(
          (plan.scenarios ?? []).map((scenario) => ({ id: scenario.id, label: scenario.title })),
          item.scenarios ?? [],
        );
        const update = () => {
          if (busy || draft.pending) return;
          draft.items[index] = {
            ...draft.items[index]!,
            title: title.value,
            outcome: outcome.value,
            sources: scopes.values(),
            dependsOn: depends.values(),
            ...(item.scenarios !== undefined || scenarios.values().length
              ? { scenarios: scenarios.values() }
              : {}),
          };
          changed();
        };
        const scopeNote = el('small', { className: 'muted' });
        const paintScope = () => {
          scopeNote.textContent = scopes.values().length ? '' : '至少选择一个涉及工程';
        };
        scopes.node.addEventListener('change', paintScope);
        paintScope();
        for (const control of [title, outcome]) control.addEventListener('input', update);
        for (const group of [scopes, depends, scenarios])
          group.node.addEventListener('change', update);
        return el(
          'section',
          { className: 'panel panel-body stack' },
          el(
            'div',
            { className: 'section-heading' },
            el('strong', {}, `工作项 ${index + 1}`),
            draft.items.length > 1
              ? button(
                  '移除',
                  () => {
                    if (busy || draft.pending) return;
                    draft.items = draft.items.filter((_, other) => other !== index);
                    changed();
                    redraw();
                    freeze();
                  },
                  'button quiet small',
                )
              : null,
          ),
          field('名称', title),
          field('产出', outcome),
          el(
            'div',
            { className: 'form-grid' },
            field('涉及工程', el('div', { className: 'stack' }, scopes.node, scopeNote)),
            field('依赖', depends.node),
          ),
          plan.scenarios?.length || item.scenarios?.length
            ? field('对应验证场景', scenarios.node)
            : null,
        );
      }),
    );
  };
  const readProposal = async () => {
    if (busy || draft.pending) return;
    busy = true;
    freeze();
    aiState.replaceChildren(el('p', {}, '正在读取原建议与当前依据…'));
    try {
      await persist();
      const candidates = await api(base(taskId) + '/work-items/proposals');
      const latest = (candidates?.candidates ?? [])[0];
      if (!latest) {
        aiState.replaceChildren(el('p', {}, '还没有 AI 提议。先让 AI 提出拆分，再回到这里读取。'));
        return;
      }
      const source = { operation: latest.operation };
      const read = await api(base(taskId) + '/work-items/proposals/read', {
        method: 'POST',
        body: JSON.stringify(source),
      });
      if (ctx.signal.aborted) return;
      if (read.current !== true) {
        aiState.replaceChildren(
          el(
            'p',
            { className: 'notice warning' },
            '这份建议的需求或工程依据已变化，尚未载入或采纳。请让 AI 基于当前内容重新提议。原输入仍保留。',
          ),
          el('p', {}, read.proposal?.summary ?? ''),
          ...(read.issue
            ? [el('details', {}, el('summary', {}, '查看原因'), el('p', {}, read.issue))]
            : []),
        );
        return;
      }
      const proposed = read.proposal?.workItems;
      if (!Array.isArray(proposed) || !proposed.length) {
        aiState.replaceChildren(
          el('p', {}, '这次提议没有给出工作项。'),
          el('p', {}, read.proposal?.summary ?? ''),
          el(
            'ul',
            {},
            (read.proposal?.questions ?? []).map((question: string) => el('li', {}, question)),
          ),
        );
        return;
      }
      if (
        !/^[a-f0-9]{64}$/.test(read.proposalDigest || '') ||
        read.proposal.taskId !== taskId ||
        read.origin?.kind !== 'native' ||
        read.origin.operation !== source.operation
      )
        throw new Error('原建议的来源或需求身份无法核对，尚未载入。');
      draft.items = structuredClone(proposed);
      draft.configDigest = read.configDigest;
      draft.contractDigest = read.contractDigest;
      draft.proposal = {
        source,
        proposalDigest: read.proposalDigest,
        basisDigest: read.proposal.basisDigest,
        summary: read.proposal.summary,
        questions: read.proposal.questions,
      };
      await persist();
      redraw();
      paintProposal();
    } catch (error) {
      if (ctx.signal.aborted) return;
      if (error instanceof ApiError && error.data?.code === 'invalid_native_work_item_proposal') {
        const issues = Array.isArray(error.data.issues) ? error.data.issues : [];
        aiState.replaceChildren(
          el(
            'div',
            { className: 'notice warning stack', role: 'status' },
            el('strong', {}, '这次 AI 提议的格式不完整'),
            el(
              'p',
              {},
              '原回复和当前工作项草稿均已保留，尚未载入或采纳。请查看需求进展中的原回复，再让 AI 提出符合要求的拆分。',
            ),
            issues.length
              ? el(
                  'details',
                  {},
                  el('summary', {}, '查看不符合格式的字段'),
                  el(
                    'ul',
                    {},
                    ...issues
                      .slice(0, 12)
                      .map((issue: { path?: string; code?: string }) =>
                        el('li', {}, String(issue.path ?? '') + ' · ' + String(issue.code ?? '')),
                      ),
                  ),
                )
              : null,
          ),
        );
      } else aiState.replaceChildren(el('p', { className: 'error' }, errorMessage(error)));
    } finally {
      busy = false;
      freeze();
    }
  };
  const save = button(
    '保存工作项',
    async () => {
      if (busy || draft.pending) return;
      const cleaned = draft.items
        .map((item) => ({ ...item, title: item.title.trim(), outcome: item.outcome.trim() }))
        .filter((item) => item.title);
      if (!cleaned.length || cleaned.some((item) => !item.sources.length)) {
        state.className = 'error';
        state.textContent = !cleaned.length
          ? '至少填写一个工作项名称。'
          : '每个工作项都要选择涉及工程。';
        return;
      }
      busy = true;
      freeze();
      state.className = 'status';
      state.textContent = '正在核对并保存工作项…';
      let submitted = false;
      try {
        draft.items = cleaned;
        await persist();
        const kind = draft.proposal ? 'proposal' : 'manual';
        const payload = draft.proposal
          ? {
              source: draft.proposal.source,
              reason: '核对并采纳 AI 工作项建议',
              workItems: cleaned,
            }
          : {
              expectedConfigDigest: draft.configDigest,
              expectedContractDigest: draft.contractDigest,
              reason: '拆分工作项',
              workItems: cleaned,
            };
        const endpoint = base(taskId) + '/work-items' + (kind === 'proposal' ? '/proposals' : '');
        const preview = await api(endpoint + '/preview', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (draft.proposal && preview.proposalDigest !== draft.proposal.proposalDigest)
          throw new Error('原建议内容已经变化，尚未保存，请重新读取核对。');
        if (ctx.signal.aborted) return;
        draft.pending = {
          kind,
          body: {
            ...payload,
            ...(draft.proposal ? { expectedProposalDigest: draft.proposal.proposalDigest } : {}),
            expectedPreviewDigest: kind === 'proposal' ? preview.previewDigest : preview.digest,
          },
        };
        await persist();
        submitted = true;
        const result = await api(endpoint + '/save', {
          method: 'POST',
          body: JSON.stringify(draft.pending.body),
        });
        if (result.task !== taskId || typeof result.revision !== 'string')
          throw new Error('保存回执与原需求不一致，已保留原请求。');
        if (kind === 'proposal') {
          if (result.workItemAdoption?.revision !== result.revision)
            throw new Error('尚未核对到建议采纳档案，已保留原请求。');
          draft.pending.revision = result.revision;
          await persist();
          busy = false;
          await inspectSaved();
        } else await finish('工作项已保存。');
      } catch (error) {
        const refused =
          submitted &&
          draft.pending?.kind === 'proposal' &&
          error instanceof ApiError &&
          error.data?.notRecorded === true &&
          error.data?.code === 'work_item_proposal_not_recorded';
        if (!submitted || refused) {
          const original = draft.pending;
          delete draft.pending;
          try {
            await persist();
          } catch {
            draft.pending = original;
          }
        }
        state.className = 'error';
        state.textContent = draft.pending
          ? '保存结果需要核对。原请求与输入已保留，不会自动再次保存。'
          : refused
            ? '建议依据已变化或无法确认，本次尚未保存。原输入已保留，请重新读取建议后再核对。'
            : errorMessage(error);
      } finally {
        busy = false;
        paintRecovery();
        freeze();
      }
    },
    'button primary',
  );
  editor.append(
    el('p', {}, '把一个需求拆成可以分别推进、分别核对的工作项。只有真正需要先后顺序时才添加依赖。'),
    el(
      'div',
      { className: 'actions' },
      button(
        '让 AI 提议拆分',
        () => {
          if (busy || draft.pending) return;
          const next = new URLSearchParams(location.search);
          next.set('view', 'work');
          next.set('purpose', 'work-items');
          for (const key of ['item', 'itemDigest', 'itemSource']) next.delete(key);
          ctx.navigate(location.pathname + '?' + next);
        },
        'button secondary small',
      ),
      button('读取 AI 的拆分', readProposal, 'button secondary small'),
    ),
    aiState,
    list,
    button(
      '再加一个工作项',
      () => {
        if (busy || draft.pending) return;
        draft.items.push({
          id: 'wi-' + requestId().slice(0, 8),
          title: '',
          outcome: '',
          sources: [],
          dependsOn: [],
        });
        changed();
        redraw();
        freeze();
      },
      'button secondary small',
    ),
  );
  dialog.body.append(editor, recovery, state);
  dialog.footer.append(button('取消', dialog.close, 'button secondary'), save);
  redraw();
  paintProposal();
  paintRecovery();
  freeze();
}

export function deliveryPlanPanel(ctx: ViewContext, detail: any, taskId: string): HTMLElement {
  const host = el('section', { className: 'work-block delivery-plan', 'aria-label': '计划与验收' });
  const canWrite = Boolean(detail?.capabilities?.editRequirement);
  let loaded: (TaskPlan & { workItems?: any }) | null = null;
  let assessed: Assessment = new Map();
  let progress: Map<string, WorkItemProgress> = new Map();
  const sourceNames = new Map<string, string>(
    (detail?.requirement?.sources ?? []).map((entry: any) => [entry.id, entry.name || entry.id]),
  );

  const startItem = (item: WorkItem) => {
    const selected = progress.get(item.id);
    if (!selected?.selection || selected.readiness?.state !== 'available') {
      notify('工作项版本或前置交接尚未核对，请刷新计划。', 'error');
      return;
    }
    const begin = (source: string) => {
      if (!item.sources.includes(source)) return;
      const next = new URLSearchParams(location.search);
      next.set('view', 'work');
      next.delete('purpose');
      next.set('item', selected.selection!.id);
      next.set('itemDigest', selected.selection!.declarationDigest);
      next.set('itemSource', source);
      ctx.navigate(location.pathname + '?' + next);
    };
    if (item.sources.length === 1) {
      begin(item.sources[0]!);
      return;
    }
    const dialog = openDialog('选择工作项的起始工程');
    ctx.signal.addEventListener('abort', dialog.close, { once: true });
    const selector = el(
      'select',
      { className: 'input', 'aria-label': '工作项起始工程' },
      item.sources.map((source) =>
        el('option', { value: source }, sourceNames.get(source) ?? source),
      ),
    );
    dialog.body.append(
      el(
        'p',
        {},
        '本次只处理选定工作项。选择宿主从哪个工程开始；该项涉及的其他工程和已核对依赖会一并带入。',
      ),
      field('起始工程', selector),
    );
    dialog.footer.append(
      button('取消', dialog.close, 'button secondary'),
      button(
        '继续填写工作要求',
        () => {
          dialog.close();
          begin(selector.value);
        },
        'button primary',
      ),
    );
  };

  /** Recording progress is how a split stays truthful between sessions. */
  const editProgress = (
    item: WorkItem,
    state: WorkItemProgress | undefined,
    input: { state?: string; summary?: string; next?: string } | undefined,
  ) => {
    const dialog = openDialog(item.title || item.id);
    ctx.signal.addEventListener('abort', dialog.close, { once: true });
    // Handoff releases dependencies, so it records that this item's delivery
    // conditions are met, not merely that an agent turn has ended.
    const states: [string, string][] = [
      ['queued', '待开始'],
      ['active', '进行中'],
      ['blocked', '有阻碍'],
      ['handoff', '交付条件已满足，可交给下一环'],
    ];
    const choice = el(
      'select',
      { className: 'input', 'aria-label': '进展状态' },
      ...states.map(([value, label]) =>
        el('option', { value, selected: input?.state === value }, label),
      ),
    );
    const summary = el('textarea', {
      className: 'input',
      rows: '3',
      value: input?.summary ?? '',
      placeholder: '做到哪一步了，实际改了什么',
      'aria-label': '进展说明',
    });
    const next = el('input', {
      className: 'input',
      value: input?.next ?? '',
      placeholder: '下一步要做什么',
      'aria-label': '下一步',
    });
    const note = el('p', { className: 'muted', role: 'status' });
    dialog.body.append(
      el('p', {}, '进展只记录本机事实，不会运行检查，也不代表验收通过。'),
      field('状态', choice),
      field('进展说明', summary),
      field('下一步', next),
      note,
    );
    const save = button(
      '保存进展',
      async () => {
        save.disabled = true;
        note.textContent = '正在保存…';
        try {
          await api(base(taskId) + '/work-items/' + encodeURIComponent(item.id) + '/progress', {
            method: 'POST',
            body: JSON.stringify({
              id: requestId(),
              expectedHead: state?.head ?? null,
              expectedBasisDigest: state?.basisDigest ?? '',
              state: choice.value,
              actor: '本机',
              summary: summary.value.trim(),
              next: next.value.trim(),
              blockers: [],
            }),
          });
          if (ctx.signal.aborted) return;
          dialog.close();
          notify('进展已保存。', 'success');
          ctx.refresh();
        } catch (error) {
          note.className = 'error';
          note.textContent = errorMessage(error);
          save.disabled = false;
        }
      },
      'button primary',
    );
    dialog.footer.append(button('取消', dialog.close, 'button secondary'), save);
  };

  const paint = () => {
    if (!loaded) return;
    const conditions = Array.isArray(loaded.task.obligations) ? loaded.task.obligations : [];
    const scenarios = Array.isArray(loaded.scenarios) ? loaded.scenarios : [];
    const items: WorkItem[] =
      loaded.task.workItems ??
      (Array.isArray(loaded.workItems?.items)
        ? loaded.workItems.items.map((entry: any) => entry.item ?? entry).filter(Boolean)
        : []);

    const summary = [
      conditions.length ? conditions.length + ' 项完成标准' : '',
      scenarios.length ? scenarios.length + ' 条验证路径' : '',
      items.length ? items.length + ' 个工作项' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const children: Node[] = [
      el(
        'p',
        { className: 'muted' },
        summary
          ? '查看交付中的计划与验证约定，也可以补充目标或约束。'
          : '可以直接开始交付。计划与验证路径可随工作完善，也可以在这里补充约束。',
      ),
      ...(canWrite
        ? [
            el(
              'div',
              { className: 'actions' },
              button(
                conditions.length ? '调整完成标准' : '补充完成标准',
                () => void editConditions(ctx, taskId, loaded as any, conditions),
                'button secondary small',
              ),
              !scenarios.length
                ? button(
                    '补充验证路径',
                    () => void editScenarios(ctx, taskId, loaded as any, scenarios),
                    'button secondary small',
                  )
                : null,
              !items.length
                ? button(
                    '拆分工作项（可选）',
                    () =>
                      void editWorkItems(
                        ctx,
                        taskId,
                        loaded as any,
                        items,
                        detail?.requirement?.sources ?? [],
                      ),
                    'button secondary small',
                  )
                : null,
            ),
          ]
        : []),
    ];

    // Keep the plan editable without showing empty forms as prerequisites.
    if (conditions.length)
      children.push(
        el(
          'div',
          { className: 'plan-section' },
          el(
            'div',
            { className: 'section-heading' },
            el('h4', {}, '要达成'),
            conditions.length ? badge(String(conditions.length), 'blue') : badge('未定义', 'amber'),
          ),
          conditions.length
            ? el(
                'div',
                { className: 'table-wrap' },
                el(
                  'table',
                  { className: 'data-table acceptance-table' },
                  el(
                    'thead',
                    {},
                    el(
                      'tr',
                      {},
                      ['要达成的结果', '依据', '结论'].map((label) =>
                        el('th', { scope: 'col' }, label),
                      ),
                    ),
                  ),
                  el(
                    'tbody',
                    {},
                    conditions.map((condition) => {
                      const row = assessed.get(condition.id);
                      const disposition = row?.disposition ?? 'not-assessed';
                      const [label, tone] =
                        dispositions[disposition] ?? dispositions['not-assessed']!;
                      return el(
                        'tr',
                        {},
                        el('td', {}, el('strong', {}, condition.description)),
                        el(
                          'td',
                          { className: 'muted' },
                          condition.checks?.length
                            ? condition.checks.join('、')
                            : condition.external
                              ? condition.external
                              : '尚未说明依据',
                        ),
                        el(
                          'td',
                          {},
                          badge(label!, tone),
                          el('p', { className: 'muted' }, reasonText(condition, row)),
                        ),
                      );
                    }),
                  ),
                ),
              )
            : el('p', { className: 'muted' }, '还没有写清什么算完成。'),
        ),
      );

    if (scenarios.length)
      children.push(
        el(
          'div',
          { className: 'plan-section' },
          el(
            'div',
            { className: 'section-heading' },
            el('h4', {}, '怎么验'),
            scenarios.length ? badge(String(scenarios.length), 'blue') : badge('未定义', 'amber'),
          ),
          scenarios.length
            ? el(
                'div',
                { className: 'scenario-list' },
                scenarios.map((scenario) => scenarioCard(scenario, conditions)),
              )
            : el('p', { className: 'muted' }, '还没有写清按什么路径验证；执行后只能靠人工判断。'),
          canWrite
            ? button(
                scenarios.length ? '修改验证路径' : '定义验证路径',
                () => void editScenarios(ctx, taskId, loaded as any, scenarios),
                'button secondary small',
              )
            : null,
        ),
      );

    if (items.length)
      children.push(
        el(
          'div',
          { className: 'plan-section' },
          el(
            'div',
            { className: 'section-heading' },
            el('h4', {}, '怎么拆'),
            items.length ? badge(String(items.length), 'blue') : badge('未拆', 'amber'),
            canWrite
              ? button(
                  items.length ? '调整拆分' : '拆成工作项',
                  () =>
                    void editWorkItems(
                      ctx,
                      taskId,
                      loaded as any,
                      items,
                      detail?.requirement?.sources ?? [],
                    ),
                  'button secondary small',
                )
              : null,
          ),
          items.length
            ? el(
                'div',
                { className: 'table-wrap' },
                el(
                  'table',
                  { className: 'data-table' },
                  el(
                    'thead',
                    {},
                    el(
                      'tr',
                      {},
                      ['工作项', '涉及工程', '依赖', '进展'].map((label) =>
                        el('th', { scope: 'col' }, label),
                      ),
                    ),
                  ),
                  el(
                    'tbody',
                    {},
                    items.map((item: WorkItem) =>
                      workItemRow(
                        item,
                        items,
                        progress,
                        sourceNames,
                        canWrite ? editProgress : undefined,
                        canWrite ? startItem : undefined,
                      ),
                    ),
                  ),
                ),
              )
            : el(
                'p',
                { className: 'muted' },
                '还没有拆分。需求涉及多个产品面或工程时，拆成工作项才能分别推进和核对。',
              ),
        ),
      );

    children.push(
      el('small', { className: 'muted' }, '这些是已保存的约定，不代表已经执行或已经通过。'),
    );
    host.replaceChildren(
      el(
        'details',
        { className: 'work-advanced' },
        el(
          'summary',
          {},
          '计划与验收',
          el('span', { className: 'muted' }, ' · ' + (summary || '随交付完善')),
        ),
        ...children,
      ),
    );
  };

  const load = async () => {
    host.replaceChildren(el('p', { className: 'muted', role: 'status' }, '正在读取计划…'));
    try {
      const [plan, scenarios, workItems, results] = await Promise.all([
        api(base(taskId) + '/plan', { signal: ctx.signal }),
        api(base(taskId) + '/scenarios', { signal: ctx.signal }),
        api(base(taskId) + '/work-items', { signal: ctx.signal }).catch(() => null),
        api(base(taskId) + '/results', { signal: ctx.signal }).catch(() => null),
      ]);
      if (ctx.signal.aborted) return;
      const snapshot: TaskPlan & { workItems?: any } = {
        ...plan,
        scenarios: plan.task?.scenarios ?? [],
        workItems,
      };
      loaded = snapshot;
      // Progress is what turns a split into something you can actually follow.
      // A failure here must not hide the split itself, so each item is optional.
      const ids: string[] = (snapshot.task.workItems ?? []).map((item: WorkItem) => item.id);
      const observed = await Promise.all(
        ids.map((id) =>
          api(base(taskId) + '/work-items/' + encodeURIComponent(id) + '/progress', {
            signal: ctx.signal,
          }).catch(() => null),
        ),
      );
      if (ctx.signal.aborted) return;
      progress = new Map(
        observed
          .filter((entry): entry is WorkItemProgress => Boolean(entry) && !!entry.item)
          // `item` is the full declaration, not its id; keying by id is what
          // the row lookup uses, so a mismatch silently emptied every state.
          .map((entry) => [(entry.item as unknown as WorkItem).id, entry]),
      );
      assessed = new Map(
        (Array.isArray(results?.requirements) ? results.requirements : []).map(
          (row: PlannedCondition) => [row.id, row],
        ),
      );
      paint();
    } catch (error) {
      if (ctx.signal.aborted) return;
      host.replaceChildren(
        el('h3', {}, '计划与验收'),
        el('p', { className: 'notice warning' }, '计划暂时无法读取。' + errorMessage(error)),
        button('重新读取', load, 'button secondary small'),
      );
    }
  };
  void load();
  return host;
}
