import {
  api,
  badge,
  button,
  clearDraft,
  coordinateDraft,
  el,
  emptyState,
  field,
  formatDate,
  link,
  notify,
  openDialog,
  pageHeader,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';

import {
  openConnectedResourceLibrary,
  openLocalSkillManager,
  renderResourceAdoptionPanel,
} from './resource-adoption.js';
import { teamTabs } from './team-scope.js';
import { renderMarkdown } from './reader.js';
import { createWork } from './work.js';
import { createTeamWork } from './team.js';
import { workList } from './work-list.js';
import {
  openProjectEditor,
  projectSettingsView,
  type SettingsProject,
} from './project-settings.js';

type Project = SettingsProject;
type ResourceType = 'service' | 'knowledge' | 'skill' | 'workspace-definition' | 'collection';
type ResourceUse = 'reference' | 'requirement' | 'method';
type SkillAttachment = { path: string; dataBase64: string };
type CollectionMember = { resourceId: string; useAs: ResourceUse };
type GitSkillSource = {
  kind: 'git';
  commit: string;
  tree: string;
  path: string;
  header: string;
  entrySha256: string;
  bundleDigest: string;
  executableFiles: string[];
};
type GitImportBinding = {
  commit: string;
  path: string;
  bundleDigest: string;
  entrySha256: string;
  revision: number;
  targetId?: string;
};
type GitImportSelection = {
  requestId: string;
  repository: string;
  commit: string;
  path: string;
  title?: string;
  url?: string;
  target?: { resourceId: string; expectedRevision: number; expectedDigest: string };
};
type GitImportPreview = {
  workspaceRoot: string;
  repositoryRoot: string;
  requestId: string;
  previous: {
    id: string;
    revision: number;
    digest: string;
    commit: string;
    bundleDigest: string;
  } | null;
  proposedRevision: number;
  resource: Pick<Resource, 'name' | 'description' | 'content' | 'skillName' | 'skillFiles'> & {
    gitSkillSource: GitSkillSource;
  };
  files: { path: string; sizeBytes: number; sha256: string }[];
  previewDigest: string;
  applied: false;
  installed: false;
  executed: false;
};
type Resource = {
  id: string;
  type: ResourceType;
  name: string;
  description: string;
  owner: string;
  ownerMemberId: string | null;
  defaultUse: ResourceUse;
  tags: string[];
  reviewDueAt: string | null;
  skillName: string | null;
  skillFiles?: SkillAttachment[];
  gitSkillSource?: GitSkillSource;
  collectionMembers?: CollectionMember[];
  content: string;
  url: string;
  projectIds: string[];
  status: 'active' | 'archived';
  revision: number;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string };
};
type ResourceSummary = Omit<Resource, 'content' | 'skillFiles' | 'gitSkillSource'> & {
  digest: string;
  contentBytes: number;
  hasContent: boolean;
  canEdit: boolean;
};
type Catalog = {
  projects: Project[];
  resources: ResourceSummary[];
  resourceCount: number;
  resourcesNext: string | null;
  actor: { id: string; name: string; role: string };
  /** The space that owns every project in this answer. */
  scope?: { mode: 'local' | 'team'; name: string };
  capabilities: { canManage: boolean; canAddCreatedWork?: boolean; canCreateResources: boolean };
};
type Source = { id: string; name?: string; kind?: string; path?: string; url?: string };
type Work = {
  id: string;
  title?: string;
  name?: string;
  state?: string;
  status?: string;
  kind?: string;
  updatedAt?: string;
};
type Pending = {
  requestId: string;
  path: string;
  method: string;
  payload: Record<string, unknown>;
  draftKey?: string;
  draftSnapshot?: string;
  gitBinding?: GitImportBinding;
};
const types: Record<ResourceType, string> = {
  knowledge: '知识资料',
  skill: '技能',
  service: '服务入口',
  'workspace-definition': '工程定义',
  collection: '能力组合',
};
const uses: Record<ResourceUse, string> = {
  reference: '参考资料',
  requirement: '需求原文',
  method: '工作方法',
};
const effects: Record<ResourceType, string> = {
  knowledge: '阅读业务规则、接口契约或排障资料；明确采用后，以固定版本进入这次工作的资料。',
  skill:
    '把可复用的处理步骤导出为标准 SKILL.md 技能包，供本地 Codex 发现和选用。保存或下载不会自动安装、加载或执行。',
  service:
    '保存服务的公开入口与使用说明。账号认证、读写权限和实际工具连接仍由原系统及连接设置管理。',
  'workspace-definition':
    '保存完整工程配置 JSON。仅在本机显式预览并确认后整体应用，普通知识文档不会被当成配置。',
  collection: '引用已有知识、技能与服务；使用时明确选择条目并固定版本，不安装或执行。',
};
import { openTeamResourceContributions } from './team-resource-contributions.js';
const base = '/api/product';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '暂时无法完成，请稍后重试。';
}
function statusCode(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}
function safeHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
function textInput(value = '', placeholder = ''): HTMLInputElement {
  return el('input', { className: 'input', value, placeholder });
}
function textArea(value = '', rows = 5): HTMLTextAreaElement {
  return el('textarea', { className: 'input', value, rows });
}
function readable(text: string): HTMLElement {
  const node = el('div', { className: 'prose' }, text);
  node.style.whiteSpace = 'pre-wrap';
  return node;
}
function statusBadge(item: Project | Resource | ResourceSummary): HTMLElement {
  return badge(
    item.status === 'archived' ? '已归档' : '使用中',
    item.status === 'archived' ? 'neutral' : 'green',
  );
}
function externalLink(label: string, url: string): HTMLElement {
  const href = safeHref(url);
  return href
    ? el(
        'a',
        { className: 'button secondary', href, target: '_blank', rel: 'noopener noreferrer' },
        label,
      )
    : el('span', { className: 'muted' }, '链接不可用');
}
function updateQuery(values: Record<string, string>): void {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  history.replaceState(history.state, '', url);
}
function pendingKey(catalog: Catalog): string {
  return `catalog-pending:${catalog.actor.id}`;
}
function scopedDialog(ctx: ViewContext, title: string): ReturnType<typeof openDialog> {
  const dialog = openDialog(title);
  const close = () => dialog.close();
  ctx.signal.addEventListener('abort', close, { once: true });
  dialog.dialog.addEventListener('close', () => ctx.signal.removeEventListener('abort', close), {
    once: true,
  });
  return dialog;
}
const gitImportEndpoint = '/api/product/resources/git-import';
function validateResult(pending: Pending, result: any): void {
  const object = pending.path.includes('/resources') ? result?.resource : result?.project;
  const selected = /^\/api\/product\/(?:projects|resources)\/([a-f0-9-]{36})$/.exec(pending.path);
  if (
    !object ||
    !/^[a-f0-9-]{36}$/.test(object.id) ||
    !Number.isSafeInteger(object.revision) ||
    object.revision < 1 ||
    (selected && object.id !== selected[1]) ||
    (Number.isSafeInteger(pending.payload.expectedRevision) &&
      object.revision !== Number(pending.payload.expectedRevision) + 1)
  )
    throw new Error('保存回执尚未与本次修改对应，请核对结果。');
  if (pending.path === gitImportEndpoint + '/apply') {
    const binding = pending.gitBinding,
      source = object.gitSkillSource;
    if (
      !binding ||
      !source ||
      source.kind !== 'git' ||
      source.commit !== binding.commit ||
      source.path !== binding.path ||
      source.bundleDigest !== binding.bundleDigest ||
      source.entrySha256 !== binding.entrySha256 ||
      object.revision !== binding.revision ||
      (binding.targetId && object.id !== binding.targetId)
    )
      throw new Error('Git 导入回执与已核对的来源版本不一致，请查询原提交。');
  }
}

const catalogStorageIssue = '本机无法保留提交状态，本次尚未发送。请启用浏览器存储后重试。';
const samePending = (left: Pending | null, right: Pending) =>
  JSON.stringify(left) === JSON.stringify(right);

function rejectedBeforeCommit(error: unknown): boolean {
  const status = statusCode(error);
  const code = (error as any)?.data?.error?.code;
  return (
    (status === 400 && ['invalid_request', 'invalid_skill'].includes(code)) ||
    (status === 413 && code === 'too_large') ||
    (status === 404 && code === 'not_found') ||
    (status === 409 && ['conflict', 'invalid_binding', 'assignment_conflict'].includes(code))
  );
}

async function clearPending(catalog: Catalog, pending: Pending, completed = false): Promise<void> {
  const key = pendingKey(catalog);
  await coordinateDraft(
    key,
    () => {
      const retained = readDraft<Pending>(key);
      if (!retained) return;
      if (!samePending(retained, pending))
        throw new Error('另一页面更新了待核对记录，请刷新后核对原保存。');
      if (
        completed &&
        pending.draftKey &&
        pending.draftSnapshot !== undefined &&
        readDraft(pending.draftKey) !== null &&
        JSON.stringify(readDraft(pending.draftKey)) === pending.draftSnapshot
      ) {
        clearDraft(pending.draftKey);
        if (JSON.stringify(readDraft(pending.draftKey)) === pending.draftSnapshot)
          throw new Error('保存已完成，但本机草稿尚未清除。恢复浏览器存储后可再次核对。');
      }
      clearDraft(key);
      if (readDraft(key)) throw new Error('保存状态尚未在本机更新，请恢复浏览器存储后继续核对。');
    },
    '本机无法更新原保存状态，请恢复浏览器存储后继续核对。',
  );
}

async function mutate(
  ctx: ViewContext,
  catalog: Catalog,
  path: string,
  method: string,
  payload: Record<string, unknown>,
  draftKey?: string,
  draftSnapshot?: string,
  reservation?: { requestId: string; gitBinding: GitImportBinding },
): Promise<any> {
  if (ctx.signal.aborted) throw new Error('页面已经变化，请重新打开编辑器。');
  const pending: Pending = {
    requestId: reservation?.requestId ?? requestId(),
    path,
    method,
    payload,
    ...(draftKey ? { draftKey } : {}),
    ...(reservation ? { gitBinding: reservation.gitBinding } : {}),
  };
  await coordinateDraft(
    pendingKey(catalog),
    () => {
      if (ctx.signal.aborted) throw new Error('页面已经变化，请重新打开编辑器。');
      if (readDraft<Pending>(pendingKey(catalog)))
        throw new Error('上一次保存的结果尚未确认，请先核对原保存。');
      if (draftKey) {
        const retained = JSON.stringify(readDraft(draftKey));
        if (draftSnapshot !== undefined && retained !== draftSnapshot)
          throw new Error('另一页面更新了编辑草稿，本次尚未发送。请重新核对。');
        pending.draftSnapshot = retained;
      }
      saveDraft(pendingKey(catalog), pending);
      if (!samePending(readDraft<Pending>(pendingKey(catalog)), pending))
        throw new Error(catalogStorageIssue);
    },
    catalogStorageIssue,
  );
  try {
    const result = await api(path, {
      method,
      body: JSON.stringify({ ...payload, requestId: pending.requestId }),
    });
    validateResult(pending, result);
    await clearPending(catalog, pending, true);
    return result;
  } catch (error) {
    if (rejectedBeforeCommit(error)) await clearPending(catalog, pending);
    throw error;
  }
}

