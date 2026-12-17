import {
  api,
  badge,
  button,
  clearDraft,
  el,
  errorMessage,
  formatDate,
  icon,
  link,
  readDraft,
  saveDraft,
  type ViewContext,
} from './ui.js';
import { createWork, deliveryProgress } from './work.js';
import { createTeamWork, pendingNotice, readTeamSession } from './team.js';
import { memberAccessGuide, type MemberAccessRole } from './member-access.js';

type BadgeTone = NonNullable<Parameters<typeof badge>[1]>;
type Project = {
  id: string;
  name: string;
  description: string;
  status: string;
  workIds: string[];
  updatedAt: string;
};
type Identity = {
  workspace: { id: string; name: string; description?: string };
  member: { id: string; name: string; role: MemberAccessRole };
};
type Work = {
  id: string;
  title: string;
  summary: string;
  href: string;
  updatedAt: string | null;
  progressUpdatedAt?: string | null;
  status: string;
  tone: BadgeTone;
  owner: string;
  project: string;
  action: string;
  actionHref: string;
  needsAttention: boolean;
};
type Preview = { items: Work[]; more: boolean; incomplete: boolean; ordered?: boolean };

const localStates: Record<string, [string, BadgeTone]> = {
  active: ['正在处理', 'blue'],
  blocked: ['等待处理', 'amber'],
  handoff: ['等待接手', 'amber'],
  attention: ['需要你查看', 'amber'],
  unknown: ['暂无进展', 'neutral'],
  completed: ['已完成', 'green'],
};

function localWork(row: any): Work {
  if (!row || typeof row.id !== 'string' || typeof row.title !== 'string')
    throw new Error('工作信息暂时不完整，请重试。');
  const href = '/app/work/' + encodeURIComponent(row.id);
  const state: [string, BadgeTone] = localStates[row.state] || ['进展暂未更新', 'neutral'];
  const delivery =
    row.delivery?.driver === 'native-goal' && row.delivery.taskId === row.id ? row.delivery : null;
  const progress = delivery ? deliveryProgress({ work: row, delivery }) : null;
  const review = delivery?.state === 'awaiting-review';
  const reconcile =
    delivery && ['unknown', 'blocked', 'failed', 'stopped'].includes(delivery.state);
  const action = delivery
    ? delivery.notStarted
      ? '开始处理'
      : review
        ? '查看成果'
        : reconcile || (delivery.state === 'running' && !delivery.advancing)
          ? '打开查看'
          : delivery.state === 'awaiting-decision'
            ? '去处理'
            : '查看进展'
    : ['attention', 'unknown'].includes(row.state)
      ? '打开查看'
      : '继续工作';
  return {
    id: row.id,
    title: row.title,
    summary: progress
      ? delivery.incomplete
        ? '暂时未能更新进展，已有内容仍会保留。'
        : delivery.notStarted
          ? '可以打开需求，开始处理。'
          : progress.next
      : row.issues?.length
        ? '这项工作的进展暂时未能加载，打开后可以查看详情。'
        : typeof row.next === 'string' && row.next
          ? row.next
          : row.summary || '',
    href,
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
    ...(delivery
      ? { progressUpdatedAt: typeof delivery.observedAt === 'string' ? delivery.observedAt : null }
      : {}),
    status: delivery?.notStarted ? '尚未开始' : progress?.label || state[0]!,
    tone: progress?.tone || state[1]!,
    owner: typeof row.owner === 'string' ? row.owner : row.owner?.name || '',
    project: row.project?.name || '',
    action,
    actionHref: delivery ? href + (review ? '?view=results' : '?view=work') : href,
    needsAttention: ['blocked', 'handoff', 'attention'].includes(row.state),
  };
}

