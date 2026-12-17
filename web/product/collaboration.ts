import {
  api,
  el,
  button,
  link,
  badge,
  pageHeader,
  workReturnHref,
  emptyState,
  field,
  openDialog,
  notify,
  formatDate,
  saveDraft,
  readDraft,
  clearDraft,
  coordinateDraft,
  readDrafts,
  requestId,
  type ViewContext,
} from './ui.js';
import { openTeamFeedback, sharedResultLink } from './sharing.js';
import { workList } from './work-list.js';
import { acceptanceItems, type AcceptanceItem } from './team-scope.js';
import { supportedGithubIssue } from './business-source.js';
import { renderTeamLinkPreparation, teamSourceSettingsHref } from './team-work-context.js';

interface Actor {
  id: string;
  name: string;
  role: string;
}
interface Connection {
  id: string;
  name: string;
  origin: string;
  workspace: { id: string; name: string };
  member: Actor;
  managed: boolean;
  running: boolean | null;
}
interface Requirement {
  id: string;
  title: string;
  outcome: string;
  acceptance: (string | AcceptanceItem)[];
  businessSource?: { system: string; reference: string; url?: string; observedVersion?: string };
  revision: number;
  contentRevision: number;
  updatedAt: string;
}
interface Responsibility {
  owner: Actor | null;
  pendingHandoff: { from: Actor; to: Actor; reason: string } | null;
}
interface TeamEvent {
  id: string;
  sequence: number;
  requirementRevision: number;
  kind: string;
  actor: Actor;
  createdAt: string;
  appliesToCurrentRequirement: boolean;
  supersededBy: string | null;
  data: Record<string, any>;
}
interface WorkRow {
  requirement: Requirement;
  responsibility: Responsibility;
  summary: { openFeedbackCount: number; pendingCandidateCount: number };
}
interface LinkInput {
  id: string;
  connectionId: string;
  requirementId: string;
  taskId: string;
  mode: 'create' | 'existing';
  sources?: string[];
}
interface LocalLink {
  id: string;
  connectionId: string;
  requirementId: string;
  taskId: string;
  mode: 'create' | 'existing';
  state: 'saved' | 'pending';
  digest: string;
  previewDigest: string;
  input: LinkInput;
  remote: { teamId?: string; requirement: Requirement };
  task: { id: string; title: string; outcome: string };
  sourceScopes: { id: string; path: string; inputs: string[] }[];
}
interface LinkList {
  records: LocalLink[];
  issues: unknown[];
  truncated: boolean;
  capabilities: { allowTaskWrites: boolean; allowTeamWrites: boolean };
  workspace: {
    tasks: { id: string; title: string }[];
    sources: { id: string; path: string }[];
    nextAfter: string | null;
    setupRequired: boolean;
  };
}
interface Preview {
  input: LinkInput;
  digest: string;
  task: { id: string; title: string; outcome: string };
  sourceScopes: { id: string; path: string; inputs: string[] }[];
  record: { remote: { requirement: Requirement } };
  executed: false;
}
interface Pending {
  input: LinkInput;
  expectedPreviewDigest: string;
}
interface Detail {
  connectionId: string;
  identity: { workspace: { name: string }; member: Actor };
  requirement: Requirement;
  events: { items: TeamEvent[]; nextCursor: string | null };
  responsibility: { responsibility: Responsibility };
  feedbackHandling: {
    items: {
      feedback: { id: string };
      state: string;
      summary: string;
      actor: Actor;
      candidate?: { id: string; digest: string };
    }[];
  };
  capabilities: { allowTaskWrites: boolean; allowTeamWrites: boolean; allowFeedback: boolean };
}
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : '暂时无法完成，请重试。';
const workHref = (taskId: string) => '/app/work/' + encodeURIComponent(taskId);
const detailHref = (connectionId: string, requirementId: string) =>
  '/app/team/work/' + encodeURIComponent(connectionId) + '/' + encodeURIComponent(requirementId);
const pendingKey = (connectionId: string, requirementId: string) =>
  'collaboration-link:' + connectionId + ':' + requirementId;
const draftKey = (connectionId: string, requirementId: string) =>
  pendingKey(connectionId, requirementId) + ':draft';
const canLink = (listing: LinkList) =>
  listing.capabilities.allowTeamWrites && listing.capabilities.allowTaskWrites;
