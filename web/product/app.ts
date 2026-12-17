import {
  api,
  badge,
  button,
  el,
  emptyState,
  errorMessage,
  field,
  icon,
  initialAccessToken,
  link,
  mode,
  notify,
  openDialog,
  pageHeader,
  setAccessToken,
  setDraftIdentity,
  type ViewContext,
} from './ui.js';
import { renderSettings } from './settings.js';
import { renderTeamSettings } from './team-settings.js';
import { renderCollaboration } from './collaboration.js';
import { renderCatalog } from './catalog.js';
import { renderTeam } from './team.js';
import { renderHome } from './home.js';
import { renderWork, createWork, pendingWorkCreation } from './work.js';

const app = document.getElementById('app')!;
let shell: HTMLElement;
let outlet: HTMLElement;
let breadcrumb: HTMLElement;
let sidebar: HTMLElement;
let startGoalControl: HTMLButtonElement;
let controller = new AbortController();
let currentVersion = 0;
let projectReadGeneration = 0;
let identity: any = null;
let authenticated = false;
let rendering = false;
let scrollScheduled = false;
history.scrollRestoration = 'manual';

let appearance: 'dark' | 'light' = 'dark';
try {
  if (localStorage.getItem('clinx-appearance') === 'light') appearance = 'light';
} catch {
  /* The default appearance also works without browser storage. */
}
document.documentElement.dataset.theme = appearance;

function appearanceControl(): HTMLButtonElement {
  const control = button(
    '',
    () => {
      appearance = appearance === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = appearance;
      try {
        localStorage.setItem('clinx-appearance', appearance);
      } catch {
        /* This selection remains active for the current page. */
      }
      paint();
    },
    'button quiet appearance-control',
  );
  const paint = () => {
    const label = appearance === 'dark' ? '切换为浅色模式' : '切换为深色模式';
    control.setAttribute('aria-label', label);
    control.title = label;
    control.replaceChildren(icon(appearance === 'dark' ? 'sun' : 'moon'));
  };
  paint();
  return control;
}

function closeNavigation(): void {
  document.body.classList.remove('nav-open');
  document.querySelector('.mobile-menu')?.setAttribute('aria-expanded', 'false');
}

function route(): string[] {
  return location.pathname
    .replace(/^\/app\/?/, '')
    .replace(/^\//, '')
    .split('/')
    .filter(Boolean)
    .map(decodeURIComponent);
}

function rememberPosition(): void {
  history.replaceState({ ...history.state, scrollY: window.scrollY }, '', location.href);
}

export function navigate(href: string): void {
  const destination = new URL(href, location.origin);
  if (
    destination.origin !== location.origin ||
    !(
      destination.pathname === '/' ||
      destination.pathname === '/app' ||
      destination.pathname.startsWith('/app/')
    )
  ) {
    location.assign(destination.href);
    return;
  }
  rememberPosition();
  const isDetail =
    /^\/app\/(?:work\/[^/]+|team\/requirements\/[^/]+|team\/work\/[^/]+(?:\/[^/]+)?)$/.test(
      destination.pathname,
    );
  const isList =
    /^\/app(?:\/(?:work|projects(?:\/[a-f0-9-]{36})?|team\/(?:requirements|work)))?\/?$/.test(
      location.pathname,
    );
  const fromHome = /^\/app\/?$/.test(location.pathname);
  const opensComposer =
    destination.pathname === '/app' && destination.searchParams.get('compose') === '1';
  // The unified goal editor is an intermediate step when opened from a work or
  // project list. Keep that origin across its focus-only URL cleanup and reload.
  const composeFrom =
    opensComposer && isList && !fromHome ? location.pathname + location.search : undefined;
  const returnTo = isDetail
    ? isList
      ? (fromHome && history.state?.clinxComposeFrom) || location.pathname + location.search
      : history.state?.clinxReturnTo
    : undefined;
  history.pushState(
    {
      scrollY: 0,
      ...(typeof returnTo === 'string' ? { clinxReturnTo: returnTo } : {}),
      ...(composeFrom ? { clinxComposeFrom: composeFrom } : {}),
    },
    '',
    destination.pathname + destination.search + destination.hash,
  );
  void render();
  window.scrollTo(0, 0);
}

document.addEventListener('click', (event) => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
  if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
  const url = new URL(anchor.href);
  if (
    url.origin === location.origin &&
    (url.pathname === '/app' || url.pathname.startsWith('/app/'))
  ) {
    event.preventDefault();
    navigate(url.href);
    closeNavigation();
  }
});
async function renderAtSavedPosition(): Promise<void> {
  const position = Number(history.state?.scrollY || 0);
  const href = location.href;
  const version = currentVersion + 1;
  await render();
  if (version === currentVersion && href === location.href)
    window.scrollTo(0, Number.isFinite(position) ? Math.max(0, position) : 0);
}
window.addEventListener('popstate', () => {
  void renderAtSavedPosition();
});
window.addEventListener(
  'scroll',
  () => {
    if (rendering || scrollScheduled) return;
    scrollScheduled = true;
    const version = currentVersion;
    const href = location.href;
    requestAnimationFrame(() => {
      scrollScheduled = false;
      if (!rendering && version === currentVersion && href === location.href) rememberPosition();
    });
  },
  { passive: true },
);
window.addEventListener('beforeunload', () => {
  if (!rendering) rememberPosition();
});