function pendingPanel(ctx: ViewContext, catalog: Catalog): HTMLElement | undefined {
  const pending = readDraft<Pending>(pendingKey(catalog));
  if (!pending) return undefined;
  if (
    !/^[a-f0-9-]{36}$/.test(pending.requestId) ||
    (!/^\/api\/product\/(?:projects|resources|assignments)(?:\/[a-f0-9-]{36})?$/.test(
      pending.path,
    ) &&
      !(
        ctx.mode === 'local' &&
        pending.path === gitImportEndpoint + '/apply' &&
        pending.method === 'POST' &&
        pending.gitBinding
      )) ||
    !['POST', 'PATCH'].includes(pending.method) ||
    !pending.payload ||
    typeof pending.payload !== 'object'
  )
    return el(
      'section',
      { className: 'panel error' },
      '本机有一条无法读取的待核对提交。请保留当前记录并联系维护者核对。',
    );
  const message = el(
    'p',
    { className: 'status', role: 'status' },
    '上一次保存尚未确认。已发送内容保持不变，请先核对原保存，再继续编辑。',
  );
  const current = () => {
    if (!samePending(readDraft<Pending>(pendingKey(catalog)), pending))
      throw new Error('待核对记录已被另一页面更新，请刷新后继续。');
  };
  const retry = button(
    '重试原保存',
    async () => {
      if (ctx.signal.aborted) return;
      retry.disabled = true;
      check.disabled = true;
      try {
        current();
        const result = await api(pending.path, {
          method: pending.method,
          body: JSON.stringify({ ...pending.payload, requestId: pending.requestId }),
        });
        validateResult(pending, result);
        await clearPending(catalog, pending, true);
        if (!ctx.signal.aborted) {
          notify('原保存已确认。', 'success');
          ctx.refresh();
        }
      } catch (error) {
        message.textContent = errorText(error);
        if (rejectedBeforeCommit(error)) {
          await clearPending(catalog, pending);
          if (!ctx.signal.aborted) {
            notify(errorText(error) + ' 草稿仍保留，请查看最新内容后继续编辑。', 'error');
            ctx.refresh();
          }
        }
      } finally {
        retry.disabled = false;
        check.disabled = false;
      }
    },
    'button secondary',
  );
  retry.hidden = true;
  const check = button(
    '核对保存结果',
    async () => {
      if (ctx.signal.aborted) return;
      check.disabled = true;
      retry.disabled = true;
      try {
        current();
        const receipt = await api<any>(
          `${base}/requests/${encodeURIComponent(pending.requestId)}`,
          { signal: ctx.signal },
        );
        if (receipt?.state === 'not_committed') {
          message.textContent =
            '已确认原保存尚未提交。可以重试同一项保存，原内容和提交标识会保持不变。';
          retry.hidden = false;
          return;
        }
        if (receipt?.state !== 'committed' || !receipt.result)
          throw new Error('保存结果尚未确认，请保留当前草稿并再次核对。');
        validateResult(pending, receipt.result);
        await clearPending(catalog, pending, true);
        if (!ctx.signal.aborted) {
          notify('已确认保存结果。', 'success');
          ctx.refresh();
        }
      } catch (error) {
        message.textContent =
          statusCode(error) === 404
            ? '暂未查到保存记录。可以稍后继续核对，或使用原提交标识重试同一项保存。'
            : errorText(error);
        if (statusCode(error) === 404) retry.hidden = false;
      } finally {
        check.disabled = false;
        retry.disabled = false;
      }
    },
    'button secondary',
  );
  return el(
    'section',
    { className: 'panel stack', 'aria-label': '项目与资料保存核对' },
    message,
    el('div', { className: 'actions' }, check, retry),
  );
}

function checkboxGroup(
  items: { id: string; label: string }[],
  selected: string[],
): { node: HTMLElement; values: () => string[] } {
  const inputs = items.map((item) => ({
    id: item.id,
    input: el('input', { type: 'checkbox', checked: selected.includes(item.id) }),
    label: item.label,
  }));
  const node = el(
    'div',
    { className: 'stack' },
    ...inputs.map((item) =>
      el('label', { className: 'actions' }, item.input, el('span', null, item.label)),
    ),
  );
  return { node, values: () => inputs.filter((item) => item.input.checked).map((item) => item.id) };
}

async function historyDialog(
  ctx: ViewContext,
  kind: 'projects' | 'resources',
  item: Project | Resource,
): Promise<void> {
  const dialog = scopedDialog(ctx, `${item.name} · 更新记录`);
  const state = el('p', { className: 'muted', role: 'status' }, '正在读取更新记录…');
  dialog.body.append(state);
  dialog.footer.append(button('关闭', dialog.close, 'button secondary'));
  let before: number | null = null;
  let loaded = 0;
  const load = async () => {
    more.disabled = true;
    try {
      const history = await api<{
        items: (Project | Resource)[];
        nextBeforeRevision?: number | null;
      }>(
        `${base}/${kind}/${encodeURIComponent(item.id)}/history?limit=20${before ? '&beforeRevision=' + before : ''}`,
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted || !dialog.dialog.open) return;
      loaded += history.items.length;
      before = history.nextBeforeRevision ?? null;
      state.textContent = `已加载 ${loaded} 个版本`;
      more.hidden = !before;
      for (const version of history.items) {
        const details = el(
          'details',
          { className: 'panel resource-history' },
          el('summary', null, `版本 ${version.revision} · ${formatDate(version.updatedAt)}`),
          el('h3', null, version.name),
          readable(version.description),
          el(
            'p',
            { className: 'muted' },
            version.owner ? `维护者：${version.owner}` : '未指定维护者',
          ),
          statusBadge(version),
        );
        if (kind === 'projects') {
          const project = version as Project;
          details.append(
            el('h4', {}, '代码仓库'),
            ...(project.repositories?.length
              ? project.repositories.map((repository) =>
                  el(
                    'div',
                    { className: 'stack' },
                    el('strong', {}, repository.name),
                    el('code', { className: 'repository-url' }, repository.url),
                    el('p', {}, '默认分支：' + (repository.defaultBranch || '未指定')),
                    readable(repository.description || '未填写仓库用途'),
                  ),
                )
              : [el('p', { className: 'muted' }, '该版本未登记仓库')]),
            el('h4', {}, '工作约定'),
            readable(project.workingAgreement || '该版本未填写工作约定'),
            el('h4', {}, '默认验收要求'),
            project.acceptanceCriteria?.length
              ? el(
                  'ol',
                  {},
                  project.acceptanceCriteria.map((criterion) => el('li', {}, criterion)),
                )
              : el('p', { className: 'muted' }, '该版本未设置默认验收要求'),
          );
        }
        if ('content' in version && version.content)
          details.append(renderMarkdown(version.content));
        if ('url' in version && version.url) details.append(externalLink('查看来源', version.url));
        dialog.body.append(details);
      }
      if (!history.items.length)
        dialog.body.append(emptyState('还没有更新记录', '后续修改会保留版本，便于核对。'));
    } catch (error) {
      state.className = 'error';
      state.textContent = errorText(error);
    } finally {
      more.disabled = false;
    }
  };
  const more = button('查看更早的版本', load, 'button secondary');
  dialog.footer.prepend(more);
  await load();
}

function editProject(
  ctx: ViewContext,
  catalog: Catalog,
  sources: Source[],
  item?: Project,
): Promise<void> {
  return openProjectEditor(
    ctx,
    catalog,
    sources,
    item,
    (view, _scope, path, method, payload, key, snapshot) =>
      mutate(view, catalog, path, method, payload, key, snapshot),
    'overview',
    () => pendingPanel(ctx, catalog),
  );
}

