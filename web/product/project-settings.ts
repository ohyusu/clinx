import {
  api,
  badge,
  button,
  coordinateDraft,
  el,
  field,
  formatDate,
  link,
  notify,
  openDialog,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';
import { type ProjectContext, type ProjectRepository } from './project-context.js';

export interface SettingsProject extends ProjectContext {
  owner: string;
  description: string;
  sourceIds: string[];
  workIds: string[];
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}
export interface SettingsSource {
  id: string;
  name?: string;
  path?: string;
}
interface Catalog {
  actor: { id: string; name: string; role: string };
  capabilities: { canManage: boolean };
}
type Section = 'overview' | 'repositories' | 'delivery';
type Mutate = (
  ctx: ViewContext,
  catalog: Catalog,
  path: string,
  method: string,
  payload: Record<string, unknown>,
  draftKey?: string,
  draftSnapshot?: string,
) => Promise<any>;
const errorText = (error: unknown) => (error instanceof Error ? error.message : '暂时无法保存。');
const area = (value: string, rows: number, maxLength: number) =>
  el('textarea', { className: 'input', value, rows, maxLength });
const input = (value: string, placeholder: string, maxLength = 160) =>
  el('input', { className: 'input', value, placeholder, maxLength });

export async function openProjectEditor(
  ctx: ViewContext,
  catalog: Catalog,
  sources: SettingsSource[],
  item: SettingsProject | undefined,
  mutate: Mutate,
  section: Section = 'overview',
  recovery?: () => HTMLElement | undefined,
): Promise<void> {
  const key = 'project-editor:' + catalog.actor.id + ':' + (item?.id || 'new');
  const draft = readDraft<any>(key);
  const values = draft ??
    item ?? {
      name: '',
      description: '',
      owner: catalog.actor.name,
      ownerMemberId: null,
      sourceIds: [],
      repositories: [],
      workingAgreement: '',
      acceptanceCriteria: [],
    };
  const modal = openDialog(item ? '编辑项目' : '新建项目');
  modal.dialog.classList.add('project-editor-dialog');
  ctx.signal.addEventListener('abort', modal.close, { once: true });
  const form = el('form', { className: 'stack', noValidate: true });
  form.addEventListener('submit', (event) => event.preventDefault());
  const status = el('p', { className: 'form-status', role: 'status' });
  const name = input(values.name, '例如：客户服务平台');
  name.required = true;
  const description = area(values.description || '', 4, 8192);
  description.placeholder = '服务哪些用户、解决什么问题，包含哪些业务范围。';
  const owner = input(values.owner || '', '项目负责人');
  const member = el(
    'select',
    { className: 'input' },
    el('option', { value: '' }, '暂不指定负责人'),
  );
  let membersReady = ctx.mode === 'local';
  let memberUnavailable = false;
  const memberNote = el(
    'p',
    { className: 'muted' },
    ctx.mode === 'team' ? '正在读取团队成员…' : '负责人用于明确责任。',
  );
  let acceptedRevision = draft?.revision ?? item?.revision;
  let observedDraft = JSON.stringify(draft ?? null);
  let inputWrites: Promise<void> = Promise.resolve();
  let inputError: unknown = null;
  let selectedSection: Section = section;
  let saving = false;
  let conflict = Boolean(item && acceptedRevision !== item.revision);
  const agreement = area(values.workingAgreement || '', 7, 16384);
  agreement.placeholder =
    '例如：保持现有接口兼容；涉及界面变更时提供操作说明；列出需要团队确认的事项。';
  const criteria = area((values.acceptanceCriteria || []).join('\n'), 5, 32768);
  criteria.placeholder = '每行一条，例如：\n核心场景有验证结果\n交付说明包含使用方式与已知限制';
  const selectedSources = new Set<string>(values.sourceIds || []);
  const connectedSource = ctx.mode === 'local' ? ctx.query.get('connectSource') : null;
  if (connectedSource && sources.some((source) => source.id === connectedSource))
    selectedSources.add(connectedSource);
  const availableSources = [
    ...sources,
    ...[...selectedSources]
      .filter((id) => !sources.some((source) => source.id === id))
      .map((id) => ({ id, name: id + '（连接不可用）', path: '' })),
  ];
  const sourceBoxes = availableSources.map((source) => ({
    source,
    control: el('input', { type: 'checkbox', checked: selectedSources.has(source.id) }),
  }));
  let repositories: ProjectRepository[] = (values.repositories || []).map(
    (repository: ProjectRepository) => ({ ...repository }),
  );
  const repositoryList = el('div', { className: 'stack' });
  const overview = el(
    'section',
    { className: 'setup-editor-section', 'data-section': 'overview' },
    el('h3', {}, '项目基本信息'),
    field('项目名称', name),
    field('项目用途', description, '这段背景可在创建需求时带入，成员不必每次重新说明。'),
    field(
      '负责人',
      ctx.mode === 'team' ? member : owner,
      ctx.mode === 'team'
        ? '从有效团队成员中选择。负责关系不改变成员权限。'
        : '明确谁负责这个项目的维护与协调。',
    ),
    memberNote,
  );
  const repositoriesPanel = el(
    'section',
    { className: 'setup-editor-section', 'data-section': 'repositories' },
    el('h3', {}, '代码仓库'),
    el(
      'p',
      { className: 'muted' },
      '登记代码在哪里、每个仓库负责什么。成员在自己的设备连接代码目录。',
    ),
    repositoryList,
  );
  if (ctx.mode === 'local') {
    repositoriesPanel.append(
      el('h3', {}, '本机工程'),
      el('p', { className: 'muted' }, '新建该项目的需求时，会默认选择这些已接入工程。'),
      sourceBoxes.length
        ? el(
            'div',
            { className: 'source-choice-list' },
            sourceBoxes.map(({ source, control }) =>
              el(
                'label',
                { className: 'source-choice' },
                control,
                el(
                  'span',
                  {},
                  el('strong', {}, source.name || source.id),
                  source.path ? el('small', { className: 'muted' }, source.path) : null,
                ),
              ),
            ),
          )
        : el(
            'div',
            { className: 'notice' },
            '还没有本机工程。保存项目后，可从项目设置接入代码目录。',
          ),
    );
  }
  const delivery = el(
    'section',
    { className: 'setup-editor-section', 'data-section': 'delivery' },
    el('h3', {}, '工作约定与交付要求'),
    field(
      '工作约定',
      agreement,
      '说明设计、实现和交付时应遵循的项目要求。创建需求时会展示并由发起人选择是否带入。',
    ),
    field(
      '默认验收要求',
      criteria,
      '每行一条，最多 32 条。团队需求可将其加入验收清单；具体需求仍可补充和调整。',
    ),
  );
  const panels: Record<Section, HTMLElement> = {
    overview,
    repositories: repositoriesPanel,
    delivery,
  };
  const navigation = el('nav', { className: 'setup-editor-tabs', 'aria-label': '项目配置分类' });
  const tabs = new Map<Section, HTMLButtonElement>();
  const show = (next: Section) => {
    selectedSection = next;
    for (const [id, panel] of Object.entries(panels)) panel.hidden = id !== next;
    for (const [id, tab] of tabs) {
      tab.classList.toggle('active', id === next);
      tab.setAttribute('aria-pressed', String(id === next));
    }
  };
  for (const [id, label] of [
    ['overview', '基本信息'],
    ['repositories', '代码与本机工程'],
    ['delivery', '工作约定'],
  ] as [Section, string][]) {
    const tab = button(label, () => show(id), 'tab');
    tabs.set(id, tab);
    navigation.append(tab);
  }
  const currentValues = () => ({
    revision: acceptedRevision,
    name: name.value,
    description: description.value,
    // Team ownership comes from the selected member, including an explicit empty choice.
    owner: ctx.mode === 'team' ? '' : owner.value,
    ownerMemberId:
      ctx.mode === 'team'
        ? membersReady
          ? member.value || null
          : values.ownerMemberId || null
        : null,
    sourceIds: sourceBoxes.length
      ? sourceBoxes.filter((entry) => entry.control.checked).map((entry) => entry.source.id)
      : [...selectedSources],
    repositories: repositories.map((repository) => ({ ...repository })),
    workingAgreement: agreement.value,
    acceptanceCriteria: criteria.value
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean),
  });
  const keep = () => {
    const next = currentValues();
    inputWrites = inputWrites
      .then(() =>
        coordinateDraft(
          'catalog-pending:' + catalog.actor.id,
          () => {
            if (JSON.stringify(readDraft(key) ?? null) !== observedDraft)
              throw new Error('另一页面更新了项目草稿，请保留当前输入并重新核对。');
            saveDraft(key, next);
            if (JSON.stringify(readDraft(key)) !== JSON.stringify(next))
              throw new Error('浏览器无法保留项目草稿，请恢复本机存储后重试。');
            observedDraft = JSON.stringify(next);
          },
          '浏览器无法保留项目草稿，请恢复本机存储后重试。',
        ),
      )
      .then(() => {
        inputError = null;
      })
      .catch((error: unknown) => {
        inputError = error;
        status.textContent = errorText(error) + ' 输入仍保留在当前页面。';
      });
    return inputWrites;
  };
  const drawRepositories = () => {
    repositoryList.replaceChildren();
    if (!repositories.length)
      repositoryList.append(el('p', { className: 'notice' }, '尚未登记仓库。非代码项目可以留空。'));
    repositories.forEach((repository, index) => {
      const repoName = input(repository.name, '例如：服务端');
      repoName.required = true;
      const repoUrl = input(repository.url, 'https://example.com/team/service.git', 4096);
      repoUrl.required = true;
      const branch = input(repository.defaultBranch || '', '例如：main', 256);
      const purpose = area(repository.description || '', 2, 4096);
      repoName.setAttribute('aria-label', '仓库 ' + (index + 1) + ' 名称');
      repoUrl.setAttribute('aria-label', '仓库 ' + (index + 1) + ' 地址');
      branch.setAttribute('aria-label', '仓库 ' + (index + 1) + ' 默认分支');
      purpose.setAttribute('aria-label', '仓库 ' + (index + 1) + ' 用途');
      for (const [control, property] of [
        [repoName, 'name'],
        [repoUrl, 'url'],
        [branch, 'defaultBranch'],
        [purpose, 'description'],
      ] as [HTMLInputElement | HTMLTextAreaElement, keyof ProjectRepository][])
        control.addEventListener('input', () => {
          repository[property] = control.value;
          keep();
        });
      const remove = button(
        '移除仓库',
        () => {
          repositories = repositories.filter((value) => value.id !== repository.id);
          keep();
          drawRepositories();
        },
        'button quiet',
      );
      remove.setAttribute('aria-label', '移除仓库 ' + (index + 1));
      repositoryList.append(
        el(
          'div',
          { className: 'repository-editor' },
          el('div', { className: 'section-heading' }, el('h4', {}, '仓库 ' + (index + 1)), remove),
          el(
            'div',
            { className: 'setup-field-pair' },
            field('仓库名称', repoName),
            field('默认分支', branch),
          ),
          field(
            '仓库地址',
            repoUrl,
            '支持 HTTPS 或 git@host:path；请勿填写密码、访问令牌或本机路径。',
          ),
          field('仓库用途', purpose),
        ),
      );
    });
    const add = button(
      '添加代码仓库',
      () => {
        repositories.push({
          id: requestId(),
          name: '',
          url: '',
          defaultBranch: '',
          description: '',
        });
        keep();
        drawRepositories();
        repositoryList
          .querySelector<HTMLInputElement>('.repository-editor:last-of-type input')
          ?.focus();
      },
      'button secondary',
    );
    add.disabled = repositories.length >= 16;
    repositoryList.append(add);
  };
  drawRepositories();
  const recoveryHost = el('div', { className: 'stack', hidden: true });
  const revealSaveStatus = () => {
    requestAnimationFrame(() => {
      if (saving || ctx.signal.aborted || !modal.dialog.open || !modal.dialog.isConnected) return;
      const activeDialog = document.activeElement?.closest('dialog');
      if (activeDialog && activeDialog !== modal.dialog) return;
      const notice = recoveryHost.hidden ? status : recoveryHost;
      const action = recoveryHost.hidden
        ? null
        : recoveryHost.querySelector<HTMLButtonElement>('button:not(:disabled)');
      notice.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const focus = action || notice;
      if (!action) focus.tabIndex = -1;
      focus.focus({ preventScroll: true });
    });
  };
  form.append(navigation, overview, repositoriesPanel, delivery, status, recoveryHost);
  form.addEventListener('input', keep);
  form.addEventListener('change', keep);
  const save = button(item ? '保存修改' : '创建项目', () => form.requestSubmit(), 'button primary');
  const frozenControls = new Map<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement,
    boolean
  >();
  const updateSave = () => {
    const pending = Boolean(readDraft('catalog-pending:' + catalog.actor.id));
    const frozen = saving || pending;
    for (const panel of Object.values(panels))
      for (const control of panel.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
      >('input, textarea, select, button')) {
        if (frozen) {
          if (!frozenControls.has(control)) frozenControls.set(control, control.disabled);
          control.disabled = true;
        } else if (frozenControls.has(control)) {
          control.disabled = frozenControls.get(control)!;
          frozenControls.delete(control);
        }
      }
    member.disabled = frozen || !membersReady;
    save.disabled = frozen || conflict || !membersReady || memberUnavailable;
    const panel = pending && !saving ? recovery?.() : undefined;
    recoveryHost.replaceChildren(...(panel ? [panel] : []));
    recoveryHost.hidden = !panel;
  };
  if (conflict) {
    status.textContent = '项目已有更新，草稿已保留。请核对当前设置后继续。';
    form.prepend(
      el(
        'div',
        { className: 'notice warning' },
        el('p', {}, '服务器当前项目：' + item!.name + ' · 更新于 ' + formatDate(item!.updatedAt)),
        button('查看当前设置', () => {
          modal.close();
          ctx.navigate('/app/projects/' + item!.id + '/settings');
        }),
        button('已核对，保留草稿继续编辑', () => {
          acceptedRevision = item!.revision;
          conflict = false;
          keep();
          updateSave();
          status.textContent = '请检查草稿后保存。';
        }),
      ),
    );
  }
  modal.body.append(form);
  modal.footer.append(button('稍后继续', modal.close, 'button secondary'), save);
  show(selectedSection);
  updateSave();
  // Establish the initial focus before member loading can yield to user input.
  if (
    !ctx.signal.aborted &&
    modal.dialog.open &&
    modal.dialog.isConnected &&
    !readDraft('catalog-pending:' + catalog.actor.id) &&
    selectedSection === 'overview'
  )
    name.focus();
  if (ctx.mode === 'team') {
    try {
      const result = await api<{ members: { id: string; name: string; status: string }[] }>(
        '/api/team/members',
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted || !modal.dialog.isConnected) return;
      for (const person of result.members.filter((person) => person.status === 'active'))
        member.append(el('option', { value: person.id }, person.name));
      const chosen = values.ownerMemberId || (!item && !draft ? catalog.actor.id : '');
      const activeMember = (id: string) =>
        result.members.some((person) => person.id === id && person.status === 'active');
      for (const id of new Set([item?.ownerMemberId, chosen]))
        if (id && !activeMember(id))
          member.append(
            el(
              'option',
              { value: id },
              (item && id === item.ownerMemberId
                ? item.owner
                : result.members.find((person) => person.id === id)?.name || '原选择') +
                '（当前无访问权限）',
            ),
          );
      member.value = chosen;
      const updateOwner = () => {
        const unavailable = !!member.value && !activeMember(member.value);
        memberUnavailable = unavailable && member.value !== item?.ownerMemberId;
        memberNote.textContent = memberUnavailable
          ? '请选择有效成员，或明确取消指定。'
          : unavailable
            ? '原负责人已无团队访问权限；可以保留原关联，或改派、取消指定。'
            : '负责人负责项目协调；成员能做什么由团队角色决定。';
      };
      updateOwner();
      member.addEventListener('change', () => {
        updateOwner();
        keep();
        updateSave();
      });
      membersReady = true;
    } catch (error) {
      status.textContent = '成员目录暂时无法读取，草稿保留。' + errorText(error);
    }
    updateSave();
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const invalid = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(':invalid');
    if (invalid) {
      show((invalid.closest('[data-section]') as HTMLElement).dataset.section as Section);
      invalid.focus();
      invalid.reportValidity();
      return;
    }
    const value = currentValues();
    if (
      value.acceptanceCriteria.length > 32 ||
      value.acceptanceCriteria.some((entry) => entry.length > 1024)
    ) {
      show('delivery');
      criteria.focus();
      status.textContent = '验收要求最多 32 条，每条不超过 1,024 个字符。';
      return;
    }
    if (new Set(value.acceptanceCriteria).size !== value.acceptanceCriteria.length) {
      show('delivery');
      criteria.focus();
      status.textContent = '请合并重复的验收要求。';
      return;
    }
    saving = true;
    updateSave();
    status.textContent = '正在保存项目…';
    const { revision: _revision, ...fields } = value;
    const project: Record<string, unknown> = fields;
    try {
      await keep();
      if (inputError) throw inputError;
      const result = item
        ? await mutate(
            ctx,
            catalog,
            '/api/product/projects/' + item.id,
            'PATCH',
            { expectedRevision: acceptedRevision, changes: project },
            key,
            observedDraft,
          )
        : await mutate(
            ctx,
            catalog,
            '/api/product/projects',
            'POST',
            { project },
            key,
            observedDraft,
          );
      if (!ctx.signal.aborted) {
        modal.close();
        notify(item ? '项目设置已保存。' : '项目已创建，可以继续接入代码与资料。', 'success');
        ctx.navigate('/app/projects/' + result.project.id + '/settings');
        if (item) ctx.refresh();
      }
    } catch (error) {
      conflict =
        Boolean(item) &&
        (error as any)?.status === 409 &&
        (error as any)?.data?.error?.code === 'conflict';
      if (conflict && item)
        form.append(
          el(
            'div',
            { className: 'notice warning stack' },
            el('p', {}, '项目设置已经变化。本次草稿保留，请先查看最新设置，再重新打开编辑并核对。'),
            button(
              '查看最新项目设置',
              () => {
                modal.close();
                ctx.navigate('/app/projects/' + item.id + '/settings');
                ctx.refresh();
              },
              'button secondary',
            ),
          ),
        );
      status.textContent =
        errorText(error) +
        (inputError
          ? ' 输入仍保留在当前页面，请恢复浏览器存储后重试。'
          : readDraft('catalog-pending:' + catalog.actor.id)
            ? ' 已发送内容已保留，请在下方核对原保存。'
            : ' 草稿已保留，可以检查并修改后重试。');
      status.className = 'form-status error';
      revealSaveStatus();
    } finally {
      saving = false;
      updateSave();
    }
  });
  if (readDraft('catalog-pending:' + catalog.actor.id)) revealSaveStatus();
}

