import { api, badge, button, el, link, readDraft, type ViewContext } from './ui.js';
import { renderScopeAdoption } from './team-scope.js';
import { adoptedMaterials, renderBusinessSourcePanel } from './business-source.js';
import { openConnectedResourceLibrary } from './resource-adoption.js';

export interface TeamWorkLink {
  id: string;
  connectionId: string;
  requirementId: string;
  taskId: string;
  mode: 'create' | 'existing';
  state: 'saved' | 'pending';
  remote: {
    teamId?: string;
    requirement: { id: string; title: string; contentRevision: number };
  };
  task: { id: string; title: string; outcome: string };
  sourceScopes: { id: string; path: string; inputs: string[] }[];
}
interface ScopeState {
  taskId: string;
  linkId?: string;
  applied: boolean;
  state: string;
  binding?: { teamId: string; requirementId: string; contentRevision: number };
}
export interface TeamWorkContext {
  links: TeamWorkLink[];
  blocked: boolean;
  canApply: boolean;
  issue: string | null;
}
export interface TeamSourceReturn {
  connectionId: string;
  requirementId: string;
  draftId: string;
}
const uuid = /^[a-f0-9-]{36}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
export const teamRequirementHref = (connectionId: string, requirementId: string) =>
  '/app/team/work/' + encodeURIComponent(connectionId) + '/' + encodeURIComponent(requirementId);
export function readTeamSourceReturn(query: URLSearchParams): TeamSourceReturn | null {
  const connectionId = query.get('teamConnection');
  const requirementId = query.get('teamRequirement');
  const draftId = query.get('teamDraft');
  return connectionId &&
    uuid.test(connectionId) &&
    requirementId &&
    identifier.test(requirementId) &&
    draftId &&
    uuid.test(draftId)
    ? { connectionId, requirementId, draftId }
    : null;
}
export function teamSourceSettingsHref(value: TeamSourceReturn): string {
  return (
    '/app/settings/sources?' +
    new URLSearchParams({
      teamConnection: value.connectionId,
      teamRequirement: value.requirementId,
      teamDraft: value.draftId,
    })
  );
}
export function teamSourceReturnHref(value: TeamSourceReturn, sourceId?: string): string {
  const query = new URLSearchParams({ resumeLink: value.draftId });
  if (sourceId) query.set('connectedSource', sourceId);
  return teamRequirementHref(value.connectionId, value.requirementId) + '?' + query;
}
function importedSource(
  task: any,
): { teamId: string; requirementId: string; linkId: string } | null {
  try {
    const value = JSON.parse(task?.intake?.text || '');
    return value &&
      typeof value.teamId === 'string' &&
      typeof value.requirementId === 'string' &&
      typeof value.linkId === 'string' &&
      uuid.test(value.linkId)
      ? value
      : null;
  } catch {
    return null;
  }
}

/** Read the existing link and selected adoption archives; never infer adoption from a snapshot. */
export async function readTeamWorkContext(ctx: ViewContext, detail: any): Promise<TeamWorkContext> {
  const taskId = detail.work.id;
  const source = importedSource(detail.requirement?.task);
  let links: TeamWorkLink[] = [];
  try {
    const listing = await api<any>('/tasks/' + encodeURIComponent(taskId) + '/api/team/links', {
      signal: ctx.signal,
    });
    if (
      listing.taskId !== taskId ||
      !Array.isArray(listing.records) ||
      listing.records.some((item: TeamWorkLink) => item.taskId !== taskId)
    )
      throw new Error('团队关联与当前本地工作不一致，请重新读取。');
    links = listing.records.filter((item: TeamWorkLink) => item.state === 'saved');
    if (!links.length && !source && !listing.issues?.length && !listing.truncated)
      return { links, blocked: false, canApply: false, issue: null };
    const scopes = await api<{ taskId: string; items: ScopeState[]; issues: unknown[] }>(
      '/tasks/' + encodeURIComponent(taskId) + '/api/team/scope',
      { signal: ctx.signal },
    );
    if (scopes.taskId !== taskId || !Array.isArray(scopes.items))
      throw new Error('团队采纳记录与当前本地工作不一致。');
    const required = source || links.find((item) => item.mode === 'create');
    const applied = scopes.items.some(
      (item) =>
        item.taskId === taskId &&
        item.applied &&
        links.some(
          (record) =>
            record.id === item.linkId &&
            record.requirementId === required?.requirementId &&
            (!source || record.remote.teamId === source.teamId),
        ),
    );
    const selected = new Set(
      scopes.items.filter((item) => item.applied).map((item) => item.linkId),
    );
    links = links.filter(
      (item) =>
        selected.has(item.id) ||
        !links.some(
          (newer) =>
            newer.connectionId === item.connectionId &&
            newer.requirementId === item.requirementId &&
            newer.remote.requirement.contentRevision > item.remote.requirement.contentRevision,
        ),
    );
    return {
      links,
      blocked: !!required && (!applied || !!readDraft('material-decision:' + taskId)),
      canApply: !!listing.capabilities?.allowTaskWrites && !!listing.capabilities?.allowTeamWrites,
      issue:
        listing.truncated || listing.issues?.length || scopes.issues?.length
          ? '部分团队关联或采纳记录尚未完整读取，请核对原记录。'
          : null,
    };
  } catch (error) {
    const required = source || links.find((item) => item.mode === 'create');
    return {
      links,
      blocked: !!required,
      canApply: false,
      issue: error instanceof Error ? error.message : '团队关联暂时无法读取。',
    };
  }
}