function editResource(
  ctx: ViewContext,
  catalog: Catalog,
  item?: Resource,
  defaultProject?: string,
): void {
  if (item?.type === 'collection') {
    openCollectionEditor(ctx, catalog, item);
    return;
  }
  const key = `resource-editor:${catalog.actor.id}:${item?.id ?? `new:${defaultProject ?? ''}`}`;
  const draft = readDraft<{
    revision?: number;
    name: string;
    description: string;
    owner: string;
    ownerMemberId?: string | null;
    defaultUse?: Resource['defaultUse'];
    tags?: string[];
    reviewDueAt?: string | null;
    skillName?: string | null;
    skillFiles?: SkillAttachment[];
    type: Resource['type'];
    content: string;
    url: string;
    projectIds: string[];
  }>(key);
  const values = draft ??
    item ?? {
      name: '',
      description: '',
      owner: catalog.actor.name,
      ownerMemberId: null,
      defaultUse: 'reference' as const,
      tags: [],
      reviewDueAt: null,
      skillName: null,
      skillFiles: undefined,
      type: 'knowledge' as const,
      content: '',
      url: '',
      projectIds: defaultProject ? [defaultProject] : [],
    };
  const local = (catalog.scope?.mode ?? ctx.mode) === 'local';
  const spaceName = catalog.scope?.name || (local ? '本机空间' : '当前团队');
  const imported = Boolean(item?.gitSkillSource);
  const dialog = scopedDialog(ctx, item ? '编辑资源' : local ? '添加本机资源' : '添加团队资源');
  const name = textInput(values.name, '简明说明这份资料的用途');
  name.required = true;
  name.maxLength = 160;
  const type = el(
    'select',
    { className: 'input' },
    ...Object.entries(types)
      .filter(([value]) => value !== 'collection')
      .map(([value, title]) => el('option', { value, selected: values.type === value }, title)),
  );
  const description = textArea(imported ? item!.description : values.description, 3);
  description.maxLength = 8192;
  const owner = textInput(values.owner, '维护者');
  owner.maxLength = 160;
  const url = textInput(values.url, 'https://');
  url.type = 'url';
  const content = textArea(imported ? item!.content : values.content, 12);
  content.maxLength = 49152;
  const use = el(
    'select',
    { className: 'input' },
    ...Object.entries(uses).map(([value, label]) => el('option', { value }, label)),
  );
  use.value = values.defaultUse || (values.type === 'skill' ? 'method' : 'reference');
  const tags = textInput((values.tags || []).join('，'), '例如：发券、限流、接口契约');
  const review = textInput(values.reviewDueAt?.slice(0, 10) || '');
  review.type = 'date';
  const skillName = textInput(
    (imported ? item!.skillName : values.skillName) || '',
    '例如：coupon-troubleshooting',
  );
  skillName.pattern = '[a-z0-9]+(?:-[a-z0-9]+)*';
  skillName.maxLength = 64;
  const member = el('select', { className: 'input' }, el('option', { value: '' }, '由作者维护'));
  if (values.ownerMemberId)
    member.append(el('option', { value: values.ownerMemberId }, values.owner || '原指定维护者'));
  member.value = values.ownerMemberId || '';
  const memberNote = el(
    'p',
    { className: 'muted' },
    local ? '维护者说明用于查找资料。' : '作者、指定维护者和团队管理员可以维护此资源。',
  );
  const typeHint = el('p', { className: 'notice resource-kind-hint' });
  const contentHint = el('p', { className: 'muted' });
  const skillField = field(
    '技能目录名',
    skillName,
    '下载包使用此目录名。仅小写字母、数字和单连字符；包内为标准 SKILL.md。',
  );
  let skillFiles: SkillAttachment[] | undefined = values.skillFiles?.map((file) => ({ ...file }));
  let attachmentBusy = false;
  const attachmentPath = textInput('', '例如 references/guide.md');
  attachmentPath.maxLength = 240;
  const attachmentFile = el('input', {
    type: 'file',
    className: 'input',
    'aria-label': '选择技能辅助文件',
  });
  const attachmentList = el('div', { className: 'stack', 'aria-label': '技能辅助文件清单' });
  const attachmentNotice = el('p', { className: 'muted', role: 'status' });
  const attachmentSize = (file: SkillAttachment) => atob(file.dataBase64).length;
  const paintAttachments = () => {
    const files = skillFiles ?? [];
    attachmentList.replaceChildren(
      el(
        'p',
        { className: 'muted' },
        files.length +
          ' 个辅助文件 · ' +
          files.reduce((sum, file) => sum + attachmentSize(file), 0) +
          ' 字节',
      ),
      ...files.map((file) =>
        el(
          'div',
          { className: 'actions' },
          el('code', {}, file.path),
          el('span', { className: 'muted' }, attachmentSize(file) + ' 字节'),
          button(
            '移除 ' + file.path,
            () => {
              if (attachmentBusy || saving) return;
              skillFiles = (skillFiles ?? []).filter((item) => item.path !== file.path);
              paintAttachments();
              keep();
            },
            'button quiet',
          ),
        ),
      ),
    );
  };
  const addAttachment = button(
    '添加或替换文件',
    async () => {
      if (attachmentBusy || saving || type.value !== 'skill') return;
      const file = attachmentFile.files?.[0];
      const path = attachmentPath.value.trim();
      if (!file || !path || file.size > 64 * 1024) {
        attachmentNotice.textContent = '请选择不超过 64 KiB 的文件，并填写包内相对路径。';
        return;
      }
      if (
        path.length > 240 ||
        path.split('/').length > 12 ||
        path
          .split('/')
          .some(
            (part) =>
              !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/.test(part) ||
              part.endsWith('.') ||
              /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part) ||
              ['node_modules', '__pycache__'].includes(part.toLowerCase()),
          ) ||
        path.split('/')[0]?.toLowerCase() === 'skill.md'
      ) {
        attachmentNotice.textContent =
          '使用安全的相对文件路径；不能覆盖 SKILL.md，也不能使用绝对路径或 ..。';
        return;
      }
      const existing = (skillFiles ?? []).filter((item) => item.path !== path);
      if (
        existing.length >= 64 ||
        existing.reduce((sum, item) => sum + attachmentSize(item), 0) + file.size > 96 * 1024
      ) {
        attachmentNotice.textContent = '最多 64 个辅助文件，合计不超过 96 KiB。';
        return;
      }
      const components = path.split('/');
      if (
        existing.some((item) => {
          const other = item.path.split('/');
          const common = Math.min(components.length, other.length);
          for (let i = 0; i < common; i++) {
            if (components[i]!.toLowerCase() !== other[i]!.toLowerCase()) return false;
            if (components[i] !== other[i]) return true;
          }
          return true;
        })
      ) {
        attachmentNotice.textContent = '文件路径与已有文件存在大小写或目录冲突。';
        return;
      }
      attachmentBusy = true;
      updateSave();
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (ctx.signal.aborted || !dialog.dialog.open) return;
        if (bytes.length !== file.size) throw new Error('文件读取长度发生变化，请重新选择。');
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        skillFiles = [...existing, { path, dataBase64: btoa(binary) }].sort((a, b) =>
          a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
        );
        attachmentFile.value = '';
        attachmentPath.value = '';
        paintAttachments();
        await keep();
        attachmentNotice.textContent = '已准备 ' + path + '。保存资源时才会提交；未执行任何文件。';
      } catch (error) {
        attachmentNotice.textContent = errorText(error);
      } finally {
        attachmentBusy = false;
        if (!ctx.signal.aborted && dialog.dialog.open) updateSave();
      }
    },
    'button secondary',
  );
  attachmentFile.addEventListener('change', () => {
    const file = attachmentFile.files?.[0];
    if (file && !attachmentPath.value) attachmentPath.value = 'references/' + file.name;
  });
  const attachmentField = el(
    'section',
    { className: 'stack', 'aria-label': '技能辅助文件' },
    el('h4', {}, '辅助文件（可选）'),
    el(
      'p',
      { className: 'muted' },
      '可添加 references、scripts、assets 等包内文件。文件会随资源版本保存和分发，脚本不会自动执行。不要添加密钥或私有资料。',
    ),
    attachmentList,
    field('包内路径', attachmentPath),
    field('文件', attachmentFile),
    el('div', { className: 'actions' }, addAttachment),
    attachmentNotice,
  );
  paintAttachments();
  const useField = field(
    '默认采用方式',
    use,
    '在具体工作采用时仍可调整。需求原文不会自动成为验收约定；方法文本不会安装或执行工具。',
  );
  const outline = button(
    '插入写作提纲',
    () => {
      if (content.value.trim()) return;
      const templates: Partial<Record<Resource['type'], string>> = {
        knowledge: '# 使用说明\n\n## 适用范围\n\n## 核心内容\n\n## 示例与边界\n',
        skill:
          '## 适用场景\n\n## 操作步骤\n\n1. 核对输入与前置条件。\n2. 按步骤处理并记录证据。\n\n## 交付检查\n',
        service: '## 访问条件\n\n## 常用操作\n\n## 限制与支持方式\n',
      };
      content.value = templates[type.value as Resource['type']] || '';
      paintType();
      keep();
      content.focus();
    },
    'button secondary',
  );
  const paintType = () => {
    const kind = type.value as Resource['type'];
    typeHint.textContent = effects[kind];
    skillField.hidden = kind !== 'skill';
    attachmentField.hidden = imported || kind !== 'skill';
    skillName.required = kind === 'skill';
    description.required = kind === 'skill';
    description.maxLength = kind === 'skill' ? 1024 : 8192;
    url.required = kind === 'service';
    content.required = kind === 'skill' || kind === 'workspace-definition';
    useField.hidden = kind === 'workspace-definition';
    outline.hidden = kind === 'workspace-definition';
    outline.disabled = imported || Boolean(content.value.trim());
    content.placeholder =
      kind === 'workspace-definition'
        ? '粘贴完整工程定义 JSON；只有此类型可预览替换本机工程配置。'
        : kind === 'skill'
          ? '填写技能指令正文；名称和使用时机由上方字段生成 SKILL.md 头部。可在下方添加指令所引用的辅助文件。'
          : kind === 'service'
            ? '可选：说明访问条件、操作步骤和联系途径。账号与密钥应在对应系统或连接设置中管理。'
            : '支持 Markdown 标题、表格和代码块。仅填链接时，clinx 不会读取远端正文。';
    contentHint.textContent =
      kind === 'skill'
        ? '“解决什么问题”会成为技能的触发说明。下载后需放入 Codex 技能目录；保存与下载都不代表已加载。'
        : kind === 'service'
          ? '服务入口供人打开。此目录不会替你登录，也不会把链接变成可调用工具。'
          : kind === 'workspace-definition'
            ? '保存时校验工程定义结构；应用前仍会展示整体配置差异并要求明确确认。'
            : '正文与使用说明将随你选定的版本保留；外部链接仅作为来源引用。';
  };
  type.addEventListener('change', () => {
    if (type.value === 'skill') use.value = 'method';
    else if (type.value === 'workspace-definition') use.value = 'reference';
    paintType();
  });
  content.addEventListener('input', paintType);
  // Project scope groups resources within their owning space; it does not grant or restrict access.
  const scoped = checkboxGroup(
    catalog.projects
      .filter((project) => project.status === 'active' || values.projectIds.includes(project.id))
      .map((project) => ({ id: project.id, label: project.name })),
    values.projectIds,
  );
  let scopeChoice: 'team' | 'projects' = values.projectIds.length ? 'projects' : 'team';
  const scopedField = el('div', { className: 'stack' }, scoped.node);
  const scopeHint = el('p', { className: 'muted' });
  const scopeOption = (value: 'team' | 'projects', title: string, detail: string) => {
    const input = el('input', {
      type: 'radio',
      name: 'resource-scope',
      value,
      checked: scopeChoice === value,
    });
    input.addEventListener('change', () => {
      if (!input.checked) return;
      scopeChoice = value;
      paintScope();
      keep();
    });
    return el(
      'label',
      { className: 'scope-option' },
      input,
      el('span', {}, el('strong', {}, title), el('small', {}, detail)),
    );
  };
  const teamOption = scopeOption(
    'team',
    local ? '本机通用' : '团队通用',
    local ? '在当前本机空间的所有项目资料页显示。' : '在当前团队的所有项目资料页显示。',
  );
  const projectOption = scopeOption(
    'projects',
    '指定项目',
    '在选中项目的资料页显示，仍保留在当前空间的资源目录中。',
  );
  function paintScope() {
    scopedField.hidden = scopeChoice !== 'projects';
    scoped.node.hidden = scopeChoice !== 'projects';
    scopeHint.textContent =
      scopeChoice === 'team'
        ? '适用于当前空间的全部项目。'
        : scoped.values().length
          ? '适用项目只决定资料的整理位置，不改变成员访问权限。'
          : '请至少选择一个项目，否则这份资料没有归属。';
  }
  scoped.node.addEventListener('change', paintScope);
  paintScope();
  if (imported) {
    type.value = 'skill';
    type.disabled = true;
    description.readOnly = true;
    content.readOnly = true;
    skillName.readOnly = true;
    attachmentField.hidden = true;
    outline.hidden = true;
  }
  const form = el(
    'form',
    { className: 'stack resource-editor' },
    el(
      'p',
      { className: 'muted' },
      local
        ? '保存到当前本机空间；此处保存不会发布到团队。'
        : '保存到“' + spaceName + '”。适用项目用于整理资料，不改变成员访问权限。',
    ),
    el(
      'section',
      { className: 'resource-editor-section stack' },
      el('h3', {}, '内容与用途'),
      imported
        ? el(
            'p',
            { className: 'notice' },
            '此技能由固定 Git 版本维护。技能标识、触发说明、正文、原始头部和辅助文件只能通过导入新提交更新；这里仅保存目录维护信息。',
          )
        : null,
      el('div', { className: 'form-grid' }, field('名称', name), field('资源类型', type)),
      typeHint,
      field('解决什么问题', description, '写清适用场景与必要条件；采用时会随固定版本保留。'),
      skillField,
      field('内容与使用说明', content),
      contentHint,
      attachmentField,
      el('div', { className: 'actions' }, outline),
      field('来源或使用入口', url, '仅接受 HTTP(S) 链接。保存链接不会自动读取内容。'),
      useField,
    ),
    el(
      'section',
      { className: 'resource-editor-section stack' },
      el('h3', {}, '在哪里找到它'),
      el(
        'div',
        { className: 'field' },
        el('span', { className: 'field-label' }, '适用范围'),
        el('div', { className: 'stack' }, teamOption, projectOption),
        scopeHint,
      ),
      el('div', { className: 'scope-projects' }, scoped.node),
      field(
        '标签',
        tags,
        '最多 12 个，每个不超过 32 字；用逗号分隔。可按业务主题、错误码或使用场景查找。',
      ),
    ),
    el(
      'details',
      { className: 'resource-editor-section stack' },
      el('summary', {}, '维护与复核（可选）'),
      field('维护者', local ? owner : member),
      memberNote,
      field(
        '建议复核日期',
        review,
        '到期仅提示维护者检查内容；不会把资料标记为已验证，也不会改动已有工作的版本。',
      ),
    ),
  );
  paintType();
  const state = el('p', { className: 'status', role: 'status' });
  const save = button(item ? '保存修改' : '添加资源', () => form.requestSubmit(), 'button primary');
  let acceptedRevision = draft?.revision ?? item?.revision;
  let conflicted = false;
  let saving = false;
  let observedDraft = JSON.stringify(draft ?? null);
  let inputWrites = Promise.resolve();
  let inputError: unknown = null;
  const scopeProjects = () => (scopeChoice === 'projects' ? scoped.values() : []);
  const currentValues = () => ({
    revision: acceptedRevision,
    name: name.value,
    type: type.value,
    description: description.value,
    owner: local
      ? owner.value
      : member.value
        ? member.value === values.ownerMemberId
          ? values.owner
          : member.selectedOptions[0]?.textContent || ''
        : '',
    ownerMemberId: local ? null : member.value || null,
    defaultUse: use.value as Resource['defaultUse'],
    tags: [
      ...new Set(
        tags.value
          .split(/[,，\n]/)
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ],
    reviewDueAt: review.value ? review.value + 'T00:00:00.000Z' : null,
    skillName: type.value === 'skill' ? skillName.value.trim() : null,
    skillFiles: type.value === 'skill' ? skillFiles : skillFiles === undefined ? undefined : [],
    content: content.value,
    url: url.value,
    projectIds: scopeProjects(),
  });
  const keep = () => {
    const next = currentValues();
    inputWrites = inputWrites
      .then(() =>
        coordinateDraft(
          pendingKey(catalog),
          () => {
            if (JSON.stringify(readDraft(key) ?? null) !== observedDraft)
              throw new Error('另一页面更新了资源草稿，请保留当前输入并重新核对。');
            saveDraft(key, next);
            if (JSON.stringify(readDraft(key)) !== JSON.stringify(next))
              throw new Error('浏览器无法保留资源草稿，请恢复本机存储后重试。');
            observedDraft = JSON.stringify(next);
          },
          '浏览器无法保留资源草稿，请恢复本机存储后重试。',
        ),
      )
      .then(() => {
        inputError = null;
      })
      .catch((error: unknown) => {
        inputError = error;
        state.textContent = errorText(error) + ' 输入仍保留在当前页面。';
      });
    return inputWrites;
  };
  const recoveryHost = el('div', { className: 'stack', hidden: true });
  const revealSaveStatus = () => {
    requestAnimationFrame(() => {
      if (saving || ctx.signal.aborted || !dialog.dialog.open || !dialog.dialog.isConnected) return;
      const activeDialog = document.activeElement?.closest('dialog');
      if (activeDialog && activeDialog !== dialog.dialog) return;
      const notice = recoveryHost.hidden ? state : recoveryHost;
      const action = recoveryHost.hidden
        ? null
        : recoveryHost.querySelector<HTMLButtonElement>('button:not(:disabled)');
      notice.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const focus = action || notice;
      if (!action) focus.tabIndex = -1;
      focus.focus({ preventScroll: true });
    });
  };
  const frozenControls = new Map<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement,
    boolean
  >();
  const updateSave = () => {
    const pending = Boolean(readDraft(pendingKey(catalog)));
    const frozen = saving || pending || attachmentBusy;
    for (const control of form.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
    >('input, textarea, select, button')) {
      if (recoveryHost.contains(control)) continue;
      if (frozen) {
        if (!frozenControls.has(control)) frozenControls.set(control, control.disabled);
        control.disabled = true;
      } else if (frozenControls.has(control)) {
        control.disabled = frozenControls.get(control)!;
        frozenControls.delete(control);
      }
    }
    save.disabled =
      frozen || conflicted || (item !== undefined && acceptedRevision !== item.revision);
    const panel = pending && !saving ? pendingPanel(ctx, catalog) : undefined;
    recoveryHost.replaceChildren(...(panel ? [panel] : []));
    recoveryHost.hidden = !panel;
  };
  form.addEventListener('input', keep);
  form.addEventListener('change', keep);
  if (item && acceptedRevision !== item.revision) {
    save.disabled = true;
    state.textContent = '资源已有新版本。请比较当前内容与你的草稿，再继续编辑。';
    form.append(
      el(
        'details',
        { className: 'panel' },
        el('summary', null, '查看服务器当前内容'),
        el('strong', null, item.name),
        readable(item.description),
        readable(item.content),
      ),
      button(
        '已核对，基于当前版本继续编辑',
        () => {
          acceptedRevision = item.revision;
          keep();
          updateSave();
          state.textContent = '草稿已保留，请检查后保存。';
        },
        'button secondary',
      ),
    );
  }
  form.append(state, recoveryHost);
  dialog.body.append(form);
  dialog.footer.append(button('稍后继续', dialog.close, 'button secondary'), save);
  updateSave();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity() || save.disabled) return;
    if (!content.value.trim() && !url.value.trim()) {
      state.className = 'error';
      state.textContent = '请填写内容或提供有效链接。';
      revealSaveStatus();
      return;
    }
    if (url.value.trim() && !safeHref(url.value.trim())) {
      state.className = 'error';
      state.textContent = '请使用不含用户名或密码的 HTTP(S) 链接。';
      revealSaveStatus();
      return;
    }
    if (new TextEncoder().encode(content.value).length > 49152) {
      state.className = 'error';
      state.textContent = '正文过长，请精简为 48 KiB 以内，或使用原文链接。';
      revealSaveStatus();
      return;
    }
    if (scopeChoice === 'projects' && !scoped.values().length) {
      state.className = 'error';
      state.textContent = '选择「指定项目」时，至少要选一个项目。';
      revealSaveStatus();
      return;
    }
    const value = currentValues();
    if (value.tags.length > 12 || value.tags.some((tag) => tag.length > 32)) {
      state.className = 'error';
      state.textContent = '标签最多 12 个，每个不超过 32 字。';
      revealSaveStatus();
      return;
    }
    if (type.value === 'workspace-definition') {
      try {
        JSON.parse(content.value);
      } catch {
        state.className = 'error';
        state.textContent = '工程定义必须是有效 JSON；结构会在保存时继续核对。';
        revealSaveStatus();
        return;
      }
    }
    saving = true;
    updateSave();
    state.className = 'status';
    state.textContent = '正在保存…';
    const resource = {
      name: value.name.trim(),
      type: value.type,
      description: value.description.trim(),
      owner: value.owner.trim(),
      ownerMemberId: value.ownerMemberId,
      defaultUse: value.defaultUse,
      tags: value.tags,
      reviewDueAt: value.reviewDueAt,
      skillName: value.skillName,
      content: value.content,
      ...(value.skillFiles === undefined ? {} : { skillFiles: value.skillFiles }),
      url: value.url.trim(),
      projectIds: value.projectIds,
    };
    try {
      await keep();
      if (inputError) throw inputError;
      const result = item
        ? await mutate(
            ctx,
            catalog,
            `${base}/resources/${encodeURIComponent(item.id)}`,
            'PATCH',
            {
              expectedRevision: acceptedRevision,
              changes: imported
                ? {
                    name: resource.name,
                    owner: resource.owner,
                    ownerMemberId: resource.ownerMemberId,
                    defaultUse: resource.defaultUse,
                    tags: resource.tags,
                    reviewDueAt: resource.reviewDueAt,
                    url: resource.url,
                    projectIds: resource.projectIds,
                  }
                : resource,
            },
            key,
            observedDraft,
          )
        : await mutate(ctx, catalog, `${base}/resources`, 'POST', { resource }, key, observedDraft);
      if (!ctx.signal.aborted) {
        dialog.close();
        notify(item ? '资源已更新。' : '资源已添加。', 'success');
        ctx.navigate(`/app/resources/${encodeURIComponent(result.resource.id)}`);
        if (item) ctx.refresh();
      }
    } catch (error) {
      conflicted =
        Boolean(item) &&
        statusCode(error) === 409 &&
        (error as any)?.data?.error?.code === 'conflict';
      if (conflicted && item)
        form.append(
          el(
            'div',
            { className: 'notice warning stack' },
            el('p', {}, '资源已有更新。本次草稿保留，请先查看最新内容，再重新打开编辑并核对。'),
            button(
              '查看最新资源内容',
              () => {
                dialog.close();
                ctx.navigate('/app/resources/' + encodeURIComponent(item.id));
                ctx.refresh();
              },
              'button secondary',
            ),
          ),
        );
      state.className = 'error';
      state.textContent =
        errorText(error) +
        (inputError
          ? ' 输入仍保留在当前页面，请恢复浏览器存储后重试。'
          : readDraft(pendingKey(catalog))
            ? ' 已发送内容已保留，请在下方核对原保存。'
            : ' 草稿已保留，可以检查并修改后重试。');
      revealSaveStatus();
    } finally {
      saving = false;
      updateSave();
    }
  });
  if (!local) {
    void api<{ members: { id: string; name: string; status: string; role: string }[] }>(
      '/api/team/members',
      {
        signal: ctx.signal,
      },
    )
      .then((result) => {
        if (ctx.signal.aborted || !dialog.dialog.open) return;
        const selected = member.value;
        const current = member.selectedOptions[0]?.textContent || '';
        member.replaceChildren(el('option', { value: '' }, '由作者维护'));
        const eligible = result.members.filter(
          (person) => person.status === 'active' && person.role !== 'viewer',
        );
        for (const person of eligible)
          member.append(el('option', { value: person.id }, person.name));
        if (selected && !eligible.some((person) => person.id === selected))
          member.append(
            el('option', { value: selected, disabled: true }, current + '（当前不可重新指派）'),
          );
        member.value = selected;
      })
      .catch((error) => {
        if (!ctx.signal.aborted && dialog.dialog.open)
          memberNote.textContent = '成员列表暂时无法读取；原维护者选择保留。' + errorText(error);
      });
  }
  if (readDraft(pendingKey(catalog))) revealSaveStatus();
  else name.focus();
}

