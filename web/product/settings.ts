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
  link,
  notify,
  openDialog,
  pageHeader,
  readDraft,
  readDrafts,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';
import { renderConnection } from './execution.js';
import {
  readTeamSourceReturn,
  teamSourceSettingsHref,
  teamSourceReturnHref,
} from './team-work-context.js';

export async function renderSettings(ctx: ViewContext): Promise<void> {
  const section = ctx.route[0] === 'team' ? 'teams' : ctx.route[1] || 'sources';
  const teamReturn = readTeamSourceReturn(ctx.query);
  ctx.content.replaceChildren(
    pageHeader('连接与设置', '连接你的代码和团队，开始真实工作。'),
    el(
      'nav',
      { className: 'tabs', 'aria-label': '设置分类' },
      link(
        '本地工程',
        teamReturn ? teamSourceSettingsHref(teamReturn) : '/app/settings/sources',
        'tab' + (section === 'sources' ? ' active' : ''),
      ),
      link(
        'Codex 连接',
        '/app/settings/connection',
        'tab' + (section === 'connection' ? ' active' : ''),
      ),
      link('团队空间', '/app/settings/teams', 'tab' + (section === 'teams' ? ' active' : '')),
    ),
  );
  const body = el('section', { className: 'stack' });
  ctx.content.append(body);
  const nested = { ...ctx, content: body };
  if (section === 'connection') await renderConnection(nested);
  else if (section === 'teams') await renderTeams(nested);
  else await renderSources(nested);
}

type DiscoveredSource = { id: string; location: string; root: string };

function engineeringEntries(discovery: any, source: string | null) {
  const entries =
    source === null
      ? []
      : (discovery?.candidates ?? []).filter(
          (item: any) =>
            item.source === source && ['build', 'start', 'test', 'check'].includes(item.purpose),
        );
  const inspected =
    source === null
      ? discovery?.coordination
      : (discovery?.sources ?? []).find((item: any) => item.id === source);
  const references: { path: string }[] = inspected?.index ?? [];
  const skillDirectories: string[] = inspected?.skillDirectories ?? [];
  const count = entries.length + references.length + skillDirectories.length;
  const diagnostics: { path: string; reason: string }[] = inspected?.diagnostics ?? [];
  if (!count && !diagnostics.length) return null;
  const label: Record<string, string> = {
    build: '构建',
    start: '启动',
    test: '测试',
    check: '检查',
  };
  return el(
    'details',
    { className: 'engineering-entries', ...(source === null ? {} : { 'data-source-id': source }) },
    el(
      'summary',
      {},
      '工程入口（待核对） · ' + count + (diagnostics.length ? ' · 缺口 ' + diagnostics.length : ''),
    ),
    el(
      'p',
      { className: 'muted' },
      '来自工程自身的静态入口。先阅读适用指南，复用已有工具和 Skill；尚未检查宿主发现、授权、依赖或运行环境，也未执行命令。',
    ),
    ...references
      .slice(0, 12)
      .map((item) =>
        el(
          'div',
          { className: 'stack' },
          el('small', { className: 'muted' }, '资料 / 配置入口'),
          el('code', { className: 'prose' }, item.path),
        ),
      ),
    references.length > 12
      ? el('small', { className: 'muted' }, '其余资料与配置可通过静态调查查看。')
      : null,
    ...skillDirectories.map((path) =>
      el(
        'div',
        { className: 'stack' },
        el('small', { className: 'muted' }, '可能的 Skill 目录（不代表已启用）'),
        el('code', { className: 'prose' }, path),
      ),
    ),
    ...entries
      .slice(0, 12)
      .map((item: any) =>
        el(
          'div',
          { className: 'stack' },
          el(
            'small',
            { className: 'muted' },
            label[item.purpose] + ' · ' + item.origin.path + ' · ' + item.origin.key,
          ),
          el('code', { className: 'prose' }, JSON.stringify(item.command)),
        ),
      ),
    entries.length > 12
      ? el('small', { className: 'muted' }, '其余入口可通过静态调查查看。')
      : null,
    ...diagnostics
      .slice(0, 12)
      .map((item) =>
        el('small', { className: 'muted' }, '未能静态调查：' + item.path + ' · ' + item.reason),
      ),
    diagnostics.length > 12
      ? el('small', { className: 'muted' }, '其余调查缺口可通过静态调查查看。')
      : null,
  );
}

function showDiscoveredSources(ctx: ViewContext, workspaceState: any, catalog?: any) {
  const discovery = workspaceState.workspace.discovery;
  const allowed = workspaceState.workspace.config
    ? catalog?.allowSourceRegistration === true
    : workspaceState.allowWorkspaceSetup === true;
  const projects: DiscoveredSource[] = (discovery?.sources ?? []).filter(
    (source: any) => source.origin === 'discovered' && typeof source.location === 'string',
  );
  if (
    !allowed ||
    (!projects.length && !discovery?.locationsTruncated && !discovery?.discoveryIssues?.length)
  )
    return;
  ctx.content.append(
    el(
      'section',
      { className: 'panel panel-body stack' },
      el('h3', {}, '发现的本机工程'),
      el(
        'p',
        { className: 'muted' },
        '只读发现的仓库线索。选择与当前工作相关的工程，再核对文件范围。不会自动接入或执行命令。',
      ),
      ...projects.map((project) =>
        el(
          'div',
          { className: 'stack' },
          el(
            'div',
            { className: 'section-heading' },
            el('span', {}, project.location),
            button(
              '接入 ' + project.location,
              () => sourceDialog(ctx, workspaceState, catalog, undefined, project),
              'button secondary small',
            ),
          ),
          engineeringEntries(discovery, project.id),
        ),
      ),
      discovery?.locationsTruncated || discovery?.discoveryIssues?.length
        ? el('small', { className: 'muted' }, '发现范围不完整，也可以直接填写其他工程目录。')
        : null,
    ),
  );
}

