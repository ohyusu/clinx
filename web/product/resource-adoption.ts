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
  safeUrl,
  type ViewContext,
} from './ui.js';
import {
  materialContent,
  renderMaterialDecision,
  retainMaterialDraft,
  type SavedMaterial,
} from './business-source.js';
import { createWork } from './work.js';
import { renderMarkdown } from './reader.js';
const base = '/api/product/materials';
type ResourceType = 'knowledge' | 'skill' | 'service' | 'workspace-definition' | 'collection';
type Resource = {
  id: string;
  name: string;
  revision: number;
  digest?: string;
  status: 'active' | 'archived';
  type: ResourceType;
  defaultUse: 'reference' | 'requirement' | 'method';
  owner: string;
  ownerMemberId: string | null;
  tags: string[];
  projectIds: string[];
  hasContent?: boolean;
  description: string;
  content?: string;
  url: string;
  updatedAt: string;
  reviewDueAt: string | null;
  skillName: string | null;
  skillFiles?: { path: string; dataBase64: string }[];
};
type Selection = {
  resourceId: string;
  resourceName: string;
  revision: number;
  type: ResourceType;
  status: 'active' | 'archived';
  digest?: string;
  url?: string;
  hasContent?: boolean;
  skillName?: string | null;
  connectionId?: string | null;
  targetTaskId?: string;
  onApplied?: () => void;
};
const resourceTypes: Record<ResourceType, string> = {
  knowledge: '知识资料',
  skill: '技能',
  service: '服务入口',
  'workspace-definition': '工程定义',
  collection: '能力组合',
};
const resourceUses = { reference: '参考资料', requirement: '需求原文', method: '工作方法' };
type ResourceDetail = {
  resource: Resource;
  digest: string;
  capabilities: { canEdit: boolean; canExportSkill: boolean };
};
async function readResourceDetail(ctx: ViewContext, selection: Selection): Promise<ResourceDetail> {
  const path = selection.connectionId
    ? base +
      '/resource-catalog/' +
      encodeURIComponent(selection.resourceId) +
      '?connection=' +
      encodeURIComponent(selection.connectionId)
    : '/api/product/resources/' + encodeURIComponent(selection.resourceId);
  const detail = await api<ResourceDetail>(path, { signal: ctx.signal });
  if (
    detail.resource?.id !== selection.resourceId ||
    detail.resource.revision !== selection.revision ||
    detail.resource.type !== selection.type ||
    !/^[a-f0-9]{64}$/.test(detail.digest) ||
    (selection.digest && detail.digest !== selection.digest)
  )
    throw new Error('资源版本已变化或身份不一致，请返回目录重新读取后选择。');
  return detail;
}
type Pending = { id: string; body: Record<string, unknown>; snapshotId?: string };
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作未完成，请核对保存状态。';
}
function paragraph(text: string) {
  return el('p', { className: 'muted' }, text);
}
function scopeDialog(ctx: ViewContext, title: string) {
  const dialog = openDialog(title);
  const abort = new AbortController();
  const close = () => {
    abort.abort();
    if (dialog.dialog.open) dialog.close();
  };
  ctx.signal.addEventListener('abort', close, { once: true });
  dialog.dialog.addEventListener(
    'close',
    () => {
      abort.abort();
      ctx.signal.removeEventListener('abort', close);
    },
    { once: true },
  );
  return {
    ...dialog,
    ctx: { ...ctx, signal: abort.signal },
    live: () => !abort.signal.aborted && dialog.dialog.open,
  };
}
function resourceKey(selection: Selection) {
  return (
    'resource-read:' +
    (selection.connectionId || 'local') +
    ':' +
    selection.resourceId +
    (selection.targetTaskId ? ':task:' + selection.targetTaskId : '')
  );
}
function selectedSnapshot(
  snapshot: SavedMaterial,
  selection: Selection,
  id?: string,
  revision = selection.revision,
): SavedMaterial {
  if (
    (id && snapshot.id !== id) ||
    (selection.targetTaskId &&
      (snapshot as SavedMaterial & { taskId?: string | null }).taskId !== selection.targetTaskId) ||
    snapshot.origin.kind !== 'resource' ||
    snapshot.origin.resourceId !== selection.resourceId ||
    snapshot.origin.resourceType !== selection.type ||
    (snapshot.origin.connectionId || null) !== (selection.connectionId || null) ||
    snapshot.origin.revision !== revision ||
    !/^[a-f0-9]{64}$/.test(snapshot.contentDigest)
  )
    throw new Error('保存版本与原资料选择不一致，请保留原请求后重新核对。');
  return snapshot;
}
async function clearResourcePending(key: string, original: Pending): Promise<void> {
  await coordinateDraft(
    key,
    () => {
      const retained = readDraft<Pending>(key);
      if (retained && JSON.stringify(retained) !== JSON.stringify(original))
        throw new Error('另一页面保留了不同的资料读取请求，请先核对原记录。');
      if (retained) clearDraft(key);
      if (readDraft(key)) throw new Error('资料版本已读取，但本机记录尚未清理，请重新核对。');
    },
    '暂时无法核对资料读取记录，请保留原请求后重试。',
  );
}
async function snapshotResource(
  ctx: ViewContext,
  selection: Selection,
  recover = false,
): Promise<SavedMaterial> {
  const key = resourceKey(selection);
  let pending = readDraft<Pending>(key);
  if (pending && !recover) {
    if (pending.body.expectedRevision !== selection.revision)
      throw new Error('上一次读取属于另一资源版本。请先核对旧请求，再选择当前版本。');
    const saved = selectedSnapshot(
      await api<SavedMaterial>(base + '/' + pending.id, { signal: ctx.signal }),
      selection,
      pending.id,
      Number(pending.body.expectedRevision),
    );
    if (!ctx.signal.aborted) await clearResourcePending(key, pending);
    return saved;
  }
  if (!pending) {
    const detail = await readResourceDetail(ctx, selection);
    if (ctx.signal.aborted) throw new Error('页面已经关闭，本次没有保留新的读取请求。');
    if (detail.resource.status !== 'active')
      throw new Error('这项资源已归档，不能新保存或带入工作。已采用的历史版本仍可阅读。');
    const prior = readDraft<{ id: string }>(
      'resource-snapshot:' +
        (selection.connectionId || 'local') +
        ':' +
        selection.resourceId +
        (selection.targetTaskId ? ':task:' + selection.targetTaskId : ''),
    );
    if (prior && !recover) {
      const saved = await api<SavedMaterial>(base + '/' + prior.id, { signal: ctx.signal });
      if (saved.origin.revision === selection.revision)
        return selectedSnapshot(saved, selection, prior.id);
    }
    const resource = { ...detail.resource, digest: detail.digest };
    const id = requestId();
    pending = {
      id,
      body: {
        id,
        resourceId: resource.id,
        connectionId: selection.connectionId ?? null,
        taskId: selection.targetTaskId ?? null,
        expectedRevision: resource.revision,
        expectedDigest: resource.digest,
      },
    };
    const original = pending;
    await coordinateDraft(
      key,
      () => {
        if (ctx.signal.aborted) throw new Error('页面已经关闭，本次没有保留新的读取请求。');
        if (readDraft(key))
          throw new Error('另一页面已保留这份资料的读取请求，当前没有再次读取。请核对原记录。');
        retainMaterialDraft(key, original);
      },
      '无法保留资料读取请求，尚未发送。请恢复浏览器存储后重试。',
    );
  }
  const snapshot = await api<SavedMaterial>(base + '/resources/reads', {
    method: 'POST',
    body: JSON.stringify(pending.body),
    signal: ctx.signal,
  });
  selectedSnapshot(snapshot, selection, pending.id, Number(pending.body.expectedRevision));
  if (!ctx.signal.aborted) {
    await clearResourcePending(key, pending);
    saveDraft(
      'resource-snapshot:' +
        (selection.connectionId || 'local') +
        ':' +
        selection.resourceId +
        (selection.targetTaskId ? ':task:' + selection.targetTaskId : ''),
      { id: snapshot.id },
    );
  }
  return api<SavedMaterial>(base + '/' + snapshot.id, { signal: ctx.signal });
}
async function workPicker(
  ctx: ViewContext,
  snapshot: SavedMaterial,
  host: HTMLElement,
  createWithMaterial: () => Promise<void>,
  target?: { taskId: string; onApplied?: () => void },
) {
  if (target) {
    const targetHost = el('div', { className: 'stack' });
    host.append(targetHost);
    const read = async () => {
      targetHost.replaceChildren(paragraph('正在核对原本地工作…'));
      try {
        const detail = await api<any>('/api/product/work/' + encodeURIComponent(target.taskId), {
          signal: ctx.signal,
        });
        if (ctx.signal.aborted) return;
        if (detail.work?.id !== target.taskId || detail.requirement?.task?.id !== target.taskId)
          throw new Error('原本地工作尚未完整读取，请重读。当前没有改用其他工作。');
        targetHost.replaceChildren(
          el('p', {}, '带入当前工作：' + detail.work.title),
          paragraph('目标已固定为原团队需求关联的本地工作。预览后仍需明确采纳。'),
          renderMaterialDecision(ctx, {
            taskId: target.taskId,
            snapshot,
            onSaved: (receipt) => {
              if (
                !ctx.signal.aborted &&
                receipt?.input.taskId === target.taskId &&
                receipt.input.snapshotId === snapshot.id &&
                receipt.state === 'adopted'
              )
                target.onApplied?.();
            },
          }),
        );
      } catch (error) {
        if (!ctx.signal.aborted)
          targetHost.replaceChildren(
            paragraph(errorText(error)),
            button('重新读取原工作', read, 'button secondary'),
          );
      }
    };
    await read();
    return;
  }
  const select = el(
    'select',
    { className: 'input', 'aria-label': '选择本地工作' },
    el('option', { value: '' }, '请选择本地工作'),
  );
  const query = el('input', {
    className: 'input',
    type: 'search',
    placeholder: '搜索工作标题或目标',
  });
  const status = el('p', { role: 'status', className: 'muted' });
  const decision = el('div', { className: 'stack' });
  let after: string | null = null,
    generation = 0,
    appliedQuery = '';
  const ids = new Set<string>();
  const load = async (reset: boolean) => {
    const ticket = ++generation;
    const q = reset ? query.value.trim() : appliedQuery;
    more.disabled = true;
    search.disabled = true;
    try {
      const data = await api<{ items: { id: string; title: string }[]; nextAfter: string | null }>(
        '/api/product/work?limit=50&q=' +
          encodeURIComponent(q) +
          (!reset && after ? '&after=' + encodeURIComponent(after) : ''),
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted || ticket !== generation) return;
      if (reset) {
        ids.clear();
        select.replaceChildren(el('option', { value: '' }, '请选择本地工作'));
        decision.replaceChildren();
      }
      for (const item of data.items)
        if (!ids.has(item.id)) {
          ids.add(item.id);
          select.append(el('option', { value: item.id }, item.title));
        }
      appliedQuery = q;
      after = data.nextAfter;
      more.hidden = !after;
      status.textContent = ids.size
        ? '已读取 ' + ids.size + ' 项工作。选择工作后预览固定版本的带入效果。'
        : after
          ? '这一页没有匹配工作，可以继续读取。'
          : '没有符合条件的工作。可以带上这份资料新建需求，也可以调整搜索。';
    } catch (error) {
      if (!ctx.signal.aborted && ticket === generation) status.textContent = errorText(error);
    } finally {
      if (!ctx.signal.aborted && ticket === generation) {
        more.disabled = false;
        search.disabled = false;
      }
    }
  };
  const search = button('搜索工作', () => load(true));
  const more = button('更多工作', () => load(false));
  more.hidden = true;
  let selectionController: AbortController | null = null;
  ctx.signal.addEventListener('abort', () => selectionController?.abort(), { once: true });
  select.addEventListener('change', () => {
    selectionController?.abort();
    decision.replaceChildren();
    if (!select.value) return;
    const taskId = select.value;
    const controller = new AbortController();
    selectionController = controller;
    decision.append(
      renderMaterialDecision(
        { ...ctx, signal: controller.signal },
        {
          taskId,
          snapshot,
          onSaved: () => {
            if (!controller.signal.aborted)
              decision.append(
                link('打开这项工作', '/app/work/' + encodeURIComponent(taskId), 'button secondary'),
              );
          },
        },
      ),
    );
  });
  host.append(
    button('用这份资料新建需求', createWithMaterial, 'button primary'),
    field('或选择已有工作', select),
    el('div', { className: 'actions' }, query, search, more),
    status,
    decision,
  );
  await load(true);
}
async function workspaceDialog(ctx: ViewContext, snapshot: SavedMaterial) {
  const parentContext = ctx;
  const dialog = scopeDialog(ctx, '将资源应用为工程定义');
  ctx = dialog.ctx;
  const note = el('p', { role: 'status', className: 'muted' }, '正在读取本地工程定义状态…');
  dialog.body.append(
    paragraph(
      '这是工程定义的整体替换：来源声明、资料引用和检查定义会按这一资源版本重新组成。请确认本机目录绑定、删除项及命令内容。保存不会安装环境、运行检查或启动 Agent。',
    ),
    note,
  );
  const key =
    'resource-workspace:' +
    (snapshot.origin.connectionId || 'local') +
    ':' +
    snapshot.origin.resourceId;
  let pending = readDraft<Pending>(key);
  const pendingPanel = el('section', { className: 'panel status' });
  const saveReceipt = (value: { configDigest: string }) => {
    clearDraft(key);
    pending = null;
    note.textContent =
      '资源版本已应用到工程定义。后续上下文读取使用新配置；检查和 host 执行仍需原有明确操作。';
    pendingPanel.replaceChildren(paragraph('已核对配置版本 ' + value.configDigest.slice(0, 12)));
  };
  const inspectPending = () => {
    if (!pending) return;
    const original = pending;
    const retry = button('恢复原应用请求', async () => {
      retry.disabled = true;
      try {
        const value = await api<{ configDigest: string }>(
          base + '/' + (original.snapshotId || snapshot.id) + '/workspace-apply',
          {
            method: 'POST',
            body: JSON.stringify(original.body),
            signal: ctx.signal,
          },
        );
        if (dialog.live()) saveReceipt(value);
      } catch (error) {
        if (dialog.live()) note.textContent = errorText(error);
      } finally {
        if (dialog.live()) retry.disabled = false;
      }
    });
    retry.hidden = true;
    const restart = button('保留原记录，重新预览当前配置', async () => {
      clearDraft(key);
      dialog.close();
      await workspaceDialog(parentContext, snapshot);
    });
    restart.hidden = true;
    pendingPanel.replaceChildren(
      paragraph('上次应用结果未确认。先核对原操作编号，避免重复替换配置。'),
      button('核对上次应用', async () => {
        try {
          const state = await api<{ state: string; receipt: { configDigest: string } | null }>(
            base + '/workspace-decisions/' + original.id,
            { signal: ctx.signal },
          );
          if (!dialog.live()) return;
          if (state.receipt) saveReceipt(state.receipt);
          else {
            note.textContent =
              state.state === 'applied-unconfirmed'
                ? '当前配置已与原申请目标一致，但完成回执尚未保存。恢复会核对这一结果。'
                : '尚未找到完成回执。可以显式恢复原请求；后续配置有变化时会停止恢复。';
            retry.hidden = false;
            restart.hidden = false;
          }
        } catch (error) {
          if (dialog.live()) note.textContent = errorText(error);
        }
      }),
      retry,
      restart,
    );
  };
  dialog.body.append(pendingPanel);
  inspectPending();
  try {
    const state = await api<{ state: string; allowApply: boolean; configDigest: string | null }>(
      '/api/workspace-definition',
      { signal: ctx.signal },
    );
    if (!dialog.live()) return;
    if (!state.allowApply) {
      note.textContent =
        '当前入口没有应用工程定义的权限。请从已允许工程、检查和来源修改的本地入口操作。';
      return;
    }
    if (!snapshot.definition) {
      note.textContent = '该资源不包含有效的可移植工程定义。';
      return;
    }
    const bindingInputs = snapshot.definition.sources.map((source) => ({
      source: source.id,
      input: el('input', {
        className: 'input',
        placeholder: '明确选择本机已有目录，例如 ../repository',
      }),
    }));
    for (const binding of bindingInputs)
      dialog.body.append(field('工程 ' + binding.source, binding.input));
    const reason = el('textarea', {
      className: 'input',
      rows: 2,
      value: '采纳资源第 ' + snapshot.origin.revision + ' 版工程定义。',
    });
    dialog.body.append(field('应用说明', reason));
    const previewHost = el('div', { className: 'stack' });
    let preview: any = null;
    const confirmed = el('input', { type: 'checkbox' });
    const invalidate = () => {
      preview = null;
      apply.disabled = true;
      confirmed.checked = false;
      previewHost.replaceChildren();
    };
    for (const binding of bindingInputs) binding.input.addEventListener('input', invalidate);
    reason.addEventListener('input', invalidate);
    const prepare = button('预览整体替换', async () => {
      if (pending) {
        note.textContent = '请先核对上一次应用。';
        return;
      }
      if (bindingInputs.some((item) => !item.input.value.trim())) {
        note.textContent = '请填写每个工程的本机目录。';
        return;
      }
      prepare.disabled = true;
      apply.disabled = true;
      preview = null;
      for (const binding of bindingInputs) binding.input.disabled = true;
      reason.disabled = true;
      try {
        const input = {
          bindings: bindingInputs.map((item) => ({
            source: item.source,
            path: item.input.value.trim(),
          })),
          expectedConfigDigest: state.configDigest,
          reason: reason.value.trim(),
        };
        const result = await api<any>(base + '/' + snapshot.id + '/workspace-preview', {
          method: 'POST',
          body: JSON.stringify(input),
          signal: ctx.signal,
        });
        if (!dialog.live()) return;
        preview = result;
        previewHost.replaceChildren(
          el(
            'h3',
            null,
            result.mode === 'create'
              ? '将创建工程定义'
              : result.mode === 'unchanged'
                ? '工程定义内容相同'
                : '将整体替换工程定义',
          ),
        );
        for (const [name, group] of [
          ['工程', result.changes.sources],
          ['检查', result.changes.checks],
        ] as const) {
          previewHost.append(
            paragraph(
              name +
                '：新增 ' +
                (group.added.join('、') || '无') +
                '；移除 ' +
                (group.removed.join('、') || '无') +
                '；修改 ' +
                (group.changed.join('、') || '无'),
            ),
          );
        }
        for (const check of result.checks)
          previewHost.append(
            el(
              'div',
              { className: 'panel' },
              el('strong', null, '检查 ' + check.id),
              el('code', null, check.command.join(' ')),
              paragraph('工作目录：' + check.cwd + ' · 执行前仍需确认'),
            ),
          );
        for (const ref of result.context)
          previewHost.append(
            paragraph('资料：' + ref.path + ' · ' + (ref.state === 'included' ? '包含' : '排除')),
          );
        previewHost.append(
          el(
            'label',
            { className: 'actions' },
            confirmed,
            '我已核对这一资源版本、本机绑定和整体替换内容',
          ),
        );
        confirmed.checked = false;
        note.textContent = '预览已完成。资源版本、本地文件或配置变化后需要重新预览。';
      } catch (error) {
        if (dialog.live()) note.textContent = errorText(error);
      } finally {
        if (dialog.live()) {
          prepare.disabled = false;
          for (const binding of bindingInputs) binding.input.disabled = false;
          reason.disabled = false;
        }
      }
    });
    const apply = button(
      '确认应用这一工程定义',
      async () => {
        if (!preview || !confirmed.checked || pending) return;
        const id = requestId();
        pending = {
          id,
          snapshotId: snapshot.id,
          body: { id, ...preview.input, expectedPreviewDigest: preview.resourcePreviewDigest },
        };
        try {
          retainMaterialDraft(key, pending);
        } catch (error) {
          pending = null;
          note.textContent = errorText(error);
          return;
        }
        apply.disabled = true;
        prepare.disabled = true;
        for (const binding of bindingInputs) binding.input.disabled = true;
        reason.disabled = true;
        try {
          const value = await api<{ configDigest: string }>(
            base + '/' + snapshot.id + '/workspace-apply',
            {
              method: 'POST',
              body: JSON.stringify(pending.body),
              signal: ctx.signal,
            },
          );
          if (dialog.live()) {
            saveReceipt(value);
            preview = null;
          }
        } catch (error) {
          if (dialog.live()) {
            note.textContent = errorText(error);
            inspectPending();
          }
        } finally {
          if (dialog.live()) prepare.disabled = Boolean(pending);
        }
      },
      'button primary',
    );
    apply.disabled = true;
    confirmed.addEventListener('change', () => {
      apply.disabled = !preview || !confirmed.checked || Boolean(pending);
    });
    dialog.body.append(previewHost);
    dialog.footer.append(prepare, apply);
    note.textContent =
      state.state === 'absent'
        ? '当前尚无工程定义，预览后可创建。'
        : '当前已有工程定义，应用会整体替换并保留原配置历史。';
  } catch (error) {
    if (dialog.live()) note.textContent = errorText(error);
  }
}
async function openResourceAdoption(ctx: ViewContext, selection: Selection) {
  const parentContext = ctx;
  const dialog = scopeDialog(ctx, '使用资源 · ' + selection.resourceName);
  dialog.dialog.classList.add('resource-dialog');
  ctx = dialog.ctx;
  const createWithMaterial = (snapshot: SavedMaterial) => {
    dialog.close();
    return createWork(parentContext, { material: snapshot });
  };
  const status = el('p', { className: 'muted', role: 'status' }, '正在保存你选择的资源版本…');
  const body = el('div', { className: 'stack' });
  dialog.body.append(status, body);
  let busy = false;
  const load = async (recover = false) => {
    if (busy) return;
    busy = true;
    try {
      const capabilities = await api<{ canCapture: boolean }>(base + '/capabilities', {
        signal: ctx.signal,
      });
      if (!dialog.live()) return;
      if (!capabilities.canCapture) {
        status.textContent = '当前入口只读。保存资源版本和带入工作需要可修改本地工作的入口。';
        return;
      }
      if (selection.targetTaskId) {
        const original = await api<any>(
          '/api/product/work/' + encodeURIComponent(selection.targetTaskId),
          { signal: ctx.signal },
        );
        if (
          original.work?.id !== selection.targetTaskId ||
          original.requirement?.task?.id !== selection.targetTaskId
        )
          throw new Error('原工作尚未完整读取，本次没有保存或带入资料。请重新读取。');
      }
      const snapshot = await snapshotResource(ctx, selection, recover);
      if (!dialog.live()) return;
      status.textContent =
        '已保存资源第 ' + snapshot.origin.revision + ' 版。后续资源更新不会默默替换本地工作资料。';
      body.replaceChildren(materialContent(snapshot, '将要使用的资源版本'));
      if (selection.type === 'workspace-definition') {
        if (snapshot.definition && !selection.targetTaskId)
          body.append(
            button('预览作为工程定义应用', () => workspaceDialog(ctx, snapshot), 'button primary'),
          );
        else
          body.append(
            paragraph(
              '当前工程定义无法应用，或你正在为具体工作选择资料。请从资源目录单独核对工程配置。',
            ),
          );
        return;
      }
      const work = el(
        'section',
        { className: 'panel resource-decision stack' },
        el('h3', null, '带入本地工作'),
        paragraph(
          '采纳保存的内容与来源引用。仅含 URL 的资源保留为引用，不读取远端正文；Skill 资源不会自动安装或执行。',
        ),
      );
      body.append(work);
      await workPicker(
        ctx,
        snapshot,
        work,
        () => createWithMaterial(snapshot),
        selection.targetTaskId
          ? { taskId: selection.targetTaskId, onApplied: selection.onApplied }
          : undefined,
      );
    } catch (error) {
      if (!dialog.live()) return;
      status.textContent = errorText(error);
      const pending = readDraft<Pending>(resourceKey(selection));
      if (pending)
        body.replaceChildren(
          paragraph('原读取编号已保留。核对已保存版本后，可以恢复原读取。'),
          button('核对保存版本', async () => {
            try {
              const snapshot = selectedSnapshot(
                await api<SavedMaterial>(base + '/' + pending.id, {
                  signal: ctx.signal,
                }),
                selection,
                pending.id,
                Number(pending.body.expectedRevision),
              );
              if (!dialog.live()) return;
              await clearResourcePending(resourceKey(selection), pending);
              body.replaceChildren(materialContent(snapshot));
              if (selection.type === 'workspace-definition') {
                if (snapshot.definition && !selection.targetTaskId)
                  body.append(
                    button(
                      '预览作为工程定义应用',
                      () => workspaceDialog(ctx, snapshot),
                      'button primary',
                    ),
                  );
                return;
              }
              await workPicker(
                ctx,
                snapshot,
                body,
                () => createWithMaterial(snapshot),
                selection.targetTaskId
                  ? { taskId: selection.targetTaskId, onApplied: selection.onApplied }
                  : undefined,
              );
            } catch (error) {
              if (dialog.live()) status.textContent = errorText(error);
            }
          }),
          button('恢复原读取', () => load(true)),
          ...(selection.targetTaskId
            ? []
            : [
                button('保留记录，重新选择版本', () => {
                  clearDraft(resourceKey(selection));
                  dialog.close();
                  ctx.refresh();
                }),
              ]),
        );
      else body.replaceChildren(button('重试读取所选版本', () => load()));
    } finally {
      busy = false;
    }
  };
  await load();
}
async function downloadSkill(
  ctx: ViewContext,
  selection: Selection,
  status: HTMLElement,
): Promise<void> {
  const detail = await readResourceDetail(ctx, selection);
  if (ctx.signal.aborted) return;
  if (detail.resource.status !== 'active' || detail.resource.type !== 'skill')
    throw new Error('只有当前使用中的技能可以导出。已保存的历史资料仍可阅读。');
  const path = selection.connectionId
    ? base +
      '/resource-catalog/' +
      encodeURIComponent(selection.resourceId) +
      '/skill-export?connection=' +
      encodeURIComponent(selection.connectionId) +
      '&revision=' +
      selection.revision +
      '&digest=' +
      encodeURIComponent(detail.digest)
    : '/api/product/resources/' +
      encodeURIComponent(selection.resourceId) +
      '/skill-export?revision=' +
      selection.revision +
      '&digest=' +
      encodeURIComponent(detail.digest);
  const result = await api<{
    filename: string;
    contentType: string;
    dataBase64: string;
    resourceId: string;
    resourceRevision: number;
    resourceDigest: string;
    skillName: string;
    sha256: string;
    files: { path: string; sha256: string; sizeBytes: number }[];
  }>(path, { signal: ctx.signal });
  if (
    result.resourceId !== selection.resourceId ||
    result.resourceRevision !== selection.revision ||
    result.resourceDigest !== detail.digest ||
    result.contentType !== 'application/zip' ||
    result.skillName !== detail.resource.skillName ||
    !/^[a-z0-9][a-z0-9._-]*\.zip$/i.test(result.filename) ||
    !/^[a-f0-9]{64}$/.test(result.sha256) ||
    result.files.length !== 1 + (detail.resource.skillFiles?.length ?? 0) ||
    result.files[0]?.path !== result.skillName + '/SKILL.md' ||
    new Set(result.files.map((file) => file.path)).size !== result.files.length ||
    result.files.some(
      (file) =>
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isSafeInteger(file.sizeBytes) ||
        file.sizeBytes < 0,
    )
  )
    throw new Error('技能包与所选资源版本尚未对应，本次未下载。请重新读取。');
  for (const attachment of detail.resource.skillFiles ?? []) {
    const bytes = Uint8Array.from(atob(attachment.dataBase64), (value) => value.charCodeAt(0));
    const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
    if (
      !result.files.some(
        (file) =>
          file.path === result.skillName + '/' + attachment.path &&
          file.sizeBytes === bytes.length &&
          file.sha256 === sha256,
      )
    )
      throw new Error('辅助文件与所选技能版本不一致，本次未下载。');
  }
  const bytes = Uint8Array.from(atob(result.dataBase64), (value) => value.charCodeAt(0));
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
  if (digest !== result.sha256) throw new Error('技能包校验不一致，本次未下载。');
  if (ctx.signal.aborted) return;
  const address = URL.createObjectURL(new Blob([bytes], { type: result.contentType }));
  const anchor = el('a', { href: address, download: result.filename });
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(address), 1000);
  status.textContent =
    '已下载 ' +
    result.filename +
    '，校验 ' +
    result.sha256.slice(0, 12) +
    '。解压并放入技能目录后，仍需在 Codex 中确认发现和选用；本次没有安装、加载或执行技能。';
}