/** Shared preparation surface on the original team requirement and on its local work. */
export function renderTeamLinkPreparation(
  ctx: ViewContext,
  options: {
    record: TeamWorkLink;
    canApply: boolean;
    detail?: any;
    currentRevision?: number;
    localPage?: boolean;
    sourceUrl?: string;
    onChanged?: () => void | Promise<void>;
  },
): HTMLElement {
  const { record } = options;
  const panel = el('section', {
    className: 'panel panel-body stack team-local-preparation',
    'aria-label': '团队需求接入核对',
    'data-team-link': record.id,
    tabindex: '-1',
  });
  const facts = el('div', { className: 'stack' });
  const status = el('p', { className: 'muted', role: 'status' }, '正在核对当前本机工程与资料…');
  const next = button(
    '确认工程与材料，打开本地工作',
    async () => {
      next.disabled = true;
      try {
        await load();
        if (ctx.signal.aborted || !loaded || !adopted) return;
        if (readDraft('material-decision:' + record.taskId)) {
          status.textContent = '还有一份资料的采纳结果等待核对。请先在资料版本中核对原请求。';
          return;
        }
        ctx.navigate('/app/work/' + encodeURIComponent(record.taskId));
      } finally {
        next.disabled = false;
      }
    },
    'button primary',
  );
  next.hidden = true;
  let loaded = false;
  let adopted = false;
  let scopeRead = false;
  let loading = 0;
  const update = () => {
    next.hidden = options.localPage || !loaded || !adopted;
  };
  const load = async (initial = false) => {
    const generation = ++loading;
    try {
      const detail =
        initial && options.detail
          ? options.detail
          : await api<any>('/api/product/work/' + encodeURIComponent(record.taskId), {
              signal: ctx.signal,
            });
      if (ctx.signal.aborted || generation !== loading) return;
      const task = detail.requirement?.task;
      if (detail.work?.id !== record.taskId || task?.id !== record.taskId)
        throw new Error('当前工程与资料尚未完整读取，请重试。');
      const selectedIds: string[] =
        task.sources ?? (detail.requirement.sources || []).map((item: any) => item.id);
      const sources = (detail.requirement.sources || []).filter((item: any) =>
        selectedIds.includes(item.id),
      );
      if (!selectedIds.length || sources.length !== selectedIds.length)
        throw new Error('本地工作的工程尚未完整读取，请先核对工程设置。');
      const materialViews = await adoptedMaterials(ctx, task.context || [], {
        taskId: record.taskId,
        canEdit: Boolean(options.canApply && detail.capabilities?.editRequirement),
        onSaved: changed,
      });
      if (ctx.signal.aborted || generation !== loading) return;
      facts.replaceChildren(
        el('h3', {}, '本次使用的本机工程'),
        ...sources.map((item: any) =>
          el(
            'div',
            { className: 'stack' },
            el('strong', {}, item.name || item.id),
            el('p', { className: 'work-summary' }, item.path),
            el('small', { className: 'muted' }, '使用范围：' + (item.inputs || []).join('、')),
          ),
        ),
        el(
          'p',
          { className: 'muted' },
          '这些是这台设备上的代码目录。团队的仓库入口不会自动映射或下载到本机。',
        ),
        el('h3', {}, '当前采用的资料'),
        ...materialViews,
        ...(options.canApply
          ? [
              button(
                '选择资料用于这项工作',
                () =>
                  openConnectedResourceLibrary(ctx, {
                    taskId: record.taskId,
                    connectionId: record.connectionId,
                    onApplied: () => void changed(),
                  }),
                'button secondary',
              ),
            ]
          : []),
      );
      loaded = true;
      status.textContent = '核对团队需求、实际工程与资料后，再进入本地处理；这里不会自动开始执行。';
      update();
    } catch (error) {
      if (ctx.signal.aborted || generation !== loading) return;
      loaded = false;
      update();
      status.replaceChildren(
        el('span', {}, error instanceof Error ? error.message : '暂时无法读取本机工作。'),
        button('重新核对工程与资料', () => load(), 'button secondary'),
      );
    }
  };
  const changed = async () => {
    await load();
    if (!ctx.signal.aborted) await options.onChanged?.();
  };
  panel.append(
    el('h2', {}, options.localPage ? '团队来源与本机工作' : '开始前核对'),
    el('strong', {}, record.remote.requirement.title),
    badge('关联的团队需求 v' + record.remote.requirement.contentRevision, 'blue'),
    options.currentRevision && options.currentRevision !== record.remote.requirement.contentRevision
      ? el(
          'p',
          { className: 'notice' },
          '团队已更新至 v' +
            options.currentRevision +
            '。当前本地约定保持原样，需明确核对后才能采用变更。',
        )
      : document.createDocumentFragment(),
    link(
      '返回原团队需求',
      teamRequirementHref(record.connectionId, record.requirementId),
      'button quiet',
    ),
    renderScopeAdoption(ctx, {
      taskId: record.taskId,
      linkId: record.id,
      canApply: options.canApply,
      continueLabel: '返回工程与材料核对',
      onContinue: () => {
        if (options.localPage && !options.onChanged) ctx.refresh();
        else void changed();
      },
      onState: (value) => {
        const newlyApplied = scopeRead && !adopted && value.applied;
        scopeRead = true;
        adopted = value.applied;
        update();
        if (newlyApplied && options.localPage) void changed();
      },
    }),
    facts,
    status,
    next,
  );
  const materials = el(
    'details',
    { className: 'team-management' },
    el('summary', {}, '补充资料与核对已保存版本'),
  );
  let materialsBuilt = false;
  materials.addEventListener('toggle', () => {
    if (!materials.open || materialsBuilt) return;
    materialsBuilt = true;
    materials.append(
      renderBusinessSourcePanel(ctx, {
        taskId: record.taskId,
        url: options.sourceUrl,
        onSaved: changed,
      }),
    );
  });
  panel.append(
    materials,
    button('重新核对工程与资料', () => load(), 'button quiet small'),
  );
  void load(true);
  return panel;
}