async function renderSources(ctx: ViewContext): Promise<void> {
  const value = await api('/api/workspace?discover=1', { signal: ctx.signal });
  const workspace = value.workspace;
  const teamReturn = readTeamSourceReturn(ctx.query);
  const projectId = ctx.query.get('project');
  if (teamReturn)
    ctx.content.append(
      el(
        'div',
        { className: 'notice stack' },
        el(
          'p',
          {},
          '正在为原团队需求连接本机代码。接入后会返回同一份需求，由你确认工程与团队交付要求。',
        ),
        link('返回原团队需求继续接入', teamSourceReturnHref(teamReturn), 'button quiet'),
      ),
    );
  else if (projectId && /^[a-f0-9-]{36}$/.test(projectId))
    ctx.content.append(
      el(
        'div',
        { className: 'notice stack' },
        el('p', {}, '正在为项目接入代码目录。接入完成后，会返回项目确认使用这个工程。'),
        link('返回项目设置', '/app/projects/' + projectId + '/settings', 'button quiet'),
      ),
    );
  ctx.content.append(
    el(
      'div',
      { className: 'panel panel-body stack' },
      el('h2', {}, workspace.config?.displayName || workspace.config?.name || '连接第一个工程'),
      el(
        'p',
        { className: 'muted' },
        '本地路径用于找到你的代码。团队共享工程说明与资料，本机路径和访问凭据保留在这台设备。',
      ),
      el('p', { className: 'meta' }, '工作空间：' + workspace.root),
    ),
  );
  const selectedRoot = workspace.discovery?.sources?.find(
    (source: any) => source.origin === 'selected' && source.root === workspace.root,
  );
  const workspaceEntries = selectedRoot
    ? engineeringEntries(workspace.discovery, selectedRoot.id)
    : engineeringEntries(workspace.discovery, null);
  if (workspaceEntries)
    ctx.content.append(
      el(
        'section',
        { className: 'panel panel-body stack', 'data-coordination-entries': '' },
        el('h3', {}, '工作空间入口'),
        el(
          'p',
          { className: 'muted' },
          '协调工作空间的现有入口。此处的导航不会自动接入工程、授权或运行工具。',
        ),
        workspaceEntries,
      ),
    );
  for (const { key, value: saved } of [
    ...readDrafts<any>('setup-workspace'),
    ...readDrafts<any>('add-source'),
  ]) {
    if (!saved.pending) continue;
    ctx.content.append(
      el(
        'div',
        { className: 'notice warning stack' },
        el(
          'p',
          {},
          '有一次工程接入等待核对：' + (saved.pending.source?.name || saved.name || '本地工程'),
        ),
        button('核对上次接入', () => sourceDialog(ctx, value, undefined, key), 'button secondary'),
      ),
    );
  }
  if (workspace.state === 'invalid') {
    ctx.content.append(
      emptyState(
        '已有工程配置需要修复',
        workspace.configurationIssue || '请先核对已有配置，保存的需求和成果仍然保留。',
        link('查看配置修复工具', '/workspace', 'button secondary'),
      ),
    );
    return;
  }
  if (!workspace.config) {
    ctx.content.append(
      emptyState(
        '把工程接入 clinx',
        '选择代码目录和要使用的文件范围，然后就可以创建需求。',
        value.allowWorkspaceSetup
          ? button('连接工程', () => sourceDialog(ctx, value), 'button primary')
          : undefined,
      ),
    );
    showDiscoveredSources(ctx, value);
    return;
  }
  const catalog = await api('/api/source-locations', { signal: ctx.signal });
  ctx.content.append(
    el(
      'div',
      { className: 'section-heading' },
      el('h2', {}, '已连接工程'),
      catalog.allowSourceRegistration
        ? button('添加工程', () => sourceDialog(ctx, value, catalog), 'button primary')
        : null,
    ),
  );
  ctx.content.append(
    el(
      'div',
      { className: 'grid' },
      catalog.sources.map((source: any) =>
        el(
          'article',
          { className: 'card stack' },
          el(
            'div',
            { className: 'section-heading' },
            el('h3', {}, source.name || source.id),
            badge('本地工程'),
          ),
          el('p', { className: 'work-summary' }, source.path),
          el('small', { className: 'muted' }, '使用范围：' + source.inputs.join('、')),
          engineeringEntries(workspace.discovery, source.id),
          catalog.allowSourceRelocation
            ? button(
                '更换本机位置',
                () => relocateSource(ctx, source, catalog),
                'button secondary small',
              )
            : null,
        ),
      ),
    ),
  );
  showDiscoveredSources(ctx, value, catalog);
  ctx.content.append(
    el(
      'div',
      { className: 'notice' },
      '接入工程只建立本地关联。运行代码和检查需要在具体需求中明确发起。',
    ),
    el(
      'details',
      { className: 'panel panel-body' },
      el('summary', {}, '更多工程设置'),
      el(
        'div',
        { className: 'actions' },
        link('公共检查', '/checks', 'button secondary'),
        link('导入与导出工程定义', '/workspace-definition', 'button secondary'),
      ),
    ),
  );
}

const settingsStorageUnavailable =
  '本机暂时无法保留这次操作。输入仍在本页，请恢复浏览器存储后重试。';
const sameSettingsValue = (left: unknown, right: unknown) =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