type ManagedSkill = {
  name: string;
  target: string;
  resourceId: string | null;
  revision: number | null;
  state: 'verified' | 'missing' | 'pending' | 'conflict';
  operationId: string | null;
  observed: 'before' | 'after' | 'partial' | null;
  canFinalize: boolean;
  canRollback: boolean;
  issue: string | null;
};
type SkillManagementAction = 'remove' | 'rollback' | 'finalize';
type SkillManagementPreview = {
  workspaceRoot: string;
  name: string;
  target: string;
  action: SkillManagementAction;
  revision: number | null;
  operationId: string | null;
  state: string;
  previewDigest: string;
  applied: boolean;
  outputVerified?: boolean;
  retainedDirectory?: boolean;
  files: { path: string; action: 'create' | 'update' | 'remove' | 'unchanged' }[];
  directories: { path: string; action: 'create' | 'remove' }[];
};

export async function openLocalSkillManager(ctx: ViewContext) {
  const dialog = openDialog('本机技能管理');
  const endpoint = base + '/skill-projection/';
  const notice = el('p', { className: 'muted', role: 'status' });
  const content = el('div', { className: 'stack' });
  dialog.body.append(notice, content);
  let generation = 0;
  const current = (request: number) =>
    request === generation && !ctx.signal.aborted && dialog.dialog.open;
  const names: Record<SkillManagementAction, string> = {
    remove: '移除本机技能',
    rollback: '恢复操作前状态',
    finalize: '确认已完成的操作',
  };
  const labels = {
    verified: '文件已核对',
    missing: '受管文件缺失',
    pending: '存在待恢复操作',
    conflict: '存在冲突',
  };
  const changes = { create: '新增', update: '恢复或更新', remove: '移除', unchanged: '不变' };
  const load = async () => {
    const request = ++generation;
    notice.textContent = '正在核对本机受管技能…';
    content.replaceChildren();
    dialog.footer.replaceChildren();
    try {
      const result = await api<{
        workspaceRoot: string;
        items: ManagedSkill[];
        issues: string[];
        canManage: boolean;
        canObserveHost: boolean;
      }>(endpoint + 'managed', { signal: ctx.signal });
      if (!current(request)) return;
      notice.textContent =
        '工作区：' + result.workspaceRoot + '。仅核对本机文件，不证明宿主发现或实际使用。';
      if (!result.canManage)
        content.append(paragraph('此工作区当前为只读。可以核对状态，不能移除或恢复。'));
      if (!result.items.length) content.append(paragraph('尚未发现受管的资源技能或待恢复操作。'));
      for (const issue of result.issues)
        content.append(el('p', { className: 'notice warning' }, issue));
      for (const item of result.items) {
        const row = el(
          'section',
          { className: 'panel stack' },
          el(
            'div',
            { className: 'actions' },
            el('strong', {}, item.name),
            badge(labels[item.state]),
          ),
          paragraph(item.target + (item.revision === null ? '' : ' · v' + item.revision)),
        );
        if (item.issue) row.append(paragraph(item.issue));
        if (item.state === 'pending')
          row.append(
            paragraph(
              item.observed === 'after'
                ? '本机输出已匹配操作后镜像；可核对后确认完成或在尚未记录结果时恢复。'
                : item.observed === 'before'
                  ? '本机输出匹配操作前镜像；可以清理待恢复状态。'
                  : '本机文件处于操作中间状态，只有核对原始镜像后才允许恢复。',
            ),
          );
        const actions = el('div', { className: 'actions' });
        if (result.canManage && item.state === 'pending') {
          if (item.canFinalize)
            actions.append(
              button(names.finalize, () => review(item, 'finalize'), 'button secondary'),
            );
          if (item.canRollback)
            actions.append(
              button(names.rollback, () => review(item, 'rollback'), 'button secondary'),
            );
        } else if (result.canManage && (item.state === 'verified' || item.state === 'missing')) {
          actions.append(button(names.remove, () => review(item, 'remove'), 'button secondary'));
        }
        if (result.canObserveHost && item.state === 'verified') {
          const observation = el('p', { className: 'muted', role: 'status' });
          const discover = button(
            '核对 Codex 发现状态',
            async () => {
              if (discover.disabled || !current(request)) return;
              discover.disabled = true;
              observation.textContent = '正在读取当前宿主的技能发现结果…';
              try {
                const observed = await api<{
                  name: string;
                  resourceId: string;
                  revision: number;
                  state: 'discovered' | 'disabled' | 'not-found' | 'ambiguous' | 'unknown';
                  observedAt: string;
                  issue: string | null;
                  executed: false;
                  sessionUse: 'not-checked';
                }>(endpoint + 'discover', {
                  method: 'POST',
                  body: JSON.stringify({ name: item.name }),
                  signal: ctx.signal,
                });
                if (!current(request)) return;
                if (
                  observed.name !== item.name ||
                  observed.resourceId !== item.resourceId ||
                  observed.revision !== item.revision ||
                  observed.executed !== false
                )
                  throw new Error('本次宿主观察与所选技能版本不一致。');
                const states = {
                  discovered: 'Codex 已发现准确入口，且宿主标记为启用',
                  disabled: 'Codex 已发现准确入口，但宿主标记为禁用',
                  'not-found': '本次原生发现结果中未找到准确入口',
                  ambiguous: '原生发现存在同名或身份冲突',
                  unknown: '本次原生发现结果不确定',
                };
                observation.textContent =
                  states[observed.state] +
                  ' · ' +
                  formatDate(observed.observedAt) +
                  '。未核对会话加载或调用。' +
                  (observed.issue ? ' ' + observed.issue : '');
              } catch (error) {
                if (current(request)) observation.textContent = errorText(error);
              } finally {
                if (current(request)) discover.disabled = false;
              }
            },
            'button secondary',
          );
          actions.append(discover);
          row.append(observation);
        }
        row.append(actions);
        content.append(row);
      }
      dialog.footer.append(button('重新核对', load, 'button secondary'));
    } catch (error) {
      if (current(request)) {
        notice.textContent = errorText(error);
        dialog.footer.append(button('重新核对', load, 'button secondary'));
      }
    }
  };
  const review = async (item: ManagedSkill, action: SkillManagementAction) => {
    const request = ++generation;
    notice.textContent = '正在读取实际文件与操作前后镜像…';
    content.replaceChildren();
    dialog.footer.replaceChildren(button('返回列表', load, 'button secondary'));
    const input = { name: item.name, action };
    try {
      const preview = await api<SkillManagementPreview>(endpoint + 'manage-preview', {
        method: 'POST',
        body: JSON.stringify(input),
        signal: ctx.signal,
      });
      if (!current(request)) return;
      if (preview.name !== item.name || preview.action !== action || preview.applied)
        throw new Error('本次操作预览与所选技能不一致。');
      notice.textContent = '预览完成，尚未改动文件。';
      content.append(
        el('h3', {}, names[action] + ' · ' + preview.name),
        paragraph('工作区：' + preview.workspaceRoot),
        paragraph('目标：' + preview.target),
        paragraph(
          action === 'remove'
            ? '只移除已核对的受管文件与相应空目录；任务资料及历史记录保留。'
            : action === 'rollback'
              ? '恢复此操作前保存的本机文件与记录，不重新读取或执行团队资源。'
              : '仅确认已匹配的本机输出，不代表宿主已发现、执行或资源仍可在线使用。',
        ),
      );
      for (const file of [...preview.files, ...preview.directories])
        content.append(
          el(
            'div',
            { className: 'actions' },
            badge(changes[file.action]),
            el('code', {}, file.path),
          ),
        );
      const confirm = el('input', { type: 'checkbox' });
      const apply = button(
        '确认' + names[action],
        async () => {
          if (!confirm.checked || apply.disabled || !current(request)) return;
          apply.disabled = true;
          confirm.disabled = true;
          notice.textContent = '正在执行已核对的本机操作…';
          try {
            const actual = await api<SkillManagementPreview>(endpoint + 'manage-apply', {
              method: 'POST',
              body: JSON.stringify({ ...input, previewDigest: preview.previewDigest }),
              signal: ctx.signal,
            });
            if (!current(request)) return;
            if (
              !actual.applied ||
              !actual.outputVerified ||
              actual.name !== item.name ||
              actual.action !== action
            )
              throw new Error('未能核对本次本机操作的真实结果。');
            content.replaceChildren(
              el('h3', {}, names[action] + '已核对'),
              paragraph('已检查磁盘文件和所有权记录。没有加载或执行技能。'),
              ...(action === 'remove' && actual.retainedDirectory
                ? [paragraph('保留了非受管空目录；不会删除其中其他文件。')]
                : []),
            );
            notice.textContent = '操作结果已核对。';
            dialog.footer.replaceChildren(button('返回列表', load, 'button primary'));
          } catch (error) {
            if (current(request))
              notice.textContent = errorText(error) + '。请重新核对实际状态，不要盲目重试。';
          }
        },
        'button primary',
      );
      apply.disabled = true;
      confirm.addEventListener('change', () => {
        apply.disabled = !confirm.checked;
      });
      content.append(
        el(
          'label',
          { className: 'check-line' },
          confirm,
          '我已核对目标、实际文件及变更，确认此操作',
        ),
      );
      dialog.footer.append(apply);
    } catch (error) {
      if (current(request)) notice.textContent = errorText(error);
    }
  };
  await load();
}