function sharedRequirementHref(connection: Connection, requirementId: string): string {
  return connection.origin + '/app/team/requirements/' + encodeURIComponent(requirementId);
}
function sharedCandidateHref(
  connection: Connection,
  requirementId: string,
  value: any,
): string | null {
  if (typeof value?.id !== 'string' || !/^[a-f0-9]{64}$/.test(value?.digest || '')) return null;
  return (
    sharedRequirementHref(connection, requirementId) +
    '?' +
    new URLSearchParams({
      tab: 'results',
      candidate: value.id,
      candidateDigest: value.digest,
    })
  );
}
function prose(text: string): HTMLElement {
  const node = el('div', { className: 'prose' }, text);
  node.style.whiteSpace = 'pre-wrap';
  return node;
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
function exactLink(record: LocalLink, input: LinkInput): boolean {
  return (
    record.id === input.id &&
    record.taskId === input.taskId &&
    record.connectionId === input.connectionId &&
    record.requirementId === input.requirementId &&
    inputSignature(record.input) === inputSignature(input)
  );
}
function inputSignature(input: LinkInput): string {
  return JSON.stringify([
    input.id,
    input.connectionId,
    input.requirementId,
    input.taskId,
    input.mode,
    input.sources ?? null,
  ]);
}
function samePending(left: Pending | null, right: Pending): boolean {
  return (
    !!left?.input &&
    inputSignature(left.input) === inputSignature(right.input) &&
    left.expectedPreviewDigest === right.expectedPreviewDigest
  );
}
async function retainPending(pending: Pending, recover = false): Promise<void> {
  const key = pendingKey(pending.input.connectionId, pending.input.requirementId);
  await coordinateDraft(
    key,
    () => {
      const retained = readDraft<Pending>(key);
      if (retained && (!recover || !samePending(retained, pending)))
        throw new Error('已有待核对的接入请求，已保留原记录。当前没有再次创建本地工作。');
      if (!retained) saveDraft(key, pending);
      if (!samePending(readDraft<Pending>(key), pending))
        throw new Error('无法保留接入状态，本次尚未发送。请启用浏览器存储后重试。');
    },
    '无法保留本机接入记录，尚未发送。请恢复浏览器存储后重试。',
  );
}
async function clearPending(pending: Pending, completed = false): Promise<void> {
  const key = pendingKey(pending.input.connectionId, pending.input.requirementId);
  await coordinateDraft(
    key,
    () => {
      const retained = readDraft<Pending>(key);
      if (retained && !samePending(retained, pending))
        throw new Error('另一页面保留了不同的接入请求，请先核对原记录。');
      if (retained) clearDraft(key);
      if (readDraft(key)) throw new Error('接入结果已确认，但本机核对记录尚未清理，请重试。');
      if (completed)
        for (const entry of readDrafts<{ id: string }>(
          draftKey(pending.input.connectionId, pending.input.requirementId),
        ))
          if (entry.value.id === pending.input.id) clearDraft(entry.key);
    },
    '暂时无法核对本机接入记录，请保留原请求后重试。',
  );
}
async function complete(
  ctx: ViewContext,
  pending: Pending,
  result: { state: string; record: LocalLink },
): Promise<void> {
  if (
    result.state !== 'saved' ||
    !exactLink(result.record, pending.input) ||
    result.record.state !== 'saved' ||
    result.record.previewDigest !== pending.expectedPreviewDigest
  )
    throw new Error('尚未收到完整的本地工作确认，请先核对接入结果。');
  await clearPending(pending, true);
  if (!ctx.signal.aborted) {
    notify('关联已保存，请继续核对团队需求、工程与资料。', 'success');
    const query = new URLSearchParams({
      localTask: result.record.taskId,
      localLink: result.record.id,
    });
    if (ctx.query.get('project')) query.set('project', ctx.query.get('project')!);
    ctx.navigate(detailHref(result.record.connectionId, result.record.requirementId) + '?' + query);
  }
}
async function saveLink(ctx: ViewContext, pending: Pending, recover = false): Promise<void> {
  if (ctx.signal.aborted) throw new Error('页面已变化，请重新打开需求。');
  await retainPending(pending, recover);
  try {
    const result = await api<{ state: string; record: LocalLink }>('/api/team/links', {
      method: 'POST',
      body: JSON.stringify(pending),
    });
    await complete(ctx, pending, result);
  } catch (error) {
    if ((error as any)?.data?.notRecorded === true) await clearPending(pending);
    throw error;
  }
}
function recovery(
  ctx: ViewContext,
  connectionId: string,
  requirementId: string,
  recorded?: LocalLink,
): HTMLElement | null {
  const key = pendingKey(connectionId, requirementId);
  let pending = readDraft<Pending>(key);
  if (!pending && recorded?.state === 'pending')
    pending = { input: recorded.input, expectedPreviewDigest: recorded.previewDigest };
  if (!pending) return null;
  if (
    !pending.input ||
    pending.input.connectionId !== connectionId ||
    pending.input.requirementId !== requirementId ||
    !/^[a-f0-9-]{36}$/.test(pending.input.id) ||
    !/^[a-f0-9]{64}$/.test(pending.expectedPreviewDigest)
  )
    return el(
      'section',
      { className: 'panel error' },
      '有一条无法读取的接入记录。请保留草稿并联系维护者核对。',
    );
  const original = pending;
  const state = el(
    'p',
    { className: 'muted', role: 'status' },
    '上一次接入尚未确认。核对同一条记录后即可继续，已填写的工程范围保留在本机。',
  );
  const controls = el('div', { className: 'actions' });
  const check = button('核对接入结果', async () => {
    check.disabled = true;
    try {
      const observed = await api<LocalLink>(
        '/api/team/links/' + encodeURIComponent(original.input.id),
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted) return;
      if (!exactLink(observed, original.input))
        throw new Error('返回的接入记录与原需求不同，请保留当前草稿并核对。');
      if (observed.state === 'saved') {
        await complete(ctx, original, { state: 'saved', record: observed });
        return;
      }
      state.textContent = '已找到原接入记录，尚有本地工作步骤未完成。可以继续完成同一项接入。';
      controls.replaceChildren(
        check,
        button(
          '继续完成接入',
          async () => {
            try {
              await retainPending(original, true);
              const result = await api<{ state: string; record: LocalLink }>(
                '/api/team/links/' + encodeURIComponent(observed.id) + '/resume',
                { method: 'POST', body: JSON.stringify({ expectedDigest: observed.digest }) },
              );
              await complete(ctx, original, result);
            } catch (error) {
              state.textContent = errorText(error) + ' 原接入记录仍保留，请核对后继续。';
            }
          },
          'button primary',
        ),
      );
    } catch (error) {
      state.textContent = errorText(error);
      try {
        const listing = await api<LinkList>('/api/team/links', { signal: ctx.signal });
        if (
          !ctx.signal.aborted &&
          !listing.truncated &&
          !listing.issues.length &&
          !listing.records.some((item) => item.id === original.input.id)
        ) {
          state.textContent =
            '完整接入目录中尚未找到原记录。可以再次核对，或使用原标识和已确认的范围明确重试。';
          controls.replaceChildren(
            check,
            button(
              '重试原接入',
              async () => {
                try {
                  await saveLink(ctx, original, true);
                } catch (failure) {
                  state.textContent = errorText(failure) + ' 请再次核对结果。';
                }
              },
              'button secondary',
            ),
          );
        }
      } catch {
        /* Keep the original pending state when observation is incomplete. */
      }
    } finally {
      check.disabled = false;
    }
  });
  controls.append(check);
  return el(
    'section',
    { className: 'panel status' },
    el('h3', {}, '本地接入等待确认'),
    state,
    controls,
  );
}
function linkEditor(
  ctx: ViewContext,
  connection: Connection,
  requirement: Requirement,
  listing: LinkList,
  updating?: LocalLink,
): void {
  if (!canLink(listing)) return;
  const key =
    draftKey(connection.id, requirement.id) +
    (updating ? ':refresh:' + updating.taskId + ':' + requirement.contentRevision : '');
  const saved = readDraft<{
    id: string;
    createdTaskId: string;
    mode: 'create' | 'existing';
    taskId: string;
    sources: string[];
  }>(key);
  const draft = saved || {
    id: requestId(),
    createdTaskId: requestId(),
    mode: updating ? ('existing' as const) : ('create' as const),
    taskId: updating?.taskId || '',
    sources: [],
  };
  if (!saved) saveDraft(key, draft);
  const dialog = scopedDialog(ctx, updating ? '核对团队需求变化' : '接入本地工作');
  if (ctx.query.get('resumeLink') === draft.id)
    dialog.body.append(
      el(
        'p',
        { className: 'notice' },
        '已回到原团队需求，原接入方式与工程选择已保留。请明确选择本次要使用的工程，再预览接入内容。',
      ),
    );
  let preview: Preview | null = null;
  const mode = el(
    'select',
    { className: 'input' },
    el('option', { value: 'create', selected: draft.mode === 'create' }, '创建新的本地工作'),
    el('option', { value: 'existing', selected: draft.mode === 'existing' }, '关联已有本地工作'),
  );
  const task = el(
    'select',
    { className: 'input' },
    el('option', { value: '' }, '选择已有工作'),
    listing.workspace.tasks.map((item) =>
      el('option', { value: item.id, selected: item.id === draft.taskId }, item.title),
    ),
  );
  if (updating) {
    if (![...task.options].some((option) => option.value === updating.taskId))
      task.append(el('option', { value: updating.taskId }, updating.task.title));
    mode.value = 'existing';
    task.value = updating.taskId;
    mode.disabled = task.disabled = true;
    dialog.body.append(
      el(
        'section',
        { className: 'notice warning stack' },
        el(
          'strong',
          {},
          '团队需求已从 v' +
            updating.remote.requirement.contentRevision +
            ' 更新到 v' +
            requirement.contentRevision,
        ),
        el(
          'details',
          {},
          el('summary', {}, '查看原关联内容'),
          prose(updating.remote.requirement.outcome),
          el(
            'ul',
            {},
            acceptanceItems(updating.remote.requirement).map((item) => el('li', {}, item.text)),
          ),
        ),
        el(
          'details',
          { open: true },
          el('summary', {}, '查看团队当前内容'),
          prose(requirement.outcome),
          el(
            'ul',
            {},
            acceptanceItems(requirement).map((item) => el('li', {}, item.text)),
          ),
        ),
        el(
          'p',
          {},
          '本次只更新团队关联快照，保留原本地工作、工程范围和历史。需要调整开发范围时，请继续到原工作核对。',
        ),
        link(
          '查看本地需求范围',
          workHref(updating.taskId) + '?view=requirement',
          'button secondary',
        ),
      ),
    );
  }
  const checkboxes = listing.workspace.sources.map((source) => ({
    source,
    input: el('input', { type: 'checkbox', checked: draft.sources.includes(source.id) }),
  }));
  const sourceChoices = el(
    'div',
    { className: 'stack' },
    checkboxes.map(({ source, input }) =>
      el(
        'label',
        { className: 'card' },
        input,
        el('strong', {}, source.id),
        el('p', { className: 'muted' }, source.path),
      ),
    ),
  );
  const createFields = el(
    'div',
    { className: 'stack' },
    field('本地工程', sourceChoices, '选择这次工作会使用的已接入工程。'),
    !checkboxes.length
      ? emptyState(
          '先连接一个本地工程',
          '连接本机代码后，会返回这份团队需求继续原接入。',
          button(
            '连接本机工程并返回',
            () => {
              keep();
              if (JSON.stringify(readDraft(key)) !== JSON.stringify(draft))
                throw new Error('尚未保留原接入草稿，请恢复浏览器存储后重试。');
              ctx.navigate(
                teamSourceSettingsHref({
                  connectionId: connection.id,
                  requirementId: requirement.id,
                  draftId: draft.id,
                }),
              );
            },
            'button secondary',
          ),
        )
      : null,
  );
  const existingFields = el(
    'div',
    { className: 'stack' },
    field('已有工作', task, '保留该工作的原有内容和工程范围，增加团队需求关联。'),
  );
  let after = listing.workspace.nextAfter;
  const moreTasks = button('加载更多本地工作', async () => {
    if (!after) return;
    moreTasks.disabled = true;
    try {
      const result = await api<{
        items: { id: string; title: string }[];
        nextAfter: string | null;
      }>('/api/product/work?limit=50&after=' + encodeURIComponent(after), { signal: ctx.signal });
      for (const item of result.items)
        if (![...task.options].some((option) => option.value === item.id))
          task.append(el('option', { value: item.id }, item.title));
      after = result.nextAfter;
      moreTasks.hidden = !after;
    } finally {
      moreTasks.disabled = false;
    }
  });
  moreTasks.hidden = !after;
  existingFields.append(moreTasks);
  const previewArea = el('div', { className: 'stack' });
  const state = el('div', { className: 'error', role: 'alert' });
  const keep = () => {
    draft.mode = mode.value as 'create' | 'existing';
    draft.taskId = task.value;
    draft.sources = checkboxes.filter((item) => item.input.checked).map((item) => item.source.id);
    saveDraft(key, draft);
  };
  const lockInputs = (locked: boolean) => {
    mode.disabled = locked || !!updating;
    task.disabled = locked || !!updating;
    for (const item of checkboxes) item.input.disabled = locked;
    moreTasks.disabled = locked;
  };
  const changed = () => {
    keep();
    preview = null;
    previewArea.replaceChildren();
    confirm.hidden = true;
    prepare.hidden = false;
    createFields.hidden = mode.value !== 'create';
    existingFields.hidden = mode.value !== 'existing';
  };
  const prepare = button(
    '查看接入内容',
    async () => {
      keep();
      state.replaceChildren();
      prepare.disabled = true;
      lockInputs(true);
      try {
        if (readDraft(pendingKey(connection.id, requirement.id)))
          throw new Error('请先核对上一条接入结果。');
        if (draft.mode === 'create' && !draft.sources.length)
          throw new Error('请选择至少一个本地工程。');
        if (draft.mode === 'existing' && !draft.taskId) throw new Error('请选择要关联的本地工作。');
        const input: LinkInput = {
          id: draft.id,
          connectionId: connection.id,
          requirementId: requirement.id,
          taskId: draft.mode === 'create' ? draft.createdTaskId : draft.taskId,
          mode: draft.mode,
          ...(draft.mode === 'create' ? { sources: [...draft.sources] } : {}),
        };
        const observed = await api<Preview>('/api/team/links/preview', {
          method: 'POST',
          body: JSON.stringify(input),
          signal: ctx.signal,
        });
        if (ctx.signal.aborted || !dialog.dialog.open) return;
        if (
          inputSignature(observed.input) !== inputSignature(input) ||
          !/^[a-f0-9]{64}$/.test(observed.digest)
        )
          throw new Error('接入预览与当前选择不一致，请重试。');
        preview = observed;
        previewArea.replaceChildren(
          el(
            'section',
            { className: 'panel stack' },
            el('h3', {}, observed.task.title),
            prose(observed.task.outcome),
            el(
              'p',
              { className: 'muted' },
              '来自 ' +
                connection.workspace.name +
                ' · 团队需求 v' +
                observed.record.remote.requirement.contentRevision,
            ),
            el('h4', {}, '团队验收标准'),
            el(
              'ol',
              {},
              acceptanceItems(observed.record.remote.requirement).map((item) =>
                el('li', {}, item.text),
              ),
            ),
            el('h4', {}, '本地工程范围'),
            observed.sourceScopes.map((source) =>
              el(
                'div',
                {},
                el('strong', {}, source.id),
                el('p', { className: 'muted' }, source.path),
                el('p', { className: 'muted' }, source.inputs.join('、')),
              ),
            ),
            el(
              'p',
              { className: 'muted' },
              draft.mode === 'create'
                ? '将保存这项本地工作并留在原团队需求。下一步明确采纳目标与验收要求，核对工程和资料后再进入处理。'
                : '将保存当前团队需求与本地工作的关联。本地开发约定和验收结论不会因此改变。',
            ),
          ),
        );
        confirm.hidden = false;
        prepare.hidden = true;
      } catch (error) {
        state.textContent = errorText(error);
      } finally {
        prepare.disabled = false;
        lockInputs(!!readDraft(pendingKey(connection.id, requirement.id)));
      }
    },
    'button primary',
  );
  const confirm = button(
    updating ? '更新关联并继续' : '确认接入并继续',
    async () => {
      if (!preview) return;
      confirm.disabled = true;
      lockInputs(true);
      try {
        await saveLink(ctx, { input: preview.input, expectedPreviewDigest: preview.digest });
        dialog.close();
      } catch (error) {
        state.replaceChildren(el('p', {}, errorText(error)));
        const pending = recovery(ctx, connection.id, requirement.id);
        if (pending) state.append(pending);
        else {
          preview = null;
          confirm.hidden = true;
          prepare.hidden = false;
        }
      } finally {
        confirm.disabled = !!readDraft(pendingKey(connection.id, requirement.id));
        lockInputs(confirm.disabled);
      }
    },
    'button primary',
  );
  confirm.hidden = true;
  mode.addEventListener('change', changed);
  task.addEventListener('change', changed);
  for (const item of checkboxes) item.input.addEventListener('change', changed);
  dialog.body.append(
    el('p', {}, '把团队交付约定带到本地，选择你的工作与工程。'),
    field('接入方式', mode),
    createFields,
    existingFields,
    previewArea,
    state,
  );
  dialog.footer.append(
    button('稍后继续', () => {
      keep();
      dialog.close();
    }),
    prepare,
    confirm,
  );
  createFields.hidden = draft.mode !== 'create';
  existingFields.hidden = draft.mode !== 'existing';
}
function preparationLinks(
  connectionId: string,
  requirementId: string,
  listing: LinkList,
): LocalLink[] {
  const associated = listing.records.filter(
    (item) => item.connectionId === connectionId && item.requirementId === requirementId,
  );
  return associated.filter(
    (item) =>
      item.state === 'saved' &&
      !associated.some(
        (newer) =>
          newer.state === 'saved' &&
          newer.taskId === item.taskId &&
          newer.remote.requirement.contentRevision > item.remote.requirement.contentRevision,
      ),
  );
}
function linkStatus(
  ctx: ViewContext,
  connection: Connection,
  requirement: Requirement,
  listing: LinkList,
): HTMLElement {
  const associated = listing.records.filter(
    (item) => item.connectionId === connection.id && item.requirementId === requirement.id,
  );
  const panel = el('section', { className: 'panel stack' }, el('h2', {}, '我的本地工作'));
  for (const item of preparationLinks(connection.id, requirement.id, listing)) {
    panel.append(
      el(
        'div',
        { className: 'section-heading' },
        el(
          'div',
          {},
          el('strong', {}, item.task.title),
          el('p', { className: 'muted' }, item.sourceScopes.map((source) => source.id).join(' · ')),
          badge('已关联本地'),
          item.remote.requirement.contentRevision !== requirement.contentRevision
            ? badge('团队需求已更新至 v' + requirement.contentRevision, 'amber')
            : null,
        ),
        el(
          'div',
          { className: 'actions' },
          button(
            '查看接入核对',
            () => {
              const target = ctx.content.querySelector<HTMLElement>(
                '[data-team-link="' + item.id + '"]',
              );
              target?.scrollIntoView({ block: 'start' });
              target?.focus({ preventScroll: true });
            },
            'button secondary',
          ),
          link('查看本地工作与历史', workHref(item.taskId), 'button quiet'),
        ),
      ),
    );
    const localManagement = el(
      'details',
      {
        className: 'team-management',
        open: item.remote.requirement.contentRevision !== requirement.contentRevision,
      },
      el('summary', {}, '关联记录'),
    );
    if (item.remote.requirement.contentRevision !== requirement.contentRevision && canLink(listing))
      localManagement.append(
        button(
          '核对关联记录',
          () => linkEditor(ctx, connection, requirement, listing, item),
          'button quiet',
        ),
      );

    if (localManagement.childElementCount > 1) panel.append(localManagement);
  }
  const pending = recovery(
    ctx,
    connection.id,
    requirement.id,
    associated.find((item) => item.state === 'pending'),
  );
  if (pending) panel.append(pending);
  if (!associated.some((item) => item.state === 'saved') && !pending)
    panel.append(
      el('p', { className: 'muted' }, '选择自己的工程与工作，带着这份交付约定继续开发。'),
      canLink(listing)
        ? button(
            '接入本地工作',
            () => linkEditor(ctx, connection, requirement, listing),
            'button primary',
          )
        : el('p', { className: 'muted' }, '当前连接为只读。请从允许编辑工作的本地入口继续。'),
    );
  return panel;
}
async function renderDetail(
  ctx: ViewContext,
  connection: Connection,
  requirementId: string,
  listing: LinkList,
): Promise<void> {
  const endpoint =
    '/api/team/requirements/' +
    encodeURIComponent(requirementId) +
    '?connectionId=' +
    encodeURIComponent(connection.id);
  const detail = await api<Detail>(endpoint, { signal: ctx.signal });
  if (ctx.signal.aborted) return;
  if (
    detail.connectionId !== connection.id ||
    detail.requirement.id !== requirementId ||
    detail.identity.member.id !== connection.member.id
  )
    throw new Error('团队连接的身份或需求已经变化，请重新打开团队需求。');
  const requirement = detail.requirement;
  const responsibility = detail.responsibility.responsibility;
  const events = [...detail.events.items];
  let cursor = detail.events.nextCursor;
  const requestedTab = ctx.query.get('tab');
  const active =
    requestedTab && ['results', 'feedback', 'overview', 'discussion'].includes(requestedTab)
      ? requestedTab
      : events.some((event) => event.kind === 'candidate')
        ? 'results'
        : 'overview';
  const tabHref = (tab: string) => {
    const query = new URLSearchParams({ tab });
    if (ctx.query.get('project')) query.set('project', ctx.query.get('project')!);
    return detailHref(connection.id, requirementId) + '?' + query;
  };
  const backQuery = new URLSearchParams({ connectionId: connection.id });
  if (ctx.query.get('project')) backQuery.set('project', ctx.query.get('project')!);
  const body = el('div', { className: 'stack' });
  const tabs = el(
    'nav',
    { className: 'tabs', 'aria-label': '团队需求详情' },
    ...(
      [
        ['results', '成果与审阅'],
        ['feedback', '反馈'],
        ['overview', '交付约定'],
        ['discussion', '讨论与历史'],
      ] as const
    ).map(([key, label]) => link(label, tabHref(key), 'tab' + (active === key ? ' active' : ''))),
  );
  const context = el(
    'aside',
    { className: 'team-context', 'aria-label': '团队上下文与本地工作' },
    el(
      'section',
      { className: 'panel stack action-panel' },
      el('span', { className: 'muted' }, connection.workspace.name),
      el('h3', {}, responsibility.owner?.name || '等待团队成员接手'),
      el('p', { className: 'meta' }, '需求负责人'),
      responsibility.pendingHandoff
        ? el(
            'p',
            { className: 'notice' },
            '等待 ' +
              responsibility.pendingHandoff.to.name +
              ' 接手 · ' +
              responsibility.pendingHandoff.reason,
          )
        : null,
      el('p', { className: 'meta' }, '当前连接身份：' + detail.identity.member.name),
      sharedResultLink(
        sharedRequirementHref(connection, requirementId),
        ['maintainer', 'contributor'].includes(detail.identity.member.role)
          ? responsibility.pendingHandoff?.to.id === detail.identity.member.id
            ? '查看并接受交接'
            : !responsibility.owner
              ? '去团队接手'
              : '查看需求负责人'
          : '查看需求负责人',
      ),
      el(
        'p',
        { className: 'muted' },
        '接入本地只关联你的工程与工作，不会改变这项需求的负责人。团队空间会在新页面打开，使用你的团队身份确认接手或交接。',
      ),
      link('查看交付约定', tabHref('overview'), 'row-link'),
    ),
    linkStatus(ctx, connection, requirement, listing),
  );
  const preparations = el(
    'div',
    { className: 'stack' },
    ...preparationLinks(connection.id, requirement.id, listing).map((item) =>
      renderTeamLinkPreparation(ctx, {
        record: item,
        canApply: canLink(listing),
        currentRevision: requirement.contentRevision,
        sourceUrl:
          requirement.businessSource?.url && supportedGithubIssue(requirement.businessSource.url)
            ? requirement.businessSource.url
            : undefined,
      }),
    ),
  );
  ctx.content.replaceChildren(
    el(
      'div',
      { className: 'actions team-breadcrumbs' },
      link('← 返回需求列表', workReturnHref('/app/team/work?' + backQuery), 'row-link'),
      badge(connection.workspace.name),
    ),
    pageHeader(
      requirement.title,
      '需求 v' + requirement.contentRevision + ' · 更新于 ' + formatDate(requirement.updatedAt),
    ),
    el(
      'div',
      { className: 'team-workspace' },
      el('main', { className: 'team-main' }, tabs, body, preparations),
      context,
    ),
  );
  const focusedLink = ctx.query.get('localLink');
  if (focusedLink && /^[a-f0-9-]{36}$/.test(focusedLink)) {
    requestAnimationFrame(() => {
      if (ctx.signal.aborted) return;
      const preparation = preparations.querySelector<HTMLElement>(
        '[data-team-link="' + focusedLink + '"]',
      );
      preparation?.scrollIntoView({ block: 'start' });
      preparation?.focus({ preventScroll: true });
    });
  }
  const returning = ctx.query.get('resumeLink');
  const resumed = readDraft<{ id: string }>(draftKey(connection.id, requirement.id));
  if (
    returning &&
    resumed?.id === returning &&
    canLink(listing) &&
    !readDraft(pendingKey(connection.id, requirement.id))
  )
    linkEditor(ctx, connection, requirement, listing);
  if (active === 'overview') {
    body.append(
      el(
        'section',
        { className: 'panel stack' },
        el('h2', {}, '预期结果'),
        prose(requirement.outcome),
        el('h3', {}, '验收标准'),
        requirement.acceptance.length
          ? el(
              'ol',
              {},
              acceptanceItems(requirement).map((item) => el('li', {}, item.text)),
            )
          : el('p', { className: 'muted' }, '团队尚未填写验收标准。'),
      ),
    );
    if (requirement.businessSource)
      body.append(
        el(
          'section',
          { className: 'panel stack' },
          el('h3', {}, '业务来源'),
          el(
            'p',
            {},
            requirement.businessSource.system + ' · ' + requirement.businessSource.reference,
          ),
          requirement.businessSource.observedVersion
            ? el(
                'p',
                { className: 'meta' },
                '记录时版本：' + requirement.businessSource.observedVersion,
              )
            : null,
          el('p', { className: 'muted' }, '团队记录的来源引用；本地读取与采纳请在关联工作中核对。'),
        ),
      );
    return;
  }
  const feed = el('div', { className: 'stack' });
  const note = el('p', { className: 'muted' });
  const render = () => {
    feed.replaceChildren();
    const relevant = [...events]
      .filter((event) => {
        if (active === 'results') return event.kind === 'candidate';
        if (active === 'feedback')
          return (
            event.kind === 'feedback' ||
            event.kind === 'feedback-handling' ||
            (event.kind === 'decision' &&
              ['candidate', 'acceptance'].includes(event.data.kind) &&
              event.data.verdict === 'needs-work')
          );
        return true;
      })
      .sort((a, b) => b.sequence - a.sequence);
    for (const event of relevant) {
      const content =
        event.data.text || event.data.reason || event.data.summary || event.data.answer || '';
      const item = el(
        'article',
        { className: 'card stack', 'data-team-event': event.id },
        el(
          'div',
          { className: 'section-heading' },
          el('strong', {}, event.actor.name),
          badge(
            event.kind === 'feedback'
              ? '反馈'
              : event.kind === 'candidate'
                ? '交付成果'
                : event.kind === 'feedback-handling'
                  ? '处理进展'
                  : event.kind === 'decision'
                    ? '审阅与决策'
                    : '团队记录',
          ),
          el('span', { className: 'muted' }, formatDate(event.createdAt)),
          !event.appliesToCurrentRequirement || event.supersededBy ? badge('历史记录') : null,
        ),
        prose(String(content)),
      );
      if (event.kind === 'candidate') {
        const selectedUrl = sharedCandidateHref(connection, requirementId, event.data);
        const composition = event.data.composition;
        if (Array.isArray(composition?.artifacts))
          item.append(
            el(
              'p',
              { className: 'meta' },
              composition.artifacts.length +
                ' 份固定版本成果' +
                (Array.isArray(composition.components)
                  ? ' · ' + composition.components.length + ' 个组件'
                  : ''),
            ),
          );
        const opened = sharedResultLink(selectedUrl, '打开这版成果与审阅');
        if (opened) item.append(opened);
      }
      if (event.kind === 'feedback' || event.kind === 'decision') {
        const originalResult = sharedResultLink(
          sharedCandidateHref(connection, requirementId, event.data.candidate),
          '查看反馈对应成果',
        );
        if (originalResult) item.append(originalResult);
      }
      if (
        !event.supersededBy &&
        detail.capabilities.allowTeamWrites &&
        detail.capabilities.allowFeedback &&
        (event.kind === 'feedback' ||
          (event.kind === 'decision' &&
            ['candidate', 'acceptance'].includes(event.data.kind) &&
            event.data.verdict === 'needs-work'))
      ) {
        const local = listing.records.filter(
          (record) =>
            record.connectionId === connection.id && record.requirementId === requirementId,
        );
        item.append(
          button(
            '接到本地处理',
            () => openTeamFeedback(ctx, local, event),
            'button secondary small',
          ),
        );
      }
      const handling = detail.feedbackHandling.items.find(
        (value) => value.feedback.id === event.id,
      );
      if (handling)
        item.append(
          el(
            'section',
            { className: 'panel' },
            el(
              'strong',
              {},
              handling.state === 'addressed'
                ? '已提供修复成果'
                : handling.state === 'working'
                  ? '处理中'
                  : handling.state === 'declined'
                    ? '不采纳'
                    : '已收到',
            ),
            prose(handling.summary),
            handling.state === 'addressed'
              ? sharedResultLink(
                  sharedCandidateHref(connection, requirementId, handling.candidate),
                  '查看修复成果',
                )
              : null,
            el('p', { className: 'muted' }, handling.actor.name),
          ),
        );
      feed.append(item);
    }
    if (!relevant.length)
      feed.append(
        emptyState(
          active === 'results'
            ? '当前记录中没有成果'
            : active === 'feedback'
              ? '当前记录中没有反馈'
              : '还没有团队记录',
          cursor
            ? '还有较早记录未读取，可以继续加载核对。'
            : active === 'results'
              ? '团队提交成果后，可在这里打开固定版本并进入审阅。'
              : active === 'feedback'
                ? '团队反馈与处理进展会保留在这里。'
                : '团队操作会记录在这里。',
        ),
      );
    note.textContent = cursor
      ? '已读取最近 ' + events.length + ' 条团队记录，本页显示 ' + relevant.length + ' 条。'
      : '已读取完整团队记录，本页显示 ' + relevant.length + ' 条。';
  };
  const seenCursors = new Set<string>();
  const more = button('加载更早的记录', async () => {
    if (!cursor || seenCursors.has(cursor)) return;
    const observedCursor = cursor;
    more.disabled = true;
    try {
      const next = await api<Detail>(endpoint + '&cursor=' + encodeURIComponent(observedCursor), {
        signal: ctx.signal,
      });
      if (ctx.signal.aborted) return;
      if (next.connectionId !== connection.id || next.identity.member.id !== connection.member.id)
        throw new Error('团队连接身份已经变化，请重新打开团队需求。');
      if (
        next.requirement.id !== requirementId ||
        next.requirement.revision !== requirement.revision
      ) {
        notify('团队内容已经更新，请刷新查看当前约定。', 'info');
        ctx.refresh();
        return;
      }
      seenCursors.add(observedCursor);
      for (const event of next.events.items)
        if (!events.some((item) => item.id === event.id)) events.push(event);
      cursor =
        next.events.nextCursor && !seenCursors.has(next.events.nextCursor)
          ? next.events.nextCursor
          : null;
      more.hidden = !cursor;
      render();
    } finally {
      more.disabled = false;
    }
  });
  more.hidden = !cursor;
  body.append(
    el(
      'h2',
      {},
      active === 'results' ? '团队成果' : active === 'feedback' ? '反馈与处理进展' : '讨论与历史',
    ),
    note,
    feed,
    more,
  );
  render();
}
async function renderList(
  ctx: ViewContext,
  connections: Connection[],
  connection: Connection,
  listing: LinkList,
): Promise<void> {
  const query = ctx.query.get('q')?.trim() || '';
  const active = ctx.query.get('view') || 'all';
  const projectId = ctx.query.get('project');
  const params = new URLSearchParams({ connectionId: connection.id, limit: '50', view: active });
  if (query) params.set('q', query);
  if (projectId) params.set('project', projectId);
  const endpoint = '/api/team/work?' + params;
  const picker = el(
    'select',
    { className: 'input', 'aria-label': '团队空间' },
    connections.map((item) =>
      el(
        'option',
        { value: item.id, selected: item.id === connection.id },
        item.workspace.name + ' · ' + item.member.name,
      ),
    ),
  );
  const search = el('input', {
    className: 'input',
    type: 'search',
    value: query,
    maxLength: 200,
    placeholder: '搜索需求、验收标准或负责人',
    'aria-label': '搜索团队需求',
  });
  const filter = el(
    'select',
    { className: 'input', 'aria-label': '需求视图' },
    (['all', 'mine', 'linked', 'feedback'] as const).map((value) =>
      el(
        'option',
        { value, selected: value === active },
        {
          all: '全部需求',
          mine: '我负责 / 待我接手',
          linked: '已接入本地',
          feedback: '有待处理反馈',
        }[value],
      ),
    ),
  );
  const submit = (changeTeam = false) => {
    const next = new URLSearchParams({ connectionId: picker.value, view: filter.value });
    if (search.value.trim()) next.set('q', search.value.trim());
    if (projectId && !changeTeam) next.set('project', projectId);
    const href = '/app/team/work?' + next;
    if (href === location.pathname + location.search) ctx.refresh();
    else ctx.navigate(href);
  };
  picker.addEventListener('change', () => submit(true));
  filter.addEventListener('change', () => submit());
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
    button('搜索', () => submit()),
  );
  const toolbar = el('div', { className: 'toolbar' }, picker, searchForm, filter);
  if (query || active !== 'all' || projectId)
    toolbar.append(
      link(
        '清空筛选',
        '/app/team/work?connectionId=' + encodeURIComponent(connection.id),
        'button quiet',
      ),
    );
  if (!ctx.query.has('connectionId')) {
    const locationQuery = new URLSearchParams(ctx.query);
    locationQuery.set('connectionId', connection.id);
    history.replaceState(history.state, '', location.pathname + '?' + locationQuery);
  }
  const rowHref = (row: WorkRow, tab?: string) => {
    const query = new URLSearchParams();
    if (projectId) query.set('project', projectId);
    if (tab) query.set('tab', tab);
    return detailHref(connection.id, row.requirement.id) + (query.size ? '?' + query : '');
  };
  const results = workList<WorkRow>(ctx, {
    errorAction: (error) =>
      [401, 403].includes((error as { status?: number })?.status ?? 0)
        ? link('检查团队连接', '/app/team', 'button secondary')
        : undefined,
    key: 'collaboration:' + connection.workspace.id + ':' + connection.member.id + ':' + endpoint,
    load: async (cursor, signal) => {
      const response = await api<{
        records: WorkRow[];
        nextCursor: string | null;
        coverage?: { scanned: number; complete: boolean };
        identity: { member: Actor };
      }>(endpoint + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { signal });
      if (response.identity.member.id !== connection.member.id)
        throw new Error('团队连接的身份已经变化，请重新打开团队协作页面。');
      return {
        items: response.records,
        nextCursor: response.nextCursor,
        coverage: response.coverage,
      };
    },
    id: (row) => row.requirement.id,
    emptyTitle:
      active === 'linked' && !query
        ? '还没有接入本地的团队需求'
        : active === 'mine' && !query
          ? '目前没有你负责或等待你接手的需求'
          : '没有符合条件的团队需求',
    emptyDescription:
      active === 'linked' && !query
        ? '在全部需求中选择一项，查看交付约定后接到自己的工程。'
        : '可以调整关键词和筛选条件，或在团队空间创建需求。',
    emptyAction: () =>
      link(
        '查看全部需求',
        '/app/team/work?connectionId=' + encodeURIComponent(connection.id),
        'button secondary',
      ),
    render: (rows) =>
      el(
        'table',
        { className: 'data-table team-work-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            ['需求', '负责人', '团队待处理', '我的工作'].map((label) =>
              el('th', { scope: 'col' }, label),
            ),
          ),
        ),
        el(
          'tbody',
          {},
          rows.map((row) => {
            const associated = listing.records.find(
              (item) =>
                item.connectionId === connection.id &&
                item.requirementId === row.requirement.id &&
                item.state === 'saved',
            );
            return el(
              'tr',
              {},
              el(
                'td',
                {},
                link(
                  row.requirement.title,
                  rowHref(row, active === 'feedback' ? 'feedback' : undefined),
                  'row-link',
                ),
                el('p', { className: 'muted' }, row.requirement.outcome.slice(0, 150)),
              ),
              el(
                'td',
                {},
                row.responsibility.owner?.name || '等待接手',
                row.responsibility.pendingHandoff
                  ? el(
                      'div',
                      { className: 'muted' },
                      '待 ' + row.responsibility.pendingHandoff.to.name + ' 接手',
                    )
                  : null,
              ),
              el(
                'td',
                {},
                row.summary.pendingCandidateCount
                  ? link(
                      row.summary.pendingCandidateCount + ' 项待审阅',
                      rowHref(row, 'results'),
                      'button quiet small',
                    )
                  : null,
                row.summary.openFeedbackCount
                  ? link(
                      row.summary.openFeedbackCount + ' 条反馈',
                      rowHref(row, 'feedback'),
                      'button quiet small',
                    )
                  : null,
                !row.summary.openFeedbackCount && !row.summary.pendingCandidateCount
                  ? el('span', { className: 'muted' }, '暂无待处理')
                  : null,
              ),
              el(
                'td',
                {},
                associated
                  ? link('继续本地工作', workHref(associated.taskId), 'button secondary')
                  : link(
                      canLink(listing) ? '查看并接入' : '查看需求',
                      rowHref(row, 'overview'),
                      'button secondary',
                    ),
              ),
            );
          }),
        ),
      ),
  });
  ctx.content.replaceChildren(
    pageHeader('团队需求', '从团队交付约定进入自己的工程与工作。', [
      link('管理团队连接', '/app/team', 'button secondary'),
    ]),
    toolbar,
    results.element,
  );
  await results.load();
}
export async function renderCollaboration(ctx: ViewContext): Promise<void> {
  try {
    const [teams, links] = await Promise.all([
      api<{ connections: Connection[]; issues: number; truncated: boolean }>('/api/product/teams', {
        signal: ctx.signal,
      }),
      api<LinkList>('/api/team/links', { signal: ctx.signal }),
    ]);
    if (ctx.signal.aborted) return;
    const selectedId = ctx.route[2] || ctx.query.get('connectionId');
    const connection = selectedId
      ? teams.connections.find((item) => item.id === selectedId)
      : teams.connections[0];
    if (!connection) {
      ctx.content.replaceChildren(
        pageHeader('团队需求'),
        emptyState(
          selectedId ? '找不到这个团队连接' : '先连接一个团队空间',
          '在团队设置中创建或接入团队后，即可在这里查看需求并接到自己的工程。',
          link('打开团队设置', '/app/team', 'button primary'),
        ),
      );
      return;
    }
    if (ctx.route[3]) await renderDetail(ctx, connection, ctx.route[3], links);
    else await renderList(ctx, teams.connections, connection, links);
    if (
      !ctx.signal.aborted &&
      (links.issues.length || links.truncated || teams.issues || teams.truncated)
    )
      ctx.content.prepend(
        el(
          'section',
          { className: 'panel status' },
          '有部分连接或本地关联暂时无法读取。当前展示已确认的数据，请检查连接后刷新。',
        ),
      );
  } catch (error) {
    if (ctx.signal.aborted) return;
    if ((error as any)?.status === 401) throw error;
    ctx.content.replaceChildren(
      pageHeader('团队需求'),
      emptyState('团队需求暂时无法读取', errorText(error), button('重试', ctx.refresh)),
      link('检查团队连接', '/app/team', 'button secondary'),
    );
  }
}
