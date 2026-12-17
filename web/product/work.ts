import {
  api,
  badge,
  button,
  clearDraft,
  coordinateDraft,
  download,
  el,
  emptyState,
  errorMessage,
  field,
  formatDate,
  icon,
  link,
  mode,
  notify,
  openDialog,
  pageHeader,
  readDraft,
  readDrafts,
  readBytes,
  renderTextDocument,
  requestId,
  saveDraft,
  workReturnHref,
  type ViewContext,
} from './ui.js';

import { executionPanel, requestDeliveryStart } from './execution.js';
import { renderDocument } from './reader.js';
import {
  materialContent,
  adoptedMaterials,
  renderBusinessSourcePanel,
  renderMaterialDecision,
  type MaterialDecisionReceipt,
  type SavedMaterial,
} from './business-source.js';
import { teamPublicationControl } from './sharing.js';
import { deliveryPlanPanel } from './delivery-plan.js';
import { workList } from './work-list.js';
import { formatProjectContext } from './project-context.js';
import { readTeamWorkContext, renderTeamWorkContext } from './team-work-context.js';

const statusLabels: Record<string, string> = {
  active: '处理中',
  blocked: '等待处理',
  handoff: '等待接手',
  unknown: '进展暂未更新',
  attention: '需要核对',
  completed: '已完成',
  running: '正在处理',
  succeeded: '处理已结束',
  failed: '处理未完成',
  starting: '正在准备',
  cancelled: '已停止',
  queued: '等待执行',
};
const modeLabels: Record<string, string> = {
  implementation: '实现',
  design: '方案设计',
  diagnosis: '问题诊断',
  review: '审阅',
};
function stateBadge(value: string): HTMLElement {
  const tone = ['active', 'running', 'starting'].includes(value)
    ? 'blue'
    : ['blocked', 'attention', 'handoff'].includes(value)
      ? 'amber'
      : ['succeeded', 'completed'].includes(value)
        ? 'green'
        : value === 'failed'
          ? 'red'
          : 'neutral';
  return badge(statusLabels[value] || '进展暂未更新', tone);
}
export function deliveryProgress(detail: any): {
  label: string;
  tone: NonNullable<Parameters<typeof badge>[1]>;
  summary: string;
  next: string;
  attention?: string;
} | null {
  const value = detail.delivery;
  if (value?.driver === 'native-goal' && value.taskId === detail.work?.id) {
    if (value.pendingRequests > 0 || value.nativeWaiting || value.state === 'awaiting-decision')
      return {
        label: '需要你补充或确认',
        tone: 'amber',
        summary: '有问题或操作需要你确认后才能继续。',
        attention: value.nativeWaiting?.requiresNativeClient
          ? '请在 Codex 中完成确认，再回来查看进展。'
          : '打开需求，回答问题或确认待办操作。',
        next: '打开需求，回答问题或确认待办操作。',
      };
    const states: Record<
      string,
      [string, NonNullable<Parameters<typeof badge>[1]>, string, string]
    > = {
      authorizing: [
        '正在准备',
        'blue',
        '正在确认所选项目和操作权限。',
        '打开需求查看准备进展，或补充必要信息。',
      ],
      preparing: [
        '正在准备',
        'blue',
        '正在准备这项需求所需的资料与连接。',
        '准备好后会继续处理，需要你确认时会提示。',
      ],
      running: value.advancing
        ? ['正在处理', 'blue', '正在按照你的要求处理。', '查看进展，也可以随时补充要求。']
        : [
            '进展暂未更新',
            'neutral',
            '暂时没有新的进展，已有内容仍会保留。',
            '打开需求更新进展，或查看是否有待确认的事项。',
          ],
      'awaiting-review': [
        '请查看成果',
        'blue',
        '本次处理已结束，请结合成果确认是否满足需求。',
        '打开成果体验，再提出需要的修改。',
      ],
      blocked:
        value.nativeState === 'usageLimited'
          ? [
              '服务额度不足',
              'amber',
              '当前服务额度不足，暂时无法继续。',
              '额度恢复后，打开需求继续处理。',
            ]
          : value.nativeState === 'budgetLimited'
            ? [
                '本次预算已用尽',
                'amber',
                '已达到这次处理的预算，已有内容仍保留。',
                '查看已有成果，再决定是否调整预算继续。',
              ]
            : [
                '暂时无法继续',
                'amber',
                '有一个问题需要解决后才能继续。',
                '打开需求查看原因，再决定如何继续。',
              ],
      stopped: [
        '已停止',
        'neutral',
        '处理已停止，已有成果和你输入的内容仍保留。',
        '查看已有成果，决定是否继续修改。',
      ],
      failed: [
        '处理未完成',
        'amber',
        '处理未完成，已有内容仍保留。',
        '打开需求查看原因，再决定如何继续。',
      ],
      unknown: [
        '进展暂未更新',
        'amber',
        '暂时无法确认处理进展，已有内容仍保留。',
        '打开需求重新查看进展。',
      ],
    };
    const [label, tone, summary, next] = states[value.state] || states.unknown!;
    return { label, tone, summary, next };
  }
  const start = readDraft<any>('start-delivery:' + detail.work?.id);
  if (start?.task === detail.work?.id && start.state === 'pending')
    return {
      label: '正在准备',
      tone: 'blue',
      summary: '需求已保存，正在准备开始。',
      next: '打开需求查看准备进展，或补充必要信息。',
    };
  return null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
function ownerName(value: any): string {
  return typeof value === 'string' ? value : value?.name || '未分配';
}
function workUrl(id: string, query = ''): string {
  return '/app/work/' + encodeURIComponent(id) + query;
}
function issueNotice(items: any[]): HTMLElement | null {
  if (!items?.length) return null;
  return el(
    'div',
    { className: 'notice warning' },
    '部分内容暂时不可读，已保留能够确认的结果。',
    el(
      'details',
      {},
      el('summary', {}, '查看具体问题'),
      items.map((item) =>
        el('p', {}, text(item.error) || text(item.message) || text(item) || '请刷新后重新核对。'),
      ),
    ),
  );
}

export async function renderWork(ctx: ViewContext): Promise<void> {
  if (ctx.route[0] === 'work' && ctx.route[1]) return renderDetail(ctx, ctx.route[1]);
  return renderList(ctx);
}

type CreationMaterial = Pick<
  SavedMaterial,
  'id' | 'title' | 'sourceKey' | 'contentDigest' | 'origin'
>;
const creationMaterial = (snapshot: SavedMaterial): CreationMaterial => ({
  id: snapshot.id,
  title: snapshot.title,
  sourceKey: snapshot.sourceKey,
  contentDigest: snapshot.contentDigest,
  origin: snapshot.origin,
});
const creationDraftPrefix = 'create-work:';
const validCreationDraftId = (id: string) =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);

export function pendingWorkCreation(ctx: ViewContext): HTMLElement | null {
  const drafts = readDrafts<any>(creationDraftPrefix)
    .filter(
      ({ key, value }) =>
        validCreationDraftId(key.slice(creationDraftPrefix.length)) &&
        (text(value?.title).trim() ||
          text(value?.detail).trim() ||
          value?.pending ||
          value?.material?.id),
    )
    .sort((a, b) => text(b.value.updatedAt).localeCompare(text(a.value.updatedAt)));
  if (!drafts.length) return null;
  return el(
    'section',
    { className: 'notice stack', 'aria-label': '本机未完成需求' },
    el('strong', {}, '本机未完成需求'),
    el('p', { className: 'muted' }, '每项需求独立保留，可以分别继续编辑或核对保存。'),
    drafts.map(({ key, value }) =>
      el(
        'div',
        { className: 'actions', 'data-creation-draft': key.slice(creationDraftPrefix.length) },
        el(
          'span',
          {},
          value.title ||
            requirementTitle(text(value.detail)) ||
            (value.material?.title ? '使用资料：' + value.material.title : '未命名需求'),
        ),
        badge(
          value.startIntentId
            ? '开始待核对'
            : value.createdId
              ? value.material
                ? '资料待确认'
                : '归属待核对'
              : value.pending
                ? '保存待核对'
                : '草稿',
        ),
        button(
          value.startIntentId
            ? '核对开始状态'
            : value.pending
              ? value.material && value.createdId
                ? '继续完成需求'
                : '核对保存'
              : '继续编辑',
          () => createWork(ctx, undefined, key.slice(creationDraftPrefix.length)),
          'button secondary small',
        ),
      ),
    ),
  );
}

async function settleMaterialCreation(ctx: ViewContext, delivery: any): Promise<void> {
  const start = readDraft<any>('start-delivery:' + delivery.taskId);
  if (
    start?.id !== delivery.id ||
    start.state !== 'claimed' ||
    !validCreationDraftId(start.creationDraftId || '') ||
    !/^[a-f0-9]{64}$/.test(delivery.inputDigest || '') ||
    !/^[a-f0-9]{64}$/.test(delivery.requestDigest || '')
  )
    return;
  const key = creationDraftPrefix + start.creationDraftId;
  const removed = await coordinateDraft(
    key,
    () => {
      const currentStart = readDraft<any>('start-delivery:' + delivery.taskId);
      const current = readDraft<any>(key);
      if (
        currentStart?.id !== delivery.id ||
        currentStart.creationDraftId !== start.creationDraftId ||
        current?.createdId !== delivery.taskId ||
        current.pending?.intake?.id !== delivery.taskId ||
        current.startIntentId !== delivery.id ||
        !current.material
      )
        return false;
      clearDraft(key);
      return readDraft(key) === null;
    },
    '浏览器暂时无法核对这份创建草稿，请重新打开原需求。',
  );
  if (!removed || ctx.signal.aborted) return;
  const previous = ctx.content.querySelector('[aria-label="本机未完成需求"]');
  const remaining = pendingWorkCreation(ctx);
  if (remaining) previous?.replaceWith(remaining);
  else previous?.remove();
}