type SkillProjectionPreview = {
  workspaceRoot: string;
  target: string;
  resourceId: string;
  revision: number;
  resourceDigest: string;
  previewDigest: string;
  recordedRevision: number | null;
  outputVerified: boolean;
  applied: boolean;
  hostDiscovery: 'not-checked';
  executed: false;
  files: {
    path: string;
    action: 'create' | 'update' | 'remove' | 'unchanged';
    beforeSha256: string | null;
    afterSha256: string | null;
  }[];
};

async function openSkillProjection(ctx: ViewContext, selection: Selection) {
  const dialog = openDialog('核对本机技能文件');
  const status = el('p', { className: 'muted', role: 'status' }, '正在读取所选资源和本机文件…');
  dialog.body.append(status);
  try {
    const detail = await readResourceDetail(ctx, selection);
    if (ctx.signal.aborted || !dialog.dialog.open) return;
    const request = {
      connectionId: selection.connectionId ?? null,
      resourceId: selection.resourceId,
      revision: detail.resource.revision,
      digest: detail.digest,
    };
    const endpoint = base + '/skill-projection/';
    const preview = await api<SkillProjectionPreview>(endpoint + 'preview', {
      method: 'POST',
      body: JSON.stringify(request),
      signal: ctx.signal,
    });
    if (ctx.signal.aborted || !dialog.dialog.open) return;
    if (
      preview.resourceId !== request.resourceId ||
      preview.revision !== request.revision ||
      preview.resourceDigest !== request.digest ||
      preview.applied
    )
      throw new Error('安装预览与所选资源不一致。');
    status.textContent = preview.outputVerified
      ? '已核对本机全部受管文件，与所选版本一致。宿主发现情况尚未检查。'
      : '已生成文件变更预览，尚未写入。';
    dialog.body.append(
      el('h3', {}, detail.resource.name + ' · v' + preview.revision),
      paragraph('工作区：' + preview.workspaceRoot),
      paragraph('目标：该工作区内 ' + preview.target),
      paragraph(
        '这是工作区级文件接入，不会安装到个人全局目录，不会自动执行脚本或替换工作已采用的资源快照。更新可能影响在此目录中工作的 Agent；请先检查指令和辅助文件。',
      ),
      el(
        'div',
        { className: 'stack' },
        ...preview.files.map((file) =>
          el(
            'div',
            { className: 'actions' },
            badge(
              { create: '新增', update: '更新', remove: '移除旧文件', unchanged: '不变' }[
                file.action
              ],
            ),
            el('code', {}, file.path),
          ),
        ),
      ),
    );
    if (preview.outputVerified) return;
    const confirm = el('input', { type: 'checkbox' });
    const apply = button(
      '确认写入本机技能文件',
      async () => {
        if (!confirm.checked || apply.disabled) return;
        apply.disabled = true;
        confirm.disabled = true;
        status.textContent = '正在写入并重新核对实际文件…';
        try {
          const actual = await api<SkillProjectionPreview>(endpoint + 'apply', {
            method: 'POST',
            body: JSON.stringify({ ...request, previewDigest: preview.previewDigest }),
            signal: ctx.signal,
          });
          if (ctx.signal.aborted || !dialog.dialog.open) return;
          if (!actual.applied || !actual.outputVerified || actual.resourceDigest !== request.digest)
            throw new Error('写入后的文件状态尚未得到核验。');
          status.textContent =
            '本机文件已写入并核对。请在 Codex 中确认发现和选用；本次未加载或执行技能。';
        } catch (error) {
          if (!ctx.signal.aborted)
            status.textContent =
              errorText(error) + '。请关闭并重新预览实际状态，不要直接重试写入。';
        }
      },
      'button primary',
    );
    apply.disabled = true;
    confirm.addEventListener('change', () => {
      apply.disabled = !confirm.checked;
    });
    dialog.body.append(
      el(
        'label',
        { className: 'check-line' },
        confirm,
        '我已核对资源版本、工作区目标及文件变更，确认写入',
      ),
    );
    dialog.footer.append(apply);
  } catch (error) {
    if (!ctx.signal.aborted) {
      status.textContent = errorText(error);
      dialog.footer.append(
        button(
          '核对本机技能状态',
          () => {
            dialog.close();
            void openLocalSkillManager(ctx);
          },
          'button secondary',
        ),
      );
    }
  }
}