// Settings forms share the existing draft lock. Network operations remain outside it.
function settingsDraft(
  key: string,
  active: () => boolean,
  unavailable = settingsStorageUnavailable,
) {
  let value = readDraft<any>(key) || {};
  let observed = JSON.stringify(readDraft<any>(key) ?? null);
  let queue = Promise.resolve();
  const persist = (next: any) => {
    if (JSON.stringify(readDraft<any>(key) ?? null) !== observed)
      throw new Error('另一页面已经更新这份输入或保留了一次操作。请关闭后重新打开核对。');
    saveDraft(key, next);
    if (!sameSettingsValue(readDraft<any>(key), next)) throw new Error(unavailable);
    value = next;
    observed = JSON.stringify(next);
  };
  return {
    get value() {
      return value;
    },
    keep(next: any, failed: (error: unknown) => void) {
      queue = queue
        .catch(() => {})
        .then(() =>
          coordinateDraft(
            key,
            () => {
              if (!active()) return;
              if (readDraft<any>(key)?.pending)
                throw new Error('已有一次操作等待核对，请关闭后重新打开；原操作已保留。');
              persist(next);
            },
            unavailable,
          ),
        )
        .catch(failed);
    },
    async reserve(next: any) {
      await queue;
      await coordinateDraft(
        key,
        () => {
          if (!active()) throw new Error('窗口已关闭，本次尚未提交。');
          if (readDraft<any>(key)?.pending)
            throw new Error('已有一次操作等待核对，请关闭后重新打开。');
          persist(next);
        },
        unavailable,
      );
    },
    async replacePending(expected: any, pending: any | undefined, allowInactive = false) {
      await queue;
      await coordinateDraft(
        key,
        () => {
          if (!allowInactive && !active()) throw new Error('请重新打开原操作核对结果。');
          if (!sameSettingsValue(readDraft<any>(key)?.pending, expected))
            throw new Error('原操作记录已经变化，请重新打开核对。');
          const next = { ...value };
          if (pending) next.pending = pending;
          else delete next.pending;
          persist(next);
        },
        unavailable,
      );
    },
    async complete(expected: any) {
      await queue;
      return coordinateDraft(
        key,
        () => {
          if (!active()) return false;
          if (
            !sameSettingsValue(readDraft<any>(key), value) ||
            !sameSettingsValue(value.pending, expected)
          )
            throw new Error('另一页面已更新草稿，已保存结果不会清除新的输入。请重新打开核对。');
          clearDraft(key);
          if (readDraft<any>(key) !== null)
            throw new Error('结果已确认，但本机确认记录尚未清除。恢复浏览器存储后可再次核对。');
          value = {};
          observed = 'null';
          return true;
        },
        unavailable,
      );
    },
    assertPending(expected: any) {
      if (!active()) throw new Error('窗口已关闭，本次未继续提交。');
      if (!sameSettingsValue(readDraft<any>(key)?.pending, expected))
        throw new Error('原操作记录已经变化，请重新打开核对。');
    },
  };
}
function revealSettingsStatus(
  dialog: ReturnType<typeof openDialog>,
  ctx: ViewContext,
  status: HTMLElement,
) {
  requestAnimationFrame(() => {
    if (
      ctx.signal.aborted ||
      !dialog.dialog.open ||
      !dialog.dialog.isConnected ||
      document.querySelector('dialog[open]:last-of-type') !== dialog.dialog
    )
      return;
    status.scrollIntoView({ block: 'nearest' });
  });
}
function sourceIdentity(source: any) {
  return (
    source && {
      id: source.id,
      name: source.name ?? null,
      path: source.path,
      inputs: source.inputs,
      exclude: source.exclude ?? [],
    }
  );
}