function changeStatus(
  ctx: ViewContext,
  catalog: Catalog,
  kind: 'projects' | 'resources',
  item: Project | Resource,
): void {
  const archived = item.status === 'archived';
  const dialog = scopedDialog(
    ctx,
    archived
      ? `恢复${kind === 'projects' ? '项目' : '资源'}`
      : `归档${kind === 'projects' ? '项目' : '资源'}`,
  );
  dialog.body.append(
    el(
      'p',
      null,
      archived
        ? `恢复“${item.name}”后，成员可以在使用中的列表找到它。`
        : `“${item.name}”将移入归档列表。已有工作、内容和历史记录会保留。`,
    ),
  );
  const state = el('p', { className: 'status', role: 'status' });
  dialog.body.append(state);
  const confirm = button(
    archived ? '恢复使用' : '归档',
    async () => {
      confirm.disabled = true;
      try {
        await mutate(ctx, catalog, `${base}/${kind}/${encodeURIComponent(item.id)}`, 'PATCH', {
          expectedRevision: item.revision,
          changes: { status: archived ? 'active' : 'archived' },
        });
        if (!ctx.signal.aborted) {
          dialog.close();
          notify(archived ? '已恢复。' : '已归档。', 'success');
          ctx.refresh();
        }
      } catch (error) {
        state.className = 'error';
        state.textContent = errorText(error);
        confirm.disabled = statusCode(error) === 409 || Boolean(readDraft(pendingKey(catalog)));
        if (statusCode(error) === 409)
          dialog.footer.append(
            button(
              '查看最新版本',
              () => {
                dialog.close();
                ctx.refresh();
              },
              'button secondary',
            ),
          );
      }
    },
    archived ? 'button primary' : 'button danger',
  );
  dialog.footer.append(button('取消', dialog.close, 'button secondary'), confirm);
}

function resourceCard(resource: ResourceSummary, catalog: Catalog, local: boolean): HTMLElement {
  const projects = resource.projectIds.map(
    (id) => catalog.projects.find((project) => project.id === id)?.name || '项目 ' + id.slice(0, 8),
  );
  const due = resource.reviewDueAt && new Date(resource.reviewDueAt).getTime() < Date.now();
  return el(
    'article',
    { className: 'card resource-card', 'data-resource-id': resource.id },
    el(
      'div',
      { className: 'resource-card-meta' },
      badge(types[resource.type], 'blue'),
      badge('第 ' + resource.revision + ' 版'),
      resource.status === 'archived' ? statusBadge(resource) : null,
    ),
    el('h3', {}, link(resource.name, '/app/resources/' + encodeURIComponent(resource.id))),
    el(
      'p',
      { className: 'resource-card-description' },
      resource.description || '查看内容与使用说明',
    ),
    el(
      'p',
      { className: 'resource-card-effect' },
      resource.type === 'skill'
        ? '下载标准 SKILL.md 技能包'
        : resource.type === 'service'
          ? '打开服务入口 · 访问权限由原系统确认'
          : resource.type === 'workspace-definition'
            ? '显式预览工程配置后应用'
            : resource.type === 'collection'
              ? '选择组合成员 · 一次核对并采用'
              : uses[resource.defaultUse] + ' · 明确采用后进入工作',
    ),
    el(
      'div',
      { className: 'resource-card-meta' },
      badge(
        resource.type === 'collection'
          ? '引用 ' + (resource.collectionMembers?.length ?? 0) + ' 项'
          : resource.hasContent
            ? '有可读正文'
            : '仅链接 · 未读取原文',
      ),
      ...resource.tags.map((tag) => badge(tag)),
    ),
    el(
      'p',
      { className: 'muted' },
      resource.projectIds.length
        ? '适用于 ' + projects.join('、')
        : local
          ? '本机通用'
          : '团队通用',
    ),
    el(
      'div',
      { className: 'resource-card-footer' },
      el('span', {}, resource.owner || resource.createdBy?.name || '由作者维护'),
      el('span', {}, '更新于 ' + formatDate(resource.updatedAt)),
      due ? badge('建议复核', 'amber') : null,
    ),
  );
}