type CollectionChoice = {
  resourceId: string;
  useAs: keyof typeof resourceUses;
  name: string | null;
  type: ResourceType | null;
  description: string | null;
  revision: number | null;
  digest: string | null;
  status: string;
  available: boolean;
  issue: string | null;
};
type CollectionSelection = {
  connectionId: string | null;
  collectionId: string;
  expectedRevision: number;
  expectedDigest: string;
};
type CollectionUse = {
  id: string;
  taskId: string;
  selection: CollectionSelection;
  members: {
    snapshotId: string;
    resourceId: string;
    expectedRevision: number;
    expectedDigest: string;
    useAs: keyof typeof resourceUses;
  }[];
  reason: string;
};
type CollectionPreview = {
  workspaceRoot: string;
  input: CollectionUse;
  previewDigest: string;
  applied: false;
  executed: false;
  members: {
    snapshotId: string;
    contentDigest: string;
    origin: { name: string; revision: number; resourceId: string; resourceDigest: string };
    useAs: keyof typeof resourceUses;
    attachments: { path: string; sha256: string; sizeBytes: number }[];
  }[];
  replaced: { path: string; use: string; role: string }[];
  contents: { snapshotId: string; content: string }[];
};
type CollectionReceipt = {
  id: string;
  taskId: string;
  state: 'adopted';
  snapshotIds: string[];
  executed: false;
  recovered: boolean;
};
type CollectionPending = { input: CollectionUse; digest: string };