function teamWork(row: any, identity: Identity): Work {
  const requirement = row?.requirement;
  if (!requirement || typeof requirement.id !== 'string' || typeof requirement.title !== 'string')
    throw new Error('团队需求记录不完整，请重新读取。');
  const href = '/app/team/requirements/' + encodeURIComponent(requirement.id);
  const responsibility = row.responsibility;
  const summary = row.summary;
  if (!responsibility || !summary) throw new Error('团队待处理状态不完整，请重新读取。');
  const handoff = responsibility.pendingHandoff?.to?.id === identity.member.id;
  const feedback = Number(summary.openFeedbackCount) > 0;
  const review = Number(summary.pendingCandidateCount) > 0;
  const mine = responsibility.owner?.id === identity.member.id;
  const canReview = ['reviewer', 'maintainer'].includes(identity.member.role);
  const delivery = summary.delivery;
  let status = mine ? '由你负责' : responsibility.owner ? '已有负责人' : '等待接手';
  let tone: BadgeTone = 'neutral';
  let action = '打开需求';
  let tab = 'overview';
  if (handoff) {
    status = '待你接手';
    tone = 'amber';
    action = '查看交接';
  } else if (feedback && mine) {
    status = '有待处理反馈';
    tone = 'amber';
    action = '处理反馈';
    tab = 'feedback';
  } else if (review && canReview) {
    status = '待你审阅';
    tone = 'blue';
    action = '审阅成果';
    tab = 'results';
  } else if (feedback) {
    status = '有待处理反馈';
    tone = 'amber';
    action = '查看反馈';
    tab = 'feedback';
  } else if (review) {
    status = '有成果待审阅';
    tone = 'blue';
    action = '查看成果';
    tab = 'results';
  } else if (delivery) {
    status =
      delivery.state === 'accepted'
        ? delivery.totalCount === 0
          ? '整体审阅通过'
          : '已交付 · ' + delivery.acceptedCount + '/' + delivery.totalCount + ' 已验收'
        : delivery.state === 'needs-work'
          ? '交付待修改'
          : '交付待验收';
    tone = delivery.state === 'accepted' ? 'green' : 'amber';
    action = '查看成果';
    tab = 'results';
  }
  return {
    id: requirement.id,
    title: requirement.title,
    summary: requirement.outcome || '',
    href,
    updatedAt: typeof requirement.updatedAt === 'string' ? requirement.updatedAt : null,
    status,
    tone,
    owner: responsibility.owner?.name || '',
    project: row.createdBy?.id === identity.member.id ? '我发起的' : '',
    action,
    actionHref: href + '?tab=' + tab,
    needsAttention: handoff || (feedback && mine) || (review && canReview),
  };
}
async function readLocal(ctx: ViewContext): Promise<{ recent: Preview; attention: Preview }> {
  const overview = await api('/api/product/work?view=home', { signal: ctx.signal });
  const coverage = overview?.coverage;
  if (
    !coverage ||
    typeof coverage.complete !== 'boolean' ||
    !Number.isSafeInteger(coverage.scanned) ||
    coverage.scanned < 0 ||
    !Number.isSafeInteger(coverage.unreadable) ||
    coverage.unreadable < 0 ||
    !Array.isArray(coverage.issues)
  )
    throw new Error('工作概览返回不完整，请重新读取。');
  const preview = (page: any): Preview => {
    if (!Array.isArray(page?.items) || page.items.length > 6 || typeof page.more !== 'boolean')
      throw new Error('工作概览返回不完整，请重新读取。');
    return {
      items: page.items.map(localWork),
      more: page.more,
      incomplete: !coverage.complete || coverage.unreadable > 0 || coverage.issues.length > 0,
      ordered: coverage.complete,
    };
  };
  return { recent: preview(overview.recent), attention: preview(overview.attention) };
}

async function readTeam(ctx: ViewContext, identity: Identity, view: string): Promise<Preview> {
  const query = new URLSearchParams({ view, limit: '50' });
  const page = await api('/api/team/work?' + query, { signal: ctx.signal });
  if (
    !Array.isArray(page?.items) ||
    !(page.nextCursor === null || typeof page.nextCursor === 'string')
  )
    throw new Error('团队需求列表返回不完整，请重新读取。');
  return {
    items: page.items.map((row: any) => teamWork(row, identity)),
    more: Boolean(page.nextCursor),
    incomplete: Boolean(page.nextCursor),
  };
}

function newest(items: Work[]): Work[] {
  return [...items].sort((a, b) => {
    const time = (value: string | null) => (value ? Date.parse(value) || 0 : 0);
    return time(b.updatedAt) - time(a.updatedAt) || a.title.localeCompare(b.title);
  });
}