function openCollectionEditor(ctx: ViewContext, catalog: Catalog, item?: Resource) {
  const dialog = scopedDialog(ctx, item ? '编辑能力组合' : '创建能力组合');
  const pending = pendingPanel(ctx, catalog);
  if (pending) {
    dialog.body.append(pending);
    return;
  }
  const name = textInput(item?.name ?? '', '例如 Java 服务研发');
  name.required = true;
  name.maxLength = 160;
  const description = textArea(item?.description ?? '', 3);
  description.maxLength = 8192;
  const owner = textInput(item?.owner ?? '', '维护者（本机）');
  owner.maxLength = 160;
  const tags = textInput((item?.tags ?? []).join('，'), '以逗号分隔');
  const review = textInput(item?.reviewDueAt?.slice(0, 10) ?? '');
  review.type = 'date';
  const members = new Map<string, CollectionMember>(
    (item?.collectionMembers ?? []).map((member) => [member.resourceId, { ...member }]),
  );
  const known = new Map(catalog.resources.map((resource) => [resource.id, resource]));
  const memberHost = el('div', { className: 'stack' });
  const search = textInput('', '查找目录中的已有资源');
  search.type = 'search';
  search.maxLength = 160;
  const results = el('div', { className: 'stack' });
  const state = el('p', { className: 'muted', role: 'status' });
  const queryStatus = el('p', { className: 'muted', role: 'status' });
  const recovery = el('div', { className: 'stack' });
  const projects = checkboxGroup(
    catalog.projects
      .filter((project) => project.status === 'active' || item?.projectIds.includes(project.id))
      .map((project) => ({ id: project.id, label: project.name })),
    item?.projectIds ?? [],
  );
  let after: string | null = null,
    appliedQuery = '',
    generation = 0,
    busy = false;
  const active = () => !ctx.signal.aborted && dialog.dialog.open;
  const useOptions = (resource?: ResourceSummary) =>
    Object.entries(uses).filter(
      ([use]) =>
        !resource || use === 'reference' || (resource.type !== 'service' && resource.hasContent),
    );
  const paint = () => {
    memberHost.replaceChildren(
      el('p', { className: 'muted' }, '已选择 ' + members.size + ' / 16 项'),
      ...[...members.values()].map((member) => {
        const resource = known.get(member.resourceId);
        const use = el(
          'select',
          { className: 'input', 'aria-label': (resource?.name ?? member.resourceId) + ' 采用用途' },
          ...useOptions(resource).map(([value, label]) => el('option', { value }, label)),
        );
        if (![...use.options].some((option) => option.value === member.useAs))
          use.append(el('option', { value: member.useAs }, uses[member.useAs] + '（需重新核对）'));
        use.value = member.useAs;
        use.disabled = busy;
        use.addEventListener('change', () => {
          member.useAs = use.value as ResourceUse;
        });
        const remove = button(
          '移除 ' + (resource?.name ?? member.resourceId.slice(0, 8)),
          () => {
            if (!busy) {
              members.delete(member.resourceId);
              paint();
            }
          },
          'button quiet',
        );
        remove.disabled = busy;
        return el(
          'section',
          { className: 'panel stack' },
          el('strong', {}, resource?.name ?? '已有资源 ' + member.resourceId),
          el(
            'p',
            { className: 'muted' },
            resource
              ? types[resource.type] + ' · ' + (resource.status === 'active' ? '使用中' : '已归档')
              : '未在当前列表中读取；保留原引用',
          ),
          el('div', { className: 'actions' }, use, remove),
        );
      }),
    );
    save.disabled = busy || !members.size || Boolean(readDraft(pendingKey(catalog)));
  };
  const load = async (reset: boolean) => {
    const ticket = ++generation;
    const q = reset ? search.value.trim() : appliedQuery;
    const params = new URLSearchParams({
      limit: '50',
      status: 'active',
      ...(q ? { q } : {}),
      ...(!reset && after ? { after } : {}),
    });
    find.disabled = true;
    more.disabled = true;
    try {
      const page = await api<{ items: ResourceSummary[]; next: string | null }>(
        '/api/product/resources?' + params,
        { signal: ctx.signal },
      );
      if (!active() || generation !== ticket) return;
      if (reset) results.replaceChildren();
      for (const resource of page.items) {
        known.set(resource.id, resource);
        if (resource.type === 'collection' || resource.type === 'workspace-definition') continue;
        const add = button(
          '添加 ' + resource.name,
          () => {
            if (busy || members.has(resource.id)) return;
            if (members.size >= 16) {
              state.textContent = '一个组合最多 16 项，请先移除不需要的条目。';
              return;
            }
            members.set(resource.id, {
              resourceId: resource.id,
              useAs:
                resource.type === 'service' || !resource.hasContent
                  ? 'reference'
                  : resource.defaultUse,
            });
            paint();
          },
          'button secondary',
        );
        results.append(
          el(
            'div',
            { className: 'panel stack' },
            el('strong', {}, resource.name),
            el(
              'p',
              { className: 'muted' },
              types[resource.type] + ' · ' + resource.description.slice(0, 240),
            ),
            add,
          ),
        );
      }
      appliedQuery = q;
      after = page.next;
      more.hidden = !after;
      queryStatus.textContent = page.items.length
        ? '已读取这一页；可搜索或继续加载。'
        : '本页没有匹配资源。';
      paint();
    } catch (error) {
      if (active() && ticket === generation) queryStatus.textContent = errorText(error);
    } finally {
      if (active() && ticket === generation) {
        find.disabled = false;
        more.disabled = false;
      }
    }
  };
  const find = button('查找资源', () => load(true), 'button secondary');
  const more = button('加载更多候选', () => load(false), 'button secondary');
  more.hidden = true;
  const save = button(
    item ? '保存组合修改' : '保存能力组合',
    async () => {
      if (busy || !active() || !name.reportValidity() || !members.size) return;
      const tagValues = [
        ...new Set(
          tags.value
            .split(/[,，\n]/)
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ];
      if (tagValues.length > 12 || tagValues.some((x) => x.length > 32)) {
        state.textContent = '标签最多 12 个，每个不超过 32 字。';
        return;
      }
      busy = true;
      paint();
      state.textContent = '正在保存组合引用…';
      const knownProjects = new Set(catalog.projects.map((project) => project.id));
      const projectIds = [
        ...new Set([
          ...projects.values(),
          ...(item?.projectIds ?? []).filter((id) => !knownProjects.has(id)),
        ]),
      ];
      const changes = {
        name: name.value.trim(),
        description: description.value.trim(),
        tags: tagValues,
        projectIds,
        reviewDueAt: review.value ? review.value + 'T00:00:00.000Z' : null,
        collectionMembers: [...members.values()].map((x) => ({ ...x })),
        ...(ctx.mode === 'local' ? { owner: owner.value.trim() } : {}),
      };
      try {
        const result = item
          ? await mutate(
              ctx,
              catalog,
              base + '/resources/' + encodeURIComponent(item.id),
              'PATCH',
              { expectedRevision: item.revision, changes },
            )
          : await mutate(ctx, catalog, base + '/resources', 'POST', {
              resource: { type: 'collection', defaultUse: 'reference', ...changes },
            });
        if (active()) {
          dialog.close();
          notify('能力组合已保存。未复制、安装或执行成员资源。', 'success');
          ctx.navigate('/app/resources/' + encodeURIComponent(result.resource.id));
          ctx.refresh();
        }
      } catch (error) {
        if (active()) {
          state.textContent = errorText(error);
          const panel = pendingPanel(ctx, catalog);
          recovery.replaceChildren(...(panel ? [panel] : []));
        }
      } finally {
        busy = false;
        if (active()) paint();
      }
    },
    'button primary',
  );
  dialog.body.append(
    el(
      'p',
      { className: 'muted' },
      '将已有知识、技能和服务组成可重复选择的工作能力集合。成员仍由原维护者管理，不复制正文或授予权限。',
    ),
    field('组合名称', name),
    field('适用说明', description),
    ...(ctx.mode === 'local' ? [field('维护者', owner)] : []),
    field('标签', tags),
    field('建议复核日期', review),
    el('details', {}, el('summary', {}, '适用项目（不选则通用）'), projects.node),
    el('h3', {}, '所选组合成员'),
    memberHost,
    el('h3', {}, '查找已有资源'),
    el('div', { className: 'actions' }, search, find),
    queryStatus,
    results,
    more,
    state,
    recovery,
  );
  dialog.footer.append(save);
  paint();
  void load(true);
}

function openGitSkillImport(
  ctx: ViewContext,
  catalog: Catalog,
  target?: { resource: Resource; digest: string },
) {
  const dialog = scopedDialog(ctx, target ? '更新 Git 技能版本' : '从 Git 导入技能');
  const pending = pendingPanel(ctx, catalog);
  if (pending) {
    dialog.body.append(pending);
    return;
  }
  const repository = textInput('', '/absolute/path/to/repository');
  const commit = textInput('', '完整 40 或 64 位提交 SHA');
  const path = textInput(target?.resource.gitSkillSource?.path ?? '', 'skills/example-skill');
  const title = textInput(target?.resource.name ?? '', '可选，默认使用技能名称');
  const url = textInput(target?.resource.url ?? '', 'https://');
  url.type = 'url';
  repository.maxLength = 4096;
  commit.maxLength = 64;
  path.maxLength = 240;
  title.maxLength = 160;
  url.maxLength = 4096;
  repository.required = true;
  commit.required = true;
  path.required = true;
  commit.pattern = '(?:[a-f0-9]{40}|[a-f0-9]{64})';
  path.readOnly = Boolean(target);
  const notice = el(
    'p',
    { className: 'muted', role: 'status' },
    '只读取指定本地仓库已提交的 Git 对象。不会 clone、fetch、checkout、运行钩子或安装技能。',
  );
  const output = el('div', { className: 'stack' });
  const recovery = el('div', { className: 'stack' });
  const confirm = el('input', { type: 'checkbox' });
  let preview: GitImportPreview | null = null,
    selection: GitImportSelection | null = null;
  let generation = 0,
    busy = false;
  const active = () => !ctx.signal.aborted && dialog.dialog.open;
  const form = el(
    'form',
    { className: 'stack' },
    field('本地 Git 仓库目录', repository),
    field('完整提交 SHA', commit),
    field('仓库内技能目录', path, '相对于仓库根目录；根目录自身是技能时填写 .'),
    field('资源名称（可选）', title),
    field('来源链接（可选）', url, '仅作为人工来源说明，不会读取网络。'),
  );
  const clear = () => {
    generation++;
    preview = null;
    selection = null;
    confirm.checked = false;
    output.replaceChildren();
    apply.disabled = true;
    notice.textContent = '请重新预览准确来源。';
  };
  const update = () => {
    for (const control of [repository, commit, path, title, url]) control.disabled = busy;
    prepare.disabled = busy || Boolean(readDraft(pendingKey(catalog)));
    confirm.disabled = busy;
    apply.disabled =
      busy || !preview || !selection || !confirm.checked || Boolean(readDraft(pendingKey(catalog)));
  };
  const prepare = button(
    '预览 Git 技能',
    async () => {
      if (busy || !active() || !form.reportValidity()) return;
      clear();
      busy = true;
      update();
      const current = ++generation;
      notice.textContent = '正在读取固定提交的技能包…';
      const input: GitImportSelection = {
        requestId: requestId(),
        repository: repository.value.trim(),
        commit: commit.value.trim(),
        path: path.value.trim(),
        ...(title.value.trim() ? { title: title.value.trim() } : {}),
        ...(url.value.trim() ? { url: url.value.trim() } : {}),
        ...(target
          ? {
              target: {
                resourceId: target.resource.id,
                expectedRevision: target.resource.revision,
                expectedDigest: target.digest,
              },
            }
          : {}),
      };
      try {
        const result = await api<GitImportPreview>(gitImportEndpoint + '/preview', {
          method: 'POST',
          body: JSON.stringify(input),
          signal: ctx.signal,
        });
        if (!active() || generation !== current) return;
        const source = result.resource?.gitSkillSource;
        if (
          result.requestId !== input.requestId ||
          result.applied !== false ||
          result.installed !== false ||
          result.executed !== false ||
          source?.kind !== 'git' ||
          source.commit !== input.commit ||
          source.path !== input.path ||
          !/^[a-f0-9]{64}$/.test(result.previewDigest) ||
          !Array.isArray(result.files) ||
          result.files.length > 65 ||
          (input.target
            ? result.previous?.id !== input.target.resourceId ||
              result.previous?.digest !== input.target.expectedDigest ||
              result.proposedRevision !== input.target.expectedRevision + 1
            : result.previous !== null || result.proposedRevision !== 1)
        )
          throw new Error('预览与所选来源或目标版本不一致。');
        const files = el('div', { className: 'stack' });
        const attachments = result.resource.skillFiles ?? [];
        for (const file of result.files) {
          const raw =
            file.path === 'SKILL.md'
              ? source.header + result.resource.content
              : attachments.find((item) => item.path === file.path)?.dataBase64;
          let bodyText: string | null = null;
          if (file.path === 'SKILL.md') bodyText = raw ?? null;
          else if (raw !== undefined) {
            try {
              const decoded = new TextDecoder('utf-8', { fatal: true }).decode(
                Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)),
              );
              if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(decoded))
                bodyText = decoded;
            } catch {
              /* Binary attachments are identified by bytes and digest. */
            }
          }
          files.append(
            el(
              'details',
              {},
              el('summary', {}, file.path + ' · ' + file.sizeBytes + ' 字节'),
              el('p', { className: 'muted' }, 'SHA-256: ' + file.sha256),
              bodyText === null
                ? el('p', { className: 'muted' }, '二进制文件，请在原 Git 提交中核对。')
                : el('textarea', {
                    className: 'input',
                    rows: Math.min(12, Math.max(4, bodyText.split('\n').length)),
                    readOnly: true,
                    value: bodyText,
                    'aria-label': file.path + ' 原始内容',
                  }),
            ),
          );
        }
        preview = result;
        selection = input;
        output.replaceChildren(
          el('h3', {}, result.resource.name + ' · v' + result.proposedRevision),
          el('p', {}, result.resource.description),
          el(
            'dl',
            { className: 'resource-facts' },
            el('dt', {}, '提交'),
            el('dd', {}, source.commit),
            el('dt', {}, '目录'),
            el('dd', {}, source.path),
            el('dt', {}, '树对象'),
            el('dd', {}, source.tree),
            el('dt', {}, '包内容摘要'),
            el('dd', {}, source.bundleDigest),
          ),
          ...(result.previous
            ? [
                el(
                  'p',
                  { className: 'muted' },
                  '从 v' +
                    result.previous.revision +
                    '（' +
                    result.previous.commit +
                    '）更新；已有任务继续保留原版本。',
                ),
              ]
            : []),
          el('h4', {}, '准确来源文件 · ' + result.files.length),
          files,
          ...(source.executableFiles.length
            ? [
                el(
                  'p',
                  { className: 'notice warning' },
                  '源中有可执行文件：' +
                    source.executableFiles.join('、') +
                    '。导出和接入保留字节，但不会保留执行权限。',
                ),
              ]
            : []),
          el(
            'p',
            { className: 'muted' },
            '请核对来源、许可、指令及全部辅助文件，确认没有私有资料、密钥或未经授权的内容。导入仅写入本机资源目录，不授予工具权限。',
          ),
          el(
            'label',
            { className: 'check-line' },
            confirm,
            '已核对准确提交、完整文件与使用权，确认保存到本机资源目录',
          ),
        );
        notice.textContent = '预览已完成，尚未保存、安装或执行。';
      } catch (error) {
        if (active() && generation === current) notice.textContent = errorText(error);
      } finally {
        busy = false;
        if (active()) update();
      }
    },
    'button secondary',
  );
  const apply = button(
    target ? '保存新资源版本' : '确认导入资源',
    async () => {
      if (
        !active() ||
        busy ||
        !preview ||
        !selection ||
        !confirm.checked ||
        readDraft(pendingKey(catalog))
      )
        return;
      const retained = preview,
        input = selection;
      busy = true;
      update();
      notice.textContent = '正在保存已核对的 Git 包…';
      try {
        const { requestId: id, ...payload } = input;
        const source = retained.resource.gitSkillSource;
        const result = await mutate(
          ctx,
          catalog,
          gitImportEndpoint + '/apply',
          'POST',
          { ...payload, previewDigest: retained.previewDigest },
          undefined,
          undefined,
          {
            requestId: id,
            gitBinding: {
              commit: source.commit,
              path: source.path,
              bundleDigest: source.bundleDigest,
              entrySha256: source.entrySha256,
              revision: retained.proposedRevision,
              ...(input.target ? { targetId: input.target.resourceId } : {}),
            },
          },
        );
        if (active()) {
          dialog.close();
          notify('Git 技能版本已保存；未安装或执行。', 'success');
          ctx.navigate('/app/resources/' + encodeURIComponent(result.resource.id));
          ctx.refresh();
        }
      } catch (error) {
        if (active()) {
          const panel = pendingPanel(ctx, catalog);
          recovery.replaceChildren(...(panel ? [panel] : []));
          if (!panel) clear();
          notice.textContent = errorText(error);
        }
      } finally {
        busy = false;
        if (active()) update();
      }
    },
    'button primary',
  );
  confirm.addEventListener('change', update);
  form.addEventListener('input', () => {
    if (!busy) {
      clear();
      update();
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!prepare.disabled) prepare.click();
  });
  dialog.body.append(form, notice, output, recovery);
  dialog.footer.append(prepare, apply);
  update();
}