function navItem(label: string, href: string, glyph: string, key: string): HTMLElement {
  const anchor = link('', href, 'nav-item');
  anchor.dataset.nav = key;
  anchor.setAttribute('aria-label', label);
  anchor.title = label;
  anchor.append(icon(glyph), el('span', {}, label));
  return anchor;
}

function canCreateWork(): boolean {
  return mode === 'team'
    ? ['maintainer', 'contributor'].includes(identity?.member?.role)
    : identity?.allowTaskWrites === true;
}

function buildShell(): void {
  const name =
    identity?.workspace?.displayName ||
    identity?.workspace?.name ||
    (mode === 'team' ? '团队空间' : '个人空间');
  const brand = link('', '/app', 'brand');
  brand.setAttribute('aria-label', 'clinx 首页');
  brand.append(
    el('span', { className: 'brand-mark' }, icon('spark')),
    el('span', { className: 'brand-word' }, 'clinx'),
    el('span', { className: 'version-tag' }, document.documentElement.dataset.version || ''),
  );
  sidebar = el(
    'aside',
    { className: 'sidebar', 'aria-label': '主导航', id: 'app-navigation' },
    brand,
    el(
      'div',
      { className: 'space-switch' },
      el('div', { className: 'space-avatar' }, mode === 'team' ? icon('team') : icon('code')),
      el(
        'div',
        { className: 'space-identity' },
        el('strong', {}, name),
        el('small', {}, mode === 'team' ? '团队空间' : '本机空间'),
      ),
    ),
    el(
      'nav',
      { className: 'nav-group', 'aria-label': '工作' },
      navItem('我的工作', '/app', 'home', 'home'),
      navItem('全部需求', mode === 'team' ? '/app/team/requirements' : '/app/work', 'list', 'work'),
      navItem('项目', '/app/projects', 'folder', 'projects'),
      navItem(mode === 'team' ? '团队资料' : '资源', '/app/resources', 'book', 'resources'),
      mode === 'local' ? navItem('团队协作', '/app/team/work', 'team', 'team-work') : null,
    ),
    el(
      'div',
      { className: 'nav-label' },
      el('span', {}, '项目'),
      link('全部', '/app/projects', 'nav-all-projects'),
    ),
    el(
      'div',
      { id: 'project-shortcuts', className: 'nav-group recent-projects' },
      el('p', { className: 'nav-empty' }, '正在读取项目…'),
    ),
    el(
      'div',
      { className: 'sidebar-bottom' },
      navItem(
        mode === 'team' ? '团队设置' : '连接与设置',
        mode === 'team' ? '/app/team/settings' : '/app/settings',
        'settings',
        'settings',
      ),
      el(
        'div',
        { className: 'connection-state' },
        badge(mode === 'team' ? '团队服务已连接' : '本地服务已连接', 'green'),
      ),
    ),
  );
  breadcrumb = el('div', { className: 'breadcrumbs', 'aria-label': '当前位置' });
  const search = button('搜索需求', openSearch, 'search-trigger');
  search.setAttribute('aria-label', '搜索需求');
  search.prepend(icon('search'));
  search.append(el('kbd', {}, '⌘ K'));
  startGoalControl = button(
    '开始新目标',
    () => {
      const current = context();
      const project =
        current.route[0] === 'projects' && current.route[1]
          ? current.route[1]
          : current.query.get('project');
      const query = new URLSearchParams({ compose: '1' });
      if (project && (project === 'unassigned' || /^[a-f0-9-]{36}$/.test(project)))
        query.set('project', project);
      closeNavigation();
      navigate('/app?' + query);
    },
    'button primary',
  );
  startGoalControl.prepend(icon('plus'));
  const menu = button(
    '菜单',
    () => {
      const open = document.body.classList.toggle('nav-open');
      menu.setAttribute('aria-expanded', String(open));
    },
    'button quiet mobile-menu',
  );
  menu.setAttribute('aria-controls', 'app-navigation');
  menu.setAttribute('aria-expanded', 'false');
  menu.prepend(icon('menu'));
  const navigationToggle = button(
    '',
    () => {
      const expanded = shell.classList.toggle('navigation-expanded');
      navigationToggle.setAttribute('aria-expanded', String(expanded));
      navigationToggle.setAttribute('aria-label', expanded ? '收起导航' : '展开导航');
      navigationToggle.title = expanded ? '收起导航' : '展开导航';
    },
    'button quiet navigation-toggle',
  );
  navigationToggle.append(icon('menu'));
  navigationToggle.setAttribute('aria-label', '展开导航');
  navigationToggle.setAttribute('aria-expanded', 'false');
  navigationToggle.setAttribute('aria-controls', 'app-navigation');
  navigationToggle.title = '展开导航';
  outlet = el('main', { id: 'main', className: 'main', tabindex: '-1' });
  const topbar = el(
    'div',
    { className: 'topbar' },
    el('div', { className: 'topbar-context' }, menu, navigationToggle, breadcrumb),
    el('div', { className: 'topbar-actions' }, search, appearanceControl(), startGoalControl),
  );
  const scrim = button('关闭导航', closeNavigation, 'nav-scrim');
  scrim.tabIndex = -1;
  shell = el(
    'div',
    { className: 'app-shell' },
    scrim,
    sidebar,
    el('div', { className: 'app-body' }, topbar, outlet),
  );
  app.replaceChildren(shell);
  void refreshProjects();
}

