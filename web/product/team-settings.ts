import {
  api,
  badge,
  button,
  clearDraft,
  coordinateDraft,
  el,
  field,
  link,
  notify,
  pageHeader,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';
import { teamTabs } from './team-scope.js';

interface Workspace {
  id: string;
  name: string;
  description: string;
  workingAgreement: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
interface Submission {
  requestId: string;
  expectedRevision: number;
  changes: { name: string; description: string; workingAgreement: string };
}
interface ProfileDraft {
  revision: number;
  name: string;
  description: string;
  workingAgreement: string;
  pending?: Submission;
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : '暂时无法完成，请稍后重试。';

export async function renderTeamSettings(ctx: ViewContext): Promise<void> {
  const profile = await api<{
    workspace: Workspace;
    member: { id: string; role: string };
    canManage: boolean;
  }>('/api/team/workspace', { signal: ctx.signal });
  if (ctx.signal.aborted) return;
  let current = profile.workspace;
  const key = 'team-profile:' + current.id + ':' + profile.member.id;
  let draft = readDraft<ProfileDraft>(key);
  let pending = draft?.pending;
  let acceptedRevision = draft?.revision ?? current.revision;
  let conflict = !!draft && !pending && acceptedRevision !== current.revision;
  let busy = false;
  let observed = JSON.stringify(draft ?? null);
  let inputWrites: Promise<void> = Promise.resolve();
  let inputError: unknown = null;
  let conflictReady = true;
  const values = draft || current;
  const name = el('input', {
    className: 'input',
    value: values.name,
    maxLength: 256,
    required: true,
  });
  const description = el('textarea', {
    className: 'input',
    value: values.description,
    rows: 4,
    maxLength: 8192,
    placeholder: '说明团队负责的业务、服务对象，以及成员应从哪里开始。',
  });
  const agreement = el('textarea', {
    className: 'input',
    value: values.workingAgreement,
    rows: 7,
    maxLength: 16384,
    placeholder:
      '例如：创建需求时写明预期结果和验收标准；交付后由审阅者确认；需要其他成员接手时先完成交接。',
  });
  const status = el('p', { className: 'form-status', role: 'status' });
  const form = el('form', { className: 'stack' });
  const recovery = el('section', {
    className: 'notice warning stack',
    hidden: !pending,
    role: 'status',
  });
  const unavailable = '本机无法保留这次保存状态，请恢复浏览器存储后重试。';
  const snapshot = (): ProfileDraft => ({
    revision: acceptedRevision,
    name: name.value,
    description: description.value,
    workingAgreement: agreement.value,
    ...(pending ? { pending } : {}),
  });
  const persist = (next: ProfileDraft) => {
    if (JSON.stringify(readDraft<ProfileDraft>(key) ?? null) !== observed)
      throw new Error('另一页面更新了这份草稿或正在保存，请刷新后继续。');
    saveDraft(key, next);
    if (JSON.stringify(readDraft<ProfileDraft>(key)) !== JSON.stringify(next))
      throw new Error(unavailable);
    draft = next;
    observed = JSON.stringify(next);
  };
  const retainPending = async (submission: Submission) => {
    await coordinateDraft(
      key,
      () => {
        if (readDraft<ProfileDraft>(key)?.pending)
          throw new Error('已有一次保存等待核对，请刷新后继续。');
        persist({ ...snapshot(), pending: submission });
        pending = submission;
      },
      unavailable,
    );
  };
  const confirmed = async (result: any) => {
    if (
      !pending ||
      result.requestId !== pending.requestId ||
      result.workspace?.id !== current.id ||
      result.workspace.revision !== pending.expectedRevision + 1 ||
      Object.entries(pending.changes).some(
        ([fieldName, value]) => result.workspace[fieldName] !== value,
      )
    )
      throw new Error('保存结果与本次修改尚未对应，请保留草稿继续核对。');
    const completedId = pending.requestId;
    await coordinateDraft(
      key,
      () => {
        if (readDraft<ProfileDraft>(key)?.pending?.requestId === completedId) {
          clearDraft(key);
          if (readDraft<ProfileDraft>(key)?.pending?.requestId === completedId)
            throw new Error(
              '团队设置已经保存，但本机尚未清除确认记录。恢复浏览器存储后可再次核对。',
            );
        }
      },
      unavailable,
    );
    pending = undefined;
    notify('团队设置已保存。', 'success');
    if (!ctx.signal.aborted) location.reload();
  };
  const send = async () => {
    if (!pending) return;
    if (JSON.stringify(readDraft<ProfileDraft>(key)?.pending) !== JSON.stringify(pending))
      throw new Error(unavailable);
    try {
      await confirmed(
        await api('/api/team/workspace', { method: 'PATCH', body: JSON.stringify(pending) }),
      );
    } catch (error) {
      const statusCode = (error as any)?.status;
      if (statusCode === 409 && (error as any)?.data?.error?.code === 'conflict') {
        const rejected = pending;
        await coordinateDraft(
          key,
          () => {
            const saved = readDraft<ProfileDraft>(key);
            if (JSON.stringify(saved?.pending) !== JSON.stringify(rejected))
              throw new Error('保存记录已被另一页面更新，请刷新后核对。');
            delete saved!.pending;
            persist(saved!);
          },
          unavailable,
        );
        pending = undefined;
        conflict = statusCode === 409;
        if (conflict) {
          conflictReady = false;
          try {
            const latest = await api<typeof profile>('/api/team/workspace');
            if (latest.workspace.id !== current.id || latest.member.id !== profile.member.id)
              throw new Error('当前团队身份已经变化，请刷新后继续。');
            current = latest.workspace;
            profile.canManage = latest.canManage;
            conflictReady = true;
          } catch {
            status.textContent =
              '本次修改未保存。最新团队设置暂时无法读取，请刷新后核对，草稿已保留。';
          }
        }
      }
      throw error;
    }
  };
  const retry = button(
    '重试原保存',
    async () => {
      if (busy || !pending) return;
      busy = true;
      update();
      try {
        await send();
      } catch (error) {
        status.textContent = message(error);
      } finally {
        busy = false;
        update();
      }
    },
    'button secondary',
  );
  retry.hidden = true;
  const check = button(
    '核对保存结果',
    async () => {
      if (busy || !pending) return;
      busy = true;
      update();
      try {
        const receipt = await api('/api/team/workspace/requests/' + pending.requestId);
        if (receipt.state === 'saved') await confirmed(receipt);
        else if (receipt.state === 'pending' && receipt.requestId === pending.requestId) {
          status.textContent = '原修改尚未完成，可以继续同一次保存。';
          retry.hidden = false;
        } else throw new Error('暂时无法确认这次保存，请稍后核对。');
      } catch (error) {
        if ((error as any)?.status === 404) {
          status.textContent = '尚未找到原保存记录，可使用原内容和原编号重试。';
          retry.hidden = false;
        } else status.textContent = message(error);
      } finally {
        busy = false;
        update();
      }
    },
    'button secondary',
  );
  recovery.append(
    el('strong', {}, '上次保存正在等待确认'),
    el('p', {}, '修改内容已保留。核对完成后再继续编辑。'),
    el('div', { className: 'actions' }, check, retry),
  );
  const save = button('保存团队设置', () => form.requestSubmit(), 'button primary');
  const conflictDetails = el('div', { className: 'stack' });
  const acknowledge = button(
    '已核对，保留草稿继续编辑',
    async () => {
      if (busy || pending || !conflictReady) return;
      busy = true;
      update();
      try {
        await inputWrites;
        await coordinateDraft(
          key,
          () => persist({ ...snapshot(), revision: current.revision }),
          unavailable,
        );
        acceptedRevision = current.revision;
        conflict = false;
        inputError = null;
        status.textContent = '请检查保留的草稿，再保存修改。';
      } catch (error) {
        status.textContent = message(error);
      } finally {
        busy = false;
        update();
      }
    },
    'button secondary',
  );
  const reloadCurrent = button('刷新并查看最新设置', () => location.reload(), 'button secondary');
  const conflictPanel = el(
    'div',
    { className: 'notice warning stack', hidden: !conflict },
    el('strong', {}, '团队设置已被其他成员更新'),
    conflictDetails,
    acknowledge,
    reloadCurrent,
  );
  const update = () => {
    recovery.hidden = !pending;
    conflictPanel.hidden = !conflict;
    acknowledge.disabled = busy || !conflictReady;
    acknowledge.hidden = !conflictReady;
    reloadCurrent.hidden = conflictReady;
    if (conflict)
      conflictDetails.replaceChildren(
        ...(conflictReady
          ? [
              el('p', {}, '当前服务器名称：' + current.name),
              el('p', { className: 'setup-prose' }, current.description || '当前没有团队简介。'),
              el(
                'details',
                {},
                el('summary', {}, '查看当前协作约定'),
                el(
                  'p',
                  { className: 'setup-prose' },
                  current.workingAgreement || '当前没有协作约定。',
                ),
              ),
            ]
          : [el('p', {}, '最新设置暂时无法读取。请刷新页面，原草稿会保留。')]),
      );
    for (const control of [name, description, agreement])
      control.disabled = !profile.canManage || busy || !!pending;
    save.disabled = !profile.canManage || busy || !!pending || conflict;
    check.disabled = retry.disabled = busy;
  };
  for (const control of [name, description, agreement])
    control.addEventListener('input', () => {
      if (pending || busy) return;
      const next = snapshot();
      inputWrites = inputWrites
        .then(() =>
          coordinateDraft(
            key,
            () => {
              if (!pending) persist(next);
            },
            unavailable,
          ),
        )
        .then(() => {
          inputError = null;
          if (!busy && !pending) status.textContent = '草稿已保留，保存后对团队生效。';
        })
        .catch((error: unknown) => {
          inputError = error;
          status.textContent = message(error);
        });
    });
  form.append(
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '团队基本信息' },
      el('h2', {}, '团队基本信息'),
      field('团队名称', name),
      field('团队简介', description),
    ),
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '团队协作约定' },
      el('h2', {}, '协作约定'),
      field('团队协作约定', agreement, '创建团队需求时可明确带入；项目还可以补充自己的工作约定。'),
      el('p', { className: 'muted' }, '这份约定用于指导工作。成员权限仍由角色控制。'),
    ),
    conflictPanel,
    recovery,
    status,
    profile.canManage
      ? el('div', { className: 'setup-save-actions' }, save)
      : el('p', { className: 'notice' }, '你可以查看团队设置；修改由团队管理员完成。'),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (save.disabled || !form.reportValidity()) return;
    busy = true;
    update();
    try {
      if (!name.value.trim()) throw new Error('请填写团队名称。');
      await inputWrites;
      if (inputError) {
        await coordinateDraft(key, () => persist(snapshot()), unavailable);
        inputError = null;
      }
      await retainPending({
        requestId: requestId(),
        expectedRevision: acceptedRevision,
        changes: {
          name: name.value.trim(),
          description: description.value.trim(),
          workingAgreement: agreement.value.trim(),
        },
      });
      update();
      status.textContent = '正在保存…';
      await send();
    } catch (error) {
      status.textContent = message(error);
    } finally {
      busy = false;
      update();
    }
  });
  const overview = el(
    'section',
    { className: 'panel panel-body stack' },
    el('h2', {}, '让团队开始工作'),
    el('p', { className: 'muted' }, '正在读取团队项目与成员…'),
  );
  ctx.content.replaceChildren(
    pageHeader('团队设置', current.name + ' · 团队公共信息、协作方式与接入入口'),
    teamTabs('settings'),
    overview,
    form,
    el(
      'section',
      { className: 'panel panel-body stack', 'aria-label': '团队访问地址' },
      el('h2', {}, '成员如何加入'),
      el('p', {}, '管理员添加成员并分配角色，将成员自己的登录凭证通过团队认可的方式交给本人。'),
      el(
        'div',
        { className: 'team-address' },
        el('code', {}, location.origin),
        button(
          '复制团队地址',
          async () => {
            await navigator.clipboard.writeText(location.origin);
            notify('团队地址已复制。', 'success');
          },
          'button secondary small',
        ),
      ),
      el(
        'p',
        { className: 'muted' },
        ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
          ? '当前地址仅此设备可访问。其他设备加入需要可访问的团队服务地址；本机代码目录和凭据由各成员自己管理。'
          : '成员可用此地址打开团队，也可在个人工作台的“团队空间”中连接。',
      ),
      link('管理成员与权限', '/app/team?tab=members', 'button secondary'),
    ),
  );
  update();
  const results = await Promise.allSettled([
    api<{ members: { status: string }[] }>('/api/team/members', { signal: ctx.signal }),
    api<{ projects: { status: string }[]; resources: { status: string; type: string }[] }>(
      '/api/product/catalog',
      { signal: ctx.signal },
    ),
  ]);
  if (ctx.signal.aborted) return;
  overview.replaceChildren(
    el('h2', {}, '让团队开始工作'),
    el('p', { className: 'muted' }, '按需完成以下准备，然后从项目创建需求。'),
  );
  const memberCount =
    results[0].status === 'fulfilled'
      ? results[0].value.members.filter((member) => member.status === 'active').length
      : null;
  const catalog = results[1].status === 'fulfilled' ? results[1].value : null;
  for (const [title, detail, href, action] of [
    [
      '成员与权限',
      memberCount === null ? '成员目录暂时无法读取' : memberCount + ' 位有效成员',
      '/app/team?tab=members',
      profile.canManage ? '管理成员' : '查看成员',
    ],
    [
      '项目与代码',
      catalog
        ? catalog.projects.filter((project) => project.status === 'active').length +
          ' 个使用中的项目'
        : '项目暂时无法读取',
      '/app/projects',
      '打开项目',
    ],
    [
      '团队资源',
      catalog ? '按项目、类型与用途查找，查看内容后明确使用。' : '资源暂时无法读取',
      '/app/resources',
      '浏览团队资源',
    ],
  ] as [string, string, string, string][])
    overview.append(
      el(
        'div',
        { className: 'setup-summary-row' },
        el('div', {}, el('strong', {}, title), el('p', { className: 'muted' }, detail)),
        link(action, href, 'button secondary small'),
      ),
    );
}