async function renderResources(
  ctx: ViewContext,
  catalog: Catalog,
  project?: Project,
): Promise<void> {
  const local = (catalog.scope?.mode ?? ctx.mode) === 'local';
  if (!project)
    ctx.content.append(
      pageHeader(
        local ? '本机资料' : '团队资料',
        local
          ? '查找可阅读的知识、可下载的技能和服务入口。选择版本后再明确用于某次工作。'
          : '在团队和项目中复用知识、技能与服务说明。适用范围用于整理，不改变成员访问权限。',
        catalog.capabilities.canCreateResources
          ? [
              button('创建能力组合', () => openCollectionEditor(ctx, catalog), 'button secondary'),
              button('添加资源', () => editResource(ctx, catalog), 'button primary'),
            ]
          : [],
      ),
      ...(ctx.mode === 'team' ? [teamTabs('resources')] : []),
    );
  if (ctx.mode === 'local')
    ctx.content.append(
      el(
        'div',
        { className: 'actions resource-library-actions' },
        button('从已连接团队选择资源', () => openConnectedResourceLibrary(ctx), 'button secondary'),
        button('管理本机技能', () => openLocalSkillManager(ctx), 'button secondary'),
        catalog.capabilities.canCreateResources && !project
          ? button('从 Git 导入技能', () => openGitSkillImport(ctx, catalog), 'button secondary')
          : null,
      ),
    );
  const list = el('div', { className: project ? 'stack resource-groups' : 'grid resource-grid' });
  const search = textInput(ctx.query.get('q') || '', '搜索标题、正文、标签或维护者');
  search.type = 'search';
  search.maxLength = 160;
  search.setAttribute('aria-label', '搜索资源');
  const type = el(
    'select',
    { className: 'input', 'aria-label': '资源类型' },
    el('option', { value: '' }, '全部类型'),
    ...Object.entries(types).map(([value, label]) => el('option', { value }, label)),
  );
  type.value = ctx.query.get('type') || '';
  const use = el(
    'select',
    { className: 'input', 'aria-label': '采用用途' },
    el('option', { value: '' }, '全部采用用途'),
    ...Object.entries(uses).map(([value, label]) => el('option', { value }, label)),
  );
  use.value = ctx.query.get('use') || '';
  const scope = el(
    'select',
    { className: 'input', 'aria-label': '适用项目' },
    el('option', { value: '' }, '全部适用范围'),
    el('option', { value: 'common' }, local ? '仅本机通用' : '仅团队通用'),
    ...catalog.projects.map((item) => el('option', { value: item.id }, item.name)),
  );
  scope.value = project?.id || ctx.query.get('project') || '';
  scope.disabled = Boolean(project);
  const tag = textInput(ctx.query.get('tag') || '', '按单个标签筛选');
  tag.maxLength = 32;
  tag.setAttribute('aria-label', '资源标签');
  const state = el(
    'select',
    { className: 'input', 'aria-label': '资源状态' },
    el('option', { value: 'active' }, '使用中'),
    el('option', { value: 'archived' }, '已归档'),
    el('option', { value: 'all' }, '全部状态'),
  );
  state.value = ctx.query.get('status') || 'active';
  const count = el('p', { className: 'muted', role: 'status' });
  const issue = el('div', { className: 'notice warning stack', hidden: true });
  let rows: ResourceSummary[] = [];
  let next: string | null = null;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const draw = () => {
    if (!rows.length) {
      list.replaceChildren(
        next
          ? el('p', { className: 'muted' }, '本批次没有匹配资源，可继续搜索后续条目。')
          : emptyState(
              '没有符合条件的资源',
              '试试关键词、项目或类型；项目范围包含当前空间的通用资料。',
              catalog.capabilities.canCreateResources
                ? button(
                    '添加第一份资源',
                    () => editResource(ctx, catalog, undefined, project?.id),
                    'button primary',
                  )
                : undefined,
            ),
      );
      return;
    }
    if (project) {
      const group = (title: string, items: ResourceSummary[]) =>
        el(
          'section',
          { className: 'resource-group stack' },
          el('div', { className: 'section-heading' }, el('h2', {}, title)),
          items.length
            ? el(
                'div',
                { className: 'grid resource-grid' },
                ...items.map((item) => resourceCard(item, catalog, local)),
              )
            : el('p', { className: 'muted' }, '当前已加载的条目中暂无。'),
        );
      list.replaceChildren(
        group(
          '适用于本项目',
          rows.filter((item) => item.projectIds.length > 0),
        ),
        group(
          local ? '本机通用' : '团队通用',
          rows.filter((item) => item.projectIds.length === 0),
        ),
      );
    } else list.replaceChildren(...rows.map((item) => resourceCard(item, catalog, local)));
  };
  const load = async (append = false) => {
    if (timer) clearTimeout(timer);
    const ticket = ++generation;
    const cursor = append ? next : null;
    if (!append) {
      rows = [];
      next = null;
      list.replaceChildren();
    }
    more.disabled = true;
    more.hidden = true;
    issue.hidden = true;
    count.textContent = '正在查找资源…';
    const params = new URLSearchParams({ status: state.value, limit: '20' });
    const selected = {
      q: search.value.trim(),
      type: type.value,
      use: use.value,
      project: scope.value,
      tag: tag.value.trim(),
    };
    for (const [key, value] of Object.entries(selected)) if (value) params.set(key, value);
    if (cursor) params.set('after', cursor);
    updateQuery({
      ...selected,
      project: project ? '' : selected.project,
      status: state.value === 'active' ? '' : state.value,
    });
    try {
      const response = await api<{
        items: ResourceSummary[];
        resourceCount: number;
        next: string | null;
      }>(base + '/resources?' + params, { signal: ctx.signal });
      if (ctx.signal.aborted || ticket !== generation) return;
      if (!Array.isArray(response.items)) throw new Error('资源目录返回不完整，请重新读取。');
      const seen = new Set(rows.map((item) => item.id));
      rows.push(...response.items.filter((item) => !seen.has(item.id)));
      next = response.next;
      count.textContent =
        '已显示 ' + rows.length + ' 项匹配资源' + (next ? '，可继续加载。' : '。');
      draw();
      more.hidden = !next;
    } catch (error) {
      if (ctx.signal.aborted || ticket !== generation) return;
      count.textContent = rows.length
        ? '保留已读取的 ' + rows.length + ' 项资源。'
        : '资源尚未读全。';
      issue.hidden = false;
      issue.replaceChildren(
        el(
          'p',
          {},
          statusCode(error) === 409
            ? '目录已发生变化，请重新查询以查看一致的资源版本。'
            : errorText(error),
        ),
        button('重新查询资源', () => load(), 'button secondary'),
      );
    } finally {
      if (!ctx.signal.aborted && ticket === generation) more.disabled = false;
    }
  };
  const more = button('加载更多资源', () => load(true), 'button secondary');
  const schedule = () => {
    ++generation;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void load(), 250);
  };
  search.addEventListener('input', schedule);
  tag.addEventListener('input', schedule);
  for (const filter of [type, use, scope, state])
    filter.addEventListener('change', () => void load());
  ctx.signal.addEventListener(
    'abort',
    () => {
      if (timer) clearTimeout(timer);
    },
    { once: true },
  );
  const filters = el(
    'form',
    {
      className: 'resource-filters',
      onsubmit: (event: Event) => {
        event.preventDefault();
        void load();
      },
    },
    el(
      'div',
      { className: 'resource-search' },
      search,
      button('搜索资源', () => load(), 'button secondary'),
    ),
    el('div', { className: 'resource-filter-options' }, type, use, scope, state, tag),
  );
  ctx.content.append(filters, count, issue, list, el('div', { className: 'actions' }, more));
  if (project && catalog.capabilities.canCreateResources)
    filters.append(
      button(
        '为本项目添加资源',
        () => editResource(ctx, catalog, undefined, project.id),
        'button secondary',
      ),
    );
  await load();
}

async function assignWork(ctx: ViewContext, catalog: Catalog, project: Project): Promise<void> {
  const dialog = scopedDialog(ctx, '关联已有工作');
  const state = el('p', { className: 'status', role: 'status' }, '正在读取可关联的工作…');
  dialog.body.append(state);
  dialog.footer.append(button('关闭', dialog.close, 'button secondary'));
  const select = el('select', { className: 'input', 'aria-label': '选择已有工作' });
  dialog.body.prepend(field('已有工作', select));
  const seen = new Set<string>();
  let cursor: string | null = null;
  let conflicted = false;
  const selectionChanged = () => {
    const previous = catalog.projects.find(
      (item) => item.id !== project.id && item.workIds.includes(select.value),
    );
    state.textContent = !select.options.length
      ? '尚未加载到可关联的工作。'
      : previous
        ? `这项工作目前属于“${previous.name}”，保存后将移入当前项目。`
        : '关联到当前项目，保留已有工作内容。';
    save.disabled = !select.value || conflicted || Boolean(readDraft(pendingKey(catalog)));
  };
  const save = button(
    '关联到项目',
    async () => {
      if (!select.value) return;
      const previous = catalog.projects.find(
        (item) => item.id !== project.id && item.workIds.includes(select.value),
      );
      save.disabled = true;
      try {
        await mutate(ctx, catalog, `${base}/assignments`, 'POST', {
          projectId: project.id,
          workId: select.value,
          expectedRevision: project.revision,
          ...(previous
            ? { previousProjectId: previous.id, expectedPreviousRevision: previous.revision }
            : {}),
        });
        if (!ctx.signal.aborted) {
          dialog.close();
          notify('工作已关联。', 'success');
          ctx.refresh();
        }
      } catch (error) {
        conflicted = statusCode(error) === 409;
        state.className = 'error';
        state.textContent = errorText(error);
        save.disabled = conflicted || Boolean(readDraft(pendingKey(catalog)));
        if (conflicted)
          dialog.footer.append(
            button(
              '查看最新版本',
              () => {
                dialog.close();
                ctx.refresh();
              },
              'button secondary',
            ),
          );
      }
    },
    'button primary',
  );
  save.disabled = true;
  const load = async () => {
    more.disabled = true;
    try {
      const path =
        ctx.mode === 'team'
          ? '/api/team/work?limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
          : `${base}/work?limit=50${cursor ? '&after=' + encodeURIComponent(cursor) : ''}`;
      const response = await api<any>(path, { signal: ctx.signal });
      if (ctx.signal.aborted || !dialog.dialog.open) return;
      const items: Work[] =
        ctx.mode === 'team' ? response.items.map((row: any) => row.requirement) : response.items;
      for (const work of items)
        if (!project.workIds.includes(work.id) && !seen.has(work.id)) {
          seen.add(work.id);
          select.append(el('option', { value: work.id }, work.title || work.name || '未命名工作'));
        }
      cursor = ctx.mode === 'team' ? response.nextCursor : response.nextAfter;
      more.hidden = !cursor;
      selectionChanged();
      if (!select.options.length)
        state.textContent = cursor
          ? '这一页没有可关联工作，请继续加载。'
          : '暂时没有可关联的其他工作。创建需求后，可以回到项目关联它。';
    } catch (error) {
      state.className = 'error';
      state.textContent = errorText(error);
    } finally {
      more.disabled = false;
    }
  };
  const more = button('加载更多工作', load, 'button secondary');
  select.addEventListener('change', selectionChanged);
  dialog.body.append(more);
  dialog.footer.append(save);
  await load();
}