async function refreshProjects(): Promise<void> {
  const generation = ++projectReadGeneration;
  const node = document.getElementById('project-shortcuts');
  if (!node) return;
  const stillCurrent = () =>
    generation === projectReadGeneration && node === document.getElementById('project-shortcuts');
  try {
    const catalog = await api('/api/product/catalog');
    if (!stillCurrent()) return;
    const projects = catalog.projects
      .filter((project: any) => project.status !== 'archived')
      .slice(0, 6);
    node.replaceChildren(
      ...projects.map((project: any) => {
        const item = link(
          '',
          '/app/projects/' + encodeURIComponent(project.id),
          'nav-item project-nav',
        );
        item.dataset.project = project.id;
        item.append(
          el(
            'span',
            { className: 'project-glyph', 'aria-hidden': 'true' },
            project.name.slice(0, 1),
          ),
          el('span', {}, project.name),
        );
        return item;
      }),
    );
    if (!projects.length)
      node.append(
        link(
          catalog.projects.length
            ? '查看已归档项目'
            : catalog.capabilities?.canManage
              ? '创建第一个项目'
              : '查看项目准备情况',
          '/app/projects',
          'nav-empty',
        ),
      );
    selectProjectNavigation();
  } catch {
    if (!stillCurrent()) return;
    node.replaceChildren(el('p', { className: 'nav-empty' }, '项目暂不可读'));
  }
}