function workCard(work: Work, attention = false): HTMLElement {
  const updated =
    work.progressUpdatedAt !== undefined
      ? work.progressUpdatedAt
        ? '上次更新 ' + formatDate(work.progressUpdatedAt)
        : '暂无更新时间'
      : work.updatedAt
        ? '上次更新 ' + formatDate(work.updatedAt)
        : '更新时间暂不可用';
  return el(
    'article',
    {
      className: 'work-card home-work-row' + (attention ? ' attention-card' : ''),
      'data-work-id': work.id,
    },
    el(
      'div',
      { className: 'home-work-row-main' },
      link(work.title, work.actionHref, 'work-card-title'),
      work.summary ? el('p', { className: 'work-card-summary' }, work.summary) : null,
      el(
        'div',
        { className: 'work-card-meta' },
        work.project ? el('span', {}, work.project) : null,
        work.owner ? el('span', {}, work.owner) : null,
        el('span', {}, updated),
      ),
    ),
    el(
      'div',
      { className: 'home-work-row-actions' },
      badge(work.status, work.tone),
      link(work.action, work.actionHref, 'work-card-action'),
    ),
  );
}
function section(title: string, href: string) {
  const heading = el('h2', {}, title);
  const body = el('div', { className: 'home-work-list' });
  return {
    heading,
    body,
    node: el(
      'section',
      { className: 'home-section', 'aria-label': title },
      el('div', { className: 'home-section-header' }, heading, link('查看全部', href)),
      body,
    ),
  };
}

function compactEmpty(title: string, description: string, action?: Node): HTMLElement {
  return el(
    'div',
    { className: 'home-empty' },
    el('h3', {}, title),
    el('p', { className: 'muted' }, description),
    action || null,
  );
}

function failure(error: unknown, retry: () => void | Promise<void>): HTMLElement {
  return el(
    'div',
    { className: 'home-section-error', role: 'status' },
    el('p', {}, '这部分内容暂时未能加载。'),
    button('重试', retry, 'button secondary small'),
    el(
      'details',
      {},
      el('summary', {}, '技术详情'),
      el('p', { className: 'muted' }, errorMessage(error)),
    ),
  );
}