async function sourceDialog(
  ctx: ViewContext,
  workspaceState: any,
  catalog?: any,
  recoveryKey?: string,
  suggestion?: DiscoveredSource,
): Promise<void> {
  const creating = recoveryKey
    ? recoveryKey.startsWith('setup-workspace')
    : !workspaceState.workspace.config;
  const requestedTeam = readTeamSourceReturn(ctx.query);
  const key =
    recoveryKey ??
    (creating ? 'setup-workspace' : 'add-source') +
      (requestedTeam
        ? ':team:' +
          requestedTeam.connectionId +
          ':' +
          requestedTeam.requirementId +
          ':' +
          requestedTeam.draftId
        : '');
  const dialog = openDialog(creating ? '连接第一个工程' : '添加本地工程');
  ctx.signal.addEventListener('abort', dialog.close, { once: true });
  const active = () => !ctx.signal.aborted && dialog.dialog.open;
  const stored = settingsDraft(key, active);
  const draft = stored.value;
  let pending = draft.pending;
  let busy = false;
  let previewAgain = false;
  const returnTeam = draft.returnTeam
    ? readTeamSourceReturn(
        new URLSearchParams({
          teamConnection: draft.returnTeam.connectionId,
          teamRequirement: draft.returnTeam.requirementId,
          teamDraft: draft.returnTeam.draftId,
        }),
      )
    : !pending
      ? requestedTeam
      : null;
  const requestedProject = draft.returnProjectId || (!pending ? ctx.query.get('project') : null);
  const returnProjectId =
    !returnTeam && typeof requestedProject === 'string' && /^[a-f0-9-]{36}$/.test(requestedProject)
      ? requestedProject
      : null;
  const finishConnection = (sourceId: string) => {
    if (returnTeam) ctx.navigate(teamSourceReturnHref(returnTeam, sourceId));
    else if (returnProjectId)
      ctx.navigate(
        '/app/projects/' +
          returnProjectId +
          '/settings?connectSource=' +
          encodeURIComponent(sourceId),
      );
    else ctx.refresh();
  };
  const suggestedName = suggestion
    ? (suggestion.location === '.'
        ? suggestion.root.split('/').at(-1)
        : suggestion.location.split('/').at(-1)) || '本地工程'
    : '';
  const freshSuggestion =
    suggestion &&
    !pending &&
    draft.path === undefined &&
    draft.name === undefined &&
    draft.inputs === undefined;
  const name = el('input', {
    className: 'input',
    value: draft.name ?? (freshSuggestion ? suggestedName : ''),
    placeholder: creating ? '例如：订单服务' : '例如：管理端',
    maxlength: '160',
    required: true,
  });
  const path = el('input', {
    className: 'input',
    value: draft.path ?? (freshSuggestion ? suggestion.location : '.'),
    placeholder: '本机代码目录，例如 /path/to/orders',
    required: true,
  });
  const inputs = el('textarea', {
    className: 'input',
    rows: '3',
    value: draft.inputs ?? (freshSuggestion ? '' : '.'),
    placeholder: '每行一个文件或目录，例如 src、README.md',
  });
  const selection = el('div', { className: 'stack' });
  const status = el('div', { className: 'form-status', role: 'status' });
  const snapshot = () => ({
    name: name.value,
    path: path.value,
    inputs: inputs.value,
    returnProjectId,
    returnTeam,
  });
  const keep = () => {
    if (busy || pending) return;
    stored.keep(snapshot(), (error) => {
      if (active()) status.textContent = errorMessage(error);
    });
  };
  [name, inputs].forEach((control) => control.addEventListener('input', keep));
  let listingVersion = 0;
  path.addEventListener('input', () => {
    listingVersion++;
    inputs.value = '';
    selection.replaceChildren();
    status.textContent = '目录已变化，请重新选择使用范围。';
    keep();
  });
  const inspect = button('查看目录内容', async () => {
    if (busy || pending) return;
    const version = ++listingVersion;
    const requestedPath = path.value.trim();
    inspect.disabled = true;
    try {
      const listing = await api(
        creating ? '/api/workspace/inputs' : '/api/source-registrations/inputs',
        {
          method: 'POST',
          body: JSON.stringify({ path: requestedPath }),
        },
      );
      if (
        !active() ||
        busy ||
        pending ||
        version !== listingVersion ||
        path.value.trim() !== requestedPath
      )
        return;
      const chosen = new Set(inputs.value.split('\n').map((item) => item.trim()));
      const controls = listing.entries.map((entry: any) =>
        el('input', { type: 'checkbox', value: entry.name, checked: chosen.has(entry.name) }),
      );
      selection.replaceChildren(
        el('p', { className: 'muted' }, '选择本次要使用的内容。生成物与依赖目录已从列表中省略。'),
        ...listing.entries.map((entry: any, index: number) =>
          el('label', { className: 'actions' }, controls[index], entry.name),
        ),
        listing.truncated
          ? el(
              'small',
              { className: 'muted' },
              '目录较大，只列出首批内容；也可以在使用范围中直接填写。',
            )
          : el('span'),
      );
      for (const control of controls)
        control.addEventListener('change', () => {
          if (busy || pending || version !== listingVersion || path.value.trim() !== requestedPath)
            return;
          inputs.value = controls
            .filter((item: HTMLInputElement) => item.checked)
            .map((item: HTMLInputElement) => item.value)
            .join('\n');
          keep();
        });
    } catch (error) {
      if (active() && version === listingVersion) status.textContent = errorMessage(error);
    } finally {
      inspect.disabled = busy || Boolean(pending);
    }
  });
  dialog.body.append(
    field('工程名称', name),
    field('本机代码位置', path, '“.” 表示当前工作空间目录。'),
  );
  if (suggestion && !freshSuggestion && !pending) {
    dialog.body.append(
      el(
        'div',
        { className: 'notice stack' },
        el('p', {}, '已保留上次输入。要改用发现的工程，请明确选择。'),
        button(
          '改用 ' + suggestion.location,
          () => {
            if (busy || pending) return;
            name.value = suggestedName;
            path.value = suggestion.location;
            inputs.value = '';
            listingVersion++;
            selection.replaceChildren();
            keep();
            inspect.click();
          },
          'button secondary small',
        ),
      ),
    );
  }
  dialog.body.append(inspect);
  dialog.body.append(
    selection,
    field(
      '使用范围',
      inputs,
      '每行一个文件或目录。“.” 使用工程内所有未排除的文件；依赖、版本控制和生成目录会被排除。',
    ),
    status,
  );
  const update = () => {
    for (const control of [name, path, inputs, inspect])
      control.disabled = busy || Boolean(pending);
    selection.querySelectorAll<HTMLInputElement>('input').forEach((control) => {
      control.disabled = busy || Boolean(pending);
    });
    submit.disabled = busy;
    submit.textContent = pending ? '核对上次接入' : previewAgain ? '重新预览并接入' : '接入工程';
  };
  const confirmed = async (expected: any, current: any) => {
    const source = current.workspace.config?.sources?.find(
      (item: any) => item.id === expected.source.id,
    );
    if (!source) throw new Error('尚未确认接入结果。已保留原输入，请刷新后核对工程列表。');
    const setup = expected.endpoint === '/api/workspace' ? expected.submission.setup : undefined;
    if (
      !sameSettingsValue(sourceIdentity(source), sourceIdentity(expected.source)) ||
      (setup &&
        (current.workspace.config.name !== setup.name ||
          current.workspace.config.displayName !== setup.displayName))
    )
      throw new Error(
        '当前配置尚未与这次接入完全对应。原操作已保留；未看到目标配置不代表原提交没有发生，请继续核对。',
      );
    if (!(await stored.complete(expected))) return;
    if (!active()) return;
    dialog.close();
    notify('已核对工程的当前接入配置。', 'success');
    finishConnection(source.id);
  };
  const submit = button(
    pending ? '核对上次接入' : '接入工程',
    async () => {
      if (busy) return;
      busy = true;
      update();
      let retained: any;
      let submitted = false;
      try {
        if (pending) {
          stored.assertPending(pending);
          await confirmed(pending, await api('/api/workspace'));
          return;
        }
        if (!name.value.trim() || !path.value.trim())
          throw new Error('请填写工程名称和本机代码位置。');
        const ranges = [
          ...new Set(
            inputs.value
              .split('\n')
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ];
        if (!ranges.length) throw new Error('请选择或填写至少一项使用范围。');
        const source = {
          id: creating ? 'main' : 'source-' + requestId().slice(0, 8),
          name: name.value.trim(),
          path: path.value.trim(),
          inputs: ranges,
          exclude: [
            'node_modules',
            '.git',
            'dist',
            'build',
            'coverage',
            '.clinx',
            'clinx/tasks',
            'clinx.config.json',
          ],
        };
        let endpoint: string, submission: any;
        if (creating) {
          const slug = name.value
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 64);
          const setup = {
            name: /^[a-z0-9]/.test(slug) ? slug : 'workspace-' + requestId().slice(0, 8),
            displayName: name.value.trim(),
            sources: [source],
          };
          const preview = await api('/api/workspace/preview', {
            method: 'POST',
            body: JSON.stringify(setup),
          });
          endpoint = '/api/workspace';
          submission = { setup, expectedDigest: preview.digest };
        } else {
          catalog = await api('/api/source-locations');
          if (catalog.allowSourceRegistration !== true)
            throw new Error('当前入口无法添加工程。输入已保留，请核对工程连接权限。');
          const input = {
            expectedConfigDigest: catalog.configDigest,
            source,
            reason: '在产品界面接入工程：' + source.name,
          };
          const preview = await api('/api/source-registrations/preview', {
            method: 'POST',
            body: JSON.stringify(input),
          });
          endpoint = '/api/source-registrations';
          submission = { ...input, expectedPreviewDigest: preview.digest };
        }
        if (!active()) return;
        retained = { source, endpoint, submission };
        await stored.reserve({ ...snapshot(), pending: retained });
        pending = retained;
        update();
        stored.assertPending(retained);
        submitted = true;
        await api(endpoint, { method: 'POST', body: JSON.stringify(submission) });
        if (!active()) return;
        await confirmed(retained, await api('/api/workspace'));
      } catch (error: any) {
        const refusal = error.data?.registration;
        const canPreviewAgain =
          pending?.endpoint === '/api/source-registrations' &&
          refusal?.state === 'not-recorded' &&
          sameSettingsValue(refusal.input, pending.submission);
        if (pending && ((retained && !submitted) || canPreviewAgain)) {
          try {
            await stored.replacePending(pending, undefined, true);
            pending = undefined;
            previewAgain = Boolean(canPreviewAgain);
          } catch (retentionError) {
            if (active()) status.textContent = errorMessage(retentionError);
          }
        }
        if (!active()) return;
        const issues = error.data?.issues
          ?.map((item: any) => (item.path?.join('.') || '输入') + '：' + item.message)
          .join('\n');
        const explanation =
          issues || (typeof error.data?.error === 'string' ? error.data.error : '');
        const message =
          !pending && errorMessage(error) === settingsStorageUnavailable
            ? '本机暂时无法保存接入状态，本次尚未提交。输入仍保留，请恢复浏览器存储后再试。'
            : errorMessage(error);
        status.replaceChildren(
          el('span', {}, message),
          ...(explanation
            ? [
                el(
                  'details',
                  {},
                  el('summary', {}, '查看具体原因'),
                  el('pre', { className: 'prose' }, explanation.slice(0, 3000)),
                ),
              ]
            : []),
        );
        if (canPreviewAgain && !pending)
          status.append(el('p', {}, '工程尚未接入，输入已保留。核对后可重新预览并接入。'));
        else if (pending)
          status.append(el('p', {}, '原操作已保留。请核对上次接入，不会重复提交。'));
        revealSettingsStatus(dialog, ctx, status);
      } finally {
        busy = false;
        update();
      }
    },
    'button primary',
  );
  if (pending) status.textContent = '原接入结果等待核对；输入已保留，不会重复提交。';
  dialog.footer.append(button('取消', dialog.close), submit);
  update();
  if (freshSuggestion) inspect.click();
}