export function projectSettingsView(
  ctx: ViewContext,
  project: SettingsProject,
  sources: SettingsSource[],
  options: {
    canManage: boolean;
    resourceCount?: number;
    edit: (section: Section) => void | Promise<void>;
    history: () => void | Promise<void>;
    changeStatus: () => void | Promise<void>;
    assignWork?: () => void | Promise<void>;
  },
): HTMLElement {
  const local = ctx.mode === 'local';
  const selectedSources = project.sourceIds.map((id) => sources.find((source) => source.id === id));
  const repositories = project.repositories || [];
  const criteria = project.acceptanceCriteria || [];
  const text = (value: string, fallback: string) =>
    el('p', { className: value ? 'setup-prose' : 'muted' }, value || fallback);
  const edit = (section: Section, label: string) =>
    options.canManage ? button(label, () => options.edit(section), 'button secondary small') : null;
  const row = (label: string, value: string, next?: Node | null) =>
    el(
      'div',
      { className: 'setup-summary-row' },
      el('span', {}, label),
      el('strong', {}, value),
      next,
    );
  const root = el(
    'section',
    { className: 'project-settings setup-page' },
    el(
      'div',
      { className: 'setup-overview panel panel-body' },
      el(
        'div',
        { className: 'section-heading' },
        el('h2', {}, '项目工作准备'),
        badge(local ? '本机项目' : '团队项目'),
      ),
      el(
        'p',
        { className: 'muted' },
        local
          ? '把项目背景、代码目录和交付要求准备好，之后每项需求都可以直接使用。'
          : '团队维护项目背景、仓库入口和共同要求；成员在自己的设备连接工程并处理需求。',
      ),
      row('负责人', project.owner || '尚未指定', edit('overview', '设置负责人')),
      row(
        '代码仓库',
        repositories.length ? repositories.length + ' 个仓库' : '尚未登记',
        edit('repositories', '设置仓库'),
      ),
      row(
        '工作约定',
        project.workingAgreement ? '已填写' : '尚未填写',
        edit('delivery', '设置工作约定'),
      ),
      row(
        '验收要求',
        criteria.length ? criteria.length + ' 条要求' : '尚未设置',
        edit('delivery', '设置验收要求'),
      ),
    ),
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '项目基本信息' },
      el(
        'div',
        { className: 'section-heading' },
        el('h2', {}, '基本信息'),
        edit('overview', '编辑基本信息'),
      ),
      text(project.description, '补充项目服务的用户、业务目标和范围，帮助成员理解需求背景。'),
      el(
        'p',
        { className: 'meta' },
        '负责人：' + (project.owner || '未指定') + ' · 更新于 ' + formatDate(project.updatedAt),
      ),
    ),
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '项目代码仓库' },
      el(
        'div',
        { className: 'section-heading' },
        el('h2', {}, '代码仓库'),
        edit('repositories', '管理代码仓库'),
      ),
      repositories.length
        ? el(
            'div',
            { className: 'repository-list' },
            repositories.map((repository) =>
              el(
                'article',
                { className: 'repository-card' },
                el(
                  'div',
                  { className: 'section-heading' },
                  el('h3', {}, repository.name),
                  repository.defaultBranch ? badge(repository.defaultBranch) : null,
                ),
                /^https?:\/\//.test(repository.url)
                  ? link(repository.url, repository.url, 'repository-url')
                  : el('code', { className: 'repository-url' }, repository.url),
                repository.description ? text(repository.description, '') : null,
                el('p', { className: 'meta' }, '仓库入口；实际访问权限由代码托管平台管理。'),
              ),
            ),
          )
        : el(
            'p',
            { className: 'muted' },
            '尚未登记代码仓库。可添加多个仓库并分别说明用途；非代码项目可以留空。',
          ),
    ),
  );
  if (local)
    root.append(
      el(
        'section',
        { className: 'panel panel-body stack', 'aria-label': '项目本机工程' },
        el(
          'div',
          { className: 'section-heading' },
          el('h2', {}, '本机工程'),
          edit('repositories', '选择项目工程'),
        ),
        selectedSources.length
          ? el(
              'div',
              { className: 'source-choice-list' },
              selectedSources.map((source, index) =>
                el(
                  'div',
                  { className: 'source-choice' },
                  el(
                    'span',
                    {},
                    el('strong', {}, source?.name || project.sourceIds[index]),
                    el(
                      'small',
                      { className: source ? 'muted' : 'error' },
                      source?.path || '工程连接尚未读取或已不可用，请核对。',
                    ),
                  ),
                ),
              ),
            )
          : el(
              'p',
              { className: 'muted' },
              '尚未关联本机代码目录。接入工程后，在这里选择项目会使用的工程。',
            ),
        link(
          '接入或管理本机工程',
          '/app/settings/sources?project=' + project.id,
          'button secondary',
        ),
      ),
    );
  root.append(
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '项目工作约定' },
      el(
        'div',
        { className: 'section-heading' },
        el('h2', {}, '工作约定与交付要求'),
        edit('delivery', '编辑工作约定'),
      ),
      text(project.workingAgreement || '', '说明本项目的设计、实现、协作和交付要求。'),
      el('h3', {}, '默认验收要求'),
      criteria.length
        ? el(
            'ol',
            { className: 'setup-criteria' },
            criteria.map((criterion) => el('li', {}, criterion)),
          )
        : el('p', { className: 'muted' }, '尚未设置。可添加每次交付都需要核对的结果。'),
      el(
        'p',
        { className: 'meta' },
        '新建需求时可明确带入这些内容；修改项目设置不会改写已有需求。',
      ),
    ),
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '项目资料与访问' },
      el('div', { className: 'section-heading' }, el('h2', {}, '资料与访问')),
      el(
        'p',
        {},
        options.resourceCount === undefined
          ? '查看当前项目与通用资源'
          : options.resourceCount + ' 项适用资料与方法',
      ),
      link('管理项目资料', '/app/projects/' + project.id + '/resources', 'button secondary'),
      el(
        'p',
        { className: 'muted' },
        local
          ? '本机项目、工程路径和本地资料留在此工作空间。共享到团队需要另行明确提交。'
          : '当前项目对本团队有效成员可见。管理员维护设置，贡献者创建需求，审阅者负责审阅；负责人身份不额外授予权限。',
      ),
      !local ? link('查看团队成员与权限', '/app/team?tab=members', 'button quiet') : null,
    ),
    el(
      'section',
      { className: 'panel panel-body stack' },
      el('h2', {}, '项目管理'),
      el(
        'p',
        { className: 'muted' },
        '已关联 ' + project.workIds.length + ' 项需求。归档保留已有需求与成果。',
      ),
      el(
        'div',
        { className: 'actions' },
        button('更新记录', options.history, 'button secondary'),
        options.assignWork ? button('关联已有工作', options.assignWork, 'button secondary') : null,
        options.canManage
          ? button(
              project.status === 'active' ? '归档项目' : '恢复项目',
              options.changeStatus,
              'button secondary',
            )
          : null,
      ),
    ),
  );
  return root;
}
