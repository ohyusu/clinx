import {
  api,
  badge,
  button,
  clearDraft,
  coordinateDraft,
  el,
  emptyState,
  errorMessage,
  field,
  formatDate,
  notify,
  openDialog,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';

type Tone = NonNullable<Parameters<typeof badge>[1]>;

export type Condition = {
  id: string;
  description: string;
  claims: string[];
  checks?: string[];
  external?: string;
};

export type CheckDefinition = {
  id: string;
  description: string;
  source: string;
  inTaskScope: boolean;
};
export type PlannedCondition = Condition & {
  disposition: 'satisfied' | 'unsatisfied' | 'unresolved' | 'not-assessed';
  reason: string;
  historicalRuntime?: true;
};
export type Plan = {
  task: any;
  configDigest: string;
  contractDigest: string;
  sources: string[];
  checks: CheckDefinition[];
  allowTaskWrites?: boolean;
};

export const dispositions: Record<string, [string, Tone]> = {
  satisfied: ['已有支持依据', 'green'],
  unsatisfied: ['未满足', 'red'],
  unresolved: ['待确认', 'amber'],
  'not-assessed': ['尚未核验', 'neutral'],
};

// Engine reasons are English by design; the product surface explains the same
// state in the reader's language instead of echoing internal wording.
export function reasonText(condition: Condition, assessed?: PlannedCondition): string {
  const disposition = assessed?.disposition ?? 'not-assessed';
  if (disposition === 'satisfied') return '所选运行记录为该条件提供了支持依据。';
  if (disposition === 'unsatisfied') return '所选运行记录中，要求的检查未通过。';
  if (disposition === 'unresolved' && assessed?.historicalRuntime)
    return '已保留历史运行观察；需重新检查目标服务或环境，才能确认当前行为。';
  if (disposition === 'unresolved')
    return condition.checks?.length
      ? '要求的检查缺失或结论不明确，需要重新核对。'
      : '需要独立的确认或业务决定，目前还没有记录。';
  return condition.checks?.length
    ? '还没有选择可核对的运行记录。'
    : '还需要有人确认这条标准是否达成。';
}

function conditionsOf(task: any): Condition[] {
  return Array.isArray(task?.obligations) ? task.obligations : [];
}

function evidenceOf(condition: Condition): string {
  if (condition.checks?.length) return condition.checks.length + ' 项技术检查';
  if (condition.external) return '需要外部确认';
  return '尚未说明依据';
}

/** One line that answers "can I trust this yet" without inventing a completion rate. */
function verdict(rows: PlannedCondition[]): { label: string; tone: Tone; detail: string } {
  if (!rows.length) return { label: '尚未定义', tone: 'neutral', detail: '' };
  if (rows.some((row) => row.disposition === 'unsatisfied'))
    return {
      label: '仍有未满足项',
      tone: 'red',
      detail: rows.filter((row) => row.disposition === 'unsatisfied').length + ' 项明确未满足。',
    };
  if (rows.every((row) => row.disposition === 'satisfied'))
    return {
      label: '全部条件已有依据',
      tone: 'green',
      detail: '依据来自所选运行记录；业务取舍仍由你决定。',
    };
  const pending = rows.filter((row) => row.disposition !== 'satisfied').length;
  return {
    label: '尚待确认',
    tone: 'amber',
    detail: pending + ' 项条件还没有可用依据。',
  };
}

function row(condition: Condition, assessed?: PlannedCondition) {
  const disposition = assessed?.disposition ?? 'not-assessed';
  const [label, tone] = dispositions[disposition] || dispositions['not-assessed']!;
  return el(
    'tr',
    {},
    el(
      'td',
      {},
      el('strong', {}, condition.description || condition.id),
      el('p', { className: 'muted' }, reasonText(condition, assessed)),
    ),
    el('td', { className: 'muted' }, evidenceOf(condition)),
    el('td', {}, badge(label!, tone)),
  );
}

function conditionTable(rows: HTMLElement[]): HTMLElement {
  return el(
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
          ['完成标准', '依据', '结论'].map((label) => el('th', { scope: 'col' }, label)),
        ),
      ),
      el('tbody', {}, rows),
    ),
  );
}

