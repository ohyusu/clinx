import {
  api,
  badge,
  button,
  clearDraft,
  coordinateDraft,
  el,
  field,
  formatDate,
  link,
  openDialog,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';

import { renderMarkdown } from './reader.js';
import { openResourceReview } from './resource-learning.js';

const base = '/api/product/materials';
export type MaterialUse = 'reference' | 'requirement' | 'method';
export const materialUses: Record<MaterialUse, string> = {
  reference: '参考资料',
  requirement: '需求原文',
  method: '工作方法',
};
function materialUse(value: unknown): MaterialUse {
  return value === 'requirement' || value === 'method' ? value : 'reference';
}
export function retainMaterialDraft(key: string, value: unknown): void {
  saveDraft(key, value);
  if (JSON.stringify(readDraft(key)) !== JSON.stringify(value))
    throw new Error('浏览器无法保留本次操作编号，尚未发送。请启用本地存储后再试。');
}

export interface SavedMaterial {
  id: string;
  sourceKey: string;
  title: string;
  content?: string;
  contentDigest: string;
  createdAt: string;
  active?: boolean;
  origin: {
    kind: 'github-issue' | 'resource';
    url: string;
    updatedAt?: string;
    revision?: number;
    resourceId?: string;
    state?: string;
    connectionId?: string | null;
    resourceType?: 'knowledge' | 'skill' | 'service' | 'workspace-definition';
    defaultUse?: MaterialUse;
    description?: string;
    owner?: string;
    tags?: string[];
    reviewDueAt?: string | null;
    resourceStatus?: 'active' | 'archived';
  };
  definition?: { sources: { id: string }[] } | null;
}
export interface MaterialDecisionReceipt {
  version: 1;
  input: {
    id: string;
    taskId: string;
    snapshotId: string;
    decision: 'adopt' | 'reject' | 'remove';
    useAs: MaterialUse;
    reason: string;
    expectedPreviewDigest?: string;
  };
  state: 'adopted' | 'rejected' | 'removed';
  snapshotDigest: string;
  materialPath: string;
  createdAt: string;
  revision: string | null;
  recovered: boolean;
  executed: false;
}
type Pending = { id: string; path: string; body: Record<string, unknown> };
function decisionReceipt(value: any, pending: Pending): MaterialDecisionReceipt {
  const snapshot = /^\/api\/product\/materials\/([a-f0-9-]{36})\/decisions$/.exec(
    pending.path,
  )?.[1];
  const expected = { ...pending.body, snapshotId: snapshot };
  const fields = (input: Record<string, unknown>) =>
    JSON.stringify(
      Object.keys(input)
        .sort()
        .map((key) => [key, input[key]]),
    );
  if (
    !snapshot ||
    pending.body.id !== pending.id ||
    !value?.input ||
    fields(value.input) !== fields(expected) ||
    value.version !== 1 ||
    value.state !==
      (pending.body.decision === 'adopt'
        ? 'adopted'
        : pending.body.decision === 'remove'
          ? 'removed'
          : 'rejected') ||
    !/^[a-f0-9]{64}$/.test(value.snapshotDigest) ||
    typeof value.materialPath !== 'string' ||
    value.executed !== false
  )
    throw new Error('资料回执与原提交不一致，已保留原记录，请继续核对。');
  return value as MaterialDecisionReceipt;
}
async function clearMaterialDecision(key: string, pending: Pending): Promise<void> {
  await coordinateDraft(
    key,
    () => {
      const current = readDraft<Pending>(key);
      if (current && JSON.stringify(current) !== JSON.stringify(pending))
        throw new Error('另一页面更新了待核对资料，请重新打开后继续；原记录仍保留。');
      clearDraft(key);
      if (readDraft(key) !== null)
        throw new Error('资料已保存，但本机待核对记录尚未清理，请继续核对原操作。');
    },
    '浏览器无法协调资料记录，已保留原操作，请重新核对。',
  );
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作未完成，请核对保存状态。';
}
function paragraph(text: string) {
  return el('p', { className: 'muted' }, text);
}
export function supportedGithubIssue(value: string): boolean {
  return /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}\/)[A-Za-z0-9._-]{1,100}\/issues\/[1-9][0-9]{0,14}\/?(?:#[A-Za-z0-9_-]+)?$/.test(
    value,
  );
}
export function materialContent(record: SavedMaterial, heading = '保存的原文'): HTMLElement {
  const text = renderMarkdown(record.content ?? '内容尚未加载。');
  return el(
    'section',
    { className: 'panel reader resource-reading' },
    el('h3', null, heading),
    el('strong', null, record.title),
    paragraph(
      '读取于 ' +
        formatDate(record.createdAt) +
        (record.origin.revision ? ' · 资源第 ' + record.origin.revision + ' 版' : '') +
        (record.origin.updatedAt ? ' · 来源更新于 ' + formatDate(record.origin.updatedAt) : ''),
    ),
    record.origin.description ? paragraph(record.origin.description) : null,
    record.origin.url ? link('打开原始来源', record.origin.url) : null,
    text,
  );
}
export async function adoptedMaterials(
  ctx: ViewContext,
  context: any[],
  options: {
    taskId?: string;
    canEdit?: boolean;
    onSaved?: (receipt?: MaterialDecisionReceipt) => void | Promise<void>;
  } = {},
): Promise<HTMLElement[]> {
  const included = context.filter((item) => typeof item === 'string' || item?.use !== 'exclude');
  if (!included.length)
    return [
      el(
        'p',
        { className: 'muted' },
        '当前没有额外采用的资料。需要的资料应由你明确选择并确认带入。',
      ),
    ];
  return Promise.all(
    included.map(async (item) => {
      const path = typeof item === 'object' && item ? item.path : null;
      const managed =
        !item?.source &&
        typeof path === 'string' &&
        path.startsWith('.clinx/product-materials/content/');
      if (!managed)
        return el(
          'p',
          { className: 'work-summary' },
          typeof item === 'string'
            ? item
            : item.why || item.description || item.path || item.url || '已关联资料',
        );
      const selected =
        /^\.clinx\/product-materials\/content\/([a-f0-9]{64})\/([a-f0-9-]{36})\.md$/.exec(path);
      if (!selected) throw new Error('一份已采用资料的来源记录无法确认，请重新核对资料。');
      const snapshot = await api<SavedMaterial>(
        '/api/product/materials/' + encodeURIComponent(selected[2]!),
        { signal: ctx.signal },
      );
      if (
        snapshot.id !== selected[2] ||
        snapshot.sourceKey !== selected[1] ||
        !/^[a-f0-9]{64}$/.test(snapshot.contentDigest) ||
        typeof snapshot.content !== 'string'
      )
        throw new Error('资料记录与这项工作采用的固定版本不一致，请重新核对。');
      const source =
        snapshot.origin.kind === 'github-issue'
          ? 'GitHub 需求资料'
          : snapshot.origin.connectionId
            ? '团队资料'
            : '本机资料';
      const version = snapshot.origin.revision
        ? '第 ' + snapshot.origin.revision + ' 版'
        : '来源更新于 ' + formatDate(snapshot.origin.updatedAt || snapshot.createdAt);
      const view = button(
        '查看资料原文',
        () => {
          const dialog = openDialog('资料原文 · ' + snapshot.title);
          const close = () => dialog.close();
          ctx.signal.addEventListener('abort', close, { once: true });
          dialog.dialog.addEventListener(
            'close',
            () => ctx.signal.removeEventListener('abort', close),
            { once: true },
          );
          dialog.body.append(materialContent(snapshot, '这项工作采用的固定版本'));
          dialog.footer.append(button('关闭', close));
        },
        'button secondary small',
      );
      const useAs = materialUse(item.role);
      const stop =
        options.taskId && options.canEdit
          ? button(
              '停止用于这项工作',
              () => {
                const dialog = openDialog('停止使用 · ' + snapshot.title);
                const close = () => dialog.close();
                ctx.signal.addEventListener('abort', close, { once: true });
                dialog.dialog.addEventListener(
                  'close',
                  () => ctx.signal.removeEventListener('abort', close),
                  { once: true },
                );
                dialog.body.append(
                  materialContent(snapshot, '准备停止采用的固定版本'),
                  renderMaterialDecision(ctx, {
                    taskId: options.taskId!,
                    snapshot,
                    operation: 'remove',
                    useAs,
                    onSaved: async (receipt) => {
                      if (
                        receipt?.state === 'removed' &&
                        receipt.input.taskId === options.taskId &&
                        receipt.input.snapshotId === snapshot.id &&
                        receipt.input.decision === 'remove' &&
                        receipt.input.useAs === useAs &&
                        receipt.snapshotDigest === snapshot.contentDigest &&
                        receipt.materialPath === path
                      ) {
                        close();
                        card.removeAttribute('data-adopted-material');
                        card.setAttribute('data-stopped-material', snapshot.id);
                        card.replaceChildren(
                          el('strong', {}, snapshot.title),
                          paragraph('已停止用于这项工作。保存的原文和决策历史仍可查看。'),
                          view,
                        );
                        if (options.onSaved) await options.onSaved(receipt);
                        else ctx.refresh();
                      } else if (receipt && options.onSaved) {
                        await options.onSaved(receipt);
                      }
                    },
                  }),
                );
              },
              'button quiet small',
            )
          : null;
      const card = el(
        'article',
        { className: 'stack resource-adopted', 'data-adopted-material': snapshot.id },
        el('strong', {}, snapshot.title),
        el(
          'div',
          { className: 'actions' },
          badge(source, 'blue'),
          badge(version),
          badge(materialUses[useAs]),
        ),
        el('small', { className: 'muted' }, '保存于 ' + formatDate(snapshot.createdAt)),
        el(
          'div',
          { className: 'actions' },
          view,
          snapshot.origin.kind === 'resource' && options.taskId
            ? button(
                '复盘资源使用',
                () =>
                  openResourceReview(
                    ctx,
                    {
                      taskId: options.taskId!,
                      snapshotId: snapshot.id,
                      contentDigest: snapshot.contentDigest,
                      title: snapshot.title,
                    },
                    options.canEdit === true,
                  ),
                'button secondary small',
              )
            : null,
          stop,
        ),
      );
      return card;
    }),
  );
}