export async function renderHome(ctx: ViewContext): Promise<void> {
  const allHref = ctx.mode === 'team' ? '/app/team/requirements' : '/app/work';
  const intentKey = 'home-intent';
  const savedIntent = readDraft<{ detail?: string; project?: string }>(intentKey);
  const restoredDetail = typeof savedIntent?.detail === 'string' ? savedIntent.detail : '';
  const requestedProject =
    ctx.query.get('project') ??
    (typeof savedIntent?.project === 'string' ? savedIntent.project : '');
  const restoredProject = requestedProject === 'unassigned' ? '' : requestedProject;
  let canCreate = false;
  let creationKnown = false;
  let opening = false;
  let intentSaved = true;
  let projectUnavailable = false;
  let projectsReady = false;
  let hasWork = false;
  let teamIdentity: Identity | null = null;
  let teamProjects: Project[] | null = null;
  let readOnlyTitle = '我的工作';
  let readOnlyDescription = '当前入口仅供查看，可阅读已有工作、进展和成果。';
  const title = el('h1', {}, '我的工作');
  const subtitle = el('p', { className: 'home-subtitle' }, '正在读取你的工作…');
  const goal = el('textarea', {
    className: 'home-composer-input',
    rows: 3,
    value: restoredDetail,
    placeholder: '描述你想完成的事，或粘贴原始需求…',
    'aria-label': '你想完成什么',
  });
  const project = el(
    'select',
    { className: 'input home-project-picker', 'aria-label': '新需求所属项目', disabled: true },
    el('option', { value: '' }, '暂不归入项目'),
    restoredProject ? el('option', { value: restoredProject }, '正在读取所选项目…') : null,
  );
  project.value = restoredProject;
  const status = el(
    'p',
    { className: 'home-composer-status', role: 'status' },
    '正在确认工作空间…',
  );
  const projectIssue = el('div', { className: 'home-project-issue', hidden: true });
  const submit = el(
    'button',
    { type: 'submit', className: 'button primary', disabled: true },
    ctx.mode === 'team' ? '开始整理需求' : '开始处理',
  );
  const updateSubmit = () => {
    submit.disabled =
      !canCreate ||
      !projectsReady ||
      opening ||
      !goal.value.trim() ||
      !intentSaved ||
      projectUnavailable;
    clear.disabled = opening || (!goal.value && !project.value);
    if (!intentSaved)
      status.textContent = '输入暂时未能保存在本机。请允许浏览器保存数据后重试，原文仍在这里。';
    else if (projectUnavailable)
      status.textContent = '原项目当前不可用。请选择其他项目，或暂不归入项目；目标仍已保留。';
  };
  const persistIntent = () => {
    saveDraft(intentKey, { detail: goal.value, project: project.value });
    const kept = readDraft<{ detail?: string; project?: string }>(intentKey);
    intentSaved = kept?.detail === goal.value && kept?.project === project.value;
    if (intentSaved && canCreate && !opening && !projectUnavailable)
      status.textContent = '草稿已保留，可以稍后回来继续。';
    updateSubmit();
  };
  const clear = button(
    '清空草稿',
    () => {
      clearDraft(intentKey);
      if (readDraft(intentKey)) {
        status.textContent = '草稿暂时无法清空，输入仍保留。';
        return;
      }
      goal.value = '';
      project.value = '';
      project.querySelector('option[data-unavailable]')?.remove();
      projectUnavailable = false;
      intentSaved = true;
      status.textContent = '草稿已清空。';
      updateSubmit();
      goal.focus();
    },
    'button quiet small',
  );
  clear.disabled = !goal.value && !project.value;
  goal.addEventListener('input', persistIntent);
  project.addEventListener('change', () => {
    projectUnavailable = project.selectedOptions[0]?.dataset.unavailable === 'true';
    persistIntent();
  });
  const composer = el(
    'form',
    {
      className: 'home-composer',
      'aria-label': '开始一项新工作',
      onsubmit: async (event: Event) => {
        event.preventDefault();
        if (!canCreate || !projectsReady || opening || !goal.value.trim() || projectUnavailable)
          return;
        persistIntent();
        if (!intentSaved) return;
        const maximum = ctx.mode === 'team' ? 8192 : 16384;
        if (goal.value.length > maximum) {
          status.textContent =
            '这段材料超过 ' + maximum.toLocaleString() + ' 个字符。请调整输入，原文仍保留在这里。';
          return;
        }
        const query = new URLSearchParams(ctx.query);
        query.delete('new');
        query.delete('compose');
        if (project.value) query.set('project', project.value);
        else if (ctx.mode === 'local') query.set('project', 'unassigned');
        else query.delete('project');
        opening = true;
        updateSubmit();
        status.textContent = ctx.mode === 'team' ? '正在打开需求草稿…' : '正在保存目标并开始处理…';
        try {
          if (ctx.mode === 'team') await createTeamWork({ ...ctx, query }, { detail: goal.value });
          // Preserve the original material and the existing scope/creation protocol.
          else await createWork({ ...ctx, query }, { detail: goal.value, startDelivery: true });
          if (!ctx.signal.aborted)
            status.textContent =
              ctx.mode === 'team'
                ? '输入仍保留在这里；在需求草稿中确认内容后创建。'
                : '目标已保留，接下来可在工作页面继续。';
        } catch (error) {
          if (!ctx.signal.aborted) status.textContent = errorMessage(error);
        } finally {
          opening = false;
          if (!ctx.signal.aborted) updateSubmit();
        }
      },
    },
    goal,
    el(
      'div',
      { className: 'home-composer-footer' },
      el('div', { className: 'home-composer-context' }, icon('folder'), project),
      el('div', { className: 'home-composer-actions' }, clear, submit),
    ),
    status,
    projectIssue,
  );
  const composerHeading = el('h2', { className: 'home-composer-heading' }, '开始新目标');
  const connection = el('div', { className: 'home-context-notice', hidden: true });
  const hero = el(
    'section',
    { className: 'home-hero home-goal-editor', 'aria-label': '新目标' },
    composerHeading,
    composer,
    connection,
  );
  const focusGoal = () => {
    if (!canCreate || composer.hidden) return;
    goal.focus({ preventScroll: true });
    hero.scrollIntoView({ block: 'start' });
  };
  const startNew = button('开始新目标', focusGoal, 'button primary home-start-goal');
  startNew.prepend(icon('plus'));
  startNew.hidden = true;
  const work = section('继续工作', allHref);
  work.node.classList.add('home-continuation');
  const teamGuide = el('section', {
    className: 'home-team-guide',
    'aria-label': '团队介绍与开始方式',
    hidden: true,
  });
  const teamViews = el('nav', {
    className: 'home-team-views',
    'aria-label': '团队需求筛选',
    hidden: ctx.mode !== 'team',
  });
  work.node.insertBefore(teamViews, work.body);
  const recovery = el('div', { hidden: true, 'aria-label': '待确认团队提交' });
  const page = el(
    'div',
    { className: 'home-page home-workspace', 'data-has-work': 'false' },
    el('header', { className: 'home-workspace-heading' }, el('div', {}, title, subtitle), startNew),
    recovery,
    teamGuide,
    work.node,
    hero,
  );
  ctx.content.replaceChildren(page);
  const renderTeamGuide = () => {
    if (ctx.mode !== 'team' || !teamIdentity) return;
    const guide = memberAccessGuide(location.origin, teamIdentity);
    const admin = teamIdentity.member.role === 'maintainer';
    const canReview = ['maintainer', 'reviewer'].includes(teamIdentity.member.role);
    const description = teamIdentity.workspace.description?.trim() || '';
    teamGuide.hidden = false;
    teamGuide.replaceChildren(
      el(
        'div',
        { className: 'home-team-heading' },
        el('h2', {}, teamIdentity.workspace.name),
        badge(guide.roleLabel),
      ),
      description
        ? description.length <= 360
          ? el('p', { className: 'home-team-description' }, description)
          : el(
              'details',
              { className: 'home-team-description' },
              el('summary', {}, '了解团队'),
              el('p', {}, description),
            )
        : el(
            'p',
            { className: 'muted' },
            admin
              ? '补充团队介绍，让成员知道团队负责什么。'
              : '从项目了解团队业务，再查看相关需求与资料。',
          ),
      el('p', { className: 'muted' }, teamIdentity.member.name + ' · ' + guide.permissions),
      el(
        'nav',
        { className: 'actions home-team-actions', 'aria-label': '团队工作入口' },
        link('查看项目', '/app/projects', 'button secondary small'),
        link('团队资料', '/app/resources', 'button quiet small'),
        canCreate
          ? link('查看待接手需求', '/app/team/requirements?view=unclaimed', 'button quiet small')
          : null,
        canReview
          ? link('查看待审阅成果', '/app/team/requirements?view=review', 'button quiet small')
          : null,
        admin ? link('准备团队与成员', '/app/team/settings', 'button quiet small') : null,
        !admin ? link('成员与权限', '/app/team?tab=members', 'button quiet small') : null,
      ),
      ...(!hasWork
        ? [
            el(
              'div',
              { className: 'home-team-start', 'aria-label': '从项目开始' },
              el('h3', {}, '从项目开始'),
              teamProjects?.length
                ? el(
                    'div',
                    { className: 'home-team-projects' },
                    teamProjects
                      .slice(0, 3)
                      .map((item) =>
                        el(
                          'article',
                          { className: 'home-team-project' },
                          link(
                            item.name,
                            '/app/projects/' + encodeURIComponent(item.id),
                            'row-link',
                          ),
                          item.description
                            ? el('p', { className: 'muted' }, item.description)
                            : null,
                        ),
                      ),
                  )
                : el(
                    'p',
                    { className: 'muted' },
                    teamProjects === null
                      ? '项目列表暂未读取，可以打开项目页查看。'
                      : admin
                        ? '先创建项目，写清用途、负责人、仓库与验收要求，成员便能从项目提交需求。'
                        : '团队还没有使用中的项目，可以在“成员与权限”中联系管理员准备。',
                  ),
            ),
          ]
        : []),
    );
    teamViews.replaceChildren(
      ...(canCreate
        ? [
            link('我负责的', '/app/team/requirements?view=mine'),
            link('我发起的', '/app/team/requirements?view=created'),
          ]
        : []),
      ...(canReview ? [link('待我审阅', '/app/team/requirements?view=review')] : []),
      link('团队全部需求', '/app/team/requirements'),
    );
  };
  const updateLayout = () => {
    renderTeamGuide();
    page.dataset.hasWork = String(hasWork);
    hero.hidden = creationKnown && !canCreate;
    startNew.hidden = !canCreate || !hasWork;
    composerHeading.hidden = !hasWork;
    if (creationKnown && !canCreate) {
      title.textContent = readOnlyTitle;
      subtitle.textContent = readOnlyDescription;
    } else {
      title.textContent = hasWork ? '继续你的工作' : '你想完成什么？';
      subtitle.textContent = hasWork
        ? '接着处理已有工作，或开始一个新目标。'
        : '写下你想要的结果，随时补充和修改。';
    }
  };
  const loading = () => {
    work.node.hidden = false;
    work.body.replaceChildren(el('p', { className: 'muted', role: 'status' }, '正在读取工作…'));
  };
  const showWork = (recent: Preview, attention: Preview, retry: () => Promise<void>) => {
    const byId = new Map<string, Work>();
    // Each requirement appears once, even when it is both recent and awaiting action.
    for (const item of [...recent.items, ...attention.items]) {
      const previous = byId.get(item.id);
      const time = (value: string | null) => (value ? Date.parse(value) || 0 : 0);
      if (!previous || time(item.updatedAt) >= time(previous.updatedAt)) byId.set(item.id, item);
    }
    const attentionIds = new Set(attention.items.map((item) => item.id));
    const all = newest([...byId.values()]).sort(
      (a, b) => Number(attentionIds.has(b.id)) - Number(attentionIds.has(a.id)),
    );
    const items = all.slice(0, 4);
    const incomplete = recent.incomplete || attention.incomplete;
    const more = recent.more || attention.more || all.length > items.length;
    hasWork = items.length > 0;
    work.node.hidden = ctx.mode !== 'team' && !hasWork && !incomplete && !more;
    work.body.replaceChildren(
      ...(items.length
        ? items.map((item) => workCard(item, attentionIds.has(item.id)))
        : [
            compactEmpty(
              incomplete ? '暂时没有可显示的工作' : '还没有与你相关的需求',
              incomplete
                ? '部分工作尚未加载，可以重试或打开全部工作查看。'
                : '你发起或负责的需求会出现在这里，也可以查看团队已有需求。',
              incomplete
                ? button('重试', retry, 'button secondary small')
                : link('浏览团队需求', '/app/team/requirements', 'button secondary small'),
            ),
          ]),
      ...(incomplete || more
        ? [
            el(
              'p',
              { className: 'home-section-note', role: 'status' },
              incomplete
                ? '部分工作尚未加载，当前显示的进展仅覆盖已读取内容。'
                : '这里显示部分工作，更多内容可在全部工作中查看。',
            ),
          ]
        : []),
    );
    updateLayout();
  };
  const loadProjects = async () => {
    projectsReady = false;
    project.disabled = true;
    projectIssue.hidden = true;
    updateSubmit();
    try {
      const catalog = await api('/api/product/catalog', { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      if (!Array.isArray(catalog.projects)) throw new Error('项目列表返回不完整。');
      const projects = (catalog.projects as Project[]).filter((item) => item.status === 'active');
      const selected = project.value;
      projectUnavailable = Boolean(selected && !projects.some((item) => item.id === selected));
      project.replaceChildren(
        el('option', { value: '' }, '暂不归入项目'),
        ...projects.map((item) => el('option', { value: item.id }, item.name)),
        ...(projectUnavailable
          ? [
              el(
                'option',
                { value: selected, 'data-unavailable': 'true', disabled: true },
                '原项目暂不可用',
              ),
            ]
          : []),
      );
      project.value = selected;
      project.disabled = ctx.mode === 'team' && !catalog.capabilities?.canAddCreatedWork;
      projectsReady = true;
      teamProjects = projects;
      updateSubmit();
      renderTeamGuide();
    } catch (error) {
      if (ctx.signal.aborted) return;
      project.disabled = true;
      projectIssue.hidden = false;
      projectIssue.replaceChildren(failure(error, loadProjects));
      updateSubmit();
    }
  };
  let localWorkLoading = false;
  const loadLocalWork = async () => {
    if (localWorkLoading || ctx.signal.aborted) return;
    localWorkLoading = true;
    loading();
    try {
      const overview = await readLocal(ctx);
      if (!ctx.signal.aborted) showWork(overview.recent, overview.attention, loadLocalWork);
    } catch (error) {
      if (ctx.signal.aborted) return;
      work.body.replaceChildren(failure(error, loadLocalWork));
    } finally {
      localWorkLoading = false;
    }
  };
  const loadLocalContext = async () => {
    try {
      const value = await api('/api/workspace', { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      if (!value?.workspace || typeof value.allowTaskWrites !== 'boolean')
        throw new Error('工作空间状态返回不完整，请重新读取。');
      const current = value.workspace;
      const connected = Boolean(current.config) && current.state !== 'invalid';
      canCreate = value.allowTaskWrites;
      creationKnown = true;
      composer.hidden = !canCreate;
      submit.textContent = connected ? '开始处理' : '保留目标并连接工程';
      status.textContent = canCreate
        ? connected
          ? goal.value
            ? '草稿已保留，可以继续补充。'
            : '需要你补充信息或确认时，会在工作中提醒你。'
          : '目标会先保留，连接工程后继续。'
        : '当前入口仅供查看。';
      connection.hidden = connected || !canCreate;
      connection.replaceChildren(
        el(
          'p',
          {},
          current.state === 'invalid'
            ? '工程连接需要重新确认，你的目标仍会保留。'
            : '开始处理前，先连接这项工作需要的工程。',
        ),
        link('连接工程', '/app/settings/sources', 'button quiet small'),
      );
      updateSubmit();
      updateLayout();
    } catch (error) {
      if (ctx.signal.aborted) return;
      canCreate = false;
      creationKnown = false;
      composer.hidden = false;
      status.textContent = '暂时无法确认能否开始工作，输入仍保留。';
      connection.hidden = false;
      connection.replaceChildren(failure(error, loadLocalContext));
      updateSubmit();
      updateLayout();
    }
  };
  let teamWorkLoading = false;
  const loadTeamContext = async () => {
    if (teamWorkLoading || ctx.signal.aborted) return;
    teamWorkLoading = true;
    loading();
    try {
      const session = await readTeamSession(ctx);
      if (ctx.signal.aborted) return;
      const identity = session.identity;
      const pending = pendingNotice(ctx, session);
      recovery.replaceChildren(...(pending ? [pending] : []));
      recovery.hidden = !pending;
      canCreate = ['maintainer', 'contributor'].includes(identity.member.role);
      creationKnown = true;
      const reviewer = identity.member.role === 'reviewer';
      const viewer = identity.member.role === 'viewer';
      teamIdentity = identity;
      status.textContent = '先整理成团队需求，再由有权限的成员继续处理。';
      composer.hidden = !canCreate;
      readOnlyTitle = reviewer ? '查看待审阅的成果' : '团队工作';
      readOnlyDescription = reviewer
        ? '打开成果并留下审阅意见；当前身份不能创建团队需求。'
        : viewer
          ? '你正在以只读身份查看团队需求、成果和进展。'
          : '当前身份无法创建需求，可以查看团队工作、成果和进展。';
      connection.hidden = true;
      updateSubmit();
      updateLayout();
      const views = canCreate ? ['mine', 'created'] : ['all'];
      if (['maintainer', 'reviewer'].includes(identity.member.role)) views.push('review');
      const results = await Promise.allSettled(views.map((view) => readTeam(ctx, identity, view)));
      if (ctx.signal.aborted) return;
      const unavailable: Preview = { items: [], more: false, incomplete: true };
      const pages = results.map((result) =>
        result.status === 'fulfilled' ? result.value : unavailable,
      );
      const combined: Preview = {
        items: pages.flatMap((page) => page.items),
        more: pages.some((page) => page.more),
        incomplete: pages.some((page) => page.incomplete),
      };
      const attention: Preview = {
        ...combined,
        items: combined.items.filter((item) => item.needsAttention),
      };
      work.heading.textContent = canCreate
        ? '与你有关的需求'
        : reviewer
          ? '审阅与团队需求'
          : '团队需求';
      showWork(combined, attention, loadTeamContext);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') work.body.append(failure(failed.reason, loadTeamContext));
    } catch (error) {
      if (ctx.signal.aborted) return;
      canCreate = false;
      creationKnown = false;
      recovery.hidden = true;
      recovery.replaceChildren();
      status.textContent = '团队身份暂时无法确认，输入仍保留。';
      updateSubmit();
      updateLayout();
      work.body.replaceChildren(failure(error, loadTeamContext));
    } finally {
      teamWorkLoading = false;
    }
  };
  await Promise.all([
    loadProjects(),
    ...(ctx.mode === 'team' ? [loadTeamContext()] : [loadLocalContext(), loadLocalWork()]),
  ]);
  // This is a focus request only. Consume it so refresh/back navigation never
  // starts work or repeatedly steals focus from an existing draft.
  if (
    ctx.query.get('compose') === '1' &&
    !ctx.query.has('draft') &&
    canCreate &&
    !ctx.signal.aborted
  ) {
    const current = new URL(location.href);
    current.searchParams.delete('compose');
    history.replaceState(history.state, '', current.pathname + current.search + current.hash);
    ctx.query.delete('compose');
    focusGoal();
  }
}