async function relocateSource(ctx: ViewContext, source: any, catalog: any): Promise<void> {
  const key = 'source-location:' + source.id;
  const dialog = openDialog('更换工程位置');
  ctx.signal.addEventListener('abort', dialog.close, { once: true });
  const active = () => !ctx.signal.aborted && dialog.dialog.open;
  const stored = settingsDraft(key, active);
  let pending = stored.value.pending;
  let busy = false;
  const path = el('input', {
    className: 'input',
    value: stored.value.path || source.path,
    required: true,
  });
  const reason = el('input', {
    className: 'input',
    value: stored.value.reason || '',
    placeholder: '例如：代码移动到新的磁盘目录',
    required: true,
  });
  const status = el('div', { className: 'form-status', role: 'status' });
  const snapshot = () => ({ path: path.value, reason: reason.value });
  for (const input of [path, reason])
    input.addEventListener('input', () => {
      if (!busy && !pending)
        stored.keep(snapshot(), (error) => {
          if (active()) status.textContent = errorMessage(error);
        });
    });
  dialog.body.append(
    el('p', {}, source.name || source.id),
    field('新的本机位置', path),
    field('原因', reason),
    status,
  );
  const update = () => {
    path.disabled = reason.disabled = busy || Boolean(pending);
    submit.disabled = busy;
    submit.textContent = pending ? '核对当前位置' : '保存位置';
  };
  const inspectSaved = async (expected: any) => {
    const current = await api('/api/source-locations');
    const observed = current.sources?.find((item: any) => item.id === source.id);
    if (!sameSettingsValue(sourceIdentity(observed), sourceIdentity(expected.source)))
      throw new Error(
        '当前配置尚未与这次位置变更完全对应。原操作已保留；暂时没看到新位置不代表原提交没有发生，不会重复保存。',
      );
    if (!(await stored.complete(expected))) return;
    if (!active()) return;
    dialog.close();
    notify('已核对工程的当前位置和使用范围。', 'success');
    ctx.refresh();
  };
  const submit = button(
    pending ? '核对当前位置' : '保存位置',
    async () => {
      if (busy) return;
      busy = true;
      update();
      let retained: any;
      let submitted = false;
      try {
        if (pending) {
          stored.assertPending(pending);
          await inspectSaved(pending);
          return;
        }
        if (!path.value.trim() || !reason.value.trim()) throw new Error('请填写新位置和原因。');
        catalog = await api('/api/source-locations');
        if (catalog.allowSourceRelocation !== true)
          throw new Error('当前入口无法更换工程位置，请核对权限。');
        const current = catalog.sources.find((item: any) => item.id === source.id);
        if (!sameSettingsValue(sourceIdentity(current), sourceIdentity(source)))
          throw new Error('工程配置已变化，请关闭窗口核对最新工程；你的输入已保留。');
        const input = {
          expectedConfigDigest: catalog.configDigest,
          source: source.id,
          path: path.value.trim(),
          reason: reason.value.trim(),
        };
        const preview = await api('/api/source-locations/preview', {
          method: 'POST',
          body: JSON.stringify(input),
        });
        if (!active()) return;
        retained = {
          source: preview.source,
          submission: { ...input, expectedPreviewDigest: preview.digest },
        };
        await stored.reserve({ ...snapshot(), pending: retained });
        pending = retained;
        update();
        stored.assertPending(retained);
        submitted = true;
        await api('/api/source-locations', {
          method: 'PATCH',
          body: JSON.stringify(retained.submission),
        });
        if (active()) await inspectSaved(retained);
      } catch (error: any) {
        const refusal = error.data?.relocation;
        const notRecorded =
          pending &&
          refusal?.state === 'not-recorded' &&
          sameSettingsValue(refusal.input, pending.submission);
        if (pending && ((retained && !submitted) || notRecorded)) {
          try {
            await stored.replacePending(pending, undefined, true);
            pending = undefined;
          } catch (retentionError) {
            if (active()) status.textContent = errorMessage(retentionError);
          }
        }
        if (!active()) return;
        status.textContent =
          errorMessage(error) +
          (pending
            ? ' 原操作等待核对，输入已锁定。'
            : notRecorded
              ? ' 本次尚未保存，输入已保留，可重新核对并保存位置。'
              : '');
        revealSettingsStatus(dialog, ctx, status);
      } finally {
        busy = false;
        update();
      }
    },
    'button primary',
  );
  if (pending) status.textContent = '这次位置变更等待核对。读取当前位置不会重新保存。';
  dialog.footer.append(button('取消', dialog.close), submit);
  update();
}