async function openCollectionUse(parent: ViewContext, selection: Selection) {
  const dialog = scopeDialog(parent, '使用能力组合 · ' + selection.resourceName),
    ctx = dialog.ctx;
  const endpoint = base + '/collections/';
  const key = 'collection-use:' + (selection.connectionId ?? 'local') + ':' + selection.resourceId;
  const status = el('p', { className: 'muted', role: 'status' }, '正在核对组合版本…');
  const body = el('div', { className: 'stack' });
  dialog.body.append(status, body);
  let busy = false,
    preview: CollectionPreview | null = null,
    pending = readDraft<CollectionPending>(key);
  const active = dialog.live;
  const exactReceipt = (receipt: CollectionReceipt, input: CollectionUse) => {
    if (
      receipt.id !== input.id ||
      receipt.taskId !== input.taskId ||
      receipt.state !== 'adopted' ||
      receipt.executed !== false ||
      JSON.stringify(receipt.snapshotIds) !== JSON.stringify(input.members.map((m) => m.snapshotId))
    )
      throw new Error('回执与原选择不一致，请保留操作记录。');
    return receipt;
  };
  const complete = async (receipt: CollectionReceipt, retained: CollectionPending) => {
    exactReceipt(receipt, retained.input);
    await coordinateDraft(
      key,
      () => {
        const saved = readDraft<CollectionPending>(key);
        if (saved && JSON.stringify(saved) !== JSON.stringify(retained))
          throw new Error('另一页面保留了不同操作。');
        clearDraft(key);
        if (readDraft(key)) throw new Error('已保存但无法清理本机操作记录。');
      },
      '无法核对本机操作记录',
    );
    pending = null;
    if (!active()) return;
    status.textContent = '已核对全部所选资料的采用回执；没有安装或执行技能。';
    body.replaceChildren(
      el('h3', {}, '已采用 ' + receipt.snapshotIds.length + ' 项资料'),
      paragraph('这些固定版本已通过同一次任务修订采用；后续更新不会默默替换。'),
    );
    dialog.footer.replaceChildren(
      button(
        '打开工作',
        () => {
          dialog.close();
          parent.navigate('/app/work/' + encodeURIComponent(receipt.taskId));
        },
        'button primary',
      ),
    );
    selection.onApplied?.();
  };
  const applyOriginal = async (retained: CollectionPending) => {
    if (busy || !active()) return;
    busy = true;
    status.textContent = '正在核对并提交准确原操作…';
    try {
      const receipt = await api<CollectionReceipt>(endpoint + 'apply', {
        method: 'POST',
        body: JSON.stringify({ ...retained.input, expectedPreviewDigest: retained.digest }),
      });
      await complete(receipt, retained);
    } catch (error) {
      if (active()) {
        status.textContent = errorText(error) + '。请核对原操作，不创建重复请求。';
        recovery();
      }
    } finally {
      busy = false;
    }
  };
  const recovery = () => {
    const retained = pending;
    if (!retained || !active()) return;
    if (
      retained.input.selection.collectionId !== selection.resourceId ||
      retained.input.selection.connectionId !== (selection.connectionId ?? null)
    ) {
      status.textContent = '本机保留了不同来源的操作，请先核对记录。';
      return;
    }
    body.replaceChildren(
      paragraph(
        '原操作 ' +
          retained.input.id +
          ' · ' +
          retained.input.members.length +
          ' 项资料 · 工作 ' +
          retained.input.taskId,
      ),
      paragraph('已保存的资料快照不是已采用。先检查原操作的结果，再决定是否重试不变输入。'),
    );
    const retry = button('重试原采用操作', () => applyOriginal(retained), 'button secondary');
    retry.hidden = true;
    const check = button(
      '核对原采用结果',
      async () => {
        if (busy) return;
        busy = true;
        check.disabled = true;
        retry.hidden = true;
        try {
          const result = await api<{
            state: 'saved' | 'unconfirmed' | 'absent';
            receipt: CollectionReceipt | null;
            observed?: string;
          }>(endpoint + 'decisions/' + retained.input.id, { signal: ctx.signal });
          if (!active()) return;
          if (result.state === 'saved' && result.receipt) {
            await complete(result.receipt, retained);
            return;
          }
          if (
            result.state === 'absent' ||
            (result.state === 'unconfirmed' && ['before', 'after'].includes(result.observed ?? ''))
          ) {
            status.textContent =
              result.observed === 'after'
                ? '当前任务匹配操作后镜像；可用原输入核对回执。'
                : '尚未确认采用结果，可核对后重试同一原操作。';
            retry.hidden = false;
          } else
            status.textContent =
              '原操作尚未确认，任务已发生变化。请保留记录并检查任务历史，不盲目重放。';
        } catch (error) {
          if (active()) status.textContent = errorText(error);
        } finally {
          busy = false;
          check.disabled = false;
        }
      },
      'button primary',
    );
    dialog.footer.replaceChildren(check, retry);
  };
  if (pending) {
    status.textContent = '存在待核对的原采用操作。';
    recovery();
    return;
  }
  try {
    const caps = await api<{ canAdopt: boolean }>(base + '/capabilities', { signal: ctx.signal });
    if (!active()) return;
    if (!caps.canAdopt) {
      status.textContent = '当前本机工作入口只读。';
      return;
    }
    const detail = await readResourceDetail(ctx, selection);
    if (!active()) return;
    const binding: CollectionSelection = {
      connectionId: selection.connectionId ?? null,
      collectionId: selection.resourceId,
      expectedRevision: detail.resource.revision,
      expectedDigest: detail.digest,
    };
    const resolved = await api<{
      selection: CollectionSelection;
      name: string;
      members: CollectionChoice[];
    }>(endpoint + 'resolve', { method: 'POST', body: JSON.stringify(binding), signal: ctx.signal });
    if (!active()) return;
    if (
      JSON.stringify(resolved.selection) !== JSON.stringify(binding) ||
      resolved.members.length > 16
    )
      throw new Error('组合解析与原选择不一致。');
    status.textContent =
      '组合第 ' + binding.expectedRevision + ' 版。请选择本次需要的成员，默认均不选。';
    const choices = new Map<string, { member: CollectionChoice; control: HTMLInputElement }>();
    const choicesHost = el('div', { className: 'stack' });
    for (const member of resolved.members) {
      const box = el('input', {
        type: 'checkbox',
        disabled: !member.available,
        'aria-label': '选用 ' + (member.name ?? member.resourceId),
      });
      choices.set(member.resourceId, { member, control: box });
      choicesHost.append(
        el(
          'section',
          { className: 'panel stack' },
          el(
            'label',
            { className: 'check-line' },
            box,
            (member.name ?? '未能读取的资源') + (member.revision ? ' · v' + member.revision : ''),
          ),
          paragraph(
            (member.type ? resourceTypes[member.type] : '来源未知') +
              ' · ' +
              resourceUses[member.useAs],
          ),
          paragraph(member.available ? (member.description ?? '') : (member.issue ?? '暂不可用')),
          ...(member.available
            ? [
                button(
                  '查看 ' + (member.name ?? member.resourceId),
                  () =>
                    openResourceDetails(
                      parent,
                      {
                        resourceId: member.resourceId,
                        resourceName: member.name ?? member.resourceId,
                        revision: member.revision!,
                        digest: member.digest!,
                        type: member.type!,
                        status: 'active',
                        connectionId: binding.connectionId,
                      },
                      [],
                    ),
                  'button quiet',
                ),
              ]
            : []),
        ),
      );
    }
    const task = el(
      'select',
      { className: 'input', 'aria-label': '组合目标工作' },
      el('option', { value: '' }, '选择本地工作'),
    );
    const taskQuery = el('input', {
      className: 'input',
      type: 'search',
      placeholder: '搜索工作标题或目标',
      'aria-label': '搜索组合目标工作',
    });
    const taskStatus = el('p', { className: 'muted', role: 'status' });
    let after: string | null = null,
      q = '',
      generation = 0;
    const taskIds = new Set<string>();
    let taskLoading = false;
    const loadTasks = async (reset: boolean) => {
      if (busy || pending || taskLoading) return;
      taskLoading = true;
      const ticket = ++generation,
        query = reset ? taskQuery.value.trim() : q;
      search.disabled = true;
      more.disabled = true;
      update();
      try {
        const data = await api<{
          items: { id: string; title: string }[];
          nextAfter: string | null;
        }>(
          '/api/product/work?limit=50&q=' +
            encodeURIComponent(query) +
            (!reset && after ? '&after=' + encodeURIComponent(after) : ''),
          { signal: ctx.signal },
        );
        if (!active() || ticket !== generation) return;
        if (reset) {
          taskIds.clear();
          task.replaceChildren(el('option', { value: '' }, '选择本地工作'));
        }
        for (const item of data.items)
          if (!taskIds.has(item.id)) {
            taskIds.add(item.id);
            task.append(el('option', { value: item.id }, item.title));
          }
        q = query;
        after = data.nextAfter;
        more.hidden = !after;
        taskStatus.textContent = '已读取 ' + taskIds.size + ' 项工作。';
        invalidate();
      } catch (error) {
        if (active() && ticket === generation) taskStatus.textContent = errorText(error);
      } finally {
        if (active() && ticket === generation) {
          taskLoading = false;
          update();
        }
      }
    };
    const search = button('查找工作', () => loadTasks(true), 'button secondary');
    const more = button('加载更多工作', () => loadTasks(false), 'button secondary');
    more.hidden = true;
    const reason = el('textarea', {
      className: 'input',
      rows: 2,
      value: '采用已核对的组合成员作为本次工作资料。',
      maxLength: 2048,
    });
    const previewHost = el('div', { className: 'stack' });
    const confirm = el('input', { type: 'checkbox' });
    const selected = () =>
      [...choices.values()].filter((row) => row.control.checked && row.member.available);
    const update = () => {
      const frozen = busy || Boolean(pending);
      for (const row of choices.values()) row.control.disabled = frozen || !row.member.available;
      task.disabled = frozen || taskLoading || Boolean(selection.targetTaskId);
      reason.disabled = frozen;
      taskQuery.disabled = frozen || taskLoading;
      search.disabled = frozen || taskLoading;
      more.disabled = frozen || taskLoading;
      prepare.disabled =
        frozen || taskLoading || !task.value || !reason.value.trim() || !selected().length;
      apply.disabled = frozen || taskLoading || !preview || !confirm.checked;
      confirm.disabled = frozen || taskLoading;
    };
    const invalidate = () => {
      preview = null;
      confirm.checked = false;
      previewHost.replaceChildren();
      update();
    };
    const prepare = button(
      '预览组合采用',
      async () => {
        if (busy || !active()) return;
        busy = true;
        invalidate();
        const input: CollectionUse = {
          id: requestId(),
          taskId: task.value,
          selection: binding,
          reason: reason.value.trim(),
          members: selected().map(({ member }) => ({
            snapshotId: requestId(),
            resourceId: member.resourceId,
            expectedRevision: member.revision!,
            expectedDigest: member.digest!,
            useAs: member.useAs,
          })),
        };
        try {
          const result = await api<CollectionPreview>(endpoint + 'preview', {
            method: 'POST',
            body: JSON.stringify(input),
            signal: ctx.signal,
          });
          if (!active()) return;
          if (
            result.applied !== false ||
            result.executed !== false ||
            result.input.id !== input.id ||
            result.input.taskId !== input.taskId ||
            JSON.stringify(result.input.members) !== JSON.stringify(input.members) ||
            !/^[a-f0-9]{64}$/.test(result.previewDigest) ||
            result.members.length !== input.members.length ||
            result.members.some(
              (member, i) =>
                member.snapshotId !== input.members[i]?.snapshotId ||
                member.origin.resourceId !== input.members[i]?.resourceId ||
                member.origin.resourceDigest !== input.members[i]?.expectedDigest,
            )
          )
            throw new Error('组合采用预览与所选版本不一致。');
          preview = result;
          previewHost.replaceChildren(
            el('h3', {}, '将一次采用 ' + result.members.length + ' 项固定版本'),
            paragraph('已选资料将进入同一次任务修订，不更改业务目标、验收标准或工具权限。'),
            ...result.members.map((member) =>
              el(
                'details',
                {},
                el(
                  'summary',
                  {},
                  member.origin.name +
                    ' · v' +
                    member.origin.revision +
                    ' · ' +
                    resourceUses[member.useAs],
                ),
                el('p', { className: 'muted' }, '资源 SHA-256: ' + member.origin.resourceDigest),
                el(
                  'pre',
                  { className: 'reader-source' },
                  result.contents.find((item) => item.snapshotId === member.snapshotId)?.content ||
                    '仅来源引用',
                ),
                ...member.attachments.map((file) =>
                  el(
                    'p',
                    { className: 'muted' },
                    file.path + ' · ' + file.sizeBytes + ' 字节 · ' + file.sha256,
                  ),
                ),
              ),
            ),
            ...(result.replaced.length
              ? [
                  el(
                    'details',
                    {},
                    el('summary', {}, '将替换同来源的 ' + result.replaced.length + ' 项当前引用'),
                    ...result.replaced.map((ref) => el('p', { className: 'muted' }, ref.path)),
                  ),
                ]
              : []),
            el(
              'label',
              { className: 'check-line' },
              confirm,
              '已核对所选版本、用途及目标工作，确认一次采用',
            ),
          );
          status.textContent = '预览完成，尚未保存资料或修改任务。';
        } catch (error) {
          if (active()) status.textContent = errorText(error);
        } finally {
          busy = false;
          if (active()) update();
        }
      },
      'button secondary',
    );
    const apply = button(
      '确认采用组合资料',
      async () => {
        if (busy || !preview || !confirm.checked || !active()) return;
        const retained = { input: preview.input, digest: preview.previewDigest };
        busy = true;
        update();
        try {
          await coordinateDraft(
            key,
            () => {
              if (readDraft(key)) throw new Error('存在待核对的组合操作。');
              saveDraft(key, retained);
              if (JSON.stringify(readDraft(key)) !== JSON.stringify(retained))
                throw new Error('无法保存原操作，本次未发送。');
            },
            '无法保存原操作，本次未发送。',
          );
          pending = retained;
        } catch (error) {
          if (active()) status.textContent = errorText(error);
        } finally {
          busy = false;
        }
        if (pending) await applyOriginal(pending);
        else update();
      },
      'button primary',
    );
    for (const row of choices.values()) row.control.addEventListener('change', invalidate);
    task.addEventListener('change', invalidate);
    reason.addEventListener('input', invalidate);
    confirm.addEventListener('change', update);
    body.replaceChildren(
      choicesHost,
      field('目标工作', task),
      ...(selection.targetTaskId
        ? []
        : [el('div', { className: 'actions' }, taskQuery, search), taskStatus, more]),
      field('采用原因', reason),
      previewHost,
    );
    dialog.footer.replaceChildren(prepare, apply);
    if (selection.targetTaskId) {
      const selectedTask = await api<any>(
        '/api/product/work/' + encodeURIComponent(selection.targetTaskId),
        { signal: ctx.signal },
      );
      if (!active()) return;
      if (selectedTask.work?.id !== selection.targetTaskId)
        throw new Error('原目标工作尚未完整读取。');
      task.append(el('option', { value: selection.targetTaskId }, selectedTask.work.title));
      task.value = selection.targetTaskId;
      update();
    } else {
      update();
      void loadTasks(true);
    }
  } catch (error) {
    if (active()) status.textContent = errorText(error);
  }
}