async function renderProjectRequirements(
  ctx: ViewContext,
  catalog: Catalog,
  project: Project,
  canCreate: boolean,
  start: () => Promise<void>,
): Promise<void> {
  const team = ctx.mode === 'team';
  const href = '/app/projects/' + encodeURIComponent(project.id);
  const query = ctx.query.get('q')?.trim() || '';
  const selectedState = team ? ctx.query.get('view') || 'all' : ctx.query.get('state') || '';
  const params = new URLSearchParams({ project: project.id, limit: '50' });
  if (query) params.set('q', query);
  if (team) params.set('view', selectedState);
  else if (selectedState) params.set('state', selectedState);
  const endpoint = (team ? '/api/team/work?' : '/api/product/work?') + params;
  const search = textInput(query, '查找这个项目中的需求');
  search.type = 'search';
  search.maxLength = 200;
  search.setAttribute('aria-label', '搜索项目需求');
  const filter = el(
    'select',
    { className: 'input', 'aria-label': team ? '项目需求视图' : '项目需求状态' },
    ...(team
      ? [
          ['all', '全部需求'],
          ['mine', '我负责 / 待我接手'],
          ['review', '待审阅'],
          ['feedback', '有反馈'],
          ['unclaimed', '待接手'],
        ]
      : [
          ['', '全部状态'],
          ['active', '处理中'],
          ['blocked', '等待处理'],
          ['handoff', '等待接手'],
          ['attention', '需要核对'],
          ['unknown', '尚无进展记录'],
        ]
    ).map(([value, label]) => el('option', { value }, label)),
  );
  filter.value = selectedState;
  const submit = () => {
    const next = new URLSearchParams();
    if (search.value.trim()) next.set('q', search.value.trim());
    if (team && filter.value !== 'all') next.set('view', filter.value);
    if (!team && filter.value) next.set('state', filter.value);
    const destination = href + (next.size ? '?' + next : '');
    if (destination === location.pathname + location.search) ctx.refresh();
    else ctx.navigate(destination);
  };
  const searchForm = el(
    'form',
    {
      className: 'actions',
      onsubmit: (event: Event) => {
        event.preventDefault();
        submit();
      },
    },
    search,
    button('搜索', submit, 'button secondary'),
  );
  filter.addEventListener('change', submit);
  const notice = el('p', { className: 'notice warning', role: 'status', hidden: true });
  const localStates: Record<string, [string, NonNullable<Parameters<typeof badge>[1]>]> = {
    active: ['处理中', 'blue'],
    blocked: ['等待处理', 'amber'],
    handoff: ['等待接手', 'amber'],
    attention: ['需要核对', 'amber'],
    unknown: ['尚无进展记录', 'neutral'],
    completed: ['已完成', 'green'],
  };
  const listing = workList<any>(ctx, {
    key: 'project:' + ctx.mode + ':' + catalog.actor.id + ':' + endpoint,
    load: async (cursor, signal) => {
      const page = await api<any>(
        endpoint +
          (cursor ? '&' + (team ? 'cursor' : 'after') + '=' + encodeURIComponent(cursor) : ''),
        { signal },
      );
      if (!Array.isArray(page?.items)) throw new Error('项目需求列表返回不完整，请重新读取。');
      const issues =
        !team && (page.issues?.length || page.items.some((row: any) => row.issues?.length));
      if (issues && !page.items.length)
        throw new Error('部分项目需求暂时无法读取，不能确认列表为空。请重新读取。');
      if (!signal.aborted && issues) {
        notice.hidden = false;
        notice.textContent = '部分需求暂时不可读。已保留能确认的记录，可重新读取后继续。';
      }
      return {
        items: page.items,
        nextCursor: team ? page.nextCursor : page.nextAfter,
        ...(team ? { coverage: page.coverage } : {}),
      };
    },
    id: (row) => (team ? row.requirement.id : row.id),
    emptyTitle:
      query || (team ? selectedState !== 'all' : Boolean(selectedState))
        ? '没有符合条件的项目需求'
        : project.workIds.length
          ? '当前没有可显示的项目需求'
          : '这个项目，先从一个目标开始',
    emptyDescription:
      query || (team ? selectedState !== 'all' : Boolean(selectedState))
        ? '调整关键词或筛选，继续查看项目中的其他工作。'
        : '写下预期结果，把工作过程、成果与反馈留在同一项需求里。',
    emptyAction: () =>
      query || (team ? selectedState !== 'all' : Boolean(selectedState))
        ? link('清空筛选', href, 'button secondary')
        : canCreate
          ? button('写下第一个需求', start, 'button primary')
          : undefined,
    errorAction: () => button('重新读取项目', ctx.refresh, 'button secondary'),
    render: (rows) =>
      el(
        'div',
        { className: 'project-work-list' },
        ...rows.map((row: any) => {
          const requirement = team ? row.requirement : row;
          const itemHref =
            (team ? '/app/team/requirements/' : '/app/work/') + encodeURIComponent(requirement.id);
          const owner = team
            ? row.responsibility?.owner?.name
            : typeof row.owner === 'string'
              ? row.owner
              : row.owner?.name;
          const hasFeedback = team && row.summary?.openFeedbackCount > 0;
          const hasResults = team && row.summary?.pendingCandidateCount > 0;
          const pendingHandoff = team ? row.responsibility?.pendingHandoff : null;
          const state: [string, NonNullable<Parameters<typeof badge>[1]>] = team
            ? hasFeedback
              ? ['有待处理反馈', 'amber']
              : hasResults
                ? ['有成果待审阅', 'blue']
                : pendingHandoff
                  ? ['等待交接', 'amber']
                  : owner
                    ? ['已有负责人', 'neutral']
                    : ['等待接手', 'neutral']
            : localStates[row.state] || ['状态待核对', 'neutral'];
          return el(
            'article',
            { className: 'work-card', 'data-work-id': requirement.id },
            el(
              'div',
              { className: 'work-card-heading' },
              link(
                requirement.title || requirement.id,
                itemHref + '?project=' + encodeURIComponent(project.id),
                'work-card-title',
              ),
              badge(state[0]!, state[1]!),
            ),
            el(
              'p',
              { className: 'work-card-summary' },
              team
                ? requirement.outcome
                : row.next || row.summary || '打开需求，查看目标与当前工作。',
            ),
            el(
              'div',
              { className: 'work-card-footer' },
              el(
                'div',
                { className: 'work-card-meta' },
                el('span', {}, owner || '尚未指定负责人'),
                pendingHandoff ? el('span', {}, '待 ' + pendingHandoff.to.name + ' 接手') : null,
                el(
                  'time',
                  { datetime: requirement.updatedAt || '' },
                  formatDate(requirement.updatedAt),
                ),
              ),
              el(
                'div',
                { className: 'actions' },
                hasResults
                  ? link(
                      '查看成果',
                      itemHref + '?tab=results&project=' + encodeURIComponent(project.id),
                      'work-card-action',
                    )
                  : null,
                hasFeedback
                  ? link(
                      '查看反馈',
                      itemHref + '?tab=feedback&project=' + encodeURIComponent(project.id),
                      'work-card-action',
                    )
                  : null,
                link(
                  team ? '打开需求' : '继续工作',
                  itemHref + '?project=' + encodeURIComponent(project.id),
                  'work-card-action',
                ),
              ),
            ),
          );
        }),
      ),
  });
  const toolbar = el('div', { className: 'toolbar project-work-toolbar' }, searchForm, filter);
  if (catalog.capabilities.canManage && project.status === 'active')
    toolbar.append(button('关联已有工作', () => assignWork(ctx, catalog, project), 'button quiet'));
  ctx.content.append(
    el('section', { className: 'project-workspace' }, toolbar, notice, listing.element),
  );
  await listing.load();
}