type ConditionDraft = Condition & { checks: string[]; external: string };
type PlanSaveRequest = {
  expectedConfigDigest: string;
  expectedContractDigest: string;
  reason: string;
  plan: { defaultClaim: string; claims: string[]; obligations: Condition[] };
  expectedPreviewDigest: string;
  requestId: string;
  submission: string;
};
type ConditionEditorDraft = {
  version: 1;
  taskId: string;
  configDigest: string;
  contractDigest: string;
  defaultClaim: string;
  claims: string[];
  rows: ConditionDraft[];
  reason: string;
  needsRefresh?: boolean;
  pending?: PlanSaveRequest;
};

const sameValue = (left: unknown, right: unknown): boolean => {
  const ordered = (value: any): any =>
    Array.isArray(value)
      ? value.map(ordered)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, ordered(value[key])]),
          )
        : value;
  return JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
};

/** Stable identities and durable original requests keep a changed plan reviewable.
 * A pending receipt never means that the save succeeded, and is never auto-replayed. */
export async function editConditions(
  ctx: ViewContext,
  taskId: string,
  plan: Plan,
  current: Condition[],
): Promise<boolean> {
  const dialog = openDialog(current.length ? '修改完成标准' : '定义完成标准');
  const base = '/tasks/' + encodeURIComponent(taskId) + '/api';
  const key = 'completion-standards:' + taskId;
  const controller = new AbortController();
  const alive = () => !ctx.signal.aborted && !controller.signal.aborted && dialog.dialog.open;
  const stop = () => controller.abort();
  dialog.dialog.addEventListener('close', stop, { once: true });
  ctx.signal.addEventListener(
    'abort',
    () => {
      stop();
      dialog.close();
    },
    { once: true },
  );
  if (ctx.signal.aborted) {
    dialog.close();
    return false;
  }

  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const strings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === 'string');
  const valid = (value: any): value is ConditionEditorDraft =>
    value?.version === 1 &&
    value.taskId === taskId &&
    /^[a-f0-9]{64}$/.test(value.configDigest) &&
    /^[a-f0-9]{64}$/.test(value.contractDigest) &&
    typeof value.defaultClaim === 'string' &&
    strings(value.claims) &&
    typeof value.reason === 'string' &&
    Array.isArray(value.rows) &&
    value.rows.length > 0 &&
    value.rows.every(
      (row: any) =>
        typeof row?.id === 'string' &&
        typeof row.description === 'string' &&
        strings(row.claims) &&
        strings(row.checks) &&
        typeof row.external === 'string',
    ) &&
    (!value.pending ||
      (/^[a-f0-9-]{36}$/.test(value.pending.requestId) &&
        /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9-]{36}$/.test(
          value.pending.submission,
        ) &&
        /^[a-f0-9]{64}$/.test(value.pending.expectedPreviewDigest) &&
        value.pending.expectedConfigDigest === value.configDigest &&
        value.pending.expectedContractDigest === value.contractDigest &&
        typeof value.pending.reason === 'string' &&
        Array.isArray(value.pending.plan?.obligations) &&
        strings(value.pending.plan?.claims) &&
        typeof value.pending.plan?.defaultClaim === 'string'));
  let observed = readDraft<ConditionEditorDraft>(key);
  const invalidStored = observed !== null && !valid(observed);
  const usedIds = new Set([
    ...current.map((condition) => condition.id),
    ...(valid(observed) ? observed.rows.map((row) => row.id) : []),
  ]);
  const blank = (claim: string): ConditionDraft => {
    let id: string;
    do id = 'c-' + requestId();
    while (usedIds.has(id));
    usedIds.add(id);
    return { id, description: '', claims: [claim], checks: [], external: '' };
  };
  let draft: ConditionEditorDraft = valid(observed)
    ? clone(observed)
    : {
        version: 1,
        taskId,
        configDigest: plan.configDigest,
        contractDigest: plan.contractDigest,
        defaultClaim: plan.task?.defaultClaim || 'delivery',
        claims: [...(plan.task?.claims || ['delivery'])],
        rows: current.map((condition) => ({
          ...condition,
          claims: [...condition.claims],
          checks: [...(condition.checks || [])],
          external: condition.external || '',
        })),
        reason: '明确本次交付的完成标准',
      };
  if (!draft.rows.length) draft.rows.push(blank(draft.defaultClaim));
  let latest = plan;
  let canWrite = false;
  let busy = false;
  let absent = false;
  let canSeal = false;
  let storageConflict = invalidStored;
  let queue: Promise<unknown> = Promise.resolve();
  const rowsHost = el('div', { className: 'stack' });
  const status = el('p', { className: 'form-status', role: 'status', tabindex: '-1' });
  const actions = el('div', { className: 'actions' });
  const reason = el('input', { className: 'input', value: draft.reason });
  const note = (message: string, error = false) => {
    if (!alive()) return;
    status.className = 'form-status' + (error ? ' error' : '');
    status.textContent = message;
  };
  const persist = (next: ConditionEditorDraft, requireOpen = false): Promise<void> => {
    const snapshot = clone(next);
    const action = queue.then(() =>
      coordinateDraft(
        key,
        () => {
          if (requireOpen && !alive()) throw new Error('编辑窗口已经关闭，本次没有继续提交。');
          const stored = readDraft<ConditionEditorDraft>(key);
          if (storageConflict || !sameValue(stored, observed)) {
            storageConflict = true;
            throw new Error(
              '另一页已更新这份草稿。当前输入仍在本页，请重新打开编辑器核对保存的版本。',
            );
          }
          saveDraft(key, snapshot);
          if (!sameValue(readDraft(key), snapshot))
            throw new Error('浏览器未能保留草稿，请恢复存储后再保存；当前输入仍在本页。');
          observed = snapshot;
        },
        '浏览器暂时无法协调草稿，请恢复存储后再保存；当前输入仍在本页。',
      ),
    );
    queue = action.catch(() => undefined);
    return action;
  };
  const changed = () => {
    absent = false;
    void persist(draft).catch((error) => {
      note(errorMessage(error), true);
      paintActions();
    });
  };
  const linkedScenarios = (id: string): string[] =>
    (Array.isArray(latest.task?.scenarios) ? latest.task.scenarios : [])
      .filter(
        (scenario: any) => Array.isArray(scenario.obligations) && scenario.obligations.includes(id),
      )
      .map((scenario: any) => scenario.title || scenario.id);
  const locked = () => busy || !!draft.pending || storageConflict || !canWrite;
  const basisChanged = () =>
    draft.configDigest !== latest.configDigest || draft.contractDigest !== latest.contractDigest;
  const paintRows = () => {
    reason.value = draft.reason;
    reason.disabled = locked();
    rowsHost.replaceChildren(
      ...draft.rows.map((row, index) => {
        const linked = linkedScenarios(row.id);
        const remove = button(
          '移除',
          () => {
            if (locked() || linkedScenarios(row.id).length) return;
            draft.rows.splice(index, 1);
            if (!draft.rows.length) draft.rows.push(blank(draft.defaultClaim));
            changed();
            paintRows();
          },
          'button quiet small',
        );
        remove.disabled = locked() || linked.length > 0;
        const description = el('input', {
          className: 'input',
          value: row.description,
          disabled: locked(),
          placeholder: '例如：退款后优惠券返还规则与账单一致',
          oninput: (event: Event) => {
            row.description = (event.target as HTMLInputElement).value;
            changed();
          },
        });
        const external = el('input', {
          className: 'input',
          value: row.external,
          disabled: locked(),
          placeholder: '例如：业务负责人在真实环境试用后确认',
          oninput: (event: Event) => {
            row.external = (event.target as HTMLInputElement).value;
            changed();
          },
        });
        return el(
          'div',
          { className: 'acceptance-row', 'data-condition-id': row.id },
          el(
            'div',
            { className: 'section-heading' },
            el('strong', {}, '完成标准 ' + (index + 1)),
            remove,
          ),
          linked.length
            ? el(
                'p',
                { className: 'notice' },
                '用于验收场景：' + linked.join('、') + '。要移除这条标准，请先调整这些场景的关联。',
              )
            : null,
          field('要达成的结果', description),
          latest.checks.length
            ? el(
                'div',
                { className: 'field' },
                el('span', {}, '可核对的检查'),
                el(
                  'div',
                  { className: 'acceptance-checks' },
                  latest.checks.map((check) => {
                    const box = el('input', {
                      type: 'checkbox',
                      value: check.id,
                      checked: row.checks.includes(check.id),
                      disabled: locked() || !check.inTaskScope,
                    });
                    box.addEventListener('change', () => {
                      row.checks = box.checked
                        ? [...new Set([...row.checks, check.id])]
                        : row.checks.filter((id) => id !== check.id);
                      changed();
                    });
                    return el(
                      'label',
                      { className: 'actions' },
                      box,
                      el('span', {}, check.id),
                      el('small', { className: 'muted' }, check.description),
                      check.inTaskScope
                        ? null
                        : el('small', { className: 'muted' }, '不在本次范围'),
                    );
                  }),
                ),
              )
            : null,
          field('需要谁确认（没有可核对的检查时填写）', external),
        );
      }),
    );
    add.disabled = locked();
  };
  const planBody = () => {
    if (!draft.rows.length || draft.rows.some((row) => !row.description.trim()))
      throw new Error('请为每条完成标准写明要达成的结果，或明确移除不需要的条目。');
    if (new Set(draft.rows.map((row) => row.id)).size !== draft.rows.length)
      throw new Error('完成标准编号发生重复，请重新打开编辑器核对；本次没有提交。');
    const claims = [...new Set(draft.rows.flatMap((row) => row.claims))];
    if (!claims.length || draft.rows.some((row) => !row.claims.length))
      throw new Error('已保存标准的核对范围不完整，请重新读取最新版本；本次没有提交。');
    return {
      defaultClaim: claims.includes(draft.defaultClaim) ? draft.defaultClaim : claims[0]!,
      claims,
      obligations: draft.rows.map((row): Condition => ({
        id: row.id,
        description: row.description.trim(),
        claims: [...row.claims],
        ...(row.checks.length
          ? { checks: [...row.checks] }
          : {
              external: row.external.trim() || '需要在真实环境中确认；尚未记录确认人与观察结果',
            }),
      })),
    };
  };
  const clearPending = async (original: PlanSaveRequest, saved: boolean) => {
    await queue;
    await coordinateDraft(
      key,
      () => {
        const stored = readDraft<ConditionEditorDraft>(key);
        if (!valid(stored) || !sameValue(stored, observed) || !sameValue(stored.pending, original))
          throw new Error('另一页已更新保存状态。原请求结果已确认，请重新打开编辑器读取最新草稿。');
        if (saved) {
          clearDraft(key);
          if (readDraft(key) !== null)
            throw new Error('保存结果已确认，但本机草稿尚未清理，请重新核对。');
          observed = null;
        } else {
          const next = clone(stored);
          delete next.pending;
          next.needsRefresh = true;
          saveDraft(key, next);
          if (!sameValue(readDraft(key), next))
            throw new Error('本机仍未能更新草稿，请保留本页后重新核对。');
          observed = next;
          draft = clone(next);
        }
      },
      '本机草稿暂时无法核对，请保留本页后重试。',
    );
  };
  const acceptInspection = async (result: any, original: PlanSaveRequest) => {
    if (!alive()) return;
    if (
      result?.executed !== false ||
      !['absent', 'pending', 'saved', 'rejected'].includes(result?.state)
    )
      throw new Error('保存结果暂时无法可靠读取，原请求仍然保留。');
    if (result.state === 'absent') {
      if (result.record !== null) throw new Error('保存结果身份不完整，原请求仍然保留。');
      absent = true;
      note('本次核对尚未看到原请求记录。可以显式恢复同一次保存；不会创建另一份请求。');
      return;
    }
    const record = result.record;
    if (
      record?.version !== 1 ||
      record.taskId !== taskId ||
      record.state !== result.state ||
      record.executed !== false ||
      !sameValue(record.input, original)
    )
      throw new Error('保存回执不属于这次原请求，输入已保留，请稍后重新核对。');
    absent = false;
    canSeal = result.state === 'pending' && result.canSeal === true;
    if (result.state === 'pending') {
      note(
        canSeal
          ? '本次核对显示原请求尚未改变完成标准。可以结束原请求并保留输入，之后重新核对版本、继续编辑；结束时会再次确认，防止迟到提交。'
          : '原请求已经保留，提交结果仍待确认。请稍后核对；现在不会重新提交。',
      );
    } else if (result.state === 'saved') {
      if (typeof record.revision !== 'string' || record.revision !== original.submission)
        throw new Error('保存回执缺少版本信息，原请求仍然保留。');
      await clearPending(original, true);
      if (!alive()) return;
      notify('完成标准已保存。', 'success');
      dialog.close();
      ctx.refresh();
    } else {
      await clearPending(original, false);
      note('已确认这次请求未保存。输入已保留，请读取最新版本后继续修改。', true);
    }
  };
  const inspect = async () => {
    const original = draft.pending;
    if (!original || busy) return;
    busy = true;
    absent = false;
    paintRows();
    paintActions();
    canSeal = false;
    note('正在核对原请求…');
    try {
      const result = await api(base + '/plan/saves/' + encodeURIComponent(original.requestId), {
        signal: controller.signal,
      });
      await acceptInspection(result, original);
    } catch (error) {
      note(errorMessage(error), true);
    } finally {
      busy = false;
      if (alive()) {
        paintRows();
        paintActions();
      }
    }
  };
  const send = async (original: PlanSaveRequest) => {
    if (!alive()) return;
    const result = await api(base + '/plan/saves', {
      method: 'POST',
      body: JSON.stringify(original),
      signal: controller.signal,
    });
    await acceptInspection(result, original);
  };
  const recover = async () => {
    const original = draft.pending;
    if (!original || busy || !absent || !canWrite || storageConflict) return;
    busy = true;
    absent = false;
    paintRows();
    paintActions();
    note('正在恢复同一次保存…');
    try {
      await persist(draft, true);
      if (!alive()) return;
      await send(original);
    } catch (error) {
      note(errorMessage(error) + ' 原请求与输入仍然保留，请先核对结果。', true);
    } finally {
      busy = false;
      if (alive()) {
        paintRows();
        paintActions();
      }
    }
  };
  const seal = async () => {
    const original = draft.pending;
    if (!original || busy || !canSeal || !canWrite || storageConflict) return;
    busy = true;
    canSeal = false;
    paintRows();
    paintActions();
    note('正在结束这次尚未提交的保存，当前输入会保留…');
    try {
      await persist(draft, true);
      if (!alive()) return;
      const result = await api(base + '/plan/saves/seal', {
        method: 'POST',
        body: JSON.stringify(original),
        signal: controller.signal,
      });
      await acceptInspection(result, original);
    } catch (error) {
      note(errorMessage(error) + ' 原请求仍保留，请重新核对。', true);
    } finally {
      busy = false;
      if (alive()) {
        paintRows();
        paintActions();
      }
    }
  };
  const rebase = async () => {
    if (busy || draft.pending || !canWrite || storageConflict) return;
    busy = true;
    paintRows();
    paintActions();
    note('正在读取最新版本，当前输入会保留…');
    try {
      const fresh = await api<Plan>(base + '/plan', { signal: controller.signal });
      if (!alive()) return;
      canWrite = fresh.allowTaskWrites === true;
      if (!canWrite) throw new Error('当前入口只允许查看，输入仍保留在本机。');
      latest = fresh;
      const next = {
        ...draft,
        configDigest: fresh.configDigest,
        contractDigest: fresh.contractDigest,
        defaultClaim: fresh.task?.defaultClaim || draft.defaultClaim,
        claims: [...new Set([...(fresh.task?.claims || []), ...draft.claims])],
        needsRefresh: false,
      };
      await persist(next, true);
      draft = next;
      note('已读取最新版本，当前输入和原标准编号均已保留。请检查场景关联后保存。');
    } catch (error) {
      note(errorMessage(error), true);
    } finally {
      busy = false;
      if (alive()) {
        paintRows();
        paintActions();
      }
    }
  };
  const save = button(
    '保存完成标准',
    async () => {
      if (locked() || draft.needsRefresh || basisChanged()) return;
      busy = true;
      paintRows();
      paintActions();
      note('正在核对这份计划…');
      try {
        const input = {
          expectedConfigDigest: draft.configDigest,
          expectedContractDigest: draft.contractDigest,
          reason: draft.reason.trim() || '明确本次交付的完成标准',
          plan: planBody(),
        };
        await persist(draft, true);
        if (!alive()) return;
        const preview = await api(base + '/plan/preview', {
          method: 'POST',
          body: JSON.stringify(input),
          signal: controller.signal,
        });
        if (!alive()) return;
        if (!/^[a-f0-9]{64}$/.test(preview?.digest))
          throw new Error('计划预览暂时无法核对，输入仍然保留。');
        const identity = requestId();
        const original: PlanSaveRequest = {
          ...input,
          expectedPreviewDigest: preview.digest,
          requestId: identity,
          submission: new Date().toISOString().replace(/[:.]/g, '-') + '-' + identity,
        };
        const next = { ...draft, pending: original };
        await persist(next, true);
        draft = next;
        if (!alive()) return;
        note('正在保存；本机已保留这次原请求。');
        await send(original);
      } catch (error) {
        note(
          errorMessage(error) + (draft.pending ? ' 原请求已保留，请先核对保存结果。' : ''),
          true,
        );
      } finally {
        busy = false;
        if (alive()) {
          paintRows();
          paintActions();
        }
      }
    },
    'button primary',
  );
  save.dataset.action = 'save-acceptance';
  const check = button('核对这次保存', inspect, 'button primary');
  const resume = button('恢复这次保存', recover, 'button primary');
  const endUncommitted = button('结束未提交保存，继续编辑', seal, 'button secondary');
  const refresh = button('读取最新版本并保留输入', rebase, 'button secondary');
  const add = button(
    '再加一条',
    () => {
      if (locked()) return;
      draft.rows.push(blank(draft.defaultClaim));
      changed();
      paintRows();
    },
    'button secondary',
  );
  function paintActions() {
    if (!alive()) return;
    save.disabled = locked() || !!draft.needsRefresh || basisChanged();
    check.disabled = busy;
    resume.disabled = busy || !canWrite || storageConflict;
    endUncommitted.disabled = busy || !canWrite || storageConflict;
    refresh.disabled = busy || !canWrite || storageConflict;
    actions.replaceChildren(
      button('稍后继续', dialog.close, 'button secondary'),
      ...(draft.pending
        ? [
            check,
            ...(absent && canWrite ? [resume] : []),
            ...(canSeal && canWrite ? [endUncommitted] : []),
          ]
        : [refresh, save]),
    );
  }
  reason.addEventListener('input', () => {
    draft.reason = reason.value;
    changed();
  });
  dialog.body.append(
    el(
      'p',
      { className: 'muted' },
      '完成标准说明这次交付要达到什么。保存只记录标准，不会运行检查，也不会自动判定通过。',
    ),
    rowsHost,
    add,
    field('这次修改的原因', reason),
  );
  dialog.footer.style.display = 'block';
  dialog.footer.append(status, actions);
  paintRows();
  paintActions();
  note(
    invalidStored
      ? '保存的草稿格式无法读取，请保留本机数据后重新打开；本次不会覆盖它。'
      : draft.pending
        ? '有一次保存仍待核对。原输入已经恢复，请先核对，不要重新创建请求。'
        : observed
          ? '已恢复本机草稿，尚未提交。'
          : '输入会保留为本机草稿。',
  );
  void api<Plan>(base + '/plan', { signal: controller.signal })
    .then((fresh) => {
      if (!alive()) return;
      latest = fresh;
      canWrite = fresh.allowTaskWrites === true;
      if (!canWrite) note('当前入口只允许查看；原输入仍保留，可以核对已发送的请求。');
      else if (
        !draft.pending &&
        (draft.configDigest !== fresh.configDigest || draft.contractDigest !== fresh.contractDigest)
      )
        note('完成标准或工程配置已有变化。请读取最新版本，当前输入会保留。', true);
      paintRows();
      paintActions();
    })
    .catch((error) => {
      note(errorMessage(error), true);
      paintActions();
    });
  return false;
}

/** Product surface for the saved acceptance contract. Reads the same plan and
 * results records the CLI uses; it never executes checks or grants acceptance. */