async function renderTeams(ctx: ViewContext): Promise<void> {
  const data = await api('/api/product/teams', { signal: ctx.signal });
  if (ctx.signal.aborted) return;
  const actions = data.capabilities?.canManage
    ? [
        button('创建团队', () => teamDialog(ctx, 'create'), 'button primary'),
        button('加入已有团队', () => teamDialog(ctx, 'join')),
      ]
    : [];
  ctx.content.append(
    el(
      'div',
      { className: 'section-heading' },
      el(
        'div',
        {},
        el('h2', {}, '团队空间'),
        el(
          'p',
          { className: 'muted' },
          '需求、公共知识和正式成果在团队共享，开发执行交给本地 Codex。',
        ),
      ),
      el('div', { className: 'actions' }, actions),
    ),
  );
  if (data.capabilities?.canManage) {
    for (const { key, value } of readDrafts<any>('team-onboarding:')) {
      if (!value.pending) continue;
      const kind =
        key === 'team-onboarding:create'
          ? 'create'
          : key === 'team-onboarding:join'
            ? 'join'
            : 'credentials';
      const connection =
        kind === 'credentials'
          ? data.connections.find((item: any) => item.id === value.pending.connectionId)
          : undefined;
      if (kind === 'credentials' && !connection) continue;
      ctx.content.append(
        el(
          'div',
          { className: 'notice warning stack' },
          el(
            'p',
            {},
            kind === 'create'
              ? '有一次团队创建等待核对。'
              : kind === 'join'
                ? '有一次团队加入等待核对。'
                : '有一次成员凭据更新等待核对。',
          ),
          button('核对上次操作', () => teamDialog(ctx, kind, connection), 'button secondary'),
        ),
      );
    }
  }
  if (!data.connections.length) {
    ctx.content.append(
      emptyState(
        '与你的团队一起工作',
        '创建团队空间，或使用管理员提供的地址和成员凭据加入已有团队。',
      ),
    );
    return;
  }
  const grid = el('div', { className: 'grid' });
  for (const connection of data.connections) {
    const status = el('p', { className: 'form-status', role: 'status' });
    const enter = button(
      '进入团队',
      async () => {
        if (enter.disabled) return;
        enter.disabled = true;
        status.textContent = '';
        try {
          const result = await api(
            '/api/product/teams/' + encodeURIComponent(connection.id) + '/open',
            { method: 'POST', body: '{}' },
          );
          if (!ctx.signal.aborted && enter.isConnected) location.assign(result.open.href);
        } catch (error) {
          if (!ctx.signal.aborted)
            status.textContent =
              errorMessage(error) +
              ' 如果管理员已轮换你的凭据，可在这里更新成员凭据，保留原团队和需求关联。';
        } finally {
          enter.disabled = false;
        }
      },
      'button primary',
    );
    grid.append(
      el(
        'article',
        { className: 'card stack' },
        el(
          'div',
          { className: 'section-heading' },
          el('h3', {}, connection.workspace?.name || connection.name),
          badge(
            connection.managed ? '本机托管' : '已连接团队',
            connection.running ? 'green' : 'neutral',
          ),
        ),
        el(
          'p',
          { className: 'muted' },
          connection.member?.name ? '连接成员：' + connection.member.name : connection.origin,
        ),
        connection.managed
          ? el(
              'small',
              { className: 'muted' },
              '当前由这台设备提供服务。让其他设备加入时，需要部署可访问的团队服务地址。',
            )
          : null,
        enter,
        link(
          '查看团队需求',
          '/app/team/work?connectionId=' + encodeURIComponent(connection.id),
          'button secondary',
        ),
        data.capabilities?.canManage
          ? button(
              '更新成员凭据',
              () => teamDialog(ctx, 'credentials', connection),
              'button secondary',
            )
          : null,
        status,
      ),
    );
  }
  ctx.content.append(grid);
}