function selectProjectNavigation(): void {
  const selected = route();
  const project =
    selected[0] === 'projects' ? selected[1] : new URLSearchParams(location.search).get('project');
  sidebar?.querySelectorAll<HTMLAnchorElement>('[data-project]').forEach((item) => {
    const active = Boolean(project) && item.dataset.project === project;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
}

function context(): ViewContext {
  const signal = controller.signal;
  return {
    mode,
    route: route(),
    query: new URLSearchParams(location.search),
    content: outlet,
    signal,
    navigate: (href) => {
      if (signal.aborted) return;
      navigate(href);
      void refreshProjects();
    },
    refresh: () => {
      if (signal.aborted) return;
      if (!rendering) rememberPosition();
      void renderAtSavedPosition();
      void refreshProjects();
    },
  };
}

async function render(): Promise<void> {
  if (!authenticated) return;
  document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach((dialog) => dialog.close());
  controller.abort();
  controller = new AbortController();
  const version = ++currentVersion;
  rendering = true;
  const selected = route();
  const first = selected[0] || 'home';
  const teamMembers =
    mode === 'team' &&
    first === 'team' &&
    selected.length === 1 &&
    new URLSearchParams(location.search).get('tab') === 'members';
  const teamSettings = mode === 'team' && first === 'team' && selected[1] === 'settings';
  const teamArtifact = mode === 'team' && first === 'team' && selected[1] === 'artifacts';
  const key =
    first === 'team'
      ? mode === 'team'
        ? teamMembers || teamSettings
          ? 'settings'
          : 'work'
        : selected[1] === 'work'
          ? 'team-work'
          : 'settings'
      : first;
  sidebar.querySelectorAll<HTMLAnchorElement>('[data-nav]').forEach((item) => {
    const active = item.dataset.nav === key;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  const labels: Record<string, string> = {
    home: '我的工作',
    work: '需求',
    projects: '项目',
    resources: mode === 'team' ? '团队资料' : '资源',
    settings: '连接与设置',
    team:
      mode === 'team'
        ? teamSettings
          ? '团队设置'
          : teamMembers
            ? '成员与设置'
            : '需求'
        : selected[1] === 'work'
          ? '团队协作'
          : '连接与设置',
  };
  breadcrumb.replaceChildren(
    ...(first === 'home' ? [] : [link('我的工作', '/app'), icon('chevron')]),
    teamArtifact
      ? link('需求', '/app/team/requirements')
      : el('span', {}, labels[first] || '工作空间'),
  );
  if (teamArtifact) breadcrumb.append(icon('chevron'), el('span', {}, '交付原件'));
  selectProjectNavigation();
  shell.dataset.section = first;
  const isDetail =
    (first === 'work' && selected.length > 1) ||
    (first === 'team' &&
      ((mode === 'team' && selected[1] === 'requirements' && selected.length > 2) ||
        (mode === 'local' && selected[1] === 'work' && selected.length > 2)));
  if (isDetail && shell.dataset.path !== location.pathname) {
    shell.classList.remove('navigation-expanded');
    const toggle = shell.querySelector<HTMLButtonElement>('.navigation-toggle');
    toggle?.setAttribute('aria-expanded', 'false');
    toggle?.setAttribute('aria-label', '展开导航');
    if (toggle) toggle.title = '展开导航';
    closeNavigation();
  }
  shell.dataset.path = location.pathname;
  shell.dataset.detail = String(isDetail);
  startGoalControl.hidden = first === 'home' || isDetail || !canCreateWork();
  const content = el('div', { className: 'view-content' });
  outlet.replaceChildren(content);
  const ctx = { ...context(), content };
  content.append(el('div', { className: 'loading', role: 'status' }, '正在读取…'));
  try {
    if (first === 'home') await renderHome({ ...ctx, route: ['home'] });
    else if (first === 'projects' || first === 'resources') await renderCatalog(ctx);
    else if (first === 'team' && mode === 'local' && selected[1] === 'work')
      await renderCollaboration(ctx);
    else if (first === 'team' && mode === 'local') await renderSettings(ctx);
    else if (first === 'team' && mode === 'team' && selected[1] === 'settings')
      await renderTeamSettings(ctx);
    else if (first === 'team' || (mode === 'team' && first === 'work'))
      await renderTeam({
        ...ctx,
        route: first === 'team' ? selected : ['team', 'requirements'],
      });
    else if (first === 'settings') await renderSettings(ctx);
    else if (first === 'work')
      await renderWork({ ...ctx, route: selected.length ? selected : ['home'] });
    else
      content.replaceChildren(
        emptyState(
          '没有找到这个页面',
          '可以从项目或需求列表重新进入。',
          link('返回我的工作', '/app', 'button primary'),
        ),
      );
    if (mode === 'local' && version === currentVersion && !ctx.signal.aborted) {
      const pending = pendingWorkCreation(ctx);
      if (pending) content.prepend(pending);
      const draftId = ctx.query.get('draft');
      if (draftId && !document.querySelector('.create-work-dialog'))
        await createWork(ctx, undefined, draftId);
    }
    if (version === currentVersion)
      document.title = (content.querySelector('h1')?.textContent || 'clinx') + ' · clinx';
  } catch (error) {
    if (controller.signal.aborted || version !== currentVersion) return;
    if ((error as any)?.status === 401) {
      authenticated = false;
      showLogin(errorMessage(error));
      return;
    }
    content.replaceChildren(
      pageHeader('暂时无法读取'),
      emptyState(
        '内容读取失败',
        errorMessage(error),
        button('重新读取', () => render(), 'button primary'),
      ),
    );
  } finally {
    if (version === currentVersion) rendering = false;
  }
}

function openSearch(): void {
  const dialog = openDialog('搜索需求');
  dialog.dialog.classList.add('search-dialog');
  const input = el('input', {
    className: 'input search-input',
    placeholder: '搜索需求名称、目标或材料…',
    type: 'search',
    autocomplete: 'off',
    'aria-label': '搜索关键词',
  });
  const status = el('p', {
    className: 'search-status muted',
    role: 'status',
    'aria-live': 'polite',
  });
  const results = el('div', { className: 'search-results', 'aria-label': '需求搜索结果' });
  const allResults = link(
    '查看全部需求',
    mode === 'team' ? '/app/team/requirements' : '/app/work',
    'button quiet',
  );
  let request: AbortController | null = null;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const base = mode === 'team' ? '/app/team/requirements' : '/app/work';
  const updateAllResults = () => {
    const query = input.value.trim();
    allResults.href = base + (query ? '?q=' + encodeURIComponent(query) : '');
    allResults.textContent = query ? '查看全部搜索结果' : '查看全部需求';
    return query;
  };
  const loadResults = async () => {
    request?.abort();
    request = new AbortController();
    const signal = request.signal;
    const current = ++generation;
    const query = updateAllResults();
    status.textContent = '正在查找…';
    results.setAttribute('aria-busy', 'true');
    try {
      const params = new URLSearchParams({ limit: '8' });
      if (query) params.set('q', query);
      if (mode === 'team') params.set('view', 'all');
      const page = await api(
        (mode === 'team' ? '/api/team/work?' : '/api/product/work?') + params,
        { signal },
      );
      if (signal.aborted || current !== generation || !dialog.dialog.open) return;
      const items = page.items || [];
      const incomplete = Boolean(
        page.nextAfter || page.nextCursor || page.partial || page.coverage?.complete === false,
      );
      status.textContent = items.length
        ? (query ? '搜索结果' : '最近需求') + (incomplete ? ' · 可进入全部结果继续查找' : '')
        : incomplete
          ? '本批尚未找到匹配项，可进入全部结果继续查找。'
          : query
            ? '没有找到匹配的需求，试试其他关键词。'
            : canCreateWork()
              ? '还没有需求，可以从一个目标开始。'
              : mode === 'team'
                ? '还没有可查看的需求，成员提交后会显示在这里。'
                : '当前工作空间还没有可查看的需求。';
      results.replaceChildren(
        ...items.slice(0, 8).map((item: any) => {
          const work = mode === 'team' ? item.requirement : item;
          const href = base + '/' + encodeURIComponent(work.id);
          const row = link('', href, 'search-result');
          row.append(
            el('span', { className: 'search-result-icon' }, icon('file')),
            el(
              'span',
              { className: 'search-result-content' },
              el('strong', {}, work.title),
              el('span', {}, (mode === 'team' ? work.outcome : work.summary) || '打开需求继续工作'),
            ),
            icon('arrow'),
          );
          return row;
        }),
      );
      if (!items.length && !incomplete && !query)
        results.append(
          canCreateWork()
            ? link('开始新目标', '/app?compose=1', 'button secondary')
            : link(mode === 'team' ? '查看团队与项目' : '查看工作空间', '/app', 'button secondary'),
        );
    } catch (error) {
      if (signal.aborted || current !== generation) return;
      results.replaceChildren();
      status.textContent = errorMessage(error);
    } finally {
      if (current === generation) results.setAttribute('aria-busy', 'false');
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    request?.abort();
    generation++;
    updateAllResults();
    results.replaceChildren();
    status.textContent = '正在查找…';
    timer = setTimeout(() => void loadResults(), 220);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      const first = results.querySelector<HTMLAnchorElement>('a');
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  results.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const links = [...results.querySelectorAll<HTMLAnchorElement>('a')];
    const current = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (current < 0) return;
    event.preventDefault();
    const next = current + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0) input.focus();
    else links[Math.min(next, links.length - 1)]?.focus();
  });
  const form = el(
    'form',
    {
      onsubmit: (event: Event) => {
        event.preventDefault();
        const first = results.querySelector<HTMLAnchorElement>('a');
        const href =
          first?.href ||
          base + (input.value.trim() ? '?q=' + encodeURIComponent(input.value.trim()) : '');
        dialog.close();
        navigate(href);
      },
    },
    el('div', { className: 'search-input-row' }, icon('search'), input),
  );
  dialog.body.append(form, status, results);
  dialog.footer.append(
    el('span', { className: 'muted search-key-help' }, '↑ ↓ 选择 · Enter 打开 · Esc 关闭'),
    allResults,
  );
  dialog.dialog.addEventListener(
    'close',
    () => {
      clearTimeout(timer);
      request?.abort();
    },
    { once: true },
  );
  input.focus();
  void loadResults();
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeNavigation();
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (authenticated) openSearch();
  }
});

function showLogin(message = ''): void {
  const input = el('input', {
    type: 'password',
    className: 'input',
    autocomplete: 'off',
    placeholder: '访问凭据',
    required: true,
  });
  const status = el('p', { className: 'form-status', role: 'status' }, message);
  const submit = el('button', { type: 'submit', className: 'button primary' }, '连接');
  const form = el(
    'form',
    {
      className: 'login-card',
      onsubmit: async (event: Event) => {
        event.preventDefault();
        submit.disabled = true;
        setAccessToken(input.value);
        try {
          await connect();
        } catch (error) {
          status.textContent = errorMessage(error);
          submit.disabled = false;
        }
      },
    },
    el('div', { className: 'brand' }, 'clinx'),
    el('h1', {}, mode === 'team' ? '进入团队空间' : '连接你的工作空间'),
    el(
      'p',
      { className: 'muted' },
      mode === 'team'
        ? '使用团队管理员提供的成员访问凭据。'
        : '从本地 clinx 打开的入口会自动连接。也可以输入当前服务的访问凭据。',
    ),
    field('访问凭据', input),
    submit,
    status,
  );
  app.replaceChildren(el('main', { className: 'login-page', id: 'main' }, form));
}

async function connect(): Promise<void> {
  identity = await api(mode === 'team' ? '/api/team/me' : '/api/access');
  if (mode === 'team') setDraftIdentity(identity.workspace.id + ':' + identity.member.id);
  else {
    const session = await api('/api/product/session');
    setDraftIdentity(session.workspaceId);
    identity.allowTaskWrites = false;
    try {
      const entry = await api('/api/workspace/entry');
      identity.workspace = entry.workspace;
      identity.allowTaskWrites = entry.allowTaskWrites === true;
    } catch {
      /* The setup view can display unreadable configuration. */
    }
  }
  authenticated = true;
  buildShell();
  await renderAtSavedPosition();
}

const explicitlySignedOut = new URLSearchParams(location.hash.slice(1)).get('signedout') === '1';
if (explicitlySignedOut) {
  setAccessToken('');
  history.replaceState(history.state, '', location.pathname + location.search);
}
const initialToken = initialAccessToken();
if (!explicitlySignedOut && (initialToken || mode === 'team'))
  void connect().catch((error) => showLogin(errorMessage(error)));
else showLogin();