export async function renderCatalog(ctx: ViewContext): Promise<void> {
  const catalog = await api<Catalog>(`${base}/catalog`, { signal: ctx.signal });
  if (ctx.signal.aborted) return;
  let sources: Source[] = [];
  let sourceError = '';
  if (
    ctx.mode === 'local' &&
    ctx.route[0] === 'projects' &&
    (!ctx.route[1] || ctx.route[2] === 'settings')
  ) {
    try {
      const data = await api<{ workspace?: { sources?: Source[] } }>('/api/agreement', {
        signal: ctx.signal,
      });
      sources = Array.isArray(data.workspace?.sources) ? data.workspace.sources : [];
    } catch (error) {
      if (ctx.signal.aborted) return;
      sourceError = errorText(error);
    }
  }
  if (ctx.signal.aborted) return;
  ctx.content.replaceChildren();
  const pending = pendingPanel(ctx, catalog);
  if (pending) ctx.content.append(pending);
  if (sourceError && ctx.route[0] === 'projects')
    ctx.content.append(
      el(
        'section',
        { className: 'panel status' },
        el('p', {}, '工程连接暂时无法读取。项目与资源仍可查看；已有工程关联会保留。'),
        el('p', { className: 'muted' }, sourceError),
        button('重试工程连接', ctx.refresh),
      ),
    );
  const [, id, tab] = ctx.route;
  const local = (catalog.scope?.mode ?? ctx.mode) === 'local';
  if (ctx.route[0] === 'resources') {
    if (!id) {
      await renderResources(ctx, catalog);
      return;
    }
    let detail: {
      resource: Resource;
      digest: string;
      capabilities: { canEdit: boolean; canExportSkill: boolean };
    };
    try {
      detail = await api(base + '/resources/' + encodeURIComponent(id), { signal: ctx.signal });
      if (detail.resource?.id !== id || !/^[a-f0-9]{64}$/.test(detail.digest))
        throw new Error('资源身份尚未核对，请重新读取。');
    } catch (error) {
      if (ctx.signal.aborted) return;
      ctx.content.append(
        emptyState(
          statusCode(error) === 404 ? '未找到这项资源' : '资源暂时无法读取',
          errorText(error),
          button('重新读取资源', ctx.refresh, 'button secondary'),
        ),
      );
      return;
    }
    if (ctx.signal.aborted) return;
    const resource = detail.resource;
    const actions: Node[] = [link('全部资源', '/app/resources', 'button secondary')];
    if (!local && ctx.mode === 'team')
      actions.push(
        button(
          '团队改进提案',
          () => openTeamResourceContributions(ctx, detail),
          'button secondary',
        ),
      );
    if (detail.capabilities.canEdit)
      actions.push(
        button('编辑资源', () => editResource(ctx, catalog, resource), 'button secondary'),
      );
    if (
      local &&
      ctx.mode === 'local' &&
      detail.capabilities.canEdit &&
      resource.status === 'active' &&
      resource.gitSkillSource
    )
      actions.push(
        button(
          '更新 Git 技能版本',
          () => openGitSkillImport(ctx, catalog, detail),
          'button secondary',
        ),
      );
    const reviewDue = resource.reviewDueAt && new Date(resource.reviewDueAt).getTime() < Date.now();
    const metadata = el(
      'section',
      { className: 'panel resource-metadata stack' },
      el('h2', {}, '范围与维护'),
      el(
        'p',
        { className: 'muted' },
        local
          ? '当前本机空间的资源；保存不会发布到团队。'
          : '属于“' +
              (catalog.scope?.name || '当前团队') +
              '”。项目范围用于整理，不改变成员访问权限。',
      ),
      resource.projectIds.length
        ? el(
            'div',
            { className: 'resource-tags' },
            ...resource.projectIds.map((projectId) => {
              const project = catalog.projects.find((item) => item.id === projectId);
              return project
                ? link(
                    project.name,
                    '/app/projects/' + encodeURIComponent(projectId),
                    'resource-project-link',
                  )
                : badge('项目 ' + projectId.slice(0, 8));
            }),
          )
        : el('p', {}, local ? '本机通用 · 适用于全部项目' : '团队通用 · 适用于全部项目'),
      el(
        'dl',
        { className: 'resource-facts' },
        el('dt', {}, '维护者'),
        el('dd', {}, resource.owner || resource.createdBy?.name || '由作者维护'),
        el('dt', {}, '默认采用方式'),
        el('dd', {}, uses[resource.defaultUse]),
        el('dt', {}, '更新时间'),
        el('dd', {}, formatDate(resource.updatedAt)),
        ...(resource.reviewDueAt
          ? [
              el('dt', {}, '建议复核'),
              el(
                'dd',
                {},
                resource.reviewDueAt.slice(0, 10) + (reviewDue ? ' · 已到期，建议检查' : ''),
              ),
            ]
          : []),
      ),
      resource.tags.length
        ? el('div', { className: 'resource-tags' }, ...resource.tags.map((tag) => badge(tag)))
        : null,
      resource.collectionMembers?.length
        ? el(
            'section',
            { className: 'stack' },
            el('h3', {}, '组合成员 · ' + resource.collectionMembers.length),
            ...resource.collectionMembers.map((member) => {
              const known = catalog.resources.find((resource) => resource.id === member.resourceId);
              return el(
                'div',
                { className: 'actions' },
                link(
                  known?.name ?? '查看资源 ' + member.resourceId.slice(0, 8),
                  '/app/resources/' + encodeURIComponent(member.resourceId),
                ),
                badge(uses[member.useAs]),
              );
            }),
            el(
              'p',
              { className: 'muted' },
              '组合只维护引用与推荐用途；每次采用时重新核对所选成员的准确当前版本。',
            ),
          )
        : null,
      resource.gitSkillSource
        ? el(
            'details',
            {},
            el('summary', {}, 'Git 来源 · ' + resource.gitSkillSource.commit.slice(0, 12)),
            el(
              'dl',
              { className: 'resource-facts' },
              el('dt', {}, '完整提交'),
              el('dd', {}, resource.gitSkillSource.commit),
              el('dt', {}, '技能目录'),
              el('dd', {}, resource.gitSkillSource.path),
              el('dt', {}, '包摘要'),
              el('dd', {}, resource.gitSkillSource.bundleDigest),
            ),
            el(
              'p',
              { className: 'muted' },
              '原始入口与辅助文件随当前资源版本保存；不会自动跟踪分支。',
            ),
          )
        : null,
      resource.skillName
        ? el(
            'div',
            { className: 'stack' },
            el('p', { className: 'muted' }, '技能目录：' + resource.skillName + '/SKILL.md'),
            ...(resource.skillFiles?.length
              ? [
                  el(
                    'details',
                    {},
                    el('summary', {}, '辅助文件 · ' + resource.skillFiles.length),
                    ...resource.skillFiles.map((file) =>
                      el(
                        'p',
                        { className: 'muted' },
                        file.path + ' · ' + atob(file.dataBase64).length + ' 字节',
                      ),
                    ),
                  ),
                ]
              : []),
          )
        : null,
      el(
        'div',
        { className: 'actions' },
        button('更新记录', () => historyDialog(ctx, 'resources', resource), 'button secondary'),
        detail.capabilities.canEdit
          ? button(
              resource.status === 'active' ? '归档资源' : '恢复资源',
              () => changeStatus(ctx, catalog, 'resources', resource),
              'button quiet',
            )
          : null,
      ),
    );
    const reading = el(
      'section',
      { className: 'panel resource-reading', 'aria-label': '资源正文' },
      el(
        'div',
        { className: 'resource-reading-heading' },
        el('h2', {}, resource.type === 'skill' ? '技能指令' : '内容与使用说明'),
        badge(
          resource.type === 'collection'
            ? '成员由原资源提供'
            : resource.content.trim()
              ? '已保存正文'
              : '仅链接 · 未读取原文',
        ),
      ),
      resource.content.trim()
        ? resource.type === 'workspace-definition'
          ? el('pre', { className: 'reader-source' }, resource.content)
          : renderMarkdown(resource.content)
        : resource.type === 'collection'
          ? el(
              'p',
              { className: 'muted' },
              '组合不复制成员正文。请核对成员列表并选择本次工作需要的资源。',
            )
          : el(
              'div',
              { className: 'notice stack' },
              el('p', {}, '当前只保存了链接与说明，尚未读取来源正文。'),
              el('p', { className: 'muted' }, '采用到工作时保留该引用，不会声称已读取远端内容。'),
            ),
      resource.url
        ? el(
            'div',
            { className: 'resource-source' },
            externalLink(
              resource.type === 'service' ? '查看原系统入口' : '打开原始来源',
              resource.url,
            ),
            el('p', { className: 'muted' }, '来源访问与账号权限由原系统确认。'),
          )
        : null,
      resource.content.trim()
        ? el(
            'details',
            { className: 'resource-original' },
            el('summary', {}, '查看保存的原始文本'),
            el('pre', { className: 'reader-source' }, resource.content),
          )
        : null,
    );
    ctx.content.append(
      pageHeader(resource.name, resource.description, actions),
      el(
        'div',
        { className: 'resource-heading-meta' },
        badge(types[resource.type], 'blue'),
        badge(local ? '本机资料' : '团队资料'),
        badge('第 ' + resource.revision + ' 版'),
        statusBadge(resource),
        reviewDue ? badge('建议复核', 'amber') : null,
      ),
      el(
        'div',
        { className: 'resource-detail-layout', 'data-resource-id': resource.id },
        el(
          'div',
          { className: 'resource-detail-main stack' },
          renderResourceAdoptionPanel(ctx, {
            resourceId: resource.id,
            resourceName: resource.name,
            revision: resource.revision,
            type: resource.type,
            status: resource.status,
            digest: detail.digest,
            url: resource.url,
            hasContent: Boolean(resource.content.trim()),
            skillName: resource.skillName,
          }),
          reading,
        ),
        metadata,
      ),
    );
    return;
  }
  if (id) {
    const project = catalog.projects.find((item) => item.id === id);
    if (!project) {
      ctx.content.append(
        emptyState(
          '未找到这个项目',
          '请确认当前空间与访问权限。',
          link('返回项目目录', '/app/projects', 'button secondary'),
        ),
      );
      return;
    }
    const projectHref = '/app/projects/' + encodeURIComponent(project.id);
    if (tab && !['resources', 'settings'].includes(tab)) {
      ctx.content.append(
        emptyState(
          '找不到这个项目分区',
          '回到项目继续查看需求。',
          link('返回项目需求', projectHref, 'button primary'),
        ),
      );
      return;
    }
    let canCreate = project.status === 'active' && Boolean(catalog.capabilities.canAddCreatedWork);
    let creationIssue = '';
    if (ctx.mode === 'local' && project.status === 'active') {
      try {
        const basis = await api<{ allowTaskWrites: boolean }>('/api/workspace', {
          signal: ctx.signal,
        });
        canCreate = basis.allowTaskWrites === true;
      } catch (error) {
        if (ctx.signal.aborted) return;
        creationIssue = '创建入口暂时无法确认，已有需求仍可查看。' + errorText(error);
      }
    }
    if (ctx.signal.aborted) return;
    const start = async () => {
      const query = new URLSearchParams(ctx.query);
      query.set('project', project.id);
      query.delete('new');
      if (ctx.mode === 'team') await createTeamWork({ ...ctx, query });
      else await createWork({ ...ctx, query });
    };
    ctx.content.append(
      el(
        'header',
        { className: 'project-context' },
        el(
          'div',
          {},
          el(
            'p',
            { className: 'project-parent' },
            ctx.mode === 'team' ? '团队空间' : '个人空间',
            ' › ',
            link(
              (catalog.scope?.name || (ctx.mode === 'team' ? '团队' : '本机空间')) + ' · 全部项目',
              '/app/projects',
            ),
          ),
          el(
            'div',
            { className: 'project-title-row' },
            el('h1', {}, project.name),
            statusBadge(project),
          ),
          el(
            'p',
            { className: 'muted' },
            project.description || '围绕项目中的需求，持续推进工作与交付。',
          ),
        ),
        el(
          'div',
          { className: 'actions' },
          canCreate ? button('新建需求', start, 'button primary') : null,
          tab === 'settings' && catalog.capabilities.canManage
            ? button(
                '编辑项目',
                () => editProject(ctx, catalog, sources, project),
                'button secondary',
              )
            : null,
        ),
      ),
      el(
        'nav',
        { className: 'tabs project-tabs', 'aria-label': '项目分区' },
        link('需求', projectHref, 'tab' + (!tab ? ' active' : '')),
        link('资料', projectHref + '/resources', 'tab' + (tab === 'resources' ? ' active' : '')),
        link('项目设置', projectHref + '/settings', 'tab' + (tab === 'settings' ? ' active' : '')),
      ),
    );
    if (creationIssue)
      ctx.content.append(el('p', { className: 'notice warning', role: 'status' }, creationIssue));
    if (tab === 'resources') {
      await renderResources(ctx, catalog, project);
      return;
    }
    if (!tab) {
      await renderProjectRequirements(ctx, catalog, project, canCreate, start);
      if (!ctx.signal.aborted && ctx.query.get('new') === '1' && canCreate) {
        const url = new URL(location.href);
        url.searchParams.delete('new');
        history.replaceState(history.state, '', url.pathname + url.search);
        await start();
      }
      return;
    }
    ctx.content.append(
      projectSettingsView(ctx, project, sources, {
        canManage: catalog.capabilities.canManage,
        edit: (section) =>
          openProjectEditor(
            ctx,
            catalog,
            sources,
            project,
            (view, _scope, path, method, payload, key, snapshot) =>
              mutate(view, catalog, path, method, payload, key, snapshot),
            section,
            () => pendingPanel(ctx, catalog),
          ),
        history: () => historyDialog(ctx, 'projects', project),
        changeStatus: () => changeStatus(ctx, catalog, 'projects', project),
        ...(catalog.capabilities.canManage && project.status === 'active'
          ? { assignWork: () => assignWork(ctx, catalog, project) }
          : {}),
      }),
    );
    const connectedSource = ctx.query.get('connectSource');
    if (
      ctx.mode === 'local' &&
      catalog.capabilities.canManage &&
      connectedSource &&
      sources.some((source) => source.id === connectedSource)
    ) {
      const address = new URL(location.href);
      address.searchParams.delete('connectSource');
      history.replaceState(history.state, '', address.pathname + address.search);
      await openProjectEditor(
        ctx,
        catalog,
        sources,
        project,
        (view, _scope, path, method, payload, key, snapshot) =>
          mutate(view, catalog, path, method, payload, key, snapshot),
        'repositories',
        () => pendingPanel(ctx, catalog),
      );
    }
    return;
  }
  ctx.content.append(
    pageHeader(
      '项目',
      catalog.scope
        ? `${catalog.scope.name}下的项目。每个项目有自己的需求、资料和工程。`
        : '进入正在参与的项目，继续需求和成果协作。',
      catalog.capabilities.canManage
        ? [button('新建项目', () => editProject(ctx, catalog, sources), 'button primary')]
        : [],
    ),
  );
  if (ctx.mode === 'team') ctx.content.append(teamTabs('projects'));
  const search = textInput(ctx.query.get('q') || '', '搜索项目、说明或维护者');
  search.type = 'search';
  search.setAttribute('aria-label', '搜索项目');
  const state = el(
    'select',
    { className: 'input', 'aria-label': '项目状态' },
    el('option', { value: 'active' }, '使用中'),
    el('option', { value: 'archived' }, '已归档'),
    el('option', { value: '' }, '全部状态'),
  );
  state.value = ctx.query.get('status') === 'all' ? '' : (ctx.query.get('status') ?? 'active');
  const grid = el('div', { className: 'grid' });
  const count = el('p', { className: 'muted', role: 'status' });
  const draw = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const projects = catalog.projects
      .filter(
        (project) =>
          (!state.value || project.status === state.value) &&
          `${project.name} ${project.description} ${project.owner}`
            .toLocaleLowerCase()
            .includes(query),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    grid.replaceChildren(
      ...projects.map((project) =>
        el(
          'article',
          { className: 'card stack project-card' },
          el(
            'div',
            { className: 'actions' },
            statusBadge(project),
            el('span', { className: 'muted' }, project.owner || '尚未指定维护者'),
          ),
          el('h2', null, link(project.name, `/app/projects/${encodeURIComponent(project.id)}`)),
          el(
            'p',
            { className: 'muted' },
            project.description || '进入项目，直接查看需求、当前工作与成果。',
          ),
          el('p', { className: 'meta' }, project.workIds.length + ' 项工作 · 查看适用资源'),
          el(
            'div',
            { className: 'actions' },
            link('进入项目', `/app/projects/${encodeURIComponent(project.id)}`, 'button secondary'),
            el('span', { className: 'muted' }, formatDate(project.updatedAt)),
          ),
        ),
      ),
    );
    count.textContent = `${projects.length} 个项目`;
    if (!projects.length)
      grid.append(
        emptyState(
          query || state.value === 'archived' ? '没有符合条件的项目' : '从一个项目开始',
          query || state.value === 'archived'
            ? '调整搜索或状态筛选。'
            : '把工程、需求和可复用资料放在同一处。',
          catalog.capabilities.canManage
            ? button('新建项目', () => editProject(ctx, catalog, sources), 'button primary')
            : undefined,
        ),
      );
    updateQuery({ q: search.value, status: state.value === 'active' ? '' : state.value || 'all' });
  };
  search.addEventListener('input', draw);
  state.addEventListener('change', draw);
  ctx.content.append(el('div', { className: 'toolbar' }, search, state), count, grid);
  draw();
  if (ctx.query.get('new') === '1' && catalog.capabilities.canManage) {
    const url = new URL(location.href);
    url.searchParams.delete('new');
    history.replaceState(history.state, '', url.pathname + url.search);
    editProject(ctx, catalog, sources);
  }
}