async function teamDialog(
  ctx: ViewContext,
  kind: 'create' | 'join' | 'credentials',
  connection?: any,
): Promise<void> {
  const key = 'team-onboarding:' + (kind === 'credentials' ? 'credentials:' + connection.id : kind);
  const dialog = openDialog(
    kind === 'create' ? '创建团队空间' : kind === 'join' ? '加入已有团队' : '更新成员凭据',
  );
  ctx.signal.addEventListener('abort', dialog.close, { once: true });
  const active = () => !ctx.signal.aborted && dialog.dialog.open;
  const stored = settingsDraft(key, active);
  let pending = stored.value.pending;
  let busy = false;
  let observed: 'previewed' | 'not_committed' | undefined;
  const operation = kind === 'create' ? 'create' : kind === 'join' ? 'connect' : 'credentials';
  const name = el('input', {
    className: 'input',
    placeholder: '团队名称',
    value: stored.value.name || '',
    maxlength: '256',
    required: true,
  });
  const memberName = el('input', {
    className: 'input',
    placeholder: '你的姓名',
    value: stored.value.memberName || '',
    maxlength: '256',
    required: true,
  });
  const origin = el('input', {
    className: 'input',
    placeholder: 'https://team.example.com',
    value: stored.value.origin || '',
    type: 'url',
    required: true,
  });
  const credential = el('input', {
    className: 'input',
    placeholder: '管理员提供的成员凭据',
    type: 'password',
    autocomplete: 'off',
    required: true,
  });
  const status = el('div', { className: 'form-status', role: 'status' });
  const identity = el('section', {
    className: 'notice stack',
    hidden: true,
    'aria-label': '核对团队身份',
  });
  const snapshot = () => ({ name: name.value, memberName: memberName.value, origin: origin.value });
  for (const input of [name, memberName, origin])
    input.addEventListener('input', () => {
      if (!busy && !pending)
        stored.keep(snapshot(), (error) => {
          if (active()) status.textContent = errorMessage(error);
        });
    });
  if (kind !== 'credentials') dialog.body.append(field('团队名称', name));
  if (kind === 'create')
    dialog.body.append(
      field('你的姓名', memberName),
      el(
        'p',
        { className: 'muted' },
        '你将成为团队管理员。空间和成果持久保存在本机，随后可以部署团队服务供其他成员访问。',
      ),
    );
  else {
    if (kind === 'join') dialog.body.append(field('团队地址', origin));
    else
      dialog.body.append(
        el('p', {}, connection.workspace?.name || connection.name),
        el(
          'p',
          { className: 'muted' },
          '仅更新原团队中同一成员的凭据。原需求、工程与资料关联都会保留。',
        ),
      );
    dialog.body.append(
      field(
        kind === 'credentials' ? '新的成员凭据' : '成员凭据',
        credential,
        '凭据只提交到本机受保护的配置，不保存到浏览器草稿；关闭后需要重新填写。',
      ),
    );
  }
  dialog.body.append(identity, status);
  const sameResult = (result: any) => {
    const actual = result?.connection || result?.created?.connection;
    if (
      !pending ||
      !actual ||
      actual.id !== (kind === 'credentials' ? pending.connectionId : pending.requestId)
    )
      return false;
    if (kind === 'credentials')
      return (
        actual.digest === pending.expectedConnectionDigest &&
        actual.workspace?.id === pending.teamId &&
        actual.member?.id === pending.memberId
      );
    if (kind === 'create')
      return actual.workspace?.name === pending.name && actual.member?.name === pending.memberName;
    return (
      actual.name === pending.name &&
      actual.origin === pending.origin &&
      (!pending.reviewed ||
        (actual.workspace?.id === pending.reviewed.teamId &&
          actual.member?.id === pending.reviewed.memberId))
    );
  };
  const finish = async (result: any) => {
    const expected = pending;
    if (!sameResult(result))
      throw new Error('保存结果与原团队、成员或操作尚未对应，请继续核对原操作。');
    if (!(await stored.complete(expected))) return;
    if (!active()) return;
    credential.value = '';
    dialog.close();
    if (kind === 'create' && result.open?.href) location.assign(result.open.href);
    else {
      notify(
        kind === 'credentials' ? '成员凭据已更新，原团队关联保持不变。' : '团队已连接。',
        'success',
      );
      ctx.refresh();
    }
  };
  const clearCancelled = async (result: any) => {
    if (
      !pending ||
      result.requestId !== pending.requestId ||
      result.operation !== operation ||
      (kind === 'credentials' && result.connectionId !== pending.connectionId)
    )
      throw new Error('停止结果与原操作不对应，请继续核对。');
    await stored.replacePending(pending, undefined);
    pending = undefined;
    observed = undefined;
    credential.value = '';
    identity.hidden = true;
    status.textContent = '原操作已停止，不会再保存。现在可以纠正信息后重新提交。';
  };
  const showPreview = async (result: any) => {
    const actual = result.connection;
    if (
      !pending ||
      result.requestId !== pending.requestId ||
      (result.operation && result.operation !== operation) ||
      !/^[a-f0-9]{64}$/.test(result.expectedPreviewDigest || '') ||
      !actual ||
      actual.id !== (kind === 'credentials' ? pending.connectionId : pending.requestId) ||
      actual.member?.status !== 'active' ||
      (kind === 'credentials' &&
        (actual.workspace?.id !== pending.teamId ||
          actual.member?.id !== pending.memberId ||
          actual.digest !== pending.expectedConnectionDigest)) ||
      (kind === 'join' && (actual.origin !== pending.origin || actual.name !== pending.name))
    )
      throw new Error('核对结果与原团队或成员不对应，请保留原操作。');
    const reviewed = {
      teamId: actual.workspace.id,
      teamName: actual.workspace.name,
      memberId: actual.member.id,
      memberName: actual.member.name,
      role: actual.member.role,
    };
    const next = { ...pending, expectedPreviewDigest: result.expectedPreviewDigest, reviewed };
    if (!sameSettingsValue(next, pending)) {
      await stored.replacePending(pending, next);
      pending = next;
    }
    observed = 'previewed';
    identity.hidden = false;
    const roles: Record<string, string> = {
      maintainer: '管理员',
      contributor: '执行成员',
      reviewer: '审阅者',
      viewer: '只读成员',
    };
    identity.replaceChildren(
      el('h3', {}, '确认团队与成员'),
      el('p', {}, reviewed.teamName + ' · ' + reviewed.memberName),
      el('p', { className: 'muted' }, '成员权限：' + (roles[reviewed.role] || reviewed.role)),
      el(
        'p',
        { className: 'muted' },
        kind === 'credentials'
          ? '确认后仅替换这个连接的成员凭据。'
          : '确认后保存在本机。团队权限仍以服务当前成员设置为准。',
      ),
    );
    status.textContent = '已读取原操作的团队身份，请确认后继续。';
  };
  const inspect = async () => {
    if (!pending) return;
    stored.assertPending(pending);
    let result: any;
    try {
      result = await api('/api/product/teams/requests/' + pending.requestId);
    } catch (error: any) {
      if (error.status === 404 && error.data?.error?.code === 'not_found') {
        observed = kind === 'create' ? 'not_committed' : undefined;
        status.textContent =
          kind === 'create'
            ? '本次读取尚未找到已保存团队。可以明确继续原创建，仍使用同一个编号和原输入。'
            : '本次读取尚未找到保存结果。可继续核对，或先停止原请求，再纠正信息。';
        return;
      }
      throw error;
    }
    if (!active()) return;
    if (
      result.requestId !== pending.requestId ||
      (result.operation && result.operation !== operation)
    )
      throw new Error('核对结果与原操作不对应。');
    if (result.state === 'committed') await finish(result.result);
    else if (result.state === 'previewed') await showPreview(result);
    else if (result.state === 'cancelled') await clearCancelled(result);
    else if (result.state === 'not_committed') {
      observed = kind === 'create' ? 'not_committed' : undefined;
      status.textContent =
        kind === 'create'
          ? '原团队创建尚未完成。可以继续原创建，仍使用原编号与姓名，不会另建第二个团队。'
          : '原连接尚未完成。可继续核对，或先停止原请求，再纠正地址和凭据。';
    } else throw new Error('原操作尚未确认，请保留输入继续核对。');
  };
  const sendConfirmation = async () => {
    if (!pending?.expectedPreviewDigest) return;
    stored.assertPending(pending);
    const body = {
      requestId: pending.requestId,
      expectedPreviewDigest: pending.expectedPreviewDigest,
    };
    const endpoint =
      kind === 'credentials'
        ? '/api/product/teams/' + pending.connectionId + '/credentials'
        : '/api/product/teams/connections';
    observed = undefined;
    identity.hidden = true;
    const result = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
    if (active()) await finish(result);
  };
  const update = () => {
    for (const control of [name, memberName, origin, credential])
      control.disabled = busy || Boolean(pending);
    submit.disabled = busy;
    submit.textContent = pending
      ? '核对上次操作'
      : kind === 'create'
        ? '创建并进入'
        : kind === 'join'
          ? '核对团队并加入'
          : '核对新凭据';
    confirm.hidden = !pending || observed !== 'previewed';
    confirm.disabled = busy;
    resume.hidden = kind !== 'create' || observed !== 'not_committed' || !pending;
    resume.disabled = busy;
    reset.hidden = kind === 'create' || !pending;
    reset.disabled = busy;
  };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    update();
    try {
      await action();
    } catch (error) {
      observed = undefined;
      if (active()) {
        status.textContent =
          errorMessage(error) +
          (pending ? ' 原操作已保留。请先核对；需要纠正凭据时，先停止原请求。' : '');
        revealSettingsStatus(dialog, ctx, status);
      }
    } finally {
      busy = false;
      update();
    }
  };
  const submit = button(
    pending ? '核对上次操作' : '继续',
    () =>
      run(async () => {
        if (pending) {
          observed = undefined;
          await inspect();
          return;
        }
        const cleanLabel = (value: string, title: string) => {
          const clean = value.trim();
          if (!clean || clean.length > 256 || /[\u0000-\u001f\u007f]/.test(clean))
            throw new Error('请填写有效的' + title + '，不超过 256 个字符。');
          return clean;
        };
        const operationId = requestId();
        let original: any;
        let body: any;
        let endpoint: string;
        if (kind === 'create') {
          original = {
            requestId: operationId,
            operation,
            name: cleanLabel(name.value, '团队名称'),
            memberName: cleanLabel(memberName.value, '姓名'),
          };
          body = {
            requestId: original.requestId,
            name: original.name,
            memberName: original.memberName,
          };
          endpoint = '/api/product/teams';
        } else {
          const secret = credential.value.trim();
          if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('请填写管理员提供的完整成员凭据。');
          if (kind === 'credentials') {
            if (
              !/^[a-f0-9]{64}$/.test(connection.digest || '') ||
              !connection.workspace?.id ||
              !connection.member?.id
            )
              throw new Error('当前连接身份尚不完整，请关闭后刷新团队列表。');
            original = {
              requestId: operationId,
              operation,
              connectionId: connection.id,
              expectedConnectionDigest: connection.digest,
              teamId: connection.workspace.id,
              memberId: connection.member.id,
            };
            body = {
              requestId: operationId,
              expectedConnectionDigest: connection.digest,
              credential: secret,
            };
            endpoint = '/api/product/teams/' + connection.id + '/credentials/preview';
          } else {
            const url = new URL(origin.value.trim());
            const allowLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
            if (
              url.username ||
              url.password ||
              url.search ||
              url.hash ||
              url.pathname !== '/' ||
              !(url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:'))
            )
              throw new Error(
                '请填写团队服务的完整 HTTPS 地址，不含页面路径；同机服务可以使用本机 HTTP 地址。',
              );
            original = {
              requestId: operationId,
              operation,
              name: cleanLabel(name.value, '团队名称'),
              origin: url.origin,
              allowLoopback,
            };
            body = {
              requestId: operationId,
              name: original.name,
              origin: original.origin,
              allowLoopback,
              credential: secret,
            };
            endpoint = '/api/product/teams/connections/preview';
          }
        }
        await stored.reserve({ ...snapshot(), pending: original });
        pending = original;
        update();
        stored.assertPending(original);
        const request = api(endpoint, { method: 'POST', body: JSON.stringify(body) });
        credential.value = '';
        const result = await request;
        if (!active()) return;
        if (kind === 'create') await finish(result);
        else await showPreview(result);
      }),
    'button primary',
  );
  const confirm = button(
    kind === 'credentials' ? '确认更新凭据' : '确认加入团队',
    () => run(sendConfirmation),
    'button primary',
  );
  const resume = button(
    '继续原团队创建',
    () =>
      run(async () => {
        if (!pending || kind !== 'create' || observed !== 'not_committed') return;
        stored.assertPending(pending);
        observed = undefined;
        const result = await api('/api/product/teams', {
          method: 'POST',
          body: JSON.stringify({
            requestId: pending.requestId,
            name: pending.name,
            memberName: pending.memberName,
          }),
        });
        if (active()) await finish(result);
      }),
    'button primary',
  );
  const reset = button(
    kind === 'credentials' ? '重新填写凭据' : '重新填写连接信息',
    () =>
      run(async () => {
        if (!pending || kind === 'create') return;
        stored.assertPending(pending);
        const result = await api('/api/product/teams/requests/' + pending.requestId + '/cancel', {
          method: 'POST',
          body: JSON.stringify({
            operation,
            ...(kind === 'credentials' ? { connectionId: pending.connectionId } : {}),
          }),
        });
        if (!active()) return;
        if (result.requestId !== pending.requestId) throw new Error('停止结果与原操作不对应。');
        if (result.state === 'committed') await finish(result.result);
        else if (result.state === 'cancelled') await clearCancelled(result);
        else throw new Error('原操作尚未停止，请继续核对；当前不会另发请求。');
      }),
    'button secondary',
  );
  if (pending) status.textContent = '原操作已保留，先核对保存结果；不会自动重新创建或加入。';
  dialog.footer.append(button('关闭', dialog.close), reset, submit, resume, confirm);
  update();
}