export function renderTeamWorkContext(
  ctx: ViewContext,
  detail: any,
  value: TeamWorkContext,
  onChanged?: () => void | Promise<void>,
): HTMLElement {
  const region = el(
    'details',
    {
      className: 'stack team-work-context',
      role: 'region',
      'aria-label': '团队需求与本机工程',
      tabindex: '-1',
      open: value.blocked || !!value.issue,
    },
    el(
      'summary',
      {},
      value.blocked || value.issue ? '团队来源、工程与资料待核对' : '团队来源与本机工程 · 展开核对',
    ),
  );
  region.hidden = !value.links.length && !value.issue && !value.blocked;
  if (value.blocked)
    region.append(
      el(
        'p',
        { className: 'notice' },
        '这项工作来自团队需求。请先完成团队目标、验收要求与资料的采纳核对，再开始首次处理。',
      ),
    );
  if (value.issue)
    region.append(
      el('p', { className: 'notice' }, value.issue),
      button('重新读取团队关联', ctx.refresh, 'button secondary'),
    );
  for (const record of value.links)
    region.append(
      renderTeamLinkPreparation(ctx, {
        record,
        detail,
        canApply: value.canApply,
        localPage: true,
        onChanged,
      }),
    );
  const source = importedSource(detail.requirement?.task);
  if (!value.links.length && source)
    region.append(
      el('p', { className: 'muted' }, '原团队接入标识仍保留；请重新读取其关联记录后继续。'),
    );
  return region;
}