export function renderResourceAdoptionPanel(ctx: ViewContext, selection: Selection): HTMLElement {
  const panel = el('section', {
    className: 'panel resource-actions stack',
    'aria-label': '使用这项资源',
  });
  if (selection.status === 'archived') {
    panel.append(
      el('h2', {}, '已归档，保留阅读'),
      paragraph('这项资源不再用于新的工作、技能导出或工程配置。已有工作采用的固定版本仍保留。'),
    );
    return panel;
  }
  const actions = el('div', { className: 'actions' });
  const status = el('p', { className: 'muted', role: 'status' });
  const localUse = (label: string, primary = true) => {
    const use = button(
      label,
      () => openResourceAdoption(ctx, selection),
      primary ? 'button primary' : 'button secondary',
    );
    use.disabled = true;
    actions.append(use);
    void api<{ canCapture: boolean }>(base + '/capabilities', { signal: ctx.signal })
      .then((capabilities) => {
        if (ctx.signal.aborted) return;
        use.disabled = !capabilities.canCapture;
        if (!capabilities.canCapture)
          status.textContent = '当前入口只读；阅读保留，带入工作需要可修改本机工作的入口。';
      })
      .catch((error) => {
        if (!ctx.signal.aborted) status.textContent = errorText(error);
      });
  };
  if (selection.type === 'collection') {
    panel.append(
      el('h2', {}, '选择组合成员并带入工作'),
      paragraph('组合引用原资源，不会自动安装技能。选择所需成员后核对准确版本，一次保存任务资料。'),
    );
    if (ctx.mode === 'local')
      actions.append(
        button('选择组合成员', () => openCollectionUse(ctx, selection), 'button primary'),
      );
    else panel.append(paragraph('在本机连接此团队后，从已连接团队的资源库选择组合。'));
  } else if (selection.type === 'service') {
    panel.append(
      el('h2', {}, '打开服务入口'),
      paragraph('访问条件由原系统确认。资源目录不会替你登录，也不会把此链接变成已连接工具。'),
    );
    const href = selection.url && safeUrl(selection.url);
    if (href)
      actions.append(
        el(
          'a',
          {
            className: 'button primary',
            href,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          '打开服务入口',
        ),
      );
    else status.textContent = '当前没有可打开的有效入口。';
    if (ctx.mode === 'local') localUse('将说明或链接作为参考', false);
  } else if (selection.type === 'skill') {
    panel.append(
      el('h2', {}, '下载标准技能包'),
      paragraph(
        '包内文件：' +
          (selection.skillName || '技能目录') +
          '/SKILL.md 及此版本保存的辅助文件。下载不会安装或执行其中的内容。',
      ),
    );
    const download = button(
      '下载技能包',
      async () => {
        download.disabled = true;
        status.textContent = '正在核对技能版本并生成下载包…';
        try {
          await downloadSkill(ctx, selection, status);
        } catch (error) {
          if (!ctx.signal.aborted) status.textContent = errorText(error);
        } finally {
          if (!ctx.signal.aborted) download.disabled = false;
        }
      },
      'button primary',
    );
    actions.append(download);
    if (ctx.mode === 'local') {
      const project = button(
        '接入本机技能目录',
        () => openSkillProjection(ctx, selection),
        'button secondary',
      );
      project.disabled = true;
      actions.append(project);
      void api<{ canProject: boolean }>(base + '/skill-projection/capabilities', {
        signal: ctx.signal,
      })
        .then((capabilities) => {
          if (!ctx.signal.aborted) project.disabled = !capabilities.canProject;
        })
        .catch((error) => {
          if (!ctx.signal.aborted) status.textContent = errorText(error);
        });
    }
    if (ctx.mode === 'local' && selection.hasContent) localUse('仅将指令作为方法文本', false);
    panel.append(
      el(
        'details',
        { className: 'resource-install' },
        el('summary', {}, '下载后如何在 Codex 使用'),
        paragraph(
          '解压后，将整个技能文件夹放到项目的 .agents/skills/ 或个人 ~/.agents/skills/ 目录。',
        ),
        paragraph(
          '项目目录影响该项目，个人目录供自己使用。保存、下载或放入目录都不代表本次任务已经加载或执行；请在 Codex 中检查发现结果并明确选用。',
        ),
      ),
    );
  } else if (selection.type === 'workspace-definition') {
    panel.append(
      el('h2', {}, '核对工程定义'),
      paragraph('此类型可预览本机工程配置的整体变化。确认后才应用，不会自动启动任务。'),
    );
    if (ctx.mode === 'local' && !selection.targetTaskId) localUse('预览工程定义');
    else
      panel.append(
        paragraph(
          selection.targetTaskId
            ? '工程定义面向本机配置，不会作为当前工作的资料。请从资源目录单独核对。'
            : '请在本机 clinx 连接此团队后，选择这一工程定义并预览差异。',
        ),
      );
  } else {
    panel.append(
      el('h2', {}, '用于一次具体工作'),
      paragraph(
        '明确选定第 ' +
          selection.revision +
          ' 版，随后选择参考资料、需求原文或工作方法。内容更新不会默默替换已经采用的版本。',
      ),
    );
    if (ctx.mode === 'local') localUse('带入工作');
    else
      panel.append(
        paragraph(
          '在本机 clinx 连接当前团队后，从“从已连接团队选择资源”读取并采用这一版本。团队页面保留原文供成员阅读；当前不会自动写入团队需求。',
        ),
      );
  }
  panel.append(actions, status);
  return panel;
}

async function openResourceDetails(
  ctx: ViewContext,
  selection: Selection,
  projects: { id: string; name: string }[],
): Promise<void> {
  const dialog = scopeDialog(ctx, selection.resourceName);
  dialog.dialog.classList.add('resource-dialog');
  const status = el('p', { className: 'muted', role: 'status' }, '正在读取这一资源版本…');
  dialog.body.append(status);
  dialog.footer.append(button('关闭', dialog.close, 'button secondary'));
  const load = async () => {
    try {
      const detail = await readResourceDetail(dialog.ctx, selection);
      if (!dialog.live()) return;
      const resource = detail.resource;
      const scopeNames = resource.projectIds
        .map((id) => projects.find((item) => item.id === id)?.name)
        .filter(Boolean);
      dialog.body.replaceChildren(
        el(
          'div',
          { className: 'resource-heading-meta' },
          badge(resourceTypes[resource.type], 'blue'),
          badge('第 ' + resource.revision + ' 版'),
          badge(resource.status === 'active' ? '使用中' : '已归档'),
          badge(
            resource.type === 'collection'
              ? '成员引用'
              : resource.content?.trim()
                ? '有可读正文'
                : '仅链接 · 未读取原文',
          ),
        ),
        el('p', {}, resource.description),
        el(
          'p',
          { className: 'muted' },
          '维护者：' +
            (resource.owner || '由作者维护') +
            ' · ' +
            (resource.projectIds.length
              ? scopeNames.length === resource.projectIds.length
                ? scopeNames.join('、')
                : '适用于 ' + resource.projectIds.length + ' 个指定项目'
              : selection.connectionId
                ? '团队通用'
                : '本机通用'),
        ),
        renderResourceAdoptionPanel(dialog.ctx, {
          ...selection,
          status: resource.status,
          digest: detail.digest,
          url: resource.url,
          hasContent: Boolean(resource.content?.trim()),
          skillName: resource.skillName,
        }),
        el(
          'section',
          { className: 'resource-reading', 'aria-label': '资源正文' },
          resource.content?.trim()
            ? resource.type === 'workspace-definition'
              ? el('pre', { className: 'reader-source' }, resource.content)
              : renderMarkdown(resource.content)
            : el(
                'p',
                { className: 'notice' },
                resource.type === 'collection'
                  ? '组合不复制成员正文。请核对所选成员。'
                  : '当前只保存了链接与说明，尚未读取来源正文。',
              ),
          resource.url && safeUrl(resource.url)
            ? el(
                'a',
                {
                  href: safeUrl(resource.url),
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'button secondary',
                },
                '打开原始来源',
              )
            : null,
        ),
      );
    } catch (error) {
      if (!dialog.live()) return;
      status.textContent = errorText(error);
      dialog.body.replaceChildren(status, button('重新读取此版本', load, 'button secondary'));
    }
  };
  await load();
}

export async function openConnectedResourceLibrary(
  ctx: ViewContext,
  target?: { taskId: string; connectionId: string; onApplied?: () => void },
): Promise<void> {
  const parentContext = ctx;
  const dialog = scopeDialog(ctx, target ? '为当前工作选择资料' : '从已连接团队选择资源');
  dialog.dialog.classList.add('resource-dialog');
  ctx = dialog.ctx;
  const status = el('p', { className: 'muted', role: 'status' }, '正在读取本机已保存的团队连接…');
  const select = el(
    'select',
    { className: 'input' },
    el('option', { value: '' }, '选择一个已连接团队'),
    ...(target ? [el('option', { value: 'local' }, '当前本机资料')] : []),
  );
  const list = el('div', { className: 'stack resource-picker-list' });
  const search = el('input', {
    className: 'input',
    type: 'search',
    maxLength: 160,
    placeholder: '搜索标题、正文、标签或维护者',
    'aria-label': '搜索团队资源',
  });
  const type = el(
    'select',
    { className: 'input', 'aria-label': '资源类型' },
    el('option', { value: '' }, '全部类型'),
    ...Object.entries(resourceTypes).map(([value, label]) => el('option', { value }, label)),
  );
  const use = el(
    'select',
    { className: 'input', 'aria-label': '采用用途' },
    el('option', { value: '' }, '全部采用用途'),
    ...Object.entries(resourceUses).map(([value, label]) => el('option', { value }, label)),
  );
  const project = el(
    'select',
    { className: 'input', 'aria-label': '适用项目' },
    el('option', { value: '' }, '全部适用范围'),
    el('option', { value: 'common' }, '仅通用资源'),
  );
  const lifecycle = el(
    'select',
    { className: 'input', 'aria-label': '资源状态' },
    el('option', { value: 'active' }, '使用中'),
    el('option', { value: 'archived' }, '已归档'),
    el('option', { value: 'all' }, '全部状态'),
  );
  const tag = el('input', {
    className: 'input',
    maxLength: 32,
    placeholder: '按单个标签筛选',
    'aria-label': '资源标签',
  });
  let resources: Resource[] = [];
  let projects: { id: string; name: string; status: string }[] = [];
  let connectionId = '';
  let loaded = false;
  let next: string | null = null;
  let projectsNext: string | null = null;
  let projectRestart = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const draw = () => {
    list.replaceChildren(
      ...resources.map((resource) => {
        const names = resource.projectIds
          .map((id) => projects.find((item) => item.id === id)?.name)
          .filter(Boolean);
        const scope = resource.projectIds.length
          ? names.length === resource.projectIds.length
            ? '适用于 ' + names.join('、')
            : '适用于 ' + resource.projectIds.length + ' 个指定项目'
          : connectionId
            ? '团队通用'
            : '本机通用';
        return el(
          'article',
          { className: 'panel resource-picker-card stack', 'data-resource-id': resource.id },
          el(
            'div',
            { className: 'resource-card-meta' },
            badge(resourceTypes[resource.type], 'blue'),
            badge('第 ' + resource.revision + ' 版'),
            resource.status === 'archived' ? badge('已归档') : null,
            badge(
              resource.type === 'collection'
                ? '成员引用'
                : resource.hasContent
                  ? '有可读正文'
                  : '仅链接 · 未读取原文',
            ),
          ),
          el('h3', {}, resource.name),
          paragraph(resource.description || '查看内容与使用说明'),
          el(
            'p',
            { className: 'resource-card-effect' },
            resource.type === 'skill'
              ? '下载标准技能包'
              : resource.type === 'service'
                ? '打开服务入口'
                : resource.type === 'workspace-definition'
                  ? '显式预览本机工程配置'
                  : resource.type === 'collection'
                    ? '选择组合成员并核对版本'
                    : '默认作为' + resourceUses[resource.defaultUse],
          ),
          el(
            'p',
            { className: 'muted' },
            scope +
              ' · ' +
              (resource.owner || '由作者维护') +
              ' · ' +
              formatDate(resource.updatedAt),
          ),
          el('div', { className: 'resource-tags' }, ...resource.tags.map((item) => badge(item))),
          el(
            'div',
            { className: 'actions' },
            button(
              '查看资源',
              async () => {
                const selection: Selection = {
                  resourceId: resource.id,
                  resourceName: resource.name,
                  revision: resource.revision,
                  type: resource.type,
                  status: resource.status,
                  digest: resource.digest,
                  connectionId,
                  url: resource.url,
                  hasContent: resource.hasContent,
                  skillName: resource.skillName,
                  ...(target ? { targetTaskId: target.taskId, onApplied: target.onApplied } : {}),
                };
                dialog.close();
                await openResourceDetails(parentContext, selection, projects);
              },
              'button secondary',
            ),
          ),
        );
      }),
    );
    if (!resources.length)
      list.append(
        paragraph(
          next
            ? '本批次没有匹配资源，可继续搜索后续条目。'
            : '没有符合条件的资源。试试正文关键词、其他项目或类型。',
        ),
      );
  };
  const rememberProjects = (items: typeof projects) => {
    const selected = project.value;
    for (const item of items) {
      const known = projects.findIndex((entry) => entry.id === item.id);
      if (known < 0) projects.push(item);
      else projects[known] = item;
      const option = [...project.options].find((entry) => entry.value === item.id);
      const label = item.name + (item.status === 'archived' ? '（已归档）' : '');
      if (option) option.textContent = label;
      else project.append(el('option', { value: item.id }, label));
    }
    project.value = selected;
  };
  const load = async (append = false) => {
    if (!select.value) return;
    if (timer) clearTimeout(timer);
    const ticket = ++generation;
    const selected = select.value;
    const cursor = append ? next : null;
    if (!append) {
      resources = [];
      next = null;
      list.replaceChildren();
    }
    read.disabled = true;
    more.disabled = true;
    more.hidden = true;
    status.textContent = '正在读取所选空间资源…';
    const params = new URLSearchParams({ status: lifecycle.value, limit: '20' });
    if (selected !== 'local') params.set('connection', selected);
    for (const [key, value] of Object.entries({
      q: search.value.trim(),
      type: type.value,
      use: use.value,
      project: project.value,
      tag: tag.value.trim(),
    }))
      if (value) params.set(key, value);
    if (cursor) params.set('after', cursor);
    try {
      const result = await api<{
        connectionId: string | null;
        teamName: string | null;
        resources: Resource[];
        next: string | null;
        projects: typeof projects;
        projectsNext: string | null;
      }>(base + '/resource-catalog?' + params, { signal: ctx.signal });
      if (!dialog.live() || ticket !== generation) return;
      if (
        (result.connectionId || '') !== (selected === 'local' ? '' : selected) ||
        !Array.isArray(result.resources)
      )
        throw new Error('读取结果与所选空间不一致，请重新读取。');
      connectionId = selected === 'local' ? '' : selected;
      const firstRead = !loaded;
      loaded = true;
      const seen = new Set(resources.map((item) => item.id));
      resources.push(...result.resources.filter((item) => !seen.has(item.id)));
      next = result.next;
      rememberProjects(result.projects);
      if (firstRead) projectsNext = result.projectsNext;
      projectMore.hidden = !projectsNext && !projectRestart;
      projectMore.disabled = false;
      draw();
      more.hidden = !next;
      status.textContent =
        (result.teamName || (selected === 'local' ? '本机空间' : '所选团队')) +
        ' · 已显示 ' +
        resources.length +
        ' 项匹配资源' +
        (next ? '，可继续加载。' : '。');
    } catch (error) {
      if (!dialog.live() || ticket !== generation) return;
      status.textContent = errorText(error) + ' 可以重新读取，已有版本不会自动采用。';
    } finally {
      if (dialog.live() && ticket === generation) {
        read.disabled = false;
        more.disabled = false;
      }
    }
  };
  const read = button(
    target ? '读取所选空间资料' : '读取所选团队资源',
    () => load(),
    'button primary',
  );
  const more = button('加载更多资源', () => load(true), 'button secondary');
  more.hidden = true;
  const projectMore = button(
    '加载更多项目选项',
    async () => {
      if ((!projectsNext && !projectRestart) || !loaded) return;
      const ticket = generation,
        selected = connectionId;
      projectMore.disabled = true;
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (projectsNext && !projectRestart) params.set('after', projectsNext);
        if (selected) params.set('connection', selected);
        const result = await api<{
          connectionId: string | null;
          items: typeof projects;
          next: string | null;
        }>(base + '/resource-projects?' + params, { signal: ctx.signal });
        if (!dialog.live() || ticket !== generation || selected !== connectionId) return;
        if ((result.connectionId || '') !== selected)
          throw new Error('项目列表与所选空间不一致，请重新读取。');
        rememberProjects(result.items);
        projectsNext = result.next;
        projectRestart = false;
        projectMore.textContent = '加载更多项目选项';
        projectMore.hidden = !projectsNext;
        draw();
      } catch (error) {
        if (dialog.live() && ticket === generation && selected === connectionId) {
          status.textContent = errorText(error);
          if ((error as { status?: number }).status === 409) {
            projectRestart = true;
            projectMore.hidden = false;
            projectMore.textContent = '重新读取项目选项';
            status.textContent = '项目目录已变化；当前选择保留，请从头核对项目选项。';
          }
        }
      } finally {
        if (dialog.live() && ticket === generation && selected === connectionId)
          projectMore.disabled = false;
      }
    },
    'button quiet',
  );
  projectMore.hidden = true;
  const schedule = () => {
    if (!loaded) return;
    ++generation;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void load(), 250);
  };
  for (const input of [search, tag]) input.addEventListener('input', schedule);
  for (const filter of [type, use, project, lifecycle])
    filter.addEventListener('change', () => {
      if (loaded) void load();
    });
  select.addEventListener('change', () => {
    ++generation;
    if (timer) clearTimeout(timer);
    resources = [];
    projects = [];
    connectionId = '';
    loaded = false;
    next = null;
    projectsNext = null;
    projectRestart = false;
    projectMore.textContent = '加载更多项目选项';
    project.replaceChildren(
      el('option', { value: '' }, '全部适用范围'),
      el('option', { value: 'common' }, '仅通用资源'),
    );
    list.replaceChildren();
    more.hidden = true;
    projectMore.hidden = true;
    projectMore.disabled = false;
    read.disabled = false;
    status.textContent = '点击读取后才访问所选空间；不会自动采纳资料。';
  });
  ctx.signal.addEventListener(
    'abort',
    () => {
      if (timer) clearTimeout(timer);
    },
    { once: true },
  );
  dialog.body.append(
    paragraph(
      '选择团队和项目，先阅读，再按具体用途操作。项目范围不是访问权限；归档资源保留阅读但不能新采用。',
    ),
    field(target ? '资料所在空间' : '团队连接', select),
    el('div', { className: 'actions' }, read),
    status,
    el(
      'div',
      { className: 'resource-filters' },
      el('div', { className: 'resource-search' }, search),
      el('div', { className: 'resource-filter-options' }, type, use, project, lifecycle, tag),
      el('div', { className: 'actions' }, projectMore),
    ),
    list,
    el('div', { className: 'actions' }, more),
  );
  dialog.footer.append(button('关闭', dialog.close, 'button secondary'));
  try {
    const connections = await api<{ records: { id: string; name: string }[]; issues: unknown[] }>(
      '/api/team/connections',
      { signal: ctx.signal },
    );
    if (!dialog.live()) return;
    for (const connection of connections.records)
      select.append(el('option', { value: connection.id }, connection.name));
    if (target && connections.records.some((item) => item.id === target.connectionId))
      select.value = target.connectionId;
    status.textContent = target
      ? '目标保持为当前本机工作。选择资料空间并点击读取，再核对资源的适用项目和版本。'
      : connections.records.length
        ? '选择团队并点击读取。'
        : '尚无已保存的团队连接。先在团队协作中完成连接。';
    if (!connections.records.length && !target)
      dialog.body.append(link('打开团队协作', '/app/collaboration', 'button secondary'));
    if (connections.issues.length)
      dialog.body.append(paragraph('部分连接暂时不可读，请在团队协作中核对；它们未被当成不存在。'));
  } catch (error) {
    if (dialog.live()) {
      status.textContent = errorText(error);
      dialog.body.append(
        button(
          '重新读取资料空间',
          () => {
            dialog.close();
            return openConnectedResourceLibrary(parentContext, target);
          },
          'button secondary',
        ),
      );
    }
  }
}