export function materialPendingPanel(
  ctx: ViewContext,
  taskId: string,
  onSaved: (receipt?: MaterialDecisionReceipt) => void | Promise<void>,
): HTMLElement {
  const panel = el('div', { className: 'stack' });
  const key = 'material-decision:' + taskId;
  const pending = readDraft<Pending>(key);
  if (!pending) return panel;
  if (pending.body.taskId !== taskId) {
    panel.append(paragraph('保留的资料决策不属于这项需求，请保留记录并重新核对。'));
    return panel;
  }
  let canWrite = false;
  const status = el('p', { role: 'status' }, '上一次资料决策尚未在此浏览器确认。先核对保存结果。');
  const inspect = button('核对上次决策', async () => {
    inspect.disabled = true;
    try {
      const result = await api<{ state: string; receipt: unknown }>(
        base + '/decisions/' + pending.id,
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted) return;
      if (result.state === 'saved') {
        const receipt = decisionReceipt(result.receipt, pending);
        await clearMaterialDecision(key, pending);
        panel.replaceChildren(paragraph('上次资料决策已保存。'));
        await onSaved(receipt);
      } else {
        status.textContent =
          result.state === 'absent'
            ? '尚未找到完成记录。可以用原操作 ID 再次提交，或继续保留待核对状态。'
            : '存在未确认的保存记录。恢复只核对原决策与当前工作，不会覆盖后续修改。';
        retry.hidden = false;
        restart.hidden = false;
      }
    } catch (error) {
      if (!ctx.signal.aborted) status.textContent = errorText(error);
    } finally {
      if (!ctx.signal.aborted) inspect.disabled = false;
    }
  });
  const retry = button('恢复原决策', async () => {
    if (!canWrite) {
      status.textContent = '当前入口只读，可以核对已有回执；恢复提交需要可修改工作的入口。';
      return;
    }
    retry.disabled = true;
    try {
      const result = await api(pending.path, {
        method: 'POST',
        body: JSON.stringify(pending.body),
        signal: ctx.signal,
      });
      if (ctx.signal.aborted) return;
      const receipt = decisionReceipt(result, pending);
      await clearMaterialDecision(key, pending);
      panel.replaceChildren(paragraph('原决策已确认保存。'));
      await onSaved(receipt);
    } catch (error) {
      if (!ctx.signal.aborted) status.textContent = errorText(error);
    } finally {
      if (!ctx.signal.aborted) retry.disabled = !canWrite;
    }
  });
  const restart = button('保留原记录，重新预览', async () => {
    if (!canWrite) return;
    try {
      await clearMaterialDecision(key, pending);
      panel.replaceChildren(
        paragraph('保存的资料版本仍保留。已结束本页对原请求的等待；新的决策会重新核对当前工作。'),
      );
      await onSaved();
    } catch (error) {
      if (!ctx.signal.aborted) status.textContent = errorText(error);
    }
  });
  restart.hidden = true;
  retry.hidden = true;
  restart.disabled = true;
  retry.disabled = true;
  void api<{ canAdopt: boolean }>(base + '/capabilities', { signal: ctx.signal })
    .then((capabilities) => {
      if (ctx.signal.aborted) return;
      canWrite = capabilities.canAdopt === true;
      retry.disabled = !canWrite;
      restart.disabled = !canWrite;
      if (!canWrite)
        status.textContent = '当前入口只读。可以核对原决策是否保存；恢复提交需要可修改工作的入口。';
    })
    .catch((error) => {
      if (!ctx.signal.aborted) status.textContent = errorText(error);
    });
  panel.append(
    el(
      'section',
      { className: 'panel status' },
      status,
      el('div', { className: 'actions' }, inspect, retry, restart),
    ),
  );
  return panel;
}
export function renderMaterialDecision(
  ctx: ViewContext,
  options: {
    taskId: string;
    snapshot: SavedMaterial;
    adoptLabel?: string;
    startOnAdopt?: boolean;
    operation?: 'adopt' | 'remove';
    useAs?: MaterialUse;
    onSaved?: (receipt?: MaterialDecisionReceipt) => void | Promise<void>;
  },
): HTMLElement {
  const { taskId, snapshot } = options;
  const removing = options.operation === 'remove';
  const host = el('section', { className: 'panel stack resource-decision' });
  const usage = el(
    'select',
    { className: 'input' },
    ...Object.entries(materialUses).map(([value, label]) =>
      el(
        'option',
        {
          value,
          selected:
            materialUse(
              options.useAs ??
                snapshot.origin.defaultUse ??
                (snapshot.origin.kind === 'github-issue' ? 'requirement' : 'reference'),
            ) === value,
        },
        label,
      ),
    ),
  );
  const usageHint = el('p', { className: 'muted' });
  const describeUsage = () => {
    usageHint.textContent = removing
      ? '只停止这项工作采用所列版本。保存的原文、决策历史和其他工作均会保留。'
      : usage.value === 'requirement'
        ? '作为需求整理的原始材料。目标和验收约定仍需明确核对，不会因采用正文而自动通过。'
        : usage.value === 'method'
          ? '将选定的方法正文带入本次工作。不会安装 Skill，也不会自动调用工具或开始执行。'
          : '作为理解和核对本次工作的参考依据，不会替换目标或验收约定。';
  };
  const key = 'material-decision:' + taskId;
  const reason = el('textarea', {
    className: 'input',
    rows: 2,
    value: removing ? '停止在这项工作中使用这一固定版本。' : '采纳这一固定版本作为工作资料。',
  });
  const notice = el('p', { className: 'muted', role: 'status' });
  const previewArea = el('div', { className: 'stack' });
  let preview: {
    previewDigest: string;
    replaced: unknown[];
    nextCount: number;
    alreadyActive: boolean;
    warnings?: string[];
    currentResource?: { revision: number; status: string } | null;
  } | null = null;
  let pending = readDraft<Pending>(key);
  let busy = false;
  const controls = () => {
    readPreview.disabled = busy || Boolean(pending);
    adopt.disabled = busy || Boolean(pending) || !preview || (removing && !preview.alreadyActive);
    reject.disabled = busy || Boolean(pending);
    reason.disabled = busy || Boolean(pending);
    usage.disabled = removing || busy || Boolean(pending);
  };
  const saved = async (receipt?: MaterialDecisionReceipt) => {
    preview = null;
    previewArea.replaceChildren();
    controls();
    await options.onSaved?.(receipt);
  };
  const readPreview = button(removing ? '预览停止使用' : '预览带入工作', async () => {
    busy = true;
    controls();
    notice.textContent = '正在核对当前工作与资料版本…';
    try {
      const result = await api<typeof preview>(base + '/' + snapshot.id + '/preview', {
        method: 'POST',
        body: JSON.stringify({
          taskId,
          useAs: usage.value,
          ...(removing ? { decision: 'remove' } : {}),
        }),
        signal: ctx.signal,
      });
      if (ctx.signal.aborted) return;
      preview = result;
      previewArea.replaceChildren(
        paragraph(
          removing
            ? result!.alreadyActive
              ? '将停止采用这一固定版本，后续工作资料中不再包含它。'
              : '这一固定版本已不在当前采用的资料中，请重新读取当前工作。'
            : result!.alreadyActive
              ? '这一版本已在当前工作资料中，将按所选用途核对。'
              : '将带入这一固定版本' +
                (result!.replaced.length
                  ? '，替换同一来源的 ' + result!.replaced.length + ' 个旧版本引用。'
                  : '。'),
        ),
        paragraph(
          '工作资料将共 ' + result!.nextCount + ' 项。工作目标、验收项和其他来源资料会保留。',
        ),
      );
      if (
        !removing &&
        result?.currentResource?.revision &&
        snapshot.origin.revision &&
        result.currentResource.revision > snapshot.origin.revision
      )
        previewArea.append(
          paragraph(
            '资源已有第 ' +
              result.currentResource.revision +
              ' 版。本次仍使用上面展示的第 ' +
              snapshot.origin.revision +
              ' 版；不会自动替换正文。',
          ),
        );
      if (
        !removing &&
        snapshot.origin.reviewDueAt &&
        Date.parse(snapshot.origin.reviewDueAt) <= Date.now()
      )
        previewArea.append(paragraph('这份资料已到建议复核日期，请先确认仍适用于本次工作。'));
      notice.textContent = removing
        ? '请核对要停止使用的版本。确认后保留历史，后续执行不再带入这一项。'
        : options.startOnAdopt
          ? '请确认原文、用途和预览。确认带入后将核对资料，再开始处理这项需求。'
          : '请确认原文、用途和预览后采纳。来源内容不会作为系统指令，也不会启动执行。';
    } catch (error) {
      if (!ctx.signal.aborted) {
        preview = null;
        notice.textContent = errorText(error);
      }
    } finally {
      if (!ctx.signal.aborted) {
        busy = false;
        controls();
      }
    }
  });
  const decide = async (decision: 'adopt' | 'reject' | 'remove') => {
    if (busy || pending) return;
    if (!reason.value.trim()) {
      notice.textContent = '请填写这次资料决策的说明。';
      return;
    }
    if (decision !== 'reject' && !preview) return;
    const submission: Pending = {
      id: requestId(),
      path: base + '/' + snapshot.id + '/decisions',
      body: {
        id: '',
        taskId,
        decision,
        reason: reason.value.trim(),
        useAs: usage.value,
        ...(decision !== 'reject' ? { expectedPreviewDigest: preview!.previewDigest } : {}),
      },
    };
    submission.body.id = submission.id;
    pending = submission;
    busy = true;
    controls();
    try {
      await coordinateDraft(
        key,
        () => {
          if (readDraft(key) !== null)
            throw new Error('已有待核对的资料决策，已保留原记录。请先核对上次决策。');
          retainMaterialDraft(key, submission);
        },
        '浏览器无法协调资料决策，尚未发送。请启用本地存储后再试。',
      );
      if (ctx.signal.aborted) return;
    } catch (error) {
      if (ctx.signal.aborted) return;
      pending = readDraft<Pending>(key);
      notice.textContent = errorText(error);
      busy = false;
      if (pending)
        host.append(
          materialPendingPanel(ctx, taskId, async (receipt) => {
            pending = readDraft<Pending>(key);
            controls();
            await saved(receipt);
          }),
        );
      controls();
      return;
    }
    notice.textContent = '正在保存资料决策…';
    try {
      const result = await api(submission.path, {
        method: 'POST',
        body: JSON.stringify(submission.body),
        signal: ctx.signal,
      });
      if (ctx.signal.aborted) return;
      const receipt = decisionReceipt(result, submission);
      await clearMaterialDecision(key, submission);
      pending = readDraft<Pending>(key);
      preview = null;
      notice.textContent =
        decision === 'adopt'
          ? '已带入这项需求的资料，保存的是当前选定版本和用途。'
          : decision === 'remove'
            ? '已停止用于这项工作。原文和决策历史仍然保留。'
            : '已记录暂不采纳；当前工作资料保持原状。';
      await saved(receipt);
    } catch (error) {
      if (ctx.signal.aborted) return;
      const status = Number((error as { status?: number })?.status);
      notice.textContent = errorText(error);
      if ((status === 403 || status === 400) && pending) {
        try {
          await clearMaterialDecision(key, submission);
          pending = readDraft<Pending>(key);
        } catch (clearError) {
          notice.textContent = errorText(clearError);
        }
      }
      if (pending)
        host.append(
          materialPendingPanel(ctx, taskId, async (receipt) => {
            pending = readDraft<Pending>(key);
            controls();
            await saved(receipt);
          }),
        );
    } finally {
      if (!ctx.signal.aborted) {
        busy = false;
        controls();
      }
    }
  };
  const adopt = button(
    removing ? '确认停止使用' : options.adoptLabel || '确认带入工作',
    () => decide(removing ? 'remove' : 'adopt'),
    'button primary',
  );
  const reject = button('暂不采纳这一版', () => decide('reject'));
  reject.hidden = removing;
  usage.addEventListener('change', () => {
    preview = null;
    previewArea.replaceChildren();
    notice.textContent = '用途已改变，请重新预览后确认。';
    describeUsage();
    controls();
  });
  describeUsage();
  host.append(
    el('h3', null, removing ? '停止用于这项工作' : '用于这项工作'),
    field('本次用途', usage),
    usageHint,
    field('决策说明', reason),
    previewArea,
    notice,
    el('div', { className: 'actions' }, readPreview, adopt, reject),
  );
  if (pending)
    host.prepend(
      materialPendingPanel(ctx, taskId, async (receipt) => {
        pending = readDraft<Pending>(key);
        controls();
        await saved(receipt);
      }),
    );
  controls();
  return host;
}
export function renderBusinessSourcePanel(
  ctx: ViewContext,
  options: {
    taskId: string;
    url?: string;
    label?: string;
    onSaved?: (receipt?: MaterialDecisionReceipt) => void | Promise<void>;
  },
): HTMLElement {
  const { taskId } = options;
  const panel = el('section', { className: 'panel stack' });
  if (ctx.mode !== 'local') return panel;
  const draftKey = 'business-source-url:' + taskId;
  const readKey = 'business-source-read:' + taskId;
  const savedInput = readDraft<{ url: string }>(draftKey);
  const url = el('input', {
    className: 'input',
    type: 'url',
    value: savedInput?.url || options.url || '',
    placeholder: 'https://github.com/owner/repository/issues/123',
  });
  const status = el('p', { className: 'muted', role: 'status', 'aria-live': 'polite' });
  const history = el('div', { className: 'stack' });
  const details = el('div', { className: 'stack' });
  const pendingHost = el('div', { className: 'stack' });
  let saved: SavedMaterial[] = [];
  let next: string | null = null;
  let canWrite = false;
  let busy = false;
  let detailGeneration = 0;
  let historyGeneration = 0;
  let readController: AbortController | null = null;
  let readGeneration = 0;
  const controls = () => {
    read.disabled = busy || !canWrite || !supportedGithubIssue(url.value.trim());
    cancel.hidden = !busy;
    url.disabled = busy;
  };
  url.addEventListener('input', () => {
    saveDraft(draftKey, { url: url.value });
    controls();
  });
  const show = async (id: string) => {
    const generation = ++detailGeneration;
    status.textContent = '正在读取保存的版本…';
    try {
      const record = await api<SavedMaterial>(base + '/' + id, { signal: ctx.signal });
      if (ctx.signal.aborted || generation !== detailGeneration) return;
      details.replaceChildren(materialContent(record));
      const previous = saved.find(
        (item) => item.sourceKey === record.sourceKey && item.id !== record.id,
      );
      if (previous) {
        const compare = button('与另一保存版本比较', async () => {
          compare.disabled = true;
          try {
            const old = await api<SavedMaterial>(base + '/' + previous.id, { signal: ctx.signal });
            if (ctx.signal.aborted || generation !== detailGeneration) return;
            details.prepend(
              el(
                'section',
                { className: 'panel status' },
                paragraph(
                  old.contentDigest === record.contentDigest
                    ? '这两次读取的来源内容与版本信息相同。'
                    : '来源内容或版本信息有变化。请逐段比较原文后决定是否带入工作。',
                ),
                materialContent(old, '另一保存版本 · ' + formatDate(old.createdAt)),
              ),
            );
          } catch (error) {
            if (!ctx.signal.aborted && generation === detailGeneration)
              status.textContent = errorText(error);
          } finally {
            if (!ctx.signal.aborted) compare.disabled = false;
          }
        });
        details.append(compare);
      }
      if (record.origin.kind === 'resource')
        details.append(
          button(
            '查看资源复盘记录',
            () =>
              openResourceReview(
                ctx,
                {
                  taskId,
                  snapshotId: record.id,
                  contentDigest: record.contentDigest,
                  title: record.title,
                },
                canWrite && record.active === true,
              ),
            'button secondary',
          ),
        );
      if (canWrite)
        details.append(renderMaterialDecision(ctx, { taskId, snapshot: record, onSaved }));
      else
        details.append(paragraph('当前入口只读。可以阅读已有版本；采纳需要可修改本地工作的入口。'));
      status.textContent = '正在查看保存于 ' + formatDate(record.createdAt) + ' 的固定版本。';
    } catch (error) {
      if (!ctx.signal.aborted && generation === detailGeneration)
        status.textContent = errorText(error);
    }
  };
  const drawHistory = (
    decisions: {
      state: string;
      input: { snapshotId: string; reason: string };
      createdAt: string;
    }[] = [],
  ) => {
    history.replaceChildren();
    if (!saved.length) history.append(paragraph('尚无保存的资料版本。首次读取需要点击上方按钮。'));
    for (const record of saved) {
      history.append(
        el(
          'div',
          { className: 'actions' },
          button(record.title + ' · ' + formatDate(record.createdAt), () => show(record.id)),
          record.active ? badge('工作正在使用', 'green') : badge('已保存'),
          record.origin.kind === 'resource'
            ? badge(record.origin.connectionId ? '团队资源' : '本机资源', 'blue')
            : null,
        ),
      );
    }
    for (const decision of decisions.slice(0, 8)) {
      history.append(
        paragraph(
          (decision.state === 'adopted'
            ? '已采纳'
            : decision.state === 'removed'
              ? '已停止使用'
              : '暂不采纳') +
            ' · ' +
            formatDate(decision.createdAt) +
            ' · ' +
            decision.input.reason,
        ),
      );
    }
    more.hidden = !next;
  };
  const load = async (append: boolean) => {
    const generation = ++historyGeneration;
    more.disabled = true;
    try {
      const result = await api<{
        snapshots: SavedMaterial[];
        decisions: any[];
        next: string | null;
        capabilities: { canRead: boolean; canAdopt: boolean };
        decisionsTruncated: boolean;
        collections?: {
          items: {
            id: string;
            createdAt: string;
            collectionName: string;
            memberCount: number;
            state: string;
            observed?: string;
          }[];
          truncated: boolean;
          issueCount: number;
        };
      }>(base + '?task=' + encodeURIComponent(taskId) + (append && next ? '&before=' + next : ''), {
        signal: ctx.signal,
      });
      if (ctx.signal.aborted || generation !== historyGeneration) return;
      saved = append
        ? [...saved, ...result.snapshots.filter((r) => !saved.some((p) => p.id === r.id))]
        : result.snapshots;
      next = result.next;
      canWrite = result.capabilities.canAdopt;
      drawHistory(result.decisions);
      if (result.collections?.items.length) {
        history.append(el('h4', {}, '能力组合采用记录'));
        for (const operation of result.collections.items.slice(0, 8))
          history.append(
            el(
              'div',
              { className: 'stack' },
              paragraph(
                operation.collectionName +
                  ' · ' +
                  operation.memberCount +
                  ' 项 · ' +
                  formatDate(operation.createdAt) +
                  ' · ' +
                  (operation.state === 'saved' ? '历史采用回执' : '尚未确认'),
              ),
              ...(operation.state === 'unconfirmed'
                ? [paragraph('原操作 ' + operation.id + '。请在组合使用入口核对，不直接重放。')]
                : []),
            ),
          );
      }
      if (result.collections && (result.collections.truncated || result.collections.issueCount))
        history.append(paragraph('部分组合操作记录未完整读取；完整记录保留在本机。'));

      if (result.decisionsTruncated)
        history.append(paragraph('此处显示最近的资料决策。完整决策记录保留在本地。'));
      controls();
    } catch (error) {
      if (!ctx.signal.aborted && generation === historyGeneration)
        status.textContent = errorText(error);
    } finally {
      if (!ctx.signal.aborted && generation === historyGeneration) more.disabled = false;
    }
  };
  const onSaved = async (receipt?: MaterialDecisionReceipt) => {
    await load(false);
    if (!ctx.signal.aborted) await options.onSaved?.(receipt);
  };
  const runRead = async (pending: Pending) => {
    if (busy || !canWrite) return;
    const generation = ++readGeneration;
    busy = true;
    controls();
    status.textContent = '正在显式读取公开 GitHub issue…';
    const controller = new AbortController();
    readController = controller;
    const aborted = () => controller.abort();
    ctx.signal.addEventListener('abort', aborted, { once: true });
    try {
      const result = await api<SavedMaterial>(pending.path, {
        method: 'POST',
        body: JSON.stringify(pending.body),
        signal: controller.signal,
      });
      if (ctx.signal.aborted || generation !== readGeneration) return;
      clearDraft(readKey);
      pendingHost.replaceChildren();
      await load(false);
      if (ctx.signal.aborted || generation !== readGeneration) return;
      await show(result.id);
    } catch (error) {
      if (ctx.signal.aborted || generation !== readGeneration) return;
      status.textContent = controller.signal.aborted
        ? '已停止等待。服务可能已保存这次读取，请核对原请求；当前资料不会自动采纳。'
        : errorText(error);
      pendingRead();
    } finally {
      ctx.signal.removeEventListener('abort', aborted);
      if (readController === controller) readController = null;
      if (!ctx.signal.aborted && generation === readGeneration) {
        busy = false;
        controls();
      }
    }
  };
  const pendingRead = () => {
    pendingHost.replaceChildren();
    const pending = readDraft<Pending>(readKey);
    if (!pending) return;
    const message = paragraph(
      '上一次读取尚未确认。核对只读取本地记录；再次读取需要你点击恢复按钮。',
    );
    const recover = button('恢复这次读取', () => runRead(pending));
    recover.hidden = true;
    pendingHost.append(
      el(
        'section',
        { className: 'panel status' },
        message,
        button('核对保存版本', async () => {
          try {
            const record = await api<SavedMaterial>(base + '/' + pending.id, {
              signal: ctx.signal,
            });
            if (ctx.signal.aborted) return;
            clearDraft(readKey);
            pendingHost.replaceChildren();
            await load(false);
            await show(record.id);
          } catch (error) {
            if (ctx.signal.aborted) return;
            message.textContent = errorText(error);
            if ((error as { status?: number })?.status === 404) {
              recover.hidden = false;
              recover.disabled = !canWrite;
              if (!canWrite)
                message.textContent = '当前入口只读，无法重新读取来源。保存的原请求仍保留。';
            }
          }
        }),
        recover,
      ),
    );
  };
  const read = button(
    '读取并保存一个版本',
    async () => {
      if (readDraft(readKey)) {
        pendingRead();
        status.textContent = '请先核对上一次读取。';
        return;
      }
      const id = requestId();
      const pending = {
        id,
        path: base + '/github/reads',
        body: { id, taskId, url: url.value.trim() },
      };
      retainMaterialDraft(readKey, pending);
      saveDraft(draftKey, { url: url.value });
      await runRead(pending);
    },
    'button primary',
  );
  const cancel = button('停止等待', () => {
    ++readGeneration;
    ++detailGeneration;
    ++historyGeneration;
    readController?.abort();
    busy = false;
    controls();
    status.textContent = '已停止等待。原请求可能已保存，请先核对；当前资料不会自动采纳。';
    pendingRead();
  });
  cancel.hidden = true;
  const more = button('更多保存版本', () => load(true));
  more.hidden = true;
  panel.append(
    el('h2', null, options.label || '业务来源与版本'),
    paragraph(
      '支持公开 GitHub issue 的标题、正文和状态。读取不使用凭据，不读取评论或链接附件；其他地址继续作为来源引用。',
    ),
    field('公开 issue 地址', url),
    el(
      'div',
      { className: 'actions' },
      read,
      cancel,
      button('刷新已保存记录', () => load(false)),
    ),
    status,
    pendingHost,
    materialPendingPanel(ctx, taskId, onSaved),
    history,
    more,
    details,
  );
  pendingRead();
  controls();
  void load(false);
  return panel;
}
