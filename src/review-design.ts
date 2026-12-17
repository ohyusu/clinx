// Shared, script-free chrome for the local workbench. No task metadata is embedded
// in the unauthenticated shell; links only use the already selected route.
export function workbenchShell(
  html: string,
  options: {
    locale: 'en' | 'zh-CN';
    base: string;
    section: string;
    workspace: boolean;
    nativeTurns?: boolean;
    taskWrites?: boolean;
  },
): string {
  const t = (en: string, zh: string) => (options.locale === 'zh-CN' ? zh : en);
  const icons: Record<string, string> = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
    route:
      '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M9 6h7a4 4 0 0 1 0 8H8a4 4 0 0 0 0 8"/>',
    check: '<path d="m8 12 3 3 5-6"/><rect x="3" y="3" width="18" height="18" rx="5"/>',
    stack: '<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
    spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
    folder:
      '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  };
  const icon = (name: string) =>
    `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
  const nav = (href: string, label: string, glyph: string, active: boolean, id?: string) =>
    `<a class="wb-nav-item${active ? ' is-active' : ''}" href="${href}"${active ? ' aria-current="page"' : ''}${id ? ` id="${id}"` : ''}${id === 'wb-task-current' ? ` data-work-entry-base="${options.base}"` : ''}>${icon(glyph)}<span>${label}</span></a>`;
  const task = options.base !== '' || !options.workspace;
  const workSections = ['/', '/work', '/results', '/agent', '/continuation', '/investigation'];
  const activeWork = workSections.includes(options.section);
  const detailSections = [
    ['/agreement', t('Brief and materials', '需求与资料'), 'file'],
    ['/team', t('Team collaboration', '团队协作'), 'stack'],
    ['/', t('Work record', '工作记录'), 'grid'],
    ['/work', t('Execution details', '执行详情'), 'spark'],
    ['/results', t('Results and checks', '成果与检查'), 'check'],
    ['/scenarios', t('Scenarios', '场景与环境'), 'route'],
    ['/plan', t('Acceptance', '验收计划'), 'check'],
    ['/observations', t('Evidence', '证据中心'), 'stack'],
  ];
  const selectedSection =
    (
      {
        '/attachment': '/observations',
        '/scenario-observations': '/observations',
        '/execution': '/results',
        '/comparison': '/results',
        '/diagnostic-comparison': '/results',
        '/agent': '/work',
        '/continuation': '/work',
        '/investigation': '/work',
      } as Record<string, string>
    )[options.section] ?? options.section;
  const active = activeWork
    ? t('Current work', '当前工作')
    : detailSections.find(([route]) => route === selectedSection)?.[1];
  const label = !task
    ? ({
        '/': t('My work', '我的工作'),
        '/new': t('New work', '新建工作'),
        '/team': t('Team', '团队协作'),
        '/workspace': t('Workspace setup', '工作区设置'),
        '/sources': t('Repositories', '工程与来源'),
        '/checks': t('Shared checks', '检查配置'),
        '/connections': t('AI connection', 'AI 连接'),
      }[options.section] ?? t('Workspace', '工作空间'))
    : options.section === '/investigation'
      ? t('Investigation result', '调查结果')
      : (active ??
        (options.section === '/connections'
          ? t('AI connection', 'AI 连接')
          : t('Workspace', '工作空间')));
  const taskLinks = (sections: string[][]) =>
    sections
      .map(([route, text, glyph]) =>
        nav(
          options.base + route,
          text!,
          glyph!,
          !activeWork && selectedSection === route,
          route === '/results' ? 'wb-task-results' : undefined,
        ),
      )
      .join('');
  const group = (name: string, label: string, links: string, active: boolean) =>
    `<details class="wb-nav-group" data-nav-group="${name}"${active ? ' open' : ''}><summary>${label}</summary><div class="wb-nav-group-links">${links}</div></details>`;
  const activeDetail = activeWork
    ? undefined
    : detailSections.find(([route]) => route === selectedSection)?.[1];
  const deliveryDetails = group(
    'delivery-details',
    t('Details and tools', '资料与工具') + (activeDetail ? ' · ' + activeDetail : ''),
    taskLinks(detailSections),
    false,
  );
  const workspaceSettings = group(
    'workspace-settings',
    t('Settings', '设置'),
    nav('/checks', t('Shared checks', '检查配置'), 'check', options.section === '/checks') +
      nav(
        options.base + '/connections',
        t('AI connection', 'AI 连接'),
        'spark',
        options.section === '/connections',
      ) +
      nav(
        '/workspace',
        t('Workspace setup', '工作区设置'),
        'grid',
        options.section === '/workspace',
      ),
    ['/sources', '/checks', '/workspace', '/connections'].includes(options.section),
  );
  const taskTitleSource = (
    {
      '/': 'task-title',
      '/continuation': 'continue-task',
      '/work': 'host-task-title',
      '/agent': 'host-task-title',
      '/investigation': 'investigation-task-title',
      '/agreement': 'read-title',
      '/execution': 'title',
      '/results': 'results-title',
      '/team': 'team-task-title',
      '/scenarios': 'task-title',
      '/plan': 'task-title',
      '/attachment': 'task-title',
      '/scenario-observations': 'task-title',
    } as Record<string, string>
  )[options.section];
  const taskReference = /^\/tasks\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})$/.exec(options.base)?.[1];
  const taskContext = task
    ? `<a id="wb-task-context" class="wb-task-context" href="${options.base}/"${taskTitleSource ? ` data-title-source="${taskTitleSource}"${options.section === '/' ? ' data-title-ready-source="product-overview"' : ''}` : ''}>${(taskTitleSource ? taskReference : undefined) ?? t('Current requirement', '当前需求')}</a><span class="wb-breadcrumb-divider" aria-hidden="true">/</span>`
    : '';
  const createLink =
    options.workspace && options.taskWrites !== false
      ? nav(
          '/#new',
          t('New work', '新建工作'),
          'plus',
          !task && options.section === '/new',
          'wb-new-requirement',
        )
      : '';
  const workspaceContext = options.workspace
    ? '<a class="wb-workspace-context" href="/sources">' +
      icon('folder') +
      '<span><small>' +
      t('Local workspace', '本地工作区') +
      '</small><strong id="wb-workspace-name" data-workspace-name="true">' +
      t('Current project', '当前工程') +
      '</strong></span><span class="wb-context-arrow" aria-hidden="true">⌄</span></a>'
    : '';
  const workList = options.workspace
    ? '<section class="wb-work-group" aria-label="' +
      t('Work in this workspace', '当前工作区的工作') +
      '"><div class="wb-work-group-heading"><span>' +
      t('Work list', '工作列表') +
      '</span><a href="/#requirements">' +
      t('View all', '全部') +
      '</a></div><div id="wb-work-list" class="wb-work-list" data-work-list="true"><p class="wb-work-list-note">' +
      t('Loading your work…', '正在读取工作…') +
      '</p></div></section>'
    : '';
  const sidebar =
    '<a class="wb-brand" href="' +
    (options.workspace ? '/' : options.base + '/') +
    '"><span class="wb-mark" aria-hidden="true">c</span><span>clinx</span></a>' +
    workspaceContext +
    '<nav class="wb-nav" aria-label="' +
    t('Workbench navigation', '工作台导航') +
    '">' +
    createLink +
    (options.workspace
      ? nav('/', t('My work', '我的工作'), 'grid', !task && options.section === '/') +
        nav('/team', t('Team', '团队协作'), 'stack', !task && options.section === '/team') +
        nav('/sources', t('Projects', '工程'), 'folder', options.section === '/sources')
      : '') +
    '</nav>' +
    workList +
    '<div class="wb-sidebar-bottom">' +
    (options.workspace ? workspaceSettings : '') +
    '<div class="wb-sidebar-foot"><span class="wb-local-dot" aria-hidden="true"></span>' +
    t('Runs on your computer', '在本机运行') +
    '</div></div>';
  const taskNavigation = task
    ? `<div class="wb-taskbar"><nav class="wb-primary-nav" aria-label="${t('This work', '当前工作导航')}">${nav(options.base + '/', t('Current work', '当前工作'), 'spark', activeWork, 'wb-task-current')}</nav>${deliveryDetails}</div>`
    : '';
  const workspaceCrumb =
    options.workspace && (task || options.section !== '/')
      ? `<a id="wb-workspace-return" class="wb-workspace-crumb" href="/">${t('My work', '我的工作')}</a><span class="wb-breadcrumb-divider wb-workspace-divider" aria-hidden="true">/</span>`
      : '';
  const chrome = `<a class="wb-skip" href="#wb-content">${t('Skip to content', '跳转到内容')}</a><aside class="wb-sidebar">${sidebar}</aside><div class="wb-page"><div class="wb-topbar"><nav class="wb-breadcrumb" aria-label="${t('Current location', '当前位置')}">${workspaceCrumb}${taskContext}<strong aria-current="page">${label}</strong></nav><button id="wb-command-open" class="wb-command-open" type="button" aria-haspopup="dialog" aria-controls="wb-command-dialog"><span>${t('Search or jump to…', '搜索或跳转…')}</span><kbd>⌘K</kbd></button></div>${taskNavigation}<div id="wb-content" class="wb-content" tabindex="-1">`;
  return (
    html
      // Shared defaults precede page components so equal-specificity component styles win.
      .replace('<style>', `<style>${workbenchCss}</style><style>`)
      .replace(
        '<body>',
        `<body class="clinx-app${task && options.section === '/' ? ' wb-task-overview' : ''}${!task && options.section === '/' ? ' wb-workspace-home' : ''}${!options.workspace ? ' wb-fixed-task' : ''}">${chrome}`,
      )
      .replace(
        '</body>',
        `</div></div><div id="wb-unsaved" class="wb-unsaved" hidden><span>${t('Unsaved changes on this page', '当前页面有未保存修改')}</span><button id="wb-return-draft" type="button">${t('Return to changes', '回到修改处')}</button></div><div id="wb-action-message" class="wb-action-message" hidden></div><dialog id="wb-command-dialog" class="wb-command-dialog" aria-labelledby="wb-command-title"><div class="wb-command-heading"><div><h2 id="wb-command-title">${t('Go to', '跳转到')}</h2><p>${t('Search pages and actions in this requirement.', '搜索当前需求中的页面和操作。')}</p></div><button id="wb-command-close" type="button" aria-label="${t('Close', '关闭')}">×</button></div><label class="wb-command-search-label" for="wb-command-search">${t('Search', '搜索')}<input id="wb-command-search" type="search" role="combobox" aria-controls="wb-command-list" aria-expanded="false" aria-autocomplete="list" autocomplete="off" placeholder="${t('Try “results” or “evidence”', '试试“结果”或“证据”')}" /></label><div id="wb-command-list" class="wb-command-list" role="listbox" aria-label="${t('Pages and actions', '页面和操作')}"></div><p id="wb-command-status" class="wb-command-status" role="status" aria-live="polite"></p><div class="wb-command-footer"><span>${t('Use ↑ ↓ to choose · Enter to open', '使用 ↑ ↓ 选择 · Enter 打开')}</span><kbd>Esc</kbd></div></dialog><dialog id="wb-discard-dialog" aria-labelledby="wb-discard-title"><h2 id="wb-discard-title">${t('Replace unsaved changes?', '替换尚未保存的修改？')}</h2><p>${t('The current form will be replaced. Keep editing if you still need these changes.', '当前表单会被重新读取的内容替换。如需保留修改，请继续编辑。')}</p><div class="actions"><button id="wb-keep-editing" type="button" autofocus>${t('Keep editing', '继续编辑')}</button><button id="wb-replace-draft" type="button">${t('Replace changes', '确认替换')}</button></div></dialog></body>`,
      )
  );
}

const workbenchCss = `
:root{--wb-text:#20252d;--wb-muted:#667085;--wb-line:#e8eaee;--wb-surface:#fff;--wb-accent:#5266d6;--wb-soft:#eef1ff;--wb-canvas:#fff;--ink:var(--wb-text);--muted:var(--wb-muted);--line:var(--wb-line);--purple:var(--wb-accent);--purple-soft:var(--wb-soft);--canvas:var(--wb-canvas);--surface:var(--wb-surface)}
.clinx-app{margin:0;background:var(--wb-canvas);color:var(--wb-text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;letter-spacing:0}
.clinx-app *{box-sizing:border-box}.clinx-app [hidden]{display:none!important}.clinx-app a{color:var(--wb-accent);text-underline-offset:3px}.clinx-app a.material-preview,.clinx-app a.candidate-open{color:#fff}.clinx-app a.candidate-open span{opacity:1}.clinx-app :focus-visible{outline:3px solid #a8b3f2;outline-offset:3px}
.wb-sidebar{position:fixed;inset:0 auto 0 0;width:232px;padding:20px 12px 12px;background:#f7f8fa;border-right:1px solid var(--wb-line);display:flex;flex-direction:column;z-index:12;overflow-y:auto}
.wb-brand{display:flex;align-items:center;gap:9px;margin:0 10px 23px;color:var(--wb-text)!important;text-decoration:none;font-size:23px;line-height:30px;font-weight:760;letter-spacing:-.9px}
.wb-mark{display:grid;place-items:center;width:27px;height:27px;border-radius:8px;background:#282e3a;color:#fff;font-size:27px;font-weight:700;line-height:1;padding-bottom:4px;letter-spacing:-1.5px}
.wb-workspace-context{display:flex;align-items:center;gap:9px;padding:9px 10px 11px;margin-bottom:13px;text-decoration:none;color:var(--wb-text)!important;border:1px solid var(--wb-line);border-radius:8px;background:#fff;min-width:0}
.wb-workspace-context>svg{flex-shrink:0;color:#8b94a1}.wb-workspace-context>span:first-of-type{min-width:0;flex:1}.wb-workspace-context small{display:block;color:var(--wb-muted);font-size:10px;line-height:1.4}.wb-workspace-context strong{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;font-weight:600;line-height:1.8}.wb-context-arrow{color:#929aa6}
.clinx-app .wb-nav{display:flex;flex-direction:column;gap:3px;margin:0;flex:0 0 auto}.wb-nav-item{display:flex;align-items:center;gap:9px;padding:8px 11px;min-height:36px;color:#626b79!important;border-radius:6px;text-decoration:none;font-size:13px;font-weight:500}
.wb-nav-item svg{flex-shrink:0;width:17px;height:17px;opacity:.85}.wb-nav-item:hover{background:#eceff3;color:var(--wb-text)!important}.wb-nav-item.is-active{background:#e9ecf1;color:#232b38!important;font-weight:650}.wb-nav-item.is-active svg{color:var(--wb-accent);opacity:1}
#wb-new-requirement{margin-bottom:12px;background:#fff;border:1px solid #dce0e6;color:#3d4655!important;box-shadow:0 1px 2px #20252d05;font-weight:600}#wb-new-requirement:hover{border-color:#aeb8d0;background:#fff}#wb-new-requirement svg{width:16px;color:var(--wb-accent)}
.clinx-app .wb-work-group{margin:26px 0 0;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;min-height:130px;min-width:0;flex:1}.wb-work-group-heading{display:flex;align-items:center;justify-content:space-between;padding:0 11px;margin-bottom:8px;font-size:11px;color:#8a929e;font-weight:550}.wb-work-group-heading a{color:#8a929e;text-decoration:none;font-size:10px;font-weight:400}
.wb-work-list{display:flex;flex-direction:column;gap:2px}.wb-work-link{display:flex;align-items:center;gap:8px;padding:8px 10px;min-height:34px;color:#6b7380!important;border-radius:6px;font-size:12px;text-decoration:none;min-width:0}.wb-work-link::before{content:"";width:6px;height:6px;border:1.5px solid #b6beca;border-radius:50%;flex-shrink:0}.wb-work-link span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.wb-work-link:hover{background:#eceff3}.wb-work-link[aria-current=page]{background:#e9edf9;color:#3d4f9d!important;font-weight:600}.wb-work-link[aria-current=page]::before{background:var(--wb-accent);border-color:var(--wb-accent)}.wb-work-list-note{margin:8px 11px!important;color:#929aa5;font-size:11px;line-height:1.8}
.wb-sidebar-bottom{margin-top:24px}.wb-sidebar-foot{display:flex;align-items:center;gap:7px;padding:13px 11px 3px;font-size:10px;color:#9ba2ad}.wb-local-dot{width:5px;height:5px;flex-shrink:0;border-radius:50%;background:#9ba2ad}
.wb-nav-group{margin:0;border:0;border-top:1px solid var(--wb-line);border-radius:0;padding:9px 0 0;background:transparent;box-shadow:none}.wb-nav-group>summary{list-style:none;display:flex;align-items:center;justify-content:space-between;padding:7px 11px;font-size:12px;color:#77808e}.wb-nav-group>summary::-webkit-details-marker{display:none}.wb-nav-group>summary::after{content:"⌄";font-size:12px;color:#9ca4b0}.wb-nav-group[open]>summary{margin-bottom:4px}.wb-nav-group[open]>summary::after{transform:rotate(180deg)}.wb-nav-group-links{display:flex;flex-direction:column;gap:2px}.wb-nav-group-links .wb-nav-item{font-size:12px;min-height:32px}
.wb-page{margin-left:232px;min-width:0}.wb-topbar{height:54px;border-bottom:1px solid var(--wb-line);background:rgba(255,255,255,.96);display:flex;align-items:center;justify-content:space-between;padding:0 32px;gap:16px;position:sticky;top:0;z-index:9;backdrop-filter:blur(8px)}
.clinx-app .wb-breadcrumb{display:flex;align-items:center;gap:11px;min-width:0;margin:0;flex-wrap:nowrap;color:#a2a9b2;font-size:12px}.wb-breadcrumb a{color:#8a929e;text-decoration:none;min-width:0}.wb-breadcrumb a:hover{color:var(--wb-accent)}.wb-breadcrumb .wb-task-context{color:#5b6574;font-weight:550;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wb-breadcrumb .wb-workspace-crumb,.wb-breadcrumb strong,.wb-breadcrumb-divider{flex-shrink:0}.wb-breadcrumb strong{font-weight:500;color:#697383}
.wb-content{max-width:1440px;margin:auto;padding:30px 36px 64px;outline:none;min-width:0}.wb-content>header,.wb-content>main{max-width:none;margin:0;padding:0}.wb-content>header{margin-bottom:24px}.wb-content>header>strong,.task-heading>div>strong{font-size:10px;color:#9aa2ae;letter-spacing:.05em;font-weight:500}
.clinx-app h1{font-size:27px;line-height:1.4;letter-spacing:-.55px;font-weight:650;margin:7px 0 10px}.clinx-app h2{font-size:17px;line-height:1.5;letter-spacing:-.2px;margin:0 0 12px;font-weight:650}.clinx-app h3{font-size:14px;line-height:1.5;margin:0 0 8px;font-weight:600}.clinx-app p{margin:8px 0;overflow-wrap:anywhere}.clinx-app .muted{color:var(--wb-muted);font-size:12px}.clinx-app .error{color:#b44545}
.clinx-app button,.clinx-app input,.clinx-app select,.clinx-app textarea{font:inherit;border:1px solid #dfe3e9;border-radius:7px;padding:8px 11px;color:var(--wb-text);background:#fff;max-width:100%;box-shadow:none}.clinx-app input,.clinx-app textarea,.clinx-app select{line-height:1.5}.clinx-app button{cursor:pointer;font-size:13px;font-weight:550;min-height:37px;transition:background .15s,border-color .15s}.clinx-app button:hover:not(:disabled){background:#f5f6fa;border-color:#bbc4d4}.clinx-app button:disabled{opacity:.45;cursor:not-allowed}
.clinx-app button[type=submit],.clinx-app .primary-link,.clinx-app button.primary-button{background:var(--wb-accent);color:#fff;border:1px solid var(--wb-accent);font-weight:600}.clinx-app button[type=submit]:hover:not(:disabled),.clinx-app .primary-link:hover,.clinx-app button.primary-button:hover:not(:disabled){background:#4559c4;border-color:#4559c4}.clinx-app .primary-link{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:8px 14px;min-height:36px;border-radius:7px;text-decoration:none;font-size:12px}
.clinx-app label{font-size:12px;font-weight:550;color:#596474}.clinx-app summary{cursor:pointer;font-size:12px;color:#737d8c}.clinx-app details[open]>summary{margin-bottom:12px}.clinx-app fieldset{border:0;padding:0;min-width:0}.clinx-app .actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:14px}.clinx-app .actions a{font-size:12px}
.clinx-app .box{border:1px solid var(--wb-line);border-radius:9px;background:#fff;padding:20px;margin-bottom:18px;box-shadow:none}.clinx-app form,.clinx-app article{box-shadow:none}.clinx-app form{border-color:var(--wb-line);border-radius:8px;background:#fff}.clinx-app pre{background:#f7f8fa;border:1px solid var(--wb-line);border-radius:7px;padding:13px;font:12px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}.clinx-app table{border-collapse:collapse;max-width:100%}.clinx-app td,.clinx-app th{padding:10px 12px;border-bottom:1px solid var(--wb-line);text-align:left}.clinx-app th{font-size:11px;color:var(--wb-muted);font-weight:550;background:#f9fafb}
.clinx-app #message{border:0;padding:0;background:none;margin:9px 0;color:var(--wb-muted);font-size:12px}.clinx-app #message:empty{display:none}.clinx-app #message.error{background:#fff6f5;color:#a54343;border:1px solid #efdad8;border-radius:7px;padding:11px 14px}.clinx-app #access{font-size:11px;color:var(--wb-muted);margin:0}.clinx-app #workspace-nav{font-size:11px;display:inline-block;margin-bottom:8px}.clinx-app #workspace-nav[hidden]{display:none}.task-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:20px}.clinx-app #task-outcome{color:var(--wb-muted);max-width:850px;font-size:13px;line-height:1.7}
.wb-taskbar{display:flex;align-items:center;gap:18px;min-height:44px;padding:0 32px;background:#fff}.clinx-app .wb-primary-nav{display:flex;gap:22px;min-width:0;flex:1;margin:0;padding:0}.clinx-app .wb-primary-nav .wb-nav-item{border-radius:0;min-height:44px;padding:10px 1px;justify-content:center;border:0;background:transparent;font-size:12px;box-shadow:none}.clinx-app .wb-primary-nav .wb-nav-item.is-active{color:var(--wb-text)!important}.wb-work-link[aria-busy=true],#wb-task-current[aria-busy=true]{cursor:progress;opacity:.65}.wb-work-link[aria-busy=true]::after,#wb-task-current[aria-busy=true]::after{content:attr(data-opening-label);font-size:10px;font-weight:400;white-space:nowrap;flex-shrink:0;color:var(--wb-muted)}.wb-primary-nav .wb-nav-item svg{width:15px;height:15px}
.wb-taskbar>.wb-nav-group{position:relative;border:0;padding:0;flex-shrink:0}.wb-taskbar>.wb-nav-group>summary{padding:7px 0;font-size:11px;gap:9px}.wb-taskbar>.wb-nav-group[open]>summary{margin:0}.wb-taskbar .wb-nav-group-links{position:absolute;right:0;top:calc(100% + 8px);z-index:15;min-width:196px;padding:7px;background:#fff;border:1px solid var(--wb-line);border-radius:9px;box-shadow:0 8px 32px #25304714}
.clinx-app #task-tabs{display:flex;gap:24px;flex-wrap:wrap;margin:20px 0 0;border-bottom:1px solid var(--wb-line)}.clinx-app #task-tabs button{background:transparent;border:0;border-radius:0;color:var(--wb-muted);padding:10px 0;box-shadow:none;font-size:12px}.clinx-app #task-tabs button[aria-selected=true]{color:var(--wb-accent);border-bottom:2px solid var(--wb-accent)}
.wb-section-heading{display:flex;align-items:center;justify-content:space-between;margin:24px 0 12px;gap:14px}.wb-section-heading h2{font-size:15px;margin:0}.wb-section-heading span{color:var(--wb-muted);font-size:11px}.wb-advanced{margin-top:18px;border:1px solid var(--wb-line);border-radius:8px;background:#fff;padding:13px 16px}.wb-advanced>summary{font-size:12px;font-weight:500}.wb-advanced .overview-result{border:0;box-shadow:none;margin:12px 0 0;padding:6px}.wb-advanced .next-action{margin-top:12px}.wb-advanced .box{margin:16px 0 0}.clinx-app .overview-result h2{font-size:16px}.clinx-app .overview-result p{font-size:12px}
.wb-workspace-footer{margin-top:24px}.wb-workspace-footer>summary,.wb-settings>summary{font-size:11px}.wb-workspace-footer form,.wb-settings .box{margin-top:12px}.wb-settings{margin-top:22px}.wb-access{display:inline-block;margin-top:7px}.wb-access>summary{font-size:10px}.wb-access[open]{display:block}.clinx-app .wb-content>main>nav{font-size:12px;margin:12px 0}.clinx-app .wb-content>main>p:not(#message){font-size:12px;color:var(--wb-muted)}
.wb-skip{position:fixed;left:244px;top:-100px;z-index:50;background:#fff;padding:12px}.wb-skip:focus{top:8px}.wb-unsaved{position:fixed;bottom:18px;left:calc(50% + 116px);transform:translateX(-50%);z-index:40;display:flex;align-items:center;gap:20px;padding:10px 16px;background:#fff9ed;border:1px solid #e9d8ad;border-radius:9px;box-shadow:0 4px 24px #20304012;font-size:12px;max-width:calc(100vw - 32px)}.wb-action-message{position:fixed;right:22px;bottom:80px;z-index:39;max-width:min(460px,calc(100vw - 32px));max-height:180px;overflow:auto;background:#fff;border:1px solid #cddfd5;border-radius:9px;padding:14px 18px;box-shadow:0 4px 20px #20304012;font-size:12px;white-space:pre-wrap}.wb-action-message.error{border-color:#e5b4ba;background:#fff5f5}
.clinx-app #scenario-form,.clinx-app #plan-form{padding:0;border:0;background:none;box-shadow:none}.clinx-app .scenario{border:1px solid var(--wb-line);border-radius:8px;padding:18px 20px;margin:12px 0;background:#fff}.clinx-app .scenario>summary,.clinx-app .obligation>summary{font-size:14px;font-weight:550;color:var(--wb-text)}.wb-scenario-meta{display:block;font-weight:400;color:var(--wb-muted);font-size:11px;padding:7px 0 0 18px}.wb-scenario-state{display:inline-block;font-size:10px;padding:1px 7px;border-radius:5px;background:#fff4df;color:#916924;margin-left:10px}.wb-scenario-state.configured{background:#eef4f8;color:#52708a}.clinx-app .scenario .target{border:1px solid #e0e4f3;background:#f7f8fc;border-radius:8px;padding:16px}.clinx-app .scenario .identity{border:1px solid var(--wb-line);background:#f7f8fa;border-radius:8px}.clinx-app .scenario .target p{font-size:11px;color:var(--wb-muted)}.clinx-app .scenario .target>label{display:inline-block;width:calc(50% - 12px);margin:10px 12px 0 0;vertical-align:top}.clinx-app .obligation[open]>summary{border-bottom:1px solid var(--wb-line);padding-bottom:14px;margin-bottom:14px}.clinx-app .wb-condition-identity{margin:15px 0;border:1px solid var(--wb-line);padding:12px;background:#f9fafb;border-radius:7px}.clinx-app .wb-condition-identity summary{font-size:11px}.wb-list-tools{background:#fff;border:1px solid var(--wb-line);border-radius:8px;padding:14px 18px;margin:20px 0}.wb-list-tools label{margin:6px 0}.clinx-app .wb-list-tools input{width:100%}.clinx-app .wb-list-tools select{width:auto;min-width:160px}
.wb-success-next{border:1px solid #d5e5da;background:#f4f9f5;padding:18px;border-radius:8px;margin:20px 0}.wb-empty-actions{display:flex;align-items:center;gap:18px;margin:20px 0}.clinx-app .wb-observation-record{padding:15px 18px;margin:9px 0;border-color:var(--wb-line);border-left:3px solid #bac3cf}.clinx-app .wb-observation-record strong{display:block;font-size:13px;font-weight:550}.clinx-app .wb-observation-record small{display:block;margin-top:8px;color:var(--wb-muted);font-size:11px}.clinx-app .wb-observation-record[data-outcome=fail]{border-left-color:#c16a68}.clinx-app .wb-observation-record[aria-pressed=true]{background:#eef1ff;border-color:#b9c2ea}.wb-evidence-tabs{display:flex;gap:24px;padding:8px 0;border-bottom:1px solid var(--wb-line);margin:12px 0 20px!important;font-size:12px}.wb-evidence-tabs strong{color:var(--wb-accent);font-weight:600}
.clinx-app dialog{border:1px solid var(--wb-line);border-radius:12px;padding:26px;max-width:min(440px,calc(100vw - 32px));color:var(--wb-text);background:#fff;box-shadow:0 16px 70px #16203026}.clinx-app dialog::backdrop{background:#10182752}.clinx-app dialog p{font-size:13px;color:var(--wb-muted)}
.clinx-app #wb-access-copy{min-height:29px;padding:5px 8px;border:0;background:transparent;color:#8993a2;font-size:11px;font-weight:400;flex-shrink:0}.clinx-app #wb-access-notice:empty{display:none}.clinx-app #wb-access-notice:not(:empty){position:absolute;right:32px;top:48px;padding:9px 12px;border:1px solid var(--wb-line);border-radius:7px;background:#fff;box-shadow:0 4px 18px #20304012;font-size:11px;max-width:340px}.clinx-app .wb-command-open{display:inline-flex;align-items:center;gap:22px;margin-left:auto;flex:0 0 auto;padding:5px 8px;min-height:29px;border:1px solid #eceef2;border-radius:5px;background:#fafbfc;color:#9199a5;font-size:11px;font-weight:400;box-shadow:none}.clinx-app .wb-command-open:hover{background:#f4f5f8;border-color:#cdd4df;color:#687387}.wb-command-open kbd,.wb-command-footer kbd{font:10px ui-monospace,SFMono-Regular,Menlo,monospace;padding:1px 4px;border:1px solid #e0e3e9;border-radius:3px;background:#fff;color:#929aa7}
.clinx-app .wb-command-dialog{width:min(560px,calc(100vw - 32px));max-width:none;padding:0;overflow:hidden}.wb-command-heading{display:flex;align-items:start;justify-content:space-between;gap:20px;padding:22px 24px 8px}.wb-command-heading h2{margin:0;font-size:18px}.wb-command-heading p{margin:4px 0 0;color:var(--wb-muted);font-size:12px}.clinx-app .wb-command-heading button{padding:0;min-width:30px;min-height:30px;border:0;background:transparent;box-shadow:none;font-size:22px;color:#7b8492}.wb-command-search-label{display:block;padding:10px 24px 14px;color:var(--wb-muted);font-size:11px}.wb-command-search-label input{display:block;width:100%;margin-top:5px;background:#fafbfc}.wb-command-list{max-height:min(420px,55vh);overflow:auto;padding:0 12px 8px}.clinx-app .wb-command-option{display:flex;align-items:center;gap:12px;width:100%;padding:11px 12px;border:1px solid transparent;border-radius:7px;background:transparent;box-shadow:none;text-align:left;color:var(--wb-text);font-size:13px;font-weight:500}.clinx-app .wb-command-option:hover,.clinx-app .wb-command-option[aria-selected=true]{background:#eef1ff;border-color:#e0e5fb;color:#4457b0}.wb-command-option small{margin-left:auto;color:var(--wb-muted);font-size:10px;font-weight:400}.wb-command-empty{padding:20px 12px;color:var(--wb-muted);font-size:12px}.wb-command-status{min-height:18px;margin:0;padding:0 24px 8px;color:var(--wb-muted);font-size:11px}.wb-command-footer{display:flex;align-items:center;justify-content:space-between;padding:11px 24px 16px;border-top:1px solid var(--wb-line);color:var(--wb-muted);font-size:10px}
.clinx-app.wb-fixed-task .wb-sidebar{display:none}.clinx-app.wb-fixed-task .wb-page{margin-left:0}.clinx-app.wb-fixed-task .wb-unsaved{left:50%}
@media(min-width:1550px){.wb-content{padding:38px 48px 72px}}
@media(max-width:1120px){.wb-sidebar{width:214px}.wb-page{margin-left:214px}.wb-content{padding:26px}.wb-topbar,.wb-taskbar{padding-left:26px;padding-right:26px}}
@media(max-width:800px){.wb-sidebar{position:relative;inset:auto;width:auto;padding:9px 16px;border-right:0;border-bottom:1px solid var(--wb-line);display:block}.wb-brand{margin:0 0 7px;font-size:22px;min-height:34px}.wb-mark{width:24px;height:24px;font-size:24px}.wb-workspace-context,.wb-work-group,.wb-sidebar-foot{display:none}.wb-sidebar-bottom{display:block;position:absolute;right:16px;top:12px;margin:0}.wb-sidebar-bottom .wb-nav-group{border:0;padding:0}.wb-sidebar-bottom .wb-nav-group>summary{padding:7px 9px;gap:12px;min-height:34px}.wb-sidebar-bottom .wb-nav-group-links{position:absolute;right:0;top:42px;min-width:192px;padding:7px;background:#fff;border:1px solid var(--wb-line);border-radius:8px;box-shadow:0 8px 30px #25304718}.clinx-app .wb-nav{flex-direction:row;gap:5px;flex-wrap:wrap}.wb-nav-item{min-height:38px;padding:7px 10px;font-size:12px}.wb-nav-item svg{width:15px;height:15px}#wb-new-requirement{margin:0 4px 0 0}.wb-page{margin-left:0}.wb-topbar{position:relative;height:auto;min-height:45px;padding:8px 20px}.clinx-app .wb-breadcrumb{gap:8px}.wb-breadcrumb .wb-workspace-crumb,.wb-workspace-divider{display:none}.wb-content{padding:22px 20px 40px}.wb-taskbar{padding:0 20px;gap:0 12px;flex-wrap:wrap}.wb-taskbar>.wb-nav-group{max-width:100%}.wb-taskbar>.wb-nav-group>summary{white-space:normal}.clinx-app .wb-primary-nav{flex-basis:220px}.clinx-app .wb-primary-nav{gap:17px}.clinx-app .wb-primary-nav .wb-nav-item{gap:6px;white-space:nowrap}.wb-taskbar>.wb-nav-group>summary{font-size:10px}.wb-primary-nav .wb-nav-item svg{display:none}.wb-skip{left:10px}.wb-unsaved{left:50%;width:max-content;gap:12px}.wb-action-message{right:16px}.clinx-app .wb-command-open{gap:8px}.wb-command-open kbd{display:none}.clinx-app #workspace-nav,.task-heading>div>strong{display:none!important}.clinx-app #task-tabs{margin-top:12px}.clinx-app .wb-content>header{margin-bottom:18px}.clinx-app h1,.clinx-app #task-title{font-size:23px}.clinx-app .scenario .target>label{display:block;width:100%;margin-right:0}}
@media(max-width:480px){.wb-content{padding:20px 16px 36px}.wb-topbar,.wb-taskbar{padding-left:16px;padding-right:16px}.wb-taskbar>.wb-nav-group{flex-basis:100%;padding-bottom:7px}.wb-taskbar>.wb-nav-group>summary{justify-content:flex-start}.wb-taskbar .wb-nav-group-links{left:0;right:auto}.clinx-app .wb-primary-nav{flex-basis:100%}.task-heading{display:block}.task-heading>button{margin-top:10px}.clinx-app h1{font-size:22px}.clinx-app .wb-command-open>span{max-width:72px;overflow:hidden;white-space:nowrap}.clinx-app .box{padding:16px}.clinx-app .wb-command-dialog{width:calc(100vw - 20px)}.wb-command-heading,.wb-command-search-label,.wb-command-footer{padding-left:18px;padding-right:18px}}
@media(prefers-reduced-motion:reduce){.clinx-app *{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
`;