/** History storage order is an identity index, not a chronology. */
function newestCandidates(records: any[]): any[] {
  return [...records].sort((left, right) => {
    const leftTime = Date.parse(text(left.createdAt));
    const rightTime = Date.parse(text(right.createdAt));
    const leftKnown = Number.isFinite(leftTime);
    const rightKnown = Number.isFinite(rightTime);
    if (leftKnown && rightKnown && leftTime !== rightTime) return rightTime - leftTime;
    if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
    const leftId = text(left.reference?.id);
    const rightId = text(right.reference?.id);
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
}

function sectionUnavailable(detail: any, section: 'candidates' | 'feedback'): boolean {
  return (
    !detail[section] ||
    !Array.isArray(detail[section].records) ||
    (detail.issues || []).some((item: any) => item.section === section)
  );
}

function unavailableSection(ctx: ViewContext, section: 'candidates' | 'feedback'): HTMLElement {
  const name = section === 'candidates' ? '成果' : '反馈';
  return emptyState(
    name + '暂时无法读取',
    '当前无法确认已保存的' + name + '，请重新读取后继续。需求和其他可读内容仍可查看。',
    button('重新读取' + name, ctx.refresh, 'button secondary'),
  );
}

function requestFeedbackDelivery(workId: string, item: any): string {
  const selection = item.selection;
  if (
    typeof item.id !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(item.id) ||
    !Number.isSafeInteger(selection?.sequence) ||
    selection.sequence <= 0 ||
    typeof selection.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(selection.digest) ||
    item.issue
  )
    throw new Error('这条反馈的保存版本暂时不可确认，请先重新读取。');
  const feedback = { id: item.id, sequence: selection.sequence, digest: selection.digest };
  const body = [text(item.report?.actual), text(item.report?.expected)]
    .filter(Boolean)
    .join('\n\n');
  const instruction =
    '根据这条已保存的反馈继续修改并验证，沿用对应的成果版本和完整反馈。' +
    (body.length <= 7000 ? '\n\n' + body : '') +
    '\n\n请持续推进到可体验、可核对的修改结果，并说明实际验证结果。';
  requestDeliveryStart(workId, instruction, { feedback });
  const query = new URLSearchParams({
    view: 'work',
    feedback: feedback.id,
    sequence: String(feedback.sequence),
    digest: feedback.digest,
  });
  const origin = item.report?.resultContext?.origin;
  if (
    origin?.kind === 'candidate' &&
    typeof origin.id === 'string' &&
    typeof origin.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(origin.digest) &&
    typeof origin.component === 'string'
  ) {
    query.set('candidate', origin.id);
    query.set('candidateDigest', origin.digest);
    query.set('component', origin.component);
    if (origin.observation) {
      query.set('observation', origin.observation.id);
      query.set('observationDigest', origin.observation.digest);
    }
  }
  return workUrl(workId, '?' + query);
}

function feedbackActions(ctx: ViewContext, workId: string, item: any): HTMLElement {
  const actions = el('div', { className: 'actions' });
  const origin = item.report?.resultContext?.origin;
  if (
    origin?.kind === 'candidate' &&
    typeof origin.id === 'string' &&
    typeof origin.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(origin.digest) &&
    typeof origin.component === 'string'
  )
    actions.append(
      button(
        '查看对应成果',
        () =>
          ctx.navigate(
            workUrl(
              workId,
              '?' +
                new URLSearchParams({
                  view: 'results',
                  candidate: origin.id,
                  candidateDigest: origin.digest,
                  component: origin.component,
                  ...(origin.observation
                    ? {
                        observation: origin.observation.id,
                        observationDigest: origin.observation.digest,
                      }
                    : {}),
                }),
            ),
          ),
        'button secondary small',
      ),
    );
  const selection = item.selection;
  if (
    typeof item.id === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(item.id) &&
    Number.isSafeInteger(selection?.sequence) &&
    selection.sequence > 0 &&
    typeof selection.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(selection.digest) &&
    !item.issue
  ) {
    actions.append(
      button(
        '继续修改',
        () => {
          try {
            ctx.navigate(requestFeedbackDelivery(workId, item));
          } catch (error) {
            notify(errorMessage(error), 'error');
          }
        },
        'button secondary small',
      ),
    );
  } else {
    actions.append(
      el('small', { className: 'muted' }, '这条反馈的保存版本暂时不可确认，重新读取后可继续处理。'),
      button('重新读取反馈', ctx.refresh, 'button quiet small'),
    );
  }
  return actions;
}

async function renderList(ctx: ViewContext): Promise<void> {
  const query = new URLSearchParams(ctx.query);
  query.delete('new');
  query.delete('after');
  query.set('limit', '50');
  query.sort();
  const catalog = await api('/api/product/catalog', { signal: ctx.signal });
  const endpoint = '/api/product/work?' + query;
  const filtered = Boolean(query.get('q') || query.get('state') || query.get('project'));
  const currentProject = catalog.projects.find(
    (project: any) => project.id === ctx.query.get('project'),
  );
  const heading = pageHeader(
    currentProject ? currentProject.name : '全部需求',
    currentProject ? '项目需求、当前进展与交付成果。' : '在同一个地方查找、继续和审阅需求。',
    [button('新建需求', () => createWork(ctx), 'button primary')],
  );
  const search = el('input', {
    className: 'input search-field',
    type: 'search',
    placeholder: '搜索需求名称与内容…',
    value: ctx.query.get('q') || '',
    'aria-label': '搜索需求',
  });
  const state = el(
    'select',
    { className: 'input', 'aria-label': '按状态筛选' },
    [
      ['', '全部状态'],
      ['active', '处理中'],
      ['blocked', '等待处理'],
      ['handoff', '等待接手'],
      ['attention', '需要核对'],
      ['unknown', '进展暂未更新'],
    ].map(([value, label]) =>
      el('option', { value, selected: value === (ctx.query.get('state') || '') }, label),
    ),
  );
  const project = el(
    'select',
    { className: 'input', 'aria-label': '按项目筛选' },
    el('option', { value: '' }, '全部项目'),
    el('option', { value: 'unassigned' }, '未归入项目'),
    catalog.projects
      .filter((item: any) => item.status === 'active')
      .map((item: any) => el('option', { value: item.id }, item.name)),
  );
  project.value = ctx.query.get('project') || '';
  const filter = () => {
    const next = new URLSearchParams();
    if (search.value.trim()) next.set('q', search.value.trim());
    if (state.value) next.set('state', state.value);
    if (project.value) next.set('project', project.value);
    const destination = '/app/work' + (next.size ? '?' + next : '');
    if (destination === location.pathname + location.search) ctx.refresh();
    else ctx.navigate(destination);
  };
  const searchForm = el(
    'form',
    {
      className: 'actions',
      onsubmit: (event: Event) => {
        event.preventDefault();
        filter();
      },
    },
    search,
    button('搜索', filter, 'button secondary'),
  );
  state.addEventListener('change', filter);
  project.addEventListener('change', filter);
  const toolbar = el(
    'div',
    { className: 'toolbar' },
    searchForm,
    el('div', { className: 'actions' }, project, state),
  );
  let unreadable = false;
  const notice = el('p', { className: 'notice warning', role: 'status', hidden: true });
  const listing = workList<any>(ctx, {
    key: 'work:' + ctx.mode + ':' + catalog.actor.id + ':' + endpoint,
    load: async (cursor, signal) => {
      const page = await api(endpoint + (cursor ? '&after=' + encodeURIComponent(cursor) : ''), {
        signal,
      });
      if (!Array.isArray(page?.items)) throw new Error('需求列表返回不完整，请重新读取。');
      const issues = Boolean(
        page.issues?.length || page.items.some((item: any) => item.issues?.length),
      );
      if (issues && !page.items.length && !page.nextAfter)
        throw new Error('部分需求暂时无法读取，不能确认列表为空。请重新读取。');
      if (!signal.aborted) {
        unreadable = (cursor ? unreadable : false) || issues;
        notice.hidden = !unreadable;
        notice.textContent = unreadable
          ? '部分需求暂时不可读。已保留能确认的记录，可重新读取后继续。'
          : '';
      }
      return { items: page.items, nextCursor: page.nextAfter };
    },
    id: (item) => item.id,
    emptyTitle: filtered ? '没有匹配的需求' : '从一项真实需求开始',
    emptyDescription: filtered
      ? '调整搜索或筛选条件，查看其他事项。'
      : '提供目标和材料，后续的工作、成果和反馈都会保留在同一需求中。',
    emptyAction: () =>
      filtered
        ? link('清空筛选', '/app/work', 'button secondary')
        : button('创建需求', () => createWork(ctx), 'button primary'),
    render: (items) =>
      el(
        'table',
        { className: 'data-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            ['需求', '状态', '项目', '负责人', '最近更新', ''].map((label) =>
              el('th', { scope: 'col' }, label),
            ),
          ),
        ),
        el(
          'tbody',
          {},
          items.map((item: any) => {
            const href = workUrl(item.id);
            return el(
              'tr',
              {
                className: 'row-link',
                onclick: (event: MouseEvent) => {
                  if (!(event.target as Element).closest('a,button,input,select'))
                    ctx.navigate(href);
                },
              },
              el(
                'td',
                {},
                el(
                  'div',
                  { className: 'row-title' },
                  icon('file'),
                  el(
                    'div',
                    { className: 'row-title-stack' },
                    link(item.title, href, 'title-link'),
                    item.summary
                      ? el('div', { className: 'row-secondary' }, item.summary)
                      : item.next
                        ? el('div', { className: 'row-secondary' }, '下一步：' + item.next)
                        : null,
                    el(
                      'div',
                      { className: 'row-secondary' },
                      [
                        modeLabels[item.mode] || '',
                        item.project ? '' : '未归入项目',
                        item.issues?.length ? '部分记录不可读' : '',
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    ),
                  ),
                ),
              ),
              el('td', {}, stateBadge(item.state)),
              el(
                'td',
                {},
                item.project
                  ? link(item.project.name, '/app/projects/' + item.project.id)
                  : el('span', { className: 'muted' }, '未归入项目'),
              ),
              el('td', {}, ownerName(item.owner)),
              el(
                'td',
                {},
                el('time', { datetime: item.updatedAt || '' }, formatDate(item.updatedAt)),
              ),
              el('td', {}, link('打开', href, 'button quiet small')),
            );
          }),
        ),
      ),
  });
  ctx.content.replaceChildren(heading);
  if (currentProject)
    ctx.content.append(
      el(
        'div',
        { className: 'tabs' },
        link('需求', '/app/work?project=' + currentProject.id, 'tab active'),
        link('项目设置', '/app/projects/' + currentProject.id + '/settings', 'tab'),
        link('资料与方法', '/app/projects/' + currentProject.id + '/resources', 'tab'),
      ),
    );
  ctx.content.append(toolbar, notice, listing.element);
  await listing.load();
  if (ctx.signal.aborted) return;
  if (ctx.query.has('new')) {
    ctx.query.delete('new');
    history.replaceState(
      history.state,
      '',
      location.pathname + (ctx.query.size ? '?' + ctx.query : ''),
    );
    await createWork(ctx);
  }
}
type WorkProjectAssignment = {
  input: {
    requestId: string;
    projectId: string;
    workId: string;
    expectedRevision: number;
    previousProjectId?: string;
    expectedPreviousRevision?: number;
  };
  projectName: string;
  state: 'prepared' | 'sent' | 'rejected';
  rejectionCode?: string;
};

/** Derive a scannable requirement name from pasted material.
 *
 * People paste a whole goal, often one long sentence. Taking the first sentence
 * is not enough — it is the entire paste. Prefer the clause before the first
 * colon or comma, then cap the result; the untouched text stays in the detail
 * field, so nothing is lost by shortening the name. */
function requirementTitle(material: string): string {
  const text = material
    .trim()
    .split(/\r?\n/)[0]!
    .replace(/^#+\s*/, '')
    .trim();
  const headed = /^(.{4,}?)[：:]\s*/.exec(text);
  const base = (headed?.[1] ?? text.split(/(?<=[。！？.!?])/)[0] ?? text).trim();
  const clause = /^(.{6,}?)[，,；;]\s*/.exec(base)?.[1] ?? base;
  const value = clause.length > 60 ? clause.slice(0, 60) : clause;
  return value || text.slice(0, 60);
}

export async function createWork(
  ctx: ViewContext,
  initial?: { title?: string; detail?: string; startDelivery?: boolean; material?: SavedMaterial },
  draftId?: string,
): Promise<void> {
  if (ctx.signal.aborted) return;
  if (!initial && !draftId) {
    const query = new URLSearchParams({ compose: '1' });
    const project = ctx.query.get('project') || (ctx.route[0] === 'projects' ? ctx.route[1] : '');
    if (project === 'unassigned' || (project && validCreationDraftId(project)))
      query.set('project', project);
    ctx.navigate('/app?' + query);
    return;
  }
  const id = draftId || requestId();
  if (!validCreationDraftId(id)) {
    notify('需求草稿链接无效，请从本机未完成需求中重新打开。', 'error');
    return;
  }
  const key = creationDraftPrefix + id;
  const requestedProject = ctx.query.get('project');
  const requestedProjectId =
    requestedProject &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestedProject)
      ? requestedProject
      : null;
  const signature = (value: unknown) => JSON.stringify(value ?? null);
  let draft: any = {};
  let observed = signature(null);
  const coordinate = <T>(action: () => T) =>
    coordinateDraft(key, action, '浏览器暂时无法协调这份需求草稿，请保留本页内容后重新打开。');
  const changed = () =>
    new Error(
      '另一页面已更新这份需求草稿或待核对记录。本页文字仍保留，请保留文字后从本机未完成需求重新打开；新建需求会使用独立草稿。',
    );
  const retain = (next: any) => {
    saveDraft(key, next);
    if (signature(readDraft(key)) !== signature(next))
      throw new Error('无法保留本次提交记录，尚未发送。请允许浏览器保存数据后重试。');
    draft = next;
    observed = signature(next);
  };
  const clearPointer = () => {
    if (ctx.signal.aborted) return;
    const url = new URL(location.href);
    if (url.searchParams.get('draft') !== id) return;
    url.searchParams.delete('draft');
    ctx.query.delete('draft');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  };
  const incoming =
    initial && (text(initial.title).trim() || text(initial.detail).trim())
      ? {
          title:
            text(initial.title) ||
            // A pasted paragraph is material, not a name. Take the first sentence
            // and cap it so the requirement list stays scannable; the full text
            // still lands in the detail field below.
            requirementTitle(text(initial.detail)),
          detail: text(initial.detail),
        }
      : null;
  const homeIntent = initial?.startDelivery ? readDraft<any>('home-intent') : null;
  const initialized = await coordinate(() => {
    const current = readDraft<any>(key);
    if (draftId) {
      if (!current) return false;
      draft = current;
      observed = signature(current);
    } else {
      if (current) throw changed();
      retain({
        revision: requestId(),
        updatedAt: new Date().toISOString(),
        title: incoming?.title || '',
        detail: incoming?.detail || '',
        ...(requestedProject !== null ? { project: requestedProjectId || '' } : {}),
        ...(homeIntent?.detail === incoming?.detail ? { homeIntent } : {}),
        ...(initial?.material ? { material: creationMaterial(initial.material) } : {}),
      });
    }
    return true;
  });
  if (ctx.signal.aborted) return;
  if (!initialized) {
    clearPointer();
    notify('这份草稿已由另一页面处理。可以查看已有需求，或重新新建需求。');
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set('draft', id);
  ctx.query.set('draft', id);
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  const automaticStart = Boolean(initial?.startDelivery && incoming && !draftId);
  let inputWrites = Promise.resolve();
  let opened: ReturnType<typeof openDialog> | undefined;
  let finished = false;
  let reopening = false;
  // Build the existing form and protocol once. A known context can submit it
  // directly; only ambiguity, a retained draft, or an error needs the editor.
  const dialog = {
    body: el('div', { className: 'stack' }),
    footer: el('div', { className: 'actions' }),
    close: () => {
      clearPointer();
      opened?.close();
    },
  };
  const showDialog = () => {
    if (opened || ctx.signal.aborted || finished) return;
    opened = openDialog('开始处理');
    opened.dialog.classList.add('create-work-dialog');
    opened.dialog.dataset.draftId = id;
    opened.dialog.addEventListener(
      'close',
      async () => {
        if (!reopening && !finished && !ctx.signal.aborted) clearPointer();
        await inputWrites;
        if (!finished && !reopening && !ctx.signal.aborted) ctx.refresh();
      },
      { once: true },
    );
    opened.body.append(dialog.body);
    opened.footer.append(dialog.footer);
  };
  if (!automaticStart) showDialog();
  ctx.signal.addEventListener('abort', () => opened?.close(), { once: true });
  const status = el('p', { className: 'form-status', role: 'status' }, '正在读取项目和工程…');
  dialog.body.append(status);
  try {
    const selectedMaterial = draft.material as CreationMaterial | undefined;
    if (
      selectedMaterial &&
      (!validCreationDraftId(selectedMaterial.id) ||
        !/^[a-f0-9]{64}$/.test(selectedMaterial.contentDigest) ||
        !/^[a-f0-9]{64}$/.test(selectedMaterial.sourceKey))
    )
      throw new Error('保留的资料选择无法核对，请保留草稿后重新选择资料。');
    const [basis, catalog, material] = await Promise.all([
      api('/api/product/work/new'),
      api('/api/product/catalog'),
      selectedMaterial
        ? api<SavedMaterial>('/api/product/materials/' + selectedMaterial.id, {
            signal: ctx.signal,
          })
        : Promise.resolve(null),
    ]);
    if (ctx.signal.aborted) return;
    if (
      material &&
      (material.id !== selectedMaterial!.id ||
        material.contentDigest !== selectedMaterial!.contentDigest ||
        material.sourceKey !== selectedMaterial!.sourceKey ||
        material.title !== selectedMaterial!.title ||
        material.origin.revision !== selectedMaterial!.origin.revision ||
        material.origin.resourceId !== selectedMaterial!.origin.resourceId ||
        material.origin.connectionId !== selectedMaterial!.origin.connectionId)
    )
      throw new Error('读取的资料与原来选择的版本不一致，需求尚未开始，原选择仍保留。');
    const materialStage = el('div', {
      className: 'stack',
      hidden: true,
      tabIndex: -1,
      role: 'region',
      'aria-label': '需求资料确认',
    });
    let materialStageVisible = false;
    if (!basis.allowCreate) {
      showDialog();
      status.textContent =
        '目标已保留。当前入口只允许查看，请连接允许创建需求的本地工作环境后继续。';
      dialog.body.append(link('连接工程', '/app/settings/sources', 'button secondary'));
      return;
    }
    const title = el('input', {
      className: 'input',
      placeholder: '例如：支持订单导出',
      maxlength: '80',
      value: draft.title || '',
      required: true,
    });
    const detail = el('textarea', {
      className: 'input',
      placeholder: '说明要解决的问题、预期结果，或粘贴原始材料。',
      value: draft.detail || '',
      rows: '6',
    });
    const project = el(
      'select',
      { className: 'input' },
      el('option', { value: '' }, '暂不归入项目'),
      catalog.projects
        .filter((item: any) => item.status === 'active')
        .map((item: any) => el('option', { value: item.id }, item.name)),
    );
    const preferredProject =
      draftId || draft.pending
        ? draft.project || ''
        : requestedProject !== null
          ? requestedProject === 'unassigned'
            ? ''
            : (requestedProjectId ?? '')
          : typeof draft.project === 'string'
            ? draft.project
            : catalog.projects.filter((item: any) => item.status === 'active').length === 1
              ? catalog.projects.find((item: any) => item.status === 'active').id
              : '';
    if (
      preferredProject &&
      ![...project.options].some((option) => option.value === preferredProject)
    ) {
      if (!draft.pending) throw new Error('原项目当前不可用，请返回项目列表核对后再创建需求。');
      const original = catalog.projects.find((item: any) => item.id === preferredProject);
      project.append(
        el(
          'option',
          { value: preferredProject },
          original?.name || draft.assignment?.projectName || '原所属项目',
        ),
      );
    }
    project.value = preferredProject;
    const sources = basis.sources || basis.workspace?.sources || [];
    const retainSourceSelection =
      Array.isArray(draft.sources) &&
      (draftId ||
        draft.pending ||
        requestedProject === null ||
        (draft.project || '') === preferredProject);
    const sourceList = el('div', { className: 'stack' });
    const selectedProject = () => catalog.projects.find((item: any) => item.id === project.value);
    const boxes = sources.map((source: any) => {
      const checked = retainSourceSelection
        ? draft.sources.includes(source.id)
        : selectedProject()
          ? (selectedProject().sourceIds || []).includes(source.id)
          : sources.length === 1;
      const checkbox = el('input', { type: 'checkbox', value: source.id, checked });
      sourceList.append(
        el('label', { className: 'actions' }, checkbox, el('span', {}, source.name || source.id)),
      );
      return checkbox;
    });
    const currentProjectContext = () => {
      const selected = selectedProject();
      return selected
        ? {
            projectId: selected.id as string,
            revision: selected.revision as number,
            text: formatProjectContext(selected),
          }
        : null;
    };
    let projectContext =
      draft.projectContext?.projectId === project.value &&
      typeof draft.projectContext?.text === 'string'
        ? draft.projectContext
        : currentProjectContext();
    const includeProjectContext = el('input', {
      type: 'checkbox',
      checked:
        typeof draft.includeProjectContext === 'boolean'
          ? draft.includeProjectContext
          : Boolean(projectContext?.text),
    });
    const contextPreview = el('div', { className: 'setup-prose' });
    const contextNote = el('p', { className: 'meta' });
    const contextPanel = el(
      'section',
      { className: 'create-project-context' },
      el(
        'label',
        { className: 'actions' },
        includeProjectContext,
        el('strong', {}, '使用项目背景与交付要求'),
      ),
      el('p', { className: 'muted' }, '选中后，下列内容会随本次目标一起保存，供后续处理使用。'),
      el('details', {}, el('summary', {}, '查看本次带入内容'), contextPreview),
      contextNote,
    );
    const drawProjectContext = () => {
      contextPanel.hidden = !projectContext?.text;
      contextPreview.textContent = projectContext?.text || '';
      const selected = selectedProject();
      contextNote.textContent =
        projectContext && selected?.revision !== projectContext.revision
          ? '项目设置已有更新，当前保留的是这份草稿原来选择的内容。'
          : '本次内容会固定保存；项目之后更新不会改变已有需求。';
    };
    const refreshProjectContext = button(
      '使用当前项目设置',
      () => {
        if (draft.pending) return;
        projectContext = currentProjectContext();
        includeProjectContext.checked = Boolean(projectContext?.text);
        drawProjectContext();
        persistInput();
      },
      'button quiet',
    );
    contextPanel.append(refreshProjectContext);
    drawProjectContext();
    const formValues = () =>
      draft.pending
        ? {
            title: draft.title,
            detail: draft.detail,
            project: draft.project,
            sources: draft.sources,
            projectContext: draft.projectContext,
            includeProjectContext: draft.includeProjectContext,
          }
        : {
            title: title.value,
            detail: detail.value,
            project: project.value,
            projectContext,
            includeProjectContext: includeProjectContext.checked,
            sources: boxes
              .filter((box: HTMLInputElement) => box.checked)
              .map((box: HTMLInputElement) => box.value),
          };
    const persist = (changes: Record<string, unknown> = {}, onlyIfOwned = false) => {
      const next = {
        ...draft,
        ...formValues(),
        ...changes,
        revision: requestId(),
        updatedAt: new Date().toISOString(),
      };
      return coordinate(() => {
        if (signature(readDraft(key)) !== observed) {
          if (onlyIfOwned) return false;
          throw changed();
        }
        retain(next);
        return true;
      });
    };
    if (!draftId || !Array.isArray(draft.sources)) await persist();
    let inputError: unknown = null;
    const persistInput = () => {
      if (draft.pending) return;
      const values = formValues();
      inputWrites = inputWrites
        .then(async () => {
          if (draft.pending) return;
          await persist(values);
          inputError = null;
        })
        .catch((error: unknown) => {
          inputError = error;
          status.textContent = errorMessage(error);
          status.className = 'form-status error';
        });
    };
    const freezeInputs = (value: boolean) => {
      for (const control of [
        title,
        detail,
        project,
        includeProjectContext,
        refreshProjectContext,
        ...boxes,
      ])
        control.disabled = value;
    };
    freezeInputs(Boolean(draft.pending));
    for (const control of [title, detail, project, includeProjectContext, ...boxes])
      control.addEventListener('input', persistInput);
    project.addEventListener('change', () => {
      const p = selectedProject();
      boxes.forEach((box: HTMLInputElement) => {
        box.checked = p?.sourceIds?.includes(box.value) === true;
      });
      projectContext = currentProjectContext();
      includeProjectContext.checked = Boolean(projectContext?.text);
      drawProjectContext();
      persistInput();
    });
    const scopeSummary = el('div', {
      className: 'create-work-context',
      'aria-label': '需求归属与执行范围',
    });
    const options = el(
      'details',
      {
        className: 'work-advanced create-work-options',
        open: !boxes.some((box: HTMLInputElement) => box.checked),
      },
      el('summary', {}, '项目与执行范围'),
      field('所属项目', project),
      field('涉及工程', sourceList, '仅选择处理这项需求所需的工程。'),
    );
    const updateScopeSummary = () => {
      const selectedSources = sources.filter((source: any) =>
        boxes.some((box: HTMLInputElement) => box.value === source.id && box.checked),
      );
      scopeSummary.replaceChildren(
        el('span', {}, selectedProject()?.name || '暂不归入项目'),
        el(
          'span',
          { className: 'muted' },
          selectedSources.length
            ? '将在 ' +
                // A source id is a configuration key, not a name. Show the path
                // people recognise; fall back to the id only when there is none.
                selectedSources
                  .map((source: any) => {
                    const path = String(source.path || '').trim();
                    // "." and "./" name the repository root, which reads as noise;
                    // say that in words instead of printing a bare dot.
                    const readable = !path || path === '.' || path === './' ? '本仓库' : path;
                    return source.name || readable;
                  })
                  .join('、') +
                ' 中处理'
            : sources.length
              ? '请选择执行范围'
              : '连接工程后即可创建',
        ),
      );
    };
    project.addEventListener('change', updateScopeSummary);
    for (const box of boxes) box.addEventListener('change', updateScopeSummary);
    updateScopeSummary();
    dialog.body.replaceChildren(
      el(
        'div',
        { className: 'create-work-intro' },
        el('h3', {}, '把想完成的事情说清楚'),
        el(
          'p',
          { className: 'muted' },
          '确认目标与工程后开始实现、验证，在同一项需求里体验成果和提出修改。',
        ),
      ),
      field('需求名称', title),
      field('目标与材料', detail, '可以直接写目标、补充背景，或粘贴已有材料。'),
      scopeSummary,
      options,
      contextPanel,
      material
        ? el(
            'details',
            { className: 'work-advanced' },
            el(
              'summary',
              {},
              '已选资料：' +
                material.title +
                (material.origin.revision ? ' · 第 ' + material.origin.revision + ' 版' : ''),
            ),
            materialContent(material, '这项需求将使用的固定版本'),
            el('p', { className: 'muted' }, '创建需求后会展示采纳预览。确认资料后才开始处理。'),
          )
        : document.createDocumentFragment(),
      materialStage,
      !sources.length
        ? el(
            'div',
            { className: 'notice warning stack' },
            el('p', {}, '目标已保留。先连接一个工程，再回到这里完成创建。'),
            link('连接工程', '/app/settings/sources', 'button secondary'),
          )
        : document.createDocumentFragment(),
      status,
    );
    status.textContent = draft.createdId
      ? draft.startIntentId
        ? '原需求和开始记录已保留。核对同一次开始状态后继续，不会另建需求。'
        : material
          ? '需求已创建。完成归属核对和资料确认后，再开始处理。'
          : '需求已创建，项目归属还需要核对。已保留原需求和归属请求。'
      : draft.pending
        ? '上次保存的结果还需要确认，请先核对已有需求。'
        : material
          ? '已保留所选资料。填写目标后创建需求，确认资料后再开始处理。'
          : '输入自动保存在本机，创建后才进入需求列表。';
    let resumeRequest: (() => Promise<void>) | null = null;
    const retained = () => persist();
    const matchesMaterial = (receipt: MaterialDecisionReceipt) =>
      material &&
      receipt?.version === 1 &&
      receipt.state === 'adopted' &&
      receipt.input?.decision === 'adopt' &&
      receipt.input.taskId === draft.createdId &&
      receipt.input.snapshotId === material.id &&
      receipt.snapshotDigest === material.contentDigest &&
      /^[a-f0-9]{64}$/.test(receipt.input.expectedPreviewDigest || '') &&
      receipt.executed === false;
    const showMaterialStage = () => {
      if (!material || ctx.signal.aborted) return;
      const entering = !materialStageVisible;
      showDialog();
      materialStageVisible = true;
      materialStage.hidden = false;
      status.textContent = '需求已保存，尚未开始处理。请预览这份资料，再确认带入并开始。';
      if (!materialStage.childElementCount)
        materialStage.append(
          renderMaterialDecision(ctx, {
            taskId: draft.createdId,
            snapshot: material,
            adoptLabel: '确认带入并开始处理',
            startOnAdopt: true,
            onSaved: async (receipt) => {
              if (!receipt) {
                status.textContent = '请重新预览所选资料。原需求仍已保留，尚未开始处理。';
                return;
              }
              if (!matchesMaterial(receipt)) {
                if (
                  receipt.state === 'rejected' &&
                  receipt.input.taskId === draft.createdId &&
                  receipt.input.snapshotId === material.id
                )
                  await persist({ materialDecision: undefined });
                status.textContent =
                  '资料决策已记录，尚未开始处理。可以继续预览所选资料，或先查看需求。';
                updateActions();
                return;
              }
              try {
                await persist({ materialDecision: receipt });
                await finish();
              } catch (error) {
                status.textContent = errorMessage(error);
                status.className = 'form-status error';
                updateActions();
                throw error;
              }
            },
          }),
        );
      updateActions();
      if (entering && opened?.dialog.open && materialStage.isConnected) {
        materialStage.scrollIntoView({ block: 'start', inline: 'nearest' });
        const nextAction = materialStage.querySelector<HTMLButtonElement>(
          'button:not(:disabled):not([hidden])',
        );
        (nextAction || materialStage).focus({ preventScroll: true });
        nextAction?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };
    const materialStartBasis = async (workId: string) => {
      const receipt = draft.materialDecision as MaterialDecisionReceipt;
      if (!material || !matchesMaterial(receipt))
        throw new Error('所选资料尚未确认采纳，需求尚未开始。请预览并确认这份资料。');
      const saved = await api<{ state: string; receipt: MaterialDecisionReceipt | null }>(
        '/api/product/materials/decisions/' + encodeURIComponent(receipt.input.id),
        { signal: ctx.signal },
      );
      if (saved.state !== 'saved' || signature(saved.receipt) !== signature(receipt))
        throw new Error('原资料回执尚未确认，需求尚未开始。请继续核对原资料决策。');
      const current = await api<any>('/api/product/materials/' + material.id + '/preview', {
        method: 'POST',
        body: JSON.stringify({ taskId: workId, useAs: receipt.input.useAs }),
        signal: ctx.signal,
      });
      if (
        current?.taskId !== workId ||
        current.snapshotId !== material.id ||
        current.snapshotDigest !== material.contentDigest ||
        current.reference?.path !== receipt.materialPath ||
        current.reference?.role !== receipt.input.useAs ||
        current.alreadyActive !== true
      )
        throw new Error('所选版本已不在这项需求的当前资料中，尚未开始处理。请重新预览并明确采纳。');
      const effective = await api<any>('/tasks/' + encodeURIComponent(workId) + '/api/materials', {
        signal: ctx.signal,
      });
      if (
        effective?.taskId !== workId ||
        effective.configDigest !== current.expectedConfigDigest ||
        effective.contractDigest !== current.expectedContractDigest ||
        !/^[a-f0-9]{64}$/.test(effective.configDigest) ||
        !/^[a-f0-9]{64}$/.test(effective.contractDigest)
      )
        throw new Error('核对期间需求或工程发生变化，尚未开始处理。请重新核对当前资料。');
      if (
        !effective.inspection?.documents?.some(
          (document: any) =>
            !document.locator?.source &&
            document.locator?.path === receipt.materialPath &&
            document.origins?.includes('task') &&
            document.state === 'local-bytes',
        )
      )
        throw new Error(
          '这份资料当前未能读取，或已被上下文规则排除，尚未开始处理。请核对需求资料与排除设置。',
        );
      return {
        expectedConfigDigest: effective.configDigest as string,
        expectedContractDigest: effective.contractDigest as string,
        creationDraftId: id,
      };
    };
    const finish = async () => {
      const workId = draft.pending?.intake?.id;
      if (!workId || draft.createdId !== workId) throw new Error('尚未确认原需求，请继续核对。');
      if (draft.startIntentId) {
        const submitted = await coordinate(() => {
          if (signature(readDraft(key)) !== observed) throw changed();
          const start = readDraft<any>('start-delivery:' + workId);
          const control = readDraft<any>('continue:' + workId);
          if (
            start?.id !== draft.startIntentId ||
            start.task !== workId ||
            start.creationDraftId !== id ||
            start.state !== 'claimed'
          )
            return false;
          return control?.nativeDelivery
            ? control.nativeDelivery.id === start.id
            : control?.pending?.submission?.id === start.id;
        });
        if (ctx.signal.aborted) return;
        if (submitted) {
          // A retained submission is only observed. Keep its creation draft
          // until the exact delivery record confirms the existing association.
          finished = true;
          dialog.close();
          ctx.navigate(workUrl(workId));
          notify('原开始记录已保留，正在核对同一次交付。');
          return;
        }
      }
      if (material && signature(readDraft(key)) === observed && !draft.materialDecision) {
        showMaterialStage();
        return;
      }
      let startBasis: Awaited<ReturnType<typeof materialStartBasis>> | undefined;
      if (material && signature(readDraft(key)) === observed) {
        showMaterialStage();
        startBasis = await materialStartBasis(workId);
      }
      if (ctx.signal.aborted) return;
      const owned = await coordinate(() => {
        if (signature(readDraft(key)) !== observed) return false;
        if (draft.startDelivery) {
          const textMaterial = text(draft.pending.intake.text);
          const instruction =
            '按照已保存的完整需求开始实现并验证。' +
            (textMaterial.length <= 7000 ? '\n\n' + textMaterial : '') +
            '\n\n请持续推进到可体验、可核对的成果，记录实际验证结果与尚需我决定的问题。';
          const startIntentId = requestDeliveryStart(workId, instruction, startBasis);
          if (material)
            retain({
              ...draft,
              startIntentId,
              revision: requestId(),
              updatedAt: new Date().toISOString(),
            });
        }
        if (!material) {
          clearDraft(key);
          if (readDraft(key) !== null)
            throw new Error('需求已保存，但本机待核对记录尚未清理，请保留原记录后重新核对。');
          observed = signature(null);
        }
        if (draft.homeIntent && signature(readDraft('home-intent')) === signature(draft.homeIntent))
          clearDraft('home-intent');
        return true;
      });
      finished = true;
      dialog.close();
      if (!ctx.signal.aborted) {
        ctx.navigate(workUrl(workId));
        notify(
          owned && draft.startDelivery
            ? '需求已保存，正在核对并开始处理。'
            : owned
              ? '需求已创建，材料已保留。'
              : '已确认原需求已保存。另一页面的草稿和处理记录仍保留。',
          'success',
        );
      }
    };
    const verifyAssignment = (result: any, assignment: WorkProjectAssignment) => {
      if (
        result?.project?.id !== assignment.input.projectId ||
        !Array.isArray(result.project.workIds) ||
        !result.project.workIds.includes(assignment.input.workId) ||
        !Number.isSafeInteger(result.project.revision)
      )
        throw new Error('项目归属回执尚未完整确认，请核对原请求。');
    };
    const saveAssignment = async () => {
      const assignment = draft.assignment as WorkProjectAssignment;
      assignment.state = 'sent';
      delete assignment.rejectionCode;
      await retained();
      try {
        const result = await api('/api/product/assignments', {
          method: 'POST',
          body: JSON.stringify(assignment.input),
        });
        verifyAssignment(result, assignment);
        await finish();
      } catch (error: any) {
        if (
          [400, 401, 403, 404, 409, 413, 422, 423].includes(error.status) &&
          typeof error.data?.error?.code === 'string'
        ) {
          assignment.state = 'rejected';
          assignment.rejectionCode = error.data.error.code;
        }
        await persist();
        throw new Error('需求已创建，项目归属尚未完成。' + errorMessage(error));
      }
    };
    const inspectAssignment = async () => {
      if (!draft.assignment && draft.project) {
        const target = catalog.projects.find((item: any) => item.id === draft.project);
        if (!target || target.status !== 'active')
          throw new Error('需求已创建，原项目当前不可用。请先核对项目状态，原需求仍然保留。');
        draft.assignment = {
          input: {
            requestId: requestId(),
            projectId: target.id,
            workId: draft.createdId,
            expectedRevision: target.revision,
          },
          projectName: target.name,
          state: 'prepared',
        } satisfies WorkProjectAssignment;
        await retained();
      }
      const assignment = draft.assignment as WorkProjectAssignment | undefined;
      if (!assignment) return finish();
      if (
        assignment.input.workId !== draft.createdId ||
        assignment.input.projectId !== project.value
      )
        throw new Error('保留的项目归属与原需求不一致，请保留记录后核对。');
      if (assignment.state === 'prepared') return saveAssignment();
      let receipt: any;
      try {
        receipt = await api(
          '/api/product/requests/' + encodeURIComponent(assignment.input.requestId),
        );
      } catch (error: any) {
        if (error.status !== 404) throw error;
        receipt = { state: 'absent' };
      }
      if (receipt?.state === 'committed') {
        verifyAssignment(receipt.result, assignment);
        await finish();
        return;
      }
      if (!['absent', 'not_committed'].includes(receipt?.state))
        throw new Error('项目归属尚未确认，请保留原请求并稍后核对。');
      if (
        receipt.state === 'absent' &&
        assignment.state === 'rejected' &&
        ['conflict', 'assignment_conflict'].includes(assignment.rejectionCode || '')
      ) {
        const current = await api('/api/product/catalog');
        const target = current.projects.find((item: any) => item.id === assignment.input.projectId);
        const previous = current.projects.filter((item: any) =>
          item.workIds.includes(draft.createdId),
        );
        if (!target || target.status !== 'active')
          throw new Error(
            '需求已创建，原项目已归档或不可用。恢复项目后可继续核对，原需求不会重复创建。',
          );
        if (previous.length > 1) throw new Error('这项需求的项目归属需要核对，请先查看项目目录。');
        if (previous[0]?.id === target.id) {
          status.textContent = '已确认这项需求当前属于“' + target.name + '”，可以直接打开。';
          resumeRequest = async () => finish();
          retry.textContent = '确认归属并打开需求';
        } else {
          if (!current.capabilities.canManage)
            throw new Error('当前入口不能调整项目归属，请从有管理权限的入口继续。');
          const latest = {
            projectId: target.id,
            workId: draft.createdId as string,
            expectedRevision: target.revision as number,
            ...(previous[0]
              ? {
                  previousProjectId: previous[0].id as string,
                  expectedPreviousRevision: previous[0].revision as number,
                }
              : {}),
          };
          status.textContent = previous[0]
            ? '项目已更新。这项需求当前属于“' +
              previous[0].name +
              '”，确认后将移入“' +
              target.name +
              '”。'
            : '项目已更新。确认后将已创建的需求归入“' + target.name + '”。';
          resumeRequest = async () => {
            draft.previousAssignments = [...(draft.previousAssignments || []), assignment];
            draft.assignment = {
              input: { requestId: requestId(), ...latest },
              projectName: target.name,
              state: 'prepared',
            } satisfies WorkProjectAssignment;
            await retained();
            await saveAssignment();
          };
          retry.textContent = '按当前项目状态完成归属';
        }
      } else {
        status.textContent =
          '需求已创建，尚未确认项目归属已保存。可以继续原归属请求，需求不会重复创建。';
        resumeRequest = saveAssignment;
        retry.textContent = '继续原项目归属请求';
      }
      retry.hidden = false;
    };
    const saveCreation = async (submission: any) => {
      if (
        !submission ||
        JSON.stringify(draft.pending) !== JSON.stringify(submission) ||
        JSON.stringify(readDraft<any>(key)?.pending) !== JSON.stringify(submission)
      )
        throw new Error('保留的创建请求已变化，请重新打开表单核对后继续。');
      await retained();
      let saved;
      try {
        saved = await api('/api/product/work', {
          method: 'POST',
          body: JSON.stringify(submission),
        });
      } catch (error: any) {
        if (error.data?.notRecorded !== true) {
          submit.textContent = '核对上次保存';
        } else {
          await persist({ pending: undefined, assignment: undefined, createdId: undefined });
          freezeInputs(false);
          submit.textContent = '开始处理';
          throw new Error(
            '本次没有创建需求，输入已保留，可修改后重新提交。' +
              errorMessage(error) +
              (error.status === 409
                ? '如工程连接已变化，请关闭并重新打开此表单，已填写内容会保留。'
                : ''),
          );
        }
        throw error;
      }
      if (saved?.id !== submission.intake.id)
        throw new Error('创建回执与原需求不一致，请保留原提交并继续核对。');
      const kept = await persist({ createdId: saved.id }, true);
      if (!kept) {
        draft = { ...draft, createdId: saved.id };
        await finish();
        return;
      }
      await inspectAssignment();
    };
    const updateActions = () => {
      submit.textContent = draft.createdId
        ? material
          ? draft.startIntentId
            ? '核对开始状态'
            : draft.materialDecision
              ? '核对资料并开始处理'
              : '继续确认资料'
          : '核对项目归属'
        : draft.pending
          ? '核对上次保存'
          : material
            ? '创建需求并确认资料'
            : '开始处理';
      openCreated.hidden = !draft.createdId;
      cancel.textContent = draft.pending ? '关闭' : '取消';
      submit.hidden = !retry.hidden || (materialStageVisible && !draft.materialDecision);
      submit.disabled = !draft.pending && !sources.length;
    };
    let submitting = false;
    const submitCreation = async () => {
      if (submitting || ctx.signal.aborted) return;
      submitting = true;
      submit.disabled = true;
      retry.hidden = true;
      resumeRequest = null;
      status.className = 'form-status';
      freezeInputs(true);
      try {
        await inputWrites;
        if (inputError) throw inputError;
        if (draft.pending) {
          if (draft.createdId === draft.pending.intake.id) {
            await inspectAssignment();
            return;
          }
          let existing;
          try {
            existing = await api(
              '/api/product/work/' + encodeURIComponent(draft.pending.intake.id),
            );
          } catch (error: any) {
            if (error.status === 404) {
              const submission = draft.pending;
              status.textContent =
                '当前还未读到这项需求。可以重试原创建请求，编号、材料和项目选择保持不变；重复请求由服务端核对。';
              resumeRequest = () => saveCreation(submission);
              retry.textContent = '重试原创建';
              retry.hidden = false;
              return;
            }
            throw new Error(
              '尚未确认上次保存结果，原始提交和输入仍然保留。请稍后继续核对同一请求。' +
                errorMessage(error),
            );
          }
          if (existing.work?.id === draft.pending.intake.id) {
            const kept = await persist({ createdId: existing.work.id }, true);
            if (!kept) {
              draft = { ...draft, createdId: existing.work.id };
              await finish();
              return;
            }
            await inspectAssignment();
            return;
          }
          throw new Error('尚未确认保存结果。请保留草稿，稍后重新核对。');
        }
        if (!title.value.trim()) {
          title.reportValidity();
          return;
        }
        if (title.value.trim().length > 80)
          throw new Error('需求名称最多 80 个字符。完整材料仍保留在下方，请缩短名称后继续。');
        // The record derives its name from the first line of this text, so the
        // name has to lead. Only add it when the material does not already
        // open with it, otherwise the same sentence is stored twice.
        const heading = title.value.trim();
        const body = detail.value.trim();
        const ownText =
          !body || body.startsWith(heading) ? body || heading : heading + '\n\n' + body;
        const intakeText =
          ownText +
          (includeProjectContext.checked && projectContext?.text
            ? '\n\n' + projectContext.text
            : '');
        if (intakeText.length > 16384) {
          await persist();
          throw new Error(
            '标题与材料合计超过 16,384 个字符，本次尚未发送，完整原文仍保留在当前输入中。' +
              '请精简本次描述，或填写原始材料链接后再创建需求。',
          );
        }
        const sourceIds = boxes
          .filter((box: HTMLInputElement) => box.checked)
          .map((box: HTMLInputElement) => box.value);
        if (!sourceIds.length) {
          options.open = true;
          throw new Error(
            sources.length
              ? '请选择处理这项需求所需的工程。'
              : '目标已保留，请先连接工程后继续创建。',
          );
        }
        const submission = {
          expectedConfigDigest: basis.expectedConfigDigest,
          expectedContractDigest: null,
          intake: {
            id: 'work-' + requestId(),
            text: intakeText,
            sources: sourceIds,
            locale: 'zh-CN',
          },
        };
        const target = selectedProject();
        const assignment = target
          ? ({
              input: {
                requestId: requestId(),
                projectId: target.id,
                workId: submission.intake.id,
                expectedRevision: target.revision,
              },
              projectName: target.name,
              state: 'prepared',
            } satisfies WorkProjectAssignment)
          : undefined;
        await persist({
          startDelivery: true,
          pending: submission,
          project: project.value,
          assignment,
        });
        freezeInputs(true);
        await saveCreation(submission);
      } catch (error) {
        status.textContent = errorMessage(error);
        status.className = 'form-status error';
      } finally {
        submitting = false;
        freezeInputs(Boolean(draft.pending));
        submit.disabled = false;
        updateActions();
      }
    };
    const submit = button(
      draft.createdId
        ? '继续完成需求'
        : draft.pending
          ? '核对上次保存'
          : material
            ? '创建需求并确认资料'
            : '开始处理',
      submitCreation,
      'button primary',
    );
    const retry = button(
      '继续原项目归属请求',
      async () => {
        if (submitting || retry.disabled || !resumeRequest || ctx.signal.aborted) return;
        submitting = true;
        retry.disabled = submit.disabled = true;
        try {
          await resumeRequest();
        } catch (error) {
          status.textContent = errorMessage(error);
          status.className = 'form-status error';
          retry.hidden = true;
          resumeRequest = null;
        } finally {
          submitting = false;
          retry.disabled = submit.disabled = false;
          updateActions();
        }
      },
      'button primary',
    );
    retry.hidden = true;
    const openCreated = button(
      '先查看已创建需求',
      () => {
        dialog.close();
        ctx.navigate(workUrl(draft.createdId));
      },
      'button secondary',
    );
    const cancel = button(draft.pending ? '关闭' : '取消', dialog.close);
    dialog.footer.append(cancel, openCreated, submit, retry);
    updateActions();
    const activeProjects = catalog.projects.filter((item: any) => item.status === 'active');
    const knownProject =
      requestedProject === 'unassigned' ||
      Boolean(requestedProjectId) ||
      typeof draft.project === 'string' ||
      activeProjects.length <= 1;
    const selectedSources = boxes.filter((box: HTMLInputElement) => box.checked);
    const knownSources =
      selectedSources.length > 0 &&
      (!retainSourceSelection ||
        draft.sources.every((id: string) => sources.some((source: any) => source.id === id))) &&
      (!selectedProject()?.sourceIds?.length ||
        selectedProject().sourceIds.every((id: string) =>
          sources.some((source: any) => source.id === id),
        ));
    const needsContextReview = Boolean(projectContext?.text) && !draft.pending;
    if (automaticStart && knownProject && knownSources && !needsContextReview)
      await submitCreation();
    if (!finished) {
      showDialog();
      if (automaticStart && (!knownProject || !knownSources)) {
        options.open = true;
        status.textContent = '请选择这项交付使用的项目与工程，然后开始。';
        (knownProject ? boxes[0] : project)?.focus();
      } else if (automaticStart && needsContextReview) {
        options.open = true;
        contextPanel.querySelector('details')!.open = true;
        status.textContent = '请确认本次使用的项目约定、验收要求与工程，再开始。';
        includeProjectContext.focus();
      } else title.focus();
    }
  } catch (error) {
    showDialog();
    status.textContent = draft.pending
      ? '原提交和输入已保留，当前暂时无法读取创建条件。重试会继续核对原请求。'
      : '目标已保留，创建准备暂时未完成。可以重试，或先核对工程连接。';
    dialog.body.append(
      el(
        'details',
        { className: 'work-advanced' },
        el('summary', {}, '查看原因'),
        el('p', {}, errorMessage(error)),
      ),
      el(
        'div',
        { className: 'actions' },
        button(
          '重新准备创建',
          () => {
            reopening = true;
            dialog.close();
            return createWork(ctx, undefined, id);
          },
          'button secondary',
        ),
        link('连接工程', '/app/settings/sources', 'button secondary'),
      ),
    );
  }
}

async function renderDetail(ctx: ViewContext, id: string): Promise<void> {
  const detail = await api('/api/product/work/' + encodeURIComponent(id), { signal: ctx.signal });
  let teamContext = await readTeamWorkContext(ctx, detail);
  if (ctx.signal.aborted) return;
  let work = detail.work;
  let records = detail.activity?.records || [];
  const candidates = newestCandidates(
    Array.isArray(detail.candidates?.records) ? detail.candidates.records : [],
  );
  const initialQuery = new URLSearchParams(ctx.query);
  const resultKeys = [
    'candidate',
    'candidateDigest',
    'artifact',
    'component',
    'observation',
    'observationDigest',
  ];
  const executionKeys = ['feedback', 'sequence', 'digest', 'adoption', 'item', 'purpose'];
  const querySignature = (query: URLSearchParams, keys: string[]) =>
    JSON.stringify(keys.map((key) => [key, query.getAll(key)]));
  const workspaceContext: ViewContext = {
    ...ctx,
    query: new URLSearchParams(ctx.query),
    navigate: (href) => navigateWorkspace(href),
    refresh: () => void refreshSnapshot(),
  };
  let executionController: AbortController | null = null;
  let resultsController: AbortController | null = null;
  let resultReadVersion = 0;
  let resultSignature = '';
  let renderedFeedbackSignature = '';
  let resultsContainCandidates = false;
  let backgroundBuilt = false;
  let backgroundController: AbortController | null = null;
  let backgroundSnapshot = detail;
  let pendingBackground: any = null;
  const backgroundSignature = (value: any) =>
    JSON.stringify([
      value.work?.title,
      value.work?.owner,
      value.work?.updatedAt,
      value.requirement?.configDigest,
      value.requirement?.contractDigest,
      value.requirement?.task,
      (value.activity?.records || []).map((record: any) => [
        record.id,
        record.state,
        record.pendingRequests,
      ]),
    ]);
  const refreshedDeliveryStates = new Set<string>();
  const progress = deliveryProgress(detail);
  const status = el(
    'span',
    {},
    progress ? badge(progress.label, progress.tone) : stateBadge(work.state),
  );
  const conversationHeading = el('h2', { tabindex: '-1' }, '继续交流');
  const conversationHost = el('div', { className: 'task-conversation-content' });
  const issueHost = el('div', { className: 'task-workspace-issues', hidden: true });
  let renderedIssueSignature = '';
  const resultHeading = el('h2', { tabindex: '-1' }, '成果');
  const availability = el('div', {
    className: 'task-results-availability notice',
    role: 'status',
    hidden: true,
  });
  const resultContent = el('div', {
    className: 'work-body-content task-result-content',
    'data-work-results': '',
  });
  const conversation = el(
    'section',
    { className: 'task-conversation', id: 'task-conversation-' + id, 'aria-label': '任务对话' },
    el('header', { className: 'task-pane-heading' }, conversationHeading),
    issueHost,
    conversationHost,
  );
  const results = el(
    'section',
    {
      className: 'work-results task-results',
      id: 'task-results-' + id,
      'aria-label': '成果工作区',
    },
    el('header', { className: 'task-pane-heading' }, resultHeading),
    availability,
    resultContent,
  );
  const backgroundContent = el('div', { className: 'task-information-content' });
  const backgroundUpdateText = el('span', {});
  const backgroundReload = button(
    '加载更新',
    () => {
      if (!pendingBackground) {
        void refreshSnapshot();
        return;
      }
      backgroundSnapshot = pendingBackground;
      pendingBackground = null;
      backgroundUpdate.hidden = true;
      buildBackground(true);
      background.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
    },
    'button secondary small',
  );
  const backgroundUpdate = el(
    'div',
    { className: 'notice task-background-update', hidden: true },
    backgroundUpdateText,
    backgroundReload,
  );
  const background = el(
    'details',
    { className: 'task-information', id: 'task-information-' + id, hidden: true },
    el('summary', {}, '目标、材料与计划'),
    backgroundUpdate,
    backgroundContent,
  );
  const feedbackContent = el('div', { className: 'task-feedback-content' });
  const feedbackHistory = el(
    'details',
    { className: 'task-information', id: 'task-feedback-' + id, hidden: true },
    el('summary', {}, '修改记录'),
    feedbackContent,
  );
  const backgroundButton = button(
    '目标与材料',
    () => revealInformation('requirement', !background.open),
    'button quiet small',
  );
  backgroundButton.setAttribute('aria-controls', background.id);
  backgroundButton.setAttribute('aria-expanded', 'false');
  const feedbackButton = button(
    '修改记录',
    () => revealInformation('feedback', !feedbackHistory.open),
    'button quiet small',
  );
  feedbackButton.setAttribute('aria-controls', feedbackHistory.id);
  feedbackButton.setAttribute('aria-expanded', 'false');
  const backToList = link(
    '返回需求',
    workReturnHref(
      work.project ? '/app/projects/' + encodeURIComponent(work.project.id) : '/app/work',
    ),
    'button quiet small',
  );
  const projectContext = el('span', {});
  let projectSignature = '';
  const title = pageHeader(work.title, '', [backgroundButton, feedbackButton, backToList]);
  title.classList.add('work-heading', 'task-heading');
  title.firstElementChild?.append(el('div', { className: 'work-meta' }, status, projectContext));
  let preparationReadVersion = 0;
  const preparationNotice = el('div', { className: 'notice stack', role: 'status', hidden: true });
  let teamPreparation = renderTeamWorkContext(
    { ...workspaceContext, refresh: () => void refreshPreparation() },
    detail,
    teamContext,
    refreshPreparation,
  );
  const compactViewport = matchMedia('(max-width: 900px)');
  let mobilePane: 'conversation' | 'results' =
    initialQuery.get('view') === 'work'
      ? 'conversation'
      : initialQuery.get('view') === 'results' || initialQuery.has('candidate')
        ? 'results'
        : detail.delivery?.state === 'awaiting-decision' ||
            detail.delivery?.pendingRequests > 0 ||
            records.some((record: any) => record.pendingRequests > 0)
          ? 'conversation'
          : candidates.length
            ? 'results'
            : 'conversation';
  const mobileConversation = button(
    '交流',
    () => showMobilePane('conversation', true),
    'button quiet',
  );
  const mobileResults = button('成果', () => showMobilePane('results', true), 'button quiet');
  mobileConversation.setAttribute('aria-controls', conversation.id);
  mobileResults.setAttribute('aria-controls', results.id);
  const mobileSwitcher = el(
    'nav',
    {
      className: 'task-mobile-switcher',
      'aria-label': '工作区视图',
      hidden: !compactViewport.matches,
    },
    mobileConversation,
    mobileResults,
  );
  const pendingDecision = el(
    'div',
    {
      className: 'task-workspace-attention notice warning',
      hidden: true,
    },
    el('span', {}, '有问题需要你确认后才能继续。'),
    button('查看并回复', () => showMobilePane('conversation', true), 'button secondary small'),
  );
  const workspace = el(
    'section',
    { className: 'task-workspace', 'aria-label': '任务工作区' },
    pendingDecision,
    conversation,
    results,
  );
  function applyMobilePane(): void {
    const compact = compactViewport.matches;
    mobileSwitcher.hidden = !compact;
    conversation.hidden = compact && mobilePane !== 'conversation';
    results.hidden = compact && mobilePane !== 'results';
    workspace.dataset.mobilePane = mobilePane;
    mobileConversation.setAttribute('aria-pressed', String(mobilePane === 'conversation'));
    mobileResults.setAttribute('aria-pressed', String(mobilePane === 'results'));
    pendingDecision.hidden =
      !compact || mobilePane === 'conversation' || workspace.dataset.needsDecision !== 'true';
  }
  function showMobilePane(pane: 'conversation' | 'results', updateQuery = false): void {
    mobilePane = pane;
    applyMobilePane();
    if (updateQuery) {
      const next = new URLSearchParams(workspaceContext.query);
      next.set('view', pane === 'results' ? 'results' : 'work');
      rememberQuery(next);
    }
    if (compactViewport.matches)
      (pane === 'results' ? resultHeading : conversationHeading).focus({ preventScroll: true });
  }
  compactViewport.addEventListener('change', applyMobilePane, { signal: ctx.signal });

  function rememberQuery(query: URLSearchParams, push = false): void {
    workspaceContext.query = query;
    ctx.query = new URLSearchParams(query);
    const href = workUrl(id, query.size ? '?' + query : '');
    if (push && href !== location.pathname + location.search)
      history.pushState(history.state, '', href);
    else history.replaceState(history.state, '', href);
  }
  function navigateWorkspace(href: string): void {
    const destination = new URL(href, location.origin);
    if (destination.origin !== location.origin || destination.pathname !== workUrl(id)) {
      ctx.navigate(href);
      return;
    }
    const next = new URLSearchParams(destination.search);
    const view = next.get('view') || 'work';
    // Continuing a version-bound feedback changes the conversation, not the
    // result the person is reading. Explicit result links keep their own target.
    if (view === 'work' && !next.has('candidate') && !next.has('candidateDigest'))
      for (const key of resultKeys)
        if (!next.has(key))
          for (const value of workspaceContext.query.getAll(key)) next.append(key, value);
    if (
      view === 'work' &&
      !next.has('artifact') &&
      ['candidate', 'candidateDigest', 'component'].every(
        (key) => next.get(key) === workspaceContext.query.get(key),
      )
    )
      for (const value of workspaceContext.query.getAll('artifact')) next.append('artifact', value);
    const keepReading =
      view === 'work' && mobilePane === 'results' && (next.has('feedback') || next.has('adoption'));
    const resultChanged =
      querySignature(next, resultKeys) !== querySignature(workspaceContext.query, resultKeys);
    const executionChanged =
      querySignature(next, executionKeys) !== querySignature(workspaceContext.query, executionKeys);
    const retainedStart = readDraft<any>('start-delivery:' + id);
    rememberQuery(next, true);
    if (resultChanged) mountResults();
    if (executionChanged || (view === 'work' && retainedStart?.state === 'pending'))
      mountExecution();
    if (view === 'requirement' || view === 'feedback') revealInformation(view, true, false);
    else if (view === 'results' || keepReading) {
      showMobilePane('results');
      resultHeading.focus({ preventScroll: true });
      results.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      showMobilePane('conversation');
      const input = conversationHost.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="本次工作要求"]',
      );
      (input || conversationHeading).focus({ preventScroll: true });
      conversation.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }
  function buildBackground(force = false): void {
    if (backgroundBuilt && !force) return;
    backgroundController?.abort();
    backgroundController = new AbortController();
    const backgroundContext = {
      ...workspaceContext,
      signal: backgroundController.signal,
      refresh: ctx.refresh,
    };
    const detail = backgroundSnapshot;
    const work = detail.work;
    const task = detail.requirement?.task;
    const records = detail.activity?.records || [];
    backgroundBuilt = true;
    backgroundContent.replaceChildren();
    const contextText = text(task?.outcome) || text(task?.intake?.text);
    const selectedSources = (detail.requirement?.sources || []).filter((source: any) =>
      task?.sources?.includes(source.id),
    );
    const professionalTools = el(
      'details',
      { className: 'work-advanced' },
      el('summary', {}, '更多信息与专业工具'),
      el('p', { className: 'meta' }, '需求标识：' + id),
      detail.requirement?.contractDigest
        ? el('p', { className: 'meta' }, '当前约定：' + detail.requirement.contractDigest)
        : null,
      el(
        'div',
        { className: 'actions' },
        link('执行与问题处理', '/tasks/' + encodeURIComponent(id) + '/work', 'button quiet small'),
        link('检查与验收', '/tasks/' + encodeURIComponent(id) + '/results', 'button quiet small'),
        link('团队分享', '/tasks/' + encodeURIComponent(id) + '/team', 'button quiet small'),
      ),
    );
    backgroundContent.append(
      el(
        'div',
        { className: 'task-background-meta meta' },
        el('span', {}, ownerName(work.owner)),
        el('span', {}, '更新于 ' + formatDate(work.updatedAt)),
        ...selectedSources.map((source: any) => badge(source.name || source.id)),
      ),
      renderTextDocument(contextText || '需求材料暂时不可读。'),
    );
    if (detail.capabilities?.editRequirement)
      backgroundContent.append(
        button(
          '编辑目标与要求',
          () => editRequirement(backgroundContext, detail),
          'button secondary small',
        ),
      );
    if (task?.scope?.length)
      backgroundContent.append(
        el(
          'section',
          { className: 'work-block' },
          el('h3', {}, '当前范围'),
          el(
            'ul',
            {},
            task.scope.map((item: string) => el('li', {}, item)),
          ),
        ),
      );
    if (task?.intake?.text && task.intake.text !== task.outcome)
      backgroundContent.append(
        el(
          'details',
          { className: 'work-block work-advanced' },
          el('summary', {}, '原始需求材料'),
          renderTextDocument(task.intake.text),
        ),
      );
    if (task?.context?.length) {
      const materials = el('div', { className: 'stack' });
      const readMaterials = async () => {
        materials.replaceChildren(el('p', { className: 'muted' }, '正在读取本次采用的资料…'));
        try {
          const views = await adoptedMaterials(backgroundContext, task.context, {
            taskId: id,
            canEdit: Boolean(detail.capabilities?.editRequirement),
            onSaved: refreshPreparation,
          });
          if (!backgroundContext.signal.aborted) materials.replaceChildren(...views);
        } catch (error) {
          if (!backgroundContext.signal.aborted)
            materials.replaceChildren(
              el('p', { className: 'notice', role: 'status' }, errorMessage(error)),
              button('重新读取采用的资料', readMaterials, 'button secondary small'),
            );
        }
      };
      backgroundContent.append(
        el(
          'section',
          { className: 'work-block', 'aria-label': '本次采用的资料' },
          el('h3', {}, '本次采用的资料'),
          materials,
        ),
      );
      void readMaterials();
    }
    backgroundContent.append(
      deliveryPlanPanel(backgroundContext, detail, id),
      renderBusinessSourcePanel(backgroundContext, { taskId: id, onSaved: refreshPreparation }),
      professionalTools,
    );
    if (records.length)
      professionalTools.append(
        el(
          'details',
          { className: 'work-block work-advanced' },
          el('summary', {}, '活动记录 · ' + records.length),
          el(
            'div',
            { className: 'activity-list' },
            records
              .slice(0, 12)
              .map((record: any) =>
                el(
                  'article',
                  { className: 'activity-item' },
                  el(
                    'span',
                    { className: 'avatar' },
                    icon(record.kind === 'terminal' ? 'code' : 'activity'),
                  ),
                  el(
                    'div',
                    { className: 'grow' },
                    el(
                      'div',
                      { className: 'actions' },
                      stateBadge(record.state),
                      el('time', {}, formatDate(record.createdAt)),
                    ),
                    el('p', {}, record.instructionPreview || '已记录的工作'),
                    record.pendingRequests
                      ? el('p', { className: 'notice warning' }, '这段工作仍有问题或操作需要确认。')
                      : null,
                  ),
                ),
              ),
          ),
        ),
      );
  }
  function drawFeedback(): void {
    if (sectionUnavailable(detail, 'feedback')) {
      feedbackContent.replaceChildren(unavailableSection(workspaceContext, 'feedback'));
      return;
    }
    const items = detail.feedback.records;
    feedbackContent.replaceChildren(
      ...(items.length
        ? items.map((item: any) =>
            el(
              'article',
              { className: 'task-feedback-item' },
              el(
                'div',
                { className: 'actions' },
                el('h3', {}, item.report?.title || item.title || '成果反馈'),
                badge(
                  (
                    {
                      open: '待处理',
                      investigating: '调查中',
                      resolved: '已标记解决',
                      dismissed: '未采纳',
                      'awaiting-verification': '待验证',
                    } as Record<string, string>
                  )[item.recordedState] || '反馈已保存',
                ),
              ),
              el('p', {}, item.report?.actual || item.report?.description || ''),
              item.report?.expected
                ? el('p', { className: 'muted' }, '期望：' + item.report.expected)
                : null,
              feedbackActions(workspaceContext, id, item),
            ),
          )
        : [el('p', { className: 'muted' }, '还没有修改记录。阅读成果后，可以直接提出修改。')]),
    );
  }
  function revealInformation(section: string, open: boolean, updateQuery = true): void {
    const panel = section === 'feedback' ? feedbackHistory : background;
    const control = section === 'feedback' ? feedbackButton : backgroundButton;
    if (open) {
      if (section === 'feedback') drawFeedback();
      else buildBackground();
    }
    panel.hidden = !open;
    panel.open = open;
    control.setAttribute('aria-expanded', String(open));
    if (updateQuery) {
      const next = new URLSearchParams(workspaceContext.query);
      next.set('view', open ? section : 'work');
      rememberQuery(next);
    }
    if (open) panel.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
    else control.focus({ preventScroll: true });
  }
  for (const [panel, control] of [
    [background, backgroundButton],
    [feedbackHistory, feedbackButton],
  ] as const)
    panel.addEventListener('toggle', () => {
      control.setAttribute('aria-expanded', String(panel.open));
      if (!panel.open) {
        const restoreFocus = panel.contains(document.activeElement);
        panel.hidden = true;
        const section = panel === background ? 'requirement' : 'feedback';
        if (workspaceContext.query.get('view') === section) {
          const next = new URLSearchParams(workspaceContext.query);
          next.set(
            'view',
            background.open
              ? 'requirement'
              : feedbackHistory.open
                ? 'feedback'
                : mobilePane === 'results'
                  ? 'results'
                  : 'work',
          );
          rememberQuery(next);
        }
        if (restoreFocus) control.focus({ preventScroll: true });
      }
    });

  async function refreshPreparation(): Promise<void> {
    if (ctx.signal.aborted) return;
    const reading = ++preparationReadVersion;
    preparationNotice.hidden = false;
    preparationNotice.replaceChildren(el('span', {}, '正在重新核对这项工作的开始条件…'));
    try {
      const current = await api('/api/product/work/' + encodeURIComponent(id), {
        signal: ctx.signal,
      });
      if (ctx.signal.aborted || reading !== preparationReadVersion) return;
      if (current.work?.id !== id || current.requirement?.task?.id !== id)
        throw new Error('当前工作与采用的资料尚未完整读取，请重新核对。');
      const currentTeam = await readTeamWorkContext(ctx, current);
      if (ctx.signal.aborted || reading !== preparationReadVersion) return;
      const wasBlocked = teamContext.blocked && !detail.delivery && !records.length;
      teamContext = currentTeam;
      detail.requirement = current.requirement;
      detail.capabilities = current.capabilities;
      if (current.delivery) detail.delivery = current.delivery;
      if (Array.isArray(current.activity?.records)) records = current.activity.records;
      if (!backgroundBuilt) backgroundSnapshot = current;
      else if (backgroundSignature(backgroundSnapshot) !== backgroundSignature(current)) {
        pendingBackground = current;
        backgroundUpdateText.textContent =
          '目标或材料已有更新。当前正在查看的内容仍保留，可在完成编辑后加载更新。';
        backgroundReload.textContent = '加载更新';
        backgroundUpdate.hidden = false;
      }
      const next = renderTeamWorkContext(
        { ...workspaceContext, refresh: () => void refreshPreparation() },
        current,
        teamContext,
        refreshPreparation,
      );
      if ((teamPreparation as HTMLDetailsElement).open) (next as HTMLDetailsElement).open = true;
      teamPreparation.replaceWith(next);
      teamPreparation = next;
      const blocked = teamContext.blocked && !detail.delivery && !records.length;
      if (wasBlocked !== blocked) mountExecution(false);
      preparationNotice.hidden = true;
      preparationNotice.replaceChildren();
      refreshSummary();
    } catch (error) {
      if (ctx.signal.aborted || reading !== preparationReadVersion) return;
      preparationNotice.replaceChildren(
        el('span', {}, errorMessage(error)),
        button('重新核对开始条件', refreshPreparation, 'button secondary small'),
      );
    }
  }
  function mountExecution(allowAutomaticStart = true): void {
    const previousController = executionController;
    // An imported requirement must be adopted before its first execution. Existing
    // activity and results remain observable even when its team source is unavailable.
    if (teamContext.blocked && !detail.delivery && !records.length) {
      previousController?.abort();
      executionController = null;
      conversationHost.replaceChildren(
        el(
          'section',
          { className: 'notice stack', role: 'status' },
          el('h3', {}, '先核对团队需求与本机工程'),
          el(
            'p',
            {},
            '团队要求或资料采纳尚未完成核对。请在上方确认原操作，工程和资料核对后再开始。',
          ),
          button(
            '前往接入核对',
            () => {
              teamPreparation.scrollIntoView({ block: 'start' });
              teamPreparation.focus({ preventScroll: true });
            },
            'button primary',
          ),
        ),
      );
      return;
    }
    const controller = new AbortController();
    let panel: HTMLElement;
    try {
      panel = executionPanel(
        {
          ...workspaceContext,
          query: new URLSearchParams(workspaceContext.query),
          signal: controller.signal,
          refresh: ctx.refresh,
        },
        detail,
        { allowAutomaticStart },
      );
    } catch (error) {
      controller.abort();
      throw error;
    }
    previousController?.abort();
    executionController = controller;
    conversationHost.replaceChildren(panel);
  }
  function candidatesSignature(): string {
    return JSON.stringify([
      sectionUnavailable(detail, 'candidates'),
      detail.candidates?.truncated || false,
      detail.candidates?.issues || [],
      candidates.map((candidate: any) => [
        candidate.reference?.id,
        candidate.reference?.digest,
        candidate.title,
        candidate.createdAt,
      ]),
    ]);
  }
  function feedbackSignature(): string {
    return JSON.stringify([
      sectionUnavailable(detail, 'feedback'),
      detail.feedback?.truncated || false,
      detail.feedback?.issues || [],
      Array.isArray(detail.feedback?.records) ? detail.feedback.records : [],
    ]);
  }
  function mountResults(): void {
    resultsController?.abort();
    const controller = new AbortController();
    resultsController = controller;
    resultsContainCandidates = !sectionUnavailable(detail, 'candidates') && candidates.length > 0;
    resultSignature = candidatesSignature();
    renderedFeedbackSignature = feedbackSignature();
    resultContent.replaceChildren();
    void renderResults(
      {
        ...workspaceContext,
        query: new URLSearchParams(workspaceContext.query),
        signal: controller.signal,
      },
      detail,
      resultContent,
      (query) => {
        const next = new URLSearchParams(workspaceContext.query);
        for (const key of resultKeys) {
          next.delete(key);
          for (const value of query.getAll(key)) next.append(key, value);
        }
        rememberQuery(next);
      },
    ).catch((error) => {
      if (controller.signal.aborted || ctx.signal.aborted) return;
      resultContent.replaceChildren(
        emptyState(
          '成果暂时无法读取',
          errorMessage(error),
          button('重新读取成果', mountResults, 'button secondary'),
        ),
      );
    });
  }
  let availabilityState = '';
  function refreshSummary(): void {
    const issues = detail.issues || [];
    const issueSignature = JSON.stringify(issues);
    if (renderedIssueSignature !== issueSignature) {
      renderedIssueSignature = issueSignature;
      const restoreFocus = issueHost.contains(document.activeElement);
      const wasOpen = issueHost.querySelector<HTMLDetailsElement>('details')?.open;
      const warning = issueNotice(issues);
      issueHost.replaceChildren(...(warning ? [warning] : []));
      issueHost.hidden = !warning;
      const details = issueHost.querySelector<HTMLDetailsElement>('details');
      if (details && wasOpen) details.open = true;
      if (restoreFocus)
        (details?.querySelector<HTMLElement>('summary') || conversationHeading).focus({
          preventScroll: true,
        });
    }
    const current = deliveryProgress(detail);
    status.replaceChildren(current ? badge(current.label, current.tone) : stateBadge(work.state));
    const heading = title.querySelector('h1');
    if (heading && heading.textContent !== work.title) {
      heading.textContent = work.title;
      document.title = work.title + ' · clinx';
    }
    const nextProject = JSON.stringify([work.project?.id, work.project?.name]);
    if (nextProject !== projectSignature) {
      projectSignature = nextProject;
      projectContext.replaceChildren(
        ...(work.project
          ? [link(work.project.name, '/app/projects/' + encodeURIComponent(work.project.id))]
          : []),
      );
      backToList.href = workReturnHref(
        work.project ? '/app/projects/' + encodeURIComponent(work.project.id) : '/app/work',
      );
    }
    workspace.dataset.hasResults = String(candidates.length > 0);
    workspace.dataset.needsDecision = String(
      detail.delivery?.state === 'awaiting-decision' ||
        detail.delivery?.pendingRequests > 0 ||
        records.some((record: any) => record.pendingRequests > 0),
    );
    mobileConversation.textContent =
      workspace.dataset.needsDecision === 'true' ? '交流 · 需你确认' : '交流';
    applyMobilePane();
    const state = detail.resultsRefreshState || '';
    if (state !== availabilityState) {
      availabilityState = state;
      availability.hidden = !state;
      availability.replaceChildren(
        el(
          'span',
          {},
          state === 'reading'
            ? candidates.length
              ? '正在更新成果，已打开的内容仍可阅读。'
              : '正在读取这次处理的成果…'
            : candidates.length
              ? '新成果暂时未能加载，当前保留上次读取的版本。'
              : '成果暂时未能加载，无法确认是否已经形成成果。',
        ),
        ...(state === 'unavailable'
          ? [button('重新读取成果', () => refreshSnapshot(), 'button quiet small')]
          : []),
      );
    }
    resultContent.hidden = !resultsContainCandidates && state === 'unavailable';
    const nextSignature = candidatesSignature();
    if (resultSignature && resultSignature !== nextSignature) {
      if (resultsContainCandidates)
        resultContent.dispatchEvent(new CustomEvent('clinx-results-index'));
      else mountResults();
      resultSignature = nextSignature;
    }
    const nextFeedbackSignature = feedbackSignature();
    if (renderedFeedbackSignature !== nextFeedbackSignature) {
      renderedFeedbackSignature = nextFeedbackSignature;
      resultContent.dispatchEvent(new CustomEvent('clinx-feedback-index'));
      if (feedbackHistory.open) {
        const restoreFocus = feedbackContent.contains(document.activeElement);
        drawFeedback();
        if (restoreFocus)
          feedbackHistory.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
      }
    }
  }
  async function refreshSnapshot(expectedDelivery?: any): Promise<void> {
    if (ctx.signal.aborted) return;
    const reading = ++resultReadVersion;
    detail.resultsRefreshState = 'reading';
    refreshSummary();
    try {
      const current = await api('/api/product/work/' + encodeURIComponent(id), {
        signal: ctx.signal,
      });
      if (ctx.signal.aborted || reading !== resultReadVersion) return;
      if (
        current.work?.id !== id ||
        (expectedDelivery &&
          (detail.delivery?.id !== expectedDelivery.id ||
            current.delivery?.taskId !== id ||
            current.delivery?.driver !== 'native-goal' ||
            current.delivery.id !== expectedDelivery.id)) ||
        sectionUnavailable(current, 'candidates') ||
        sectionUnavailable(current, 'feedback')
      )
        throw new Error('这次交付的成果与反馈尚未完整确认。');
      work = current.work;
      if (Array.isArray(current.activity?.records)) records = current.activity.records;
      if (current.requirement?.task?.id === id) {
        if (!backgroundBuilt) backgroundSnapshot = current;
        else if (backgroundSignature(backgroundSnapshot) !== backgroundSignature(current)) {
          pendingBackground = current;
          backgroundUpdateText.textContent =
            '目标或材料已有更新。当前正在查看的内容仍保留，可在完成编辑后加载更新。';
          backgroundReload.textContent = '加载更新';
          backgroundUpdate.hidden = false;
        } else {
          pendingBackground = null;
          backgroundUpdate.hidden = true;
        }
      } else if (backgroundBuilt) {
        pendingBackground = null;
        backgroundUpdateText.textContent = '目标与材料暂未完整加载，当前内容仍保留。';
        backgroundReload.textContent = '重新读取背景';
        backgroundUpdate.hidden = false;
      }
      candidates.splice(0, candidates.length, ...newestCandidates(current.candidates.records));
      detail.candidates = current.candidates;
      detail.feedback = current.feedback;
      detail.issues = [
        ...(detail.issues || []).filter(
          (item: any) => item.section !== 'candidates' && item.section !== 'feedback',
        ),
        ...(current.issues || []).filter(
          (item: any) => item.section === 'candidates' || item.section === 'feedback',
        ),
      ];
      delete detail.resultsRefreshState;
      refreshSummary();
    } catch {
      if (ctx.signal.aborted || reading !== resultReadVersion) return;
      detail.resultsRefreshState = 'unavailable';
      refreshSummary();
    }
  }
  const creationSettled = new Set<string>();
  ctx.content.addEventListener(
    'clinx-delivery-state',
    (event: Event) => {
      const value = (event as CustomEvent).detail;
      if (
        ctx.signal.aborted ||
        value?.driver !== 'native-goal' ||
        value.taskId !== id ||
        typeof value.id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(value.id)
      )
        return;
      if (!creationSettled.has(value.id)) {
        creationSettled.add(value.id);
        void settleMaterialCreation(ctx, value).catch(() => {
          if (!ctx.signal.aborted)
            notify('处理记录已确认，本机创建草稿暂时未能清理；可以稍后重新核对。');
        });
      }
      const changed = detail.delivery?.id !== value.id;
      detail.delivery = value;
      refreshSummary();
      const key = value.id + ':' + value.state;
      if (
        (changed || ['awaiting-review', 'stopped'].includes(value.state)) &&
        !refreshedDeliveryStates.has(key)
      ) {
        refreshedDeliveryStates.add(key);
        void refreshSnapshot(value);
      }
    },
    { signal: ctx.signal },
  );
  ctx.signal.addEventListener(
    'abort',
    () => {
      resultReadVersion++;
      preparationReadVersion++;
      executionController?.abort();
      resultsController?.abort();
      backgroundController?.abort();
    },
    { once: true },
  );
  ctx.content.replaceChildren(
    title,
    teamPreparation,
    preparationNotice,
    el('div', { className: 'task-information-area' }, background, feedbackHistory),
    mobileSwitcher,
    workspace,
  );
  mountExecution();
  mountResults();
  refreshSummary();
  const requestedView = initialQuery.get('view');
  if (requestedView === 'requirement' || requestedView === 'feedback')
    revealInformation(requestedView, true, false);
}
async function renderResults(
  ctx: ViewContext,
  detail: any,
  content: HTMLElement,
  onSelection?: (query: URLSearchParams) => void,
): Promise<void> {
  if (sectionUnavailable(detail, 'candidates')) {
    content.append(unavailableSection(ctx, 'candidates'));
    return;
  }
  const candidates = newestCandidates(detail.candidates.records);
  const historyPartial = Boolean(detail.candidates.truncated || detail.candidates.issues?.length);
  const requested = ctx.query.get('candidate');
  const requestedDigest = ctx.query.get('candidateDigest');
  const explicitSelection = ctx.query.has('candidate') || ctx.query.has('candidateDigest');
  const chosen = explicitSelection
    ? ctx.query.getAll('candidate').length === 1 &&
      ctx.query.getAll('candidateDigest').length <= 1 &&
      (!requestedDigest || /^[a-f0-9]{64}$/.test(requestedDigest))
      ? candidates.find(
          (item: any) =>
            item.reference.id === requested &&
            (!requestedDigest || item.reference.digest === requestedDigest),
        )
      : undefined
    : candidates[0];
  const missingSelection = () =>
    emptyState(
      '这版成果暂时无法读取',
      '原链接与版本选择已保留，可以重新读取，或明确选择另一版成果。',
      button('重新读取成果', ctx.refresh, 'button secondary'),
    );
  if (!candidates.length) {
    content.append(
      explicitSelection
        ? missingSelection()
        : historyPartial
          ? emptyState(
              '成果尚未完整加载',
              '暂时无法完整显示成果，请重新读取。你的需求和已选版本仍保留。',
              button('重新读取成果', ctx.refresh, 'button secondary'),
            )
          : emptyState(
              '成果会出现在这里',
              '处理完成后，在这里阅读、预览和提出修改。你可以继续补充目标或材料。',
              button(
                '继续交流',
                () => ctx.navigate(workUrl(detail.work.id, '?view=work')),
                'button secondary',
              ),
            ),
    );
    return;
  }
  const picker = el(
    'select',
    { className: 'input', 'aria-label': '成果版本' },
    !chosen
      ? el('option', { value: '', selected: true, disabled: true }, '选择另一版已保存成果')
      : null,
    candidates.map((item: any) =>
      el(
        'option',
        { value: item.reference.id, selected: item === chosen },
        (item.title || '工作成果') + ' · ' + formatDate(item.createdAt),
      ),
    ),
  );
  const viewer = el('div', { className: 'result-surface', 'aria-label': '当前成果阅读区' });
  const partialText = el('span', {});
  const partialNotice = el(
    'div',
    { className: 'notice warning work-attention', role: 'status', hidden: !historyPartial },
    partialText,
    button('重新读取成果', ctx.refresh, 'button secondary small'),
  );
  partialText.textContent = '当前显示 ' + candidates.length + ' 份成果，部分成果尚未加载。';
  const versionTools = el(
    'div',
    {
      className: 'result-version-bar task-result-tools',
      hidden: candidates.length <= 1 && !!chosen && !historyPartial,
    },
    el('label', { className: 'task-version-control' }, el('span', {}, '版本'), picker),
  );
  const indexMessage = el('span', {});
  const newResult = button(
    '查看新成果',
    () => {
      const latest = candidates[0];
      if (!latest) return;
      picker.value = latest.reference.id;
      indexNotice.hidden = true;
      void show(true);
    },
    'button secondary small',
  );
  const indexNotice = el(
    'div',
    { className: 'notice task-result-update', role: 'status', hidden: true },
    indexMessage,
    newResult,
  );
  const resultTitle = el('h3', {}, chosen?.title || '所选成果');
  const resultSavedAt = el('p', { className: 'muted' });
  const resultTopline = el(
    'header',
    { className: 'result-heading task-result-heading' },
    el('div', {}, resultTitle, resultSavedAt),
    versionTools,
  );
  content.append(resultTopline, partialNotice, indexNotice, viewer);
  let selectedReference = chosen?.reference;
  let selectedCreatedAt = chosen?.createdAt;
  let version = 0;
  let viewController: AbortController | null = null;
  let fileController: AbortController | null = null;
  let refreshFileFeedback: (() => void) | null = null;
  content.addEventListener('clinx-feedback-index', () => refreshFileFeedback?.(), {
    signal: ctx.signal,
  });
  ctx.signal.addEventListener(
    'abort',
    () => {
      version++;
      viewController?.abort();
      fileController?.abort();
    },
    { once: true },
  );
  const updateQuery = (
    candidate: any,
    file?: any,
    component?: string,
    preserveComponent = false,
  ) => {
    const query = new URLSearchParams(ctx.query);
    query.set('view', 'results');
    query.set('candidate', candidate.id);
    query.set('candidateDigest', candidate.digest);
    if (file) query.set('artifact', file.id);
    if (component) query.set('component', component);
    else if (!preserveComponent) query.delete('component');
    ctx.query = query;
    if (onSelection) onSelection(query);
    else history.replaceState(history.state, '', workUrl(detail.work.id, '?' + query));
  };
  const show = async (changed = false) => {
    const current = ++version;
    refreshFileFeedback = null;
    viewController?.abort();
    fileController?.abort();
    const controller = new AbortController();
    viewController = controller;
    const signal = controller.signal;
    viewer.replaceChildren(el('p', { className: 'muted' }, '正在读取这一版成果…'));
    delete viewer.dataset.candidateId;
    delete viewer.dataset.candidateDigest;
    const selected = candidates.find((item: any) => item.reference.id === picker.value);
    if (!selected) {
      viewer.replaceChildren(missingSelection());
      return;
    }
    selectedReference = selected.reference;
    selectedCreatedAt = selected.createdAt;
    resultTitle.textContent = selected.title || '所选成果';
    resultSavedAt.textContent = '保存于 ' + formatDate(selected.createdAt);
    if (changed) {
      indexNotice.hidden = true;
      ctx.query.delete('artifact');
      ctx.query.delete('component');
      ctx.query.delete('observation');
      ctx.query.delete('observationDigest');
      updateQuery(selected.reference);
    }
    try {
      const requestedObservation = ctx.query.get('observation');
      const requestedObservationDigest = ctx.query.get('observationDigest');
      const observationExplicit =
        ctx.query.has('observation') || ctx.query.has('observationDigest');
      const observationQuery = new URLSearchParams({ digest: selected.reference.digest });
      const validObservationQuery =
        observationExplicit &&
        ctx.query.getAll('observation').length === 1 &&
        ctx.query.getAll('observationDigest').length === 1 &&
        /^[a-f0-9-]{36}$/.test(requestedObservation || '') &&
        /^[a-f0-9]{64}$/.test(requestedObservationDigest || '');
      if (validObservationQuery) {
        observationQuery.set('observation', requestedObservation!);
        observationQuery.set('observationDigest', requestedObservationDigest!);
      }
      const result = await api(
        '/api/product/work/' +
          encodeURIComponent(detail.work.id) +
          '/candidates/' +
          encodeURIComponent(selected.reference.id) +
          '?' +
          observationQuery,
        { signal },
      );
      if (current !== version || signal.aborted || ctx.signal.aborted || !viewer.isConnected)
        return;
      if (
        result.id !== selected.reference.id ||
        result.digest !== selected.reference.digest ||
        result.originalIntegrity !== 'matches'
      )
        throw new Error('读取结果与所选成果版本不一致，请重新核对原版本。');
      updateQuery(result, undefined, undefined, true);
      viewer.dataset.candidateId = result.id;
      viewer.dataset.candidateDigest = result.digest;
      resultTitle.textContent = result.title || '交付成果';
      resultSavedAt.textContent = '保存于 ' + formatDate(result.createdAt);
      viewer.replaceChildren();
      const entries = result.entries || [];
      const observationIndex = result.observations;
      const selectedObservation =
        validObservationQuery &&
        observationIndex?.selected?.state === 'available' &&
        observationIndex.selected.reference?.id === requestedObservation &&
        observationIndex.selected.reference?.digest === requestedObservationDigest
          ? observationIndex.selected
          : null;
      const observationRows = Array.isArray(observationIndex?.records)
        ? observationIndex.records
        : [];
      const selectObservation = (reference?: { id: string; digest: string }) => {
        ctx.query.delete('observation');
        ctx.query.delete('observationDigest');
        if (reference) {
          ctx.query.set('observation', reference.id);
          ctx.query.set('observationDigest', reference.digest);
        }
        updateQuery(result, undefined, undefined, true);
        void show();
      };
      const runtimeLabel = (row: any) =>
        row.historicalRelation === 'recorded-match'
          ? '该次捕获与本版相符'
          : row.historicalRelation === 'mismatch'
            ? '该次捕获与本版不符'
            : '该次捕获尚不能核对版本';
      if (
        observationRows.length ||
        observationExplicit ||
        observationIndex?.truncated ||
        observationIndex?.issues?.length
      ) {
        const section = el('section', { className: 'work-block stack', 'aria-label': '运行观察' });
        section.append(el('h4', {}, '运行观察'));
        if (selectedObservation)
          section.append(
            el(
              'p',
              { className: 'muted' },
              '已选：' +
                runtimeLabel(selectedObservation) +
                ' · ' +
                formatDate(selectedObservation.observedAt) +
                '。仅代表该次捕获，不证明入口当前状态。',
            ),
            button('取消关联观察', () => selectObservation(), 'button quiet small'),
          );
        else if (observationExplicit)
          section.append(
            el(
              'p',
              { className: 'notice warning' },
              '所选观察不可用或已变化，保留原选择，不替换为其他记录。',
            ),
            button('取消关联观察', () => selectObservation(), 'button quiet small'),
          );
        else
          section.append(
            el(
              'p',
              { className: 'muted' },
              '可选择实际体验对应的运行观察，将其与反馈关联。未选择时，仅针对成果版本反馈。',
            ),
          );
        if (observationRows.length)
          section.append(
            el(
              'details',
              { className: 'work-advanced', open: !selectedObservation },
              el('summary', {}, '查看已记录的运行观察（' + observationRows.length + '）'),
              ...observationRows.map((row: any) => {
                const ref = row.reference;
                const available =
                  row.state === 'available' &&
                  /^[a-f0-9-]{36}$/.test(ref?.id || '') &&
                  /^[a-f0-9]{64}$/.test(ref?.digest || '');
                const chosen =
                  selectedObservation?.reference?.id === ref?.id &&
                  selectedObservation?.reference?.digest === ref?.digest;
                return el(
                  'div',
                  { className: 'section-heading' },
                  el(
                    'div',
                    { className: 'stack' },
                    el('span', {}, available ? runtimeLabel(row) : '观察原件待核对'),
                    row.observedAt
                      ? el('small', { className: 'muted' }, formatDate(row.observedAt))
                      : null,
                  ),
                  available && !chosen
                    ? button('核对这次观察', () => selectObservation(ref), 'button secondary small')
                    : chosen
                      ? el('small', { className: 'muted' }, '已选择')
                      : null,
                );
              }),
            ),
          );
        if (observationIndex?.truncated || observationIndex?.issues?.length)
          section.append(
            el(
              'p',
              { className: 'muted' },
              '观察记录未完整列出，可重新读取；已知原始观察链接仍可直接核对。',
            ),
          );
        viewer.append(section);
      }
      if (entries.length)
        viewer.append(
          el(
            'section',
            { className: 'task-result-entries', 'aria-label': '打开成果' },
            el(
              'div',
              { className: 'actions' },
              entries.map((entry: any) => {
                if (entry.kind === 'device' && typeof entry.locator === 'string')
                  return el(
                    'div',
                    { className: 'stack' },
                    el('strong', {}, entry.label || entry.title || '在设备上打开'),
                    el('code', {}, entry.locator),
                  );
                const url = entry.url || entry.href;
                const destination = url
                  ? link(entry.label || entry.title || '打开已记录入口', url, 'button primary')
                  : null;
                return destination && destination.getAttribute('aria-disabled') !== 'true'
                  ? destination
                  : el(
                      'span',
                      { className: 'meta' },
                      entry.label || entry.title || '请在对应的应用中打开',
                    );
              }),
            ),
            el(
              'p',
              { className: 'muted' },
              '入口地址来自这版成果的记录；实际运行版本、可用性与业务行为仍需体验核对。',
            ),
          ),
        );
      const verification = el('section', { className: 'work-block stack' });
      const verificationSummary = el(
        'div',
        { className: 'result-verification-summary stack', role: 'status' },
        el('p', { className: 'muted' }, '正在查看这版成果的检查结果…'),
      );
      const evidence = el(
        'details',
        { className: 'work-advanced result-evidence' },
        el('summary', {}, '验证详情'),
        verification,
      );
      viewer.append(
        el(
          'section',
          { className: 'result-verification', 'aria-label': '验证概况' },
          verificationSummary,
        ),
      );
      void showVerification(
        detail,
        selected.reference,
        verification,
        signal,
        verificationSummary,
        selectedObservation?.reference,
      );
      if (result.limitations?.length)
        viewer.append(
          el(
            'div',
            { className: 'notice warning' },
            el('strong', {}, '本版仍需注意'),
            result.limitations.map((item: string) => el('p', {}, item)),
          ),
        );
      const allArtifacts = Array.isArray(result.artifacts) ? result.artifacts : [];
      const components = Array.isArray(result.components) ? result.components : [];
      const declaredIds = [
        ...new Set<string>(components.flatMap((component: any) => component.artifacts || [])),
      ];
      const declaredArtifacts = declaredIds
        .map((id) => allArtifacts.find((item: any) => item.id === id))
        .filter(Boolean);
      const artifacts = [
        ...declaredArtifacts,
        ...allArtifacts.filter((item: any) => !declaredIds.includes(item.id)),
      ];
      const fileNav = el('div', {
        className: 'result-file-nav task-result-file-tabs',
        'aria-label': '此版交付文件',
        hidden: artifacts.length <= 1,
      });
      const reader = el('section', { className: 'result-reader', 'aria-label': '成果正文' });
      const context = el('div', { className: 'result-reading-context task-result-context' });
      const feedbackHost = el('section', {
        className: 'result-feedback',
        'aria-label': '当前成果反馈',
      });
      const fileButtons = new Map<string, HTMLButtonElement>();
      let fileVersion = 0;
      const showFile = async (artifact: any, explicit = false) => {
        const selectedFile = ++fileVersion;
        fileController?.abort();
        const reading = new AbortController();
        fileController = reading;
        feedbackHost.replaceChildren();
        for (const [id, control] of fileButtons) {
          control.classList.toggle('active', id === artifact.id);
          control.setAttribute('aria-pressed', String(id === artifact.id));
        }
        const owners = components.filter((component: any) =>
          component.artifacts.includes(artifact.id),
        );
        if (explicit) ctx.query.delete('component');
        const requestedComponent =
          ctx.query.getAll('component').length > 1
            ? '__invalid_component_selection__'
            : ctx.query.get('component');
        let selectedComponent = requestedComponent
          ? owners.find((component: any) => component.id === requestedComponent)
          : owners.length === 1
            ? owners[0]
            : undefined;
        const actions = el('div', { className: 'actions' });
        const summary = el('p', { className: 'muted' });
        const description = el(
          'details',
          { className: 'task-result-description', hidden: true },
          el('summary', {}, '查看成果说明'),
          summary,
        );
        const componentPicker = el(
          'select',
          { className: 'input', 'aria-label': '反馈对应组件' },
          el('option', { value: '' }, '选择要反馈的组件'),
          owners.map((component: any) => el('option', { value: component.id }, component.title)),
        );
        const drawFeedback = () => {
          feedbackHost.replaceChildren();
          summary.textContent = selectedComponent?.summary || '';
          description.hidden = !summary.textContent;
          if (!selectedComponent) {
            if (owners.length > 1 || requestedComponent)
              feedbackHost.append(
                el('p', { className: 'muted' }, '选择该文件所属的组件后，可以对其提出修改。'),
              );
            return;
          }
          if (sectionUnavailable(detail, 'feedback')) {
            feedbackHost.append(
              el(
                'p',
                { className: 'notice warning' },
                '这版成果的既有反馈暂时无法读取。可重新读取后核对处理进展。',
              ),
              button('重新读取反馈', ctx.refresh, 'button quiet small'),
            );
          } else {
            const related = (detail.feedback?.records || []).filter((item: any) => {
              const origin = item.report?.resultContext?.origin;
              return (
                origin?.kind === 'candidate' &&
                origin.id === result.id &&
                origin.digest === result.digest &&
                origin.component === selectedComponent.id
              );
            });
            if (related.length)
              feedbackHost.append(
                el(
                  'div',
                  { className: 'result-related-feedback' },
                  el('h4', {}, '这版成果的反馈'),
                  related.map((item: any) =>
                    el(
                      'article',
                      { className: 'work-feedback-item' },
                      el('p', {}, item.report?.actual || '已保存的反馈'),
                      item.report?.expected
                        ? el('p', { className: 'muted' }, '期望：' + item.report.expected)
                        : null,
                      feedbackActions(ctx, detail.work.id, item),
                    ),
                  ),
                ),
              );
          }
        };
        const feedbackObservation = () =>
          selectedObservation?.components?.some((row: any) => row.id === selectedComponent?.id)
            ? selectedObservation.reference
            : undefined;
        const observationBlocksFeedback = () => observationExplicit && !feedbackObservation();
        const revise = button(
          '提出修改',
          () => {
            if (!selectedComponent || !detail.capabilities?.feedback || observationBlocksFeedback())
              return;
            feedbackHost.replaceChildren(
              feedbackPanel(
                ctx,
                detail,
                result,
                selectedComponent,
                () => drawFeedback(),
                feedbackObservation(),
              ),
            );
            feedbackHost.querySelector('textarea')?.focus();
            feedbackHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          },
          'button secondary',
        );
        revise.hidden = !detail.capabilities?.feedback;
        refreshFileFeedback = () => {
          if (
            signal.aborted ||
            current !== version ||
            selectedFile !== fileVersion ||
            !feedbackHost.isConnected ||
            feedbackHost.querySelector('.result-feedback-editor')
          )
            return;
          const restoreFocus = feedbackHost.contains(document.activeElement);
          drawFeedback();
          if (restoreFocus) {
            if (!revise.hidden && !revise.disabled) revise.focus({ preventScroll: true });
            else {
              context.tabIndex = -1;
              context.focus({ preventScroll: true });
            }
          }
        };
        const setComponent = (changedByUser = false) => {
          componentPicker.value = selectedComponent?.id || '';
          revise.disabled = !selectedComponent || observationBlocksFeedback();
          revise.title = observationBlocksFeedback()
            ? '所选观察无法关联此组件，请核对或取消关联观察。'
            : '';
          const pendingFeedback =
            selectedComponent &&
            readDraft<any>(
              resultFeedbackDraftKey(
                detail.work.id,
                result.id,
                selectedComponent.id,
                feedbackObservation(),
              ),
            )?.pending;
          revise.textContent = pendingFeedback ? '核对已提交反馈' : '提出修改';
          updateQuery(
            result,
            artifact,
            selectedComponent?.id,
            !!requestedComponent && !selectedComponent && !changedByUser,
          );
          drawFeedback();
        };
        componentPicker.addEventListener('change', () => {
          selectedComponent = owners.find(
            (component: any) => component.id === componentPicker.value,
          );
          setComponent(true);
        });
        actions.append(
          owners.length > 1 || (requestedComponent && !selectedComponent)
            ? componentPicker
            : document.createDocumentFragment(),
          revise,
        );
        context.replaceChildren(
          el(
            'div',
            { className: 'section-heading' },
            el(
              'h4',
              { hidden: artifacts.length > 1 },
              artifact.name || '成果文件 ' + (artifacts.indexOf(artifact) + 1),
            ),
            actions,
          ),
          description,
        );
        setComponent();
        if (artifact.kind === 'local') {
          await readArtifact(detail.work.id, result, artifact, reader, reading.signal);
        } else {
          reader.replaceChildren(
            emptyState(
              '请在对应的应用中查看这份成果',
              '这份成果暂时无法在页面内预览，请使用它提供的打开入口。',
            ),
          );
        }
        if (current !== version || selectedFile !== fileVersion || reading.signal.aborted) return;
      };
      for (const [index, artifact] of artifacts.entries()) {
        const owners = components.filter((component: any) =>
          component.artifacts.includes(artifact.id),
        );
        const control = button('', () => showFile(artifact, true), 'result-file');
        control.dataset.artifactId = artifact.id;
        control.append(
          icon('file'),
          el(
            'span',
            {},
            el('strong', {}, artifact.name || '成果文件 ' + (index + 1)),
            el('small', {}, owners.map((component: any) => component.title).join('、')),
          ),
        );
        fileButtons.set(artifact.id, control);
        fileNav.append(control);
      }
      viewer.append(
        el(
          'div',
          { className: 'result-files task-result-files' },
          fileNav,
          el('div', { className: 'result-document' }, context, reader, feedbackHost),
        ),
        evidence,
      );
      const hasRetainedPublication = () =>
        Boolean(
          readDraft('team-publication:' + detail.work.id + ':' + result.id + ':bundle') ||
          components.some((component: any) =>
            readDraft('team-publication:' + detail.work.id + ':' + result.id + ':' + component.id),
          ),
        );
      const publicationNotice = el(
        'div',
        {
          className: 'notice work-attention',
          role: 'status',
          'aria-label': '团队提交记录',
          hidden: !hasRetainedPublication(),
        },
        el('span', {}, '这版成果有团队提交记录，可以查看提交状态和团队审阅入口。'),
        button(
          '查看分享状态',
          () => {
            delivery.open = true;
            delivery.scrollIntoView({ behavior: 'smooth', block: 'start' });
          },
          'button secondary small',
        ),
      );
      const refreshPublicationNotice = () => {
        publicationNotice.hidden = !hasRetainedPublication();
      };
      const delivery = el(
        'details',
        { className: 'work-advanced result-delivery', open: hasRetainedPublication() },
        el('summary', {}, '交付组合与团队审阅'),
        components.map((component: any) =>
          el(
            'section',
            { className: 'work-block' },
            el('h4', {}, component.title),
            component.summary ? el('p', {}, component.summary) : null,
            component.dependsOn?.length
              ? el(
                  'p',
                  { className: 'muted' },
                  '依赖：' +
                    component.dependsOn
                      .map(
                        (id: string) => components.find((item: any) => item.id === id)?.title || id,
                      )
                      .join('、'),
                )
              : null,
            teamPublicationControl(ctx, detail, result, component, refreshPublicationNotice),
          ),
        ),
        el(
          'details',
          {},
          el('summary', {}, '查看完整版本身份'),
          el('p', { className: 'meta' }, '候选标识：' + result.id),
          el('p', { className: 'meta' }, '内容摘要：' + result.digest),
        ),
      );
      viewer.append(delivery);
      viewer.prepend(publicationNotice);
      const requestedArtifact = ctx.query.get('artifact');
      const requestedComponent =
        ctx.query.getAll('component').length === 1
          ? components.find((item: any) => item.id === ctx.query.get('component'))
          : undefined;
      const preferred = ctx.query.has('component')
        ? (requestedComponent?.artifacts || [])
            .map((id: string) => artifacts.find((item: any) => item.id === id))
            .filter(Boolean)
        : declaredArtifacts.length
          ? declaredArtifacts
          : artifacts;
      const selectedArtifact = ctx.query.has('artifact')
        ? ctx.query.getAll('artifact').length === 1
          ? artifacts.find((item: any) => item.id === requestedArtifact)
          : undefined
        : preferred.find((item: any) => item.kind === 'local') || preferred[0];
      if (
        artifacts.length === 1 &&
        (!selectedArtifact || (ctx.query.has('component') && !requestedComponent))
      )
        fileNav.hidden = false;
      if (selectedArtifact) await showFile(selectedArtifact);
      else
        reader.replaceChildren(
          emptyState(
            ctx.query.has('artifact')
              ? '指定文件不在这版成果中'
              : ctx.query.has('component') && !requestedComponent
                ? '指定组件不在这版成果中'
                : '这版成果没有可阅读的文件',
            ctx.query.has('artifact') || ctx.query.has('component')
              ? '原选择已保留，请从此版文件清单明确选择要阅读的内容。'
              : '可以查看已保存的说明，或通过提供的入口打开成果。',
          ),
        );
    } catch (error) {
      if (current !== version || signal.aborted || ctx.signal.aborted || !viewer.isConnected)
        return;
      const wrongVersion =
        error instanceof Error &&
        error.message === '读取结果与所选成果版本不一致，请重新核对原版本。';
      viewer.replaceChildren(
        el(
          'p',
          { className: 'notice error' },
          wrongVersion
            ? '读取到的内容与所选版本不一致，已停止显示。请重新读取这一版成果。'
            : (error as any)?.status === 403
              ? '你目前没有权限读取这版成果，请联系项目负责人。'
              : '这版成果暂时无法显示。请重新读取，你选择的版本仍保留。',
        ),
        button('重新读取这一版成果', () => show(), 'button secondary'),
        el(
          'details',
          { className: 'work-technical-details' },
          el('summary', {}, '技术详情'),
          el('p', {}, errorMessage(error)),
        ),
      );
    }
  };
  picker.addEventListener('change', () => void show(true));
  content.addEventListener(
    'clinx-results-index',
    () => {
      if (ctx.signal.aborted || sectionUnavailable(detail, 'candidates')) return;
      const next = newestCandidates(detail.candidates.records);
      const retained = selectedReference;
      const matching = retained
        ? next.find(
            (item: any) =>
              item.reference.id === retained.id && item.reference.digest === retained.digest,
          )
        : requested &&
            ctx.query.getAll('candidate').length === 1 &&
            ctx.query.getAll('candidateDigest').length <= 1 &&
            (!requestedDigest || /^[a-f0-9]{64}$/.test(requestedDigest))
          ? next.find(
              (item: any) =>
                item.reference.id === requested &&
                (!requestedDigest || item.reference.digest === requestedDigest),
            )
          : undefined;
      candidates.splice(0, candidates.length, ...next);
      picker.replaceChildren(
        ...(!matching
          ? [
              el(
                'option',
                {
                  value: retained ? 'retained:' + retained.id + ':' + retained.digest : '',
                  selected: true,
                  disabled: true,
                },
                retained ? '正在阅读的版本暂未出现在列表中' : '选择另一版已保存成果',
              ),
            ]
          : []),
        ...candidates.map((item: any) =>
          el(
            'option',
            {
              value: item.reference.id,
              selected: item === matching,
            },
            (item.title || '工作成果') + ' · ' + formatDate(item.createdAt),
          ),
        ),
      );
      const partial = Boolean(detail.candidates.truncated || detail.candidates.issues?.length);
      partialNotice.hidden = !partial;
      partialText.textContent = '当前显示 ' + candidates.length + ' 份成果，部分成果尚未加载。';
      versionTools.hidden = candidates.length <= 1 && !!matching && !partial;
      const latest = candidates[0];
      const newer =
        latest &&
        retained &&
        latest.reference.id !== retained.id &&
        Number.isFinite(Date.parse(latest.createdAt)) &&
        Number.isFinite(Date.parse(selectedCreatedAt)) &&
        Date.parse(latest.createdAt) > Date.parse(selectedCreatedAt);
      indexNotice.hidden = !newer && !(retained && !matching);
      indexMessage.textContent =
        retained && !matching
          ? '当前保留已读取的版本；它暂未出现在最新成果列表中。'
          : '有更新的成果。当前阅读和修改内容保持不变。';
      newResult.hidden =
        !latest ||
        (latest.reference.id === retained?.id && latest.reference.digest === retained?.digest);
      newResult.textContent = newer ? '查看新成果' : '查看已加载成果';
      // A previously missing explicit link may become readable; never substitute
      // a different id or digest when that requested version is still absent.
      if (!retained && matching) void show();
    },
    { signal: ctx.signal },
  );
  await show();
}
async function showVerification(
  detail: any,
  reference: any,
  content: HTMLElement,
  signal: AbortSignal,
  overview?: HTMLElement,
  observation?: { id: string; digest: string },
): Promise<void> {
  const selection =
    '?' +
    new URLSearchParams({
      candidate: reference.id,
      candidateDigest: reference.digest,
      ...(observation
        ? { observation: observation.id, observationDigest: observation.digest }
        : {}),
    });
  content.append(
    el('h3', {}, '运行观察与验收'),
    el('p', { className: 'muted' }, '正在核对已保存的观察与验收依据…'),
  );
  try {
    const review = await api(detail.links.results + selection, { signal });
    const current = review.candidates?.records?.find(
      (item: any) =>
        (item.reference?.id || item.id) === reference.id &&
        (item.reference?.digest || item.digest) === reference.digest,
    );
    const runtime = el('div', { className: 'stack' });
    for (const component of current?.components || []) {
      const observed = component.runtime;
      const title = component.title || component.id || '成果组件';
      const label =
        observed?.relation === 'recorded-match' && observed.freshness === 'within-window'
          ? '该次捕获与本版相符'
          : observed?.relation === 'mismatch'
            ? '观测与本版不符'
            : observed?.freshness === 'expired'
              ? '已有观测已过期'
              : '尚无可确认的运行观测';
      runtime.append(
        el(
          'div',
          { className: 'actions' },
          el('strong', {}, title),
          badge(
            label,
            observed?.relation === 'mismatch'
              ? 'red'
              : observed?.relation === 'recorded-match' && observed?.freshness === 'within-window'
                ? 'green'
                : 'neutral',
          ),
          observed?.observedAt
            ? el('small', { className: 'muted' }, formatDate(observed.observedAt))
            : null,
        ),
      );
    }
    if (!runtime.childElementCount)
      runtime.append(el('p', { className: 'muted' }, '尚无本版成果的可确认运行观测。'));
    const requirements = review.requirements || [];
    const receiptRecords = (review.receipts?.records || []).filter((record: any) => {
      const target = record.candidate?.selection;
      return (
        target?.id === reference.id &&
        target.digest === reference.digest &&
        (!observation ||
          (target.observation?.id === observation.id &&
            target.observation.digest === observation.digest))
      );
    });
    if (overview) {
      const identityMatches = (current?.reference?.digest || current?.digest) === reference.digest;
      const components =
        identityMatches && Array.isArray(current?.components) ? current.components : [];
      const mismatched = components.filter(
        (item: any) => item.runtime?.relation === 'mismatch',
      ).length;
      const label = !identityMatches
        ? '检查结果待确认'
        : receiptRecords.length
          ? '已关联 ' + receiptRecords.length + ' 次检查'
          : '本版尚无关联检查';
      const next = !identityMatches
        ? '暂时无法确认这版成果的检查记录，请刷新重试。'
        : receiptRecords.length
          ? '可在验证详情打开准确的原始运行记录。关联与历史检查不代表当前运行或业务验收。'
          : '任务级检查不能直接证明本版成果。可先体验成果或针对本版重新检查。';
      overview.replaceChildren(
        el(
          'p',
          { className: 'result-check-status' },
          badge(label, identityMatches ? 'neutral' : 'amber'),
          el('span', { className: 'muted' }, next),
        ),
      );
      if (mismatched)
        overview.append(
          el(
            'p',
            { className: 'notice warning' },
            '已有运行检查与这版成果不一致，暂不能据此确认效果。请在“验证详情”中查看。',
          ),
        );
    }
    const labels: Record<string, string> = {
      passed: '满足',
      pass: '满足',
      satisfied: '满足',
      supported: '已有支持依据',
      failed: '未满足',
      fail: '未满足',
      unsatisfied: '未满足',
      unresolved: '待确认',
      unknown: '待确认',
      'not-assessed': '尚未核验',
      'not-applicable': '不适用',
    };
    content.replaceChildren(
      el(
        'div',
        { className: 'section-heading' },
        el('h3', {}, '运行观察与验收'),
        link(
          '查看完整核验依据',
          '/tasks/' + encodeURIComponent(detail.work.id) + '/results#' + selection.slice(1),
          'button secondary small',
        ),
      ),
      runtime,
    );
    content.append(el('h4', {}, '本版关联的检查记录'));
    if (receiptRecords.length) {
      content.append(
        el(
          'div',
          { className: 'stack' },
          receiptRecords.slice(0, 8).map((record: any) => {
            const target = record.candidate.selection;
            const query = new URLSearchParams({
              candidate: target.id,
              candidateDigest: target.digest,
              ...(target.observation
                ? {
                    observation: target.observation.id,
                    observationDigest: target.observation.digest,
                  }
                : {}),
              receipt: record.path,
              claim: record.claim,
              receiptDigest: record.receiptDigest,
            });
            return el(
              'div',
              { className: 'section-heading' },
              el(
                'div',
                { className: 'stack' },
                el('strong', {}, record.claim),
                el(
                  'small',
                  { className: 'muted' },
                  formatDate(record.finishedAt) +
                    ' · ' +
                    record.checks +
                    ' 项检查 · ' +
                    (target.observation ? '准确观察已关联' : '未指定运行观察'),
                ),
                record.candidate.archiveState === 'unconfirmed'
                  ? el('small', { className: 'muted' }, '运行结束时归档未确认')
                  : null,
              ),
              link(
                '查看本次检查',
                '/tasks/' + encodeURIComponent(detail.work.id) + '/results#' + query,
                'button secondary small',
              ),
            );
          }),
        ),
      );
    } else
      content.append(el('p', { className: 'muted' }, '未发现与所选成果及观察明确关联的检查。'));
    if (receiptRecords.length > 8 || review.receipts?.truncated || review.receipts?.issues?.length)
      content.append(
        el(
          'p',
          { className: 'muted' },
          '检查记录未完整列出；可通过已知原始记录链接核对，不能以未列出推断未执行。',
        ),
      );
    if (requirements.length)
      content.append(
        el('h4', {}, '任务级验收要求（不代表本版结论）'),
        el(
          'div',
          { className: 'table-wrap' },
          el(
            'table',
            { className: 'data-table' },
            el(
              'tbody',
              {},
              requirements.map((item: any) =>
                el(
                  'tr',
                  {},
                  el('td', {}, item.description),
                  el('td', {}, badge(labels[item.disposition] || '待核对')),
                  el(
                    'td',
                    { className: 'muted' },
                    item.checks?.length
                      ? item.checks.length + ' 项技术检查'
                      : item.external?.length
                        ? '需要外部依据'
                        : '待补充依据',
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    else
      content.append(
        el(
          'p',
          { className: 'muted' },
          '当前需求尚未整理明确的验收项。可以在继续工作中补充期望行为与验收标准。',
        ),
      );
    content.append(
      el(
        'small',
        { className: 'muted' },
        '运行观测说明记录时刻的状态；文件完整、技术检查和业务验收各自保留结论。',
      ),
    );
  } catch (error) {
    if (signal.aborted) return;
    overview?.replaceChildren(
      el(
        'p',
        { className: 'muted' },
        '检查结果暂时无法加载，尚不能确认是否满足要求。请刷新页面重试，也可以先查看成果。',
      ),
    );
    content.replaceChildren(
      el('h3', {}, '运行观察与验收'),
      el(
        'p',
        { className: 'notice warning' },
        '核验依据暂时不可读，当前不作通过判断。' + errorMessage(error),
      ),
      link(
        '打开核验详情',
        '/tasks/' + encodeURIComponent(detail.work.id) + '/results' + selection,
        'button secondary',
      ),
    );
  }
}

async function readArtifact(
  workId: string,
  candidate: { id: string; digest: string },
  artifact: any,
  host: HTMLElement,
  signal: AbortSignal,
): Promise<void> {
  const expectedHref =
    '/api/product/work/' +
    encodeURIComponent(workId) +
    '/candidates/' +
    encodeURIComponent(candidate.id) +
    '/artifacts/' +
    encodeURIComponent(artifact.id) +
    '?digest=' +
    encodeURIComponent(candidate.digest);
  const read = async () => {
    host.replaceChildren(el('p', { className: 'muted' }, '正在读取这份成果…'));
    try {
      if (
        artifact.href !== expectedHref ||
        artifact.downloadHref !== expectedHref + '&download=1' ||
        !/^[a-f0-9]{64}$/.test(artifact.sha256 || '') ||
        !Number.isSafeInteger(artifact.bytes)
      )
        throw new Error('文件入口与所选成果不一致，请重新读取这一版成果。');
      const response = await api(expectedHref, { signal });
      const value = response.content || response;
      if (
        value.candidate?.id !== candidate.id ||
        value.candidate?.digest !== candidate.digest ||
        value.artifact !== artifact.id ||
        value.sha256 !== artifact.sha256 ||
        value.bytes !== artifact.bytes ||
        value.downloadHref !== expectedHref + '&download=1'
      )
        throw new Error('文件回执与所选成果不一致，已停止读取。');
      const bytes = await readBytes(expectedHref + '&download=1', signal);
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
      if (bytes.byteLength !== artifact.bytes || digest !== artifact.sha256)
        throw new Error('文件内容与这版成果不一致，已停止阅读，请重新核对。');
      if (signal.aborted || !host.isConnected) return;
      const document = await renderDocument({
        name: value.name || artifact.name || '成果内容',
        mediaType:
          value.format === 'markdown'
            ? 'text/markdown'
            : value.kind === 'text'
              ? 'text/plain'
              : 'application/octet-stream',
        bytes,
        signal,
      });
      if (signal.aborted || !host.isConnected) return;
      const previewHref =
        typeof value.previewHref === 'string' &&
        value.previewHref.startsWith(
          '/api/product/work/' +
            encodeURIComponent(workId) +
            '/candidates/' +
            encodeURIComponent(candidate.id) +
            '/artifacts/' +
            encodeURIComponent(artifact.id) +
            '/preview?digest=' +
            encodeURIComponent(candidate.digest) +
            '&token=',
        )
          ? value.previewHref
          : null;
      const documentStage = el('div', {}, document);
      const stage = el('div', { className: 'result-stage' }, documentStage);
      let previewStage: HTMLElement | null = null;
      const tools = el(
        'div',
        { className: 'result-reader-tools' },
        previewHref
          ? el(
              'div',
              { className: 'segmented', role: 'group', 'aria-label': '成果查看方式' },
              button('预览', () => showStage(true), 'button quiet small'),
              button('查看内容', () => showStage(false), 'button quiet small'),
            )
          : null,
        button(
          '下载文件',
          () => download(expectedHref + '&download=1', value.name || artifact.name),
          'button quiet small',
        ),
      );
      const documentTools = document.querySelector<HTMLElement>(':scope > .reader-toolbar');
      if (documentTools) tools.append(documentTools);
      const showStage = (run: boolean) => {
        if (documentTools) documentTools.hidden = run && !!previewHref;
        for (const control of Array.from(tools.querySelectorAll('button'))) {
          if (control.textContent === '预览') {
            control.classList.toggle('active', run);
            control.setAttribute('aria-pressed', String(run));
          }
          if (control.textContent === '查看内容') {
            control.classList.toggle('active', !run);
            control.setAttribute('aria-pressed', String(!run));
          }
        }
        documentStage.hidden = run && !!previewHref;
        if (run && previewHref && !previewStage) {
          previewStage = el(
            'div',
            {},
            el(
              'div',
              { className: 'result-run-frame' },
              el('iframe', {
                src: previewHref,
                title: '成果预览',
                sandbox: 'allow-scripts allow-forms allow-modals',
                referrerpolicy: 'no-referrer',
              }),
            ),
            el(
              'p',
              { className: 'muted' },
              '预览在独立环境中运行，无法使用本机文件、工作区、账号或网络服务。涉及真实数据的功能，需要在实际应用中体验。',
            ),
          );
          stage.append(previewStage);
        }
        if (previewStage) previewStage.hidden = !run;
      };
      showStage(Boolean(previewHref));
      host.replaceChildren(
        tools,
        stage,
        el(
          'details',
          { className: 'work-advanced result-file-details' },
          el('summary', {}, '技术详情'),
          el('p', { className: 'meta' }, '文件大小：' + artifact.bytes + ' 字节'),
          el('p', { className: 'meta' }, '原件标识：' + artifact.id),
          el('p', { className: 'meta' }, 'SHA-256：' + artifact.sha256),
          el('p', { className: 'meta' }, '对应成果：' + candidate.id + ' · ' + candidate.digest),
        ),
      );
    } catch (error) {
      if (signal.aborted || !host.isConnected) return;
      const wrongVersion =
        error instanceof Error &&
        [
          '文件入口与所选成果不一致，请重新读取这一版成果。',
          '文件回执与所选成果不一致，已停止读取。',
          '文件内容与这版成果不一致，已停止阅读，请重新核对。',
        ].includes(error.message);
      host.replaceChildren(
        el(
          'p',
          { className: 'notice error' },
          wrongVersion
            ? '这份文件与所选成果版本不一致，已停止显示。请重新读取后再查看。'
            : (error as any)?.status === 403
              ? '你目前没有权限读取这份文件，请联系项目负责人。'
              : '这份文件暂时无法显示，请重新读取。',
        ),
        button('重新读取这份成果', read, 'button secondary'),
        el(
          'details',
          { className: 'work-technical-details' },
          el('summary', {}, '技术详情'),
          el('p', {}, errorMessage(error)),
        ),
      );
    }
  };
  if (!signal.aborted) await read();
}
async function editRequirement(ctx: ViewContext, detail: any): Promise<void> {
  const task = detail.requirement.task;
  const dialog = openDialog('编辑需求');
  const title = el('input', {
    className: 'input',
    value: task.title,
    required: true,
    maxlength: '80',
  });
  const outcome = el('textarea', { className: 'input', value: task.outcome, rows: '7' });
  const reason = el('input', {
    className: 'input',
    placeholder: '说明本次调整的原因',
    required: true,
  });
  const status = el('p', { className: 'form-status', role: 'status' });
  const key = 'requirement:' + task.id;
  const draft = readDraft<any>(key);
  if (draft) {
    title.value = draft.title;
    outcome.value = draft.outcome;
    reason.value = draft.reason;
  }
  let acceptedDigest = draft?.digest || detail.requirement.contractDigest;
  const persist = () =>
    saveDraft(key, {
      title: title.value,
      outcome: outcome.value,
      reason: reason.value,
      digest: acceptedDigest,
    });
  for (const item of [title, outcome, reason]) item.addEventListener('input', persist);
  if (acceptedDigest !== detail.requirement.contractDigest) {
    const comparison = el(
      'section',
      { className: 'notice warning stack' },
      el('strong', {}, '需求已有新版本，你的草稿仍保留在下方。'),
      el(
        'details',
        { open: true },
        el('summary', {}, '当前已保存的目标'),
        renderTextDocument(task.outcome),
      ),
      button(
        '已对照当前版本，继续整理修改',
        () => {
          acceptedDigest = detail.requirement.contractDigest;
          persist();
          comparison.remove();
          status.textContent = '已采用当前版本作为修改依据，请检查内容后保存。';
        },
        'button secondary',
      ),
    );
    dialog.body.append(comparison);
  }
  dialog.body.append(
    field('名称', title),
    field('目标与范围说明', outcome, '原始材料仍然保留，修改会生成新的需求版本。'),
    field('修改原因', reason),
    status,
  );
  const submit = button(
    '保存修改',
    async () => {
      if (!title.value.trim() || !reason.value.trim()) {
        status.textContent = '请填写名称和修改原因。';
        return;
      }
      if (acceptedDigest !== detail.requirement.contractDigest) {
        status.textContent = '草稿基于旧版需求，请先对照当前版本整理修改；已保留草稿。';
        return;
      }
      submit.disabled = true;
      try {
        const edit = Object.fromEntries(
          [
            'id',
            'title',
            'outcome',
            'mode',
            'scope',
            'invariants',
            'authority',
            'nonGoals',
            'sources',
            'context',
          ]
            .filter((key) => task[key] !== undefined)
            .map((key) => [key, task[key]]),
        );
        await api(detail.links.agreement, {
          method: 'PATCH',
          body: JSON.stringify({
            expectedConfigDigest: detail.requirement.configDigest,
            expectedContractDigest: detail.requirement.contractDigest,
            edit: { ...edit, title: title.value.trim(), outcome: outcome.value },
            reason: reason.value.trim(),
          }),
        });
        clearDraft(key);
        dialog.close();
        notify('需求已更新。', 'success');
        ctx.refresh();
      } catch (error) {
        status.textContent = errorMessage(error);
      } finally {
        submit.disabled = false;
      }
    },
    'button primary',
  );
  dialog.footer.append(button('取消', dialog.close), submit);
}

function resultFeedbackDraftKey(
  work: string,
  candidate: string,
  component: string,
  observation?: { id: string; digest: string },
) {
  return (
    'feedback:' +
    work +
    ':' +
    candidate +
    ':' +
    component +
    (observation ? ':observation:' + observation.id + ':' + observation.digest : '')
  );
}

function feedbackPanel(
  ctx: ViewContext,
  detail: any,
  result: any,
  component: any,
  onClose: () => void,
  observation?: { id: string; digest: string },
): HTMLElement {
  const key = resultFeedbackDraftKey(detail.work.id, result.id, component.id, observation);
  const retained = readDraft<any>(key);
  let draft = retained || {};
  const panel = el('section', {
    className: 'result-feedback-editor stack',
    'aria-label': '提出修改',
  });
  const title = el('input', {
    className: 'input',
    value: draft.title || '',
    placeholder: '可选：给这条反馈一个简短标题',
    maxlength: '120',
  });
  const actual = el('textarea', {
    className: 'input',
    value: draft.actual || '',
    placeholder: '说说这版成果哪里需要调整，可以直接描述看到的问题。',
    rows: '4',
    maxlength: '8192',
  });
  const expected = el('textarea', {
    className: 'input',
    value: draft.expected || '',
    placeholder: '可选：说明希望看到的结果',
    rows: '3',
    maxlength: '8192',
  });
  const status = el(
    'p',
    { className: 'form-status', role: 'status' },
    draft.pending ? '上次反馈仍待核对，已保留原提交。' : '',
  );
  const coordinate = <T>(action: () => T): Promise<T> =>
    coordinateDraft(
      key,
      action,
      '浏览器暂时无法协调反馈草稿，输入仍保留。请保留本页文字后重新打开反馈核对。',
    );

  const signature = (value: unknown) => JSON.stringify(value ?? null);
  let observed = signature(retained);
  const changed = () =>
    new Error(
      '另一页面已更新这条反馈草稿或待核对记录。本页文字仍保留，请先保留文字并重新打开反馈核对。',
    );
  const retain = (next: any) => {
    saveDraft(key, next);
    if (signature(readDraft(key)) !== signature(next))
      throw new Error('无法保留本次提交记录，尚未发送。请允许浏览器保存数据后重试。');
    draft = next;
    observed = signature(next);
  };
  let inputWrites = Promise.resolve();
  let inputError: unknown = null;
  const inputFailed = (error: unknown) => {
    inputError = error;
    if (!ctx.signal.aborted && panel.isConnected) {
      status.textContent = errorMessage(error);
      status.className = 'form-status error';
    }
  };
  const persist = () => {
    if (draft.pending || actual.disabled) return;
    let revision: string;
    try {
      revision = requestId();
    } catch (error) {
      inputFailed(error);
      return;
    }
    const next = {
      revision,
      title: title.value,
      actual: actual.value,
      expected: expected.value,
    };
    inputWrites = inputWrites
      .then(() =>
        coordinate(() => {
          const shared = readDraft<any>(key);
          if (signature(shared) !== observed || shared?.pending) throw changed();
          retain(next);
        }),
      )
      .then(() => {
        inputError = null;
      })
      .catch(inputFailed);
  };
  const freezeInputs = (value: boolean) => {
    for (const control of [title, actual, expected]) control.disabled = value;
  };
  freezeInputs(Boolean(draft.pending));
  for (const control of [title, actual, expected]) control.addEventListener('input', persist);
  const sameTarget = (selection: any) =>
    selection?.id === result.id &&
    selection?.digest === result.digest &&
    selection?.component === component.id &&
    (selection?.observation?.id ?? null) === (observation?.id ?? null) &&
    (selection?.observation?.digest ?? null) === (observation?.digest ?? null);
  const inspect = async (submission: any) => {
    const record = await api(
      '/tasks/' +
        encodeURIComponent(detail.work.id) +
        '/api/feedback/' +
        encodeURIComponent(submission.id),
    );
    const origin = record?.report?.resultContext?.origin;
    const actualText = submission.title?.trim()
      ? submission.title.trim() + '\n\n' + submission.actual.trim()
      : submission.actual.trim();
    if (
      !record ||
      record.taskId !== detail.work.id ||
      record.id !== submission.id ||
      record.integrity !== 'consistent' ||
      !Number.isSafeInteger(record.latest?.sequence) ||
      record.latest.sequence <= 0 ||
      !/^[a-f0-9]{64}$/.test(record.latestEventSha256) ||
      origin?.kind !== 'candidate' ||
      origin.id !== submission.candidate.id ||
      origin.digest !== submission.candidate.digest ||
      origin.component !== submission.candidate.component ||
      (origin.observation?.id ?? null) !== (submission.candidate.observation?.id ?? null) ||
      (origin.observation?.digest ?? null) !== (submission.candidate.observation?.digest ?? null) ||
      record.report.reportedAt !== submission.reportedAt ||
      record.report.actual !== actualText ||
      text(record.report.expected) !==
        (text(submission.expected).trim() ||
          (submission.locale === 'en'
            ? 'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.'
            : '未提供具体预期；需结合原需求与所选成果查证。'))
    )
      throw new Error('尚未确认这条反馈及其原成果版本，请保留输入后继续核对。');
    return {
      record: {
        ...record,
        selection: { sequence: record.latest.sequence, digest: record.latestEventSha256 },
      },
    };
  };
  let retryContinuation: boolean | null = null;
  const submitFeedback = async (continueDelivery: boolean, resend = false) => {
    if (submit.disabled || recordOnly.disabled || ctx.signal.aborted) return;
    if (resend && retryContinuation !== continueDelivery) return;
    if (!draft.pending && !actual.value.trim()) {
      status.textContent = '请描述这版成果需要调整的内容。';
      actual.focus();
      return;
    }
    if (
      !draft.pending &&
      title.value.trim().length + actual.value.trim().length + (title.value.trim() ? 2 : 0) > 8192
    ) {
      status.textContent = '标题与实际情况合计最多 8,192 个字符，完整输入仍保留在这里。';
      return;
    }
    submit.disabled = recordOnly.disabled = retry.disabled = true;
    retryContinuation = null;
    retry.hidden = true;
    status.className = 'form-status';
    freezeInputs(true);
    let submission = draft.pending;
    let submissionSnapshot = observed;
    try {
      await inputWrites;
      if (inputError) throw inputError;
      submission = draft.pending;
      submissionSnapshot = observed;
      if (!submission || resend) {
        const original = submission;
        const nextSubmission = original || {
          id: requestId(),
          reportedAt: new Date().toISOString(),
          candidate: {
            id: result.id,
            digest: result.digest,
            component: component.id,
            ...(observation ? { observation } : {}),
          },
          ...(title.value.trim() ? { title: title.value.trim() } : {}),
          actual: actual.value,
          ...(expected.value.trim() ? { expected: expected.value } : {}),
        };
        await coordinate(() => {
          const shared = readDraft<any>(key);
          if (signature(shared) !== observed) throw changed();
          if (original ? signature(shared?.pending) !== signature(original) : shared?.pending)
            throw changed();
          retain({
            ...(shared || {}),
            revision: requestId(),
            title: title.value,
            actual: actual.value,
            expected: expected.value,
            pending: nextSubmission,
          });
          submission = nextSubmission;
          submissionSnapshot = observed;
        });
        // The exact request is durable before the network starts. Any failure,
        // including notRecorded, retains this identity for explicit readback/retry.
        await api('/api/product/work/' + encodeURIComponent(detail.work.id) + '/feedback', {
          method: 'POST',
          body: JSON.stringify(submission),
        });
      }
      const verified = await inspect(submission);
      detail.feedback = {
        ...detail.feedback,
        records: [
          verified.record,
          ...(detail.feedback?.records || []).filter((item: any) => item.id !== verified.record.id),
        ],
      };
      const completion = await coordinate(() => {
        if (signature(readDraft(key)) !== submissionSnapshot)
          return { owned: false, continuation: null };
        const continuation = continueDelivery
          ? requestFeedbackDelivery(detail.work.id, verified.record)
          : null;
        clearDraft(key);
        if (readDraft(key) !== null)
          throw new Error('反馈已保存，但本机待核对记录尚未清理，请保留原记录后重新核对。');
        draft = {};
        observed = signature(null);
        return { owned: true, continuation };
      });
      const { continuation } = completion;
      if (ctx.signal.aborted || !panel.isConnected) {
        notify(
          continuation ? '反馈已保存，继续修改的要求已保留。' : '反馈已保存到原成果。',
          'success',
        );
        return;
      }
      if (continuation) {
        const confirmation = el('h3', { tabindex: '-1' }, '修改建议已保存');
        panel.replaceChildren(
          confirmation,
          el('p', {}, '继续处理的要求已保留，成果仍在这里。可以在交流区查看进展。'),
          el('p', { className: 'muted' }, verified.record.report.actual),
          button('收起反馈', onClose, 'button quiet small'),
        );
        ctx.navigate(continuation);
        confirmation.focus({ preventScroll: true });
        return;
      }
      panel.replaceChildren(
        el(
          'div',
          { className: 'section-heading' },
          el('h3', {}, '修改建议已保存'),
          badge(
            (
              {
                open: '待处理',
                investigating: '调查中',
                resolved: '已标记解决',
                dismissed: '未采纳',
                'awaiting-verification': '待验证',
              } as Record<string, string>
            )[verified.record.recordedState] || '反馈已保存',
          ),
        ),
        el(
          'p',
          {},
          completion.owned
            ? '这条反馈已保存到对应成果，需要时可以继续修改。'
            : '这条反馈已保存，其他页面中的草稿仍保留。请确认后再继续修改。',
        ),
        feedbackActions(ctx, detail.work.id, verified.record),
        button('收起反馈', onClose, 'button quiet small'),
      );
    } catch (error: any) {
      if (!ctx.signal.aborted && panel.isConnected) {
        const absent =
          submission &&
          error.status === 404 &&
          error.data?.notRecorded === true &&
          error.data.taskId === detail.work.id &&
          error.data.id === submission.id;
        if (absent) {
          retryContinuation = continueDelivery;
          retry.hidden = false;
        }
        status.textContent = absent
          ? '暂未找到这条反馈。可以重试保存，已有内容和对应版本会保留。'
          : errorMessage(error);
        status.className = 'form-status error';
        submit.textContent = draft.pending ? '核对并继续修改' : '发送并继续修改';
        recordOnly.textContent = draft.pending ? '查看保存结果' : '仅保存反馈';
      }
    } finally {
      freezeInputs(Boolean(draft.pending));
      submit.disabled = recordOnly.disabled = retry.disabled = false;
    }
  };
  const submit = button(
    draft.pending ? '核对并继续修改' : '发送并继续修改',
    () => submitFeedback(true),
    'button primary',
  );
  const recordOnly = button(
    draft.pending ? '查看保存结果' : '仅保存反馈',
    () => submitFeedback(false),
    'button secondary',
  );
  const retry = button(
    '重新保存反馈',
    () => {
      if (retryContinuation !== null) void submitFeedback(retryContinuation, true);
    },
    'button secondary',
  );
  retry.hidden = true;
  panel.append(
    el(
      'div',
      { className: 'section-heading' },
      el('h3', {}, '提出修改'),
      button('收起', onClose, 'button quiet small'),
    ),
    el('p', { className: 'muted' }, '针对：' + component.title + ' · ' + result.title),
    observation
      ? el(
          'p',
          { className: 'muted' },
          '同时关联所选运行观察 · ' +
            observation.id.slice(0, 8) +
            '；不会将用户描述当作新的运行观察。',
        )
      : el('p', { className: 'muted' }, '反馈仅关联此成果版本及组件。'),
    draft.pending && !sameTarget(draft.pending.candidate)
      ? el(
          'p',
          { className: 'notice warning' },
          '你之前的反馈对应另一版成果。本次会先确认那份反馈，不会转到当前版本。',
        )
      : document.createDocumentFragment(),
    field('实际情况', actual),
    el(
      'details',
      { className: 'work-advanced', open: !!draft.title || !!draft.expected },
      el('summary', {}, '补充标题与期望（可选）'),
      field('问题', title),
      field('期望结果', expected),
    ),
    status,
    el('div', { className: 'actions' }, submit, recordOnly, retry),
  );
  return panel;
}
